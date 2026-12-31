// Framed binary stdio client for the headless Rust `sash-backend` sidecar.

import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";

export const IN_RPC = 1;
export const IN_PTY_WRITE = 2;
export const IN_PTY_RESIZE = 3;
export const IN_SHUTDOWN = 4;

export const OUT_RPC_OK = 1;
export const OUT_RPC_ERR = 2;
export const OUT_EVENT = 3;
export const OUT_PTY_DATA = 4;
export const OUT_READY = 5;

const MAX_FRAME_LEN = 64 * 1024 * 1024;

export function encodeFrame(id: number, kind: number, payload: Uint8Array): Buffer {
  const buf = Buffer.allocUnsafe(9 + payload.byteLength);
  buf.writeUInt32LE(id >>> 0, 0);
  buf.writeUInt8(kind & 0xff, 4);
  buf.writeUInt32LE(payload.byteLength >>> 0, 5);
  if (payload.byteLength > 0) {
    buf.set(payload, 9);
  }
  return buf;
}

export function encodePtyPayload(paneId: string, data: Uint8Array): Buffer {
  const idBuf = Buffer.from(paneId, "utf8");
  const idLen = Math.min(idBuf.length, 0xffff);
  const out = Buffer.allocUnsafe(2 + idLen + data.byteLength);
  out.writeUInt16LE(idLen, 0);
  idBuf.copy(out, 2, 0, idLen);
  if (data.byteLength > 0) {
    out.set(data, 2 + idLen);
  }
  return out;
}

export function encodePtyResizePayload(cols: number, rows: number, paneId: string): Buffer {
  const idBuf = Buffer.from(paneId, "utf8");
  const out = Buffer.allocUnsafe(4 + idBuf.length);
  out.writeUInt16LE(Math.max(0, Math.min(0xffff, cols | 0)), 0);
  out.writeUInt16LE(Math.max(0, Math.min(0xffff, rows | 0)), 2);
  idBuf.copy(out, 4);
  return out;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

export interface BackendCallbacks {
  onEvent: (event: string, payload: unknown) => void;
  onPtyData: (paneId: string, bytes: Uint8Array) => void;
  onExit?: (code: number | null, signal: NodeJS.Signals | null) => void;
}

export class RustBackend {
  private child: ChildProcessByStdio<Writable, Readable, null> | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRpc>();
  private rxChunks: Buffer[] = [];
  private rxLen = 0;
  private readyResolve: (() => void) | null = null;
  private readyReject: ((err: Error) => void) | null = null;
  private readyPromise: Promise<void>;
  private exited = false;
  private shuttingDown = false;
  private readonly binPath: string;
  private readonly appExePath: string;
  private readonly cbs: BackendCallbacks;

  constructor(binPath: string, appExePath: string, cbs: BackendCallbacks) {
    this.binPath = binPath;
    this.appExePath = appExePath;
    this.cbs = cbs;
    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    this.start();
  }

  private start() {
    const child = spawn(this.binPath, [], {
      stdio: ["pipe", "pipe", "inherit"],
      env: {
        ...process.env,
        SASH_APP_EXE: this.appExePath,
      },
    });
    this.child = child;

    child.stdout.on("data", (chunk: Buffer) => {
      this.onStdoutChunk(chunk);
    });

    child.on("error", (err) => {
      this.failAll(new Error(`sash-backend spawn error: ${err.message}`));
    });

    child.on("exit", (code, signal) => {
      this.exited = true;
      this.child = null;
      const reason = this.shuttingDown
        ? "sash-backend shut down"
        : `sash-backend exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "null"})`;
      this.failAll(new Error(reason));
      this.cbs.onExit?.(code, signal);
    });
  }

  private failAll(err: Error) {
    if (this.readyReject) {
      const rej = this.readyReject;
      this.readyReject = null;
      this.readyResolve = null;
      rej(err);
    }
    for (const [, p] of this.pending) {
      p.reject(err);
    }
    this.pending.clear();
  }

  private onStdoutChunk(chunk: Buffer) {
    this.rxChunks.push(chunk);
    this.rxLen += chunk.length;

    while (this.rxLen >= 9) {
      const hdr = this.peekBytes(9);
      const id = hdr.readUInt32LE(0);
      const kind = hdr.readUInt8(4);
      const payloadLen = hdr.readUInt32LE(5);
      if (payloadLen > MAX_FRAME_LEN) {
        this.failAll(new Error(`sash-backend sent oversized frame (${payloadLen} bytes)`));
        void this.shutdown();
        return;
      }
      if (this.rxLen < 9 + payloadLen) return;
      const frame = this.consumeBytes(9 + payloadLen);
      const payload = frame.subarray(9);
      this.handleFrame(id, kind, payload);
    }
  }

  private peekBytes(n: number): Buffer {
    if (this.rxChunks.length === 1 || this.rxChunks[0].length >= n) {
      return this.rxChunks[0].subarray(0, n);
    }
    const merged = Buffer.concat(this.rxChunks, this.rxLen);
    this.rxChunks = [merged];
    return merged.subarray(0, n);
  }

  private consumeBytes(n: number): Buffer {
    if (this.rxChunks.length === 1) {
      const only = this.rxChunks[0];
      const out = only.subarray(0, n);
      if (n === only.length) {
        this.rxChunks = [];
        this.rxLen = 0;
      } else {
        this.rxChunks[0] = only.subarray(n);
        this.rxLen -= n;
      }
      return out;
    }
    const merged = Buffer.concat(this.rxChunks, this.rxLen);
    const out = merged.subarray(0, n);
    if (n === merged.length) {
      this.rxChunks = [];
      this.rxLen = 0;
    } else {
      this.rxChunks = [merged.subarray(n)];
      this.rxLen = merged.length - n;
    }
    return out;
  }

  private handleFrame(id: number, kind: number, payload: Buffer) {
    switch (kind) {
      case OUT_READY: {
        if (this.readyResolve) {
          const res = this.readyResolve;
          this.readyResolve = null;
          this.readyReject = null;
          res();
        }
        break;
      }
      case OUT_RPC_OK: {
        const p = this.pending.get(id);
        if (!p) break;
        this.pending.delete(id);
        try {
          const val = payload.length > 0 ? JSON.parse(payload.toString("utf8")) : null;
          p.resolve(val);
        } catch (err) {
          p.reject(new Error(`invalid backend json: ${String(err)}`));
        }
        break;
      }
      case OUT_RPC_ERR: {
        const p = this.pending.get(id);
        if (!p) break;
        this.pending.delete(id);
        p.reject(new Error(payload.toString("utf8")));
        break;
      }
      case OUT_EVENT: {
        try {
          const msg = JSON.parse(payload.toString("utf8")) as { event?: string; payload?: unknown };
          if (msg.event) {
            this.cbs.onEvent(msg.event, msg.payload);
          }
        } catch {}
        break;
      }
      case OUT_PTY_DATA: {
        if (payload.length < 2) break;
        const idLen = payload.readUInt16LE(0);
        if (payload.length < 2 + idLen) break;
        const paneId = payload.subarray(2, 2 + idLen).toString("utf8");
        // Copy out of the shared read buffer so downstream consumers hold an independent slice.
        const raw = Uint8Array.from(payload.subarray(2 + idLen));
        this.cbs.onPtyData(paneId, raw);
        break;
      }
    }
  }

  async waitReady(): Promise<void> {
    await this.readyPromise;
  }

  invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> {
    if (this.exited || !this.child || !this.child.stdin.writable) {
      return Promise.reject(new Error("sash-backend is not running"));
    }
    const id = this.nextId++;
    if (this.nextId > 0x7fffffff) this.nextId = 1;
    const body = Buffer.from(JSON.stringify({ cmd, args: args ?? {} }), "utf8");
    const frame = encodeFrame(id, IN_RPC, body);
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      this.child!.stdin.write(frame, (err) => {
        if (err && this.pending.has(id)) {
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }

  ptyWrite(paneId: string, bytes: Uint8Array): void {
    if (this.exited || !this.child || !this.child.stdin.writable) return;
    const frame = encodeFrame(0, IN_PTY_WRITE, encodePtyPayload(paneId, bytes));
    this.child.stdin.write(frame);
  }

  ptyResize(paneId: string, cols: number, rows: number): void {
    if (this.exited || !this.child || !this.child.stdin.writable) return;
    const frame = encodeFrame(0, IN_PTY_RESIZE, encodePtyResizePayload(cols, rows, paneId));
    this.child.stdin.write(frame);
  }

  async shutdown(): Promise<void> {
    if (this.exited || !this.child) return;
    this.shuttingDown = true;
    const child = this.child;
    const waitExit = new Promise<void>((resolve) => {
      if (this.exited) return resolve();
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {}
        resolve();
      }, 600);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
    try {
      if (child.stdin.writable) {
        child.stdin.write(encodeFrame(0, IN_SHUTDOWN, new Uint8Array(0)));
        child.stdin.end();
      }
    } catch {}
    await waitExit;
  }
}

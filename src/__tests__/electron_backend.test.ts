import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  encodeFrame,
  encodePtyPayload,
  encodePtyResizePayload,
  IN_PTY_WRITE,
  RustBackend,
} from "../../electron/backend";

describe("Electron framed stdio backend client", () => {
  it("encodes 9-byte RPC frames, binary PTY write payloads, and resize payloads", () => {
    const payload = encodePtyPayload("pane_7", new Uint8Array([0x1b, 0x5b, 0x41]));
    expect(payload.readUInt16LE(0)).toBe(6);
    expect(payload.subarray(2, 8).toString("utf8")).toBe("pane_7");
    expect([...payload.subarray(8)]).toEqual([0x1b, 0x5b, 0x41]);

    const frame = encodeFrame(42, IN_PTY_WRITE, payload);
    expect(frame.readUInt32LE(0)).toBe(42);
    expect(frame.readUInt8(4)).toBe(IN_PTY_WRITE);
    expect(frame.readUInt32LE(5)).toBe(payload.length);
    expect(frame.subarray(9).equals(payload)).toBe(true);

    const resize = encodePtyResizePayload(132, 48, "pane_7");
    expect(resize.readUInt16LE(0)).toBe(132);
    expect(resize.readUInt16LE(2)).toBe(48);
    expect(resize.subarray(4).toString("utf8")).toBe("pane_7");
  });

  it("communicates with the compiled sash-backend binary over framed stdio when built", async () => {
    const root = path.resolve(__dirname, "../..");
    const bin = [
      path.join(root, "src-backend/target/release/sash-backend"),
      path.join(root, "src-backend/target/debug/sash-backend"),
    ].find((p) => fs.existsSync(p));
    if (!bin) return;

    const events: Array<{ event: string; payload: unknown }> = [];
    const ptyChunks: Array<{ id: string; bytes: Uint8Array }> = [];
    const backend = new RustBackend(bin, "/usr/bin/sash", {
      onEvent: (event, payload) => events.push({ event, payload }),
      onPtyData: (id, bytes) => ptyChunks.push({ id, bytes }),
    });

    try {
      await backend.waitReady();
      const home = await backend.invoke<string>("get_home");
      expect(home.length).toBeGreaterThan(0);

      const exe = await backend.invoke<string>("sash_exe_path");
      expect(exe).toBe("/usr/bin/sash");

      const stats = await backend.invoke<{ rss_kb: number; active_ptys: number }>("sash_perf_stats");
      expect(stats.active_ptys).toBe(0);
      expect(stats.rss_kb).toBeGreaterThan(0);

      await expect(backend.invoke("nonexistent_cmd")).rejects.toThrow("unknown command");
    } finally {
      await backend.shutdown();
    }
  });
});

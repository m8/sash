export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogEntry {
  id: number;
  ts: number;
  level: LogLevel;
  scope: string;
  message: string;
  durationMs?: number;
}

const MAX_LOG_ENTRIES = 300;

export interface IpcMetric {
  cmd: string;
  calls: number;
  errors: number;
  totalMs: number;
  maxMs: number;
  lastMs: number;
}

class RingLogger {
  private buf: LogEntry[] = [];
  private ipcMap = new Map<string, IpcMetric>();
  private seq = 1;
  private listeners = new Set<() => void>();
  private ipcListeners = new Set<() => void>();
  private globalHooked = false;

  recordIpc(cmd: string, durationMs: number, ok: boolean) {
    if (cmd === "sash_perf_stats") return;
    let m = this.ipcMap.get(cmd);
    if (!m) {
      m = { cmd, calls: 0, errors: 0, totalMs: 0, maxMs: 0, lastMs: 0 };
      this.ipcMap.set(cmd, m);
    }
    m.calls += 1;
    if (!ok) m.errors += 1;
    m.totalMs += durationMs;
    m.lastMs = durationMs;
    if (durationMs > m.maxMs) m.maxMs = durationMs;
    for (const fn of this.ipcListeners) fn();
  }

  ipcMetrics(): IpcMetric[] {
    return [...this.ipcMap.values()];
  }

  clearIpcMetrics() {
    this.ipcMap.clear();
    for (const fn of this.ipcListeners) fn();
  }

  subscribeIpc(fn: () => void): () => void {
    this.ipcListeners.add(fn);
    return () => this.ipcListeners.delete(fn);
  }

  add(level: LogLevel, scope: string, message: string, durationMs?: number) {
    const entry: LogEntry = {
      id: this.seq++,
      ts: Date.now(),
      level,
      scope,
      message,
      durationMs,
    };
    this.buf.push(entry);
    if (this.buf.length > MAX_LOG_ENTRIES) {
      this.buf.splice(0, this.buf.length - MAX_LOG_ENTRIES);
    }
    for (const fn of this.listeners) fn();
  }

  debug(scope: string, message: string, durationMs?: number) {
    this.add("debug", scope, message, durationMs);
  }
  info(scope: string, message: string, durationMs?: number) {
    this.add("info", scope, message, durationMs);
  }
  warn(scope: string, message: string, durationMs?: number) {
    this.add("warn", scope, message, durationMs);
  }
  error(scope: string, message: string, durationMs?: number) {
    this.add("error", scope, message, durationMs);
  }

  entries(): readonly LogEntry[] {
    return this.buf;
  }

  clear() {
    if (this.buf.length === 0) return;
    this.buf = [];
    for (const fn of this.listeners) fn();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  formatText(minLevel: LogLevel = "debug"): string {
    const rank: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };
    const cut = rank[minLevel];
    return this.buf
      .filter((e) => rank[e.level] >= cut)
      .map((e) => {
        const d = new Date(e.ts);
        const hh = String(d.getHours()).padStart(2, "0");
        const mm = String(d.getMinutes()).padStart(2, "0");
        const ss = String(d.getSeconds()).padStart(2, "0");
        const ms = String(d.getMilliseconds()).padStart(3, "0");
        const dur = e.durationMs !== undefined ? ` (${Math.round(e.durationMs)}ms)` : "";
        return `${hh}:${mm}:${ss}.${ms} [${e.level.toUpperCase()}] [${e.scope}] ${e.message}${dur}`;
      })
      .join("\n");
  }

  installGlobalHandlers() {
    if (this.globalHooked || typeof window === "undefined") return;
    this.globalHooked = true;
    window.addEventListener("error", (ev) => {
      const msg = ev.message || String(ev.error || "Unknown error");
      this.error("window", msg);
    });
    window.addEventListener("unhandledrejection", (ev) => {
      // Monaco rejects a request it no longer needs with "Canceled". That is not an error.
      if ((ev.reason as { name?: string } | null)?.name === "Canceled") return;
      this.error("promise", String(ev.reason || "Unhandled promise rejection"));
    });
  }
}

export const logger = new RingLogger();

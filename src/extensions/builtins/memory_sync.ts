import { api } from "../../api";

export interface MemoryRoot {
  machine: string | null;
  dir: string;
}

export interface MemorySyncOptions {
  root: () => MemoryRoot;
  /** Other connected machines with their own copy; a sync updates them too (each copy only pulls when it syncs). */
  peers: () => string[];
  /** A sync ended. */
  onChange: () => void;
}

/** Syncs the notes folder that agents share through git (~/.config/agents), once at the start and on demand. */
export function createMemorySync(opts: MemorySyncOptions) {
  let disposed = false;
  let lastSync = ""; // contents of .git/last-sync: "<epoch> ok" | "<epoch> error <reason>"
  let running: Promise<void> | null = null;

  // This machine pushes, the other machines pull and push theirs, then this machine pulls what they had.
  // The result is this machine's.
  const syncAll = async () => {
    const { machine, dir } = opts.root();
    const syncHere = async () => {
      try {
        lastSync = String(await api.memorySync(dir, machine)).trim();
      } catch (e) {
        lastSync = `${Math.floor(Date.now() / 1000)} error ${String(e)}`;
      }
    };
    await syncHere();
    const peers = opts.peers().filter((m) => m !== machine);
    if (peers.length > 0 && !disposed) {
      await Promise.all(peers.map((m) => api.memorySync(dir, m).catch(() => "")));
      await syncHere();
    }
    running = null;
    if (!disposed) opts.onChange();
  };
  const sync = () => (running ??= syncAll());
  void sync(); // start from a fresh copy

  return {
    sync,
    last: () => parseLastSync(lastSync),
    /** "Sync failed", or "" while all is well or the first sync still runs. */
    problem: () => {
      const last = parseLastSync(lastSync);
      return !lastSync || last.ok ? "" : last.text.split(" ").slice(0, 2).join(" "); // without the time
    },
    dispose: () => {
      disposed = true;
    },
  };
}

/** "<epoch> ok" | "<epoch> error <reason>" -> a short line. */
export function parseLastSync(raw: string, now = new Date()): { ok: boolean; text: string; reason: string } {
  const m = raw.trim().match(/^(\d+) (ok|error)\s*(.*)$/);
  if (!m || m[1] === "0") return { ok: false, text: "Never synced", reason: m?.[3] ?? "" };
  const d = new Date(Number(m[1]) * 1000);
  const hhmm = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  const when =
    d.toDateString() === now.toDateString()
      ? hhmm
      : `${d.toLocaleDateString([], { month: "short", day: "numeric" })} ${hhmm}`;
  return m[2] === "ok"
    ? { ok: true, text: `Synced ${when}`, reason: "" }
    : { ok: false, text: `Sync failed ${when}`, reason: m[3] };
}

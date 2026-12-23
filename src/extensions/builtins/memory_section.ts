// Sidebar "Memory" row: the notes folder that agents share through git (~/.config/agents).
// A click opens the folder as a Space, the button syncs it. The row has text only while
// something is wrong; the time of the last sync is in the tooltip.
import { api } from "../../api";
import { uiIcon } from "../../ui/icons";
import { h } from "../../ui/dom";

export interface MemoryRoot {
  machine: string | null;
  dir: string;
}

export interface MemorySectionOptions {
  root: () => MemoryRoot;
  /** Other connected machines with their own copy; Sync updates them too (each copy only pulls when it syncs). */
  peers: () => string[];
  onOpenSpace: () => void;
}

export function createMemorySection(opts: MemorySectionOptions) {
  const el = h("div", "rail-memory");
  const head = h("div", "rail-memory-head");
  const title = h("span", "rail-title", { textContent: "Memory" });
  const status = h("span", "memory-status");
  const refreshBtn = h("button", "icon-btn section-add memory-refresh-btn", {
    type: "button",
    innerHTML: uiIcon("refresh", 11),
    title: "Sync memory on all connected machines",
  });
  head.append(title, status, refreshBtn);
  el.append(head);

  let disposed = false;
  let lastSync = ""; // contents of .git/last-sync: "<epoch> ok" | "<epoch> error <reason>"
  let syncing = false;

  const render = () => {
    const sync = parseLastSync(lastSync);
    refreshBtn.classList.toggle("spinning", syncing);
    status.textContent = syncing || sync.ok ? "" : sync.text.split(" ").slice(0, 2).join(" "); // without the time
    head.title = [
      syncing ? "Syncing…" : sync.text + (sync.reason ? `: ${sync.reason}` : ""),
      "Click: open the memory folder",
    ].join("\n");
  };

  // Sync every copy: this machine pushes, the other machines pull and push theirs,
  // then this machine pulls what they had. Shows this machine's result.
  const syncNow = async () => {
    if (syncing) return;
    syncing = true;
    render();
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
    syncing = false;
    if (!disposed) render();
  };

  head.onclick = () => opts.onOpenSpace();
  refreshBtn.onclick = (e) => {
    e.stopPropagation();
    void syncNow();
  };

  void syncNow(); // start from a fresh copy

  const dispose = () => {
    disposed = true;
  };
  return { el, dispose };
}

/** "<epoch> ok" | "<epoch> error <reason>" -> a short line for the sidebar. */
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

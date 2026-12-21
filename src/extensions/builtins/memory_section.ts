// Sidebar "Memory" row: status of the shared agent memory (~/.config/agents, git-synced
// between machines): new entries since you last looked and the last sync. Clicking it opens
// the memory Space with today's log, which counts as having seen everything new.
import { api } from "../../api";
import { uiIcon } from "../../ui/icons";
import {
  NEW_WINDOW_DAYS,
  loadRecent,
  markSeen,
  notifyMemoryChanged,
  onMemoryChanged,
  unseen,
  type MemoryEntry,
  type MemoryRoot,
} from "./memory_model";
import { h } from "../../ui/dom";

export type { MemoryRoot } from "./memory_model";

export interface MemorySectionOptions {
  root: () => MemoryRoot;
  /** Other connected machines with their own copy; Sync updates them too (each copy only pulls when it syncs). */
  peers: () => string[];
  onOpenSpace: () => void;
}

export function createMemorySection(opts: MemorySectionOptions) {
  const el = h("div", "rail-memory");

  // One row: "Memory   ● 3 new · 11:21  ⟳". Details on hover; a click opens the memory Space.
  const head = h("div", "rail-memory-head");
  const title = h("span", "rail-title", { textContent: "Memory" });
  const status = h("span", "memory-status");
  const dot = h("span", "memory-dot");
  const statusText = document.createElement("span");
  status.append(dot, statusText);
  const refreshBtn = h("button", "icon-btn section-add memory-refresh-btn", {
    type: "button",
    innerHTML: uiIcon("refresh", 11),
    title: "Sync memory on all connected machines",
  });
  head.append(title, status, refreshBtn);
  el.append(head);

  let gen = 0;
  let lastSync = ""; // contents of .git/last-sync: "<epoch> ok" | "<epoch> error <reason>"
  let fresh: MemoryEntry[] = []; // entries not seen yet, oldest first
  let syncing = false;

  const render = () => {
    const sync = parseLastSync(lastSync);
    const last = fresh[fresh.length - 1];
    dot.classList.toggle("warn", !syncing && !sync.ok);
    dot.classList.toggle("new", sync.ok && fresh.length > 0);
    const when = sync.text.replace(/^(Synced|Sync failed) /, "");
    const count = fresh.length > 0 ? `${fresh.length} new` : "";
    statusText.textContent = syncing ? "syncing…" : [count, sync.ok ? when : ""].filter(Boolean).join(" · ");
    head.title = [
      syncing ? "Syncing…" : sync.text + (sync.reason ? `: ${sync.reason}` : ""),
      last ? `Newest: [${last.project}] ${[last.time, last.who].filter(Boolean).join(" ")}: ${last.text.split("\n")[0]}` : "Nothing new",
      "Click: open today's log",
    ].join("\n");
  };

  const reload = async () => {
    const g = ++gen;
    const { machine, dir } = opts.root();
    const [sync, recent] = await Promise.all([
      api.fileReadText(`${dir}/.git/last-sync`, machine).catch(() => ""),
      loadRecent({ machine, dir }, NEW_WINDOW_DAYS).catch(() => [] as MemoryEntry[]),
    ]);
    if (g !== gen) return;
    if (!syncing) lastSync = String(sync).trim();
    fresh = unseen(recent);
    render();
  };

  // Sync every copy: this machine pushes, the other machines pull and push theirs,
  // then this machine pulls what they had. Shows this machine's result.
  const syncNow = async () => {
    if (syncing) return;
    syncing = true;
    refreshBtn.classList.add("spinning");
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
    if (peers.length > 0) {
      await Promise.all(peers.map((m) => api.memorySync(dir, m).catch(() => "")));
      await syncHere();
    }
    syncing = false;
    refreshBtn.classList.remove("spinning");
    notifyMemoryChanged();
  };

  head.onclick = () => {
    markSeen(fresh.map((e) => e.key)); // opening the log is reading it
    opts.onOpenSpace();
  };
  refreshBtn.onclick = (e) => {
    e.stopPropagation();
    void syncNow();
  };

  const offChanged = onMemoryChanged(() => void reload());
  render();
  void reload();
  void syncNow(); // start from a fresh copy

  const dispose = () => {
    gen++; // drop answers that are still on the way
    offChanged();
  };
  return { el, reload, dispose };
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

// Shared agent memory (~/.config/agents): the daily log entries agents write with `agent-mem log`,
// and which ones the user has seen. Files stay the source of truth; git syncs them.
import { api } from "../../api";

export interface MemoryRoot {
  machine: string | null;
  dir: string;
}

export interface MemoryEntry {
  /** "YYYY-MM-DD", from the file name. */
  date: string;
  /** Project section ("## <project>"), "" before the first section. */
  project: string;
  /** "HH:MM", or "" when an agent's summary dropped it. */
  time: string;
  /** "agent@host", or "". */
  who: string;
  /** Entry text, continuation lines joined with "\n". */
  text: string;
  /** Stable id: date + project + first line. */
  key: string;
}

/** Entries from this many recent days can count as "new". */
export const NEW_WINDOW_DAYS = 7;
const SEEN_KEY = "workbench.memorySeen";
const SEEN_MAX = 1000;

/**
 * Parses one day file:
 *   2026-12-16 / ========== / "## project" sections / "- [HH:MM] agent@host: text" entries
 * with indented continuation lines.
 */
export function parseLog(date: string, content: string): MemoryEntry[] {
  const out: MemoryEntry[] = [];
  let project = "";
  let cur: MemoryEntry | null = null;
  for (const line of content.split("\n")) {
    if (line.startsWith("## ")) {
      cur = null;
      project = line.slice(3).trim();
      continue;
    }
    const m = line.match(/^- (?:\[?(\d\d:\d\d)\]? )?(?:(\S+@\S+): )?(.*)$/);
    if (m) {
      cur = { date, project, time: m[1] ?? "", who: m[2] ?? "", text: m[3], key: `${date} ${project} ${line}` };
      out.push(cur);
    } else if (cur && line.startsWith("  ")) {
      cur.text += `\n${line.slice(2)}`;
    } else {
      cur = null;
    }
  }
  return out;
}

/** Entries from the last `days` day files, oldest first. */
export async function loadRecent(root: MemoryRoot, days: number): Promise<MemoryEntry[]> {
  const names = (await api.listDir(`${root.dir}/log`, root.machine).catch(() => [] as string[]))
    .filter((n) => /^\d{4}-\d\d-\d\d\.md$/.test(n))
    .sort()
    .slice(-days);
  const texts = await Promise.all(
    names.map((n) => api.fileReadText(`${root.dir}/log/${n}`, root.machine).catch(() => "")),
  );
  return names.flatMap((n, i) => parseLog(n.slice(0, 10), String(texts[i])));
}

export function seenKeys(): Set<string> {
  try {
    const arr = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]");
    return new Set(Array.isArray(arr) ? arr.map(String) : []);
  } catch {
    return new Set();
  }
}

export function markSeen(keys: string[]) {
  const unique = [...new Set([...seenKeys(), ...keys])].slice(-SEEN_MAX);
  localStorage.setItem(SEEN_KEY, JSON.stringify(unique));
  notifyMemoryChanged();
}

export function unseen(entries: MemoryEntry[]): MemoryEntry[] {
  const seen = seenKeys();
  return entries.filter((e) => !seen.has(e.key));
}

export function todayLogName(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.md`;
}

// Tiny change bus so the sidebar row refreshes without DOM listeners.
const listeners = new Set<() => void>();
export function onMemoryChanged(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
export function notifyMemoryChanged() {
  for (const fn of [...listeners]) fn();
}

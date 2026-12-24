import type { HcTerminal } from "../api";

const SHELLS = new Set(["sh", "bash", "zsh", "fish", "dash", "ksh", "nu", "tcsh", "csh", "login"]);

/** What would end with these terminals: programs in the foreground, and agents started from them. */
export function runningWork(addresses: Iterable<string>, terminals: HcTerminal[]): string[] {
  const stop = new Set(addresses);
  const out: string[] = [];
  for (const t of terminals) {
    if (t.state !== "live") continue;
    if (stop.has(t.address)) {
      const name = (t.foreground?.name ?? "").replace(/^-/, "").split("/").pop()!;
      if (name && !SHELLS.has(name)) out.push(name);
    } else if (t.parent && stop.has(t.parent)) {
      out.push(`${t.agent || "a program"} (started from here)`);
    }
  }
  return out;
}

/** "make, ssh and 2 more" */
export function listWork(work: string[]): string {
  if (work.length > 3) return `${work.slice(0, 2).join(", ")} and ${work.length - 2} more`;
  return work.length > 1 ? `${work.slice(0, -1).join(", ")} and ${work[work.length - 1]}` : (work[0] ?? "");
}

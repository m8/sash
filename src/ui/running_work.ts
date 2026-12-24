import type { HcTerminal } from "../api";

/** The live agents and programs that were started from this terminal: they may need it. */
export const startedFrom = (address: string, terminals: HcTerminal[]): string[] =>
  terminals.filter((t) => t.state === "live" && t.parent === address).map((t) => `${t.agent || "a program"} (started from here)`);

/** "make, ssh and 2 more" */
export function listWork(work: string[]): string {
  if (work.length > 3) return `${work.slice(0, 2).join(", ")} and ${work.length - 2} more`;
  return work.length > 1 ? `${work.slice(0, -1).join(", ")} and ${work[work.length - 1]}` : (work[0] ?? "");
}

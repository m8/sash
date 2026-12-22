import { basename, type HcTerminal } from "../api";
import { collectLeafIds, store, type PaneModel, type ViewModel } from "../store";
import type { UiIconName } from "./icons";
import { cleanAgentTitle } from "./sidebar";

// Names that Sash gives to a new View. Any other name comes from the user and is shown as it is.
const AUTO_NAME = /^(Main|Shell|Claude|Antigravity|View \d+)$/;

const panesOf = (v: ViewModel): PaneModel[] => collectLeafIds(v.root).map((id) => v.panes[id]).filter(Boolean);

/** The name on a View's tab: the user's name, else the first agent's task, the open file, or the shell's folder. */
export function viewName(v: ViewModel, terminals: HcTerminal[] = store.state.terminals): string {
  if (!AUTO_NAME.test(v.name)) return v.name;
  const panes = panesOf(v);
  const termOf = (p: PaneModel) =>
    p.type === "terminal" && p.address ? terminals.find((t) => t.address === p.address) : undefined;
  for (const p of panes) {
    if (p.type !== "terminal" || !p.isAgent) continue;
    const t = termOf(p);
    const task = cleanAgentTitle(t?.title || t?.status_msg, p.agent);
    return task ? `${p.title}: ${task}` : p.title;
  }
  for (const p of panes) {
    if (p.type === "docs") {
      const doc = p.docs.find((d) => d.id === p.activeDocId) ?? p.docs[0];
      if (doc) return doc.title;
    }
  }
  for (const p of panes) {
    if (p.type === "custom") return p.title;
    if (p.type !== "terminal") continue;
    const t = termOf(p);
    const cwd = t?.foreground?.cwd || t?.cwd || p.cwd;
    if (cwd) return basename(cwd);
  }
  return v.name;
}

/** One icon per pane, in layout order. */
export function viewIcons(v: ViewModel): UiIconName[] {
  return panesOf(v).map((p) =>
    p.type === "docs" ? "files" : p.type === "custom" ? "puzzle" : p.isAgent ? "agent" : "terminal",
  );
}

/** The mark on a View's tab. "done": an agent finished while another View was open. */
export function viewStage(
  v: ViewModel,
  terminals: HcTerminal[],
  isUnseen: (t: HcTerminal) => boolean,
): "blocked" | "working" | "done" | "" {
  const byAddr = new Map(terminals.map((t) => [t.address, t]));
  const terms = Object.values(v.panes).flatMap((p) => {
    const t = p.type === "terminal" && p.address ? byAddr.get(p.address) : undefined;
    return t ? [t] : [];
  });
  if (terms.some((t) => t.status === "blocked" || t.status === "error")) return "blocked";
  if (terms.some((t) => t.status === "working")) return "working";
  return terms.some(isUnseen) ? "done" : "";
}

import { basename, type HcTerminal } from "../api";
import { collectLeafIds, store, type PaneModel, type ViewModel } from "../store";
import { fileTypeIcon, uiIcon } from "./icons";
import { cleanAgentTitle } from "./sidebar";

// Names that Sash gives to a new View. Any other name comes from the user and is shown as it is.
const AUTO_NAME = /^(Main|Shell|Claude|Antigravity|View \d+)$/;

const panesOf = (v: ViewModel): PaneModel[] => collectLeafIds(v.root).map((id) => v.panes[id]).filter(Boolean);

/** The pane that stands for its View: the first agent, else the first open file, else the first pane. */
function leadPane(v: ViewModel): PaneModel | undefined {
  const panes = panesOf(v);
  return (
    panes.find((p) => p.type === "terminal" && p.isAgent) ??
    panes.find((p) => p.type === "docs" && p.docs.length > 0) ??
    panes[0]
  );
}

const openDoc = (p: PaneModel) =>
  p.type === "docs" ? (p.docs.find((d) => d.id === p.activeDocId) ?? p.docs[0]) : undefined;

/**
 * The name of a View: the user's name, else the agent's task, the open file, or the shell's folder.
 * `short` leaves out the agent's name, for the tab, where an icon says that it is an agent.
 */
export function viewName(v: ViewModel, terminals: HcTerminal[] = store.state.terminals, short = false): string {
  const p = leadPane(v);
  if (!p || !AUTO_NAME.test(v.name)) return v.name;
  if (p.type === "docs") return openDoc(p)?.title ?? v.name;
  if (p.type === "custom") return p.title;
  const t = p.address ? terminals.find((x) => x.address === p.address) : undefined;
  if (p.isAgent) {
    const task = cleanAgentTitle(t?.title || t?.status_msg, p.agent);
    return !task ? p.title : short ? task : `${p.title}: ${task}`;
  }
  const cwd = t?.foreground?.cwd || t?.cwd || p.cwd;
  return cwd ? basename(cwd) : v.name;
}

/** The icon on a View's tab, as SVG: a robot, a terminal, or the icon of the open file. */
export function viewIcon(v: ViewModel): string {
  const p = leadPane(v);
  const doc = p && openDoc(p);
  if (doc) return fileTypeIcon(doc.title, false);
  if (p?.type === "custom") return uiIcon("puzzle", 16);
  return uiIcon(p?.type === "terminal" && p.isAgent ? "agent" : "terminal", 16);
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

import { agentShortName, basename, isAgentTerminal, type HcTerminal } from "../api";
import { collectPaneIds, store, type PaneModel, type ViewModel } from "../store";
import { isHelpersPane, paneAddresses } from "../panes/helpers";
import { fileTypeIcon, uiIcon } from "./icons";
import { cleanAgentTitle } from "./sidebar";

// Names that Sash gives to a new View. Any other name comes from the user and is shown as it is.
const AUTO_NAME = /^(Main|Shell|Claude|Antigravity|codex|View \d+)$/;

const panesOf = (v: ViewModel): PaneModel[] => collectPaneIds(v.root).map((id) => v.panes[id]).filter(Boolean);

const termOf = (p: PaneModel, terminals: HcTerminal[]) =>
  p.type === "terminal" && p.address ? terminals.find((t) => t.address === p.address) : undefined;

/** An agent pane, or a shell in which the user started an agent: hc knows the program that runs now. */
export function isAgentPane(p: PaneModel, terminals: HcTerminal[]): boolean {
  if (p.type !== "terminal" || p.program) return false;
  const t = termOf(p, terminals);
  return p.isAgent || Boolean(t && isAgentTerminal(t));
}

const AGENT_LABELS: Record<string, string> = { claude: "Claude", agy: "Antigravity", codex: "Codex" };

/** The pane that stands for its View: the first agent, else the first open file, else the first pane. */
function leadPane(v: ViewModel, terminals: HcTerminal[]): PaneModel | undefined {
  const panes = panesOf(v);
  return (
    panes.find((p) => isAgentPane(p, terminals)) ??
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
  const p = leadPane(v, terminals);
  return p && AUTO_NAME.test(v.name) ? paneName(p, terminals, short) || v.name : v.name;
}

/** What a pane shows: the agent's task, the open file, or the shell's folder. */
export function paneName(p: PaneModel, terminals: HcTerminal[], short = false): string {
  if (p.type === "docs") return openDoc(p)?.title ?? "";
  if (p.type === "custom" || p.program) return p.title;
  const t = termOf(p, terminals);
  if (isAgentPane(p, terminals)) {
    const agent = agentShortName(t?.agent || p.agent);
    const label = p.isAgent ? p.title : (AGENT_LABELS[agent] ?? agent);
    const task = cleanAgentTitle(t?.title || t?.status_msg, agent);
    return !task ? label : short ? task : `${label}: ${task}`;
  }
  const cwd = t?.foreground?.cwd || t?.cwd || p.cwd;
  return cwd ? basename(cwd) : "";
}

/** An agent that has no pane, for a list: its name and its task. */
export function agentLabel(t: HcTerminal): string {
  const agent = agentShortName(t.agent);
  const task = cleanAgentTitle(t.title || t.status_msg, agent);
  return [AGENT_LABELS[agent] ?? agent, task || t.name || t.address].join(": ");
}

/** The icon on a View's tab, as SVG: a robot, a terminal, or the icon of the open file. */
export function viewIcon(v: ViewModel, terminals: HcTerminal[] = store.state.terminals): string {
  const p = leadPane(v, terminals);
  const doc = p && openDoc(p);
  if (doc) return fileTypeIcon(doc.title, false);
  return p ? paneIcon(p, terminals, 16) : uiIcon("terminal", 16);
}

/** The icon of a terminal or extension pane. */
export function paneIcon(p: PaneModel, terminals: HcTerminal[], size: number): string {
  if (p.type === "custom") return uiIcon(isHelpersPane(p) ? "agent" : "puzzle", size);
  return uiIcon(isAgentPane(p, terminals) ? "agent" : "terminal", size);
}

/** The mark on a View's tab. "done": an agent finished while another View was open. */
export function viewStage(
  v: ViewModel,
  terminals: HcTerminal[],
  isUnseen: (t: HcTerminal) => boolean,
): "blocked" | "working" | "done" | "" {
  const byAddr = new Map(terminals.map((t) => [t.address, t]));
  const terms = Object.values(v.panes)
    .flatMap((p) => paneAddresses(p, terminals, store.state.views))
    .flatMap((a) => byAddr.get(a) ?? []);
  return agentStage(terms, isUnseen);
}

/** The most urgent state of these agents. */
export function agentStage(terms: HcTerminal[], isUnseen: (t: HcTerminal) => boolean): "blocked" | "working" | "done" | "" {
  if (terms.some((t) => t.status === "blocked" || t.status === "error")) return "blocked";
  if (terms.some((t) => t.status === "working")) return "working";
  return terms.some(isUnseen) ? "done" : "";
}

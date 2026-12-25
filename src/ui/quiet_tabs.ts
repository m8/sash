import { isAgentTerminal, type HcTerminal } from "../api";
import { paneAddresses } from "../panes/helpers";
import { unsavedDocs } from "../panes/unsaved";
import { store, type ViewModel } from "../store";
import { h } from "./dom";
import { uiIcon } from "./icons";
import { openModal } from "./modal";
import { formatShortAge } from "./sidebar";
import { viewIcon, viewName } from "./view_label";

// A View is quiet when for two hours the user has not looked at it and nothing ran in it.

export const QUIET_MS = 2 * 3_600_000;
const KEY = "sash.viewSeen.v1";

let on = true;
/** Off with its extension: then no tab counts as quiet. */
export const setQuietOn = (v: boolean) => {
  on = v;
};

/** View id → when the user last looked at it, or something last ran in it. */
let seen: Record<string, number> = {};
try {
  const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}");
  if (saved && typeof saved === "object") seen = saved;
} catch {}

const termsOf = (v: ViewModel, terminals: HcTerminal[]) => {
  const at = new Set(Object.values(v.panes).flatMap((p) => paneAddresses(p, terminals, store.state.views)));
  // With the agents and programs that were started from there.
  return { at, terms: terminals.filter((t) => t.state === "live" && (at.has(t.address) || at.has(t.parent ?? ""))) };
};

/** An agent at work, or a program that runs in a shell. */
const isBusy = (t: HcTerminal) => (t.status ? t.status === "working" : isAgentTerminal(t));

/** Notes which Views are looked at or busy now. Called on every draw and once a minute. */
export function noteViews(now = Date.now()) {
  const { views, terminals, activeViewId } = store.state;
  const next: Record<string, number> = {};
  let changed = Object.keys(seen).length !== views.length;
  for (const v of views) {
    const live = (v.id === activeViewId && document.hasFocus()) || termsOf(v, terminals).terms.some((t) => !t.offline && isBusy(t));
    const old = seen[v.id];
    // Half a minute is exact enough, and it does not write on every draw.
    next[v.id] = old === undefined || (live && now - old > 30_000) ? now : old;
    if (next[v.id] !== old) changed = true;
  }
  if (!changed) return;
  seen = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(seen));
  } catch {}
}

/** Since when a View is quiet. Null when it is not, or when that is not known. */
export function quietSince(v: ViewModel, now = Date.now()): number | null {
  const { terminals, activeViewId } = store.state;
  if (!on || !v.root || v.id === activeViewId || seen[v.id] === undefined) return null;
  const { at, terms } = termsOf(v, terminals);
  if (at.size > 0 && terminals.length === 0) return null; // hc has not answered yet
  if (terms.some((t) => t.offline || isBusy(t))) return null;
  // An agent may have finished while Sash was closed.
  const since = Math.max(seen[v.id], ...terms.map((t) => t.status_ms ?? 0));
  return now - since >= QUIET_MS ? since : null;
}

/** The quiet Views of all Spaces that are not archived, the oldest first. */
export function quietViews(now = Date.now()): { view: ViewModel; since: number }[] {
  const shown = new Set(store.state.spaces.filter((s) => !s.hidden).map((s) => s.id));
  return store.state.views
    .flatMap((view) => {
      const since = shown.has(view.spaceId) ? quietSince(view, now) : null;
      return since === null ? [] : [{ view, since }];
    })
    .sort((a, b) => a.since - b.since);
}

/** What the user should know before closing it. */
function stateOf(v: ViewModel, isUnseen: (t: HcTerminal) => boolean): string {
  const { terms } = termsOf(v, store.state.terminals);
  if (unsavedDocs(store.docIds({ viewId: v.id })).length > 0) return "Unsaved text";
  if (terms.some((t) => t.status === "blocked" || t.status === "error")) return "Waiting for you";
  return terms.some(isUnseen) ? "Finished, not seen" : "";
}

/** The list of quiet tabs: a click opens one, the cross closes it. */
export function openQuietModal(opts: { isUnseen: (t: HcTerminal) => boolean; closeView: (viewId: string) => void }) {
  // Not in the capture phase: closing a tab can ask a question, and that dialog gets Escape first.
  const { modal, close } = openModal("quiet-modal", "Quiet tabs", { capture: false, onClose: () => unsub() });
  const list = h("div", "quiet-list");
  modal.append(h("div", "set-desc", { textContent: "Not looked at for 2 hours, and nothing is running." }), list);

  let lastSig = "";
  const draw = () => {
    const rows = quietViews().map(({ view, since }) => ({
      id: view.id,
      icon: viewIcon(view),
      name: viewName(view),
      space: store.state.spaces.find((s) => s.id === view.spaceId)?.name ?? "",
      state: stateOf(view, opts.isUnseen),
      age: formatShortAge(since),
    }));
    if (rows.length === 0) return close();
    // Only when they change: a rebuild between mouse press and release loses the click.
    const sig = JSON.stringify(rows);
    if (sig === lastSig) return;
    lastSig = sig;
    list.replaceChildren(
      ...rows.map((r) => {
        const row = h("div", "quiet-row", { title: "Click to open" });
        const cross = h("button", "icon-btn", { innerHTML: uiIcon("close", 12), title: "Close tab" });
        cross.onclick = (e) => {
          e.stopPropagation();
          opts.closeView(r.id);
        };
        row.onclick = () => {
          close();
          store.selectView(r.id);
        };
        row.append(
          h("span", "quiet-icon", { innerHTML: r.icon }),
          h("span", "quiet-name", { textContent: r.name }),
          h("span", "quiet-meta", { textContent: [r.state, r.space].filter(Boolean).join(" · ") }),
          h("span", "quiet-age", { textContent: r.age }),
          cross,
        );
        return row;
      }),
    );
  };
  const unsub = store.subscribe(draw);
  draw();
}

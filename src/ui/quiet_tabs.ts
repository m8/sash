import { isAgentTerminal, type HcTerminal } from "../api";
import { paneAddresses } from "../panes/helpers";
import { unsavedDocs } from "../panes/unsaved";
import { store, type SpaceModel, type ViewModel } from "../store";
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

/** View or Space id → when the user last looked at it, or something last ran in it. */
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

/** Notes which Views and Spaces are looked at or busy now. Called on every draw and once a minute. */
export function noteViews(now = Date.now()) {
  const { views, spaces, terminals, activeViewId, activeSpaceId } = store.state;
  const next: Record<string, number> = {};
  let changed = Object.keys(seen).length !== views.length + spaces.length;
  const note = (id: string, live: boolean) => {
    const old = seen[id];
    // Half a minute is exact enough, and it does not write on every draw.
    next[id] = old === undefined || (live && now - old > 30_000) ? now : old;
    if (next[id] !== old) changed = true;
  };
  const here = document.hasFocus();
  for (const v of views) note(v.id, (here && v.id === activeViewId) || termsOf(v, terminals).terms.some((t) => !t.offline && isBusy(t)));
  for (const sp of spaces) note(sp.id, here && sp.id === activeSpaceId);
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

/** Since when a whole Space is quiet: all its tabs are, and nothing runs in its folder without a tab. Null when it is not. */
export function quietSpaceSince(sp: SpaceModel, now = Date.now()): number | null {
  const { terminals, activeSpaceId } = store.state;
  if (!on || sp.hidden || sp.memory || sp.id === activeSpaceId) return null;
  const ages = store.viewsInSpace(sp.id).map((v) => (v.root ? quietSince(v, now) : (seen[v.id] ?? null)));
  ages.push(seen[sp.id] ?? null);
  if (ages.some((a) => a === null)) return null;
  if (terminals.some((t) => t.state === "live" && (t.offline || isBusy(t)) && store.matchSpaceForTerminal(t)?.id === sp.id)) return null;
  const since = Math.max(...(ages as number[]));
  return now - since >= QUIET_MS ? since : null;
}

interface QuietGroup {
  space: SpaceModel;
  /** Set when the whole Space is quiet. */
  since: number | null;
  tabs: { view: ViewModel; since: number }[];
}

/** The quiet tabs by Space, and the quiet Spaces without a tab. Whole Spaces first, then the oldest. */
export function quietGroups(now = Date.now()): QuietGroup[] {
  const tabs = quietViews(now);
  const age = (g: QuietGroup) => g.since ?? g.tabs[0].since;
  return store.state.spaces
    .map((space) => ({ space, since: quietSpaceSince(space, now), tabs: tabs.filter((t) => t.view.spaceId === space.id) }))
    .filter((g) => g.since !== null || g.tabs.length > 0)
    .sort((a, b) => Number(b.since !== null) - Number(a.since !== null) || age(a) - age(b));
}

/** Quiet tabs, and quiet Spaces that have none. */
export const quietCount = () => quietGroups().reduce((n, g) => n + (g.tabs.length || 1), 0);

/** The list by Space: a click opens a tab or a Space, the cross closes a tab, and a quiet Space can be archived. */
export function openQuietModal(opts: { isUnseen: (t: HcTerminal) => boolean; closeView: (viewId: string) => void }) {
  // Not in the capture phase: closing a tab can ask a question, and that dialog gets Escape first.
  const { modal, close } = openModal("quiet-modal", "Quiet tabs and Spaces", { capture: false, onClose: () => unsub() });
  const list = h("div", "quiet-list");
  modal.append(h("div", "set-desc", { textContent: "Not looked at for 2 hours, and nothing is running." }), list);

  const rowOf = (className: string, name: string, meta: string, age: string, onOpen: () => void, icon = "") => {
    const row = h("div", `quiet-row ${className}`.trim(), { title: "Click to open" });
    row.onclick = () => {
      close();
      onOpen();
    };
    if (icon) row.append(h("span", "quiet-icon", { innerHTML: icon }));
    row.append(
      h("span", "quiet-name", { textContent: name }),
      h("span", "quiet-meta", { textContent: meta }),
      h("span", "quiet-age", { textContent: age }),
    );
    return row;
  };
  const act = (btn: HTMLButtonElement, run: () => void) => {
    btn.onclick = (e) => {
      e.stopPropagation();
      run();
    };
    return btn;
  };

  let lastSig = "";
  const draw = () => {
    const groups = quietGroups().map((g) => ({
      id: g.space.id,
      name: g.space.name,
      machine: g.space.machine ?? "",
      age: g.since === null ? "" : formatShortAge(g.since),
      // Archiving would remove the pin.
      canArchive: g.since !== null && !g.space.pinned,
      tabs: g.tabs.map(({ view, since }) => ({
        id: view.id,
        icon: viewIcon(view),
        name: viewName(view),
        state: stateOf(view, opts.isUnseen),
        age: formatShortAge(since),
      })),
    }));
    if (groups.length === 0) return close();
    // Only when they change: a rebuild between mouse press and release loses the click.
    const sig = JSON.stringify(groups);
    if (sig === lastSig) return;
    lastSig = sig;
    list.replaceChildren(
      ...groups.flatMap((g) => {
        const head = rowOf("quiet-space", g.name, g.machine, g.age, () => store.selectSpace(g.id));
        if (g.canArchive) {
          const btn = h("button", "quiet-archive", { textContent: "Archive", title: "Moves the Space to Archived. Its tabs and terminals stay." });
          head.append(act(btn, () => store.setSpaceHidden(g.id, true)));
        }
        const tabs = g.tabs.map((t) => {
          const row = rowOf("", t.name, t.state, t.age, () => store.selectView(t.id), t.icon);
          row.append(act(h("button", "icon-btn", { innerHTML: uiIcon("close", 12), title: "Close tab" }), () => opts.closeView(t.id)));
          return row;
        });
        return [head, ...tabs];
      }),
    );
  };
  const unsub = store.subscribe(draw);
  draw();
}

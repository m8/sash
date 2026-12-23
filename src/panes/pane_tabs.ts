import { agentShortName, api, type HcTerminal } from "../api";
import { findLeaf, leafPanes, store, type DocItem, type TabRef, type ViewModel } from "../store";
import { h } from "../ui/dom";
import { fileTypeIcon, uiIcon } from "../ui/icons";
import { keyLabel } from "../ui/keymap";
import { createMenu } from "../ui/menu";
import { guardUnsaved } from "../ui/unsaved_guard";
import { restoreScroll, trackScroll } from "../ui/scroll_place";
import { revealOffset } from "../ui/scroll_strip";
import { unsavedDocs } from "./unsaved";
import { paneIcon, paneName } from "../ui/view_label";
import { activeHelper, helpersOf, isHelpersPane } from "./helpers";

// The tabs in a pane's title bar. A place in the layout can hold several panes, and a file pane or the
// pane of started agents shows several things itself. Here all of them are one row of tabs.

export interface PaneTab extends TabRef {
  title: string;
  /** Shown when the mouse rests on the tab. */
  tip: string;
  icon: string;
  front: boolean;
  preview?: boolean;
  /** The folder of a file, when another tab of the row has the same name. */
  folder?: string;
  /** "working", "blocked" or "done", for an agent. */
  stage?: string;
}

export interface TabActions {
  /** The mark for an agent, e.g. "blocked". */
  stage: (t: HcTerminal) => string;
  closePane: (paneId: string) => void;
  paneMenu: (paneId: string, x: number, y: number) => void;
}

const docIcon = (doc: DocItem) => {
  if (doc.kind === "pdf") return uiIcon("filePdf", 13);
  if (doc.kind === "diff") return uiIcon("diff", 13);
  return fileTypeIcon(doc.title, false, false);
};

/** All tabs at the place of a pane, left to right. */
export function tabsOf(view: ViewModel, paneId: string, stage: TabActions["stage"] = () => ""): PaneTab[] {
  const { terminals, views } = store.state;
  const leaf = findLeaf(view.root, paneId) ?? { kind: "leaf" as const, paneId };
  const names = leafPanes(leaf).flatMap((id) => {
    const p = view.panes[id];
    return p?.type === "docs" ? p.docs.map((d) => d.title) : [];
  });
  const isDouble = (name: string) => names.indexOf(name) !== names.lastIndexOf(name);
  return leafPanes(leaf).flatMap((id): PaneTab[] => {
    const p = view.panes[id];
    const shown = id === leaf.paneId;
    if (!p) return [];
    if (p.type === "docs") {
      return p.docs.map((d) => ({
        paneId: id,
        docId: d.id,
        title: d.title,
        tip: `${d.machine ? `${d.machine}:` : ""}${d.path}${d.preview ? "\nPreview tab · double-click to pin" : ""}`,
        icon: docIcon(d),
        front: shown && d.id === p.activeDocId,
        preview: Boolean(d.preview),
        folder: isDouble(d.title) ? d.path.split("/").at(-2) : undefined,
      }));
    }
    if (isHelpersPane(p)) {
      const helpers = helpersOf(String(p.props.parent), terminals, views);
      const front = activeHelper(p, helpers);
      return helpers.map((t) => ({
        paneId: id,
        address: t.address,
        title: t.name || t.address,
        tip: [t.title, agentShortName(t.agent), t.address, t.status].filter(Boolean).join(" · "),
        icon: uiIcon("agent", 13),
        front: shown && t === front,
        stage: stage(t),
      }));
    }
    const t = p.type === "terminal" && p.address ? terminals.find((x) => x.address === p.address) : undefined;
    const title = paneName(p, terminals, true);
    return [{ paneId: id, title, tip: [title, p.type === "terminal" && p.address].filter(Boolean).join("\n"), icon: paneIcon(p, terminals, 13), front: shown, stage: t && stage(t) }];
  });
}

/** Brings a tab to the front. */
export function selectTab(viewId: string, tab: TabRef) {
  if (tab.docId) store.selectDoc(viewId, tab.paneId, tab.docId);
  else if (tab.address) store.selectHelper(viewId, tab.paneId, tab.address);
  else store.focusPane(viewId, tab.paneId);
}

/** Closes files of one pane, after a question when one has unsaved text. */
export const closeDocs = (viewId: string, paneId: string, ids: string[]) =>
  void guardUnsaved(ids, () => {
    const pane = store.state.views.find((v) => v.id === viewId)?.panes[paneId];
    if (pane?.type === "docs" && pane.docs.every((d) => ids.includes(d.id))) {
      store.rememberClosed(viewId, paneId); // all tabs at once: undo close brings all of them back
      store.closePane(viewId, paneId);
      return;
    }
    for (const id of ids) store.closeDoc(viewId, paneId, id);
  });

/** The row of tabs for the title bar of `paneId`. `sync` draws it and returns the tabs. */
export function createTabBar(viewId: string, paneId: string, actions: TabActions) {
  const el = h("div", "doc-tabs-scroll");
  let lastSig = "";
  let lastFront = "";
  const untrackScroll = trackScroll(el);
  let menuEl: HTMLElement | null = null;

  const closeMenu = () => {
    menuEl?.remove();
    menuEl = null;
    window.removeEventListener("click", closeMenu);
  };

  const showDocMenu = (x: number, y: number, tab: PaneTab) => {
    document.querySelectorAll(".ctx-menu").forEach((m) => m.remove());
    closeMenu();
    const view = store.state.views.find((v) => v.id === viewId);
    const pane = view?.panes[tab.paneId];
    if (!view || pane?.type !== "docs") return;
    const at = pane.docs.findIndex((d) => d.id === tab.docId);
    if (at < 0) return;
    const { id, ...doc } = pane.docs[at];
    const ids = pane.docs.map((d) => d.id);
    const close = (which: string[]) => closeDocs(viewId, pane.id, which);
    const { el: menu, item, sep } = createMenu(closeMenu, { left: Math.min(x, window.innerWidth - 205), top: y });

    if (doc.preview) item("Keep Open", () => store.pinDoc(viewId, pane.id, id));
    if (tabsOf(view, pane.id).length > 1) item("Move to Own Pane", () => store.moveTab(viewId, tab, pane.id, "right"));
    item("Open in Split", () => store.openDoc(doc, { spaceId: view.spaceId, splitNewPane: true }));
    sep();
    item("Copy Path", () => void api.clipboardWrite(doc.path));
    const root = store.state.spaces.find((s) => s.id === view.spaceId)?.cwd.replace(/\/+$/, "");
    if (root && doc.path.startsWith(`${root}/`)) {
      item("Copy Relative Path", () => void api.clipboardWrite(doc.path.slice(root.length + 1)));
    }
    sep();
    item("Close", () => close([id]), "", keyLabel("doc.close"));
    if (ids.length > 1) item("Close Others", () => close(ids.filter((d) => d !== id)));
    if (at < ids.length - 1) item("Close to the Right", () => close(ids.slice(at + 1)));
    if (ids.length > 1) item("Close All", () => close(ids));

    document.body.appendChild(menu);
    menu.style.top = `${Math.min(y, Math.max(8, window.innerHeight - menu.offsetHeight - 8))}px`;
    menuEl = menu;
    window.addEventListener("click", closeMenu);
  };

  const draw = (t: PaneTab) => {
    const tab = h("div", `doc-tab${t.front ? " active" : ""}${t.preview ? " preview" : ""}`, { title: t.tip });
    tab.dataset.tabPane = t.paneId;
    if (t.docId) {
      tab.dataset.docId = t.docId;
      tab.classList.toggle("unsaved", unsavedDocs([t.docId]).length > 0);
    }
    if (t.address) tab.dataset.address = t.address;
    tab.append(
      h("span", `doc-tab-icon ${t.stage ?? ""}`.trim(), { innerHTML: t.icon }),
      h("span", "doc-tab-title", { textContent: t.title }),
    );
    if (t.folder) tab.append(h("span", "doc-tab-folder", { textContent: t.folder }));
    tab.onclick = () => selectTab(viewId, t);
    if (t.docId) tab.ondblclick = () => store.pinDoc(viewId, t.paneId, t.docId!);
    tab.oncontextmenu = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (t.docId) showDocMenu(e.clientX, e.clientY, t);
      else if (!t.address) actions.paneMenu(t.paneId, e.clientX, e.clientY);
    };
    if (t.address) return tab; // a started agent ends with its work, not with its tab

    const closeTab = () => (t.docId ? closeDocs(viewId, t.paneId, [t.docId]) : actions.closePane(t.paneId));
    const close = h("button", "tab-close", { innerHTML: uiIcon("close", 11) });
    close.onclick = (e) => {
      e.stopPropagation();
      closeTab();
    };
    tab.append(close);
    // Middle-click closes the tab
    tab.onmousedown = (e) => {
      if (e.button === 1) e.preventDefault();
    };
    tab.onauxclick = (e) => {
      if (e.button !== 1) return;
      e.preventDefault();
      e.stopPropagation();
      closeTab();
    };
    return tab;
  };

  /** Scrolls the row so that the tab in front is visible. */
  const reveal = () => {
    const tab = el.querySelector<HTMLElement>(".doc-tab.active");
    if (tab) el.scrollLeft = revealOffset(el.scrollLeft, el.clientWidth, tab.offsetLeft - el.offsetLeft, tab.offsetWidth);
  };

  return {
    el,
    reveal,
    sync: (): PaneTab[] => {
      const view = store.state.views.find((v) => v.id === viewId);
      const tabs = view ? tabsOf(view, paneId, actions.stage) : [];
      // Only when they change: a rebuild between mouse press and release loses the click.
      const sig = JSON.stringify(tabs);
      if (sig !== lastSig) {
        lastSig = sig;
        el.replaceChildren(...tabs.map(draw));
        // Not on every change: the user may have scrolled to another tab.
        const at = tabs.findIndex((t) => t.front);
        const front = `${tabs.length}:${tabs[at]?.paneId}:${tabs[at]?.docId ?? tabs[at]?.address ?? ""}`;
        if (front !== lastFront) {
          lastFront = front;
          requestAnimationFrame(reveal); // the pane may not be in the page yet
        } else restoreScroll(el.parentElement ?? el);
      }
      return tabs;
    },
    dispose: () => {
      closeMenu();
      untrackScroll();
    },
  };
}
export type TabBar = ReturnType<typeof createTabBar>;

import { store, type DocItem, type PaneModel } from "../store";
import { getPanePlugin, type PaneContext, type PaneInstance } from "./registry";
import { uiIcon } from "../ui/icons";
import { guardUnsaved } from "../ui/unsaved_guard";
import { h } from "../ui/dom";
import { restoreScroll } from "../ui/scroll_place";
import { closeDocs, createTabBar, type TabActions } from "./pane_tabs";

export interface DocGroupHandle {
  frame: HTMLDivElement;
  header: HTMLDivElement;
  sync: (
    pane: Extract<PaneModel, { type: "docs" }>,
    focused: boolean,
    zoomInfo?: { zoomed: boolean; totalPanes: number },
  ) => void;
  resize: () => void;
  focus: () => void;
  setVisible: (visible: boolean) => void;
  dispose: () => void;
}

interface MountedDoc {
  el: HTMLDivElement;
  instance: PaneInstance;
  lastLine?: number;
  hasPlugin: boolean;
}

/** The pane that holds the viewer of each open tab. A tab that moves takes its viewer along. */
const owners = new Map<string, { paneId: string; close: () => void; release: () => MountedDoc | undefined }>();

const isInOtherPane = (docId: string, paneId: string) =>
  store.state.views.some((v) =>
    Object.values(v.panes).some((p) => p.id !== paneId && p.type === "docs" && p.docs.some((d) => d.id === docId)),
  );

export function createDocGroupPane(
  viewId: string,
  paneId: string,
  cbs: {
    openPdf: (path: string, machine: string | null, split?: boolean) => void;
    onSplit: (dir: "row" | "col") => void;
    onNewTab: () => void;
    tabs: TabActions;
  },
): DocGroupHandle {
  const frame = h("div", "pane-frame");
  frame.dataset.paneId = paneId;
  frame.addEventListener("mousedown", () => store.focusPane(viewId, paneId));

  const header = h("div", "doc-tabs-bar");

  const tabBar = createTabBar(viewId, paneId, cbs.tabs);

  const zoomPill = h("button", "pane-zoom-pill", { type: "button" });
  zoomPill.style.display = "none";
  zoomPill.title = "Show all panes (Ctrl+Shift+Z)";
  zoomPill.onclick = (e) => {
    e.stopPropagation();
    store.toggleZoomPane(viewId);
  };

  const actions = h("div", "pane-actions");

  const newTab = h("button", "icon-btn pane-act", { innerHTML: uiIcon("plus", 13), title: "New terminal tab" });
  newTab.onclick = (e) => {
    e.stopPropagation();
    cbs.onNewTab();
  };

  const splitR = h("button", "icon-btn pane-act", {
    innerHTML: uiIcon("splitRight", 13),
    title: "Split right with terminal",
  });
  splitR.onclick = (e) => {
    e.stopPropagation();
    cbs.onSplit("row");
  };

  const splitD = h("button", "icon-btn pane-act", {
    innerHTML: uiIcon("splitDown", 13),
    title: "Split down with terminal",
  });
  splitD.onclick = (e) => {
    e.stopPropagation();
    cbs.onSplit("col");
  };

  const zoomBtn = h("button", "icon-btn pane-act", {
    innerHTML: uiIcon("winMax", 12),
    title: "Zoom pane (Ctrl+Shift+Z)",
  });
  zoomBtn.style.display = "none";
  zoomBtn.onclick = (e) => {
    e.stopPropagation();
    store.focusPane(viewId, paneId);
    store.toggleZoomPane(viewId);
  };

  const closePaneBtn = h("button", "icon-btn pane-act pane-close", { innerHTML: uiIcon("close", 13), title: "Close pane" });
  closePaneBtn.onclick = (e) => {
    e.stopPropagation();
    void guardUnsaved([...mountedDocs.keys()], () => {
      store.rememberClosed(viewId, paneId);
      store.closePane(viewId, paneId);
    });
  };

  actions.append(newTab, splitR, splitD, zoomBtn, closePaneBtn);
  header.append(tabBar.el, zoomPill, actions);
  header.addEventListener("dblclick", (ev) => {
    if ((ev.target as HTMLElement)?.closest("button, .doc-tab")) return;
    store.focusPane(viewId, paneId);
    store.toggleZoomPane(viewId);
  });

  const body = h("div", "pane-body");

  frame.append(header, body);

  const mountedDocs = new Map<string, MountedDoc>();
  let activeDocId: string | null = null;
  let lastSyncedActiveDocId: string | null = null;
  let groupVisible = true;

  const own = (docId: string, mounted: MountedDoc) => {
    mountedDocs.set(docId, mounted);
    owners.set(docId, {
      paneId,
      close: () => closeDocs(viewId, paneId, [docId]),
      release: () => {
        mountedDocs.delete(docId);
        return mounted;
      },
    });
  };
  /** Ends the viewer of a closed tab. The viewer of a moved tab waits for its new pane. */
  const drop = (docId: string, md: MountedDoc) => {
    if (isInOtherPane(docId, paneId)) return;
    mountedDocs.delete(docId);
    if (owners.get(docId)?.paneId === paneId) owners.delete(docId);
    md.el.remove();
    try {
      md.instance.dispose();
    } catch {}
  };

  const mountDoc = (doc: DocItem) => {
    const moved = owners.get(doc.id)?.release();
    if (moved) {
      body.appendChild(moved.el);
      own(doc.id, moved);
      return;
    }
    const slot = h("div", "doc-slot");
    body.appendChild(slot);

    const plugin = getPanePlugin(doc.kind);
    const ctx: PaneContext = {
      viewId,
      openPdf: cbs.openPdf,
      closeSelf: () => owners.get(doc.id)?.close(),
      pinSelf: () => store.pinDoc(viewId, owners.get(doc.id)?.paneId ?? paneId, doc.id),
    };
    const instance: PaneInstance = plugin
      ? plugin.mount(
          slot,
          {
            id: doc.id,
            type: doc.kind,
            title: doc.title,
            props: {
              path: doc.path,
              machine: doc.machine,
              cwd: doc.cwd ?? "",
              relPath: doc.relPath ?? "",
              rev: doc.rev ?? "",
              isJj: Boolean(doc.isJj),
              line: doc.line ?? 0,
            },
          },
          ctx,
        )
      : { dispose: () => {} };
    if (!plugin) {
      slot.append(h("div", "pdf-status", { textContent: "The viewer for this file is off. Switch it on in Settings, Extensions." }));
    }

    own(doc.id, { el: slot, instance, lastLine: doc.line, hasPlugin: Boolean(plugin) });
  };

  const sync = (
    pane: Extract<PaneModel, { type: "docs" }>,
    focused: boolean,
    zoomInfo?: { zoomed: boolean; totalPanes: number },
  ) => {
    const isZoomed = Boolean(zoomInfo?.zoomed);
    const totalPanes = zoomInfo?.totalPanes ?? 1;
    frame.classList.toggle("focused", focused);
    frame.classList.toggle("zoomed", isZoomed);
    zoomPill.style.display = isZoomed ? "inline-flex" : "none";
    if (isZoomed) {
      zoomPill.innerHTML = `${uiIcon("unzoom", 11)}<span>Zoomed · ${totalPanes} panes</span>`;
    }
    zoomBtn.style.display = totalPanes > 1 ? "inline-flex" : "none";
    zoomBtn.innerHTML = uiIcon(isZoomed ? "unzoom" : "winMax", 12);
    zoomBtn.title = isZoomed ? "Show all panes (Ctrl+Shift+Z)" : "Zoom pane (Ctrl+Shift+Z)";
    activeDocId = pane.activeDocId;

    const liveIds = new Set(pane.docs.map((d) => d.id));
    for (const [did, md] of mountedDocs) {
      if (!liveIds.has(did)) drop(did, md);
    }

    // Each tab has its own close button. One for the pane would also close the terminals next to the files.
    header.classList.toggle("tabbed", tabBar.sync().some((t) => t.paneId !== paneId));
    for (const doc of pane.docs) {
      // The viewer's extension was switched on or off since this tab was mounted: mount it again.
      const old = mountedDocs.get(doc.id);
      if (old && old.hasPlugin !== Boolean(getPanePlugin(doc.kind))) {
        mountedDocs.delete(doc.id);
        owners.delete(doc.id);
        old.el.remove();
        try {
          old.instance.dispose();
        } catch {}
      }
      if (!mountedDocs.has(doc.id)) {
        mountDoc(doc);
      }
      const rec = mountedDocs.get(doc.id)!;
      const isAct = doc.id === pane.activeDocId;
      rec.el.classList.toggle("active", isAct);
      rec.instance.setVisible?.(groupVisible && isAct);
      if (isAct && doc.line && doc.line !== rec.lastLine) {
        rec.lastLine = doc.line;
        rec.instance.revealLine?.(doc.line);
      }
    }

    if (activeDocId && activeDocId !== lastSyncedActiveDocId) {
      lastSyncedActiveDocId = activeDocId;
      restoreScroll(body); // the pane may have moved while this tab was hidden
      requestAnimationFrame(() => mountedDocs.get(activeDocId!)?.instance.resize?.());
    }
  };

  return {
    frame,
    header,
    sync,
    resize: () => {
      tabBar.reveal();
      if (activeDocId) mountedDocs.get(activeDocId)?.instance.resize?.();
    },
    focus: () => {
      if (activeDocId) mountedDocs.get(activeDocId)?.instance.focus?.();
    },
    setVisible: (visible: boolean) => {
      if (groupVisible === visible) return;
      groupVisible = visible;
      for (const [did, md] of mountedDocs) {
        md.instance.setVisible?.(visible && did === activeDocId);
      }
    },
    dispose: () => {
      tabBar.dispose();
      for (const [did, md] of mountedDocs) drop(did, md);
      frame.remove();
    },
  };
}

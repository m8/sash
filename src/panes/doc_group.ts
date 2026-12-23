import { store, type DocItem, type PaneModel } from "../store";
import { getPanePlugin, type PaneContext, type PaneInstance } from "./registry";
import { fileTypeIcon, uiIcon } from "../ui/icons";
import { guardUnsaved } from "../ui/unsaved_guard";
import { h } from "../ui/dom";
import { restoreScroll } from "../ui/scroll_place";
import { keyLabel } from "../ui/keymap";
import { createMenu } from "../ui/menu";
import { api } from "../api";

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
  },
): DocGroupHandle {
  const frame = h("div", "pane-frame");
  frame.dataset.paneId = paneId;
  frame.addEventListener("mousedown", () => store.focusPane(viewId, paneId));

  const header = h("div", "doc-tabs-bar");

  const tabsScroll = h("div", "doc-tabs-scroll");

  const zoomPill = h("button", "pane-zoom-pill", { type: "button" });
  zoomPill.style.display = "none";
  zoomPill.title = "Show all panes (Ctrl+Shift+Z)";
  zoomPill.onclick = (e) => {
    e.stopPropagation();
    store.toggleZoomPane(viewId);
  };

  const actions = h("div", "pane-actions");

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

  const closePaneBtn = h("button", "icon-btn pane-act", { innerHTML: uiIcon("close", 13), title: "Close pane" });
  closePaneBtn.onclick = (e) => {
    e.stopPropagation();
    void guardUnsaved([...mountedDocs.keys()], () => {
      store.rememberClosed(viewId, paneId);
      store.closePane(viewId, paneId);
    });
  };

  actions.append(splitR, splitD, zoomBtn, closePaneBtn);
  header.append(tabsScroll, zoomPill, actions);
  header.addEventListener("dblclick", (ev) => {
    if ((ev.target as HTMLElement)?.closest("button, .doc-tab")) return;
    store.focusPane(viewId, paneId);
    store.toggleZoomPane(viewId);
  });

  const body = h("div", "pane-body");

  frame.append(header, body);

  const mountedDocs = new Map<string, MountedDoc>();
  let tabsSig = "";
  let activeDocId: string | null = null;
  let lastSyncedActiveDocId: string | null = null;
  let groupVisible = true;

  const closeDocs = (ids: string[]) =>
    void guardUnsaved(ids, () => {
      const pane = store.state.views.find((v) => v.id === viewId)?.panes[paneId];
      if (pane?.type === "docs" && pane.docs.every((d) => ids.includes(d.id))) {
        store.rememberClosed(viewId, paneId); // all tabs at once: undo close brings all of them back
        store.closePane(viewId, paneId);
        return;
      }
      for (const id of ids) store.closeDoc(viewId, paneId, id);
    });
  const closeDoc = (docId: string) => closeDocs([docId]);

  const own = (docId: string, mounted: MountedDoc) => {
    mountedDocs.set(docId, mounted);
    owners.set(docId, {
      paneId,
      close: () => closeDoc(docId),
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

  let tabMenu: HTMLElement | null = null;
  const closeTabMenu = () => {
    tabMenu?.remove();
    tabMenu = null;
    window.removeEventListener("click", closeTabMenu);
  };

  const showTabMenu = (x: number, y: number, docId: string) => {
    document.querySelectorAll(".ctx-menu").forEach((el) => el.remove());
    closeTabMenu();
    const view = store.state.views.find((v) => v.id === viewId);
    const pane = view?.panes[paneId];
    if (pane?.type !== "docs") return;
    const at = pane.docs.findIndex((d) => d.id === docId);
    if (at < 0) return;
    const { id: _id, ...doc } = pane.docs[at];
    const ids = pane.docs.map((d) => d.id);
    const { el, item, sep } = createMenu(closeTabMenu, { left: Math.min(x, window.innerWidth - 205), top: y });

    if (doc.preview) item("Keep Open", () => store.pinDoc(viewId, paneId, docId));
    if (ids.length > 1) item("Move to Own Pane", () => store.moveDoc(viewId, paneId, docId, paneId, "right"));
    item("Open in Split", () => store.openDoc(doc, { spaceId: view!.spaceId, splitNewPane: true }));
    sep();
    item("Copy Path", () => void api.clipboardWrite(doc.path));
    const root = store.state.spaces.find((s) => s.id === view!.spaceId)?.cwd.replace(/\/+$/, "");
    if (root && doc.path.startsWith(`${root}/`)) {
      item("Copy Relative Path", () => void api.clipboardWrite(doc.path.slice(root.length + 1)));
    }
    sep();
    item("Close", () => closeDoc(docId), "", keyLabel("doc.close"));
    if (ids.length > 1) item("Close Others", () => closeDocs(ids.filter((id) => id !== docId)));
    if (at < ids.length - 1) item("Close to the Right", () => closeDocs(ids.slice(at + 1)));
    if (ids.length > 1) item("Close All", () => closeDocs(ids));

    document.body.appendChild(el);
    el.style.top = `${Math.min(y, Math.max(8, window.innerHeight - el.offsetHeight - 8))}px`;
    tabMenu = el;
    window.addEventListener("click", closeTabMenu);
  };

  const docIcon = (doc: DocItem) => {
    if (doc.kind === "pdf") return uiIcon("filePdf", 13);
    if (doc.kind === "diff") return uiIcon("diff", 13);
    return fileTypeIcon(doc.title, false, false);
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

    // Rebuild the tabs only when they change: a rebuild between mouse press and release loses the click.
    const sig = JSON.stringify([
      pane.activeDocId,
      pane.docs.map((d) => [d.id, d.title, d.path, d.machine, Boolean(d.preview), docIcon(d)]),
    ]);
    const rebuildTabs = sig !== tabsSig;
    tabsSig = sig;
    if (rebuildTabs) tabsScroll.innerHTML = "";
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
      if (!rebuildTabs) continue;

      const tab = h("div", `doc-tab${isAct ? " active" : ""}${doc.preview ? " preview" : ""}`, {
        title: `${doc.machine ? `${doc.machine}:${doc.path}` : doc.path}${doc.preview ? "\nPreview tab · double-click to pin" : ""}`,
      });
      tab.dataset.docId = doc.id;

      const ic = h("span", "doc-tab-icon", { innerHTML: docIcon(doc) });

      const lbl = h("span", "doc-tab-title", { textContent: doc.title });

      const close = h("button", "tab-close", { innerHTML: uiIcon("close", 11) });
      close.onclick = (e) => {
        e.stopPropagation();
        closeDoc(doc.id);
      };

      tab.append(ic, lbl, close);
      tab.onclick = () => store.selectDoc(viewId, paneId, doc.id);
      tab.ondblclick = () => store.pinDoc(viewId, paneId, doc.id);
      tab.oncontextmenu = (e) => {
        e.preventDefault();
        e.stopPropagation();
        showTabMenu(e.clientX, e.clientY, doc.id);
      };
      // Middle-click closes the document tab
      tab.onmousedown = (e) => {
        if (e.button === 1) e.preventDefault();
      };
      tab.onauxclick = (e) => {
        if (e.button !== 1) return;
        e.preventDefault();
        e.stopPropagation();
        closeDoc(doc.id);
      };
      tabsScroll.appendChild(tab);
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
      closeTabMenu();
      for (const [did, md] of mountedDocs) drop(did, md);
      frame.remove();
    },
  };
}

import { openStarted } from "./open_timer";
import { dailyUpdateCheck } from "./updates";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  agentShortName,
  api,
  basename,
  isAgentTerminal,
  machineOf,
  type HcTerminal,
} from "./api";
import {
  canFold,
  collectLeafIds,
  collectLeaves,
  findLeaf,
  leafPanes,
  visiblePanes,
  columnWidths,
  layoutColumns,
  sameDoc,
  store,
  type LayoutNode,
  type PaneModel,
  type LayoutLeaf,
  type SnapZone,
  type TabRef,
  type SpaceModel,
  type ViewModel,
  STAGED,
} from "./store";
import { backgroundAgents, HELPERS_PANE, helpersOf, isHelpersPane, registerHelpersPane } from "./panes/helpers";
import { getPanePlugin, registerLazyPane, subscribePanes, type PaneInstance } from "./panes/registry";
import { registerTerminalPane } from "./panes/terminal";
import { registerImagePane } from "./panes/image";
import { createDocGroupPane, type DocGroupHandle } from "./panes/doc_group";
import { MachineRetry } from "./ui/machine_retry";
import { pressGuard } from "./ui/press_guard";
import { createScrollStrip, type ScrollStrip } from "./ui/scroll_strip";
import { keyLabel, loadKeys } from "./ui/keymap";
import { listWork, startedFrom } from "./ui/running_work";
import { sandboxRemovedWith } from "./sandbox";
import { animatePanes, followMotionSetting, paneRects, slideIn, type PaneFrames, type PaneRects } from "./ui/motion";
import { attachTitleBarClicks } from "./ui/pane_fold";
import { agentLabel, agentStage, isAgentPane, paneIcon, paneName, viewIcon, viewName, viewStage } from "./ui/view_label";
import { noteViews, quietSince } from "./ui/quiet_tabs";
import { createSidebar, formatShortAge } from "./ui/sidebar";
import { createExplorer } from "./ui/explorer";
import { openSpaceModal } from "./ui/space_modal";
import { guardUnsaved } from "./ui/unsaved_guard";
import { restoreScroll } from "./ui/scroll_place";
import { createTabBar, type TabActions, type TabBar } from "./panes/pane_tabs";
import { unsavedDocs } from "./panes/unsaved";
import { openPeekModal } from "./ui/peek_modal";
import { openWorktreeModal } from "./ui/worktree_modal";
import { installShortcuts, toggleShortcutsModal } from "./ui/shortcuts";
import { startTmuxKeys } from "./ui/tmux_keys";
import { focusPaneAfterClicks, setPaneFocus } from "./ui/focus";
import { toggleSettingsModal } from "./ui/settings_modal";
import {
  buildCommands,
  recordRecentFile,
  toggleQuickOpen,
  type QuickOpenActions,
  type QuickOpenPrefix,
} from "./ui/quick_open";
import { choiceDialog, confirmDialog, promptDialog, showToast } from "./ui/dialogs";
import { escapeHtml } from "./ui/html";
import { uiIcon } from "./ui/icons";
import { extensions } from "./extensions/sdk";
import { logger } from "./log";
import { settings } from "./settings";
import { memoryExtension } from "./extensions/builtins/memory";
import { registerExtraLanguages } from "./panes/language_grammars";
import { vimExtension } from "./extensions/builtins/vim";
import { pdfExtension } from "./extensions/builtins/pdf";
import { latexExtension } from "./extensions/builtins/latex";
import { dockerExtension } from "./extensions/builtins/docker";
import { quietExtension } from "./extensions/builtins/quiet";
import { quotaExtension } from "./extensions/builtins/quota";
import { tailscaleExtension, tailscaleLoginOn } from "./extensions/builtins/tailscale";
import { h, isTextField } from "./ui/dom";
import { blockBrowserMenu, createMenu } from "./ui/menu";

registerTerminalPane();
registerHelpersPane();
registerImagePane();
const preloadEditor = registerLazyPane("editor", "Editor", async () => {
  const m = await import("./panes/editor");
  m.registerEditorPane();
});
registerLazyPane("diff", "Diff", async () => {
  const m = await import("./panes/diff");
  m.registerDiffPane();
});

interface MountedCustom {
  /** False while the pane's extension is off or not loaded yet; the pane then shows a note. */
  hasPlugin?: boolean;
  frame: HTMLDivElement;
  titleEl: HTMLSpanElement;
  iconEl: HTMLSpanElement;
  zoomPill: HTMLButtonElement;
  zoomBtn: HTMLButtonElement;
  tabs: TabBar;
  instance: PaneInstance;
}

interface MountedTerm extends MountedCustom {
  subEl: HTMLSpanElement;
}

const mountedTerms = new Map<string, MountedTerm>();
const mountedDocs = new Map<string, DocGroupHandle>();
const mountedCustoms = new Map<string, MountedCustom>();
const liveCwdByAddr = new Map<string, string>();
const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp"]);

async function main() {
  logger.installGlobalHandlers();
  // The log also goes to ~/.config/sash/sash.log, so that a problem can be looked up after it passed.
  let logTimer = 0;
  logger.subscribe(() => {
    if (logTimer || !("__TAURI_INTERNALS__" in window)) return;
    logTimer = window.setTimeout(() => {
      logTimer = 0;
      api.workbenchSaveFile("sash.log", logger.formatText("info") + "\n").catch(() => {});
    }, 3000);
  });
  logger.info("app", "Sash starting");
  const app = document.getElementById("app")!;
  // Prevent WebKitGTK from ever shifting the outer viewport when child widgets focus/scroll
  const lockViewportScroll = () => {
    if (window.scrollY !== 0 || window.scrollX !== 0) window.scrollTo(0, 0);
    if (document.documentElement.scrollTop !== 0) document.documentElement.scrollTop = 0;
    if (document.body.scrollTop !== 0) document.body.scrollTop = 0;
    if (app.scrollTop !== 0) app.scrollTop = 0;
  };
  window.addEventListener("scroll", lockViewportScroll, { passive: true });
  document.addEventListener("focusin", lockViewportScroll, { passive: true });
  const [homeDir] = await Promise.all([
    api.getHome().catch(() => "/"),
    settings.hydrateFromDisk(),
    store.hydrateFromDisk(),
    loadKeys().then((err) => {
      if (!err) return;
      logger.warn("keys", err);
      showToast(`Your own keys are off: ${err}`, "error");
    }),
  ]);
  store.ensureHomeDir(homeDir);

  const shell = h("div", "shell");

  // --- Core actions ---

  /** False, with a hint, while the PDF viewer extension is switched off. */
  const pdfViewerOn = (): boolean => {
    if (getPanePlugin("pdf")) return true;
    showToast("The PDF viewer is off. Switch it on in Settings, Extensions.");
    return false;
  };

  const openPdf = (path: string, machine: string | null, split = false) => {
    if (!pdfViewerOn()) return;
    const sp = store.activeSpace();
    store.openDoc(
      { kind: "pdf", title: basename(path), path, machine },
      { spaceId: sp.id, splitNewPane: split },
    );
  };

  const openFile = (
    path: string,
    machine: string | null,
    opts: { line?: number; split?: boolean; preview?: boolean } = {},
  ) => {
    openStarted(path);
    recordRecentFile(path, machine);
    const ext = path.split(".").pop()?.toLowerCase() ?? "";
    const sp = store.activeSpace();
    if (ext === "pdf") {
      if (!pdfViewerOn()) return;
      store.openDoc(
        { kind: "pdf", title: basename(path), path, machine },
        { spaceId: sp.id, splitNewPane: Boolean(opts.split), preview: Boolean(opts.preview) },
      );
      return;
    }
    if (IMAGE_EXTS.has(ext)) {
      store.openDoc(
        { kind: "image", title: basename(path), path, machine },
        { spaceId: sp.id, splitNewPane: Boolean(opts.split), preview: Boolean(opts.preview) },
      );
      return;
    }
    store.openDoc(
      { kind: "editor", title: basename(path), path, machine, line: opts.line ?? 0 },
      { spaceId: sp.id, splitNewPane: Boolean(opts.split), preview: Boolean(opts.preview) },
    );
  };

  // Shared agent memory folder (rules and notes), shown as the sidebar's Memory section.
  const memoryRoot = () => ({
    machine: settings.value.memoryMachine.trim() || null,
    dir: (settings.value.memoryDir.trim() || `${homeDir}/.config/agents`).replace(/\/+$/, ""),
  });
  {
    const { machine, dir } = memoryRoot();
    store.removeStaleMemorySpaces(machine, dir); // memory never shows as a normal Space
    store.closeCustomPanesByPlugin("memory"); // the Memory pane was removed; drop saved ones
  }

  const openDiff = (
    cwd: string,
    relPath: string,
    machine: string | null,
    opts?: { rev?: string; isJj?: boolean; preview?: boolean },
  ) => {
    const sp = store.activeSpace();
    const fullPath = `${cwd.replace(/\/+$/, "")}/${relPath}`;
    const revTag = opts?.rev === STAGED ? " · staged" : opts?.rev ? ` (${opts.rev.slice(0, 7)})` : " · diff";
    store.openDoc(
      {
        kind: "diff",
        title: `${basename(relPath)}${revTag}`,
        path: fullPath,
        machine,
        cwd,
        relPath,
        rev: opts?.rev,
        isJj: opts?.isJj,
      },
      { spaceId: sp.id, preview: Boolean(opts?.preview) },
    );
  };

  const openNewTerminal = async (
    space?: SpaceModel,
    opts: { dir?: "row" | "col"; targetPaneId?: string | null; asTab?: boolean; newView?: boolean; temp?: boolean } = {},
  ) => {
    const sp = space ?? store.activeSpace();
    // The new View appears together with its terminal. Created earlier, it shows the empty screen
    // for a moment, and the old View is seen through the change.
    const intoNewView = () => {
      if (opts.newView) store.createView(sp.id);
    };
    let cwd = sp.cwd === "~" ? (sp.machine ? null : homeDir) : sp.cwd;
    if (opts.temp) {
      try {
        cwd = await api.fsMktemp(sp.machine);
      } catch (err) {
        showToast(`Could not make a temporary folder: ${String(err)}`, "error");
        return;
      }
    }
    try {
      const res = await api.hcNewTerminal({ machine: sp.machine, cwd });
      if (res.address) {
        intoNewView();
        store.openTerminalPane({
          spaceId: sp.id,
          title: sp.name,
          address: res.address,
          machine: sp.machine,
          cwd,
          isAgent: false,
          dir: opts.dir,
          targetPaneId: opts.targetPaneId,
          asTab: opts.asTab,
        });
        refreshHc();
        return;
      }
    } catch (err) {
      if (sp.machine) {
        showToast(`Failed to open shell on ${sp.machine}: ${String(err)}`, "error");
        return;
      }
    }
    if (sp.machine) {
      showToast(`Could not start remote terminal on ${sp.machine}`, "error");
      return;
    }
    intoNewView();
    store.openTerminalPane({
      spaceId: sp.id,
      title: sp.name,
      address: null,
      machine: null,
      cwd: cwd || homeDir,
      isAgent: false,
      dir: opts.dir,
      targetPaneId: opts.targetPaneId,
      asTab: opts.asTab,
    });
  };

  const openNewAgent = async (
    space: SpaceModel,
    cmd: string,
    label: string,
    dir?: "row" | "col",
  ) => {
    const sp = space ?? store.activeSpace();
    const cwd = sp.cwd === "~" ? (sp.machine ? null : homeDir) : sp.cwd;
    try {
      const res = await api.hcNewTerminal({ machine: sp.machine, cwd, argv: [cmd] });
      if (res.address) {
        store.openTerminalPane({
          spaceId: sp.id,
          title: label,
          address: res.address,
          machine: sp.machine,
          cwd,
          isAgent: true,
          agent: agentShortName(cmd),
          dir,
        });
        refreshHc();
      }
    } catch (err) {
      showToast(`Failed to launch ${label}: ${String(err)}`, "error");
    }
  };

  // A terminal ended (the computer restarted): start its program again in the same place.
  let restarting = false;
  const restartPane = async (viewId: string, paneId: string) => {
    const view = store.state.views.find((v) => v.id === viewId);
    const old = view?.panes[paneId];
    if (!view || old?.type !== "terminal" || restarting) return;
    restarting = true;
    const sp = store.state.spaces.find((s) => s.id === view.spaceId);
    const { cwd, machine } = resolveLivePaneCwd(old, sp);
    const cmd = old.agent || "claude";
    // Claude keeps its conversations on disk, so the last one of this folder comes back.
    const argv = old.isAgent ? (cmd === "claude" ? ["claude", "--continue"] : [cmd]) : old.program?.argv;
    try {
      const res = await api.hcNewTerminal({ machine, cwd, argv });
      if (!res.address) return;
      store.selectView(viewId);
      store.openTerminalPane({
        spaceId: view.spaceId,
        title: old.title,
        address: res.address,
        machine,
        cwd,
        isAgent: old.isAgent,
        agent: old.agent,
        program: old.program,
        dir: "row",
        targetPaneId: paneId,
        asTab: Boolean(findLeaf(view.root, paneId)?.tabs),
      });
      store.closePane(viewId, paneId);
      refreshHc();
    } catch (err) {
      showToast(`Failed to start ${old.title} again: ${String(err)}`, "error");
    } finally {
      restarting = false;
    }
  };

  const openExistingAgent = (term: HcTerminal, dir?: "row" | "col", forceNewView = false) => {
    const host = machineOf(term.address);
    const sp = store.matchSpaceForTerminal(term) ?? store.activeSpace();
    const isAgent = isAgentTerminal(term);
    const shortAgent = isAgent ? agentShortName(term.agent) : undefined;
    const title = isAgent
      ? (shortAgent === "agy" ? "Antigravity" : shortAgent === "claude" ? "Claude" : shortAgent || "Agent")
      : (term.name || (term.cwd ? basename(term.cwd) : term.address));
    store.openTerminalPane({
      spaceId: sp.id,
      title,
      address: term.address,
      machine: host,
      cwd: term.cwd ?? null,
      isAgent,
      agent: shortAgent ?? null,
      dir,
      forceNewView,
    });
  };

  const killSession = async (term: HcTerminal, skipConfirm = false) => {
    if (!skipConfirm) {
      const ok = await confirmDialog({
        title: "Kill Session",
        message: `Stop running session ${term.address}?`,
        detail: term.cwd ? `Directory: ${term.cwd}` : undefined,
        confirmLabel: "Kill",
        danger: true,
      });
      if (!ok) return;
    }
    try {
      await api.hcKill(term.address);
      showToast(`Stopped ${term.address}`);
      refreshHc();
    } catch (err) {
      showToast(`Failed to kill ${term.address}: ${String(err)}`, "error");
    }
  };

  const removeSpaceWithCleanup = async (space: SpaceModel, killAddresses: string[]) => {
    const box = sandboxRemovedWith(space);
    if (!(await guardUnsaved(store.docIds({ spaceId: space.id }), () => store.removeSpace(space.id)))) return;
    if (box && space.machine) {
      try {
        await api.sandboxRemove(box, space.machine);
      } catch (err) {
        showToast(`Could not remove the sandbox ${box}: ${String(err)}`, "error");
      }
      refreshHc();
      return;
    }
    if (killAddresses.length > 0) {
      await Promise.all(killAddresses.map((addr) => api.hcKill(addr).catch(() => {})));
      showToast(`Removed "${space.name}" and stopped ${killAddresses.length} session(s)`);
      refreshHc();
    }
  };

  /** The folder of each plain shell among these panes: closing the pane stops the shell. */
  const shellFolders = (v: ViewModel, panes: PaneModel[]): Record<string, string> => {
    const sp = store.state.spaces.find((s) => s.id === v.spaceId);
    return Object.fromEntries(
      panes.flatMap((p) => (p.type === "terminal" && !isAgentPane(p, store.state.terminals) ? [[p.id, resolveLivePaneCwd(p, sp).cwd]] : [])),
    );
  };

  /** What ends with this terminal. hc is asked now, and only a clear "nothing" lets a shell be stopped. */
  const workNow = async (address: string): Promise<string[]> => {
    const unknown = `${address} (it did not answer)`;
    const late = new Promise<string>((ok) => window.setTimeout(() => ok(unknown), 1000));
    const busy = await Promise.race([api.hcBusy(address).catch(() => unknown), late]);
    return [...(busy ? [busy] : []), ...startedFrom(address, store.state.terminals)];
  };

  /** Closing stops only an idle shell. A shell with a running program goes on in the background, like an agent. */
  const idleShells = async (panes: PaneModel[]) => {
    const shells = panes.filter((p) => p.type === "terminal" && Boolean(p.address) && !p.isAgent) as Extract<PaneModel, { type: "terminal" }>[];
    const works = await Promise.all(shells.map((p) => (p.program?.view ? [] : workNow(p.address!))));
    const work = works.flat();
    return {
      idle: shells.filter((p, i) => works[i].length === 0 && !isAgentPane(p, store.state.terminals)),
      tell: () => work.length > 0 && showToast(`Still running in the background: ${listWork(work)}. ${keyLabel("app.undo_close")} brings it back.`),
    };
  };

  /** `ended`: the shell ended or its connection is gone. Then nothing is stopped. */
  const closePaneSmart = async (viewId: string, paneId: string, ended = false) => {
    const v = store.state.views.find((x) => x.id === viewId);
    const pane = v?.panes[paneId];
    const { idle, tell } = ended || !pane ? { idle: [], tell: () => {} } : await idleShells([pane]);
    void guardUnsaved(store.docIds({ viewId, paneId }), () => {
      if (!ended && v && pane) store.rememberClosed(viewId, paneId, shellFolders(v, idle));
      store.closePane(viewId, paneId);
      tell();
    });
    // An idle shell is stopped, so that shells do not pile up.
    for (const p of idle) {
      api.hcKill(p.address!).catch(() => {});
      window.setTimeout(refreshHc, 350);
    }
  };

  const parkPane = (viewId: string, paneId: string) => {
    const v = store.state.views.find((x) => x.id === viewId);
    const pane = v?.panes[paneId];
    if (!pane || pane.type !== "terminal") return;
    if (pane.address) {
      api.hcTerminalKeep(pane.address, false).catch(() => {});
    }
    store.closePane(viewId, paneId);
    showToast(`Parked ${pane.title} in background`);
    window.setTimeout(refreshHc, 300);
  };

  const keepAgentAsTab = (term: HcTerminal) => {
    api.hcTerminalKeep(term.address, true).catch(() => {});
    openExistingAgent(term);
    window.setTimeout(refreshHc, 300);
  };

  const openWorktreesDialog = (space: SpaceModel) => {
    openWorktreeModal(space, {
      onOpenSpace: (name, machine, cwd) => {
        store.addSpace(name, machine, cwd);
        refreshAllSpaceRepos();
      },
      onRemoveSpaceByPath: (machine, cwd) => {
        const norm = cwd.replace(/\/+$/, "") || "/";
        const match = store.state.spaces.find(
          (s) => s.machine === machine && (s.cwd.replace(/\/+$/, "") || "/") === norm,
        );
        if (match && store.state.spaces.length > 1) {
          if (unsavedDocs(store.docIds({ spaceId: match.id })).length > 0) {
            showToast(`"${match.name}" stays open: it has unsaved changes`);
            return;
          }
          store.removeSpace(match.id);
        }
      },
    });
  };

  const closeViewSmart = async (viewId: string) => {
    const v = store.state.views.find((x) => x.id === viewId);
    if (!v) return;
    const saved = () => guardUnsaved(store.docIds({ viewId }), () => {});
    if (!(await saved())) return;
    const termPanes = Object.values(v.panes).filter(
      (p): p is Extract<PaneModel, { type: "terminal" }> =>
        p.type === "terminal" && Boolean(p.address),
    );
    const liveAgents = termPanes.filter(
      (p) =>
        isAgentPane(p, store.state.terminals) &&
        store.state.terminals.some((t) => t.address === p.address && t.state === "live"),
    );
    const { idle, tell } = await idleShells(termPanes);
    const stopIdle = async () => {
      await Promise.all(idle.map((p) => api.hcKill(p.address!).catch(() => {})));
      if (idle.length > 0) refreshHc();
    };

    if (liveAgents.length > 0) {
      const total = termPanes.length;
      const choice = await choiceDialog<"keep" | "kill">({
        title: `Close "${viewName(v)}"`,
        message: `This view contains ${liveAgents.length} live agent${liveAgents.length === 1 ? "" : "s"}${total > liveAgents.length ? ` and ${total - liveAgents.length} shell(s)` : ""}.`,
        detail: "Agents and running programs can go on in the background.",
        choices: [
          { id: "keep", label: "Keep Running & Close" },
          { id: "kill", label: `Kill ${total} & Close`, style: "danger" },
        ],
      });
      if (!choice || !(await saved())) return; // text typed since the first question
      store.rememberClosed(viewId, null, shellFolders(v, choice === "kill" ? termPanes : idle));
      store.closeView(viewId);
      if (choice === "kill") {
        await Promise.all(termPanes.map((p) => api.hcKill(p.address!).catch(() => {})));
        refreshHc();
      } else await stopIdle();
      return;
    }

    if (!(await saved())) return;
    store.rememberClosed(viewId, null, shellFolders(v, idle));
    store.closeView(viewId);
    tell();
    await stopIdle();
  };

  // Brings back the pane or View that was closed last. Agents are attached again; a stopped shell is
  // replaced by a new one in the same folder.
  let undoingClose = false;
  const undoClose = async () => {
    if (undoingClose) return;
    const item = store.takeClosed();
    if (!item) {
      showToast("Nothing to reopen");
      return;
    }
    undoingClose = true;
    const back = item.paneId ? [item.view.panes[item.paneId]] : Object.values(item.view.panes);
    const shells = back.filter(
      (p): p is Extract<PaneModel, { type: "terminal" }> => p.type === "terminal" && !p.address,
    );
    try {
      const started = await Promise.allSettled(
        shells.map(async (p) => {
          const { address } = await api.hcNewTerminal({ machine: p.machine, cwd: p.cwd, argv: p.program?.argv });
          if (!address) throw new Error("no terminal was started");
          return address;
        }),
      );
      // Without hc a local pane starts its own shell. A remote one needs hc.
      const failed = started.find((r, i) => r.status === "rejected" && shells[i].machine);
      if (failed?.status === "rejected") {
        for (const r of started) if (r.status === "fulfilled") api.hcKill(r.value).catch(() => {});
        store.pushClosed(item);
        showToast(`Could not reopen: ${String(failed.reason)}`, "error");
        return;
      }
      started.forEach((r, i) => {
        if (r.status === "fulfilled") shells[i].address = r.value;
      });
      store.restoreClosed(item);
      refreshHc();
    } finally {
      undoingClose = false;
    }
  };

  const resolveLivePaneCwd = (
    pane: Extract<PaneModel, { type: "terminal" }>,
    sp?: SpaceModel,
  ): { cwd: string; machine: string | null } => {
    const live = pane.address
      ? store.state.terminals.find((t) => t.address === pane.address)
      : undefined;
    const fgCwd = pane.address ? liveCwdByAddr.get(pane.address) : undefined;
    const cwd = (fgCwd || live?.cwd || pane.cwd || sp?.cwd || homeDir).replace(/\/+$/, "") || "/";
    const machine = pane.address ? machineOf(pane.address) : (pane.machine ?? sp?.machine ?? null);
    return { cwd, machine };
  };

  // Walk layout tree left-first (node.a before node.b) to find the left-most terminal pane in a View.
  const findLeftmostTerminalPane = (
    v: ViewModel,
  ): Extract<PaneModel, { type: "terminal" }> | undefined => {
    const walk = (n: LayoutNode | null): Extract<PaneModel, { type: "terminal" }> | undefined => {
      if (!n) return undefined;
      if (n.kind === "leaf") {
        const p = v.panes[n.paneId];
        return p?.type === "terminal" ? p : undefined;
      }
      return walk(n.a) ?? walk(n.b);
    };
    return walk(v.root) ?? Object.values(v.panes).find(
      (p): p is Extract<PaneModel, { type: "terminal" }> => p.type === "terminal",
    );
  };

  const convertViewToSpace = async (viewId: string, preferredPaneId?: string | null) => {
    const v = store.state.views.find((x) => x.id === viewId);
    if (!v) return;
    const sp = store.state.spaces.find((s) => s.id === v.spaceId);
    const prefPane = preferredPaneId ? v.panes[preferredPaneId] : undefined;
    const targetPane =
      prefPane?.type === "terminal" ? prefPane : findLeftmostTerminalPane(v);

    let cwd = sp?.cwd || homeDir;
    let machine: string | null = sp?.machine ?? null;
    if (targetPane) {
      // Query fresh foreground.cwd directly from `hc get` so a recent `cd` is always picked up!
      if (targetPane.address) {
        const fresh = await api.hcLiveCwd(targetPane.address).catch(() => "");
        if (fresh) liveCwdByAddr.set(targetPane.address, fresh);
      }
      const resolved = resolveLivePaneCwd(targetPane, sp);
      cwd = resolved.cwd;
      machine = resolved.machine;
    }

    const name = basename(cwd) || "space";
    store.promoteViewToSpace(viewId, name, machine, cwd);
    refreshAllSpaceRepos();
    showToast(`Converted "${name}" into a Space`);
  };

  const interruptAgent = async (term: HcTerminal) => {
    try {
      await api.hcInterrupt(term.address);
      refreshHc();
    } catch (err) {
      showToast(`Failed to interrupt ${term.address}: ${String(err)}`, "error");
    }
  };

  const refreshSpaceRepo = async (sp: SpaceModel) => {
    if (!sp.cwd || sp.cwd === "~") return;
    try {
      const st = await api.repoStatus(sp.cwd, sp.machine);
      store.setSpaceStatus(sp.id, st);
    } catch {}
  };

  const refreshAllSpaceRepos = async () => {
    await Promise.all(store.state.spaces.map((sp) => refreshSpaceRepo(sp)));
  };

  const openNewSpaceDialog = (defaultMachine: string | null) => {
    openSpaceModal({
      homeDir,
      defaultMachine,
      onSubmit: (name, machine, cwd, inNewSandbox) => {
        const space = store.addSpace(name, machine, cwd);
        if (inNewSandbox) void refreshHc().then(() => openNewTerminal(space));
        refreshAllSpaceRepos();
      },
    });
  };

  const openHomeSpace = (machine: string | null) => {
    void openNewTerminal(store.addHomeSpace(machine, homeDir));
  };

  const openEditSpaceDialog = (space: SpaceModel) => {
    openSpaceModal({
      homeDir,
      editSpace: space,
      onSubmit: (name, machine, cwd) => {
        store.updateSpaceRoot(space.id, machine, cwd, name);
        refreshAllSpaceRepos();
      },
    });
  };

  const openSettings = (
    tab: Parameters<typeof toggleSettingsModal>[0] = "behavior",
    extra?: { focusAddMachine?: boolean },
  ) =>
    toggleSettingsModal(tab, {
      onRefreshHc: refreshHc,
      onSyncHerdrSpaces: () => syncHerdrSpaces(true),
      onReconnectMachine: (machine) => reconnectMachine(machine, true),
      onOpenFile: (path) => openFile(path, null),
      focusAddMachine: extra?.focusAddMachine,
    });

  // --- Column 1: Herdr-style Spaces + Agents rail ---
  const peekTerminal = (term: HcTerminal) => {
    if (store.showHelper(term.address)) return;
    openPeekModal(term, {
      onKeep: keepAgentAsTab,
      onInterrupt: interruptAgent,
      onKill: (t) => killSession(t, false),
    });
  };
  const peekAddress = (address: string): boolean => {
    const t = store.state.terminals.find((x) => x.address === address && x.state === "live");
    if (t) peekTerminal(t);
    return Boolean(t);
  };

  const sidebar = createSidebar({
    onNewSpace: openNewSpaceDialog,
    onQuickSpace: openHomeSpace,
    onEditSpace: openEditSpaceDialog,
    onRemoveSpace: removeSpaceWithCleanup,
    onNewTerminal: (space, dir) => openNewTerminal(space, { dir }),
    onNewAgent: (space, cmd, label, dir) => openNewAgent(space, cmd, label, dir),
    onPeekAgent: (term) => peekTerminal(term),
    onReconnectMachine: (machine) => {
      void reconnectMachine(machine, true);
    },
    onOpenSettings: (tab, opts) => openSettings(tab ?? "behavior", opts),
  });

  // --- Explorer (toggled per View via top-right Files / Search / Changes) ---
  const explorer = createExplorer({
    onEditSpace: () => openEditSpaceDialog(store.activeSpace()),
    onOpenFile: openFile,
    onOpenDiff: openDiff,
  });

  // --- Main Column: Top View Bar + Content Row (Explorer + 2D Tiled Canvas) ---
  const mainCol = h("main", "main");

  const topbar = h("header", "tabbar");
  topbar.setAttribute("data-tauri-drag-region", "");

  // Only while the sidebar is hidden: the open sidebar has the button in its own header.
  const sidebarBtn = h("button", "icon-btn", {
    innerHTML: uiIcon("sidebarLeft", 15),
    title: "Show Spaces (Ctrl+Shift+B)",
    onclick: () => store.toggleSidebar(),
  });

  const explorerBtn = h("button", "icon-btn", {
    innerHTML: uiIcon("sidebarExplorer", 15),
    title: "Toggle Files / Explorer pane (Alt+E)",
  });
  explorerBtn.onclick = () => {
    const cur = store.activeView()?.explorerMode;
    if (cur) store.closeExplorer();
    else store.toggleExplorer("files");
  };

  const viewsScroll = h("div", "tabs-scroll");
  viewsScroll.setAttribute("data-tauri-drag-region", "");

  const addViewBtn = h("button", "icon-btn add-view-btn", {
    innerHTML: uiIcon("plus", 14),
    title: "New View with a shell · Right-click for an agent or an empty View",
    onclick: () => void openNewTerminal(store.activeSpace(), { newView: true }),
  });

  let viewPresetMenu: HTMLDivElement | null = null;
  const closePresetMenu = () => {
    viewPresetMenu?.remove();
    viewPresetMenu = null;
  };
  window.addEventListener("click", closePresetMenu);

  addViewBtn.oncontextmenu = (e) => {
    e.preventDefault();
    closePresetMenu();
    const rect = addViewBtn.getBoundingClientRect();
    const { el: menu, item } = createMenu(closePresetMenu, {
      left: Math.min(rect.left, window.innerWidth - 190),
      top: rect.bottom + 4,
    });

    const addPreset = (label: string, icon: "terminal" | "timer" | "agent" | "files", fn: () => void) =>
      item(
        { innerHTML: `<span class="ctx-icon">${uiIcon(icon, 13)}</span><span>${label}</span>` },
        fn,
        "ctx-row",
      );

    const sp = store.activeSpace();
    addPreset("New Shell View", "terminal", () => {
      store.createView(sp.id, "Shell");
      openNewTerminal(sp);
    });
    // A new empty folder on the machine of the Space. The system may delete it, for example at a restart.
    addPreset("New Shell in Temp Folder", "timer", () => void openNewTerminal(sp, { newView: true, temp: true }));
    addPreset("New Claude View", "agent", () => {
      store.createView(sp.id, "Claude");
      openNewAgent(sp, "claude", "Claude");
    });
    addPreset("New Antigravity View", "agent", () => {
      store.createView(sp.id, "Antigravity");
      openNewAgent(sp, "agy", "Antigravity");
    });
    addPreset("New Empty View", "files", () => {
      store.createView(sp.id);
    });

    document.body.appendChild(menu);
    viewPresetMenu = menu;
  };

  // Agents of this Space that go on without a tab. Shown only when there are any.
  const backgroundBtn = h("button", "icon-btn background-agents-btn", {
    title: "Agents that run without a tab",
    onclick: (e: MouseEvent) => {
      e.stopPropagation();
      closePresetMenu();
      const rect = backgroundBtn.getBoundingClientRect();
      const { el: menu, item } = createMenu(
        closePresetMenu,
        { left: Math.max(8, Math.min(rect.left, window.innerWidth - 370)), top: rect.bottom + 4 },
        "background-agents-menu",
      );
      for (const t of backgroundAgents(store.activeSpace().id, store.state.terminals, store.state.views)) {
        const label = escapeHtml(agentLabel(t));
        const icon = `<span class="pane-ic agent ${agentStage([t], sidebar.isUnseen)}">${uiIcon("agent", 13)}</span>`;
        item({ innerHTML: `${icon}<span class="ctx-label">${label}</span>`, title: `${agentLabel(t)}\n${t.address}` }, () => openExistingAgent(t, undefined, true), "ctx-row");
      }
      document.body.appendChild(menu);
      viewPresetMenu = menu;
    },
  });
  const syncBackgroundAgents = () => {
    const n = backgroundAgents(store.activeSpace().id, store.state.terminals, store.state.views).length;
    backgroundBtn.style.display = n ? "" : "none";
    const html = `${uiIcon("agent", 14)}<span>${n}</span>`;
    if (backgroundBtn.dataset.n !== String(n)) backgroundBtn.innerHTML = html;
    backgroundBtn.dataset.n = String(n);
  };

  const dragSpacer = h("div", "tabbar-drag-spacer");
  dragSpacer.setAttribute("data-tauri-drag-region", "");

  const rightActions = h("div", "tabbar-actions");

  // Map of the scrolling columns of the active View
  const mapHost = h("div", "scroll-map-host");

  const extActionsHost = h("div", "ext-actions");

  const renderExtTopButtons = () => {
    extActionsHost.innerHTML = "";
    const btns = extensions.listTopBarButtons();
    extActionsHost.style.display = btns.length > 0 ? "inline-flex" : "none";
    for (const spec of btns) {
      const b = h("button", `top-pill${spec.active ? " active" : ""}${spec.mono ? " mono-pill" : ""}`, {
        title: spec.title ?? spec.label,
        innerHTML: `${spec.icon ? uiIcon(spec.icon, 14) : ""}<span>${escapeHtml(spec.label)}</span>`,
        onclick: spec.onClick,
      });
      extActionsHost.appendChild(b);
    }
  };
  extensions.subscribe(renderExtTopButtons);

  const appWin = getCurrentWindow();
  const minBtn = h("button", "icon-btn win-btn", {
    innerHTML: uiIcon("winMin", 13),
    title: "Minimize",
    onclick: () => appWin.minimize().catch(() => {}),
  });

  const maxBtn = h("button", "icon-btn win-btn", {
    innerHTML: uiIcon("winMax", 12),
    title: "Maximize / Restore",
    onclick: () => appWin.toggleMaximize().catch(() => {}),
  });

  const closeWinBtn = h("button", "icon-btn win-btn win-close", {
    innerHTML: uiIcon("close", 13),
    title: "Close Sash",
    onclick: () => appWin.close().catch(() => {}),
  });
  if ("__TAURI_INTERNALS__" in window) {
    // Covers the button above and the window manager (Alt+F4).
    appWin
      .onCloseRequested(async (ev) => {
        if (unsavedDocs().length === 0) return;
        ev.preventDefault();
        if (await guardUnsaved(null, () => {})) await appWin.destroy();
      })
      .catch(() => {});
  }

  // Double-click to maximize comes from Tauri's data-tauri-drag-region script (second mousedown).
  // Do not add a dblclick handler here: it toggles a second time and cancels the maximize.

  rightActions.append(
    mapHost,
    extActionsHost,
    minBtn,
    maxBtn,
    closeWinBtn,
  );
  topbar.append(sidebarBtn, explorerBtn, viewsScroll, addViewBtn, backgroundBtn, dragSpacer, rightActions);

  const contentRow = h("div", "content-row");

  const workspace = h("section", "workspace");

  // Empty View starter
  const emptyState = h("div", "empty-state");
  const emptyTitle = h("div", "empty-title");
  const emptySub = h("div", "empty-sub");
  const emptyCmd = h("code", "empty-cmd");
  const emptyActions = h("div", "empty-actions");
  const installActions = h("div", "empty-actions");
  emptyState.append(emptyTitle, emptySub, emptyCmd);

  // First start on a computer without hc: say so and offer to install it, instead of buttons that fail.
  let hcMissing = false;
  const drawEmptyState = () => {
    emptyTitle.textContent = hcMissing ? "Welcome to Sash" : "Empty View";
    emptySub.textContent = hcMissing
      ? "Sash runs your terminals and agents through hc (herdr-core). It is not installed on this computer yet."
      : "Start an agent or a shell, or open a file from the explorer.";
    emptyCmd.style.display = hcMissing ? "" : "none";
    installActions.style.display = hcMissing ? "" : "none";
    emptyActions.style.display = hcMissing ? "none" : "";
  };
  const checkHcInstalled = async () => {
    const missing = !(await api.hcInstalled().catch(() => true));
    if (missing && !emptyCmd.textContent) emptyCmd.textContent = await api.hcInstallCommand().catch(() => "");
    if (missing !== hcMissing) {
      hcMissing = missing;
      drawEmptyState();
      if (!missing) void refreshHc();
    }
  };
  const btnInstallHc = h("button", "btn primary", { textContent: "Install hc" });
  btnInstallHc.onclick = async () => {
    btnInstallHc.disabled = true;
    btnInstallHc.textContent = "Installing…";
    try {
      await api.hcInstall();
      await checkHcInstalled();
      showToast(hcMissing ? "hc is installed, but Sash cannot run it yet" : "hc is installed");
    } catch (err) {
      showToast(`Could not install hc: ${String(err)}`, "error");
    } finally {
      btnInstallHc.disabled = false;
      btnInstallHc.textContent = "Install hc";
    }
  };
  installActions.append(
    btnInstallHc,
    h("button", "btn", { textContent: "Check again", onclick: () => void checkHcInstalled() }),
  );

  const btnStartAgent = h("button", "btn primary", {
    innerHTML: `${uiIcon("agent", 13)}<span>Claude</span>`,
    onclick: () => openNewAgent(store.activeSpace(), "claude", "Claude"),
  });

  const btnStartAgy = h("button", "btn", {
    innerHTML: `${uiIcon("agent", 13)}<span>Antigravity</span>`,
    onclick: () => openNewAgent(store.activeSpace(), "agy", "Antigravity"),
  });

  const btnStartShell = h("button", "btn", {
    innerHTML: `${uiIcon("terminal", 13)}<span>Shell</span>`,
    onclick: () => openNewTerminal(),
  });

  const btnStartQuick = h("button", "btn", { innerHTML: `${uiIcon("search", 13)}<span>Quick Open</span>` });
  btnStartQuick.onclick = () =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "p", code: "KeyP", ctrlKey: true, bubbles: true }));

  emptyActions.append(btnStartAgent, btnStartAgy, btnStartShell, btnStartQuick);
  emptyState.append(emptyActions, installActions);
  drawEmptyState();
  void checkHcInstalled();

  const canvasHost = h("div", "canvas-host");

  // GPU-composited ghost drag line + ratio pill (zero DOM reflow while dragging!)
  const ghostLine = h("div", "resize-ghost");
  document.body.appendChild(ghostLine);

  const ratioPill = h("div", "split-ratio-pill");
  document.body.appendChild(ratioPill);

  const showGhost = (
    vertical: boolean,
    x: number,
    y: number,
    len: number,
    opts?: { snapped?: boolean; ratio?: number; label?: string },
  ) => {
    ghostLine.style.display = "block";
    ghostLine.classList.toggle("snapped", Boolean(opts?.snapped));
    if (vertical) {
      ghostLine.style.width = "2px";
      ghostLine.style.height = `${len}px`;
      ghostLine.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
    } else {
      ghostLine.style.width = `${len}px`;
      ghostLine.style.height = "2px";
      ghostLine.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
    }
    if (opts?.ratio !== undefined) {
      const aPct = Math.round(opts.ratio * 100);
      ratioPill.textContent = opts.label ?? `${aPct}% · ${100 - aPct}%`;
      ratioPill.classList.toggle("snapped", Boolean(opts.snapped));
      ratioPill.style.display = "block";
      const px = vertical ? x + 10 : x + len / 2 - 36;
      const py = vertical ? y + len / 2 - 12 : y + 10;
      ratioPill.style.transform = `translate3d(${Math.round(px)}px, ${Math.round(py)}px, 0)`;
    } else {
      ratioPill.style.display = "none";
    }
  };
  const hideGhost = () => {
    ghostLine.style.display = "none";
    ghostLine.classList.remove("snapped");
    ratioPill.style.display = "none";
  };

  // GPU-composited drag-to-snap overlay + floating drag chip
  const snapPreview = h("div", "pane-snap-preview");
  const snapLabel = h("span", "pane-snap-label");
  snapPreview.appendChild(snapLabel);
  document.body.appendChild(snapPreview);

  const dragChip = h("div", "pane-drag-chip");
  document.body.appendChild(dragChip);

  /** Height of a title bar or tab bar. */
  const TAB_BAR = 30;
  const ZONE_LABELS: Record<SnapZone, string> = {
    left: "Snap Left",
    right: "Snap Right",
    top: "Snap Top",
    bottom: "Snap Bottom",
    swap: "Swap Panes",
    tab: "Add as Tab",
    "outer-left": "Full Left",
    "outer-right": "Full Right",
    "outer-top": "Full Top",
    "outer-bottom": "Full Bottom",
  };

  /** A tab dropped on a pane that shows the same file already: that tab stays, and this one closes. */
  const moveTab = (viewId: string, tab: TabRef, targetId: string | null, zone: SnapZone) => {
    const v = store.state.views.find((x) => x.id === viewId);
    const from = v?.panes[tab.paneId];
    const doc = from?.type === "docs" ? from.docs.find((d) => d.id === tab.docId) : undefined;
    const leaf = findLeaf(v?.root ?? null, targetId);
    if (v && doc && leaf && zone === "tab" && !leafPanes(leaf).includes(tab.paneId)) {
      for (const p of leafPanes(leaf).map((id) => v.panes[id])) {
        const twin = p?.type === "docs" ? p.docs.find((d) => sameDoc(d, doc)) : undefined;
        if (!twin) continue;
        void guardUnsaved([doc.id], () => {
          store.closeDoc(viewId, tab.paneId, doc.id);
          store.selectDoc(viewId, p.id, twin.id);
        });
        return;
      }
    }
    store.moveTab(viewId, tab, targetId, zone);
  };

  /** A tab in the top bar or a Space in the sidebar under the mouse, as a place to drop a View or a terminal. */
  const dropPlaceAt = (x: number, y: number, fromViewId: string) => {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>(".tab[data-view-id], .space-row[data-space-id]");
    const { viewId, spaceId } = el?.dataset ?? {};
    const from = store.state.views.find((v) => v.id === fromViewId);
    if (!el || !from || viewId === fromViewId || spaceId === from.spaceId) return null;
    const r = el.getBoundingClientRect();
    return { rect: r, to: viewId ? { viewId } : { spaceId: spaceId! } };
  };
  type DropPlace = NonNullable<ReturnType<typeof dropPlaceAt>>;
  const paintDropPlace = ({ rect }: DropPlace) => {
    snapPreview.style.display = "flex";
    snapPreview.style.transform = `translate3d(${Math.round(rect.left)}px, ${Math.round(rect.top)}px, 0)`;
    snapPreview.style.width = `${Math.round(rect.width)}px`;
    snapPreview.style.height = `${Math.round(rect.height)}px`;
    snapLabel.textContent = "";
  };

  /** A tab of the top bar: dropped on another tab or into the open View, both become one. On a Space, it moves there. */
  const attachViewDrag = (tabEl: HTMLElement, viewId: string, name: string) => {
    tabEl.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0 || (ev.target as HTMLElement).closest("button, .tab-zoom-badge")) return;
      let dragging = false;
      let drop: (() => void) | null = null;

      const merge = (toId: string, zone: SnapZone) =>
        void guardUnsaved(store.docIds({ viewId }), () => {
          store.mergeViews(viewId, toId, zone);
          requestAnimationFrame(resizeActiveViewPanes);
        });

      const onMove = (m: MouseEvent) => {
        if (!dragging) {
          if (Math.hypot(m.clientX - ev.clientX, m.clientY - ev.clientY) < 8) return;
          dragging = true;
          document.body.classList.add("is-dragging-pane");
          dragChip.textContent = name;
          dragChip.style.display = "block";
        }
        dragChip.style.transform = `translate3d(${Math.round(m.clientX + 14)}px, ${Math.round(m.clientY + 14)}px, 0)`;
        drop = null;
        const place = dropPlaceAt(m.clientX, m.clientY, viewId);
        if (place) {
          const { to } = place;
          drop = "viewId" in to ? () => merge(to.viewId!, "outer-right") : () => store.moveViewToSpace(viewId, to.spaceId);
          return paintDropPlace(place);
        }
        const open = store.activeView();
        const r = canvasHost.getBoundingClientRect();
        const nx = (m.clientX - r.left) / Math.max(1, r.width);
        const ny = (m.clientY - r.top) / Math.max(1, r.height);
        if (!open || open.id === viewId || nx < 0 || nx > 1 || ny < 0 || ny > 1) {
          snapPreview.style.display = "none";
          return;
        }
        // The nearest edge of the open View.
        const edges: Array<[SnapZone, number]> = [["outer-left", nx], ["outer-right", 1 - nx]];
        if (!open.scrolling) edges.push(["outer-top", ny], ["outer-bottom", 1 - ny]);
        const zone = edges.sort((a, b) => a[1] - b[1])[0][0];
        drop = () => merge(open.id, zone);
        const wide = zone === "outer-top" || zone === "outer-bottom";
        const w = wide ? r.width : r.width / 2;
        const ht = wide ? r.height / 2 : r.height;
        snapPreview.style.display = "flex";
        snapPreview.style.transform = `translate3d(${Math.round(zone === "outer-right" ? r.right - w : r.left) + 4}px, ${Math.round(zone === "outer-bottom" ? r.bottom - ht : r.top) + 4}px, 0)`;
        snapPreview.style.width = `${Math.round(w) - 8}px`;
        snapPreview.style.height = `${Math.round(ht) - 8}px`;
        snapLabel.textContent = ZONE_LABELS[zone];
      };
      const cleanup = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        window.removeEventListener("blur", cleanup);
        window.removeEventListener("keydown", onKey, true);
        snapPreview.style.display = "none";
        dragChip.style.display = "none";
        document.body.classList.remove("is-dragging-pane");
      };
      const onKey = (ke: KeyboardEvent) => {
        if (ke.key !== "Escape" || !dragging) return;
        ke.preventDefault();
        ke.stopPropagation();
        cleanup();
      };
      const onUp = () => {
        cleanup();
        if (dragging) drop?.();
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      window.addEventListener("blur", cleanup);
      window.addEventListener("keydown", onKey, true);
    });
  };

  const attachPaneDrag = (
    handleEl: HTMLElement,
    viewId: string,
    paneId: string,
    getLabel: () => string,
  ) => {
    handleEl.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) return;
      const tgt = ev.target as HTMLElement | null;
      if (tgt?.closest("button, input, .doc-tab-close")) return;

      const view = store.state.views.find((v) => v.id === viewId);
      if (!view || view.zoomedPaneId) return;
      // A tab moves alone. The free part of the title bar moves the pane with all its tabs.
      const tabEl = tgt?.closest<HTMLElement>(".doc-tab");
      const tab: TabRef | undefined = tabEl
        ? { paneId: tabEl.dataset.tabPane!, docId: tabEl.dataset.docId, address: tabEl.dataset.address }
        : undefined;
      const oneOfMany = Boolean(tab?.address) || (tabEl?.parentElement?.childElementCount ?? 0) > 1;
      if (collectLeaves(view.root).length <= 1 && !oneOfMany) return;

      const startX = ev.clientX;
      const startY = ev.clientY;
      let dragging = false;
      let dropTarget: { targetId: string | null; zone: SnapZone } | null = null;
      // One terminal can also go to another tab of the top bar or to a Space. A title bar with several tabs moves them all.
      const single = tab && !tab.docId && !tab.address ? tab.paneId : !tab && !findLeaf(view.root, paneId)?.tabs ? paneId : null;
      const lone = single ? view.panes[single] : undefined;
      const canLeave = lone?.type === "terminal" && Boolean(lone.address) && !lone.program;
      let place: DropPlace | null = null;
      let canvasRect: DOMRect | null = null;
      let paneRects: Array<{ id: string; rect: DOMRect }> = [];
      let sourceFrame: HTMLElement | null = null;

      const hideSnapUi = () => {
        snapPreview.style.display = "none";
        dragChip.style.display = "none";
        sourceFrame?.classList.remove("dragging-source");
        document.body.classList.remove("is-dragging-pane");
      };

      const paintPreview = (x: number, y: number, w: number, h: number, zone: SnapZone) => {
        snapPreview.style.display = "flex";
        snapPreview.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
        snapPreview.style.width = `${Math.max(24, Math.round(w))}px`;
        snapPreview.style.height = `${Math.max(24, Math.round(h))}px`;
        snapLabel.textContent = ZONE_LABELS[zone];
      };

      const onMove = (m: MouseEvent) => {
        if (!dragging) {
          if (Math.hypot(m.clientX - startX, m.clientY - startY) < 8) return;
          dragging = true;
          canvasRect = canvasHost.getBoundingClientRect();
          const frames = [...document.querySelectorAll<HTMLElement>(".view-layer.active [data-pane-id]")];
          paneRects = frames
            .map((el) => ({ id: el.dataset.paneId || "", rect: el.getBoundingClientRect() }))
            .filter((item) => item.id && item.rect.width > 0 && item.rect.height > 0);
          sourceFrame = frames.find((el) => el.dataset.paneId === paneId) ?? null;
          if (!oneOfMany) sourceFrame?.classList.add("dragging-source");
          document.body.classList.add("is-dragging-pane");
          dragChip.textContent = tabEl?.querySelector(".doc-tab-title")?.textContent || getLabel();
          dragChip.style.display = "block";
        }

        dragChip.style.transform = `translate3d(${Math.round(m.clientX + 14)}px, ${Math.round(m.clientY + 14)}px, 0)`;

        if (!canvasRect) return;
        const cx = m.clientX;
        const cy = m.clientY;
        if (view.scrolling) {
          // The strip may scroll during the drag.
          paneRects = [...document.querySelectorAll<HTMLElement>(".view-layer.active [data-pane-id]")].map((el) => ({
            id: el.dataset.paneId || "",
            rect: el.getBoundingClientRect(),
          }));
        }

        // Outside canvas -> no drop target
        if (cx < canvasRect.left || cx > canvasRect.right || cy < canvasRect.top || cy > canvasRect.bottom) {
          dropTarget = null;
          place = canLeave ? dropPlaceAt(cx, cy, viewId) : null;
          if (place) paintDropPlace(place);
          else snapPreview.style.display = "none";
          return;
        }
        place = null;

        const pad = 4;
        const hit = paneRects.find(
          ({ rect }) => cx >= rect.left && cx <= rect.right && cy >= rect.top && cy <= rect.bottom,
        );
        // 0. Over the title bar of a pane: become its tab. A tab over its own bar stays.
        if (hit && (tab || hit.id !== paneId) && cy - hit.rect.top <= TAB_BAR) {
          dropTarget = hit.id !== paneId ? { targetId: hit.id, zone: "tab" } : null;
          if (dropTarget) paintPreview(hit.rect.left + pad, hit.rect.top + pad, hit.rect.width - pad * 2, hit.rect.height - pad * 2, "tab");
          else snapPreview.style.display = "none";
          return;
        }

        // 1. Outer View Edge zones (24px margin around the entire canvas)
        const EDGE = 24;
        const EDGE_TOP = 8; // below it are the title bars
        if (cx - canvasRect.left <= EDGE) {
          dropTarget = { targetId: null, zone: "outer-left" };
          paintPreview(
            canvasRect.left + pad,
            canvasRect.top + pad,
            Math.max(120, canvasRect.width * 0.32) - pad * 2,
            canvasRect.height - pad * 2,
            "outer-left",
          );
          return;
        }
        if (canvasRect.right - cx <= EDGE) {
          const w = Math.max(120, canvasRect.width * 0.32);
          dropTarget = { targetId: null, zone: "outer-right" };
          paintPreview(
            canvasRect.right - w + pad,
            canvasRect.top + pad,
            w - pad * 2,
            canvasRect.height - pad * 2,
            "outer-right",
          );
          return;
        }
        if (!view.scrolling && cy - canvasRect.top <= EDGE_TOP) {
          dropTarget = { targetId: null, zone: "outer-top" };
          paintPreview(
            canvasRect.left + pad,
            canvasRect.top + pad,
            canvasRect.width - pad * 2,
            Math.max(90, canvasRect.height * 0.32) - pad * 2,
            "outer-top",
          );
          return;
        }
        if (!view.scrolling && canvasRect.bottom - cy <= EDGE) {
          const h = Math.max(90, canvasRect.height * 0.32);
          dropTarget = { targetId: null, zone: "outer-bottom" };
          paintPreview(
            canvasRect.left + pad,
            canvasRect.bottom - h + pad,
            canvasRect.width - pad * 2,
            h - pad * 2,
            "outer-bottom",
          );
          return;
        }

        // 2. Per-pane 5-zone snapping (left / right / top / bottom / center swap)
        if (!hit || (hit.id === paneId && !oneOfMany)) {
          dropTarget = null;
          snapPreview.style.display = "none";
          return;
        }

        const r = hit.rect;
        const nx = (cx - r.left) / Math.max(1, r.width);
        const ny = (cy - r.top) / Math.max(1, r.height);
        const BAND = 0.28;

        let zone: SnapZone = "swap";
        let px = r.left + pad;
        let py = r.top + pad;
        let pw = r.width - pad * 2;
        let ph = r.height - pad * 2;

        if (nx < BAND && nx <= ny && nx <= 1 - ny) {
          zone = "left";
          pw = r.width / 2 - pad * 1.5;
        } else if (nx > 1 - BAND && 1 - nx <= ny && 1 - nx <= 1 - ny) {
          zone = "right";
          px = r.left + r.width / 2 + pad * 0.5;
          pw = r.width / 2 - pad * 1.5;
        } else if (ny < BAND) {
          zone = "top";
          ph = r.height / 2 - pad * 1.5;
        } else if (ny > 1 - BAND) {
          zone = "bottom";
          py = r.top + r.height / 2 + pad * 0.5;
          ph = r.height / 2 - pad * 1.5;
        }

        if (tab && zone === "swap") {
          if (hit.id === paneId) {
            dropTarget = null;
            snapPreview.style.display = "none";
            return;
          }
          zone = "tab";
        }

        dropTarget = { targetId: hit.id, zone };
        paintPreview(px, py, pw, ph, zone);
      };

      const cleanup = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        window.removeEventListener("blur", onCancel);
        window.removeEventListener("keydown", onKey, true);
        hideSnapUi();
      };

      const onCancel = () => {
        dropTarget = null;
        place = null;
        cleanup();
      };

      const onKey = (ke: KeyboardEvent) => {
        if (ke.key === "Escape" && dragging) {
          ke.preventDefault();
          ke.stopPropagation();
          onCancel();
        }
      };

      const onUp = () => {
        const committed = dragging ? dropTarget : null;
        cleanup();
        if (dragging && place) return store.moveTerminal(viewId, single!, place.to);
        if (committed) {
          if (tab) moveTab(viewId, tab, committed.targetId, committed.zone);
          else store.movePane(viewId, paneId, committed.targetId, committed.zone);
          requestAnimationFrame(resizeActiveViewPanes);
        }
      };

      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      window.addEventListener("blur", onCancel);
      window.addEventListener("keydown", onKey, true);
    });
  };

  // Draggable resize handles for Spaces rail & Explorer sidebar (persisted in localStorage)
  const attachWidthResizer = (
    target: HTMLElement,
    storageKey: string,
    minW: number,
    maxW: number,
    defaultW: number,
  ): HTMLDivElement => {
    const saved = Number(localStorage.getItem(storageKey));
    const initW = Number.isFinite(saved) && saved >= minW && saved <= maxW ? saved : defaultW;
    target.style.width = `${initW}px`;

    const resizer = h("div", "panel-resizer");
    resizer.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
      const rect = target.getBoundingClientRect();
      const startX = ev.clientX;
      const startW = rect.width;
      let latestW = startW;
      resizer.classList.add("dragging");
      document.body.classList.add("is-resizing");
      document.body.style.cursor = "col-resize";
      showGhost(true, rect.left + startW, rect.top, rect.height);

      const onMove = (m: MouseEvent) => {
        latestW = Math.round(Math.min(maxW, Math.max(minW, startW + (m.clientX - startX))));
        showGhost(true, rect.left + latestW, rect.top, rect.height);
      };
      const onUp = () => {
        hideGhost();
        target.style.width = `${latestW}px`;
        if (resizer.dataset.overlay === "1") resizer.style.left = `${latestW}px`;
        resizer.classList.remove("dragging");
        document.body.classList.remove("is-resizing");
        document.body.style.cursor = "";
        localStorage.setItem(storageKey, String(latestW));
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        window.removeEventListener("blur", onUp);
        requestAnimationFrame(resizeActiveViewPanes);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      window.addEventListener("blur", onUp);
    });
    return resizer;
  };

  const sidebarResizer = attachWidthResizer(sidebar.el, "workbench.sidebarWidth", 160, 360, 204);
  const explorerResizer = attachWidthResizer(explorer.el, "workbench.explorerWidth", 190, 540, 256);

  workspace.append(canvasHost, emptyState);
  contentRow.append(explorer.el, explorerResizer, workspace);
  mainCol.append(topbar, contentRow);
  shell.append(sidebar.el, sidebarResizer, mainCol);
  app.appendChild(shell);

  // --- Mount & sync panes ---

  const newTab = (paneId: string) => void openNewTerminal(store.activeSpace(), { targetPaneId: paneId, asTab: true });
  const tabActions = (viewId: string): TabActions => ({
    stage: (t) => agentStage([t], sidebar.isUnseen),
    closePane: (id) => closePaneSmart(viewId, id),
    paneMenu: (id, x, y) => showPaneMenu(viewId, id, x, y),
  });

  /** The frame of a terminal or extension pane: header with title, zoom, split and close buttons. */
  const createPaneFrame = (
    viewId: string,
    pane: Exclude<PaneModel, { type: "docs" }>,
    opts: { icon: "agent" | "terminal" | "puzzle"; closeTitle: string; onClose: () => void },
  ) => {
    const frame = h("div", "pane-frame");
    frame.dataset.paneId = pane.id;
    frame.addEventListener("mousedown", () => store.focusPane(viewId, pane.id));

    const button = (cls: string, icon: string, title: string, fn: () => void) =>
      h("button", cls, {
        innerHTML: icon,
        title,
        onclick: (e) => {
          e.stopPropagation();
          fn();
        },
      });
    const split = (dir: "row" | "col") => () =>
      openNewTerminal(store.activeSpace(), { dir, targetPaneId: pane.id });
    const zoom = () => {
      store.focusPane(viewId, pane.id);
      store.toggleZoomPane(viewId);
    };

    const header = h("div", "pane-header", { title: "Drag to move · Double-click to fold (beside another pane: to zoom)" });
    const ic = h("span", opts.icon === "agent" ? "pane-ic agent" : "pane-ic", { innerHTML: uiIcon(opts.icon, 13) });
    const titleEl = h("span", "pane-name", { textContent: pane.title });
    const zoomPill = button("pane-zoom-pill", "", "Show all panes (Ctrl+Shift+Z)", () => store.toggleZoomPane(viewId));
    zoomPill.type = "button";
    zoomPill.style.display = "none";
    const subEl = h("span", "pane-sub");
    const tabs = createTabBar(viewId, pane.id, tabActions(viewId));
    const zoomBtn = button("icon-btn pane-act", uiIcon("winMax", 12), "Zoom pane (Ctrl+Shift+Z)", zoom);
    zoomBtn.style.display = "none";
    const fold = () => {
      store.togglePaneFold(viewId, pane.id);
      requestAnimationFrame(resizeActiveViewPanes); // the neighbour gets the space, or gives it back
    };
    const actions = h("div", "pane-actions");
    actions.append(
      button("icon-btn pane-act", uiIcon("plus", 13), "New terminal tab", () => newTab(pane.id)),
      ...(canFold(pane) ? [button("icon-btn pane-act pane-fold-btn", uiIcon("minus", 13), "Fold to the title bar", fold)] : []),
      button("icon-btn pane-act", uiIcon("splitRight", 13), "Split right", split("row")),
      button("icon-btn pane-act", uiIcon("splitDown", 13), "Split down", split("col")),
      zoomBtn,
      button("icon-btn pane-act pane-close", uiIcon("close", 13), opts.closeTitle, opts.onClose),
    );
    header.append(ic, titleEl, tabs.el, zoomPill, subEl, actions);

    const body = h("div", "pane-body");
    frame.append(header, body);
    attachPaneDrag(header, viewId, pane.id, () => titleEl.textContent || pane.title);
    attachTitleBarClicks(header, frame, { fold: canFold(pane) ? fold : zoom, zoom });
    return { frame, header, titleEl, iconEl: ic, zoomPill, subEl, zoomBtn, actions, body, zoom, tabs };
  };

  /** The second step of "Move to Space…" and "Move to…": the places to choose from. A terminal can also go to another tab. */
  const showMovePicker = (x: number, y: number, view: ViewModel, move: (spaceId: string) => void, terminal?: string) => {
    const dismiss = () => {
      menu.remove();
      window.removeEventListener("click", dismiss);
    };
    const { el: menu, item, sep } = createMenu(dismiss, { left: Math.max(8, Math.min(x, window.innerWidth - 370)), top: y }, "move-menu");
    if (terminal) {
      for (const v of store.viewsInSpace(view.spaceId)) {
        if (v.id === view.id) continue;
        const name = viewName(v, store.state.terminals, true);
        item({ innerHTML: escapeHtml(name), title: name }, () => store.moveTerminal(view.id, terminal, { viewId: v.id }), "", "tab");
      }
      if (Object.keys(view.panes).length > 1) item("New Tab", () => store.moveTerminal(view.id, terminal, { spaceId: view.spaceId }));
      sep();
    }
    for (const sp of store.orderedSpaces()) {
      if (sp.id === view.spaceId || sp.memory) continue;
      item(sp.name, () => move(sp.id), "", sp.machine ?? "this computer");
    }
    document.body.appendChild(menu);
    menu.style.top = `${Math.min(y, Math.max(8, window.innerHeight - menu.offsetHeight - 8))}px`;
    window.addEventListener("click", dismiss);
  };
  const hasOtherSpace = (spaceId: string) => store.orderedSpaces().some((s) => s.id !== spaceId && !s.memory);

  /** The menu of a terminal: on its title bar and on its tab. */
  const showPaneMenu = (viewId: string, paneId: string, x: number, y: number) => {
    const view = store.state.views.find((v) => v.id === viewId);
    const pane = view?.panes[paneId];
    if (!view || pane?.type !== "terminal") return;
    document.querySelectorAll(".ctx-menu").forEach((el) => el.remove());
    const dismiss = () => {
      menu.remove();
      window.removeEventListener("click", dismiss);
    };
    const { el: menu, item: add } = createMenu(dismiss, {
      left: Math.min(x, window.innerWidth - 220),
      top: Math.min(y, window.innerHeight - 220),
    });
    add(
      "Find in Terminal",
      () => {
        store.focusPane(viewId, paneId); // it may be behind another tab
        frameOf(paneId)?.querySelector(".term-host")?.dispatchEvent(new CustomEvent("sash:term-find", { bubbles: true }));
      },
      "",
      "Alt+F",
    );
    const inTabs = Boolean(findLeaf(view.root, paneId)?.tabs);
    if (inTabs) add("Move to Own Pane", () => store.moveTab(viewId, { paneId }, paneId, "right"));
    const canMove = Object.keys(view.panes).length > 1 || store.viewsInSpace(view.spaceId).length > 1 || hasOtherSpace(view.spaceId);
    if (pane.address && !pane.program && canMove) {
      add("Move to…", () => showMovePicker(x, y, view, (spaceId) => store.moveTerminal(viewId, paneId, { spaceId }), paneId));
    }
    if (pane.address) {
      const hcTerm = store.state.terminals.find((t) => t.address === pane.address);
      add("Send to Background (Park)", () => parkPane(viewId, pane.id));
      add(
        hcTerm?.keep ? "✓ Keep Alive on Crash" : "Keep Alive on Crash",
        async () => {
          await api.hcTerminalKeep(pane.address!, !hcTerm?.keep).catch(() => {});
          void refreshHc();
        },
      );
      add("Copy Address", () => api.clipboardWrite(pane.address!));
      const { terminals, views } = store.state;
      const shown = views.some((v) => Object.values(v.panes).some((p) => isHelpersPane(p) && p.props.parent === pane.address));
      if (!shown && helpersOf(pane.address, terminals, views).length > 0) {
        add("Show Started Agents", () => store.openHelpersPane(viewId, pane.id));
      }
    }
    // Only when the shell works in another folder than its Space.
    const space = store.state.spaces.find((sp) => sp.id === store.state.views.find((v) => v.id === viewId)?.spaceId);
    const { cwd } = resolveLivePaneCwd(pane, space);
    if (cwd !== "/" && cwd !== (space?.cwd || "").replace(/\/+$/, "")) {
      add(`Convert View to Space "${basename(cwd)}"`, () => convertViewToSpace(viewId, pane.id));
    }
    const zoom = () => {
      store.focusPane(viewId, paneId);
      store.toggleZoomPane(viewId);
    };
    add("Toggle Zoom", zoom, "", keyLabel("pane.zoom"));
    add(inTabs ? "Close Tab" : "Close Pane", () => closePaneSmart(viewId, pane.id), "danger", keyLabel("pane.close"));
    document.body.appendChild(menu);
    window.addEventListener("click", dismiss);
  };

  const ensureTermPane = (viewId: string, pane: Extract<PaneModel, { type: "terminal" }>): MountedTerm => {
    const existing = mountedTerms.get(pane.id);
    if (existing) return existing;

    const { frame, header, titleEl, iconEl, zoomPill, subEl, zoomBtn, body, tabs } = createPaneFrame(viewId, pane, {
      icon: pane.isAgent ? "agent" : "terminal",
      closeTitle: pane.isAgent ? "Close pane (the agent keeps running)" : "Close & stop shell",
      onClose: () => closePaneSmart(viewId, pane.id),
    });
    header.title = "Drag to move · Double-click to fold (beside another pane: to zoom) · Right-click for menu";
    header.oncontextmenu = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      showPaneMenu(viewId, pane.id, ev.clientX, ev.clientY);
    };

    const plugin = getPanePlugin("terminal");
    const instance: PaneInstance = plugin
      ? plugin.mount(
          body,
          {
            id: pane.id,
            type: "terminal",
            title: pane.title,
            props: {
              address: pane.address,
              machine: pane.machine,
              cwd: pane.cwd,
              isAgent: pane.isAgent,
              agent: pane.agent,
            },
          },
          {
            viewId,
            openPdf,
            openFile,
            getCwd: () => {
              const v = store.state.views.find((x) => x.id === viewId);
              const sp = v ? store.state.spaces.find((s) => s.id === v.spaceId) : store.activeSpace();
              const livePane = v?.panes[pane.id];
              if (livePane?.type === "terminal") {
                return resolveLivePaneCwd(livePane, sp).cwd;
              }
              return resolveLivePaneCwd(pane, sp).cwd;
            },
            closeSelf: () => void closePaneSmart(viewId, pane.id, true),
            restartSelf: () => void restartPane(viewId, pane.id),
            peekTerminal: peekAddress,
          },
        )
      : { dispose: () => {} };

    const rec: MountedTerm = { frame, titleEl, iconEl, subEl, zoomPill, zoomBtn, instance, tabs };
    mountedTerms.set(pane.id, rec);
    return rec;
  };

  const ensureDocPane = (viewId: string, paneId: string): DocGroupHandle => {
    const existing = mountedDocs.get(paneId);
    if (existing) return existing;
    const handle = createDocGroupPane(viewId, paneId, {
      openPdf,
      onSplit: (dir) => openNewTerminal(store.activeSpace(), { dir, targetPaneId: paneId }),
      onNewTab: () => newTab(paneId),
      tabs: tabActions(viewId),
    });
    attachPaneDrag(handle.header, viewId, paneId, () => {
      const v = store.state.views.find((x) => x.id === viewId);
      const p = v?.panes[paneId];
      if (p?.type === "docs") {
        const active = p.docs.find((d) => d.id === p.activeDocId) ?? p.docs[0];
        return active?.title || "Documents";
      }
      return "Documents";
    });
    mountedDocs.set(paneId, handle);
    return handle;
  };

  const ensureCustomPane = (
    viewId: string,
    pane: Extract<PaneModel, { type: "custom" }>,
  ): MountedCustom => {
    const existing = mountedCustoms.get(pane.id);
    if (existing && existing.hasPlugin === Boolean(getPanePlugin(pane.pluginType))) return existing;
    if (existing) {
      // Its extension arrived (user extensions load after the first drawing) or left: mount again.
      mountedCustoms.delete(pane.id);
      existing.frame.remove();
      try {
        existing.instance.dispose();
      } catch {}
    }

    const helpers = pane.pluginType === HELPERS_PANE;
    const { frame, titleEl, iconEl, zoomPill, zoomBtn, body, tabs } = createPaneFrame(viewId, pane, {
      icon: helpers ? "agent" : "puzzle",
      closeTitle: helpers ? "Close pane (the agents keep running)" : "Close pane",
      onClose: () => {
        store.rememberClosed(viewId, pane.id);
        store.closePane(viewId, pane.id);
      },
    });

    const plugin = getPanePlugin(pane.pluginType);
    const instance: PaneInstance = plugin
      ? plugin.mount(
          body,
          { id: pane.id, type: pane.pluginType, title: pane.title, props: pane.props },
          { viewId, openPdf, openFile, peekTerminal: peekAddress, closeSelf: () => store.closePane(viewId, pane.id) },
        )
      : {
          dispose: () => {},
        };
    if (!plugin) {
      body.innerHTML = `<div class="pdf-status">Extension pane "${escapeHtml(pane.pluginType)}" is disabled.</div>`;
    }

    const rec: MountedCustom = { frame, titleEl, iconEl, zoomPill, zoomBtn, instance, tabs, hasPlugin: Boolean(plugin) };
    mountedCustoms.set(pane.id, rec);
    return rec;
  };

  // --- Recursive 2D Layout Tree builder with draggable splitters ---

  const resizeActiveViewPanes = () => {
    const v = store.activeView();
    if (!v) return;
    for (const p of visiblePanes(v)) {
      if (p.type === "terminal") mountedTerms.get(p.id)?.instance.resize?.();
      else if (p.type === "docs") mountedDocs.get(p.id)?.resize();
      else mountedCustoms.get(p.id)?.instance.resize?.();
    }
  };

  /** Title, focus, zoom and folder of a terminal or extension pane. */
  const syncPaneFrame = (view: ViewModel, pane: Exclude<PaneModel, { type: "docs" }>, mounted: MountedCustom) => {
    const totalPanes = collectLeaves(view.root).length;
    const isZoomed = view.zoomedPaneId === pane.id && totalPanes > 1;
    const { frame, titleEl, iconEl, zoomPill, zoomBtn } = mounted;
    frame.classList.toggle("focused", view.activePaneId === pane.id);
    frame.classList.toggle("zoomed", isZoomed);
    const folded = Boolean(pane.folded) && !isZoomed;
    const foldBtn = frame.querySelector<HTMLElement>(".pane-fold-btn");
    if (foldBtn && folded !== frame.classList.contains("folded")) {
      foldBtn.innerHTML = uiIcon(folded ? "chevronUp" : "minus", 13);
      foldBtn.title = folded ? "Open the pane again" : "Fold to the title bar";
    }
    frame.classList.toggle("folded", folded);
    // An agent's bar names its task and state, as its tab does: several agents side by side stay apart.
    const { terminals } = store.state;
    const agent = pane.type === "terminal" && isAgentPane(pane, terminals);
    const term = agent ? terminals.find((t) => t.address === pane.address) : undefined;
    const name = agent ? paneName(pane, terminals, true) : pane.title;
    if (titleEl.textContent !== name) titleEl.textContent = titleEl.title = name;
    const iconCls = `pane-ic${agent || isHelpersPane(pane) ? " agent" : ""} ${term ? agentStage([term], sidebar.isUnseen) : ""}`.trim();
    if (iconEl.className !== iconCls) {
      iconEl.className = iconCls;
      iconEl.innerHTML = paneIcon(pane, terminals, 13);
      const close = frame.querySelector<HTMLElement>(".pane-close");
      if (close && pane.type === "terminal") close.title = agent ? "Close pane (the agent keeps running)" : "Close & stop shell";
    }
    const several = Boolean(findLeaf(view.root, pane.id)?.tabs);
    mounted.tabs.sync();
    const header = titleEl.parentElement!;
    header.classList.toggle("tabbed", several);
    header.classList.toggle("with-tabs", !several && isHelpersPane(pane)); // its name, then its tabs
    zoomPill.style.display = isZoomed ? "inline-flex" : "none";
    if (isZoomed) zoomPill.innerHTML = `${uiIcon("unzoom", 11)}<span>Zoomed · ${totalPanes} panes</span>`;
    zoomBtn.style.display = totalPanes > 1 ? "inline-flex" : "none";
    zoomBtn.innerHTML = uiIcon(isZoomed ? "unzoom" : "winMax", 12);
    zoomBtn.title = isZoomed ? "Show all panes (Ctrl+Shift+Z)" : "Zoom pane (Ctrl+Shift+Z)";
    if (pane.type !== "terminal") return;

    const { subEl } = mounted as MountedTerm;
    const sp = store.state.spaces.find((s) => s.id === view.spaceId);
    const branch = sp && store.state.spaceStatus[sp.id]?.branch;
    const { cwd: liveCwd } = resolveLivePaneCwd(pane, sp);
    const shortCwd = liveCwd.replace(/^\/home\/[^/]+/, "~");
    const sameRoot = liveCwd === (sp?.cwd || "").replace(/\/+$/, "");
    subEl.textContent = sameRoot && branch ? `${shortCwd} · ${branch}` : shortCwd;
  };

  const syncDocPane = (view: ViewModel, pane: Extract<PaneModel, { type: "docs" }>, handle: DocGroupHandle) => {
    const totalPanes = collectLeaves(view.root).length;
    const zoomed = view.zoomedPaneId === pane.id && totalPanes > 1;
    handle.sync(pane, view.activePaneId === pane.id, { zoomed, totalPanes });
  };

  const buildNodeEl = (view: ViewModel, node: LayoutNode): HTMLElement => {
    if (node.kind === "leaf") {
      const pane = view.panes[node.paneId];
      if (!pane) return h("div", "pane-frame");
      if (pane.type === "docs") {
        const handle = ensureDocPane(view.id, pane.id);
        syncDocPane(view, pane, handle);
        return handle.frame;
      }
      const mounted = pane.type === "custom" ? ensureCustomPane(view.id, pane) : ensureTermPane(view.id, pane);
      syncPaneFrame(view, pane, mounted);
      return mounted.frame;
    }

    const box = h("div", `split-box ${node.dir}`);
    box.dataset.splitId = node.id;

    const slotA = h("div", "split-slot");
    slotA.style.flex = `${node.ratio} 1 0px`;
    slotA.appendChild(buildNodeEl(view, node.a));

    const SNAP_POINTS = [0.25, 1 / 3, 0.5, 2 / 3, 0.75];
    const SNAP_THRESH = 0.022;

    const handle = h("div", `split-handle ${node.dir}`, {
      title: "Drag to resize (snaps to 25/33/50/67/75%, hold Shift for free) · Double-click for 50/50",
    });
    handle.addEventListener("dblclick", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.shiftKey) {
        store.applyGridLayout(view.id, "equalize");
      } else {
        store.setSplitRatio(view.id, node.id, 0.5, true);
      }
    });
    handle.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      const rect = box.getBoundingClientRect();
      const isRow = node.dir === "row";
      const total = isRow ? rect.width : rect.height;
      const start = isRow ? rect.left : rect.top;
      const curRatio = parseFloat(slotA.style.flex) || node.ratio;
      let lastRatio = curRatio;
      let snapped = false;
      handle.classList.add("dragging");
      document.body.classList.add("is-resizing");
      document.body.style.cursor = isRow ? "col-resize" : "row-resize";

      const paintGhost = (ratio: number, isSnapped: boolean) => {
        if (isRow) showGhost(true, rect.left + total * ratio, rect.top, rect.height, { snapped: isSnapped, ratio });
        else showGhost(false, rect.left, rect.top + total * ratio, rect.width, { snapped: isSnapped, ratio });
      };
      paintGhost(lastRatio, false);

      const onMove = (m: MouseEvent) => {
        const pos = (isRow ? m.clientX : m.clientY) - start;
        let r = Math.min(0.85, Math.max(0.15, pos / Math.max(1, total)));
        snapped = false;
        if (!m.shiftKey) {
          for (const sp of SNAP_POINTS) {
            if (Math.abs(r - sp) <= SNAP_THRESH) {
              r = sp;
              snapped = true;
              break;
            }
          }
        }
        lastRatio = r;
        paintGhost(lastRatio, snapped);
      };
      const onUp = () => {
        hideGhost();
        slotA.style.flex = `${lastRatio} 1 0px`;
        slotB.style.flex = `${1 - lastRatio} 1 0px`;
        handle.classList.remove("dragging");
        document.body.classList.remove("is-resizing");
        document.body.style.cursor = "";
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        window.removeEventListener("blur", onUp);
        store.setSplitRatio(view.id, node.id, lastRatio, true);
        requestAnimationFrame(resizeActiveViewPanes);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      window.addEventListener("blur", onUp);
    });

    const slotB = h("div", "split-slot");
    slotB.style.flex = `${1 - node.ratio} 1 0px`;
    slotB.appendChild(buildNodeEl(view, node.b));

    box.append(slotA, handle, slotB);
    return box;
  };

  // Persistent per-View DOM layers inside canvasHost so switching Views/Spaces NEVER unmounts,
  // re-renders, or resets scroll/WebGL state of any pane!
  interface MountedView {
    el: HTMLDivElement;
    layoutSig: string;
    /** The element that holds each place of the layout, by `leafKey`. */
    slots: Map<string, HTMLElement>;
    folds?: string;
    strip?: ScrollStrip;
  }
  const mountedViews = new Map<string, MountedView>();
  const canvasPress = pressGuard(canvasHost);
  const parking = document.createElement("div");
  parking.style.display = "none";
  app.appendChild(parking);

  let lastFocusedKey = "";
  const focusActivePane = () => {
    // Never steal focus away from an open modal or text input!
    if (document.querySelector(".modal-backdrop")) return;
    if (isTextField(document.activeElement as HTMLElement | null)) return;
    const view = store.activeView();
    const ap = view?.activePaneId ? view.panes[view.activePaneId] : undefined;
    if (ap?.type === "terminal") mountedTerms.get(ap.id)?.instance.focus?.();
    else if (ap?.type === "docs") mountedDocs.get(ap.id)?.focus();
    else if (ap?.type === "custom") mountedCustoms.get(ap.id)?.instance.focus?.();
  };
  setPaneFocus(focusActivePane);
  focusPaneAfterClicks();
  window.addEventListener("contextmenu", blockBrowserMenu);
  let lastActiveViewId = "";
  let lastRevealed = "";

  /** Names a place in the layout. It stays the same when another tab comes to the front. */
  const leafKey = (l: LayoutLeaf) => leafPanes(l)[0];
  const serializeLayout = (n: LayoutNode): string =>
    n.kind === "leaf" ? leafKey(n) : `(${n.id}:${n.dir}:${serializeLayout(n.a)},${serializeLayout(n.b)})`;
  const computeViewLayoutSig = (v: ViewModel): string =>
    v.root ? `${v.zoomedPaneId ?? ""}|${serializeLayout(v.root)}` : "empty";

  /** Height in px of a slot that holds only folded panes, else null. */
  const foldedHeight = (slot: Element): number | null => {
    const child = slot.firstElementChild;
    if (!child || !slot.parentElement?.classList.contains("col")) return null;
    if (child.classList.contains("pane-frame")) return child.classList.contains("folded") ? TAB_BAR : null;
    if (!child.classList.contains("split-box") || !child.classList.contains("col") || child.children.length !== 3) return null;
    const a = foldedHeight(child.children[0]);
    const b = foldedHeight(child.children[2]);
    return a !== null && b !== null ? a + b + 1 : null; // and the line between them
  };
  /** Gives folded panes the height of their title bar, and the rest to their neighbour. */
  const syncFolds = (layer: HTMLElement) => {
    for (const box of layer.querySelectorAll<HTMLElement>(".split-box.col")) {
      if (box.children.length !== 3) continue;
      const slots = [box.children[0] as HTMLElement, box.children[2] as HTMLElement];
      const heights = slots.map(foldedHeight);
      slots.forEach((slot, i) => {
        const hgt = heights[i];
        slot.classList.toggle("fold-fixed", hgt !== null);
        slot.classList.toggle("fold-grow", hgt === null && heights[1 - i] !== null);
        if (hgt !== null) slot.style.setProperty("--fold-h", `${hgt}px`);
      });
    }
  };

  const parkPanes = (paneIds: string[]) => {
    for (const pid of paneIds) {
      const frame = frameOf(pid);
      if (frame?.parentElement) parking.appendChild(frame);
    }
  };

  /** The pane elements that a View shows now. */
  const paneFrames = (view: ViewModel): PaneFrames => {
    const frames: PaneFrames = new Map();
    const layer = mountedViews.get(view.id)?.el;
    for (const pid of Object.keys(view.panes)) {
      const frame = frameOf(pid);
      if (frame && layer?.contains(frame)) frames.set(pid, frame);
    }
    return frames;
  };

  const mapTitle = (pane: PaneModel): string =>
    (pane.type === "docs" ? (pane.docs.find((d) => d.id === pane.activeDocId) ?? pane.docs[0])?.title : pane.title) ||
    "Pane";

  const frameOf = (paneId: string) =>
    mountedTerms.get(paneId)?.frame ?? mountedDocs.get(paneId)?.frame ?? mountedCustoms.get(paneId)?.frame;

  /** Puts the tab in front into each place. Only that place changes, so no other terminal moves. */
  const syncFrontTabs = (view: ViewModel, mv: MountedView): boolean => {
    let changed = false;
    for (const leaf of collectLeaves(view.root)) {
      const key = leafKey(leaf);
      const frame = frameOf(leaf.paneId);
      if (frame && mv.el.contains(frame)) {
        mv.slots.set(key, frame.parentElement!);
        continue;
      }
      const slot = mv.slots.get(key);
      if (!slot || (slot !== mv.el && !mv.el.contains(slot))) continue;
      const old = slot.querySelector<HTMLElement>(":scope > .pane-frame");
      if (old) parking.appendChild(old);
      slot.prepend(buildNodeEl(view, leaf));
      restoreScroll(slot);
      changed = true;
    }
    return changed;
  };

  /** Draws a View as scrolling columns. Columns that stay are not touched, so their panes keep their size. */
  const renderStrip = (view: ViewModel, mv: MountedView) => {
    if (!mv.strip) {
      parkPanes(Object.keys(view.panes));
      mv.el.innerHTML = "";
      mv.strip = createScrollStrip({ showGhost, hideGhost });
      mv.el.append(mv.strip.el);
    }
    mv.layoutSig = "";
    const widths = columnWidths(view);
    const cols = layoutColumns(view.root).map((node, i) => {
      const paneIds = collectLeafIds(node);
      return {
        key: serializeLayout(node),
        width: widths[i],
        paneIds,
        build: () => buildNodeEl(view, node),
        onWidth: (w: number) => store.setColumnWidth(view.id, paneIds[0], w),
        title: paneIds.map((id) => mapTitle(view.panes[id])).join("\n"),
        active: paneIds.includes(view.activePaneId ?? ""),
        onSelect: () => {
          const cur = store.state.views.find((v) => v.id === view.id);
          if (!paneIds.includes(cur?.activePaneId ?? "")) store.focusPane(view.id, paneIds[0]);
        },
      };
    });
    const changed = mv.strip.sync(cols, () => parkPanes(Object.keys(view.panes).filter((p) => !mv.strip!.holds(p))));
    syncVisiblePaneMetadata(view);
    if (changed) restoreScroll(mv.el);
    return syncFrontTabs(view, mv) || changed;
  };

  const syncVisiblePaneMetadata = (view: ViewModel) => {
    for (const pane of Object.values(view.panes)) {
      if (pane.type === "docs") {
        const handle = mountedDocs.get(pane.id);
        if (handle) syncDocPane(view, pane, handle);
      } else {
        const mounted = pane.type === "custom" ? mountedCustoms.get(pane.id) : mountedTerms.get(pane.id);
        if (mounted) syncPaneFrame(view, pane, mounted);
      }
    }
  };

  const STAGE_TITLES = {
    working: "An agent is working here",
    blocked: "An agent waits for you here",
    done: "An agent finished here",
  };
  let lastViewTabsSig = "";
  const renderViewsAndCanvas = () => {
    let beforeFold: PaneRects | null = null;
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const st = store.state;
    const spaceViews = store.viewsInSpace(st.activeSpaceId);
    const activeView = store.activeView();

    // Sync top bar buttons
    sidebarBtn.hidden = !st.sidebarCollapsed;
    explorerBtn.classList.toggle("active", Boolean(activeView?.explorerMode));

    // Render View tabs for active Space
    const stageOf = (v: ViewModel) => viewStage(v, st.terminals, sidebar.isUnseen);
    const quietAge = (v: ViewModel) => formatShortAge(quietSince(v) ?? undefined);
    // Only when they change: a rebuild between mouse press and release loses the click.
    const viewTabsSig = JSON.stringify([
      activeView?.id,
      spaceViews.map((v) => {
        const n = collectLeaves(v.root).length;
        return [v.id, viewName(v), viewIcon(v), n, Boolean(v.zoomedPaneId && v.panes[v.zoomedPaneId] && n > 1), stageOf(v), quietAge(v)];
      }),
    ]);
    const rebuildViewTabs = viewTabsSig !== lastViewTabsSig;
    lastViewTabsSig = viewTabsSig;
    if (rebuildViewTabs) viewsScroll.innerHTML = "";
    for (const v of rebuildViewTabs ? spaceViews : []) {
      const age = quietAge(v);
      const el = h("div", `tab${v.id === activeView?.id ? " active" : ""}${age ? " quiet" : ""}`, {
        title: `${viewName(v)}\n${age ? `Quiet for ${age}: not looked at, and nothing is running\n` : ""}Click to switch · Double-click to rename`,
      });

      const paneCount = collectLeaves(v.root).length;
      const viewZoomed = Boolean(v.zoomedPaneId && v.panes[v.zoomedPaneId] && paneCount > 1);

      // One icon with the state as a badge on it, the name, and a slot for the pane count.
      const stage = stageOf(v);
      const icon = h("span", `tab-icon ${stage}`, { innerHTML: viewIcon(v), title: stage ? STAGE_TITLES[stage] : "" });
      const title = h("span", "tab-title", { textContent: viewName(v, st.terminals, true) });
      const count = age
        ? h("span", "tab-count", { textContent: age })
        : h("span", "tab-count", { textContent: String(paneCount), title: `${paneCount} panes` });

      const close = h("button", "tab-close", { innerHTML: uiIcon("close", 11) });
      close.onclick = (e) => {
        e.stopPropagation();
        closeViewSmart(v.id);
      };

      if (viewZoomed) {
        const zBadge = h("span", "tab-zoom-badge", {
          textContent: "Z",
          title: "Pane zoomed · click to show all panes (Ctrl+Shift+Z)",
        });
        zBadge.onclick = (e) => {
          e.stopPropagation();
          store.selectView(v.id);
          store.toggleZoomPane(v.id);
        };
        el.append(icon, title, zBadge, close);
      } else {
        el.append(icon, title, ...(paneCount > 1 || age ? [count] : []), close);
      }
      el.classList.toggle("multi", paneCount > 1);
      el.onclick = () => store.selectView(v.id);
      el.dataset.viewId = v.id;
      attachViewDrag(el, v.id, viewName(v, st.terminals, true));
      // Middle-click closes the View (browser/VS Code convention)
      el.onmousedown = (e) => {
        if (e.button === 1) e.preventDefault(); // block autoscroll / X11 primary paste
      };
      el.onauxclick = (e) => {
        if (e.button !== 1) return;
        e.preventDefault();
        e.stopPropagation();
        closeViewSmart(v.id);
      };
      el.ondblclick = async () => {
        const next = await promptDialog({
          title: "Rename View",
          defaultValue: v.name,
          confirmLabel: "Rename",
        });
        if (next?.trim()) store.renameView(v.id, next.trim());
      };
      el.oncontextmenu = (e) => {
        e.preventDefault();
        closePresetMenu();
        const { el: menu, item: addItem } = createMenu(closePresetMenu, {
          left: Math.min(e.clientX, window.innerWidth - 195),
          top: e.clientY + 4,
        });

        if (hasOtherSpace(v.spaceId)) {
          addItem("Move to Space…", () => showMovePicker(e.clientX, e.clientY + 4, v, (to) => store.moveViewToSpace(v.id, to)));
        }
        addItem("Convert View to Space", () => convertViewToSpace(v.id));
        addItem("Rename View…", async () => {
          const next = await promptDialog({
            title: "Rename View",
            defaultValue: v.name,
            confirmLabel: "Rename",
          });
          if (next?.trim()) store.renameView(v.id, next.trim());
        }, "", keyLabel("view.rename"));
        addItem("Close View", () => closeViewSmart(v.id), "danger", keyLabel("view.close"));

        document.body.appendChild(menu);
        viewPresetMenu = menu;
      };
      viewsScroll.appendChild(el);
    }

    syncBackgroundAgents();

    // Dispose mounted panes & view layers that no longer exist
    const liveViewIds = new Set(st.views.map((v) => v.id));
    for (const [vid, mv] of mountedViews) {
      if (!liveViewIds.has(vid)) {
        mv.el.remove();
        mountedViews.delete(vid);
        mv.strip?.dispose();
      }
    }
    const allLivePaneIds = new Set(st.views.flatMap((v) => Object.keys(v.panes)));
    for (const [pid, mt] of mountedTerms) {
      if (!allLivePaneIds.has(pid)) {
        mountedTerms.delete(pid);
        mt.frame.remove();
        mt.tabs.dispose();
        try {
          mt.instance.dispose();
        } catch {}
      }
    }
    for (const [pid, md] of mountedDocs) {
      if (!allLivePaneIds.has(pid)) {
        mountedDocs.delete(pid);
        md.frame.remove();
        try {
          md.dispose();
        } catch {}
      }
    }
    for (const [pid, mc] of mountedCustoms) {
      if (!allLivePaneIds.has(pid)) {
        mountedCustoms.delete(pid);
        mc.frame.remove();
        mc.tabs.dispose();
        try {
          mc.instance.dispose();
        } catch {}
      }
    }

    // Toggle visibility of all mounted View layers in O(1) without touching DOM hierarchy!
    for (const [vid, mv] of mountedViews) {
      mv.el.classList.toggle("active", Boolean(activeView && activeView.root && vid === activeView.id));
    }

    if (activeView && activeView.root) {
      emptyState.style.display = "none";
      canvasHost.style.display = "flex";

      let mv = mountedViews.get(activeView.id);
      if (!mv) {
        const layer = h("div", "view-layer active");
        canvasHost.appendChild(layer);
        mv = { el: layer, layoutSig: "", slots: new Map() };
        mountedViews.set(activeView.id, mv);
      }
      mv.el.classList.add("active");

      const onStrip = Boolean(activeView.scrolling) && !(activeView.zoomedPaneId && activeView.panes[activeView.zoomedPaneId]);
      const syncRatiosIn = (root: LayoutNode, layer: HTMLElement): boolean => {
        let changed = false;
        const syncRatios = (n: LayoutNode) => {
          if (n.kind === "leaf") return;
          const box = layer.querySelector<HTMLElement>(`.split-box[data-split-id="${n.id}"]`);
          if (box && box.children.length === 3) {
            const aEl = box.children[0] as HTMLElement;
            const bEl = box.children[2] as HTMLElement;
            const wantA = `${n.ratio} 1 0px`;
            const wantB = `${1 - n.ratio} 1 0px`;
            if (aEl.style.flex !== wantA) {
              aEl.style.flex = wantA;
              changed = true;
            }
            if (bEl.style.flex !== wantB) {
              bEl.style.flex = wantB;
              changed = true;
            }
          }
          syncRatios(n.a);
          syncRatios(n.b);
        };
        syncRatios(root);
        return changed;
      };
      const sig = computeViewLayoutSig(activeView);
      const folds = Object.values(activeView.panes).filter((p) => canFold(p) && p.folded).map((p) => p.id).join();
      if (mv.folds !== undefined && mv.folds !== folds && lastActiveViewId === activeView.id && (onStrip || sig === mv.layoutSig)) {
        beforeFold = paneRects(paneFrames(activeView));
      }
      mv.folds = folds;
      if (onStrip) {
        const fresh = !mv.strip;
        const changed = renderStrip(activeView, mv);
        const ratioChanged = syncRatiosIn(activeView.root, mv.el);
        if (changed || ratioChanged || lastActiveViewId !== activeView.id) requestAnimationFrame(resizeActiveViewPanes);
        const strip = mv.strip!;
        const target = `${activeView.id}:${activeView.activePaneId}`;
        if (changed || target !== lastRevealed) {
          lastRevealed = target;
          const paneId = activeView.activePaneId;
          // Not while the mouse is pressed: a moving strip would turn the click into a selection.
          canvasPress.run(() => requestAnimationFrame(() => paneId && strip.reveal(paneId, !fresh)));
        }
      } else if (sig !== mv.layoutSig) {
        // Not when the View was only opened: then there is no earlier place.
        const before = mv.layoutSig && lastActiveViewId === activeView.id ? paneRects(paneFrames(activeView)) : null;
        mv.layoutSig = sig;
        mv.strip?.dispose();
        mv.strip = undefined;
        // Only park panes belonging to THIS view while rebuilding THIS view's split tree
        parkPanes(Object.keys(activeView.panes));
        mv.el.innerHTML = "";
        const renderNode: LayoutNode =
          activeView.zoomedPaneId && activeView.panes[activeView.zoomedPaneId]
            ? { kind: "leaf", paneId: activeView.zoomedPaneId }
            : activeView.root;
        mv.el.appendChild(buildNodeEl(activeView, renderNode));
        restoreScroll(mv.el);
        mv.slots.clear();
        syncFrontTabs(activeView, mv);
        syncFolds(mv.el);
        if (before) animatePanes(before, paneFrames(activeView));
        requestAnimationFrame(resizeActiveViewPanes);
      } else {
        // View already mounted with identical split tree: zero DOM rebuild, just sync metadata & ratios in place!
        const tabChanged = !activeView.zoomedPaneId && syncFrontTabs(activeView, mv);
        syncVisiblePaneMetadata(activeView);
        const ratioChanged = !activeView.zoomedPaneId && syncRatiosIn(activeView.root, mv.el);
        if (tabChanged || ratioChanged || lastActiveViewId !== activeView.id) {
          requestAnimationFrame(resizeActiveViewPanes);
        }
      }
      lastActiveViewId = activeView.id;
    } else {
      if (activeView) {
        const mv = mountedViews.get(activeView.id);
        if (mv) {
          mv.strip?.dispose();
          mv.strip = undefined;
          mv.el.innerHTML = "";
          mv.layoutSig = "";
        }
      }
      lastActiveViewId = activeView?.id ?? "";
      canvasHost.style.display = "none";
      emptyState.style.display = "flex";
    }

    const map = activeView && mountedViews.get(activeView.id)?.strip?.map;
    if (mapHost.firstChild !== (map ?? null)) mapHost.replaceChildren(...(map ? [map] : []));

    // Hibernate hidden Views/panes (pauses xterm WebGL/cursorBlink/flush and PDF canvases/polling)
    const visiblePaneIds = new Set<string>();
    if (activeView && activeView.root) {
      if (activeView.zoomedPaneId && activeView.panes[activeView.zoomedPaneId]) {
        visiblePaneIds.add(activeView.zoomedPaneId);
      } else {
        for (const pid of collectLeafIds(activeView.root)) visiblePaneIds.add(pid);
      }
    }
    for (const [pid, mt] of mountedTerms) mt.instance.setVisible?.(visiblePaneIds.has(pid));
    for (const [pid, md] of mountedDocs) md.setVisible(visiblePaneIds.has(pid));
    for (const [pid, mc] of mountedCustoms) mc.instance.setVisible?.(visiblePaneIds.has(pid));

    if (activeView) {
      const layer = mountedViews.get(activeView.id)?.el;
      if (layer) syncFolds(layer);
      if (beforeFold) animatePanes(beforeFold, paneFrames(activeView));
    }

    // Zooming moves the pane in the page, and a moved element loses the keyboard: focus it again.
    const frontPane = activeView?.activePaneId ? activeView.panes[activeView.activePaneId] : undefined;
    const frontDoc = frontPane?.type === "docs" ? frontPane.activeDocId : "";
    const focusKey = `${activeView?.id ?? ""}:${frontPane?.id ?? ""}:${frontDoc}:${activeView?.zoomedPaneId ?? ""}`;
    if (focusKey !== lastFocusedKey) {
      lastFocusedKey = focusKey;
      if (activeView?.activePaneId) {
        requestAnimationFrame(focusActivePane);
        window.setTimeout(focusActivePane, 30);
      }
    } else if (focused && focused !== document.activeElement && canvasHost.contains(focused)) {
      // The layout changed on its own, such as a pane for new agents: go on typing in the same place.
      focused.focus({ preventScroll: true });
    }
  };

  let lastExplorerOpen = Boolean(store.activeView()?.explorerMode);
  let lastSidebarCollapsed = store.state.sidebarCollapsed;
  const renderAll = () => {
    const view = store.activeView();
    const explorerOpen = Boolean(view?.explorerMode);
    const sidebarCollapsed = store.state.sidebarCollapsed;
    const panelChanged = explorerOpen !== lastExplorerOpen || sidebarCollapsed !== lastSidebarCollapsed;
    // Measured only when a side panel opens or closes: measuring on every draw would cost time.
    const before = panelChanged && view && view.id === lastActiveViewId ? paneRects(paneFrames(view)) : null;
    noteViews();
    sidebar.renderExtensions();
    sidebar.render();
    explorer.render();
    sidebarResizer.style.display = sidebarCollapsed ? "none" : "";
    explorerResizer.style.display = explorerOpen ? "" : "none";
    const overlay = settings.value.explorerOverlay;
    contentRow.classList.toggle("explorer-overlay", overlay);
    explorerResizer.dataset.overlay = overlay ? "1" : "0";
    explorerResizer.style.left = overlay ? explorer.el.style.width : "";
    renderViewsAndCanvas();
    if (view && before) {
      animatePanes(before, paneFrames(view));
      if (explorerOpen && !lastExplorerOpen) slideIn(explorer.el);
      if (!sidebarCollapsed && lastSidebarCollapsed) slideIn(sidebar.el);
    }
    lastExplorerOpen = explorerOpen;
    lastSidebarCollapsed = sidebarCollapsed;
    if (!overlay && panelChanged) {
      requestAnimationFrame(resizeActiveViewPanes);
    }
  };

  // Before the first render: a PDF tab that was open at the last exit needs its viewer.
  extensions.register(pdfExtension, "built-in");
  extensions.register(latexExtension, "built-in");
  followMotionSetting();
  store.subscribe(renderAll);
  subscribePanes(renderAll);
  let lastExplorerOverlay = settings.value.explorerOverlay;
  settings.subscribe((s) => {
    if (s.explorerOverlay === lastExplorerOverlay) return;
    lastExplorerOverlay = s.explorerOverlay;
    renderAll();
    requestAnimationFrame(resizeActiveViewPanes);
  });
  renderAll();
  // The editor bundle takes about a second to start. Do it once the window is drawn, not at the first click.
  window.setTimeout(() => {
    preloadEditor()
      .then(() => import("./panes/editor"))
      .then((m) => m.warmEditor())
      .catch((err) => logger.warn("editor", `Preload failed: ${String(err)}`));
  }, 1000);

  window.addEventListener("resize", () => requestAnimationFrame(resizeActiveViewPanes));

  // The same actions from the keyboard and from Quick Open.
  const paneActions = {
    onNewSpace: () => openNewSpaceDialog(store.activeSpace().machine),
    onNewView: () => void openNewTerminal(store.activeSpace(), { newView: true }),
    onNewPane: () => void openNewTerminal(store.activeSpace()),
    onCloseView: () => {
      const v = store.activeView();
      if (v) closeViewSmart(v.id);
    },
    onClosePane: () => {
      const v = store.activeView();
      if (v?.activePaneId) closePaneSmart(v.id, v.activePaneId);
    },
    onUndoClose: () => void undoClose(),
    onNewTab: () => {
      const id = store.activeView()?.activePaneId;
      if (id) newTab(id);
      else void openNewTerminal(store.activeSpace());
    },
    onSplitPane: (dir: "row" | "col") => {
      const v = store.activeView();
      openNewTerminal(store.activeSpace(), { dir, targetPaneId: v?.activePaneId ?? null });
    },
  };

  const quickOpenActions: QuickOpenActions = {
    homeDir,
    onOpenFile: openFile,
    onOpenAgent: (term) => openExistingAgent(term),
    onOpenSettings: (tab) => openSettings(tab ?? "appearance"),
    onOpenShortcutsHelp: toggleShortcutsModal,
    ...paneActions,
    onEditSpace: openEditSpaceDialog,
    onOpenWorktrees: openWorktreesDialog,
    onLaunchAgent: (cmd, label) => openNewAgent(store.activeSpace(), cmd, label),
    onRefreshHc: () => void refreshHc(),
    onSyncHerdr: () => syncHerdrSpaces(true, true),
  };

  // Full Herdr-compatible keymap (capture phase so terminals/Monaco don't swallow navigation keys)
  installShortcuts({
    ...paneActions,
    onOpenAgent: (term) => openExistingAgent(term),
    isUnseen: sidebar.isUnseen,
    onOpenSettings: () => openSettings("behavior"),
    onQuickOpen: (prefix) => toggleQuickOpen(prefix, quickOpenActions),
  });
  void startTmuxKeys();

  // Commands by id, for extensions (the Vim leader keys): every palette command, and a few for a document.
  window.addEventListener("sash:command", (e) => {
    const { id, arg } = (e as CustomEvent<{ id: string; arg?: string }>).detail ?? { id: "" };
    const view = store.activeView();
    const pane = view?.activePaneId ? view.panes[view.activePaneId] : undefined;
    const docs = pane?.type === "docs" ? pane : undefined;
    const at = docs ? docs.docs.findIndex((d) => d.id === docs.activeDocId) : -1;
    const doc = docs?.docs[at];
    if (id === "quickopen") toggleQuickOpen((arg ?? "") as QuickOpenPrefix, quickOpenActions);
    else if (id === "doc.prev" || id === "doc.next") {
      const next = docs?.docs[at + (id === "doc.prev" ? -1 : 1)];
      if (view && docs && next) store.selectDoc(view.id, docs.id, next.id);
    } else if (id === "doc.close") {
      if (view && docs && doc) void guardUnsaved([doc.id], () => store.closeDoc(view.id, docs.id, doc.id));
    } else if (id === "doc.diff") {
      const root = store.activeSpace().cwd.replace(/\/+$/, "");
      if (doc?.kind === "editor" && doc.path.startsWith(`${root}/`)) {
        openDiff(root, doc.path.slice(root.length + 1), doc.machine);
      } else showToast("This file is not inside the Space's folder");
    } else buildCommands(quickOpenActions).find((c) => c.id === id)?.run({ split: false });
  });

  // Register built-in extensions (language packs + optional tools) & load user extensions from ~/.config/sash/extensions/
  registerExtraLanguages();
  extensions.register(vimExtension, "built-in");
  extensions.register(
    memoryExtension({
      root: memoryRoot,
      onOpen: () => {
        const { machine, dir } = memoryRoot();
        // Read first: a click must not make a folder that is not there.
        void api.listDir(dir, machine).catch(() => [] as string[]).then((names) => {
          if (names.length === 0) return showToast(`No notes in ${dir}`);
          store.openMemorySpace(machine, dir);
          if (names.includes("INDEX.md")) void openFile(`${dir}/INDEX.md`, machine);
        });
      },
    }),
    "built-in",
  );
  extensions.register(quotaExtension, "built-in");
  extensions.register(tailscaleExtension, "built-in");
  extensions.register(
    quietExtension({ isUnseen: sidebar.isUnseen, closeView: (id) => void closeViewSmart(id) }),
    "built-in",
  );
  extensions.register(dockerExtension, "built-in");
  extensions.subscribe(renderAll);
  renderExtTopButtons();
  extensions.reloadUserExtensions().catch(() => {});

  const machineRetry = new MachineRetry();
  const reconnectMachine = async (machine: string, manual: boolean): Promise<void> => {
    try {
      const res = await api.hcMachineReconnect(
        machine,
        tailscaleLoginOn() && (manual ? true : settings.value.autoOpenAuthUrl),
        manual,
      );
      machineRetry.result(machine, res);
      if (!manual) return;
      if (res.status === "connected") {
        machineRetry.clear(machine);
        store.setMachineAuthUrl(machine, null);
        showToast(`Reconnected ${machine}`);
        void refreshHc();
      } else if (res.status === "auth_required" && !tailscaleLoginOn()) {
        showToast(`${machine} asks for a login`);
      } else if (res.status === "auth_required") {
        if (res.url) {
          store.setMachineAuthUrl(machine, res.url);
        }
        if (res.opened) {
          showToast(`Opened Tailscale auth link for ${machine}`);
        } else if (res.url) {
          showToast(`${machine} needs Tailscale auth`);
        }
      } else if (res.status === "dialed") {
        showToast(`Reconnecting ${machine}…`);
        void refreshHc();
      } else if (res.status === "unreachable") {
        showToast(`${machine} is unreachable${res.detail ? `: ${res.detail}` : ""}`, "error");
      }
    } catch (err) {
      if (manual) {
        showToast(`Failed to reconnect ${machine}: ${String(err)}`, "error");
      }
    }
  };

  let hcInFlight = false;
  const refreshHc = async () => {
    if (hcInFlight) return;
    hcInFlight = true;
    try {
      const ls = await api.hcLs();
      const machines = Array.isArray(ls.machines)
        ? ls.machines
        : (await api.hcMachines().catch(() => ({ machines: [] }))).machines;
      // Harvest foreground.cwd directly from `terminal.list` when present; only query
      // `terminal.get` for active visible panes that omit it.
      let cwdChanged = false;
      const fgCwdByAddr = new Map<string, string>();
      for (const t of ls.terminals ?? []) {
        const fgCwd = t.foreground?.cwd;
        if (fgCwd) {
          fgCwdByAddr.set(t.address, fgCwd);
          if (liveCwdByAddr.get(t.address) !== fgCwd) {
            liveCwdByAddr.set(t.address, fgCwd);
            cwdChanged = true;
          }
        }
      }
      const activeView = store.activeView();
      if (activeView) {
        const missingAddrs = Object.values(activeView.panes)
          .filter((p): p is Extract<PaneModel, { type: "terminal" }> =>
            p.type === "terminal" && Boolean(p.address) && !fgCwdByAddr.has(p.address!),
          )
          .map((p) => p.address!);
        if (missingAddrs.length > 0) {
          await Promise.all(
            missingAddrs.map(async (addr) => {
              const c = await api.hcLiveCwd(addr).catch(() => "");
              if (c && liveCwdByAddr.get(addr) !== c) {
                liveCwdByAddr.set(addr, c);
                cwdChanged = true;
              }
            }),
          );
        }
      }
      // Prune stale liveCwdByAddr entries for dead terminals
      const liveSet = new Set((ls.terminals ?? []).filter((t) => t.state === "live").map((t) => t.address));
      for (const addr of liveCwdByAddr.keys()) {
        if (!liveSet.has(addr)) liveCwdByAddr.delete(addr);
      }
      store.setHcData(ls.terminals ?? [], machines ?? [], cwdChanged);
      canvasPress.run(() => store.syncHelperPanes()); // moves panes: not while the mouse is pressed there
      for (const name of machineRetry.due(machines ?? [], Date.now())) {
        void reconnectMachine(name, false);
      }
    } catch {}
    finally {
      hcInFlight = false;
    }
  };

  let lastHerdrVersionsSig = "";
  let herdrSyncInFlight = false;
  let herdrSyncSeq = 0;
  const syncHerdrSpaces = async (notify = false, force = false) => {
    if (herdrSyncInFlight && !force) return;
    herdrSyncInFlight = true;
    const mySeq = ++herdrSyncSeq;
    try {
      const [payload, ls] = await Promise.all([
        api.hcHerdrSpaces(),
        api.hcLs().catch(() => ({ terminals: store.state.terminals })),
      ]);
      if (mySeq !== herdrSyncSeq) return;
      const verSig = JSON.stringify(payload.versions ?? {});
      if (!force && verSig && verSig === lastHerdrVersionsSig) {
        if (notify) showToast("All Herdr spaces are already synced");
        return;
      }
      lastHerdrVersionsSig = verSig;
      const added = store.importFromHerdr(payload, ls.terminals ?? store.state.terminals, homeDir);
      if (added > 0) {
        refreshAllSpaceRepos();
        if (notify) showToast(`Synced ${added} space update${added === 1 ? "" : "s"} with Herdr`);
      } else if (notify) {
        showToast("All Herdr spaces are already synced");
      }
    } catch (err) {
      if (notify) showToast(`Herdr sync failed: ${String(err)}`, "error");
    } finally {
      herdrSyncInFlight = false;
    }
  };

  const runSpaceLifecycle = (notify = true) => {
    const res = store.applySpaceLifecycle({
      archiveAfterDays: settings.value.spaceArchiveDays,
      purgeArchivedAfterDays: settings.value.spacePurgeDays,
    });
    if (!notify) return;
    if (res.archived.length > 0 && res.removed.length > 0) {
      showToast(
        `Archived ${res.archived.length} idle & removed ${res.removed.length} expired space(s)`,
      );
    } else if (res.archived.length > 0) {
      showToast(
        `Archived ${res.archived.length} idle space${res.archived.length === 1 ? "" : "s"}`,
      );
    } else if (res.removed.length > 0) {
      showToast(
        `Removed ${res.removed.length} expired space${res.removed.length === 1 ? "" : "s"} from Archive`,
      );
    }
  };

  await refreshHc();
  await syncHerdrSpaces(false, true);
  runSpaceLifecycle(true);
  refreshAllSpaceRepos();

  // Live push updates from persistent `hc connect` (`events.subscribe`) for instant
  // agent Working/Finished/Idle transitions and terminal/machine changes.
  let hcEventTimer: number | null = null;
  void api.onHcEvent(() => {
    if (document.hidden || hcEventTimer !== null) return;
    hcEventTimer = window.setTimeout(() => {
      hcEventTimer = null;
      refreshHc();
    }, 50);
  });

  void api.onMachineAuthUrl(({ machine, url, opened }) => {
    if (!tailscaleLoginOn()) return;
    store.setMachineAuthUrl(machine, url);
    showToast(
      opened
        ? `${machine} needs Tailscale auth — opened login link in browser`
        : `${machine} needs Tailscale auth — click Auth next to ${machine}`,
    );
  });

  void api.onMachineAuthDone(({ machine, ok }) => {
    store.setMachineAuthUrl(machine, null);
    if (ok) {
      machineRetry.clear(machine);
      showToast(`${machine} authenticated — reconnecting…`);
      void refreshHc();
      window.setTimeout(() => void refreshHc(), 1500);
    }
  });

  // Tabs become quiet while nothing else changes.
  window.setInterval(() => {
    if (document.hidden) noteViews();
    else renderAll();
  }, 60_000);

  let hcTick = 0;
  window.setInterval(() => {
    if (document.hidden) return;
    hcTick++;
    // 12s fallback poll when focused (36s unfocused, unless an offline machine waits for a retry)
    // since `events.subscribe` pushes changes live
    if (!document.hasFocus() && hcTick % 3 !== 0 && !machineRetry.waiting()) return;
    refreshHc();
  }, 12000);
  window.setInterval(() => {
    if (!document.hidden && document.hasFocus()) syncHerdrSpaces(false, false);
  }, 20000);
  let repoTick = 0;
  window.setInterval(() => {
    if (document.hidden) return;
    void explorer.poll();
    if (++repoTick % 6 === 0 && document.hasFocus()) refreshSpaceRepo(store.activeSpace());
  }, 5000);
  window.setInterval(() => {
    if (!document.hidden) runSpaceLifecycle(true);
  }, 600_000);
  window.addEventListener("focus", () => {
    refreshHc();
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      refreshHc();
      syncHerdrSpaces(false, false);
    }
  });

  // Live-reload for standalone release binary: watch own executable for fresh builds and relaunch cleanly
  // (all terminals & agents live inside `hc`, so nothing is ever lost on restart!).
  if (import.meta.env.PROD) {
    const checkUpdates = () =>
      void dailyUpdateCheck((v) => showToast(`Sash ${v} is available. See Settings, Sash.`));
    window.setTimeout(checkUpdates, 10_000); // not during the start
    window.setInterval(checkUpdates, 3_600_000);

    let reloadBanner: HTMLDivElement | null = null;
    let reloadTimer: number | null = null;
    let updateSeen = false;

    const doRelaunch = async () => {
      if (reloadTimer) {
        window.clearTimeout(reloadTimer);
        reloadTimer = null;
      }
      if (!(await guardUnsaved(null, () => {}))) return;
      await store.flushToDisk();
      try {
        await api.workbenchRelaunch();
      } catch (err) {
        showToast(`Relaunch failed: ${String(err)}`, "error");
      }
    };

    const showReloadBanner = (auto: boolean) => {
      if (reloadBanner) return;
      const bar = h("div", "reload-banner");
      const msg = h("span", "reload-banner-msg", {
        textContent: auto ? "New Sash build ready — reloading…" : "New Sash build ready",
      });

      const nowBtn = h("button", "btn primary herdr-btn", { textContent: "Reload Now", onclick: () => doRelaunch() });

      const cancelBtn = h("button", "btn herdr-btn", { textContent: auto ? "Later" : "Dismiss" });
      cancelBtn.onclick = () => {
        if (reloadTimer) {
          window.clearTimeout(reloadTimer);
          reloadTimer = null;
          msg.textContent = "New Sash build ready";
          cancelBtn.textContent = "Dismiss";
        } else {
          bar.remove();
          reloadBanner = null;
        }
      };

      bar.append(msg, nowBtn, cancelBtn);
      document.body.appendChild(bar);
      reloadBanner = bar;

      if (auto) {
        reloadTimer = window.setTimeout(() => {
          reloadTimer = null;
          // Never restart by itself over unsaved text: leave the banner for the user.
          if (unsavedDocs().length > 0) {
            msg.textContent = "New Sash build ready. You have unsaved changes.";
            cancelBtn.textContent = "Dismiss";
            return;
          }
          doRelaunch();
        }, 1800);
      }
    };

    const watchId = window.setInterval(async () => {
      if (updateSeen || document.hidden) return;
      try {
        const changed = await api.workbenchBinaryChanged();
        if (changed) {
          updateSeen = true;
          window.clearInterval(watchId);
          showReloadBanner(settings.value.autoReloadOnBuild);
        }
      } catch {}
    }, 6000);
  }
}

main();

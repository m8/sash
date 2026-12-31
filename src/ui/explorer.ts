import { prefetchText } from "../panes/text_prefetch";
import { folderMissing } from "./space_modal";
import { trashOrAsk } from "./trash";
import {
  api,
  basename,
  type DiscoveredRepo,
  type RepoBranch,
  type RepoCommit,
  type RepoFile,
  type RepoStatus,
  type SearchHit,
} from "../api";
import { STAGED, store } from "../store";
import { settings, type ExplorerSort } from "../settings";
import { confirmDialog, promptDialog, showToast } from "./dialogs";
import { escapeHtml } from "./html";
import { fileTypeIcon, uiIcon, type UiIconName } from "./icons";
import { groupChanges } from "./vcs_groups";
import { isMissingFile } from "../panes/file_save";
import { pressGuard } from "./press_guard";
import { THEME } from "../theme";
import { h } from "./dom";
import { createMenu } from "./menu";
import { errorText } from "./error_text";
import { leaveField } from "./focus";
import { guardUnsaved } from "./unsaved_guard";

export interface ExplorerCallbacks {
  /** Opens the edit dialog of the active Space (used when its folder is missing). */
  onEditSpace?: () => void;
  onOpenFile: (
    path: string,
    machine: string | null,
    opts?: { line?: number; split?: boolean; preview?: boolean },
  ) => void;
  onOpenDiff: (
    cwd: string,
    relPath: string,
    machine: string | null,
    opts?: { rev?: string; isJj?: boolean; preview?: boolean },
  ) => void;
}

type ExplorerTab = "files" | "search" | "vcs";

function statusColor(st: string): string {
  if (st.includes("M")) return THEME.yellow;
  if (st.includes("U") || st.includes("A") || st.includes("?")) return THEME.green;
  if (st.includes("D") || st === "!") return THEME.red; // "!" is a merge conflict
  return THEME.muted;
}

const SORT_LABELS: Array<[ExplorerSort, string]> = [
  ["name", "Sort by name"],
  ["modified", "Sort by last changed"],
  ["type", "Sort by type"],
];

/** Folders first. "modified" keeps the given order, because the backend already lists newest first. */
export function sortEntries(entries: string[], sort: ExplorerSort): string[] {
  const byName = (a: string, b: string) => a.localeCompare(b);
  const ext = (n: string) => (n.lastIndexOf(".") > 0 ? n.slice(n.lastIndexOf(".") + 1).toLowerCase() : "");
  const dirs = entries.filter((e) => e.endsWith("/"));
  const files = entries.filter((e) => !e.endsWith("/"));
  if (sort !== "modified") {
    dirs.sort(byName);
    files.sort(sort === "type" ? (a, b) => byName(ext(a), ext(b)) || byName(a, b) : byName);
  }
  return [...dirs, ...files];
}

// Like VS Code: the repository folders stay hidden; node_modules and the like show, in grey when ignored.
const SKIP_DIRS = new Set([".git/", ".jj/"]);
/** Limits of api.listDirs calls: folders per command, and folders and names per prefetch. */
const MAX_DIRS_PER_CALL = 200;
const MAX_PREFETCH = 60;
const MAX_PREFETCH_ENTRIES = 1000;
/** Files that open in another viewer than the text editor. */
const NOT_TEXT = /\.(pdf|png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i;
const KEEP_DOTFILES = new Set([".gitignore", ".gitmodules", ".env", ".env.example", ".editorconfig"]);

export function createExplorer(cbs: ExplorerCallbacks) {
  const el = h("aside", "explorer");

  // Top icon bar: Files | Search | VCS
  const topBar = h("div", "explorer-tabs");

  const tabBtns: Record<ExplorerTab, HTMLButtonElement> = {
    files: document.createElement("button"),
    search: document.createElement("button"),
    vcs: document.createElement("button"),
  };
  tabBtns.files.className = "exp-tab active";
  tabBtns.files.innerHTML = uiIcon("files", 15);
  tabBtns.files.title = "Files";

  tabBtns.search.className = "exp-tab";
  tabBtns.search.innerHTML = uiIcon("search", 15);
  tabBtns.search.title = "Search in files";

  tabBtns.vcs.className = "exp-tab";
  tabBtns.vcs.innerHTML = uiIcon("sourceControl", 15);
  tabBtns.vcs.title = "Source Control (jj / git)";

  const vcsBadge = h("span", "exp-badge");
  vcsBadge.style.display = "none";
  tabBtns.vcs.appendChild(vcsBadge);

  const topSpacer = document.createElement("div");
  topSpacer.style.flex = "1";

  topBar.append(tabBtns.files, tabBtns.search, tabBtns.vcs, topSpacer);

  // Body container
  const body = h("div", "explorer-body");

  // Footer: git/jj branch + ahead/behind + refresh
  const foot = h("div", "explorer-foot");

  const branchSpan = h("span", "branch-info", { innerHTML: `${uiIcon("gitBranch", 13)}<span>—</span>` });

  const footRefresh = h("button", "icon-btn", { innerHTML: uiIcon("refresh", 14), title: "Refresh files & status" });

  foot.append(branchSpan, footRefresh);
  el.append(topBar, body, foot);

  let mode: ExplorerTab = "files";
  let lastRootKey = "";
  let rootGen = 0;
  let searchGen = 0;
  let currentSpaceId = "";
  let currentCwd = "";
  let currentMachine: string | null = null;
  let dirCache = new Map<string, string[]>();
  let prefetching = false;
  let expanded = new Set<string>();
  let rootLoading = false;
  let rootLoadError = "";
  let lastHostOnline = true;
  let selectedPath = "";
  let selectedIsDir = false;
  type InlineEdit =
    | { kind: "create"; parentDir: string; isDir: boolean }
    | { kind: "rename"; fullPath: string; isDir: boolean };
  let inlineEdit: InlineEdit | null = null;
  let repoStatus: RepoStatus = { branch: "", ahead: 0, behind: 0, is_jj: false, files: [] };
  let repoCommits: RepoCommit[] = [];
  let discoveredRepos: DiscoveredRepo[] = [];
  /** The search for repositories in this folder has ended. */
  let reposKnown = false;
  const selectedRepoBySpace = new Map<string, string>();
  /** The repository chosen in this Space, unless the Space has moved to a folder without it. */
  const selectedRepo = (spaceId: string, cwd: string): string => {
    const repo = selectedRepoBySpace.get(spaceId);
    return repo && (cwd === "/" || `${repo}/`.startsWith(`${cwd}/`)) ? repo : cwd;
  };
  let activeRepoCwd = "";

  interface SpaceExplorerSnapshot {
    dirCache: Map<string, string[]>;
    expanded: Set<string>;
    discoveredRepos: DiscoveredRepo[];
    repoStatus: RepoStatus;
    repoCommits: RepoCommit[];
    activeRepoCwd: string;
  }
  const spaceSnapshots = new Map<string, SpaceExplorerSnapshot>();
  const MAX_SPACE_SNAPSHOTS = 16;

  const saveSpaceSnapshot = (key: string) => {
    if (!key) return;
    spaceSnapshots.delete(key);
    spaceSnapshots.set(key, {
      dirCache: new Map(dirCache),
      expanded: new Set(expanded),
      discoveredRepos: discoveredRepos.map((r) => ({ ...r })),
      repoStatus,
      repoCommits,
      activeRepoCwd,
    });
    if (spaceSnapshots.size > MAX_SPACE_SNAPSHOTS) {
      const oldest = spaceSnapshots.keys().next().value;
      if (oldest) spaceSnapshots.delete(oldest);
    }
  };

  const restoreSpaceSnapshot = (key: string, spaceId: string, cwd: string) => {
    reposKnown = false;
    const snap = spaceSnapshots.get(key);
    if (snap) {
      dirCache = new Map(snap.dirCache);
      expanded = new Set(snap.expanded);
      discoveredRepos = snap.discoveredRepos.map((r) => ({ ...r }));
      repoStatus = snap.repoStatus;
      repoCommits = snap.repoCommits;
      activeRepoCwd = snap.activeRepoCwd || selectedRepo(spaceId, cwd);
      return;
    }
    dirCache = new Map();
    expanded = new Set();
    discoveredRepos = [];
    // Hydrate immediately from background Space repo status so the git badge appears in 0ms!
    const cachedStoreStatus = store.state.spaceStatus[spaceId];
    repoStatus = cachedStoreStatus
      ? { ...cachedStoreStatus }
      : { branch: "", ahead: 0, behind: 0, is_jj: false, files: [] };
    repoCommits = [];
    activeRepoCwd = selectedRepo(spaceId, cwd);
  };
  let secReposOpen = true;
  let expandedCommits = new Set<string>();
  let commitFilesCache = new Map<string, RepoFile[]>();
  /** Commit messages that are not used yet, by repository: they wait while another Space is open. */
  const drafts = new Map<string, string>();
  const draftKey = () => `${currentMachine ?? ""}:${activeRepoCwd || currentCwd}`;
  let vcsBusy = false;
  let vcsMsg = "";
  let vcsMsgErr = false;
  let secStagedOpen = true;
  let secChangesOpen = true;
  let secUntrackedOpen = false;
  /** Rows chosen with Ctrl+click or Shift+click, as "s:path" (staged) or "u:path". */
  const vcsSelected = new Set<string>();
  let vcsAnchor = "";
  let vcsOrder: string[] = [];
  const openUntrackedDirs = new Set<string>();
  // Folded until the user opens it; that choice is kept.
  let secGraphOpen = localStorage.getItem("sash.vcsGraphOpen") === "1";
  let graphHeight = (() => {
    const v = Number(localStorage.getItem("workbench.vcsGraphHeight"));
    return Number.isFinite(v) && v >= 80 && v <= 600 ? v : 220;
  })();
  let searchQuery = "";
  let searchHits: SearchHit[] = [];
  let searching = false;
  let showHidden = settings.value.showHiddenDefault;
  let contextMenu: HTMLDivElement | null = null;

  const closeMenu = () => {
    contextMenu?.remove();
    contextMenu = null;
  };
  window.addEventListener("click", closeMenu);

  const startInlineCreate = async (parentDir: string, isDir: boolean) => {
    const norm = parentDir.replace(/\/+$/, "") || "/";
    // Ensure every ancestor folder between currentCwd and norm is expanded so the inline input is always visible
    if (norm !== currentCwd && norm.startsWith(`${currentCwd}/`)) {
      const relParts = norm.slice(currentCwd.length + 1).split("/").filter(Boolean);
      let acc = currentCwd;
      for (const part of relParts) {
        acc = acc === "/" ? `/${part}` : `${acc}/${part}`;
        expanded.add(acc);
      }
    } else if (norm !== currentCwd) {
      expanded.add(norm);
    }
    inlineEdit = { kind: "create", parentDir: norm, isDir };
    renderFiles();
    if (norm !== currentCwd && !dirCache.has(norm)) {
      await loadDir(norm);
      if (!inlineEdit) renderFiles();
    }
  };

  const startInlineRename = (fullPath: string, isDir: boolean) => {
    inlineEdit = { kind: "rename", fullPath: fullPath.replace(/\/+$/, ""), isDir };
    renderFiles();
  };

  const downloadEntry = async (fullPath: string, askDest = false) => {
    const targetMachine = currentMachine;
    const cleanPath = fullPath.replace(/\/+$/, "");
    const name = basename(cleanPath);
    let destDir: string | null = null;
    if (askDest) {
      const chosen = await promptDialog({
        title: `Download "${name}" to local folder`,
        defaultValue: "~/Downloads",
        placeholder: "~/Downloads",
        confirmLabel: "Download",
      });
      if (!chosen?.trim()) return;
      destDir = chosen.trim();
    }
    showToast(`${targetMachine ? "Downloading" : "Copying"} ${name}…`, "info");
    try {
      const saved = await api.fileDownload(cleanPath, targetMachine, destDir);
      const shortSaved = saved.replace(/^\/home\/[^/]+/, "~");
      showToast(`Saved to ${shortSaved}`, "info");
    } catch (err) {
      showToast(`Download failed: ${String(err)}`, "error");
    }
  };

  const uploadToDir = async (destDir: string, explicitPaths?: string[], pickDir = false) => {
    const targetMachine = currentMachine;
    const cleanDest = destDir.replace(/\/+$/, "") || "/";
    let paths = explicitPaths;
    if (!paths) {
      try {
        paths = await api.pickLocalPaths(pickDir);
      } catch (err) {
        showToast(`File picker failed: ${String(err)}`, "error");
        return;
      }
    }
    if (!paths || paths.length === 0) return;

    const folderLabel = basename(cleanDest) || cleanDest;
    const countLabel = paths.length === 1 ? basename(paths[0]) : `${paths.length} items`;
    showToast(`${targetMachine ? "Uploading" : "Copying"} ${countLabel} to ${folderLabel}…`, "info");
    try {
      let res = await api.fileUpload(paths, cleanDest, false, targetMachine);
      if (res.existing.length > 0) {
        const n = res.existing.length;
        const ok = await confirmDialog({
          title: "Already There",
          message: n === 1 ? `Replace "${res.existing[0]}" in ${folderLabel}?` : `Replace ${n} items in ${folderLabel}?`,
          detail: `${n > 1 ? `${res.existing.slice(0, 8).join("\n")}${n > 8 ? "\n…" : ""}\n` : ""}In a folder, files with the same name are replaced. This cannot be undone.`,
          confirmLabel: "Replace",
          danger: true,
        });
        if (!ok) return;
        res = await api.fileUpload(paths, cleanDest, true, targetMachine);
      }
      const uploaded = res.uploaded;
      if (cleanDest !== currentCwd && cleanDest.startsWith(`${currentCwd}/`)) {
        const relParts = cleanDest.slice(currentCwd.length + 1).split("/").filter(Boolean);
        let acc = currentCwd;
        for (const part of relParts) {
          acc = acc === "/" ? `/${part}` : `${acc}/${part}`;
          expanded.add(acc);
        }
      }
      await refreshAll();
      const doneLabel = uploaded.length === 1 ? basename(uploaded[0]) : `${uploaded.length} items`;
      showToast(`${targetMachine ? "Uploaded" : "Copied"} ${doneLabel} to ${folderLabel}`, "info");
    } catch (err) {
      showToast(`Upload failed: ${String(err)}`, "error");
    }
  };

  /** The active Space shows this folder from now on. Its terminals keep running where they are. */
  const useAsSpaceFolder = async (path: string) => {
    const sp = store.activeSpace();
    try {
      const full = await api.fullFolder(path, sp.machine);
      store.updateSpaceRoot(sp.id, sp.machine, full, store.nameInFolder(sp, full));
    } catch (err) {
      showToast(`Could not use this folder: ${errorText(err)}`, "error");
    }
  };

  const showContextMenu = (x: number, y: number, fullPath: string, isDir: boolean) => {
    closeMenu();
    const machine = currentMachine; // the one that lists this file, also when the Space changes
    const { el: menu, item, sep: addSep } = createMenu(closeMenu, {
      left: Math.min(x, window.innerWidth - 205),
      top: y,
    });

    const parentDir = isDir ? fullPath.replace(/\/+$/, "") : fullPath.slice(0, fullPath.lastIndexOf("/")) || "/";
    const ext = isDir ? "" : (fullPath.split(".").pop()?.toLowerCase() ?? "");
    const isImage = !isDir && ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp"].includes(ext);

    const addAction = (label: string, fn: () => void, opts: { danger?: boolean; meta?: string } = {}) =>
      item(
        {
          innerHTML: `<span>${escapeHtml(label)}</span>${opts.meta ? `<span class="meta">${escapeHtml(opts.meta)}</span>` : ""}`,
        },
        fn,
        `ctx-row${opts.danger ? " danger" : ""}`,
      );

    // 1. Add into this folder / open this file
    if (isDir) {
      addAction("New File", () => startInlineCreate(parentDir, false));
      addAction("New Folder", () => startInlineCreate(parentDir, true));
      if (currentMachine) {
        addAction("Upload Files…", () => void uploadToDir(parentDir, undefined, false));
        addAction("Upload Folder…", () => void uploadToDir(parentDir, undefined, true));
      } else {
        addAction("Import Files…", () => void uploadToDir(parentDir, undefined, false));
      }
      addSep();
      addAction("Use as Space Folder", () => void useAsSpaceFolder(parentDir));
    } else {
      addAction("Open in Split", () => cbs.onOpenFile(fullPath, currentMachine, { split: true }));
    }

    // 2. This item: rename, copy, download
    addSep();
    addAction("Rename", () => startInlineRename(fullPath, isDir));
    addAction("Copy Path", () => api.clipboardWrite(fullPath.replace(/\/+$/, "")));
    if (isImage) {
      addAction("Copy Image", () => {
        const targetMachine = machine;
        const targetPath = fullPath.replace(/\/+$/, "");
        showToast(`Copying ${basename(targetPath)}…`, "info");
        api
          .clipboardWriteImage({ path: targetPath, machine: targetMachine })
          .then(() => showToast(`Copied ${basename(targetPath)} to clipboard`, "info"))
          .catch((err) => showToast(`Copy image failed: ${String(err)}`, "error"));
      });
    }
    if (currentMachine) {
      addAction("Download", () => void downloadEntry(fullPath, false), { meta: "~/Downloads" });
      addAction("Download to…", () => void downloadEntry(fullPath, true));
    } else {
      addAction("Copy to Downloads", () => void downloadEntry(fullPath, false));
    }

    // 3. Delete, apart from everything else
    addSep();
    addAction(
      "Delete",
      async () => {
        const targetMachine = machine;
        const targetPath = fullPath.replace(/\/+$/, "");
        const name = basename(targetPath);
        const ok = await confirmDialog({
          title: "Delete",
          message: isDir ? `Move the folder "${name}" and everything in it to the trash?` : `Move "${name}" to the trash?`,
          detail: targetMachine ? `${targetMachine}: ${targetPath}` : targetPath,
          confirmLabel: "Move to Trash",
          danger: true,
        });
        if (!ok) return;
        try {
          const place = await trashOrAsk(
            (forever) => api.fsRm(targetPath, targetMachine, forever),
            isDir ? `Permanently delete the folder "${name}" and everything in it?` : `Permanently delete "${name}"?`,
            targetPath,
          );
          if (place !== null) showToast(targetMachine ? `Moved "${name}" to ${place} on ${targetMachine}` : `Moved "${name}" to the trash`);
        } catch (err) {
          showToast(`Delete failed: ${errorText(err)}`, "error");
        }
        await refreshAll();
      },
      { danger: true },
    );

    document.body.appendChild(menu);
    const maxTop = Math.max(8, window.innerHeight - menu.offsetHeight - 8);
    menu.style.top = `${Math.min(y, maxTop)}px`;
    contextMenu = menu;
  };

  // Explorer is ALWAYS locked to the active Space's fixed root folder & host.
  const resolveSpaceRoot = (): { cwd: string; machine: string | null } => {
    const sp = store.activeSpace();
    const cwd = sp.cwd && sp.cwd !== "~" ? sp.cwd : (sp.machine ? "~" : "/");
    return { cwd, machine: sp.machine };
  };

  const shownEntries = (entries: string[]): string[] => {
    const filtered = entries.filter((e) => {
      if (SKIP_DIRS.has(e)) return false;
      if (!showHidden && e.startsWith(".") && !KEEP_DOTFILES.has(e)) return false;
      return true;
    });
    return sortEntries(filtered, settings.value.explorerSort);
  };

  const newestFirst = () => settings.value.explorerSort === "modified";

  const setSort = (sort: ExplorerSort) => {
    if (sort === settings.value.explorerSort) return;
    settings.update({ explorerSort: sort });
    // Name and type need no new listing; "modified" shows its order when the listing arrives.
    for (const [d, entries] of dirCache) dirCache.set(d, sortEntries(entries, sort));
    void refreshAll();
  };

  /** The "…" menu of the file list: add, sort, view. `parentDir` is where new items go. */
  const showListMenu = (btn: HTMLElement, parentDir: string) => {
    const wasOpen = contextMenu?.classList.contains("list-menu");
    closeMenu();
    if (wasOpen) return;
    const r = btn.getBoundingClientRect();
    const { el: menu, item, sep: addSep } = createMenu(closeMenu, {
      left: Math.max(8, Math.min(r.left, window.innerWidth - 205)),
      top: r.bottom + 4,
    }, "list-menu");
    const add = (label: string, fn: () => void, checked = false) =>
      item(
        { innerHTML: `<span>${label}</span><span class="meta">${checked ? uiIcon("check", 12) : ""}</span>` },
        fn,
        "ctx-row",
      );
    add("New folder", () => void startInlineCreate(parentDir, true));
    add(currentMachine ? "Upload files…" : "Import files…", () => void uploadToDir(parentDir, undefined, false));
    addSep();
    for (const [sort, label] of SORT_LABELS) add(label, () => setSort(sort), sort === settings.value.explorerSort);
    addSep();
    add(
      "Show hidden files",
      () => {
        showHidden = !showHidden;
        settings.update({ showHiddenDefault: showHidden }); // remembered for the next start
        dirCache.clear();
        void refreshAll();
      },
      showHidden,
    );
    add("Collapse all folders", () => {
      expanded.clear();
      renderFiles();
    });
    document.body.appendChild(menu);
    contextMenu = menu;
  };

  /** Loads several folders with one command. */
  const loadDirs = async (dirs: string[], gen: number) => {
    for (let i = 0; i < dirs.length; i += MAX_DIRS_PER_CALL) {
      const part = dirs.slice(i, i + MAX_DIRS_PER_CALL);
      const newest = newestFirst();
      const lists = await api.listDirs(part, 0, currentMachine, newest).catch(() => null);
      if (gen !== rootGen || newest !== newestFirst()) return;
      part.forEach((d, j) => {
        const entries = lists?.[j];
        if (entries) dirCache.set(d, shownEntries(entries));
        else if (lists || !dirCache.has(d)) dirCache.set(d, []);
      });
    }
  };

  /**
   * Fetches the closed subfolders of the visible folders of a remote Space in the background, so that
   * opening one does not wait for a remote command. One command at a time.
   */
  const prefetchSubdirs = async (gen: number) => {
    if (!currentMachine || prefetching) return;
    const want: string[] = [];
    for (const dir of [currentCwd, ...expanded]) {
      for (const e of dirCache.get(dir) ?? []) {
        if (!e.endsWith("/")) break; // folders come first
        const full = `${dir === "/" ? "" : dir}/${e.slice(0, -1)}`;
        if (!dirCache.has(full)) want.push(full);
      }
    }
    if (want.length === 0) return;
    prefetching = true;
    const hidden = showHidden;
    const newest = newestFirst();
    try {
      const part = want.slice(0, MAX_PREFETCH);
      const lists = await api.listDirs(part, MAX_PREFETCH_ENTRIES, currentMachine, newest);
      if (gen !== rootGen || hidden !== showHidden || newest !== newestFirst()) return;
      part.forEach((d, j) => {
        const entries = lists[j];
        if (entries && !dirCache.has(d)) dirCache.set(d, shownEntries(entries));
      });
    } catch {
      // Only a head start: the folder loads when it is opened.
    } finally {
      prefetching = false;
      if (gen !== rootGen) void prefetchSubdirs(rootGen); // the Space changed meanwhile
    }
  };

  const loadDir = async (dir: string, gen = rootGen) => {
    const reqMachine = currentMachine;
    const norm = dir.replace(/\/+$/, "") || "/";
    const newest = newestFirst();
    try {
      const entries = await api.listDir(norm, reqMachine, newest);
      if (gen !== rootGen || newest !== newestFirst()) return; // the sort changed: a new listing is coming
      dirCache.set(norm, shownEntries(entries));
      if (norm === currentCwd) rootLoadError = "";
    } catch (err) {
      if (gen !== rootGen) return;
      if (norm === currentCwd) {
        rootLoadError = String(err);
        dirCache.delete(norm);
      } else {
        dirCache.set(norm, []);
      }
    }
  };

  const getActiveRepo = (): DiscoveredRepo | null =>
    discoveredRepos.find((r) => r.path === activeRepoCwd) ?? discoveredRepos[0] ?? null;

  const refreshStatus = async (gen = rootGen, rediscover = false) => {
    const reqRootCwd = currentCwd;
    const reqCwd = activeRepoCwd || currentCwd;
    const reqMachine = currentMachine;
    const reqSpaceId = currentSpaceId || store.state.activeSpaceId;
    if (!reqCwd) return;

    const wantDiscover = rediscover || discoveredRepos.length === 0;

    // Fire status, log, and repo discovery in PARALLEL instead of 3 sequential SSH round-trips!
    const statusTask = api
      .repoStatus(reqCwd, reqMachine)
      .then((nextStatus) => {
        // Not the list of a repository that is no longer the chosen one: its rows would act on the other one.
        if (gen !== rootGen || reqCwd !== (activeRepoCwd || currentCwd)) return;
        repoStatus = nextStatus;
        const match = discoveredRepos.find((r) => r.path === reqCwd);
        if (match) {
          match.branch = repoStatus.branch || match.branch;
          match.dirty_count = repoStatus.files.filter((f) => f.status !== "U").length; // new files do not count
          match.is_jj = repoStatus.is_jj;
        }
        store.setSpaceStatus(reqSpaceId, repoStatus);
        updateFooter();
        if (lastRootKey) saveSpaceSnapshot(lastRootKey);
      })
      .catch(() => {
        if (gen !== rootGen) return;
        if (!repoStatus.branch && repoStatus.files.length === 0) {
          repoStatus = { branch: "", ahead: 0, behind: 0, is_jj: false, files: [] };
        }
        updateFooter();
      });

    const logTask =
      mode === "vcs"
        ? api
            .repoLog(reqCwd, 25, reqMachine)
            .then((commits) => {
              if (gen !== rootGen || reqCwd !== (activeRepoCwd || currentCwd)) return;
              repoCommits = commits;
            })
            .catch(() => {})
        : Promise.resolve();

    const discoverTask = wantDiscover
      ? api
          .repoDiscover(reqRootCwd, reqMachine)
          .then((repos) => {
            if (gen !== rootGen) return;
            discoveredRepos = repos;
            reposKnown = true;
            const saved = selectedRepoBySpace.get(reqSpaceId);
            const nextActive =
              saved && repos.some((r) => r.path === saved)
                ? saved
                : repos.length > 0
                  ? repos[0].path
                  : reqRootCwd;
            const activeChanged = nextActive !== activeRepoCwd;
            activeRepoCwd = nextActive;
            // Sync active repo count from already-fetched status if paths match
            const activeEntry = discoveredRepos.find((r) => r.path === reqCwd);
            if (activeEntry && repoStatus.branch) {
              activeEntry.branch = repoStatus.branch;
              activeEntry.dirty_count = repoStatus.files.filter((f) => f.status !== "U").length; // new files do not count
            }
            updateFooter();
            if (lastRootKey) saveSpaceSnapshot(lastRootKey);
            if (activeChanged && activeRepoCwd !== reqCwd) {
              refreshStatus(gen, false).then(() => {
                if (gen === rootGen) renderBody();
              });
            }
          })
          .catch(() => {})
      : Promise.resolve();

    await Promise.all([statusTask, logTask, discoverTask]);
  };

  const refreshAll = async (gen = rootGen) => {
    const sp = store.activeSpace();
    const root = resolveSpaceRoot();
    if (currentSpaceId !== sp.id) closeMenu(); // it belongs to the files of the last Space
    currentSpaceId = sp.id;
    currentCwd = root.cwd.replace(/\/+$/, "") || "/";
    currentMachine = root.machine;
    activeRepoCwd = activeRepoCwd || selectedRepo(currentSpaceId, currentCwd);
    rootLoading = !dirCache.has(currentCwd);
    rootLoadError = "";
    // Paint cached or fresh Space header, git badge, and files immediately (0ms perceived switch!)
    updateFooter();
    renderBody();

    const open = [...expanded].filter((d) => d !== currentCwd);
    const dirsTask = Promise.all([loadDir(currentCwd, gen), loadDirs(open, gen)]).then(() => {
      if (gen !== rootGen) return;
      rootLoading = false;
      if (lastRootKey) saveSpaceSnapshot(lastRootKey);
      if (mode === "files" && !inlineEdit) renderFiles();
      void prefetchSubdirs(gen);
    });
    const statusTask = refreshStatus(gen, true).then(() => {
      if (gen !== rootGen) return;
      if (!inlineEdit) renderBody();
    });
    await Promise.all([dirsTask, statusTask]);
  };

  const updateFooter = () => {
    const totalDirty =
      discoveredRepos.length > 1
        ? discoveredRepos.reduce((sum, r) => sum + r.dirty_count, 0)
        : repoStatus.files.filter((f) => f.status !== "U").length; // new files do not count
    vcsBadge.style.display = totalDirty > 0 ? "inline-flex" : "none";
    vcsBadge.textContent = String(totalDirty);

    const activeRepo = getActiveRepo();
    const repoPrefix =
      discoveredRepos.length > 1 && activeRepo && activeRepo.rel !== "."
        ? `${basename(activeRepo.rel)}:`
        : "";
    const kind = repoStatus.is_jj ? "jj " : "";
    const br = repoStatus.branch || "—";
    const sync =
      repoStatus.ahead || repoStatus.behind
        ? ` ${repoStatus.behind}↓ ${repoStatus.ahead}↑`
        : "";
    branchSpan.innerHTML = `${uiIcon("gitBranch", 13)}<span></span>`;
    (branchSpan.querySelector("span") as HTMLElement).textContent = `${repoPrefix}${kind}${br}${sync}`;
    const canSwitch = Boolean(repoStatus.branch) && !repoStatus.is_jj;
    branchSpan.classList.toggle("clickable", canSwitch);
    branchSpan.title = canSwitch ? "Change branch" : "";
  };

  const press = pressGuard(body);
  const renderFiles = () => press.run(drawFiles);
  const drawFiles = () => {
    body.innerHTML = "";

    const head = h("div", "tree-root-head");
    const title = h("span", "tree-root-title", {
      textContent: basename(currentCwd).toUpperCase(),
      title: `${currentMachine ? `${currentMachine}:${currentCwd}` : currentCwd}\nClick: choose another folder`,
      onclick: () => cbs.onEditSpace?.(),
    });

    const resolveCreateParent = (): string => {
      const normSel = selectedPath.replace(/\/+$/, "");
      if (!normSel || (normSel !== currentCwd && !normSel.startsWith(`${currentCwd}/`))) {
        return currentCwd;
      }
      if (selectedIsDir) return normSel;
      return normSel.slice(0, normSel.lastIndexOf("/")) || currentCwd;
    };

    const btnFile = h("button", "icon-btn", {
      type: "button",
      innerHTML: uiIcon("newFile", 14),
      title: "New file (inline)",
    });
    btnFile.onmousedown = (e) => e.preventDefault();
    btnFile.onclick = (e) => {
      e.stopPropagation();
      void startInlineCreate(resolveCreateParent(), false);
    };

    const btnMore = h("button", "icon-btn", {
      type: "button",
      innerHTML: uiIcon("more", 14),
      title: "More: new folder, sort, hidden files",
    });
    btnMore.onmousedown = (e) => e.preventDefault();
    btnMore.onclick = (e) => {
      e.stopPropagation();
      showListMenu(btnMore, resolveCreateParent());
    };

    head.append(title, btnFile, btnMore);
    body.appendChild(head);

    const list = h("div", "tree-list");

    // Build fast git/jj status lookup by relative path + dirty ancestor dirs
    const statusByRel = new Map<string, string>();
    const dirtyDirs = new Set<string>();
    // Ignored paths are relative to the selected repository; the tree is relative to the Space folder.
    const repoCwd = activeRepoCwd || currentCwd;
    const repoBase = repoCwd === currentCwd ? "" : repoCwd.startsWith(`${currentCwd}/`) ? `${repoCwd.slice(currentCwd.length + 1)}/` : null;
    const ignored = new Set(repoBase === null ? [] : (repoStatus.ignored ?? []).map((p) => repoBase + p));
    /** Git ignores this path, or a folder above it (as VS Code greys them). */
    const isIgnored = (rel: string, isDir: boolean): boolean => {
      if (ignored.size === 0) return false;
      if (ignored.has(isDir ? `${rel}/` : rel)) return true;
      for (let i = rel.indexOf("/"); i > 0; i = rel.indexOf("/", i + 1)) {
        if (ignored.has(rel.slice(0, i + 1))) return true;
      }
      return false;
    };
    for (const f of repoStatus.files) {
      statusByRel.set(f.path, f.status);
      const parts = f.path.split("/");
      for (let i = 1; i < parts.length; i++) {
        dirtyDirs.add(parts.slice(0, i).join("/"));
      }
    }

    /** A name field in the tree. Enter saves, Escape cancels, clicking away calls `onLeave`. */
    const inlineNameInput = (
      value: string,
      save: (name: string) => Promise<void>,
      onLeave: (edit: { commit: () => void; cancel: () => void }) => void,
    ) => {
      const input = h("input", "tree-inline-input", { type: "text", value });
      let settled = false;
      const settle = (): boolean => {
        if (settled) return false;
        settled = true;
        inlineEdit = null;
        return true;
      };
      const cancel = () => {
        if (settle()) renderFiles();
      };
      const commit = () => {
        if (settle()) void save(input.value.trim());
      };
      input.onkeydown = (e) => {
        e.stopPropagation();
        if (e.key !== "Enter" && e.key !== "Escape") return;
        e.preventDefault();
        if (e.key === "Enter") commit();
        else cancel();
      };
      input.onblur = () => {
        // Decide one tick later: WebKit can fire blur while a re-render removes the input, and that
        // must not cancel the edit (the re-render draws a fresh input for the same inlineEdit).
        window.setTimeout(() => {
          if (input.isConnected && document.activeElement !== input) onLeave({ commit, cancel });
        }, 0);
      };
      return input;
    };

    const renderInlineCreateRow = (parentDir: string, isDir: boolean, depth: number) => {
      const row = h("div", "tree-row inline-edit-row");
      row.style.paddingLeft = `${6 + depth * 14}px`;

      // As in VS Code: a folder has its arrow and a file its icon, in the same column, so all names line up.
      const ic = isDir ? h("span", "tree-chevron") : h("span", "tree-icon", { innerHTML: fileTypeIcon("file", false) });

      const input = inlineNameInput(
        "",
        async (value) => {
          const raw = value.replace(/^\/+/, "");
          if (!raw) return renderFiles();
          const target = parentDir === "/" ? `/${raw}` : `${parentDir}/${raw}`;
          try {
            await (isDir ? api.fsMkdir(target, currentMachine) : api.fsTouch(target, currentMachine));
            selectedPath = target;
            selectedIsDir = isDir;
            if (isDir) expanded.add(target);
            await refreshAll();
            if (!isDir) cbs.onOpenFile(target, currentMachine, { preview: false });
          } catch (err) {
            showToast(`Create failed: ${String(err)}`, "error");
            renderFiles();
          }
        },
        // A typed name is kept; an empty field is dropped.
        ({ commit, cancel }) => (input.value.trim() ? commit() : cancel()),
      );
      input.placeholder = isDir ? "folder name" : "file name";
      input.oninput = () => {
        if (!isDir) ic.innerHTML = fileTypeIcon(input.value.trim() || "file", false, false);
      };

      row.append(ic, input);
      list.appendChild(row);
      input.focus();
      requestAnimationFrame(() => {
        if (input.isConnected) {
          input.focus();
          row.scrollIntoView({ block: "nearest" });
        }
      });
    };

    const renderLevel = (dir: string, depth: number) => {
      if (inlineEdit?.kind === "create" && inlineEdit.parentDir === dir) {
        renderInlineCreateRow(dir, inlineEdit.isDir, depth);
      }
      const entries = dirCache.get(dir);
      if (!entries) {
        const loading = h("div", "tree-row");
        loading.style.paddingLeft = `${10 + depth * 14}px`;
        loading.innerHTML = `<span class="meta">loading…</span>`;
        list.appendChild(loading);
        return;
      }
      if (entries.length === 0 && !(inlineEdit?.kind === "create" && inlineEdit.parentDir === dir)) {
        const empty = h("div", "tree-row");
        empty.style.paddingLeft = `${10 + depth * 14}px`;
        empty.innerHTML = `<span class="meta">Empty folder</span>`;
        list.appendChild(empty);
      }
      for (const entry of entries) {
        const isDir = entry.endsWith("/");
        const name = isDir ? entry.slice(0, -1) : entry;
        const full = dir === "/" ? `/${name}` : `${dir}/${name}`;
        const rel = full.startsWith(`${currentCwd}/`) ? full.slice(currentCwd.length + 1) : name;
        const isOpen = isDir && expanded.has(full);
        const st = isDir ? (dirtyDirs.has(rel) ? "•" : "") : (statusByRel.get(rel) ?? "");

        const row = h("div", `tree-row${selectedPath === full ? " active" : ""}${!st && isIgnored(rel, isDir) ? " ignored" : ""}`);
        row.dataset.path = full;
        row.dataset.isDir = isDir ? "1" : "0";
        row.style.paddingLeft = `${6 + depth * 14}px`;
        row.title = full;

        const ic = isDir
          ? h("span", "tree-chevron", { innerHTML: uiIcon(isOpen ? "chevronDown" : "chevronRight", 12) })
          : h("span", "tree-icon", { innerHTML: fileTypeIcon(name, false) });

        if (inlineEdit?.kind === "rename" && inlineEdit.fullPath === full) {
          const input = inlineNameInput(
            name,
            async (next) => {
              if (!next || next === name) return renderFiles();
              const nextFull = dir === "/" ? `/${next}` : `${dir}/${next}`;
              const machine = currentMachine;
              // Its tabs follow the new name with a fresh viewer, so unsaved text is saved or dropped first.
              if (!(await guardUnsaved(store.docsUnder(machine, full), () => {}))) return renderFiles();
              try {
                await api.fsMv(full, nextFull, machine);
                store.renameDocs(machine, full, nextFull);
                selectedPath = nextFull;
                selectedIsDir = isDir;
                await refreshAll();
              } catch (err) {
                showToast(`Rename failed: ${String(err)}`, "error");
                renderFiles();
              }
            },
            ({ commit }) => commit(),
          );

          row.append(ic, input);
          list.appendChild(row);
          requestAnimationFrame(() => {
            input.focus();
            const dotIdx = !isDir ? name.lastIndexOf(".") : -1;
            input.setSelectionRange(0, dotIdx > 0 ? dotIdx : name.length);
          });
          if (isOpen) renderLevel(full, depth + 1);
          continue;
        }

        const lbl = h("span", "tree-name", { textContent: name });
        if (st && st !== "•") lbl.style.color = statusColor(st);
        else if (isDir && st === "•") lbl.style.color = THEME.yellow;

        row.append(ic, lbl);

        if (currentMachine && !isDir) {
          const dlBtn = h("button", "tree-dl-btn", {
            type: "button",
            title: "Download to ~/Downloads",
            innerHTML: uiIcon("download", 12),
          });
          dlBtn.onclick = (e) => {
            e.stopPropagation();
            void downloadEntry(full, false);
          };
          row.appendChild(dlBtn);
        }

        if (st) {
          const badge = h("span", "tree-status");
          badge.style.color = st === "•" ? THEME.yellow : statusColor(st);
          badge.textContent = st;
          row.appendChild(badge);
        }

        row.onclick = async (e) => {
          selectedPath = full;
          selectedIsDir = isDir;
          if (isDir) {
            if (expanded.has(full)) {
              expanded.delete(full);
              renderFiles();
            } else {
              expanded.add(full);
              // Show the cached names at once, then bring them up to date.
              const gen = rootGen;
              const before = dirCache.get(full)?.join("\n");
              renderFiles();
              await loadDir(full, gen);
              if (gen !== rootGen) return;
              if (!inlineEdit && dirCache.get(full)?.join("\n") !== before) renderFiles();
              void prefetchSubdirs(gen);
            }
          } else {
            renderFiles();
            cbs.onOpenFile(full, currentMachine, {
              split: e.shiftKey,
              preview: !e.shiftKey && settings.value.previewTabs,
            });
          }
        };
        row.onmousedown = (e) => {
          if (e.button === 0 && !isDir && !NOT_TEXT.test(full)) prefetchText(full, currentMachine);
        };
        row.ondblclick = () => {
          if (!isDir) {
            selectedPath = full;
            selectedIsDir = false;
            renderFiles();
            cbs.onOpenFile(full, currentMachine, { preview: false });
          }
        };
        row.oncontextmenu = (e) => {
          e.preventDefault();
          selectedPath = full;
          selectedIsDir = isDir;
          renderFiles();
          showContextMenu(e.clientX, e.clientY, full, isDir);
        };
        list.appendChild(row);

        if (isOpen) {
          renderLevel(full, depth + 1);
        }
      }
    };

    if (rootLoading && !dirCache.has(currentCwd)) {
      const msg = h("div", "vcs-clean", {
        textContent: currentMachine ? `Loading from ${currentMachine}…` : "Loading…",
      });
      list.appendChild(msg);
    } else if (rootLoadError && !dirCache.has(currentCwd)) {
      const box = h("div", "vcs-clean");
      box.style.display = "flex";
      box.style.flexDirection = "column";
      box.style.gap = "8px";
      const txt = h("div", "", {
        textContent: rootLoadMessage(rootLoadError, currentCwd, currentMachine),
        title: rootLoadError,
      });
      const retry = h("button", "btn");
      retry.style.alignSelf = "flex-start";
      retry.textContent = "Retry";
      retry.onclick = () => refreshAll();
      box.append(txt, retry);
      if (folderMissing(rootLoadError) && cbs.onEditSpace) {
        // The folder was moved or deleted: let the user point the Space at its new place.
        const change = h("button", "btn");
        change.style.alignSelf = "flex-start";
        change.textContent = "Change folder";
        change.onclick = () => cbs.onEditSpace?.();
        box.insertBefore(change, retry);
      }
      list.appendChild(box);
    } else {
      renderLevel(currentCwd, 0);
    }
    body.appendChild(list);
  };

  const searchField = () => body.querySelector<HTMLInputElement>(".search-box input");
  const renderSearch = () => {
    // A redraw keeps the text and the keyboard of the field, and never takes the keyboard by itself.
    const old = searchField();
    const typing = old && document.activeElement === old ? { text: old.value, from: old.selectionStart, to: old.selectionEnd } : null;
    body.innerHTML = "";
    const box = h("div", "search-box");

    const input = h("input", "", { type: "text", placeholder: "Search text (Enter)…", value: typing?.text ?? searchQuery });

    const run = async () => {
      searchQuery = input.value.trim();
      const mySearchGen = ++searchGen;
      const myRootGen = rootGen;
      const reqCwd = currentCwd;
      const reqMachine = currentMachine;
      if (!searchQuery) {
        searchHits = [];
        searching = false;
        renderSearch();
        return;
      }
      searching = true;
      renderSearch();
      try {
        const hits = await api.searchText(reqCwd, searchQuery, reqMachine);
        if (myRootGen !== rootGen || mySearchGen !== searchGen) return;
        searchHits = hits;
      } catch {
        if (myRootGen !== rootGen || mySearchGen !== searchGen) return;
        searchHits = [];
      }
      searching = false;
      renderSearch();
    };

    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") run();
      if (e.key === "Escape") leaveField(input);
      if (e.key === "ArrowDown") {
        e.preventDefault();
        list.querySelector<HTMLElement>(".search-hit")?.focus();
      }
    });
    box.appendChild(input);
    body.appendChild(box);

    const list = h("div", "tree-list");
    list.onkeydown = (e) => {
      const at = document.activeElement as HTMLElement;
      const to = e.key === "ArrowDown" ? at.nextElementSibling : e.key === "ArrowUp" ? (at.previousElementSibling ?? input) : null;
      if (to) (to as HTMLElement).focus();
      else if (e.key === "Enter") at.click();
      else if (e.key === "Escape") leaveField(at);
      else return;
      e.preventDefault();
    };

    if (searching) {
      list.innerHTML = `<div class="tree-row"><span class="meta">Searching…</span></div>`;
    } else if (searchQuery && searchHits.length === 0) {
      list.innerHTML = `<div class="tree-row"><span class="meta">No matches</span></div>`;
    } else {
      for (const hit of searchHits) {
        const row = h("div", "search-hit", { tabIndex: -1 });
        row.innerHTML = `
          <div class="search-hit-file">${escapeHtml(hit.path)}<span class="meta">:${hit.line}</span></div>
          <div class="search-hit-text"></div>
        `;
        (row.querySelector(".search-hit-text") as HTMLElement).textContent = hit.text;
        row.onclick = () => {
          const full = `${currentCwd}/${hit.path}`;
          cbs.onOpenFile(full, currentMachine, { line: hit.line, preview: settings.value.previewTabs });
        };
        row.ondblclick = () => {
          const full = `${currentCwd}/${hit.path}`;
          cbs.onOpenFile(full, currentMachine, { line: hit.line, preview: false });
        };
        list.appendChild(row);
      }
    }
    body.appendChild(list);
    if (typing) {
      input.focus({ preventScroll: true });
      input.setSelectionRange(typing.from, typing.to);
    }
  };

  const splitRelPath = (rel: string): { name: string; dir: string } => {
    const idx = rel.lastIndexOf("/");
    if (idx < 0) return { name: rel, dir: "" };
    return { name: rel.slice(idx + 1), dir: rel.slice(0, idx) };
  };

  const renderVcs = () => press.run(drawVcs);

  /** Changes the branch of a git repository. Git refuses when uncommitted work would be overwritten. */
  const switchBranch = async (repoPath: string, name: string, create: boolean) => {
    try {
      await api.repoSwitch(repoPath, name, create, currentMachine);
      showToast(`${create ? "Created and switched" : "Switched"} to ${name}`, "info");
    } catch (err) {
      showToast(String(err), "error");
    }
    commitFilesCache.clear();
    expandedCommits.clear();
    await refreshAll();
  };

  /** The branches of a git repository, under the branch name that was clicked. */
  const showBranchMenu = async (anchor: HTMLElement, repoPath: string) => {
    closeMenu();
    const gen = rootGen;
    let branches: RepoBranch[];
    try {
      branches = await api.repoBranches(repoPath, currentMachine);
    } catch (err) {
      showToast(`Could not list the branches: ${String(err)}`, "error");
      return;
    }
    if (gen !== rootGen) return;
    const box = anchor.getBoundingClientRect();
    const below = box.top < window.innerHeight / 2;
    const { el: menu, item, sep } = createMenu(
      closeMenu,
      {
        left: Math.max(4, Math.min(box.left, window.innerWidth - 270)),
        ...(below ? { top: box.bottom + 4 } : { bottom: window.innerHeight - box.top + 4 }),
      },
      "branch-menu",
    );
    const filter = h("input", "branch-filter", { type: "text", placeholder: "Find a branch…", spellcheck: false });
    filter.onclick = (e) => e.stopPropagation();
    const rows = () => [...menu.querySelectorAll<HTMLElement>(".branch-row")];
    filter.oninput = () => {
      const q = filter.value.trim().toLowerCase();
      for (const row of rows()) row.style.display = (row.dataset.name ?? "").toLowerCase().includes(q) ? "" : "none";
    };
    filter.onkeydown = (e) => {
      if (e.key === "Escape") closeMenu();
      if (e.key === "Enter") rows().find((r) => r.style.display !== "none" && !r.classList.contains("current"))?.click();
    };
    if (branches.length > 8) menu.appendChild(filter);
    item("New branch…", async () => {
      const name = (await promptDialog({ title: "New branch", placeholder: "branch name", confirmLabel: "Create" }))?.trim();
      if (name) void switchBranch(repoPath, name, true);
    });
    sep();
    for (const b of branches) {
      item(
        {
          innerHTML: `<span class="branch-mark">${b.current ? "✓" : ""}</span><span class="branch-name">${escapeHtml(b.name)}</span>${b.remote ? `<span class="branch-remote">remote</span>` : ""}`,
          title: b.current ? "Current branch" : b.remote ? "Create the local branch from the remote one" : "",
        },
        () => {
          if (!b.current) void switchBranch(repoPath, b.name, false);
        },
        `branch-row${b.current ? " current" : ""}`,
      );
      (menu.lastElementChild as HTMLElement).dataset.name = b.name;
    }
    document.body.appendChild(menu);
    contextMenu = menu;
    if (branches.length > 8) filter.focus({ preventScroll: true });
  };

  /** Runs a source control command and shows its progress and result. `work` returns the final message. */
  const runVcs = async (progress: string, work: () => Promise<string>) => {
    vcsBusy = true;
    vcsMsg = progress;
    vcsMsgErr = false;
    renderVcs();
    try {
      vcsMsg = await work();
      await refreshStatus();
    } catch (err) {
      vcsMsg = errorText(err);
      vcsMsgErr = true;
      await refreshStatus(); // a failed hook leaves the files staged
    } finally {
      vcsBusy = false;
      renderVcs();
    }
  };

  const drawVcs = () => {
    // It also draws by itself while an agent works: keep the message field and the scroll places.
    const oldMsg = body.querySelector<HTMLTextAreaElement>(".vcs-commit-input");
    const typing = oldMsg && document.activeElement === oldMsg ? { from: oldMsg.selectionStart, to: oldMsg.selectionEnd } : null;
    const msgHeight = oldMsg?.style.height ?? "";
    const scrolled = [".vcs-changes-scroll", ".vcs-graph-pane"].map((s) => [s, body.querySelector(s)?.scrollTop ?? 0] as const);
    body.innerHTML = "";
    const repoCwd = activeRepoCwd || currentCwd;
    // What this list was made from. A question may still be open after the Space has changed.
    const listMachine = currentMachine;
    const isJj = repoStatus.is_jj;
    const activeRepo = getActiveRepo();

    const head = h("div", "tree-root-head");
    const title = h("span", "tree-root-title", {
      textContent: repoStatus.is_jj ? "SOURCE CONTROL · JJ" : "SOURCE CONTROL · GIT",
    });

    const pullBtn = h("button", "icon-btn", {
      innerHTML: uiIcon("arrowDown", 13),
      title: repoStatus.is_jj ? "jj git fetch" : "git pull --ff-only",
      disabled: vcsBusy,
    });
    pullBtn.onclick = () =>
      runVcs(repoStatus?.is_jj ? "Fetching…" : "Pulling…", async () => {
        await api.repoSync(repoCwd, "pull", listMachine);
        return repoStatus?.is_jj ? "Fetched" : "Pulled";
      });

    const pushBtn = h("button", "icon-btn", {
      innerHTML: uiIcon("arrowUp", 13),
      title: repoStatus.is_jj ? "jj git push" : "git push",
      disabled: vcsBusy,
    });
    pushBtn.onclick = () =>
      runVcs("Pushing…", async () => {
        await api.repoSync(repoCwd, "push", listMachine);
        return "Pushed";
      });

    head.append(title, pullBtn, pushBtn);
    body.appendChild(head);

    // Multi-repo / submodule picker (shown automatically when Space has >1 git/jj repo)
    if (discoveredRepos.length > 1) {
      const repoSec = h("div", "vcs-repos-box");

      const rHead = h("div", "vcs-sec-head", {
        innerHTML: `<span class="tree-chevron">${uiIcon(secReposOpen ? "chevronDown" : "chevronRight", 11)}</span><span class="vcs-sec-title">Repositories</span><span class="vcs-sec-count">${discoveredRepos.length}</span>`,
      });
      rHead.onclick = () => {
        secReposOpen = !secReposOpen;
        renderVcs();
      };
      repoSec.appendChild(rHead);

      if (secReposOpen) {
        const list = h("div", "vcs-repos-list");
        for (const r of discoveredRepos) {
          const isSel = r.path === repoCwd;
          const row = h("div", `vcs-repo-row${isSel ? " active" : ""}`, {
            title: `${r.path} (${r.is_jj ? "jj" : "git"} · ${r.branch || "detached"})`,
          });
          row.innerHTML = `
            <span class="vcs-repo-ic">${uiIcon("gitBranch", 12)}</span>
            <span class="vcs-repo-name">${escapeHtml(r.rel === "." ? r.name : r.rel)}</span>
            <span class="vcs-repo-branch">${escapeHtml(r.branch || "—")}</span>
            ${r.dirty_count > 0 ? `<span class="vcs-repo-dirty">${r.dirty_count}</span>` : ""}
          `;
          const branchEl = row.querySelector<HTMLElement>(".vcs-repo-branch")!;
          if (!r.is_jj) {
            branchEl.classList.add("clickable");
            branchEl.title = "Change branch";
            branchEl.onclick = (e) => {
              e.stopPropagation();
              void showBranchMenu(branchEl, r.path);
            };
          }
          row.onclick = () => {
            if (activeRepoCwd === r.path) return;
            activeRepoCwd = r.path;
            selectedRepoBySpace.set(currentSpaceId, r.path);
            expandedCommits.clear();
            commitFilesCache.clear();
            vcsMsg = "";
            vcsMsgErr = false;
            // At once: the rows of the other repository must not act on this one.
            repoStatus = { branch: r.branch, ahead: 0, behind: 0, is_jj: r.is_jj, files: [] };
            repoCommits = [];
            vcsSelected.clear();
            renderVcs();
            refreshStatus(rootGen, false).then(renderVcs);
          };
          list.appendChild(row);
        }
        repoSec.appendChild(list);
      }
      body.appendChild(repoSec);
    }

    if (reposKnown && discoveredRepos.length === 0 && !repoStatus.branch && !repoStatus.is_jj && repoStatus.files.length === 0) {
      title.textContent = "SOURCE CONTROL";
      pullBtn.remove();
      pushBtn.remove();
      body.appendChild(h("div", "vcs-clean", { textContent: "This folder is not a git repository." }));
      return;
    }

    // Commit box (exact VS Code style)
    const stagedFiles = repoStatus.files.filter((f) => f.staged);
    const unstagedFiles = repoStatus.files.filter((f) => !f.staged);
    // New files have their own closed section, one row per folder: they are often results, not work.
    const { tracked: changedFiles, untracked } = groupChanges(unstagedFiles);
    const untrackedCount = untracked.reduce((n, g) => n + g.files.length, 0);

    const commitBox = h("div", "vcs-commit-box");

    const textarea = h("textarea", "vcs-commit-input", { rows: 2 });
    const repoScope =
      discoveredRepos.length > 1 && activeRepo && activeRepo.rel !== "."
        ? ` in ${activeRepo.rel}`
        : "";
    textarea.placeholder = `Message${repoStatus.branch ? ` on ${repoStatus.branch}` : ""}`;
    const key = draftKey();
    textarea.value = drafts.get(key) ?? "";
    textarea.oninput = () => {
      if (textarea.value) drafts.set(key, textarea.value);
      else drafts.delete(key);
      commitBtn.disabled = vcsBusy || !textarea.value.trim();
    };

    const doCommit = async () => {
      const msg = (drafts.get(key) ?? "").trim();
      if (!msg || vcsBusy) return;
      const gen = rootGen;
      const machine = listMachine;
      if (!(await guardUnsaved(store.docsUnder(machine, repoCwd), () => {}))) return;
      /** What a commit takes now. An agent may have changed more files since the list was drawn. */
      const look = async () => {
        await refreshStatus(gen);
        const staged = repoStatus.files.some((f) => f.staged);
        const { tracked, untracked } = groupChanges(repoStatus.files.filter((f) => !f.staged));
        return { all: !repoStatus.is_jj && !staged, changed: tracked.map((f) => f.path).sort(), fresh: untracked.reduce((n, g) => n + g.files.length, 0) };
      };
      let now = await look();
      while (now.all) {
        if (gen !== rootGen) return;
        renderVcs();
        const { changed, fresh } = now;
        if (changed.length === 0) {
          vcsMsg = fresh ? "Nothing to commit. Stage the new files you want with +." : "Nothing to commit";
          vcsMsgErr = true;
          return renderVcs();
        }
        const ok = await confirmDialog({
          title: "Commit all changes",
          message: `Commit ${changed.length} changed file${changed.length === 1 ? "" : "s"}${repoScope}?`,
          detail: fresh ? `${fresh} new file${fresh === 1 ? " stays" : "s stay"} out. Stage a new file with + to include it.` : undefined,
          confirmLabel: "Commit",
        });
        if (!ok) return;
        now = await look();
        if (now.changed.join("\n") === changed.join("\n")) break; // else ask again with the new count
      }
      if (gen !== rootGen) return;
      const stageAll = now.all;
      await runVcs("Committing…", async () => {
        await api.repoCommit(repoCwd, msg, stageAll, machine);
        drafts.delete(key);
        expandedCommits.clear();
        commitFilesCache.clear();
        return "Committed";
      });
    };

    textarea.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        doCommit();
      }
      if (e.key === "Escape") leaveField(textarea);
    });

    const commitBtn = h("button", "btn primary vcs-commit-btn", {
      disabled: vcsBusy || !textarea.value.trim(),
      title: `Commit${repoScope} (Ctrl+Enter)`,
      innerHTML: `${uiIcon("check", 13)}<span>${vcsBusy ? "Working…" : "Commit"}</span>`,
      onclick: doCommit,
    });

    commitBox.append(textarea, commitBtn);
    if (vcsMsg) {
      const msgEl = h("div", `vcs-msg${vcsMsgErr ? " err" : ""}`, { textContent: vcsMsg, title: vcsMsg });
      commitBox.appendChild(msgEl);
    }
    body.appendChild(commitBox);

    // Upper scrollable pane: Staged Changes + Changes
    const changesScroll = h("div", "vcs-changes-scroll");

    // Resizable vertical divider between Changes and Graph
    const vcsSplitter = h("div", "vcs-splitter");
    if (!secGraphOpen) vcsSplitter.style.display = "none";

    // Bottom docked pane: Graph (always reachable even with 100+ changed files, just like VS Code!)
    const graphPane = h("div", `vcs-graph-pane${secGraphOpen ? "" : " collapsed-sec"}`);
    if (secGraphOpen) {
      graphPane.style.height = `${graphHeight}px`;
    }

    vcsSplitter.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
      const startY = ev.clientY;
      const startH = graphPane.getBoundingClientRect().height;
      const maxH = Math.max(120, body.getBoundingClientRect().height * 0.72);
      let rafId = 0;
      vcsSplitter.classList.add("dragging");
      document.body.classList.add("is-resizing");
      document.body.style.cursor = "row-resize";

      const onMove = (m: MouseEvent) => {
        graphHeight = Math.round(Math.min(maxH, Math.max(80, startH - (m.clientY - startY))));
        if (!rafId) {
          rafId = requestAnimationFrame(() => {
            rafId = 0;
            graphPane.style.height = `${graphHeight}px`;
          });
        }
      };
      const onUp = () => {
        if (rafId) cancelAnimationFrame(rafId);
        graphPane.style.height = `${graphHeight}px`;
        vcsSplitter.classList.remove("dragging");
        document.body.classList.remove("is-resizing");
        document.body.style.cursor = "";
        localStorage.setItem("workbench.vcsGraphHeight", String(graphHeight));
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        window.removeEventListener("blur", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      window.addEventListener("blur", onUp);
    });

    vcsOrder = [];
    const live = new Set(repoStatus.files.map((f) => `${f.staged ? "s" : "u"}:${f.path}`));
    for (const k of vcsSelected) if (!live.has(k)) vcsSelected.delete(k);
    /** The files an action on row `f` applies to: all selected rows of its list, when it is one of them. */
    const targets = (f: RepoFile): RepoFile[] => {
      const side = f.staged ? "s" : "u";
      if (!vcsSelected.has(`${side}:${f.path}`)) return [f];
      return repoStatus.files.filter((x) => x.staged === f.staged && vcsSelected.has(`${side}:${x.path}`));
    };
    const stageFiles = async (files: RepoFile[], stage: boolean) => {
      for (const x of files) await api.repoStage(repoCwd, x.path, stage, listMachine);
      vcsSelected.clear();
      await refreshStatus();
      renderVcs();
    };

    /** For questions, when the Space has several repositories. */
    const repoName = (() => {
      const r = discoveredRepos.length > 1 ? getActiveRepo() : null;
      return `${r ? ` in ${r.rel === "." ? r.name : r.rel}` : ""}${listMachine ? ` on ${listMachine}` : ""}`;
    })();
    const discardFiles = async (all: RepoFile[]) => {
      const fresh = isJj ? [] : all.filter((x) => x.status === "U").map((x) => x.path);
      const edited = all.map((x) => x.path).filter((p) => !fresh.includes(p));
      const files = (list: string[]) => (list.length > 1 ? `${list.length} new files` : `the new ${list[0].endsWith("/") ? "folder" : "file"} "${basename(list[0])}"`);
      const back = isJj
        ? ["jj undo brings them back."]
        : [...(edited.length ? ["The edits are kept in git stash."] : []), ...(fresh.length ? [`Moves ${files(fresh)} to the trash.`] : [])];
      const ok = await confirmDialog({
        title: "Discard Changes",
        message: `Discard the changes to ${all.length > 1 ? `${all.length} files` : `"${basename(all[0].path)}"`}${repoName}?`,
        detail: [...all.map((x) => x.path).slice(0, 8), ...(all.length > 8 ? ["…"] : []), ...back].join("\n"),
        confirmLabel: "Discard",
        danger: true,
      });
      if (!ok) return;
      try {
        if (edited.length) await api.repoDiscard(repoCwd, edited, { jj: isJj }, listMachine);
        if (fresh.length) {
          await trashOrAsk(
            (deleteForever) => api.repoDiscard(repoCwd, fresh, { untracked: true, deleteForever }, listMachine),
            `Permanently delete ${files(fresh)}${repoName}?`,
            fresh.slice(0, 8).join("\n"),
          );
        }
      } catch (err) {
        showToast(`Discard stopped: ${errorText(err)}`, "error");
      }
      vcsSelected.clear();
      await refreshStatus();
      renderVcs();
    };
    /** Adds lines to the .gitignore of this repository, after asking. */
    const ignorePaths = async (patterns: string[]) => {
      const ok = await confirmDialog({
        title: "Add to .gitignore",
        message: patterns.length === 1 ? `Add "${patterns[0]}" to .gitignore?` : `Add ${patterns.length} lines to .gitignore?`,
        detail: "git then no longer lists these new files. Files that are already tracked stay tracked.",
        confirmLabel: "Add to .gitignore",
      });
      if (!ok) return;
      const file = `${repoCwd}/.gitignore`;
      const old = await api.fileReadText(file, listMachine).catch((err) => {
        if (isMissingFile(err)) return "";
        throw err;
      });
      await api.fsWrite(file, `${old}${old && !old.endsWith("\n") ? "\n" : ""}${patterns.join("\n")}\n`, listMachine);
      vcsSelected.clear();
      await refreshStatus();
      renderVcs();
    };
    /** The right-click menu of a row. `groups` are lists of [label, action, danger]. */
    const rowMenu = (e: MouseEvent, groups: [string, () => void, boolean?][][]) => {
      e.preventDefault();
      e.stopPropagation();
      closeMenu();
      const { el: menu, item, sep } = createMenu(closeMenu, { left: Math.min(e.clientX, window.innerWidth - 230), top: e.clientY });
      for (const g of groups) {
        sep();
        for (const [label, fn, danger] of g) item(label, fn, `ctx-row${danger ? " danger" : ""}`);
      }
      document.body.appendChild(menu);
      menu.style.top = `${Math.min(e.clientY, Math.max(8, window.innerHeight - menu.offsetHeight - 8))}px`;
      contextMenu = menu;
    };

    const buildFileRow = (
      f: RepoFile,
      opts: { staged: boolean; rev?: string },
    ): HTMLDivElement => {
      const { name, dir } = splitRelPath(f.path);
      const key = `${opts.staged ? "s" : "u"}:${f.path}`;
      if (!opts.rev) vcsOrder.push(key);
      const row = h("div", `vcs-file-row${!opts.rev && vcsSelected.has(key) ? " selected" : ""}`, { title: `${f.path} (${f.status})` });

      const ic = h("span", "tree-icon", { innerHTML: fileTypeIcon(name, false, false) });

      const textWrap = h("span", "vcs-file-label");
      const nameSpan = h("span", "vcs-fname", { textContent: name });
      nameSpan.style.color = statusColor(f.status);
      textWrap.appendChild(nameSpan);
      if (dir) {
        const dirSpan = h("span", "vcs-fdir", { textContent: dir });
        textWrap.appendChild(dirSpan);
      }

      const actions = h("span", "vcs-row-actions");

      const openBtn = h("button", "icon-btn vcs-act", { innerHTML: uiIcon("openFile", 12), title: "Open file" });
      openBtn.onclick = (e) => {
        e.stopPropagation();
        cbs.onOpenFile(`${repoCwd}/${f.path}`, listMachine);
      };
      actions.appendChild(openBtn);

      if (!opts.rev) {
        if (!opts.staged) {
          const discBtn = h("button", "icon-btn vcs-act", {
            innerHTML: uiIcon("discard", 12),
            title: repoStatus.is_jj ? "Restore file (jj restore)" : "Discard changes",
          });
          discBtn.onclick = (e) => {
            e.stopPropagation();
            void discardFiles(targets(f));
          };
          actions.appendChild(discBtn);

          if (!repoStatus.is_jj) {
            const stgBtn = h("button", "icon-btn vcs-act", { innerHTML: uiIcon("plus", 12), title: "Stage changes" });
            stgBtn.onclick = async (e) => {
              e.stopPropagation();
              await stageFiles(targets(f), true);
            };
            actions.appendChild(stgBtn);
          }
        } else {
          const unstgBtn = h("button", "icon-btn vcs-act", {
            innerHTML: uiIcon("minus", 12),
            title: "Unstage changes",
          });
          unstgBtn.onclick = async (e) => {
            e.stopPropagation();
            await stageFiles(targets(f), false);
          };
          actions.appendChild(unstgBtn);
        }
      }

      const st = h("span", "tree-status");
      st.style.color = statusColor(f.status);
      st.textContent = f.status;

      row.append(ic, textWrap, actions, st);
      row.onclick = (e) => {
        // Ctrl+click adds or removes one row, Shift+click takes all rows from the last clicked one.
        if (!opts.rev && (e.ctrlKey || e.metaKey || e.shiftKey)) {
          const a = vcsOrder.indexOf(vcsAnchor);
          const b = vcsOrder.indexOf(key);
          if (e.shiftKey && a >= 0) for (const k of vcsOrder.slice(Math.min(a, b), Math.max(a, b) + 1)) vcsSelected.add(k);
          else if (vcsSelected.has(key)) vcsSelected.delete(key);
          else vcsSelected.add(key);
          if (!e.shiftKey || a < 0) vcsAnchor = key;
          return renderVcs();
        }
        if (!opts.rev) {
          vcsAnchor = key;
          if (vcsSelected.size) {
            vcsSelected.clear();
            renderVcs();
          }
        }
        cbs.onOpenDiff(repoCwd, f.path, listMachine, {
          rev: opts.rev ?? (opts.staged ? STAGED : undefined),
          isJj: repoStatus.is_jj,
          preview: settings.value.previewTabs,
        });
      };
      row.ondblclick = () =>
        cbs.onOpenDiff(repoCwd, f.path, listMachine, {
          rev: opts.rev ?? (opts.staged ? STAGED : undefined),
          isJj: repoStatus.is_jj,
          preview: false,
        });
      row.oncontextmenu = (e) => {
        // A right-click on a row outside the selection works on that row alone.
        if (!opts.rev && !vcsSelected.has(key) && vcsSelected.size) {
          vcsSelected.clear();
          row.parentElement?.parentElement?.parentElement?.querySelectorAll(".vcs-file-row.selected").forEach((r) => r.classList.remove("selected"));
        }
        const all = opts.rev ? [f] : targets({ ...f, staged: opts.staged });
        const n = all.length > 1 ? ` (${all.length} files)` : "";
        const full = (x: RepoFile) => `${repoCwd}/${x.path}`;
        const fresh = all.filter((x) => x.status === "U");
        rowMenu(e, [
          [
            ["Open Changes", () => row.ondblclick?.(e)],
            [`Open File${n}`, () => all.forEach((x) => cbs.onOpenFile(full(x), listMachine))],
          ],
          opts.rev || repoStatus.is_jj
            ? []
            : [[opts.staged ? `Unstage${n}` : `Stage${n}`, () => void stageFiles(all, !opts.staged)]],
          [
            [`Copy Path${n}`, () => void api.clipboardWrite(all.map(full).join("\n"))],
            [`Copy Relative Path${n}`, () => void api.clipboardWrite(all.map((x) => x.path).join("\n"))],
          ],
          !opts.rev && !opts.staged && !repoStatus.is_jj && fresh.length
            ? [[`Add to .gitignore${fresh.length > 1 ? ` (${fresh.length} files)` : ""}`, () => void ignorePaths(fresh.map((x) => `/${x.path}`))]]
            : [],
          opts.rev || opts.staged ? [] : [[`${repoStatus.is_jj ? "Restore" : "Discard Changes"}${n}`, () => void discardFiles(all), true]],
        ]);
      };
      return row;
    };

    const addSection = (
      target: HTMLElement,
      label: string,
      count: number,
      open: boolean,
      onToggle: () => void,
      headerActions: HTMLElement[],
      content: HTMLElement[],
    ) => {
      const sec = h("div", "vcs-section");
      const sHead = h("div", "vcs-sec-head");
      const chev = h("span", "tree-chevron", { innerHTML: uiIcon(open ? "chevronDown" : "chevronRight", 11) });
      const lbl = h("span", "vcs-sec-title", { textContent: label });
      const actWrap = h("span", "vcs-sec-actions");
      for (const a of headerActions) actWrap.appendChild(a);
      const cnt = h("span", "vcs-sec-count", { textContent: String(count) });

      sHead.append(chev, lbl, actWrap, cnt);
      sHead.onclick = () => {
        onToggle();
        renderVcs();
      };
      sec.appendChild(sHead);
      if (open) {
        const listWrap = h("div", "vcs-sec-body");
        for (const c of content) listWrap.appendChild(c);
        sec.appendChild(listWrap);
      }
      target.appendChild(sec);
    };

    // 1. Staged Changes (Git only)
    if (!repoStatus.is_jj && stagedFiles.length > 0) {
      const unstageAll = h("button", "icon-btn vcs-act", {
        innerHTML: uiIcon("minus", 12),
        title: "Unstage all changes",
      });
      unstageAll.onclick = async (e) => {
        e.stopPropagation();
        await api.repoStage(repoCwd, null, false, listMachine);
        await refreshStatus();
        renderVcs();
      };
      addSection(
        changesScroll,
        "Staged Changes",
        stagedFiles.length,
        secStagedOpen,
        () => (secStagedOpen = !secStagedOpen),
        [unstageAll],
        stagedFiles.map((f) => buildFileRow(f, { staged: true })),
      );
    }

    // 2. Unstaged Changes / jj Working Copy
    const chActions: HTMLElement[] = [];
    if (changedFiles.length > 0) {
      const discAll = h("button", "icon-btn vcs-act", {
        innerHTML: uiIcon("discard", 12),
        title: repoStatus.is_jj ? "Restore all (@)" : "Discard all tracked changes",
      });
      discAll.onclick = (e) => {
        e.stopPropagation();
        void discardFiles(changedFiles);
      };
      chActions.push(discAll);

      if (!repoStatus.is_jj) {
        const stageAllBtn = h("button", "icon-btn vcs-act", {
          innerHTML: uiIcon("plus", 12),
          title: "Stage all changes",
        });
        stageAllBtn.onclick = async (e) => {
          e.stopPropagation();
          await api.repoStage(repoCwd, null, true, listMachine).catch((err) => showToast(errorText(err), "error"));
          await refreshStatus();
          renderVcs();
        };
        chActions.push(stageAllBtn);
      }
    }

    const changeRows =
      changedFiles.length > 0
        ? changedFiles.map((f) => buildFileRow(f, { staged: false }))
        : [
            (() => {
              const d = h("div", "vcs-clean", { textContent: "Working tree clean" });
              return d;
            })(),
          ];

    addSection(
      changesScroll,
      repoStatus.is_jj ? "Working Copy (@)" : "Changes",
      changedFiles.length,
      secChangesOpen,
      () => (secChangesOpen = !secChangesOpen),
      chActions,
      changeRows,
    );

    // 2b. New files (git only), closed at first
    if (untrackedCount > 0) {
      const actBtn = (icon: UiIconName, title: string, run: () => Promise<unknown>) => {
        const b = h("button", "icon-btn vcs-act", { innerHTML: uiIcon(icon, 12), title });
        b.onclick = (e) => {
          e.stopPropagation();
          void run();
        };
        return b;
      };
      const act = (icon: UiIconName, title: string, run: () => Promise<unknown>) =>
        actBtn(icon, title, () => run().then(() => refreshStatus()).then(renderVcs));
      const rows: HTMLElement[] = [];
      for (const g of untracked) {
        if (!g.dir) {
          rows.push(...g.files.map((f) => buildFileRow(f, { staged: false })));
          continue;
        }
        const open = openUntrackedDirs.has(g.dir);
        const row = h("div", "vcs-file-row", { title: `${g.dir}/ (${g.files.length} new)` });
        const label = h("span", "vcs-file-label");
        label.append(h("span", "vcs-fname", { textContent: `${g.dir}/` }));
        const actions = h("span", "vcs-row-actions");
        actions.append(
          actBtn("minus", "Add this folder to .gitignore", () => ignorePaths([`/${g.dir}/`])),
          act("plus", "Stage all new files in this folder", () => api.repoStage(repoCwd, g.dir, true, listMachine)),
        );
        row.append(
          h("span", "tree-chevron", { innerHTML: uiIcon(open ? "chevronDown" : "chevronRight", 11) }),
          label,
          actions,
          h("span", "vcs-sec-count", { textContent: String(g.files.length) }),
        );
        row.oncontextmenu = (e) =>
          rowMenu(e, [
            [[`Stage Folder (${g.files.length} files)`, () => void api.repoStage(repoCwd, g.dir, true, listMachine).then(() => refreshStatus()).then(renderVcs)]],
            [["Copy Path", () => void api.clipboardWrite(`${repoCwd}/${g.dir}`)]],
            [["Add Folder to .gitignore", () => void ignorePaths([`/${g.dir}/`])]],
          ]);
        row.onclick = () => {
          if (open) openUntrackedDirs.delete(g.dir);
          else openUntrackedDirs.add(g.dir);
          renderVcs();
        };
        rows.push(row);
        if (open) rows.push(...g.files.map((f) => buildFileRow(f, { staged: false })));
      }
      addSection(changesScroll, "New Files", untrackedCount, secUntrackedOpen, () => (secUntrackedOpen = !secUntrackedOpen), [], rows);
    }

    // 3. Commit Graph / History (expand any commit to inspect & diff its files!)
    const graphRows: HTMLElement[] = [];
    for (const c of repoCommits) {
      const isExp = expandedCommits.has(c.id);
      const wrap = h("div", "vcs-commit-wrap");

      const row = h("div", `vcs-commit-row${isExp ? " expanded" : ""}`, {
        title: `${c.short_id} · ${c.author} · ${c.age}\n${c.message}\nClick to inspect changed files`,
      });

      const rail = h("span", "vcs-graph-rail", { innerHTML: `<span class="vcs-graph-dot"></span>` });

      const main = h("span", "vcs-commit-main");
      const msgRow = h("span", "vcs-commit-msg", { textContent: c.message });

      const subRow = h("span", "vcs-commit-sub");
      const refFirst = c.refs
        ? c.refs
            .split(",")
            .map((r) => r.trim())
            .filter(Boolean)[0] ?? ""
        : "";
      subRow.innerHTML = `<span class="vcs-hash">${escapeHtml(c.short_id)}</span>${refFirst ? `<span class="vcs-ref">${escapeHtml(refFirst.replace("HEAD -> ", ""))}</span>` : ""}<span class="vcs-age">${escapeHtml(c.age)}</span>`;

      main.append(msgRow, subRow);
      row.append(rail, main);
      row.onclick = async () => {
        if (expandedCommits.has(c.id)) {
          expandedCommits.delete(c.id);
          renderVcs();
        } else {
          expandedCommits.add(c.id);
          if (!commitFilesCache.has(c.id)) {
            const myGen = rootGen;
            const reqCwd = repoCwd;
            const reqMachine = listMachine;
            renderVcs();
            const cFiles = await api.repoCommitFiles(reqCwd, c.id, reqMachine).catch(() => []);
            if (myGen !== rootGen) return;
            commitFilesCache.set(c.id, cFiles);
          }
          renderVcs();
        }
      };
      wrap.appendChild(row);

      if (isExp) {
        const filesBox = h("div", "vcs-commit-files");
        const cFiles = commitFilesCache.get(c.id);
        if (!cFiles) {
          filesBox.innerHTML = `<div class="vcs-clean">Loading files…</div>`;
        } else if (cFiles.length === 0) {
          filesBox.innerHTML = `<div class="vcs-clean">No file changes</div>`;
        } else {
          for (const cf of cFiles) {
            filesBox.appendChild(buildFileRow(cf, { staged: false, rev: c.id }));
          }
        }
        wrap.appendChild(filesBox);
      }

      graphRows.push(wrap);
    }

    addSection(
      graphPane,
      "Graph",
      repoCommits.length,
      secGraphOpen,
      () => {
        secGraphOpen = !secGraphOpen;
        localStorage.setItem("sash.vcsGraphOpen", secGraphOpen ? "1" : "0");
      },
      [],
      graphRows,
    );

    body.append(changesScroll, vcsSplitter, graphPane);
    for (const [s, top] of scrolled) if (top) body.querySelector(s)!.scrollTop = top;
    if (msgHeight) textarea.style.height = msgHeight;
    if (typing) {
      textarea.focus({ preventScroll: true });
      textarea.setSelectionRange(typing.from, typing.to);
    }
  };

  const renderBody = () => {
    for (const k of Object.keys(tabBtns) as ExplorerTab[]) {
      tabBtns[k].classList.toggle("active", k === mode);
    }
    if (mode === "files") renderFiles();
    else if (mode === "search") renderSearch();
    else renderVcs();
  };

  tabBtns.files.onclick = () => store.toggleExplorer("files");
  tabBtns.search.onclick = () => store.toggleExplorer("search");
  tabBtns.vcs.onclick = () => store.toggleExplorer("vcs");
  footRefresh.onclick = () => {
    expandedCommits.clear();
    commitFilesCache.clear();
    void refreshAll();
  };
  branchSpan.onclick = (e) => {
    if (!branchSpan.classList.contains("clickable")) return;
    e.stopPropagation();
    void showBranchMenu(branchSpan, activeRepoCwd || currentCwd);
  };

  // Native OS drag-and-drop onto Explorer to upload local files/folders to the active Space or hovered folder
  const dropBanner = h("div", "explorer-drop-banner");
  dropBanner.style.display = "none";
  el.appendChild(dropBanner);

  let dropHoverRow: HTMLElement | null = null;
  const clearDropHighlight = () => {
    el.classList.remove("drop-active");
    dropBanner.style.display = "none";
    dropHoverRow?.classList.remove("drop-target");
    dropHoverRow = null;
  };

  const resolveDropTarget = (pos: { x: number; y: number }): { inside: boolean; destDir: string; row: HTMLElement | null } => {
    if (el.classList.contains("collapsed") || !currentCwd) {
      return { inside: false, destDir: currentCwd, row: null };
    }
    const { x, y } = pos;
    const rect = el.getBoundingClientRect();
    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) {
      return { inside: false, destDir: currentCwd, row: null };
    }
    const hit = document.elementFromPoint(x, y)?.closest(".tree-row") as HTMLElement | null;
    if (hit && el.contains(hit) && hit.dataset.path) {
      const p = hit.dataset.path.replace(/\/+$/, "");
      if (hit.dataset.isDir === "1") {
        return { inside: true, destDir: p, row: hit };
      }
      const parent = p.slice(0, p.lastIndexOf("/")) || currentCwd;
      return { inside: true, destDir: parent, row: null };
    }
    return { inside: true, destDir: currentCwd, row: null };
  };

  if (typeof window !== "undefined" && window.sash?.getPathForFile) {
    const getPath = window.sash.getPathForFile;
    let dragDepth = 0;
    const hasFiles = (ev: DragEvent) => Boolean(ev.dataTransfer?.types?.includes("Files"));
    el.addEventListener("dragenter", (ev) => {
      if (!hasFiles(ev)) return;
      ev.preventDefault();
      dragDepth++;
    });
    el.addEventListener("dragover", (ev) => {
      if (!hasFiles(ev)) return;
      ev.preventDefault();
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
      const target = resolveDropTarget({ x: ev.clientX, y: ev.clientY });
      if (!target.inside) {
        clearDropHighlight();
        return;
      }
      el.classList.add("drop-active");
      if (dropHoverRow !== target.row) {
        dropHoverRow?.classList.remove("drop-target");
        dropHoverRow = target.row;
        dropHoverRow?.classList.add("drop-target");
      }
      const destLabel = basename(target.destDir) || target.destDir;
      dropBanner.textContent = `${currentMachine ? "Upload" : "Copy"} to ${destLabel}`;
      dropBanner.style.display = "flex";
    });
    el.addEventListener("dragleave", (ev) => {
      if (!hasFiles(ev)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) clearDropHighlight();
    });
    el.addEventListener("drop", (ev) => {
      if (!hasFiles(ev)) return;
      ev.preventDefault();
      ev.stopPropagation();
      dragDepth = 0;
      const target = resolveDropTarget({ x: ev.clientX, y: ev.clientY });
      clearDropHighlight();
      const files = ev.dataTransfer?.files;
      if (!target.inside || !files || files.length === 0) return;
      const paths: string[] = [];
      for (const f of [...files]) {
        try {
          const p = getPath(f);
          if (p) paths.push(p);
        } catch {}
      }
      if (paths.length > 0) {
        void uploadToDir(target.destDir, paths);
      }
    });
  }

  let seenStatus: RepoStatus | undefined;
  let lastShown = { view: "", mode: null as string | null };
  const render = () => {
    const view = store.activeView();
    const viewMode = view?.explorerMode ?? null;
    el.classList.toggle("collapsed", !viewMode);
    // The user opened the search panel, not only another View that has it open.
    const opened = viewMode === "search" && lastShown.mode !== "search" && lastShown.view === view?.id;
    const vcsOpened = viewMode === "vcs" && lastShown.mode !== "vcs";
    lastShown = { view: view?.id ?? "", mode: viewMode };
    if (opened) requestAnimationFrame(() => searchField()?.focus());

    const sp = store.activeSpace();
    const root = resolveSpaceRoot();
    const normCwd = root.cwd.replace(/\/+$/, "") || "/";
    const key = `${root.machine ?? "local"}:${normCwd}`;
    const rootChanged = Boolean(root.cwd && key !== lastRootKey);
    if (rootChanged) {
      if (lastRootKey) saveSpaceSnapshot(lastRootKey);
      lastRootKey = key;
      rootGen++;
      searchGen++;
      searchField()?.blur(); // the keyboard goes to the pane of the other Space
      seenStatus = undefined;
      restoreSpaceSnapshot(key, sp.id, normCwd);
      expandedCommits.clear();
      commitFilesCache.clear();
      searchQuery = "";
      searchHits = [];
      searching = false;
      inlineEdit = null;
      selectedPath = "";
      vcsMsg = "";
      if (viewMode) mode = viewMode;
      refreshAll(rootGen);
      return;
    }

    // Keep git badge in sync if background poll updated this Space's status
    const storeSt = store.state.spaceStatus[sp.id];
    if (
      storeSt &&
      storeSt !== seenStatus && // the store replaces it only when something changed
      discoveredRepos.length <= 1
    ) {
      seenStatus = storeSt;
      if (JSON.stringify(storeSt) !== JSON.stringify(repoStatus)) {
        repoStatus = { ...storeSt };
        updateFooter();
        if (viewMode === mode && mode !== "search" && !inlineEdit) renderBody();
      }
    }

    if (viewMode && (viewMode !== mode || vcsOpened)) {
      mode = viewMode;
      // At once, with what is known. A remote machine answers later, and a click without any reaction looks broken.
      renderBody();
      if (mode === "vcs") {
        const gen = rootGen;
        void refreshStatus(gen).then(() => {
          if (gen === rootGen && mode === "vcs" && !inlineEdit) renderBody();
        });
      }
    }

    // Auto-retry explorer load as soon as a remote machine transitions back to connected
    if (currentMachine) {
      const m = store.state.machines.find((x) => x.name === currentMachine);
      const online = !m || m.state === "connected" || m.state === "online";
      if (online && (!lastHostOnline || (rootLoadError && !rootLoading))) {
        lastHostOnline = true;
        refreshAll(rootGen);
      } else {
        lastHostOnline = online;
      }
    } else {
      lastHostOnline = true;
    }
  };

  let polling = false;
  let nextPoll = 0;
  /** Agents change files all the time: looks again while the panel is open, and draws only a change. */
  const poll = async () => {
    if (el.classList.contains("collapsed") || mode === "search" || polling || vcsBusy || inlineEdit || rootLoading) return;
    if (Date.now() < nextPoll) return;
    const gen = rootGen;
    const start = Date.now();
    const dirs = [currentCwd, ...expanded];
    const shown = () => JSON.stringify([repoStatus, mode === "vcs" ? repoCommits : dirs.map((d) => dirCache.get(d))]);
    const before = shown();
    polling = true;
    try {
      const files = mode === "files" ? [loadDir(currentCwd, gen), loadDirs(dirs.slice(1), gen)] : [];
      await Promise.all([refreshStatus(gen), ...files]);
      if (gen === rootGen && !vcsBusy && !inlineEdit && shown() !== before) renderBody();
    } finally {
      polling = false;
      // A slow machine or a huge repository is asked less often. So is jj: looking writes to its repository.
      nextPoll = Date.now() + Math.max((Date.now() - start) * 10, repoStatus.is_jj ? 25_000 : 0);
    }
  };

  return { el, render, refresh: refreshAll, poll };
}

/**
 * The explorer's message when the root folder cannot be listed. A missing folder on a connected
 * machine is not a connection problem, so it must not say "unreachable".
 */
export function rootLoadMessage(err: string, dir: string, machine: string | null): string {
  if (folderMissing(err)) {
    return machine ? `${dir} does not exist on ${machine}` : `${dir} does not exist`;
  }
  if (/Permission denied/i.test(err)) return `No permission to read ${dir}`;
  return machine ? `${machine} unreachable — will retry when reconnected` : "Could not read directory";
}

import { helpersOf, HELPERS_PANE, isHelpersPane } from "./panes/helpers";
import { unsavedDocs } from "./panes/unsaved";
import {
  agentShortName,
  api,
  basename,
  isAgentTerminal,
  machineOf,
  type HcMachine,
  type HcTerminal,
  type HerdrLayoutNode,
  type HerdrSpace,
  type HerdrSpacesPayload,
  type RepoStatus,
} from "./api";
import { settings } from "./settings";

export type DocKind = "editor" | "pdf" | "diff" | "image";

export interface DocItem {
  id: string;
  kind: DocKind;
  title: string;
  path: string;
  machine: string | null;
  cwd?: string;
  relPath?: string;
  rev?: string;
  isJj?: boolean;
  line?: number;
  preview?: boolean;
}

export type PaneModel =
  | {
      id: string;
      type: "docs";
      docs: DocItem[];
      activeDocId: string | null;
    }
  | {
      id: string;
      type: "terminal";
      title: string;
      address: string | null;
      machine: string | null;
      cwd: string | null;
      isAgent: boolean;
      agent?: string | null;
      /** An extension started this program here instead of a shell. `view`: it only shows something, so closing stops it. */
      program?: { argv: string[]; view?: boolean };
      /** Shown as its title bar only (when it is stacked above or below another pane). */
      folded?: boolean;
      /** The agents it started that already had their pane below: a closed pane stays closed for them. */
      helpersSeen?: string[];
    }
  | {
      id: string;
      type: "custom";
      pluginType: string;
      title: string;
      props: Record<string, unknown>;
      /** As for a terminal. Only the pane of started agents uses it. */
      folded?: boolean;
    };

/** Whether the pane can shrink to its title bar. */
export const canFold = (p: PaneModel): p is Exclude<PaneModel, { type: "docs" }> => p.type === "terminal" || isHelpersPane(p);

/** One place in the layout. With `tabs`, several panes share it, and `paneId` is the one in front. */
export type LayoutLeaf = { kind: "leaf"; paneId: string; tabs?: string[] };

export type LayoutNode =
  | LayoutLeaf
  | { kind: "split"; id: string; dir: "row" | "col"; ratio: number; a: LayoutNode; b: LayoutNode };

export type SnapZone =
  | "left"
  | "right"
  | "top"
  | "bottom"
  | "swap"
  /** Into the tabs of the pane. */
  | "tab"
  | "outer-left"
  | "outer-right"
  | "outer-top"
  | "outer-bottom";

export type GridLayoutPreset = "grid" | "cols" | "rows" | "main-stack" | "equalize" | "scroll";

export type ExplorerMode = "files" | "search" | "vcs" | null;

export interface ViewModel {
  id: string;
  spaceId: string;
  name: string;
  root: LayoutNode | null;
  panes: Record<string, PaneModel>;
  activePaneId: string | null;
  zoomedPaneId?: string | null;
  /** Scrolling columns: the top-level columns of `root` keep their own width on a horizontal strip. */
  scrolling?: boolean;
  /** Column widths as a share of the visible width, stored under a pane of that column. */
  columnWidths?: Record<string, number>;
  explorerMode: ExplorerMode;
}

export const SPACE_COLORS = [
  "#7ab8bf", // teal
  "#9ab4e8", // periwinkle
  "#dfba7a", // amber
  "#98b88a", // sage
  "#c49ee0", // lavender
  "#e08d93", // rose
  "#7cb4e0", // sky
  "#dfa17a", // peach
] as const;

export interface SpaceModel {
  id: string;
  herdrId?: string;
  herdrSynced?: boolean;
  name: string;
  machine: string | null; // null = This computer
  cwd: string; // fixed root directory
  color?: string;
  pinned?: boolean;
  hidden?: boolean;
  archivedAt?: number;
  lastActiveAt?: number;
  /** The shared agent memory Space: opened from the Memory section, not listed in a machine group. */
  memory?: boolean;
}

export interface SpaceLifecycleResult {
  archived: SpaceModel[];
  removed: SpaceModel[];
}

/** The Spaces of one machine in list order, pinned ones first. */
export function rankSpacesInGroup(spaces: SpaceModel[]): SpaceModel[] {
  return [...spaces.filter((sp) => sp.pinned), ...spaces.filter((sp) => !sp.pinned)];
}

export interface SpaceHistoryEntry {
  machine: string | null;
  cwd: string;
  name: string;
  count: number;
  lastUsedAt: number;
}

const SPACE_HISTORY_KEY = "sash.spaceHistory.v1";
const MAX_SPACE_HISTORY = 40;

function loadSpaceHistory(): SpaceHistoryEntry[] {
  try {
    const raw = localStorage.getItem(SPACE_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveSpaceHistory(items: SpaceHistoryEntry[]) {
  try {
    localStorage.setItem(SPACE_HISTORY_KEY, JSON.stringify(items.slice(0, MAX_SPACE_HISTORY)));
  } catch {}
}

export function frecencyScore(entry: SpaceHistoryEntry, now = Date.now()): number {
  const ageHrs = Math.max(0, (now - entry.lastUsedAt) / 3_600_000);
  const weight = ageHrs < 4 ? 4 : ageHrs < 24 ? 3 : ageHrs < 24 * 7 ? 2 : ageHrs < 24 * 30 ? 1.2 : 0.7;
  return entry.count * weight;
}

function makeHerdrSpaceId(): string {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return "sp" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export interface AppState {
  spaces: SpaceModel[];
  activeSpaceId: string;
  views: ViewModel[];
  activeViewId: string | null;
  mruViews: string[];
  terminals: HcTerminal[];
  machines: HcMachine[];
  machineAuthUrls: Record<string, string>;
  spaceStatus: Record<string, RepoStatus>;
  sidebarCollapsed: boolean;
}

/** What undo close needs: the View as it was, and the pane when only one pane was closed. */
export interface ClosedItem {
  view: ViewModel;
  index: number;
  paneId: string | null;
}

const MAX_CLOSED = 10;

const STORAGE_KEY = "workbench.state.v2";

let uidSeq = 1;
export const uid = (prefix = "id") => `${prefix}_${Date.now().toString(36)}_${uidSeq++}`;

/** The view that every Space starts with. */
function emptyView(spaceId: string): ViewModel {
  return { id: uid("view"), spaceId, name: "Main", root: null, panes: {}, activePaneId: null, explorerMode: "files" };
}

/** The first colour that no Space uses yet. */
function nextSpaceColor(spaces: SpaceModel[]): string {
  const used = new Set(spaces.map((s) => s.color));
  return SPACE_COLORS.find((c) => !used.has(c)) || SPACE_COLORS[spaces.length % SPACE_COLORS.length];
}

/** What a tab shows: a pane, or one file or one started agent of a pane that has several. */
export interface TabRef {
  paneId: string;
  docId?: string;
  address?: string;
}

/** Two tabs that show the same thing. */
/** Window event: the changed files of a Space are not the same as before, for example after a commit. */
export const REPO_CHANGED = "sash:repo-changed";

/** As the `rev` of a diff: the staged content against the last commit (git's name for the index). */
export const STAGED = ":0";

export const sameDoc = (a: Omit<DocItem, "id">, b: Omit<DocItem, "id">) =>
  a.kind === b.kind && a.path === b.path && a.machine === b.machine && (a.rev ?? "") === (b.rev ?? "");

// --- Binary Layout Tree helpers ---

/** The panes of one place, in the order of their tabs. */
export const leafPanes = (leaf: LayoutLeaf): string[] => leaf.tabs ?? [leaf.paneId];

const makeLeaf = (panes: string[], front: string): LayoutLeaf =>
  panes.length > 1 ? { kind: "leaf", paneId: front, tabs: panes } : { kind: "leaf", paneId: front };

export function collectLeaves(node: LayoutNode | null): LayoutLeaf[] {
  if (!node) return [];
  return node.kind === "leaf" ? [node] : [...collectLeaves(node.a), ...collectLeaves(node.b)];
}

/** The place of a pane, also when another tab is in front of it. */
export const findLeaf = (node: LayoutNode | null, paneId: string | null | undefined): LayoutLeaf | undefined =>
  collectLeaves(node).find((l) => leafPanes(l).includes(paneId ?? ""));

/** All panes of a layout, also those behind another tab. */
export const collectPaneIds = (node: LayoutNode | null): string[] => collectLeaves(node).flatMap(leafPanes);

/** The panes in front. */
export const visiblePanes = (view: ViewModel): PaneModel[] =>
  collectLeafIds(view.root).flatMap((id) => view.panes[id] ?? []);

/** Changes the place that holds a pane; null takes it out of the layout. */
function editLeaf(
  node: LayoutNode | null,
  paneId: string,
  fn: (leaf: LayoutLeaf) => LayoutLeaf | null,
): LayoutNode | null {
  if (!node) return null;
  if (node.kind === "leaf") return leafPanes(node).includes(paneId) ? fn(node) : node;
  const a = editLeaf(node.a, paneId, fn);
  const b = editLeaf(node.b, paneId, fn);
  if (!a || !b) return a ?? b;
  return a === node.a && b === node.b ? node : { ...node, a, b };
}

/** Takes one pane out. Its place stays while it has other tabs: the next one comes to the front. */
const removeTab = (node: LayoutNode | null, paneId: string) =>
  editLeaf(node, paneId, (leaf) => {
    const panes = leafPanes(leaf);
    const rest = panes.filter((id) => id !== paneId);
    if (rest.length === 0) return null;
    return makeLeaf(rest, leaf.paneId === paneId ? rest[Math.min(panes.indexOf(paneId), rest.length - 1)] : leaf.paneId);
  });

function insertSplit(
  node: LayoutNode | null,
  targetPaneId: string | null,
  newLeaf: LayoutLeaf,
  dir: "row" | "col",
  side: "after" | "before" = "after",
  ratio = 0.5,
): LayoutNode {
  if (!node) return newLeaf;
  if (node.kind === "leaf") {
    if (!targetPaneId || leafPanes(node).includes(targetPaneId)) {
      return {
        kind: "split",
        id: uid("sp"),
        dir,
        ratio,
        a: side === "before" ? newLeaf : node,
        b: side === "before" ? node : newLeaf,
      };
    }
    return node;
  }
  const nextA = insertSplit(node.a, targetPaneId, newLeaf, dir, side, ratio);
  if (nextA !== node.a) return { ...node, a: nextA };
  const nextB = insertSplit(node.b, targetPaneId, newLeaf, dir, side, ratio);
  if (nextB !== node.b) return { ...node, b: nextB };
  return node;
}

/** Takes a place out with all its tabs. */
const removeLeaf = (node: LayoutNode | null, paneId: string) => editLeaf(node, paneId, () => null);

function updateSplitRatio(node: LayoutNode | null, splitId: string, ratio: number): LayoutNode | null {
  if (!node || node.kind === "leaf") return node;
  if (node.id === splitId) {
    return { ...node, ratio: Math.min(0.85, Math.max(0.15, ratio)) };
  }
  const nextA = updateSplitRatio(node.a, splitId, ratio);
  const nextB = updateSplitRatio(node.b, splitId, ratio);
  if (nextA === node.a && nextB === node.b) return node;
  return { ...node, a: nextA!, b: nextB! };
}

function firstLeafId(node: LayoutNode | null): string | null {
  if (!node) return null;
  if (node.kind === "leaf") return node.paneId;
  return firstLeafId(node.a) ?? firstLeafId(node.b);
}

function swapLeaves(node: LayoutNode | null, a: LayoutLeaf, b: LayoutLeaf): LayoutNode | null {
  if (!node) return null;
  if (node.kind === "leaf") return node === a ? b : node === b ? a : node;
  return { ...node, a: swapLeaves(node.a, a, b)!, b: swapLeaves(node.b, a, b)! };
}

/** The pane in front at each place. */
export function collectLeafIds(node: LayoutNode | null, out: string[] = []): string[] {
  if (!node) return out;
  if (node.kind === "leaf") {
    out.push(node.paneId);
    return out;
  }
  collectLeafIds(node.a, out);
  collectLeafIds(node.b, out);
  return out;
}

// Build an exact equal-sized chain along `dir` (e.g. 3 items -> ratios 1/3 and 1/2 => 33.3% each).
function buildEqualLine(nodes: LayoutNode[], dir: "row" | "col"): LayoutNode | null {
  if (nodes.length === 0) return null;
  if (nodes.length === 1) return nodes[0];
  const [head, ...rest] = nodes;
  return {
    kind: "split",
    id: uid("sp"),
    dir,
    ratio: 1 / nodes.length,
    a: head,
    b: buildEqualLine(rest, dir)!,
  };
}

/** The top-level columns of a layout, left to right. */
export function layoutColumns(node: LayoutNode | null): LayoutNode[] {
  if (!node) return [];
  return node.kind === "split" && node.dir === "row" ? [...layoutColumns(node.a), ...layoutColumns(node.b)] : [node];
}

export const DEFAULT_COLUMN_WIDTH = 0.5;

/** Widths of the scrolling columns. A single column fills the window. */
export function columnWidths(view: ViewModel): number[] {
  const cols = layoutColumns(view.root);
  if (cols.length === 1) return [1];
  return cols.map((c) => {
    const id = collectPaneIds(c).find((p) => view.columnWidths?.[p] !== undefined);
    return id ? view.columnWidths![id] : DEFAULT_COLUMN_WIDTH;
  });
}

/**
 * Adds a pane next to `targetId`. In a scrolling View a pane beside another one becomes a column of
 * its own, so no other column changes its size.
 */
function insertPane(
  view: ViewModel,
  targetId: string | null,
  pane: string | LayoutLeaf,
  dir: "row" | "col",
  side: "after" | "before" = "after",
  ratio = 0.5,
) {
  const leaf = typeof pane === "string" ? makeLeaf([pane], pane) : pane;
  if (!view.scrolling || dir !== "row" || !view.root) {
    view.root = insertSplit(view.root, targetId, leaf, dir, side, ratio);
    return;
  }
  const cols = layoutColumns(view.root);
  const hit = cols.findIndex((c) => targetId !== null && collectPaneIds(c).includes(targetId));
  const at = hit < 0 ? cols.length : side === "before" ? hit : hit + 1;
  cols.splice(at, 0, leaf);
  view.root = buildEqualLine(cols, "row");
}

// Count top-level consecutive tracks along `dir` (used to size outer-edge snaps cleanly).
function countAxisTracks(node: LayoutNode | null, dir: "row" | "col"): number {
  if (!node) return 0;
  if (node.kind === "leaf" || node.dir !== dir) return 1;
  return countAxisTracks(node.a, dir) + countAxisTracks(node.b, dir);
}

// Rebalance every split ratio in-place proportionally to each side's track count along that axis.
function equalizeTree(node: LayoutNode | null): LayoutNode | null {
  if (!node || node.kind === "leaf") return node;
  const a = equalizeTree(node.a)!;
  const b = equalizeTree(node.b)!;
  const weightA = countAxisTracks(a, node.dir);
  const weightB = countAxisTracks(b, node.dir);
  const ratio = Math.min(0.85, Math.max(0.15, weightA / Math.max(1, weightA + weightB)));
  return { ...node, ratio, a, b };
}

// Simulate normalized bounding rects to pick the largest candidate leaf and its longer axis.
function findLargestLeaf(
  node: LayoutNode | null,
  filter?: (paneId: string) => boolean,
  aspect = 1.65,
): { paneId: string; dir: "row" | "col" } | null {
  if (!node) return null;
  let best: { paneId: string; area: number; dir: "row" | "col" } | null = null;
  const walk = (n: LayoutNode, w: number, h: number) => {
    if (n.kind === "leaf") {
      if (!filter || filter(n.paneId)) {
        const area = w * h;
        const dir: "row" | "col" = w >= h ? "row" : "col";
        if (!best || area > best.area) {
          best = { paneId: n.paneId, area, dir };
        }
      }
      return;
    }
    if (n.dir === "row") {
      walk(n.a, w * n.ratio, h);
      walk(n.b, w * (1 - n.ratio), h);
    } else {
      walk(n.a, w, h * n.ratio);
      walk(n.b, w, h * (1 - n.ratio));
    }
  };
  walk(node, aspect, 1);
  return best ? { paneId: (best as { paneId: string; dir: "row" | "col" }).paneId, dir: (best as { paneId: string; dir: "row" | "col" }).dir } : null;
}

type Listener = () => void;

const HERDR_ANSI_COLORS: Record<string, string> = {
  ansi1: "#e08d93", // rose
  ansi2: "#98b88a", // sage
  ansi3: "#dfba7a", // amber
  ansi4: "#9ab4e8", // periwinkle
  ansi5: "#c49ee0", // lavender
  ansi6: "#7ab8bf", // teal
};

function collectHerdrTermIds(node: HerdrLayoutNode | null | undefined, out: string[] = []): string[] {
  if (!node) return out;
  if (node.type === "block" && node.content?.terminal) {
    out.push(node.content.terminal);
    return out;
  }
  if (Array.isArray(node.children)) {
    for (const c of node.children) collectHerdrTermIds(c, out);
  }
  return out;
}

class Store {
  state: AppState;
  private listeners = new Set<Listener>();
  private lastHcSig = "";
  private diskTimer: number | null = null;
  private hydrated = false;
  /** Panes and Views the user closed, newest last. Kept until the app reloads. */
  private closed: ClosedItem[] = [];
  private pendingHerdrIds = new Set<string>();
  private recentlyDeletedHerdr = new Map<string, number>();

  private syncSpaceToHerdr(
    action: "upsert" | "delete",
    machine: string | null,
    herdrId: string,
    name: string,
    folder: string,
    spaceId?: string,
  ) {
    this.pendingHerdrIds.add(herdrId);
    if (action === "delete") {
      this.recentlyDeletedHerdr.set(herdrId, Date.now());
    }
    api
      .hcHerdrSyncSpace({ action, machine, herdrId, name, folder })
      .then(() => {
        if (action === "upsert" && spaceId) {
          const sp = this.state.spaces.find((s) => s.id === spaceId);
          if (sp && !sp.herdrSynced) {
            sp.herdrSynced = true;
            this.persist();
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        this.pendingHerdrIds.delete(herdrId);
      });
  }

  constructor() {
    this.state = this.load();
  }

  private parseSavedState(raw: string): Partial<AppState> | null {
    try {
      const saved = JSON.parse(raw);
      if (Array.isArray(saved.spaces) && saved.spaces.length > 0) {
        const now = Date.now();
        const spaces: SpaceModel[] = saved.spaces.map((s: SpaceModel, i: number) => ({
          ...s,
          color: s.color || SPACE_COLORS[i % SPACE_COLORS.length],
          lastActiveAt: typeof s.lastActiveAt === "number" ? s.lastActiveAt : now,
          archivedAt: s.hidden ? (typeof s.archivedAt === "number" ? s.archivedAt : now) : undefined,
        }));
        return {
          spaces,
          activeSpaceId: saved.activeSpaceId ?? spaces[0].id,
          views: Array.isArray(saved.views) ? saved.views : [],
          activeViewId: saved.activeViewId ?? null,
          mruViews: Array.isArray(saved.mruViews) ? saved.mruViews : [],
          sidebarCollapsed: Boolean(saved.sidebarCollapsed),
        };
      }
    } catch {}
    return null;
  }

  private load(): AppState {
    const raw = (() => {
      try {
        return localStorage.getItem(STORAGE_KEY);
      } catch {
        return null;
      }
    })();
    const parsed = raw ? this.parseSavedState(raw) : null;
    if (parsed?.spaces) {
      return {
        spaces: parsed.spaces,
        activeSpaceId: parsed.activeSpaceId ?? parsed.spaces[0].id,
        views: parsed.views ?? [],
        activeViewId: parsed.activeViewId ?? null,
        mruViews: parsed.mruViews ?? [],
        terminals: [],
        machines: [],
        machineAuthUrls: {},
        spaceStatus: {},
        sidebarCollapsed: Boolean(parsed.sidebarCollapsed),
      };
    }
    const localSpace: SpaceModel = {
      id: "sp_local",
      name: "local",
      machine: null,
      cwd: "~",
      color: SPACE_COLORS[0],
      lastActiveAt: Date.now(),
    };
    const defaultView: ViewModel = emptyView(localSpace.id);
    return {
      spaces: [localSpace],
      activeSpaceId: localSpace.id,
      views: [defaultView],
      activeViewId: defaultView.id,
      mruViews: [defaultView.id],
      terminals: [],
      machines: [],
      machineAuthUrls: {},
      spaceStatus: {},
      sidebarCollapsed: false,
    };
  }

  private serializeState(): string {
    const { spaces, activeSpaceId, views, activeViewId, mruViews, sidebarCollapsed } = this.state;
    return JSON.stringify({ spaces, activeSpaceId, views, activeViewId, mruViews, sidebarCollapsed }, null, 2);
  }

  private saveToDiskNow() {
    api.workbenchSaveFile("state.json", this.serializeState()).catch(() => {});
  }

  async flushToDisk(): Promise<void> {
    if (this.diskTimer) {
      window.clearTimeout(this.diskTimer);
      this.diskTimer = null;
    }
    await api.workbenchSaveFile("state.json", this.serializeState()).catch(() => {});
  }

  // Hydrate persistent state from ~/.config/workbench/state.json (shared across dev & release binaries!).
  // Returns true if existing state was found on disk, false on a brand-new install.
  async hydrateFromDisk(): Promise<boolean> {
    if (this.hydrated) return true;
    this.hydrated = true;
    try {
      const raw = await api.workbenchLoadFile("state.json");
      if (raw) {
        const parsed = this.parseSavedState(raw);
        if (parsed?.spaces) {
          this.state.spaces = parsed.spaces;
          this.state.activeSpaceId = parsed.activeSpaceId ?? parsed.spaces[0].id;
          this.state.views = parsed.views ?? [];
          this.state.activeViewId = parsed.activeViewId ?? null;
          this.state.mruViews = parsed.mruViews ?? [];
          this.state.sidebarCollapsed = Boolean(parsed.sidebarCollapsed);
          try {
            localStorage.setItem(STORAGE_KEY, this.serializeState());
          } catch {}
          this.emit(false);
          return true;
        }
      }
    } catch {}
    // If localStorage already has user-created spaces (e.g. migrating from dev), save them to disk right away!
    const hasCustomLocal =
      this.state.spaces.length > 1 ||
      this.state.views.some((v) => Object.keys(v.panes).length > 0);
    if (hasCustomLocal) {
      this.saveToDiskNow();
      return true;
    }
    return false;
  }

  // Import Spaces, colors, Tabs/Views, and 2D terminal layouts from Herdr (local + remote docs.json)
  // plus any live `where` spaces reported by `hc ls`. Returns count of newly added Spaces.
  importFromHerdr(payload: HerdrSpacesPayload, terminals: HcTerminal[], homeDir: string): number {
    const termByAddr = new Map<string, HcTerminal>();
    for (const t of terminals) termByAddr.set(t.address, t);

    let added = 0;
    const isFreshPlaceholder =
      this.state.spaces.length === 1 &&
      this.state.spaces[0].id === "sp_local" &&
      this.state.views.every((v) => Object.keys(v.panes).length === 0);

    const pickColor = (colorKey: string | undefined): string => {
      if (colorKey && HERDR_ANSI_COLORS[colorKey]) return HERDR_ANSI_COLORS[colorKey];
      return nextSpaceColor(this.state.spaces);
    };

    const convertHerdrTree = (
      node: HerdrLayoutNode | null | undefined,
      machine: string | null,
      fallbackCwd: string,
      panesOut: Record<string, PaneModel>,
    ): LayoutNode | null => {
      if (!node) return null;
      if (node.type === "block") {
        const rawTerm = node.content?.terminal;
        if (!rawTerm) return null;
        const addr = machine && !rawTerm.includes("/") ? `${machine}/${rawTerm}` : rawTerm;
        const live = termByAddr.get(addr);
        if (!live || live.state !== "live") return null;
        const isAg = isAgentTerminal(live);
        const shortAg = isAg ? agentShortName(live.agent) : null;
        const title = isAg
          ? shortAg === "agy"
            ? "Antigravity"
            : shortAg === "claude"
              ? "Claude"
              : shortAg || "Agent"
          : live.name || (live.cwd ? basename(live.cwd) : basename(fallbackCwd) || addr);
        const paneId = uid("pane");
        panesOut[paneId] = {
          id: paneId,
          type: "terminal",
          title,
          address: addr,
          machine,
          cwd: live.cwd ?? fallbackCwd,
          isAgent: isAg,
          agent: shortAg,
        };
        return { kind: "leaf", paneId };
      }

      const dir: "row" | "col" = node.type === "row" ? "row" : "col";
      const children: Array<{ layout: LayoutNode; weight: number }> = [];
      for (const ch of node.children ?? []) {
        const converted = convertHerdrTree(ch, machine, fallbackCwd, panesOut);
        if (converted) {
          children.push({ layout: converted, weight: ch.size?.weight ?? 1 });
        }
      }
      if (children.length === 0) return null;
      const fold = (items: Array<{ layout: LayoutNode; weight: number }>): LayoutNode => {
        if (items.length === 1) return items[0].layout;
        const [head, ...rest] = items;
        const total = items.reduce((acc, it) => acc + Math.max(0.05, it.weight), 0);
        const ratio = Math.min(0.85, Math.max(0.15, Math.max(0.05, head.weight) / total));
        return {
          kind: "split",
          id: uid("sp"),
          dir,
          ratio,
          a: head.layout,
          b: fold(rest),
        };
      };
      return fold(children);
    };

    const importOneHerdrSpace = (machine: string | null, hs: HerdrSpace) => {
      // Never overwrite or resurrect a Space with an in-flight local mutation or recent delete
      if (this.pendingHerdrIds.has(hs.id)) return;
      const delTs = this.recentlyDeletedHerdr.get(hs.id);
      if (delTs && Date.now() - delTs < 15000) return;

      const rawTermIds: string[] = [];
      for (const tab of hs.tabs ?? []) collectHerdrTermIds(tab.root, rawTermIds);
      const fullAddrs = rawTermIds.map((id) =>
        machine && !id.includes("/") ? `${machine}/${id}` : id,
      );
      const liveTerms = fullAddrs
        .map((addr) => termByAddr.get(addr))
        .filter((t): t is HcTerminal => Boolean(t));

      const whereName = liveTerms
        .map((t) => t.where?.split("/")[0]?.trim())
        .find((w) => Boolean(w));

      const liveCwdList = fullAddrs
        .map((addr) => payload.liveCwds?.[addr])
        .filter((c): c is string => Boolean(c && c.trim()));

      // Herdr's `folder` in docs.json can stay at the initial launch dir even after `cd ../project`,
      // while the live terminal's `foreground.cwd` and `where` label ("project / 1") reflect the real folder.
      const folderTrim = (hs.folder ?? "").trim().replace(/\/+$/, "");
      const matchingLiveCwd = whereName
        ? liveCwdList.find((c) => basename(c).toLowerCase() === whereName.toLowerCase())
        : undefined;
      const rawCwd =
        matchingLiveCwd ||
        (folderTrim && (!whereName || basename(folderTrim).toLowerCase() === whereName.toLowerCase())
          ? folderTrim
          : liveCwdList[0] || folderTrim) ||
        liveTerms.find((t) => t.cwd)?.cwd ||
        (machine ? "/" : homeDir);
      const normCwd = rawCwd.replace(/\/+$/, "") || "/";

      const name =
        (hs.name && hs.name.trim()) ||
        whereName ||
        basename(normCwd) ||
        (machine ?? "local");

      // Match existing Space by herdrId first, then by (machine, cwd, name)
      const existing = this.state.spaces.find(
        (s) =>
          (s.herdrId && s.herdrId === hs.id && s.machine === machine) ||
          (s.machine === machine &&
            (s.cwd.replace(/\/+$/, "") || "/") === normCwd &&
            s.name === name),
      );
      if (existing) {
        let updated = false;
        if (existing.herdrId !== hs.id) {
          existing.herdrId = hs.id;
          updated = true;
        }
        if (!existing.herdrSynced) {
          existing.herdrSynced = true;
          updated = true;
        }
        if (hs.name?.trim() && existing.name !== hs.name.trim()) {
          existing.name = hs.name.trim();
          updated = true;
        }
        if (matchingLiveCwd && (existing.cwd.replace(/\/+$/, "") || "/") !== normCwd) {
          existing.cwd = normCwd;
          delete this.state.spaceStatus[existing.id];
          updated = true;
        }
        if (updated) added++;
        return;
      }

      const colorKey = machine ? `${machine}/${hs.id}` : hs.id;
      const spaceId = uid("sp");
      const sp: SpaceModel = {
        id: spaceId,
        herdrId: hs.id,
        herdrSynced: true,
        name,
        machine,
        cwd: normCwd,
        color: pickColor(payload.colors?.[colorKey]),
        lastActiveAt: Date.now(),
      };
      this.state.spaces.push(sp);
      added++;

      const tabs = hs.tabs ?? [];
      let createdViews = 0;
      for (let i = 0; i < tabs.length; i++) {
        const tab = tabs[i];
        const panes: Record<string, PaneModel> = {};
        const root = convertHerdrTree(tab.root, machine, normCwd, panes);
        if (!root && tabs.length > 1) continue;
        const viewId = uid("view");
        this.state.views.push({
          id: viewId,
          spaceId,
          name: tab.name?.trim() || (createdViews === 0 ? "Main" : `View ${createdViews + 1}`),
          root,
          panes,
          activePaneId: firstLeafId(root),
          explorerMode: createdViews === 0 ? "files" : null,
        });
        createdViews++;
      }
      if (createdViews === 0) {
        this.state.views.push(emptyView(spaceId));
      }
    };

    // 1. Import from local + remote Herdr docs via `hc connect` doc.get("herdr-app")
    const seenHerdrIdsByMachine = new Map<string, Set<string>>();
    if (payload.versions && "__local__" in payload.versions) {
      seenHerdrIdsByMachine.set("__local__", new Set((payload.local ?? []).map((s) => s.id)));
    }
    for (const hs of payload.local ?? []) importOneHerdrSpace(null, hs);
    for (const [mach, list] of Object.entries(payload.remotes ?? {})) {
      if (payload.versions && mach in payload.versions) {
        seenHerdrIdsByMachine.set(mach, new Set(list.map((s) => s.id)));
      }
      for (const hs of list) importOneHerdrSpace(mach, hs);
    }

    // Remove Spaces that were previously confirmed synced with Herdr if they were deleted in Herdr
    // (skipping any space with an in-flight local upsert, and always keeping >= 1 Space).
    // An empty list is a new or reset Herdr, not a user who deleted everything. A Space with a live
    // terminal in one of its Views stays too: the user works there.
    for (const [mach, ids] of seenHerdrIdsByMachine) if (ids.size === 0) seenHerdrIdsByMachine.delete(mach);
    const live = new Set(terminals.filter((t) => t.state === "live").map((t) => t.address));
    const inUse = (spaceId: string) =>
      this.state.views.some((v) => v.spaceId === spaceId && Object.values(v.panes).some((p) => p.type === "terminal" && p.address && live.has(p.address)));
    for (let i = this.state.spaces.length - 1; i >= 0; i--) {
      const sp = this.state.spaces[i];
      if (!sp.herdrId || !sp.herdrSynced || this.pendingHerdrIds.has(sp.herdrId) || this.state.spaces.length <= 1) {
        continue;
      }
      const mKey = sp.machine ?? "__local__";
      const liveSet = seenHerdrIdsByMachine.get(mKey);
      if (liveSet && !liveSet.has(sp.herdrId) && !this.hasUnsaved(sp.id) && !inUse(sp.id)) {
        if (sp.pinned) {
          // Pinned Spaces are persistent: re-create them in Herdr instead of dropping them.
          this.syncSpaceToHerdr("upsert", sp.machine, sp.herdrId, sp.name, sp.cwd, sp.id);
          continue;
        }
        const removedViewIds = new Set(this.state.views.filter((v) => v.spaceId === sp.id).map((v) => v.id));
        this.state.spaces.splice(i, 1);
        this.state.views = this.state.views.filter((v) => v.spaceId !== sp.id);
        this.state.mruViews = this.state.mruViews.filter((vid) => !removedViewIds.has(vid));
        delete this.state.spaceStatus[sp.id];
        added++;
      }
    }

    // 2. Also discover Spaces from live `hc ls` terminals' `where` labels (e.g. "local / 1", "notes / 1")
    const seenKeys = new Set(
      this.state.spaces.map((s) => `${s.machine ?? ""}::${s.name.toLowerCase()}`),
    );
    for (const t of terminals) {
      if (t.state !== "live" || !t.where || !t.cwd) continue;
      const wName = t.where.split("/")[0]?.trim();
      if (!wName) continue;
      const mach = machineOf(t.address);
      const normCwd = t.cwd.replace(/\/+$/, "") || "/";
      const key = `${mach ?? ""}::${wName.toLowerCase()}`;
      if (seenKeys.has(key)) continue;
      // If placeholder `sp_local` is still untouched and this is local "local", update its cwd in place!
      if (isFreshPlaceholder && mach === null && wName.toLowerCase() === "local") {
        this.state.spaces[0].cwd = normCwd;
        seenKeys.add(key);
        added++;
        continue;
      }
      seenKeys.add(key);
      const spaceId = uid("sp");
      this.state.spaces.push({
        id: spaceId,
        name: wName,
        machine: mach,
        cwd: normCwd,
        color: pickColor(undefined),
      });
      this.state.views.push(emptyView(spaceId));
      added++;
    }

    // Remove untouched `sp_local` placeholder if we imported real spaces with a different local space
    if (
      isFreshPlaceholder &&
      this.state.spaces.length > 1 &&
      this.state.spaces[0].id === "sp_local" &&
      (this.state.spaces[0].cwd === "~" || this.state.spaces[0].cwd === homeDir)
    ) {
      const removedPlaceholderViews = new Set(
        this.state.views.filter((v) => v.spaceId === "sp_local").map((v) => v.id),
      );
      this.state.spaces.shift();
      this.state.views = this.state.views.filter((v) => v.spaceId !== "sp_local");
      this.state.mruViews = this.state.mruViews.filter((vid) => !removedPlaceholderViews.has(vid));
      delete this.state.spaceStatus["sp_local"];
    }

    if (added > 0) {
      if (!this.state.spaces.some((s) => s.id === this.state.activeSpaceId)) {
        this.state.activeSpaceId = this.state.spaces[0].id;
      }
      const spViews = this.viewsInSpace(this.state.activeSpaceId);
      if (!this.state.views.some((v) => v.id === this.state.activeViewId) && spViews[0]) {
        this.state.activeViewId = spViews[0].id;
      }
      this.emit(true);
    } else {
      this.saveToDiskNow();
    }
    return added;
  }

  private persist() {
    const json = this.serializeState();
    try {
      localStorage.setItem(STORAGE_KEY, json);
    } catch {}
    if (this.diskTimer) window.clearTimeout(this.diskTimer);
    this.diskTimer = window.setTimeout(() => {
      this.diskTimer = null;
      api.workbenchSaveFile("state.json", this.serializeState()).catch(() => {});
    }, 150);
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** The active pane is always the tab in front. Every way to a pane goes through here. */
  private showActiveTabs() {
    for (const v of this.state.views) {
      const id = v.activePaneId;
      const leaf = findLeaf(v.root, id);
      // Zoom must not hide the active pane: the next key would close or change what nobody sees.
      if (id && leaf && v.zoomedPaneId && !leafPanes(leaf).includes(v.zoomedPaneId)) v.zoomedPaneId = null;
      if (!id || !leaf || leaf.paneId === id) continue;
      v.root = editLeaf(v.root, id, (l) => ({ ...l, paneId: id }));
      const p = v.panes[id];
      if (p && canFold(p)) p.folded = false; // the user wants to see it
      if (v.zoomedPaneId && leafPanes(leaf).includes(v.zoomedPaneId)) v.zoomedPaneId = id;
    }
  }

  private emit(save = true) {
    this.showActiveTabs();
    if (save) this.persist();
    for (const fn of this.listeners) fn();
  }

  setHcData(listed: HcTerminal[], machines: HcMachine[], forceEmit = false) {
    // hc leaves out the terminals of a machine it cannot reach. They still run there, so keep them.
    const down = new Set(
      machines.filter((m) => m.state !== "connected" && m.state !== "online").map((m) => m.name),
    );
    const known = new Set(listed.map((t) => t.address));
    const lost = this.state.terminals.filter(
      (t) => t.state === "live" && down.has(machineOf(t.address) ?? "") && !known.has(t.address),
    );
    const terminals = [...listed, ...lost.map((t) => ({ ...t, offline: true }))];
    let authChanged = false;
    for (const m of machines) {
      if ((m.state === "connected" || m.state === "online") && this.state.machineAuthUrls[m.name]) {
        delete this.state.machineAuthUrls[m.name];
        authChanged = true;
      }
    }
    const sig = JSON.stringify({ terminals, machines });
    if (!forceEmit && !authChanged && sig === this.lastHcSig) return;
    this.lastHcSig = sig;
    this.state.terminals = terminals;
    this.state.machines = machines;
    this.emit(false);
  }

  setMachineAuthUrl(machine: string, url: string | null) {
    const cur = this.state.machineAuthUrls[machine] ?? null;
    if (cur === url) return;
    if (url) {
      this.state.machineAuthUrls[machine] = url;
    } else {
      delete this.state.machineAuthUrls[machine];
    }
    this.emit(false);
  }

  ensureHomeDir(homeDir: string) {
    let changed = false;
    for (const sp of this.state.spaces) {
      if (!sp.machine && (!sp.cwd || sp.cwd === "~")) {
        sp.cwd = homeDir;
        changed = true;
      }
    }
    if (changed) this.emit(true);
  }

  activeSpace(): SpaceModel {
    return (
      this.state.spaces.find((s) => s.id === this.state.activeSpaceId) ?? this.state.spaces[0]
    );
  }

  viewsInSpace(spaceId: string): ViewModel[] {
    return this.state.views.filter((v) => v.spaceId === spaceId);
  }

  activeView(): ViewModel | null {
    const found = this.state.views.find((v) => v.id === this.state.activeViewId);
    if (found) return found;
    return this.viewsInSpace(this.state.activeSpaceId)[0] ?? null;
  }

  ensureActiveView(spaceId = this.state.activeSpaceId): ViewModel {
    const existing = this.viewsInSpace(spaceId);
    if (existing.length > 0) {
      const cur = this.state.views.find((v) => v.id === this.state.activeViewId && v.spaceId === spaceId);
      if (cur) return cur;
      this.state.activeViewId = existing[0].id;
      return existing[0];
    }
    return this.createView(spaceId, "Main");
  }

  matchSpaceForTerminal(term: HcTerminal): SpaceModel | null {
    const idx = term.address.indexOf("/");
    const host = idx > 0 ? term.address.slice(0, idx) : null;
    const rawCwd = (term.cwd ?? "").replace(/\/+$/, "");
    let best: SpaceModel | null = null;
    let bestLen = -1;
    for (const sp of this.state.spaces) {
      if (sp.machine !== host) continue;
      const root = sp.cwd.replace(/\/+$/, "");
      if (!root || root === "~") continue;
      if (rawCwd === root || rawCwd.startsWith(`${root}/`)) {
        if (root.length > bestLen) {
          best = sp;
          bestLen = root.length;
        }
      }
    }
    return best;
  }

  private touchMru(viewId: string) {
    this.state.mruViews = [viewId, ...this.state.mruViews.filter((id) => id !== viewId)].slice(0, 30);
  }

  // --- Spaces ---

  recordSpaceHistory(sp: { machine: string | null; cwd: string; name: string }, increment = 1) {
    const norm = sp.cwd.replace(/\/+$/, "") || "/";
    if (!norm || norm === "~" || norm === "/") return;
    const list = loadSpaceHistory();
    const now = Date.now();
    const idx = list.findIndex((e) => e.machine === sp.machine && e.cwd === norm);
    if (idx >= 0) {
      list[idx].count += increment;
      list[idx].lastUsedAt = now;
      if (sp.name.trim()) list[idx].name = sp.name.trim();
    } else {
      list.push({
        machine: sp.machine,
        cwd: norm,
        name: sp.name.trim() || basename(norm) || "space",
        count: Math.max(1, increment),
        lastUsedAt: now,
      });
    }
    list.sort((a, b) => frecencyScore(b, now) - frecencyScore(a, now));
    saveSpaceHistory(list);
  }

  getSpaceHistory(): SpaceHistoryEntry[] {
    const now = Date.now();
    return loadSpaceHistory().sort((a, b) => frecencyScore(b, now) - frecencyScore(a, now));
  }

  forgetSpaceHistory(machine: string | null, cwd: string) {
    const norm = cwd.replace(/\/+$/, "") || "/";
    const next = loadSpaceHistory().filter((e) => !(e.machine === machine && e.cwd === norm));
    saveSpaceHistory(next);
  }

  selectSpace(spaceId: string) {
    const sp = this.state.spaces.find((s) => s.id === spaceId);
    if (!sp) return;
    if (sp.hidden) sp.hidden = false;
    delete sp.archivedAt;
    sp.lastActiveAt = Date.now();
    this.recordSpaceHistory(sp, 1);
    this.state.activeSpaceId = spaceId;
    const spaceViews = this.viewsInSpace(spaceId);
    if (spaceViews.length === 0) {
      this.createView(spaceId, "Main");
      return;
    }
    const last = this.state.mruViews.find((id) => spaceViews.some((v) => v.id === id));
    this.state.activeViewId = last ?? spaceViews[0].id;
    this.touchMru(this.state.activeViewId);
    this.emit();
  }

  liveSpaceIds(): Set<string> {
    const liveAddrs = new Set(
      this.state.terminals.filter((t) => t.state === "live").map((t) => t.address),
    );
    const ids = new Set<string>();
    for (const v of this.state.views) {
      if (ids.has(v.spaceId)) continue;
      for (const p of Object.values(v.panes)) {
        if (p.type === "terminal" && p.address && liveAddrs.has(p.address)) {
          ids.add(v.spaceId);
          break;
        }
      }
    }
    for (const t of this.state.terminals) {
      if (t.state !== "live") continue;
      const matched = this.matchSpaceForTerminal(t);
      if (matched) ids.add(matched.id);
    }
    return ids;
  }

  spacesForHost(host: string | null): SpaceModel[] {
    return rankSpacesInGroup(this.state.spaces.filter((sp) => sp.machine === host && !sp.hidden && !sp.memory));
  }

  orderedSpaces(includeHidden = false): SpaceModel[] {
    const out: SpaceModel[] = [];
    const hostOrder: Array<string | null> = [null];
    const seen = new Set<string | null>([null]);
    for (const m of this.state.machines) {
      if (!seen.has(m.name)) {
        seen.add(m.name);
        hostOrder.push(m.name);
      }
    }
    for (const sp of this.state.spaces) {
      if (!seen.has(sp.machine)) {
        seen.add(sp.machine);
        hostOrder.push(sp.machine);
      }
    }
    for (const host of hostOrder) {
      const visible = this.state.spaces.filter((sp) => sp.machine === host && !sp.hidden);
      out.push(...rankSpacesInGroup(visible));
      if (includeHidden) {
        out.push(...this.state.spaces.filter((sp) => sp.machine === host && sp.hidden));
      }
    }
    return out;
  }

  /**
   * Removes memory-folder Spaces that are not the current memory Space, e.g. one an older
   * version created on another machine. Returns how many were removed.
   */
  removeStaleMemorySpaces(machine: string | null, dir: string): number {
    const norm = (p: string) => p.replace(/\/+$/, "") || "/";
    const stale = this.state.spaces.filter(
      (s) => norm(s.cwd) === norm(dir) && !(s.memory && s.machine === machine) && !this.hasUnsaved(s.id),
    );
    for (const s of stale) this.removeSpace(s.id);
    return stale.length;
  }

  /** Opens the shared memory Space (one at most), creating it on first use. Pinned so it is never archived. */
  openMemorySpace(machine: string | null, dir: string): SpaceModel {
    const sp = this.addSpace("memory", machine, dir); // reuses an existing Space on the same folder
    for (const other of this.state.spaces) if (other !== sp) delete other.memory;
    sp.memory = true;
    sp.pinned = true;
    this.selectSpace(sp.id);
    this.emit(true);
    return sp;
  }

  setSpacePinned(spaceId: string, pinned: boolean): boolean {
    const sp = this.state.spaces.find((s) => s.id === spaceId);
    if (!sp) return false;
    let changed = false;
    if (pinned) {
      if (!sp.pinned) {
        sp.pinned = true;
        changed = true;
      }
      if (sp.hidden) {
        sp.hidden = false;
        delete sp.archivedAt;
        sp.lastActiveAt = Date.now();
        changed = true;
      }
    } else if (sp.pinned) {
      delete sp.pinned;
      changed = true;
    }
    if (changed) this.emit(true);
    return changed;
  }

  setSpaceHidden(spaceId: string, hidden: boolean): boolean {
    const sp = this.state.spaces.find((s) => s.id === spaceId);
    if (!sp) return false;
    if (hidden) {
      const visible = this.orderedSpaces(false);
      if (visible.length <= 1 && visible[0]?.id === spaceId) return false;
      delete sp.pinned;
      sp.hidden = true;
      sp.archivedAt = Date.now();
      if (this.state.activeSpaceId === spaceId) {
        const idx = visible.findIndex((s) => s.id === spaceId);
        const fallback = visible[idx + 1] ?? visible[idx - 1] ?? visible.find((s) => s.id !== spaceId);
        if (fallback) {
          this.selectSpace(fallback.id);
          return true;
        }
      }
      this.emit(true);
      return true;
    }
    if (!sp.hidden) return false;
    sp.hidden = false;
    delete sp.archivedAt;
    sp.lastActiveAt = Date.now();
    this.emit(true);
    return true;
  }

  applySpaceLifecycle(
    opts: { archiveAfterDays: number; purgeArchivedAfterDays: number },
    now = Date.now(),
  ): SpaceLifecycleResult {
    const liveIds = this.liveSpaceIds();
    let touchedLive = false;
    for (const sp of this.state.spaces) {
      if (liveIds.has(sp.id) && (sp.lastActiveAt ?? 0) < now) {
        sp.lastActiveAt = now;
        touchedLive = true;
      }
    }

    const archived: SpaceModel[] = [];
    if (opts.archiveAfterDays > 0) {
      const cutoff = now - opts.archiveAfterDays * 86_400_000;
      let visibleCount = this.state.spaces.filter((s) => !s.hidden).length;
      for (const sp of this.state.spaces) {
        if (
          !sp.hidden &&
          !sp.pinned &&
          sp.id !== this.state.activeSpaceId &&
          !liveIds.has(sp.id) &&
          visibleCount > 1 &&
          (sp.lastActiveAt ?? now) <= cutoff
        ) {
          sp.hidden = true;
          sp.archivedAt = now;
          visibleCount--;
          archived.push(sp);
        }
      }
    }

    const removed: SpaceModel[] = [];
    if (opts.purgeArchivedAfterDays > 0) {
      const purgeCutoff = now - opts.purgeArchivedAfterDays * 86_400_000;
      const victims = this.state.spaces.filter(
        (sp) =>
          Boolean(sp.hidden) &&
          !sp.pinned &&
          sp.id !== this.state.activeSpaceId &&
          !liveIds.has(sp.id) &&
          !this.hasUnsaved(sp.id) &&
          (sp.archivedAt ?? now) <= purgeCutoff,
      );
      for (const v of victims) {
        if (this.state.spaces.length <= 1) break;
        this.removeSpace(v.id);
        removed.push(v);
      }
    }

    if (archived.length > 0 && removed.length === 0) {
      this.emit(true);
    } else if (touchedLive && removed.length === 0) {
      this.persist();
    }
    return { archived, removed };
  }

  clearArchivedSpaces(): SpaceModel[] {
    const liveIds = this.liveSpaceIds();
    const victims = this.state.spaces.filter(
      (sp) =>
        Boolean(sp.hidden) &&
        !sp.pinned &&
        sp.id !== this.state.activeSpaceId &&
        !liveIds.has(sp.id) &&
        !this.hasUnsaved(sp.id),
    );
    const removed: SpaceModel[] = [];
    for (const v of victims) {
      if (this.state.spaces.length <= 1) break;
      this.removeSpace(v.id);
      removed.push(v);
    }
    return removed;
  }

  selectSpaceByIndex(oneBased: number) {
    const sp = this.orderedSpaces()[oneBased - 1];
    if (sp) this.selectSpace(sp.id);
  }

  stepSpace(delta: number) {
    const ordered = this.orderedSpaces();
    if (ordered.length < 2) return;
    const idx = ordered.findIndex((s) => s.id === this.state.activeSpaceId);
    const base = idx >= 0 ? idx : 0;
    const next = ordered[(base + delta + ordered.length) % ordered.length];
    if (next) this.selectSpace(next.id);
  }

  moveSpace(spaceId: string, targetSpaceId: string, position: "before" | "after"): boolean {
    if (spaceId === targetSpaceId) return false;
    const srcIdx = this.state.spaces.findIndex((s) => s.id === spaceId);
    const dstIdx = this.state.spaces.findIndex((s) => s.id === targetSpaceId);
    if (srcIdx < 0 || dstIdx < 0) return false;
    const target = this.state.spaces[dstIdx];
    // Spaces stay within their own machine group (local or a specific remote host)
    if (this.state.spaces[srcIdx].machine !== target.machine) return false;

    const targetPinned = target.pinned ? true : undefined;
    const [moved] = this.state.spaces.splice(srcIdx, 1);
    moved.pinned = targetPinned;
    const newDstIdx = this.state.spaces.findIndex((s) => s.id === targetSpaceId);
    const insertAt = position === "after" ? newDstIdx + 1 : newDstIdx;
    this.state.spaces.splice(insertAt, 0, moved);
    this.emit(true);
    return true;
  }

  addSpace(name: string, machine: string | null, cwd: string, color?: string): SpaceModel {
    const norm = cwd.replace(/\/+$/, "") || "/";
    const existing = this.state.spaces.find(
      (s) => s.machine === machine && (s.cwd.replace(/\/+$/, "") || "/") === norm,
    );
    if (existing) {
      this.selectSpace(existing.id);
      return existing;
    }
    return this.insertSpace(name, machine, norm, color);
  }

  private insertSpace(name: string, machine: string | null, norm: string, color?: string): SpaceModel {
    const sp: SpaceModel = {
      id: uid("sp"),
      herdrId: makeHerdrSpaceId(),
      name: name.trim() || "space",
      machine,
      cwd: norm,
      color: color || nextSpaceColor(this.state.spaces),
      lastActiveAt: Date.now(),
    };
    this.state.spaces.push(sp);
    this.recordSpaceHistory(sp, 2);
    this.state.activeSpaceId = sp.id;
    const v: ViewModel = emptyView(sp.id);
    this.state.views.push(v);
    this.state.activeViewId = v.id;
    this.touchMru(v.id);
    this.emit();
    this.syncSpaceToHerdr("upsert", sp.machine, sp.herdrId!, sp.name, sp.cwd, sp.id);
    return sp;
  }

  /** A new Space in the home folder. Unlike `addSpace` it never reuses one, so its name is unique: Herdr matches by name. */
  addHomeSpace(machine: string | null, homeDir: string): SpaceModel {
    const names = new Set(this.state.spaces.filter((s) => s.machine === machine).map((s) => s.name));
    let name = "space";
    for (let n = 2; names.has(name); n++) name = `space ${n}`;
    return this.insertSpace(name, machine, machine ? "~" : homeDir);
  }

  // Promote an existing View (with all its live panes/PTYs intact!) into a new or matching Space.
  promoteViewToSpace(viewId: string, name: string, machine: string | null, cwd: string): SpaceModel | null {
    const view = this.state.views.find((v) => v.id === viewId);
    if (!view) return null;
    const oldSpaceId = view.spaceId;
    const norm = cwd.replace(/\/+$/, "") || "/";

    let targetSpace = this.state.spaces.find(
      (s) => s.machine === machine && (s.cwd.replace(/\/+$/, "") || "/") === norm,
    );
    const createdNew = !targetSpace;
    if (!targetSpace) {
      targetSpace = {
        id: uid("sp"),
        herdrId: makeHerdrSpaceId(),
        name: name.trim() || "space",
        machine,
        cwd: norm,
        color: nextSpaceColor(this.state.spaces),
        lastActiveAt: Date.now(),
      };
      this.state.spaces.push(targetSpace);
      this.syncSpaceToHerdr(
        "upsert",
        targetSpace.machine,
        targetSpace.herdrId!,
        targetSpace.name,
        targetSpace.cwd,
        targetSpace.id,
      );
    } else {
      targetSpace.hidden = false;
      delete targetSpace.archivedAt;
      targetSpace.lastActiveAt = Date.now();
    }

    // Move this view into targetSpace (keep all mounted DOM panes & PTYs alive!)
    view.spaceId = targetSpace.id;
    if (createdNew && /^View \d+$/.test(view.name)) {
      view.name = "Main";
    }
    if (!view.explorerMode) {
      view.explorerMode = "files";
    }
    // Update terminal pane titles/cwd inside the promoted view so they reflect the new Space
    for (const p of Object.values(view.panes)) {
      if (p.type === "terminal" && !p.isAgent) {
        p.title = targetSpace.name;
        p.cwd = norm;
      }
    }

    // Ensure oldSpace still has at least one view
    if (oldSpaceId !== targetSpace.id && this.viewsInSpace(oldSpaceId).length === 0) {
      this.state.views.push(emptyView(oldSpaceId));
    }

    this.state.activeSpaceId = targetSpace.id;
    this.state.activeViewId = view.id;
    this.touchMru(view.id);
    this.emit();
    return targetSpace;
  }

  renameSpace(spaceId: string, name: string) {
    const sp = this.state.spaces.find((s) => s.id === spaceId);
    if (!sp || !name.trim()) return;
    sp.name = name.trim();
    if (!sp.herdrId) sp.herdrId = makeHerdrSpaceId();
    this.emit();
    this.syncSpaceToHerdr("upsert", sp.machine, sp.herdrId, sp.name, sp.cwd, sp.id);
  }

  /** The name after a move to `cwd`. A name that the user chose stays; "space" or the old folder's name does not. */
  nameInFolder(sp: SpaceModel, cwd: string): string {
    const own = !/^space( \d+)?$/.test(sp.name) && sp.name !== basename(sp.cwd);
    return own ? sp.name : basename(cwd) || sp.name;
  }

  updateSpaceRoot(spaceId: string, machine: string | null, cwd: string, name?: string) {
    const sp = this.state.spaces.find((s) => s.id === spaceId);
    if (!sp) return;
    const oldMachine = sp.machine;
    const oldHerdrId = sp.herdrId;
    sp.machine = machine;
    sp.cwd = cwd.replace(/\/+$/, "") || "/";
    sp.name = name?.trim() || sp.name;
    if (!sp.herdrId) sp.herdrId = makeHerdrSpaceId();
    delete this.state.spaceStatus[spaceId];
    this.emit();
    if (oldHerdrId && oldMachine !== sp.machine) {
      this.syncSpaceToHerdr("delete", oldMachine, oldHerdrId, sp.name, sp.cwd);
    }
    this.syncSpaceToHerdr("upsert", sp.machine, sp.herdrId, sp.name, sp.cwd, sp.id);
  }

  /** Document ids open in a Space, or in one View or pane. */
  docIds(where: { spaceId?: string; viewId?: string; paneId?: string }): string[] {
    return this.state.views
      .filter((v) => (!where.spaceId || v.spaceId === where.spaceId) && (!where.viewId || v.id === where.viewId))
      .flatMap((v) => Object.values(v.panes))
      .filter((p) => !where.paneId || p.id === where.paneId)
      .flatMap((p) => (p.type === "docs" ? p.docs.map((d) => d.id) : []));
  }

  /** The open files at `path` or inside it. */
  docsUnder(machine: string | null, path: string): string[] {
    return this.docsAt(machine, path).map((d) => d.id);
  }

  private docsAt(machine: string | null, path: string): DocItem[] {
    const dir = path.endsWith("/") ? path : `${path}/`;
    return this.state.views
      .flatMap((v) => Object.values(v.panes))
      .flatMap((p) => (p.type === "docs" ? p.docs : []))
      .filter((d) => (d.machine ?? null) === (machine ?? null) && (d.path === path || d.path.startsWith(dir)));
  }

  /** A file or folder has a new name: its tabs show it there. A new id makes the pane build a new viewer. */
  renameDocs(machine: string | null, from: string, to: string) {
    const moved = this.docsAt(machine, from).filter((d) => !d.rev); // a commit keeps the old name
    if (moved.length === 0) return;
    for (const d of moved) {
      const [oldName, oldId] = [basename(d.path), d.id];
      d.path = to + d.path.slice(from.length);
      d.title = d.title.replace(oldName, basename(d.path));
      if (d.relPath && d.cwd) d.relPath = d.path.slice(d.cwd.replace(/\/+$/, "").length + 1);
      d.line = undefined;
      d.id = uid("doc");
      for (const v of this.state.views)
        for (const p of Object.values(v.panes)) if (p.type === "docs" && p.activeDocId === oldId) p.activeDocId = d.id;
    }
    this.emit();
  }

  /** Automatic clean-up must not remove a Space whose editors hold unsaved text. */
  private hasUnsaved(spaceId: string): boolean {
    return unsavedDocs(this.docIds({ spaceId })).length > 0;
  }

  removeSpace(spaceId: string) {
    if (this.state.spaces.length <= 1) return;
    const removed = this.state.spaces.find((s) => s.id === spaceId);
    const removedViewIds = new Set(this.state.views.filter((v) => v.spaceId === spaceId).map((v) => v.id));
    this.state.spaces = this.state.spaces.filter((s) => s.id !== spaceId);
    this.state.views = this.state.views.filter((v) => v.spaceId !== spaceId);
    this.state.mruViews = this.state.mruViews.filter((vid) => !removedViewIds.has(vid));
    delete this.state.spaceStatus[spaceId];
    if (this.state.activeSpaceId === spaceId) {
      this.selectSpace(this.state.spaces[0].id);
    } else {
      this.emit();
    }
    if (removed) {
      // Preserve removed Space in history so it can be re-pinned in 1 click from New Space!
      this.recordSpaceHistory(removed, 1);
    }
    if (removed?.herdrId) {
      this.syncSpaceToHerdr("delete", removed.machine, removed.herdrId, removed.name, removed.cwd);
    }
  }

  setSpaceStatus(spaceId: string, status: RepoStatus) {
    if (!this.state.spaces.some((s) => s.id === spaceId)) return;
    const prev = this.state.spaceStatus[spaceId];
    if (prev && JSON.stringify(prev) === JSON.stringify(status)) return;
    this.state.spaceStatus[spaceId] = status;
    this.emit(false);
    window.dispatchEvent(new Event(REPO_CHANGED));
  }

  // --- Views ---

  createView(spaceId = this.state.activeSpaceId, name?: string): ViewModel {
    const count = this.viewsInSpace(spaceId).length;
    const v: ViewModel = {
      id: uid("view"),
      spaceId,
      name: name?.trim() || `View ${count + 1}`,
      root: null,
      panes: {},
      activePaneId: null,
      explorerMode: count === 0 ? "files" : null,
    };
    this.state.views.push(v);
    this.state.activeSpaceId = spaceId;
    this.state.activeViewId = v.id;
    this.touchMru(v.id);
    this.emit();
    return v;
  }

  selectView(viewId: string) {
    const v = this.state.views.find((x) => x.id === viewId);
    if (!v) return;
    this.state.activeSpaceId = v.spaceId;
    this.state.activeViewId = v.id;
    this.touchMru(v.id);
    this.emit();
  }

  renameView(viewId: string, name: string) {
    const v = this.state.views.find((x) => x.id === viewId);
    if (!v || !name.trim()) return;
    v.name = name.trim();
    this.emit();
  }

  /** Moves a View to another Space and goes there. Its terminals and open files stay as they are. */
  moveViewToSpace(viewId: string, spaceId: string) {
    const view = this.state.views.find((v) => v.id === viewId);
    const to = this.state.spaces.find((s) => s.id === spaceId);
    if (!view || !to || view.spaceId === spaceId) return;
    view.spaceId = spaceId;
    to.lastActiveAt = Date.now();
    this.selectView(viewId);
  }

  /**
   * Puts everything of one View into another one, at an edge of it, and goes there. The layout of both stays.
   * Files open again in the new place, so the caller asks about unsaved text first.
   */
  mergeViews(fromId: string, toId: string, zone: SnapZone = "outer-right") {
    const from = this.state.views.find((v) => v.id === fromId);
    const to = this.state.views.find((v) => v.id === toId);
    if (!from || !to || from === to) return;
    // New ids: what is mounted for the old ones belongs to the old View.
    const ids = new Map(Object.keys(from.panes).map((id) => [id, uid("pane")]));
    for (const [old, id] of ids) {
      const p = from.panes[old];
      if (p.type !== "docs") {
        to.panes[id] = { ...p, id };
        continue;
      }
      const docs = p.docs.map((d) => ({ ...d, id: uid("doc") }));
      const front = p.docs.findIndex((d) => d.id === p.activeDocId);
      to.panes[id] = { ...p, id, docs, activeDocId: docs[front]?.id ?? docs[0]?.id ?? null };
    }
    const copy = (n: LayoutNode): LayoutNode =>
      n.kind === "split"
        ? { ...n, id: uid("sp"), a: copy(n.a), b: copy(n.b) }
        : { ...n, paneId: ids.get(n.paneId)!, ...(n.tabs ? { tabs: n.tabs.map((t) => ids.get(t)!) } : {}) };
    const moved = from.root && copy(from.root);
    const before = /left|top/.test(zone);
    if (!to.root || !moved) to.root ??= moved;
    else if (to.scrolling) {
      const cols = [layoutColumns(to.root), layoutColumns(moved)];
      to.root = buildEqualLine((before ? cols.reverse() : cols).flat(), "row");
    } else {
      const dir = /left|right/.test(zone) ? "row" : "col";
      const [a, b] = before ? [moved, to.root] : [to.root, moved];
      const n = countAxisTracks(a, dir);
      const ratio = Math.min(0.85, Math.max(0.15, n / (n + countAxisTracks(b, dir))));
      to.root = { kind: "split", id: uid("sp"), dir, ratio, a, b };
    }
    const active = (from.activePaneId && ids.get(from.activePaneId)) || to.activePaneId;
    if (active) this.showPane(to, active);
    else this.selectView(toId);
    this.closeView(fromId);
  }

  /** Moves one terminal to another View, or to a View of its own in a Space. The terminal itself goes on. */
  moveTerminal(viewId: string, paneId: string, to: { viewId: string } | { spaceId: string }) {
    const view = this.state.views.find((v) => v.id === viewId);
    const pane = view?.panes[paneId];
    if (!view || pane?.type !== "terminal") return;
    const other = "viewId" in to ? this.state.views.find((v) => v.id === to.viewId) : undefined;
    if ("viewId" in to ? !other || other === view : !this.state.spaces.some((s) => s.id === to.spaceId)) return;
    const helpers = Object.values(view.panes).filter((p) => isHelpersPane(p) && p.props.parent === pane.address);
    const alone = Object.keys(view.panes).length === 1 + helpers.length;
    if (alone && "spaceId" in to) return this.moveViewToSpace(viewId, to.spaceId);
    for (const p of [...helpers, pane]) this.removePane(view, p.id);
    // A new id: what is mounted for the old one belongs to the old View. The started agents open again there.
    const id = uid("pane");
    const next = other ?? this.createView((to as { spaceId: string }).spaceId);
    next.panes[id] = { ...pane, id, folded: false, helpersSeen: undefined };
    const place = next.scrolling && next.activePaneId ? { paneId: next.activePaneId, dir: "row" as const } : findLargestLeaf(next.root);
    insertPane(next, place?.paneId ?? null, id, place?.dir ?? "row");
    this.showPane(next, id);
    if (alone) this.closeView(viewId); // nothing is left in it
  }

  closeView(viewId: string) {
    const idx = this.state.views.findIndex((v) => v.id === viewId);
    if (idx < 0) return;
    const removed = this.state.views[idx];
    this.state.views.splice(idx, 1);
    this.state.mruViews = this.state.mruViews.filter((id) => id !== viewId);
    if (this.state.activeViewId === viewId) {
      const same = this.viewsInSpace(removed.spaceId);
      if (same.length > 0) {
        const next = this.state.mruViews.find((id) => same.some((v) => v.id === id)) ?? same[0].id;
        this.state.activeViewId = next;
        this.touchMru(next);
      } else {
        this.createView(removed.spaceId, "Main");
        return;
      }
    }
    this.emit();
  }

  /** Ctrl+Tab: the Views of this Space, the one used last first. The order stays until `endRecentViews`. */
  private recentCycle: string[] | null = null;

  stepRecentView(delta: number) {
    const here = this.viewsInSpace(this.state.activeSpaceId).map((v) => v.id);
    const now = this.state.activeViewId;
    if (!now) return;
    if (!this.recentCycle?.includes(now)) this.recentCycle = [...new Set([now, ...this.state.mruViews, ...here])];
    this.recentCycle = this.recentCycle.filter((id) => here.includes(id));
    const n = this.recentCycle.length;
    if (n < 2) return;
    this.state.activeViewId = this.recentCycle[(this.recentCycle.indexOf(now) + delta + n) % n];
    this.emit();
  }

  /** The key was released: the View in front is now the one used last. */
  endRecentViews() {
    if (!this.recentCycle) return;
    this.recentCycle = null;
    if (this.state.activeViewId) this.touchMru(this.state.activeViewId);
    this.emit();
  }

  stepView(delta: number) {
    const list = this.viewsInSpace(this.state.activeSpaceId);
    if (list.length < 2) return;
    const idx = list.findIndex((v) => v.id === this.state.activeViewId);
    const next = list[(idx + delta + list.length) % list.length];
    if (next) this.selectView(next.id);
  }

  selectViewByIndex(oneBased: number) {
    const list = this.viewsInSpace(this.state.activeSpaceId);
    const v = list[oneBased - 1];
    if (v) this.selectView(v.id);
  }

  toggleExplorer(mode: Exclude<ExplorerMode, null>) {
    const v = this.ensureActiveView();
    v.explorerMode = v.explorerMode === mode ? null : mode;
    this.emit();
  }

  closeExplorer() {
    const v = this.activeView();
    if (!v || !v.explorerMode) return;
    v.explorerMode = null;
    this.emit();
  }

  toggleSidebar() {
    this.state.sidebarCollapsed = !this.state.sidebarCollapsed;
    this.emit();
  }

  // --- Panes & 2D Tiling inside Views ---

  focusPane(viewId: string, paneId: string) {
    const v = this.state.views.find((x) => x.id === viewId);
    if (!v || !v.panes[paneId]) return;
    if (v.activePaneId === paneId && this.state.activeViewId === viewId) return;
    v.activePaneId = paneId;
    this.state.activeSpaceId = v.spaceId;
    this.state.activeViewId = v.id;
    this.touchMru(v.id);
    this.emit();
  }

  setSplitRatio(viewId: string, splitId: string, ratio: number, save = false) {
    const v = this.state.views.find((x) => x.id === viewId);
    if (!v) return;
    v.root = updateSplitRatio(v.root, splitId, ratio);
    this.emit(save);
  }

  /** Sets the width of the scrolling column that contains `paneId`. */
  setColumnWidth(viewId: string, paneId: string, width: number) {
    const v = this.state.views.find((x) => x.id === viewId);
    const col = layoutColumns(v?.root ?? null).map((c) => collectPaneIds(c)).find((ids) => ids.includes(paneId));
    if (!v || !col) return;
    const kept = Object.entries(v.columnWidths ?? {}).filter(([id]) => v.panes[id] && !col.includes(id));
    v.columnWidths = { ...Object.fromEntries(kept), [col[0]]: Math.min(1, Math.max(0.2, width)) };
    this.emit();
  }

  // Open or focus a terminal/agent pane inside a Space's view.
  openTerminalPane(
    opts: {
      spaceId?: string;
      title: string;
      address: string | null;
      machine: string | null;
      cwd: string | null;
      isAgent: boolean;
      agent?: string | null;
      program?: { argv: string[]; view?: boolean };
      dir?: "row" | "col";
      targetPaneId?: string | null;
      /** As a tab of the target pane. */
      asTab?: boolean;
      forceNewView?: boolean;
    },
  ) {
    // Deduplicate across all views by hc address
    if (opts.address) {
      for (const v of this.state.views) {
        const hit = Object.values(v.panes).find(
          (p) => p.type === "terminal" && p.address === opts.address,
        );
        if (hit) {
          v.activePaneId = hit.id;
          this.selectView(v.id);
          return;
        }
      }
      if (this.showHelper(opts.address)) return;
    }

    const spaceId = opts.spaceId ?? this.state.activeSpaceId;
    const view = opts.forceNewView
      ? this.createView(spaceId, opts.title)
      : this.ensureActiveView(spaceId);

    const paneId = uid("pane");
    const pane: PaneModel = {
      id: paneId,
      type: "terminal",
      title: opts.title,
      address: opts.address,
      machine: opts.machine,
      cwd: opts.cwd,
      isAgent: opts.isAgent,
      agent: opts.agent ?? null,
      ...(opts.program ? { program: opts.program } : {}),
    };
    view.panes[paneId] = pane;

    if (opts.asTab && opts.targetPaneId && findLeaf(view.root, opts.targetPaneId)) {
      this.showPane(view, this.joinTabs(view, paneId, opts.targetPaneId));
      return;
    }

    const existingIds = Object.keys(view.panes).filter((id) => id !== paneId);
    // Smart balanced grid tiling:
    // If no explicit split direction/target was requested, split the largest existing terminal
    // (or largest pane if none) along its longer axis so 2/3/4/6 terminals form a clean grid
    // instead of squished nested slivers.
    let targetId = opts.targetPaneId ?? view.activePaneId;
    let dir: "row" | "col" = opts.dir ?? "row";
    if (!opts.dir && !opts.targetPaneId && existingIds.length >= 1 && !view.scrolling) {
      const hasTerms = existingIds.some((id) => view.panes[id]?.type === "terminal");
      const pick = findLargestLeaf(
        view.root,
        hasTerms ? (id) => view.panes[id]?.type === "terminal" : undefined,
      );
      if (pick) {
        targetId = pick.paneId;
        dir = pick.dir;
      }
    }

    if (targetId && !view.panes[targetId]) {
      targetId = firstLeafId(view.root);
    }
    insertPane(view, targetId, paneId, dir);
    this.showPane(view, paneId);
  }

  private showPane(view: ViewModel, paneId: string) {
    view.zoomedPaneId = null;
    view.activePaneId = paneId;
    this.state.activeSpaceId = view.spaceId;
    this.state.activeViewId = view.id;
    this.touchMru(view.id);
    this.emit();
  }

  // Open a file/PDF/diff/image inside the active View's Document Group pane (creating one on the left if needed).
  // Matches VS Code: preview=true (single click) reuses the italic preview tab; preview=false (double click) pins it.
  openDoc(
    doc: Omit<DocItem, "id">,
    opts: {
      spaceId?: string;
      splitNewPane?: boolean;
      targetPaneId?: string | null;
      dir?: "row" | "col";
      preview?: boolean;
    } = {},
  ) {
    const spaceId = opts.spaceId ?? this.state.activeSpaceId;
    const view = this.ensureActiveView(spaceId);
    const isPreview = Boolean(opts.preview) && !opts.splitNewPane;

    // Find an existing docs pane unless explicitly requesting a split new docs pane
    let docsPane = !opts.splitNewPane
      ? (Object.values(view.panes).find((p): p is Extract<PaneModel, { type: "docs" }> =>
          p.type === "docs" && p.id === view.activePaneId,
        ) ??
        Object.values(view.panes).find((p): p is Extract<PaneModel, { type: "docs" }> => p.type === "docs"))
      : undefined;

    if (!docsPane) {
      const paneId = uid("pane");
      docsPane = { id: paneId, type: "docs", docs: [], activeDocId: null };
      view.panes[paneId] = docsPane;
      // Place a new Document pane on the LEFT of existing terminal panes (ratio 0.56) unless splitting explicitly
      if (opts.splitNewPane) {
        insertPane(view, opts.targetPaneId ?? view.activePaneId, paneId, opts.dir ?? "row");
      } else if (view.scrolling) {
        insertPane(view, view.activePaneId, paneId, "row");
      } else {
        view.root = insertSplit(view.root, firstLeafId(view.root), makeLeaf([paneId], paneId), "row", "before", 0.56);
      }
      view.zoomedPaneId = null;
    }

    // Deduplicate same file + kind + rev inside this docs pane
    const existing = docsPane.docs.find((d) => sameDoc(d, doc));
    if (existing) {
      if (doc.line) existing.line = doc.line;
      if (!isPreview) existing.preview = false;
      docsPane.activeDocId = existing.id;
    } else {
      const fullDoc: DocItem = { ...doc, id: uid("doc"), preview: isPreview };
      if (isPreview) {
        const prevIdx = docsPane.docs.findIndex((d) => d.preview);
        if (prevIdx >= 0) {
          docsPane.docs[prevIdx] = fullDoc;
        } else {
          docsPane.docs.push(fullDoc);
        }
      } else {
        docsPane.docs.push(fullDoc);
      }
      docsPane.activeDocId = fullDoc.id;
    }

    if (view.zoomedPaneId && view.zoomedPaneId !== docsPane.id) {
      view.zoomedPaneId = null;
    }
    view.activePaneId = docsPane.id;
    this.state.activeSpaceId = view.spaceId;
    this.state.activeViewId = view.id;
    this.touchMru(view.id);
    this.emit();
  }

  pinDoc(viewId: string, paneId: string, docId: string) {
    const v = this.state.views.find((x) => x.id === viewId);
    const p = v?.panes[paneId];
    if (!v || !p || p.type !== "docs") return;
    const d = p.docs.find((x) => x.id === docId);
    if (!d || !d.preview) return;
    d.preview = false;
    this.emit();
  }

  selectDoc(viewId: string, paneId: string, docId: string) {
    const v = this.state.views.find((x) => x.id === viewId);
    const p = v?.panes[paneId];
    if (!v || !p || p.type !== "docs") return;
    if (!p.docs.some((d) => d.id === docId)) return;
    p.activeDocId = docId;
    v.activePaneId = paneId;
    this.emit();
  }

  closeDoc(viewId: string, paneId: string, docId: string) {
    const v = this.state.views.find((x) => x.id === viewId);
    const p = v?.panes[paneId];
    if (!v || !p || p.type !== "docs") return;
    const idx = p.docs.findIndex((d) => d.id === docId);
    if (idx < 0) return;
    if (p.docs.length === 1) {
      this.rememberClosed(viewId, paneId);
      this.closePane(viewId, paneId);
      return;
    }
    p.docs.splice(idx, 1);
    if (p.activeDocId === docId) {
      p.activeDocId = p.docs[Math.min(idx, p.docs.length - 1)].id;
    }
    this.emit();
  }

  /** Adds a pane that has no place to the tabs of another. Files join the files there. Returns the pane that has it now. */
  private joinTabs(v: ViewModel, paneId: string, targetId: string): string {
    const pane = v.panes[paneId];
    const files = leafPanes(findLeaf(v.root, targetId)!).map((id) => v.panes[id]).find((p) => p?.type === "docs");
    if (pane.type === "docs" && files?.type === "docs") {
      files.docs.push(...pane.docs);
      files.activeDocId = pane.activeDocId;
      delete v.panes[paneId];
      return files.id;
    }
    v.root = editLeaf(v.root, targetId, (leaf) => makeLeaf([...leafPanes(leaf), paneId], paneId));
    return paneId;
  }

  /**
   * Moves a tab: next to a pane, to an edge of the View, or (`tab`) into the tabs of another pane. A file
   * and a terminal keep their ids, so the editor with unsaved text and the connection move along.
   */
  moveTab(viewId: string, tab: TabRef, targetId: string | null, zone: SnapZone) {
    const v = this.state.views.find((x) => x.id === viewId);
    const p = v?.panes[tab.paneId];
    const from = findLeaf(v?.root ?? null, tab.paneId);
    const to = targetId ? findLeaf(v?.root ?? null, targetId) : undefined;
    if (!v || !p || !from || (targetId && !to)) return;
    const doc = p.type === "docs" ? p.docs.find((d) => d.id === tab.docId) : undefined;
    const helper = isHelpersPane(p) ? this.state.terminals.find((t) => t.address === tab.address) : undefined;
    if ((p.type === "docs" && !doc) || (isHelpersPane(p) && !helper)) return;
    // A file among others, or a started agent, leaves its pane; anything else is a pane that moves.
    const part = Boolean(helper) || (p.type === "docs" && p.docs.length > 1);
    const alone = !part && !from.tabs;
    const join = zone === "tab";
    if (zone === "swap" || (join && (!to || to === from))) return;
    if (alone && (to === from || from === v.root)) return;
    if (v.scrolling && (zone === "outer-top" || zone === "outer-bottom")) return;

    let id = p.id;
    if (doc) doc.preview = false;
    if (doc && part && p.type === "docs") {
      const at = p.docs.indexOf(doc);
      p.docs.splice(at, 1);
      if (p.activeDocId === doc.id) p.activeDocId = p.docs[Math.min(at, p.docs.length - 1)].id;
      id = uid("pane");
      v.panes[id] = { id, type: "docs", docs: [doc], activeDocId: doc.id };
    } else if (helper) {
      id = uid("pane");
      v.panes[id] = {
        id,
        type: "terminal",
        title: helper.name || helper.address,
        address: helper.address,
        machine: machineOf(helper.address),
        cwd: helper.cwd ?? null,
        isAgent: true,
        agent: helper.agent ?? null,
      };
    } else {
      v.root = removeTab(v.root, p.id);
    }
    const moved = v.panes[id];
    if (canFold(moved)) moved.folded = false;
    const target = to === from ? (part ? p.id : leafPanes(from).find((x) => x !== p.id)!) : targetId;
    if (join) id = this.joinTabs(v, id, target!);
    else this.placeLeaf(v, makeLeaf([id], id), target, zone);
    this.showPane(v, id);
  }

  /** Folds a terminal pane, or the pane of started agents, down to its title bar, or opens it again. */
  togglePaneFold(viewId: string, paneId: string) {
    const view = this.state.views.find((x) => x.id === viewId);
    const pane = view?.panes[paneId];
    if (!view || !pane || !canFold(pane)) return;
    pane.folded = !pane.folded;
    // A View of title bars only would be an empty area: folding the last open pane opens another one.
    const all = visiblePanes(view);
    if (pane.folded && all.every((p) => canFold(p) && p.folded)) {
      const other = all.find((p) => p.id !== paneId);
      if (other && canFold(other)) other.folded = false;
      else pane.folded = false; // the only pane
    }
    // The keyboard goes back to the agent that started them.
    if (pane.folded && isHelpersPane(pane) && view.activePaneId === paneId) {
      view.activePaneId = Object.values(view.panes).find((p) => p.type === "terminal" && p.address === pane.props.parent)?.id ?? paneId;
    }
    this.emit();
  }

  toggleZoomPane(viewId?: string) {
    const v = viewId ? this.state.views.find((x) => x.id === viewId) : this.activeView();
    if (!v || !v.activePaneId) return;
    if (collectLeaves(v.root).length <= 1) {
      v.zoomedPaneId = null;
    } else {
      v.zoomedPaneId = v.zoomedPaneId === v.activePaneId ? null : v.activePaneId;
    }
    this.emit();
  }

  swapPanes(viewId: string, idA: string, idB: string) {
    const v = this.state.views.find((x) => x.id === viewId);
    const [a, b] = [findLeaf(v?.root ?? null, idA), findLeaf(v?.root ?? null, idB)];
    if (!v || !a || !b || a === b) return;
    v.root = swapLeaves(v.root, a, b);
    this.emit();
  }

  /** Moves a pane with all its tabs: to an edge of a pane or of the View, into the tabs of a pane, or swaps the two. */
  movePane(viewId: string, sourceId: string, targetId: string | null, zone: SnapZone) {
    const v = this.state.views.find((x) => x.id === viewId);
    const from = findLeaf(v?.root ?? null, sourceId);
    const to = targetId ? findLeaf(v?.root ?? null, targetId) : undefined;
    if (!v || !from || from === v.root || to === from) return;
    if (!to && !zone.startsWith("outer-")) return;
    // A pane above or below all columns would end the strip.
    if (v.scrolling && (zone === "outer-top" || zone === "outer-bottom")) return;

    let front = from.paneId;
    if (zone === "swap") {
      v.root = swapLeaves(v.root, from, to!);
    } else {
      v.root = removeLeaf(v.root, sourceId);
      if (zone === "tab") {
        for (const id of leafPanes(from)) {
          const now = this.joinTabs(v, id, to!.paneId);
          if (id === from.paneId) front = now;
        }
      } else {
        this.placeLeaf(v, from, targetId, zone);
      }
    }
    this.showPane(v, front);
  }

  /** Puts a place that is not in the layout at an edge of a pane or of the whole View. */
  private placeLeaf(v: ViewModel, leaf: LayoutLeaf, targetId: string | null, zone: SnapZone) {
    const dir = /left|right/.test(zone) ? "row" : "col";
    const side = /left|top/.test(zone) ? "before" : "after";
    if (!zone.startsWith("outer-") || !v.root) {
      insertPane(v, targetId, leaf, dir, side);
      return;
    }
    const tracks = countAxisTracks(v.root, dir);
    const ratio = side === "before" ? 1 / (tracks + 1) : tracks / (tracks + 1);
    v.root = {
      kind: "split",
      id: uid("sp"),
      dir,
      ratio: Math.min(0.85, Math.max(0.15, ratio)),
      a: side === "before" ? leaf : v.root,
      b: side === "before" ? v.root : leaf,
    };
  }

  // Snap all panes in a View into a crisp balanced grid preset without losing any live PTY or document.
  applyGridLayout(viewId: string, preset: GridLayoutPreset) {
    const v = this.state.views.find((x) => x.id === viewId);
    if (!v) return;
    const old = v.root;
    const leafOf = (paneId: string) => findLeaf(old, paneId)!;
    if (preset === "scroll") {
      v.scrolling = !v.scrolling;
      v.zoomedPaneId = null;
      // Rows would be one single column, so every pane gets its own.
      if (v.scrolling && v.root?.kind === "split" && v.root.dir === "col") {
        v.root = buildEqualLine(
          collectLeafIds(v.root).map(leafOf),
          "row",
        );
      }
      this.emit();
      return;
    }
    const wasScrolling = Boolean(v.scrolling);
    if (preset === "equalize") v.columnWidths = undefined;
    else v.scrolling = false;
    const ids = collectLeafIds(v.root).filter((id) => Boolean(v.panes[id]));
    if (ids.length <= 1) {
      if (wasScrolling) this.emit();
      return;
    }

    v.zoomedPaneId = null;

    if (preset === "equalize") {
      v.root = equalizeTree(v.root);
      this.emit();
      return;
    }

    if (preset === "cols") {
      v.root = buildEqualLine(
        ids.map(leafOf),
        "row",
      );
      this.emit();
      return;
    }

    if (preset === "rows") {
      v.root = buildEqualLine(
        ids.map(leafOf),
        "col",
      );
      this.emit();
      return;
    }

    if (preset === "main-stack") {
      // Prefer a Docs pane or the currently focused pane as the main left column.
      const primaryId =
        ids.find((id) => v.panes[id]?.type === "docs") ??
        (v.activePaneId && ids.includes(v.activePaneId) ? v.activePaneId : ids[0]);
      const rest = ids.filter((id) => id !== primaryId);
      const stack = buildEqualLine(
        rest.map(leafOf),
        "col",
      )!;
      v.root = {
        kind: "split",
        id: uid("sp"),
        dir: "row",
        ratio: 0.55,
        a: leafOf(primaryId),
        b: stack,
      };
      this.emit();
      return;
    }

    // "grid": balanced 2D grid (2 -> 2 cols, 3 -> 3 cols, 4 -> 2x2, 5 -> 3+2, 6 -> 3x2, 7..9 -> 3x3, ...)
    const n = ids.length;
    const cols = n <= 3 ? n : Math.ceil(Math.sqrt(n));
    const rows = Math.ceil(n / cols);
    const rowNodes: LayoutNode[] = [];
    let cursor = 0;
    for (let r = 0; r < rows; r++) {
      const remaining = n - cursor;
      const rowsLeft = rows - r;
      const countInRow = Math.ceil(remaining / rowsLeft);
      const slice = ids.slice(cursor, cursor + countInRow);
      cursor += countInRow;
      const rowNode = buildEqualLine(
        slice.map(leafOf),
        "row",
      );
      if (rowNode) rowNodes.push(rowNode);
    }
    v.root = buildEqualLine(rowNodes, "col");
    this.emit();
  }

  openCustomPane(
    pluginType: string,
    title: string,
    props: Record<string, unknown> = {},
    opts: {
      spaceId?: string;
      dir?: "row" | "col";
      ratio?: number;
      dedupeKey?: string;
      toggle?: boolean;
      /** As a tab of the active pane. */
      asTab?: boolean;
    } = {},
  ) {
    const spaceId = opts.spaceId ?? this.state.activeSpaceId;
    const view = this.ensureActiveView(spaceId);

    if (opts.dedupeKey) {
      const existing = Object.values(view.panes).find(
        (p) => p.type === "custom" && p.props._dedupe === opts.dedupeKey,
      );
      if (existing) {
        if (opts.toggle) {
          this.closePane(view.id, existing.id);
          return;
        }
        view.activePaneId = existing.id;
        this.selectView(view.id);
        return;
      }
    }

    const paneId = uid("pane");
    const pane: PaneModel = {
      id: paneId,
      type: "custom",
      pluginType,
      title,
      props: opts.dedupeKey ? { ...props, _dedupe: opts.dedupeKey } : { ...props },
    };
    view.panes[paneId] = pane;
    const at = view.activePaneId;
    if (opts.asTab && at && findLeaf(view.root, at)) {
      this.showPane(view, this.joinTabs(view, paneId, at));
      return;
    }
    insertPane(
      view,
      view.activePaneId ?? firstLeafId(view.root),
      paneId,
      opts.dir ?? "row",
      "after",
      opts.ratio ?? 0.72,
    );
    this.showPane(view, paneId);
  }

  // --- Agents that an agent started: one pane with tabs below it (panes/helpers.ts) ---

  /**
   * Opens the pane, folded, when an agent started a new one, and closes it after the last one ended. The
   * focus and the visible View stay as they are.
   */
  syncHelperPanes() {
    const { terminals, views, machines } = this.state;
    const reachable = (address: string) => {
      const m = machineOf(address);
      return !m || machines.some((x) => x.name === m && (x.state === "connected" || x.state === "online"));
    };
    const panes = views.flatMap((v) => Object.values(v.panes).map((p) => ({ v, p })));
    let changed = false;
    for (const { v, p } of panes) {
      if (p.type !== "terminal" || !p.address) continue;
      const parent = terminals.find((t) => t.address === p.address);
      if (!parent || parent.state !== "live" || !isAgentTerminal(parent)) continue;
      const now = helpersOf(p.address, terminals, views).map((t) => t.address);
      if (!now.some((a) => !p.helpersSeen?.includes(a))) continue;
      p.helpersSeen = now;
      changed = true;
      if (!panes.some((x) => isHelpersPane(x.p) && x.p.props.parent === p.address)) this.insertHelpersPane(v, p.id, p.address, true);
    }
    if (changed) this.emit();
    for (const { v, p } of panes) {
      if (!isHelpersPane(p)) continue;
      const parent = String(p.props.parent);
      if (!reachable(parent) || helpersOf(parent, terminals, views).length > 0) continue;
      const parentPane = Object.values(v.panes).find((x) => x.type === "terminal" && x.address === parent);
      if (parentPane && v.activePaneId === p.id) v.activePaneId = parentPane.id;
      this.closePane(v.id, p.id);
    }
  }

  private insertHelpersPane(view: ViewModel, belowPaneId: string, parent: string, fold = false): string {
    const id = uid("pane");
    const folded = fold && visiblePanes(view).some((p) => !canFold(p) || !p.folded); // not title bars only
    view.panes[id] = { id, type: "custom", pluginType: HELPERS_PANE, title: "Agents", props: { parent }, folded };
    insertPane(view, belowPaneId, id, "col", "after", 0.6);
    return id;
  }

  /** Opens the pane again that the user closed. */
  openHelpersPane(viewId: string, belowPaneId: string) {
    const view = this.state.views.find((v) => v.id === viewId);
    const p = view?.panes[belowPaneId];
    if (view && p?.type === "terminal" && p.address) this.showPane(view, this.insertHelpersPane(view, belowPaneId, p.address));
  }

  selectHelper(viewId: string, paneId: string, address: string) {
    const v = this.state.views.find((x) => x.id === viewId);
    const p = v?.panes[paneId];
    if (!v || !p || !isHelpersPane(p)) return;
    p.props.active = address;
    p.folded = false;
    v.activePaneId = paneId;
    this.emit();
  }

  /** Goes to the tab of this agent. False when no helpers pane has it. */
  showHelper(address: string): boolean {
    for (const v of this.state.views) {
      for (const p of Object.values(v.panes)) {
        if (!isHelpersPane(p)) continue;
        if (!helpersOf(String(p.props.parent), this.state.terminals, this.state.views).some((t) => t.address === address)) continue;
        this.selectHelper(v.id, p.id, address);
        if (v.zoomedPaneId !== p.id) v.zoomedPaneId = null;
        this.selectView(v.id);
        return true;
      }
    }
    return false;
  }

  closeCustomPanesByPlugin(pluginType: string) {
    let changed = false;
    for (const v of this.state.views) {
      const toClose = Object.values(v.panes)
        .filter((p) => p.type === "custom" && p.pluginType === pluginType)
        .map((p) => p.id);
      for (const pid of toClose) {
        this.removePane(v, pid);
        changed = true;
      }
    }
    if (changed) this.emit();
  }

  private removePane(v: ViewModel, paneId: string) {
    // On a strip, go on with the pane before the closed one instead of jumping to the far left.
    const ids = collectLeafIds(v.root);
    const before = v.scrolling ? ids[ids.indexOf(paneId) - 1] : undefined;
    const mate = leafPanes(findLeaf(v.root, paneId) ?? makeLeaf([paneId], paneId)).find((id) => id !== paneId);
    const closed = v.panes[paneId];
    const wasFront = findLeaf(v.root, paneId)?.paneId === paneId;
    delete v.panes[paneId];
    v.root = removeTab(v.root, paneId);
    const next = mate && findLeaf(v.root, mate)?.paneId; // the tab that is in front now
    const shown = next && v.panes[next];
    if (wasFront && shown && canFold(shown)) shown.folded = canFold(closed) && closed.folded; // the place stays as it was
    if (v.zoomedPaneId === paneId) v.zoomedPaneId = next ?? null;
    if (v.activePaneId === paneId) v.activePaneId = next ?? before ?? firstLeafId(v.root);
    if (mate && v.columnWidths?.[paneId] !== undefined) v.columnWidths[mate] ??= v.columnWidths[paneId];
  }

  closePane(viewId: string, paneId: string) {
    const v = this.state.views.find((x) => x.id === viewId);
    if (!v || !v.panes[paneId]) return;
    this.removePane(v, paneId);
    // A View without panes has no use: close it too, unless it is the only View of its Space.
    if (!v.root && this.viewsInSpace(v.spaceId).length > 1) {
      this.closeView(viewId);
      return;
    }
    this.emit();
  }

  // --- Undo close ---

  /**
   * Call before the user closes a pane, or a View (`paneId` null). `stopped` gives the folder of each shell
   * that ends with it: such a pane comes back without an address and needs a new shell.
   */
  rememberClosed(viewId: string, paneId: string | null = null, stopped: Record<string, string> = {}) {
    const index = this.state.views.findIndex((v) => v.id === viewId);
    const live = this.state.views[index];
    if (!live?.root || (paneId && !live.panes[paneId])) return;
    const view = structuredClone(live);
    for (const [id, cwd] of Object.entries(stopped)) {
      const p = view.panes[id];
      if (p?.type !== "terminal") continue;
      p.address = null;
      p.cwd = cwd;
    }
    this.pushClosed({ view, index, paneId });
  }

  pushClosed(item: ClosedItem) {
    this.closed = [...this.closed, item].slice(-MAX_CLOSED);
  }

  /** Takes the last closed item whose Space still exists. */
  takeClosed(): ClosedItem | null {
    for (let item = this.closed.pop(); item; item = this.closed.pop()) {
      const spaceId = item.view.spaceId;
      if (this.state.spaces.some((s) => s.id === spaceId)) return item;
    }
    return null;
  }

  /** Puts a closed pane or View back in its old place. A terminal that is open again elsewhere stays there. */
  restoreClosed({ view: old, index, paneId }: ClosedItem) {
    const open = new Map<string, { viewId: string; paneId: string }>();
    for (const v of this.state.views) {
      for (const p of Object.values(v.panes)) {
        if (p.type === "terminal" && p.address) open.set(p.address, { viewId: v.id, paneId: p.id });
      }
    }
    const openAgain = (id: string) => {
      const p = old.panes[id];
      return p.type === "terminal" && p.address ? open.get(p.address) : undefined;
    };
    const wanted = paneId ? [paneId] : collectPaneIds(old.root);
    const back = wanted.filter((id) => !openAgain(id));
    if (back.length === 0) {
      const at = openAgain(wanted[0])!;
      this.focusPane(at.viewId, at.paneId);
      return;
    }

    const live = this.state.views.find((v) => v.id === old.id);
    if (paneId && live) {
      live.panes[paneId] = old.panes[paneId];
      // The same split as before, unless the layout changed meanwhile.
      const place = findLeaf(old.root, paneId);
      const mate = place && leafPanes(place).find((id) => id !== paneId && findLeaf(live.root, id));
      if (place && mate) {
        // Back among its tabs, in the same order.
        live.root = editLeaf(live.root, mate, (leaf) => {
          const panes = leafPanes(leaf).slice();
          panes.splice(leafPanes(place).indexOf(paneId), 0, paneId);
          return makeLeaf(panes, paneId);
        });
      } else if (JSON.stringify(removeTab(old.root, paneId)) === JSON.stringify(live.root)) {
        live.root = old.root;
        if (old.columnWidths) live.columnWidths = { ...old.columnWidths, ...live.columnWidths };
      } else {
        insertPane(live, live.activePaneId, paneId, "row");
      }
      this.showPane(live, paneId);
      return;
    }

    let root = old.root;
    for (const id of collectPaneIds(old.root)) if (!back.includes(id)) root = removeTab(root, id);
    const panes = Object.fromEntries(back.map((id) => [id, old.panes[id]]));
    const view: ViewModel = { ...old, id: live ? uid("view") : old.id, root, panes };
    // Closing the only View of a Space left an empty one in its place.
    const inSpace = this.viewsInSpace(view.spaceId);
    if (inSpace.length === 1 && !inSpace[0].root) {
      this.state.views = this.state.views.filter((v) => v !== inSpace[0]);
      this.state.mruViews = this.state.mruViews.filter((id) => id !== inSpace[0].id);
    }
    this.state.views.splice(index, 0, view);
    this.showPane(view, view.activePaneId && panes[view.activePaneId] ? view.activePaneId : back[0]);
  }
}

export const store = new Store();

import { beforeEach, describe, expect, it, vi } from "vitest";

// Mock Tauri IPC before importing store/api
const invokeMock = vi.fn(async (..._args: unknown[]) => ({}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

import { api, type HerdrSpacesPayload } from "../api";
import { collectLeafIds, columnWidths, layoutColumns, rankSpacesInGroup, store } from "../store";
import { attachEditorAddons, registerEditorAddon } from "../panes/editor_addons";
import { applyFileIconTheme, FILE_ICON_THEMES } from "../theme";
import { createScrollStrip, revealOffset } from "../ui/scroll_strip";
import { scoreFileCandidate, scoreNamedItem, WEAK_MAX, wordPrefixMatch } from "../ui/quick_open";
import { isGlobalShortcut, smartNavigate, closeDocTabOnKey } from "../ui/shortcuts";
import { classifyViewAgentStage, cleanAgentTitle } from "../ui/sidebar";

function makeHerdrPayload(
  spaces: Array<{ id: string; name: string; folder: string; machine?: string | null }>,
): HerdrSpacesPayload {
  const local = spaces.filter((s) => !s.machine);
  const remotes: Record<string, Array<{ id: string; name: string; folder: string; tabs: [] }>> = {};
  const versions: Record<string, number> = { local: 1 };
  for (const s of spaces) {
    if (s.machine) {
      remotes[s.machine] ??= [];
      remotes[s.machine].push({ id: s.id, name: s.name, folder: s.folder, tabs: [] });
      versions[s.machine] = 1;
    }
  }
  return {
    local: local.map((s) => ({ id: s.id, name: s.name, folder: s.folder, tabs: [] })),
    remotes,
    colors: {},
    versions,
  };
}

describe("Store state, layout invariants & Herdr sync race protection", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue({});
    // Keep a single clean baseline space before each test
    const first = store.state.spaces[0];
    for (const sp of [...store.state.spaces]) {
      if (sp.id !== first.id) store.removeSpace(sp.id);
    }
    store.updateSpaceRoot(first.id, null, "/home/test", "local");
  });

  it("does NOT delete or revert a newly added Space when a stale Herdr poll lands before sync finishes", async () => {
    let resolveSync!: (id: string) => void;
    const syncSpy = vi.spyOn(api, "hcHerdrSyncSpace").mockImplementation(
      () => new Promise<string>((r) => {
        resolveSync = r;
      }),
    );

    const created = store.addSpace("new-proj", null, "/home/test/new-proj");
    expect(store.state.spaces.some((s) => s.id === created.id)).toBe(true);

    // Stale poll returns only an older space — must NOT delete the in-flight Space!
    store.importFromHerdr(
      makeHerdrPayload([{ id: "herdr-old", name: "old", folder: "/home/test/old" }]),
      [],
      "/home/test",
    );
    expect(store.state.spaces.some((s) => s.id === created.id)).toBe(true);

    resolveSync(created.herdrId!);
    await Promise.resolve();
    syncSpy.mockRestore();
  });

  it("does NOT resurrect a deleted Herdr Space during the deletion grace window", () => {
    const syncSpy = vi.spyOn(api, "hcHerdrSyncSpace").mockResolvedValue("herdr-1");

    store.importFromHerdr(
      makeHerdrPayload([
        { id: "herdr-1", name: "alpha", folder: "/home/test/alpha" },
        { id: "herdr-2", name: "beta", folder: "/home/test/beta" },
      ]),
      [],
      "/home/test",
    );
    const alpha = store.state.spaces.find((s) => s.herdrId === "herdr-1")!;
    expect(alpha).toBeDefined();

    // User deletes alpha locally
    store.removeSpace(alpha.id);
    expect(store.state.spaces.some((s) => s.herdrId === "herdr-1")).toBe(false);

    // Stale background poll still contains herdr-1 — must NOT resurrect it!
    store.importFromHerdr(
      makeHerdrPayload([
        { id: "herdr-1", name: "alpha", folder: "/home/test/alpha" },
        { id: "herdr-2", name: "beta", folder: "/home/test/beta" },
      ]),
      [],
      "/home/test",
    );
    expect(store.state.spaces.some((s) => s.herdrId === "herdr-1")).toBe(false);
    expect(store.state.spaces.some((s) => s.herdrId === "herdr-2")).toBe(true);

    syncSpy.mockRestore();
  });

  it("keeps a pinned Space when Herdr drops it, and re-creates it in Herdr", () => {
    const syncSpy = vi.spyOn(api, "hcHerdrSyncSpace").mockResolvedValue("ok");
    const both = makeHerdrPayload([
      { id: "herdr-p", name: "kept", folder: "/home/test/kept", machine: "box" },
      { id: "herdr-u", name: "gone", folder: "/home/test/gone", machine: "box" },
    ]);
    store.importFromHerdr(both, [], "/home/test");
    const kept = store.state.spaces.find((s) => s.herdrId === "herdr-p")!;
    store.setSpacePinned(kept.id, true);
    syncSpy.mockClear();

    // Herdr on "box" now lists neither Space.
    const empty = makeHerdrPayload([{ id: "herdr-x", name: "other", folder: "/home/test/other", machine: "box" }]);
    store.importFromHerdr(empty, [], "/home/test");

    expect(store.state.spaces.some((s) => s.herdrId === "herdr-p")).toBe(true);
    expect(store.state.spaces.some((s) => s.herdrId === "herdr-u")).toBe(false);
    expect(syncSpy).toHaveBeenCalledWith(
      expect.objectContaining({ action: "upsert", herdrId: "herdr-p", machine: "box" }),
    );
    syncSpy.mockRestore();
  });

  it("removeSpace cleans up views, mruViews, and spaceStatus with zero dangling references", () => {
    const syncSpy = vi.spyOn(api, "hcHerdrSyncSpace").mockResolvedValue("ok");
    const sp = store.addSpace("ephemeral", null, "/tmp/ephemeral");
    store.setSpaceStatus(sp.id, { branch: "main", ahead: 1, behind: 0, is_jj: false, files: [] });
    const v2 = store.createView(sp.id, "Extra");
    store.selectView(v2.id);

    expect(store.state.views.filter((v) => v.spaceId === sp.id).length).toBeGreaterThanOrEqual(2);
    expect(store.state.spaceStatus[sp.id]).toBeDefined();

    store.removeSpace(sp.id);

    expect(store.state.spaces.some((s) => s.id === sp.id)).toBe(false);
    expect(store.state.views.some((v) => v.spaceId === sp.id)).toBe(false);
    expect(store.state.spaceStatus[sp.id]).toBeUndefined();
    const validViewIds = new Set(store.state.views.map((v) => v.id));
    expect(store.state.mruViews.every((id) => validViewIds.has(id))).toBe(true);
    expect(store.state.spaces.some((s) => s.id === store.state.activeSpaceId)).toBe(true);
    syncSpy.mockRestore();
  });

  it("setSpaceStatus ignores unknown space IDs and skips no-op emissions", () => {
    const listener = vi.fn();
    const unsub = store.subscribe(listener);
    const sp = store.activeSpace();

    // Unknown space must not pollute spaceStatus
    store.setSpaceStatus("nonexistent_space", { branch: "main", ahead: 0, behind: 0, is_jj: false, files: [] });
    expect(store.state.spaceStatus["nonexistent_space"]).toBeUndefined();
    expect(listener).not.toHaveBeenCalled();

    // Identical status twice emits only once
    const info = { branch: "feat/tests", ahead: 1, behind: 0, is_jj: false, files: [] };
    store.setSpaceStatus(sp.id, info);
    store.setSpaceStatus(sp.id, { ...info });
    expect(listener).toHaveBeenCalledTimes(1);

    unsub();
  });

  it("BSP pane split, grid layout, and close keep panes and layout tree strictly in sync", () => {
    const sp = store.activeSpace();
    const view = store.createView(sp.id, "GridTest");
    store.selectView(view.id);

    for (let i = 1; i <= 4; i++) {
      store.openTerminalPane({
        spaceId: sp.id,
        title: `Term ${i}`,
        address: `local/${i}`,
        machine: null,
        cwd: "/tmp",
        isAgent: false,
      });
    }

    const active = store.activeView()!;
    const paneIds = Object.keys(active.panes);
    expect(paneIds.length).toBe(4);

    // Apply all three grid presets and verify every pane stays reachable
    for (const preset of ["grid", "main-stack", "equalize"] as const) {
      store.applyGridLayout(active.id, preset);
      const cur = store.state.views.find((v) => v.id === active.id)!;
      expect(Object.keys(cur.panes).length).toBe(4);
      expect(cur.root).not.toBeNull();
    }

    // Close all panes one by one: the layout ends cleanly, and the empty View closes with its last pane.
    for (const pid of paneIds.slice(0, -1)) {
      store.closePane(active.id, pid);
    }
    const before = store.state.views.find((v) => v.id === active.id)!;
    expect(Object.keys(before.panes)).toEqual(paneIds.slice(-1));
    store.closePane(active.id, paneIds[paneIds.length - 1]);
    expect(store.state.views.some((v) => v.id === active.id)).toBe(false);
  });

  it("scrolling columns: new panes become columns and other columns keep their width", () => {
    const sp = store.addSpace("strip", null, "/strip");
    store.selectSpace(sp.id);
    const open = (n: string, dir?: "row" | "col") => {
      store.openTerminalPane({ spaceId: sp.id, title: n, address: `strip/${n}`, machine: null, cwd: "/strip", isAgent: false, dir });
      return store.activeView()!.activePaneId!;
    };
    const a = open("a");
    const view = store.activeView()!;
    const cols = () => layoutColumns(view.root).map((c) => collectLeafIds(c));
    const b = open("b", "col");
    store.applyGridLayout(view.id, "scroll");
    expect(cols()).toEqual([[a], [b]]); // rows become columns

    store.setColumnWidth(view.id, a, 0.3);
    store.focusPane(view.id, a);
    const c = open("c"); // right of the active column, not at the end
    expect(cols()).toEqual([[a], [c], [b]]);
    expect(columnWidths(view)).toEqual([0.3, 0.5, 0.5]);

    const d = open("d", "col"); // stacked in the column of c
    expect(cols()).toEqual([[a], [c, d], [b]]);
    store.setColumnWidth(view.id, d, 0.8);
    const e = open("e", "row"); // beside d means beside its whole column
    expect(cols()).toEqual([[a], [c, d], [e], [b]]);
    expect(columnWidths(view)).toEqual([0.3, 0.8, 0.5, 0.5]);

    store.closePane(view.id, e);
    expect(view.activePaneId).toBe(d);
    store.movePane(view.id, d, b, "right");
    expect(cols()).toEqual([[a], [c], [b], [d]]);
    const before = JSON.stringify(view.root);
    store.movePane(view.id, d, null, "outer-top"); // would end the strip
    expect(JSON.stringify(view.root)).toBe(before);

    store.applyGridLayout(view.id, "equalize");
    expect(columnWidths(view)).toEqual([0.5, 0.5, 0.5, 0.5]);
    store.applyGridLayout(view.id, "grid");
    expect(view.scrolling).toBe(false);
    expect(collectLeafIds(view.root).sort()).toEqual([a, b, c, d].sort());
    store.removeSpace(sp.id);
  });

  it("scroll strip leaves unchanged columns in place and scrolls as little as needed", () => {
    expect(revealOffset(0, 1000, 500, 500)).toBe(0);
    expect(revealOffset(0, 1000, 1000, 500)).toBe(500);
    expect(revealOffset(700, 1000, 500, 500)).toBe(500);
    expect(revealOffset(0, 1000, 600, 1200)).toBe(600);

    const strip = createScrollStrip({ showGhost: vi.fn(), hideGhost: vi.fn() });
    const build = vi.fn(() => document.createElement("div"));
    const col = (key: string, width = 0.5) => ({ key, width, paneIds: [key], build, onWidth: vi.fn(), title: key, active: key === "a", onSelect: vi.fn() });
    strip.sync([col("a"), col("b")], vi.fn());
    const [a, b] = [...strip.el.children];
    const moved = vi.spyOn(strip.el, "insertBefore");
    const park = vi.fn();
    expect(strip.sync([col("a"), col("new"), col("b")], park)).toBe(true);
    expect(strip.el.children[0]).toBe(a);
    expect(strip.el.children[2]).toBe(b);
    expect(moved).toHaveBeenCalledTimes(1); // only the new column was inserted
    expect(build).toHaveBeenCalledTimes(3);
    expect(park).not.toHaveBeenCalled();
    expect(strip.sync([col("a"), col("new"), col("b")], park)).toBe(false);
    strip.sync([col("a"), col("b")], park);
    expect(park).toHaveBeenCalledTimes(1);
    expect(strip.holds("new")).toBe(false);
    const boxes = [...strip.map.querySelectorAll<HTMLButtonElement>(".scroll-map-col")];
    expect(boxes.map((b) => [b.title, b.classList.contains("active")])).toEqual([["a", true], ["b", false]]);
    strip.dispose();
  });

  it("tracks Space frecency history across open/remove and allows forgetting entries", () => {
    const syncSpy = vi.spyOn(api, "hcHerdrSyncSpace").mockResolvedValue("ok");
    const a = store.addSpace("proj-a", null, "/work/proj-a");
    const b = store.addSpace("proj-b", "devbox", "/work/proj-b");
    store.selectSpace(b.id);
    store.selectSpace(b.id);
    store.removeSpace(a.id);

    const hist = store.getSpaceHistory();
    expect(hist.some((h) => h.cwd === "/work/proj-a" && h.machine === null)).toBe(true);
    expect(hist.some((h) => h.cwd === "/work/proj-b" && h.machine === "devbox" && h.count >= 4)).toBe(true);
    // proj-b was used more frequently -> ranks ahead of proj-a
    const idxA = hist.findIndex((h) => h.cwd === "/work/proj-a");
    const idxB = hist.findIndex((h) => h.cwd === "/work/proj-b");
    expect(idxB).toBeLessThan(idxA);

    store.forgetSpaceHistory(null, "/work/proj-a");
    expect(store.getSpaceHistory().some((h) => h.cwd === "/work/proj-a")).toBe(false);
    store.removeSpace(b.id);
    store.forgetSpaceHistory("devbox", "/work/proj-b");
    syncSpy.mockRestore();
  });

  it("smartNavigate moves across adjacent panes first, then Views (left/right) and Spaces (up/down)", () => {
    const syncSpy = vi.spyOn(api, "hcHerdrSyncSpace").mockResolvedValue("ok");
    const remoteSp = store.addSpace("remote-proj", "box1", "/srv/remote-proj");
    const localSp = store.addSpace("local-proj", null, "/tmp/local-proj");
    store.selectSpace(localSp.id);

    const v1 = store.activeView()!;
    const v2 = store.createView(localSp.id, "Second");
    store.selectView(v1.id);

    store.openTerminalPane({
      spaceId: localSp.id,
      title: "Left",
      address: "local/left",
      machine: null,
      cwd: "/tmp/local-proj",
      isAgent: false,
    });
    store.openTerminalPane({
      spaceId: localSp.id,
      title: "Right",
      address: "local/right",
      machine: null,
      cwd: "/tmp/local-proj",
      isAgent: false,
    });

    const paneIds = Object.keys(store.activeView()!.panes);
    const [pLeft, pRight] = paneIds;
    store.focusPane(v1.id, pLeft);

    const layer = document.createElement("div");
    layer.className = "view-layer active";
    const mkFrame = (id: string, left: number, right: number) => {
      const el = document.createElement("div");
      el.dataset.paneId = id;
      el.getBoundingClientRect = () =>
        ({ left, right, top: 0, bottom: 400, width: right - left, height: 400, x: left, y: 0, toJSON: () => ({}) }) as DOMRect;
      return el;
    };
    layer.append(mkFrame(pLeft, 0, 400), mkFrame(pRight, 404, 804));
    document.body.appendChild(layer);

    try {
      // 1. Inside a split view: right moves to the adjacent pane first
      smartNavigate("right");
      expect(store.activeView()!.id).toBe(v1.id);
      expect(store.activeView()!.activePaneId).toBe(pRight);

      // 2. At the right edge: right steps to the next View
      smartNavigate("right");
      expect(store.activeView()!.id).toBe(v2.id);

      // 3. Single-pane / edge left: steps back to v1
      layer.innerHTML = "";
      smartNavigate("left");
      expect(store.activeView()!.id).toBe(v1.id);

      // 4. Down at bottom edge steps to next Space in visual sidebar order (local -> remote)
      const ordered = store.orderedSpaces();
      const idxLocal = ordered.findIndex((s) => s.id === localSp.id);
      const idxRemote = ordered.findIndex((s) => s.id === remoteSp.id);
      expect(idxLocal).toBeLessThan(idxRemote);

      const expectedDown = ordered[(idxLocal + 1) % ordered.length];
      smartNavigate("down");
      expect(store.activeSpace().id).toBe(expectedDown.id);

      smartNavigate("up");
      expect(store.activeSpace().id).toBe(localSp.id);
    } finally {
      layer.remove();
      store.removeSpace(localSp.id);
      store.removeSpace(remoteSp.id);
      syncSpy.mockRestore();
    }
  });

  it("scoreFileCandidate understands type intent, acronyms, paths, and context boosts", () => {
    // 1. "paper pdf" ranks actual PDFs (including build/paper.pdf) above .tex or pdf-named .ts files
    const pdfInBuild = scoreFileCandidate("paper pdf", "build/paper.pdf");
    const texPaper = scoreFileCandidate("paper pdf", "docs/paper/main.tex");
    const pdfHelperTs = scoreFileCandidate("paper pdf", "src/paper_pdf_helper.ts");
    expect(pdfInBuild).toBeGreaterThan(pdfHelperTs);
    expect(texPaper).toBe(-1);

    // 2. "kern cuda" matches kernel.cu via CUDA intent even without "cuda" in filename
    const cudaKernel = scoreFileCandidate("kern cuda", "src/kernel.cu");
    const pyKernel = scoreFileCandidate("kern cuda", "src/kernel.py");
    expect(cudaKernel).toBeGreaterThan(0);
    expect(pyKernel).toBe(-1);

    // 3. Filename match beats directory-only match; acronyms work
    expect(scoreFileCandidate("main", "src/main.ts")).toBeGreaterThan(
      scoreFileCandidate("main", "main_branch/notes.txt"),
    );
    expect(scoreFileCandidate("qo", "src/ui/quick_open.ts")).toBeGreaterThan(0);

    // 4. Context boosts (open / frecency / git-dirty) elevate active working files
    const cold = scoreFileCandidate("util", "src/util.ts");
    const hot = scoreFileCandidate("util", "src/util.ts", {
      isOpen: true,
      frecency: 3,
      gitStatus: "M",
    });
    expect(hot).toBeGreaterThan(cold + 80);
  });

  it("Ctrl+P puts a Space name above files that only contain its letters", () => {
    const busy = { isOpen: true, frecency: 10, gitStatus: "U" };
    const space = scoreNamedItem("notes", "notes", "notes /home/u/documents/notes local space");
    const view = scoreNamedItem("notes", "notes / Main", "notes Main view");
    const scattered = scoreFileCandidate("notes", "src/__tests__/window_chrome.test.ts", busy);
    expect(space).toBeGreaterThan(view);
    expect(view).toBeGreaterThan(WEAK_MAX);
    expect(scattered).toBeGreaterThanOrEqual(0);
    expect(scattered).toBeLessThanOrEqual(WEAK_MAX);
    const other = "cedar /home/u/research/cedar devbox space";
    expect(scoreNamedItem("notes", "cedar", other)).toBeLessThanOrEqual(WEAK_MAX);
    // A path or machine still finds a Space, below a Space with that name.
    const byPath = scoreNamedItem("research", "cedar", other);
    expect(byPath).toBeGreaterThan(WEAK_MAX);
    expect(byPath).toBeLessThan(scoreNamedItem("research", "research", "research /r local space"));
    // Word beginnings still work as an abbreviation.
    expect(wordPrefixMatch("quop", "quick_open.ts")).toEqual([0, 1, 6, 7]);
    expect(wordPrefixMatch("notes", "window_chrome.test.ts")).toBeNull();
    expect(scoreFileCandidate("wichr", "src/__tests__/window_chrome.test.ts")).toBeGreaterThan(WEAK_MAX);
  });

  it("classifyViewAgentStage groups agents into Working, Finished (0-60m or unread), and Idle (>60m)", () => {
    const now = 10_000_000;
    // Working takes top priority
    expect(
      classifyViewAgentStage({ workingCount: 1, hasUnreadDone: false, hasAnyFinished: true, latestTs: now, now }),
    ).toBe("working");
    // Unread finished stays in Finished even if older than 60m
    expect(
      classifyViewAgentStage({
        workingCount: 0,
        hasUnreadDone: true,
        hasAnyFinished: true,
        latestTs: now - 120 * 60_000,
        now,
      }),
    ).toBe("finished");
    // Seen finished within 0-60m stays in Finished
    expect(
      classifyViewAgentStage({
        workingCount: 0,
        hasUnreadDone: false,
        hasAnyFinished: true,
        latestTs: now - 25 * 60_000,
        now,
      }),
    ).toBe("finished");
    // Seen finished > 60m ages into Idle
    expect(
      classifyViewAgentStage({
        workingCount: 0,
        hasUnreadDone: false,
        hasAnyFinished: true,
        latestTs: now - 61 * 60_000,
        now,
      }),
    ).toBe("idle");
    // Fresh idle agent with no finished turns -> Idle
    expect(
      classifyViewAgentStage({ workingCount: 0, hasUnreadDone: false, hasAnyFinished: false, latestTs: now, now }),
    ).toBe("idle");
    // Blocked agent takes top priority above working
    expect(
      classifyViewAgentStage({
        hasBlocked: true,
        workingCount: 2,
        hasUnreadDone: true,
        hasAnyFinished: true,
        latestTs: now,
        now,
      }),
    ).toBe("blocked");
  });

  it("cleanAgentTitle strips spinners/status marks and ignores paths or redundant agent names", () => {
    expect(cleanAgentTitle("✦  Fix CUDA race condition", "claude")).toBe("Fix CUDA race condition");
    expect(cleanAgentTitle("⠋ - Improving Paper", "agy")).toBe("Improving Paper");
    expect(cleanAgentTitle("[ ! ] Approve rm -rf", "codex")).toBe("[ ! ] Approve rm -rf".startsWith("[ ! ] ") ? "Approve rm -rf" : "");
    expect(cleanAgentTitle("claude", "claude")).toBe("");
    expect(cleanAgentTitle("~/research/atlas", "claude")).toBe("");
    expect(cleanAgentTitle("/home/dev/src/sash", "agy")).toBe("");
  });

  it("moveSpace reorders spaces within the same host and blocks cross-host moves", () => {
    const syncSpy = vi.spyOn(api, "hcHerdrSyncSpace").mockResolvedValue("ok");
    const r1 = store.addSpace("alpha", "boxA", "/srv/alpha");
    const r2 = store.addSpace("beta", "boxA", "/srv/beta");
    const r3 = store.addSpace("gamma", "boxA", "/srv/gamma");
    const loc = store.addSpace("local-one", null, "/tmp/local-one");

    const boxNames = () =>
      store
        .orderedSpaces()
        .filter((s) => s.machine === "boxA")
        .map((s) => s.name);

    expect(boxNames()).toEqual(["alpha", "beta", "gamma"]);
    expect(store.moveSpace(r3.id, r1.id, "before")).toBe(true);
    expect(boxNames()).toEqual(["gamma", "alpha", "beta"]);
    expect(store.moveSpace(r3.id, r2.id, "after")).toBe(true);
    expect(boxNames()).toEqual(["alpha", "beta", "gamma"]);
    // Cross-host move must be rejected
    expect(store.moveSpace(loc.id, r1.id, "before")).toBe(false);

    store.removeSpace(r1.id);
    store.removeSpace(r2.id);
    store.removeSpace(r3.id);
    store.removeSpace(loc.id);
    syncSpy.mockRestore();
  });

  it("setSpaceHidden hides spaces non-destructively, switches active space, and unhides on selectSpace", () => {
    const syncSpy = vi.spyOn(api, "hcHerdrSyncSpace").mockResolvedValue("ok");
    const a = store.addSpace("vis-a", null, "/tmp/vis-a");
    const b = store.addSpace("vis-b", null, "/tmp/vis-b");
    store.selectSpace(b.id);

    expect(store.setSpaceHidden(b.id, true)).toBe(true);
    expect(store.state.spaces.find((s) => s.id === b.id)?.hidden).toBe(true);
    // Active space automatically falls back to a visible space
    expect(store.activeSpace().id).not.toBe(b.id);
    // orderedSpaces() skips hidden spaces by default
    expect(store.orderedSpaces().some((s) => s.id === b.id)).toBe(false);
    expect(store.orderedSpaces(true).some((s) => s.id === b.id)).toBe(true);

    // Selecting a hidden space automatically unhides it without losing views
    store.selectSpace(b.id);
    expect(store.state.spaces.find((s) => s.id === b.id)?.hidden).toBe(false);
    expect(store.state.spaces.find((s) => s.id === b.id)?.archivedAt).toBeUndefined();
    expect(store.activeSpace().id).toBe(b.id);

    store.removeSpace(a.id);
    store.removeSpace(b.id);
    syncSpy.mockRestore();
  });

  it("lists pinned Spaces first and keeps the manual order of the rest", () => {
    const syncSpy = vi.spyOn(api, "hcHerdrSyncSpace").mockResolvedValue("ok");
    const s1 = store.addSpace("first", "hostR", "/r/1");
    const s2 = store.addSpace("pinned-quiet", "hostR", "/r/2");
    const s3 = store.addSpace("third", "hostR", "/r/3");

    // Archive pinned-quiet first, then pinning automatically restores it
    store.setSpaceHidden(s2.id, true);
    expect(s2.hidden).toBe(true);
    expect(store.setSpacePinned(s2.id, true)).toBe(true);
    expect(s2.hidden).toBe(false);
    expect(s2.pinned).toBe(true);

    expect(rankSpacesInGroup([s1, s2, s3]).map((s) => s.name)).toEqual(["pinned-quiet", "first", "third"]);
    // Visiting a Space does not move it.
    store.selectSpace(s3.id);
    store.selectSpace(s3.id);
    expect(store.spacesForHost("hostR").map((s) => s.name)).toEqual(["pinned-quiet", "first", "third"]);

    for (const s of [s1, s2, s3]) store.removeSpace(s.id);
    syncSpy.mockRestore();
  });

  it("applySpaceLifecycle archives idle unpinned spaces and removes expired bin spaces while protecting pinned/active/live", () => {
    const syncSpy = vi.spyOn(api, "hcHerdrSyncSpace").mockResolvedValue("ok");
    const now = Date.now();
    for (const s of store.state.spaces) s.lastActiveAt = now;
    const pinnedOld = store.addSpace("pinned-old", null, "/tmp/life-pinned");
    const liveOld = store.addSpace("live-old", null, "/tmp/life-live");
    const activeOld = store.addSpace("active-old", null, "/tmp/life-active");
    const idleStale = store.addSpace("idle-stale", null, "/tmp/life-stale");
    const binExpired = store.addSpace("bin-expired", null, "/tmp/life-expired");
    const binFresh = store.addSpace("bin-fresh", null, "/tmp/life-bin-fresh");

    store.setSpacePinned(pinnedOld.id, true);
    pinnedOld.lastActiveAt = now - 60 * 86_400_000;
    liveOld.lastActiveAt = now - 60 * 86_400_000;
    activeOld.lastActiveAt = now - 60 * 86_400_000;
    idleStale.lastActiveAt = now - 20 * 86_400_000;

    binExpired.hidden = true;
    binExpired.archivedAt = now - 40 * 86_400_000;
    binFresh.hidden = true;
    binFresh.archivedAt = now - 5 * 86_400_000;

    store.selectSpace(activeOld.id);
    activeOld.lastActiveAt = now - 60 * 86_400_000;
    store.setHcData(
      [{ address: "t-live", name: "shell", state: "live", cwd: "/tmp/life-live" }],
      [],
    );

    const res = store.applySpaceLifecycle(
      { archiveAfterDays: 14, purgeArchivedAfterDays: 30 },
      now,
    );

    expect(res.archived.map((s) => s.id)).toEqual([idleStale.id]);
    expect(idleStale.hidden).toBe(true);
    expect(idleStale.archivedAt).toBe(now);

    expect(res.removed.map((s) => s.id)).toEqual([binExpired.id]);
    expect(store.state.spaces.some((s) => s.id === binExpired.id)).toBe(false);
    expect(store.state.spaces.some((s) => s.id === binFresh.id && s.hidden)).toBe(true);

    // Pinned, active, and live spaces stay visible & active
    expect(pinnedOld.hidden).toBeFalsy();
    expect(activeOld.hidden).toBeFalsy();
    expect(liveOld.hidden).toBeFalsy();
    expect(liveOld.lastActiveAt).toBe(now);

    store.setHcData([], []);
    store.removeSpace(pinnedOld.id);
    store.removeSpace(liveOld.id);
    store.removeSpace(activeOld.id);
    store.removeSpace(idleStale.id);
    store.removeSpace(binFresh.id);
    syncSpy.mockRestore();
  });
});

describe("shared memory Space", () => {
  it("is selected, pinned, unique, and kept out of the machine groups", () => {
    const syncSpy = vi.spyOn(api, "hcHerdrSyncSpace").mockResolvedValue("ok");
    const sp = store.openMemorySpace("box", "/home/test/.config/agents");
    expect(sp.memory).toBe(true);
    expect(sp.pinned).toBe(true);
    expect(store.state.activeSpaceId).toBe(sp.id);
    expect(store.spacesForHost("box").some((s) => s.id === sp.id)).toBe(false);
    expect(store.openMemorySpace("box", "/home/test/.config/agents").id).toBe(sp.id);
    expect(store.state.spaces.filter((s) => s.memory).length).toBe(1);
    store.removeSpace(sp.id);
    syncSpy.mockRestore();
  });

  it("removes leftover memory-folder Spaces that are not the current memory Space", () => {
    const syncSpy = vi.spyOn(api, "hcHerdrSyncSpace").mockResolvedValue("ok");
    const dir = "/home/test/.config/agents";
    const old = store.addSpace("memory", "box", dir); // made by an older version, no memory mark
    const mem = store.openMemorySpace(null, dir);
    const other = store.addSpace("proj", "box", "/home/test/proj");
    expect(store.removeStaleMemorySpaces(null, dir)).toBe(1);
    expect(store.state.spaces.some((s) => s.id === old.id)).toBe(false);
    expect(store.state.spaces.some((s) => s.id === mem.id)).toBe(true);
    expect(store.state.spaces.some((s) => s.id === other.id)).toBe(true);
    store.removeSpace(mem.id);
    store.removeSpace(other.id);
    syncSpy.mockRestore();
  });
});

describe("editor addons", () => {
  it("reach editors that are already open, and clean up when the extension is turned off", () => {
    const log: string[] = [];
    const handle = { el: document.createElement("div") } as never;
    const detach = attachEditorAddons(handle);
    const addon = () => {
      log.push("on");
      return () => void log.push("off");
    };
    const unregister = registerEditorAddon(addon);
    expect(log).toEqual(["on"]);
    unregister();
    expect(log).toEqual(["on", "off"]);
    registerEditorAddon(addon);
    detach();
    expect(log).toEqual(["on", "off", "on", "off"]);
  });
});

describe("file icon themes", () => {
  it("sets every icon color, and falls back for an unknown theme", () => {
    const v = (n: string) => document.documentElement.style.getPropertyValue(n);
    applyFileIconTheme("simple");
    expect(v("--fi-folder")).toBe("var(--muted)");
    expect(v("--fi-purple")).toBe("var(--muted)");
    applyFileIconTheme("gone");
    expect(v("--fi-folder")).toBe(FILE_ICON_THEMES.sash.colors[0]);
  });
});

describe("smart navigation in a document pane", () => {
  it("steps through the tabs first, and leaves the pane only at the first or last tab", () => {
    const sp = store.addSpace("tabs-proj", null, "/tmp/tabs-proj");
    store.selectSpace(sp.id);
    const first = store.activeView()!;
    const second = store.createView(sp.id, "Second");
    store.selectView(first.id);
    for (const name of ["a.md", "b.md", "c.md"]) {
      store.openDoc({ kind: "editor", title: name, path: `/tmp/tabs-proj/${name}`, machine: null }, { spaceId: sp.id });
    }
    const active = () => {
      const v = store.activeView()!;
      const p = v.panes[v.activePaneId!];
      return p.type === "docs" ? p.docs.find((d) => d.id === p.activeDocId)!.title : p.type;
    };
    expect(active()).toBe("c.md");
    smartNavigate("left");
    expect(active()).toBe("b.md");
    smartNavigate("left");
    expect(active()).toBe("a.md");
    smartNavigate("right");
    smartNavigate("right");
    expect(active()).toBe("c.md");
    expect(store.activeView()!.id).toBe(first.id);
    smartNavigate("right"); // last tab, no pane to the right: the next View
    expect(store.activeView()!.id).toBe(second.id);
    store.removeSpace(sp.id);
  });
});

describe("closing the last pane of a View", () => {
  it("closes the View too, but keeps the only View of a Space", () => {
    const sp = store.activeSpace();
    const first = store.activeView()!;
    const second = store.createView(sp.id);
    store.openTerminalPane({ spaceId: sp.id, title: "t", address: "last/1", machine: null, cwd: "/x", isAgent: false });
    const paneId = store.activeView()!.activePaneId!;
    expect(store.activeView()!.id).toBe(second.id);

    store.closePane(second.id, paneId);
    expect(store.state.views.some((v) => v.id === second.id)).toBe(false);
    expect(store.activeView()!.id).toBe(first.id);

    for (const v of store.viewsInSpace(sp.id).slice(1)) store.closeView(v.id);
    const only = store.activeView()!;
    for (const id of Object.keys(only.panes)) store.closePane(only.id, id);
    expect(store.viewsInSpace(sp.id).map((v) => v.id)).toEqual([only.id]);
  });
});

describe("folded panes", () => {
  it("never leaves a View with title bars only", () => {
    const sp = store.addSpace("fold", null, "/tmp/fold");
    const view = store.createView(sp.id);
    const term = (n: number) => {
      store.openTerminalPane({ spaceId: sp.id, title: "t", address: `fold/${n}`, machine: null, cwd: "/x", isAgent: false });
      return store.activeView()!.activePaneId!;
    };
    const a = term(1);
    const b = term(2);
    const folded = (id: string) => Boolean((store.activeView()!.panes[id] as { folded?: boolean }).folded);
    store.togglePaneFold(view.id, a);
    expect([folded(a), folded(b)]).toEqual([true, false]);
    store.togglePaneFold(view.id, b); // the last open one: the other opens
    expect([folded(a), folded(b)]).toEqual([false, true]);
    store.closePane(view.id, a);
    store.togglePaneFold(view.id, b);
    store.togglePaneFold(view.id, b); // the only pane cannot be folded
    expect(folded(b)).toBe(false);
  });
});

describe("Ctrl+W", () => {
  it("closes the current tab of a document pane, and is left to the shell in a terminal", () => {
    const sp = store.addSpace("ctrlw", null, "/tmp/ctrlw");
    store.selectSpace(sp.id);
    for (const name of ["a.md", "b.md"]) {
      store.openDoc({ kind: "editor", title: name, path: `/tmp/ctrlw/${name}`, machine: null }, { spaceId: sp.id });
    }
    const titles = () => {
      const v = store.activeView()!;
      const p = Object.values(v.panes).find((x) => x.type === "docs");
      return p?.type === "docs" ? p.docs.map((d) => d.title) : [];
    };
    const press = (target: HTMLElement, init: KeyboardEventInit = { ctrlKey: true }) => {
      const e = new KeyboardEvent("keydown", { key: "w", cancelable: true, ...init });
      Object.defineProperty(e, "target", { value: target });
      return closeDocTabOnKey(e);
    };
    const term = document.createElement("div");
    term.className = "xterm";
    expect(press(term)).toBe(false);
    expect(press(document.body, { ctrlKey: true, shiftKey: true })).toBe(false);
    expect(titles()).toEqual(["a.md", "b.md"]);
    expect(press(document.body)).toBe(true);
    expect(titles()).toEqual(["a.md"]);
    store.removeSpace(sp.id);
  });
});

describe("pane swap keys", () => {
  const key = (code: string, mods: KeyboardEventInit) => new KeyboardEvent("keydown", { code, key: code, ...mods });

  it("takes Alt+Shift+Arrow for swapping and leaves plain Ctrl+Arrow to the pane", () => {
    for (const code of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]) {
      expect(isGlobalShortcut(key(code, { altKey: true, shiftKey: true }))).toBe(true);
      expect(isGlobalShortcut(key(code, { ctrlKey: true }))).toBe(false);
    }
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

let listDirDeferred: Array<(entries: string[]) => void> = [];
let dirsOnDisk: Record<string, string[]> = {};
const createdCalls: Array<{ path: string; isDir: boolean; machine: string | null }> = [];
const uploadCalls: Array<{ localPaths: string[]; destDir: string; machine: string | null }> = [];
let pickedPaths: string[] = [];
let ignoredPaths: string[] = [];
const invokeMock = vi.fn((cmd: string, args?: Record<string, unknown>) => {
  if (cmd === "list_dir") {
    return new Promise<string[]>((resolve) => {
      listDirDeferred.push(resolve);
    });
  }
  if (cmd === "list_dirs") {
    return Promise.resolve((args?.paths as string[]).map((p) => dirsOnDisk[p] ?? null));
  }
  if (cmd === "repo_status") {
    return Promise.resolve({ branch: "main", ahead: 0, behind: 0, is_jj: false, files: [], ignored: ignoredPaths });
  }
  if (cmd === "repo_branches") {
    return Promise.resolve([
      { name: "main", current: true, remote: false },
      { name: "release-base", current: false, remote: false },
      { name: "fix/a", current: false, remote: true },
    ]);
  }
  if (cmd === "repo_switch" && args?.branch === "fix/a") {
    return Promise.reject("error: Your local changes would be overwritten");
  }
  if (cmd === "repo_log") {
    return Promise.resolve([{ hash: "c166dc2c", subject: "first", author: "dev", date: "1 day ago", refs: "" }]);
  }
  if (cmd === "repo_discover") {
    return Promise.resolve([]);
  }
  if (cmd === "fs_mkdir" || cmd === "fs_touch") {
    createdCalls.push({
      path: String(args?.path ?? ""),
      isDir: cmd === "fs_mkdir",
      machine: (args?.machine as string | null) ?? null,
    });
    return Promise.resolve(null);
  }
  if (cmd === "pick_local_paths") {
    return Promise.resolve([...pickedPaths]);
  }
  if (cmd === "file_upload") {
    const localPaths = (args?.localPaths as string[]) ?? [];
    const destDir = String(args?.destDir ?? "");
    const machine = (args?.machine as string | null) ?? null;
    uploadCalls.push({ localPaths, destDir, machine });
    return Promise.resolve(localPaths.map((p) => `${destDir}/${p.split("/").pop()}`));
  }
  return Promise.resolve({});
});

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => invokeMock(cmd, args),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

import { settings } from "../settings";
import { store } from "../store";
import { createExplorer } from "../ui/explorer";

const pickFromListMenu = (root: HTMLElement, label: string) => {
  root.querySelector<HTMLButtonElement>('button[title^="More"]')!.click();
  [...document.querySelectorAll<HTMLElement>(".list-menu .ctx-item")].find((i) => i.textContent === label)!.click();
};
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

describe("Explorer inline New File / New Folder interactions", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    listDirDeferred = [];
    dirsOnDisk = {};
    createdCalls.length = 0;
    uploadCalls.length = 0;
    pickedPaths = [];
    invokeMock.mockClear();
  });

  it("New File button renders inline input immediately, survives concurrent refreshAll, and creates + opens file", async () => {
    const sp = store.addSpace("gpu-proj", "devbox", "/home/test/gpu-proj");
    store.selectSpace(sp.id);
    const v = store.activeView()!;
    v.explorerMode = "files";

    const onOpenFile = vi.fn();
    const explorer = createExplorer({ onOpenFile, onOpenDiff: vi.fn() });
    document.body.appendChild(explorer.el);
    explorer.render();

    // Resolve initial root listing
    expect(listDirDeferred.length).toBeGreaterThanOrEqual(1);
    listDirDeferred.shift()!(["baselines/", "examples/", "README.md"]);
    await flush();

    // Trigger a slow background refresh (simulating remote SSH latency), then immediately click New File
    const bgRefresh = explorer.refresh();
    const btnNewFile = explorer.el.querySelector<HTMLButtonElement>('button[title="New file (inline)"]');
    expect(btnNewFile).not.toBeNull();
    btnNewFile!.click();

    const input = explorer.el.querySelector<HTMLInputElement>("input.tree-inline-input");
    expect(input).not.toBeNull();

    // Resolve the in-flight background list_dir while user is typing -> MUST NOT wipe or blur-cancel the inline input!
    while (listDirDeferred.length > 0) listDirDeferred.shift()!(["baselines/", "examples/", "README.md"]);
    await bgRefresh;
    await flush();

    const stillThere = explorer.el.querySelector<HTMLInputElement>("input.tree-inline-input");
    expect(stillThere).toBe(input);

    // Type filename and press Enter
    input!.value = "kernel.cu";
    input!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flush();
    while (listDirDeferred.length > 0) listDirDeferred.shift()!(["baselines/", "examples/", "README.md", "kernel.cu"]);
    await flush();

    expect(createdCalls).toContainEqual({
      path: "/home/test/gpu-proj/kernel.cu",
      isDir: false,
      machine: "devbox",
    });
    expect(onOpenFile).toHaveBeenCalledWith(
      "/home/test/gpu-proj/kernel.cu",
      "devbox",
      expect.objectContaining({ preview: false }),
    );

    store.removeSpace(sp.id);
  });

  it("prefetches remote subfolders in one command, so opening one does not wait", async () => {
    const sp = store.addSpace("prefetch", "devbox", "/w/prefetch");
    store.selectSpace(sp.id);
    store.activeView()!.explorerMode = "files";
    dirsOnDisk = { "/w/prefetch/a": ["x.py"], "/w/prefetch/b": ["y.py"] };
    const explorer = createExplorer({ onOpenFile: vi.fn(), onOpenDiff: vi.fn() });
    document.body.appendChild(explorer.el);
    explorer.render();
    while (listDirDeferred.length > 0) listDirDeferred.shift()!(["a/", "b/", "README.md"]);
    await flush();
    await flush();
    const calls = invokeMock.mock.calls.filter((c) => c[0] === "list_dirs").map((c) => c[1]!.paths);
    expect(calls).toEqual([["/w/prefetch/a", "/w/prefetch/b"]]);
    const rows = () => [...explorer.el.querySelectorAll<HTMLElement>(".tree-row")].map((r) => r.textContent ?? "");
    [...explorer.el.querySelectorAll<HTMLElement>(".tree-row")].find((r) => r.textContent?.trim().endsWith("a"))!.click();
    // Drawn from the prefetched names, before the refresh answers.
    expect(rows().some((t) => t.includes("x.py"))).toBe(true);
    listDirDeferred.pop()!(["x.py", "new.py"]);
    await flush();
    expect(rows().some((t) => t.includes("new.py"))).toBe(true);
    store.removeSpace(sp.id);
  });

  it("New Folder expands collapsed selected subfolder and renders inline input without waiting for remote list_dir", async () => {
    const sp = store.addSpace("nested-proj", "devbox", "/home/test/nested-proj");
    store.selectSpace(sp.id);
    const v = store.activeView()!;
    v.explorerMode = "files";

    const explorer = createExplorer({ onOpenFile: vi.fn(), onOpenDiff: vi.fn() });
    document.body.appendChild(explorer.el);
    explorer.render();

    listDirDeferred.shift()!(["baselines/", "README.md"]);
    await flush();

    // Click "baselines" folder once to select & expand, then click again to collapse (keeping it selected!)
    const folderRow = [...explorer.el.querySelectorAll<HTMLElement>(".tree-row")].find((r) =>
      r.textContent?.includes("baselines"),
    )!;
    folderRow.click();
    await flush();
    while (listDirDeferred.length > 0) listDirDeferred.shift()!(["a.py"]);
    await flush();

    const folderRowAgain = [...explorer.el.querySelectorAll<HTMLElement>(".tree-row")].find((r) =>
      r.textContent?.includes("baselines"),
    )!;
    folderRowAgain.click(); // collapses baselines while selectedPath stays .../baselines
    await flush();

    // Now click New Folder -> must expand baselines and show the inline input immediately
    pickFromListMenu(explorer.el, "New folder");

    const input = explorer.el.querySelector<HTMLInputElement>("input.tree-inline-input");
    expect(input).not.toBeNull();
    input!.value = "bench";
    input!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flush();
    while (listDirDeferred.length > 0) listDirDeferred.shift()!(["a.py", "bench/"]);
    await flush();

    expect(createdCalls).toContainEqual({
      path: "/home/test/nested-proj/baselines/bench",
      isDir: true,
      machine: "devbox",
    });

    store.removeSpace(sp.id);
  });

  it("Upload button picks local files and uploads them into the selected remote folder", async () => {
    const sp = store.addSpace("remote-proj", "devbox", "/home/test/remote-proj");
    store.selectSpace(sp.id);
    const v = store.activeView()!;
    v.explorerMode = "files";

    const explorer = createExplorer({ onOpenFile: vi.fn(), onOpenDiff: vi.fn() });
    document.body.appendChild(explorer.el);
    explorer.render();

    listDirDeferred.shift()!(["data/", "README.md"]);
    await flush();

    // Select the `data` subfolder
    const dataRow = [...explorer.el.querySelectorAll<HTMLElement>(".tree-row")].find((r) =>
      r.textContent?.includes("data"),
    )!;
    dataRow.click();
    await flush();
    while (listDirDeferred.length > 0) listDirDeferred.shift()!([]);
    await flush();

    // Upload from the "…" menu in the header
    pickedPaths = ["/home/dev/Downloads/trace.csv", "/home/dev/Downloads/plot.pdf"];
    pickFromListMenu(explorer.el, "Upload files…");
    await flush();
    while (listDirDeferred.length > 0) listDirDeferred.shift()!(["trace.csv", "plot.pdf"]);
    await flush();

    expect(uploadCalls).toEqual([
      {
        localPaths: ["/home/dev/Downloads/trace.csv", "/home/dev/Downloads/plot.pdf"],
        destDir: "/home/test/remote-proj/data",
        machine: "devbox",
      },
    ]);

    store.removeSpace(sp.id);
  });

  it("New Folder works in an empty root folder and survives a re-render", async () => {
    const sp = store.addSpace("birch", "devbox", "/home/test/birch");
    store.selectSpace(sp.id);
    store.activeView()!.explorerMode = "files";
    const explorer = createExplorer({ onOpenFile: vi.fn(), onOpenDiff: vi.fn() });
    document.body.appendChild(explorer.el);
    explorer.render();
    while (listDirDeferred.length) listDirDeferred.shift()!([]);
    await flush();
    await flush();
    pickFromListMenu(explorer.el, "New folder");
    await flush();
    const input = explorer.el.querySelector<HTMLInputElement>(".tree-inline-input");
    expect(input).not.toBeNull();
    // Regression: WebKit fires blur while a re-render removes the focused input; that must not cancel.
    input!.dispatchEvent(new FocusEvent("blur"));
    explorer.refresh();
    await flush();
    await flush();
    while (listDirDeferred.length) listDirDeferred.shift()!([]);
    await flush();
    const input2 = explorer.el.querySelector<HTMLInputElement>(".tree-inline-input");
    expect(input2).not.toBeNull();
    input2!.value = "data";
    input2!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flush();
    expect(createdCalls).toEqual([{ path: "/home/test/birch/data", isDir: true, machine: "devbox" }]);
  });

  it("shows Git-ignored files and folders in grey, as VS Code does", async () => {
    ignoredPaths = ["dist/", "debug.log"];
    const sp = store.addSpace("greyed", null, "/g");
    store.selectSpace(sp.id);
    store.activeView()!.explorerMode = "files";
    const explorer = createExplorer({ onOpenFile: vi.fn(), onOpenDiff: vi.fn() });
    document.body.appendChild(explorer.el);
    explorer.render();
    await flush();
    while (listDirDeferred.length) listDirDeferred.shift()!(["dist/", "node_modules/", ".git/", "src/", "debug.log", "main.ts"]);
    await flush();
    await flush();
    const rows = [...explorer.el.querySelectorAll<HTMLElement>(".tree-row")];
    const grey = rows.filter((r) => r.classList.contains("ignored")).map((r) => r.dataset.path);
    expect(grey).toEqual(["/g/dist", "/g/debug.log"]);
    const shown = rows.map((r) => r.dataset.path);
    expect(shown).toContain("/g/node_modules"); // shown, as in VS Code
    expect(shown).not.toContain("/g/.git");
    // As in VS Code's Seti theme: folders have only their arrow, files a coloured icon.
    const iconOf = (path: string) => rows.find((r) => r.dataset.path === path)!.querySelector(".tree-icon svg");
    expect(iconOf("/g/src")).toBeNull();
    expect(iconOf("/g/main.ts")?.getAttribute("fill")).toBe("var(--fi-blue)");
    // Arrow and file icon share one column: nothing else may stand before the name.
    const beforeName = (path: string) => [...rows.find((r) => r.dataset.path === path)!.children].map((c) => c.className).slice(0, 2);
    expect(beforeName("/g/src")).toEqual(["tree-chevron", "tree-name"]);
    expect(beforeName("/g/main.ts")).toEqual(["tree-icon", "tree-name"]);
    ignoredPaths = [];
    explorer.el.remove();
  });

  it("sorts by name, last change or type, and keeps the choice", async () => {
    const sp = store.addSpace("sorted", null, "/s");
    store.selectSpace(sp.id);
    store.activeView()!.explorerMode = "files";
    const explorer = createExplorer({ onOpenFile: vi.fn(), onOpenDiff: vi.fn() });
    document.body.appendChild(explorer.el);
    explorer.render();
    const answer = async (names: string[]) => {
      while (listDirDeferred.length) listDirDeferred.shift()!(names);
      await flush();
      await flush();
    };
    const names = () => [...explorer.el.querySelectorAll(".tree-row")].map((r) => r.textContent!.trim().split("\n").pop()!.trim());
    const pick = (label: string) => pickFromListMenu(explorer.el, label);
    const lastNewest = () => invokeMock.mock.calls.filter((c) => c[0] === "list_dir").at(-1)![1]!.newestFirst;
    await answer(["b.md", "a.ts", "z/", "c.md"]);
    expect(names()).toEqual(["z", "a.ts", "b.md", "c.md"]);

    pick("Sort by type");
    expect(names()).toEqual(["z", "b.md", "c.md", "a.ts"]); // at once, before the new listing
    await answer(["b.md", "a.ts", "z/", "c.md"]);

    pick("Sort by last changed");
    expect(lastNewest()).toBe(true);
    await answer(["c.md", "z/", "a.ts", "b.md"]);
    expect(names()).toEqual(["z", "c.md", "a.ts", "b.md"]);
    expect(settings.value.explorerSort).toBe("modified");
    expect(document.querySelector(".list-menu")).toBeNull();

    pick("Sort by name");
    expect(lastNewest()).toBe(false);
    await answer(["c.md", "z/", "a.ts", "b.md"]);
    expect(names()).toEqual(["z", "a.ts", "b.md", "c.md"]);
  });

  it("changes the branch from the branch name in the footer, and shows what git refuses", async () => {
    const sp = store.addSpace("branches", null, "/b");
    store.selectSpace(sp.id);
    store.activeView()!.explorerMode = "files";
    const explorer = createExplorer({ onOpenFile: vi.fn(), onOpenDiff: vi.fn() });
    document.body.appendChild(explorer.el);
    explorer.render();
    while (listDirDeferred.length) listDirDeferred.shift()!([]);
    await flush();
    await flush();

    const openMenu = async () => {
      explorer.el.querySelector<HTMLElement>(".branch-info")!.click();
      await flush();
      return [...document.querySelectorAll<HTMLElement>(".branch-menu .branch-row")];
    };
    const switches = () => invokeMock.mock.calls.filter((c) => c[0] === "repo_switch").map((c) => c[1]);
    let rows = await openMenu();
    expect(rows.map((r) => r.dataset.name)).toEqual(["main", "release-base", "fix/a"]);
    expect(rows[0].classList.contains("current")).toBe(true);

    rows[0].click(); // the current branch: nothing to do
    await flush();
    expect(switches()).toEqual([]);

    rows = await openMenu();
    rows[1].click();
    await flush();
    expect(switches()).toEqual([{ cwd: "/b", branch: "release-base", create: false, machine: null }]);
    expect(document.querySelector(".branch-menu")).toBeNull();

    rows = await openMenu();
    rows[2].click();
    await flush();
    expect(document.body.textContent).toContain("Your local changes would be overwritten");
  });

  it("the Graph is folded until the user opens it, and stays open after that", async () => {
    localStorage.removeItem("sash.vcsGraphOpen");
    const sp = store.addSpace("graph", null, "/g");
    store.selectSpace(sp.id);
    store.activeView()!.explorerMode = "vcs";
    const start = async () => {
      document.body.innerHTML = "";
      const explorer = createExplorer({ onOpenFile: vi.fn(), onOpenDiff: vi.fn() });
      document.body.appendChild(explorer.el);
      explorer.render();
      await flush();
      await flush();
      return () => explorer.el.querySelector<HTMLElement>(".vcs-graph-pane")!;
    };
    let pane = await start();
    expect(pane().querySelector(".vcs-sec-title")!.textContent).toBe("Graph");
    expect(pane().querySelector(".vcs-sec-body")).toBeNull();
    pane().querySelector<HTMLElement>(".vcs-sec-head")!.click();
    expect(pane().querySelector(".vcs-sec-body")).not.toBeNull();
    pane = await start();
    expect(pane().querySelector(".vcs-sec-body")).not.toBeNull();
    localStorage.removeItem("sash.vcsGraphOpen");
  });
});

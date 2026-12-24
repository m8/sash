import { beforeEach, describe, expect, it, vi } from "vitest";

// An agent changes files while the user looks at them.
type F = { path: string; status: string; staged: boolean };
let files: F[] = [];
let repos: unknown[] = [];
let entries: string[] = [];
const calls: string[] = [];
const removed: unknown[] = [];
let rmError = "/home/dev/x: Permission denied (os error 13)";
const invokeMock = vi.fn(async (cmd: string, args: Record<string, unknown> = {}): Promise<unknown> => {
  calls.push(cmd);
  if (cmd === "repo_status") return { branch: repos.length ? "main" : "", ahead: 0, behind: 0, is_jj: false, files: files.map((f) => ({ ...f })) };
  if (cmd === "repo_discover") return repos;
  if (cmd === "list_dir") return entries;
  if (cmd === "list_dirs") return (args.paths as string[]).map(() => []);
  if (cmd === "fs_rm") {
    removed.push(args.deleteForever);
    if (!args.deleteForever) throw rmError;
  }
  return [];
});
vi.mock("@tauri-apps/api/core", () => ({ invoke: (c: string, a?: Record<string, unknown>) => invokeMock(c, a), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
import { trackDoc } from "../panes/unsaved";
import { store } from "../store";
import { createExplorer } from "../ui/explorer";

const later = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const M = (path: string, staged = false): F => ({ path, status: "M", staged });
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>(".dialog-foot .btn")].find((b) => b.textContent === label)!;
const question = () => document.querySelector(".dialog-msg")?.textContent;
let explorer: ReturnType<typeof createExplorer>;
let onOpenDiff: ReturnType<typeof vi.fn>;
let root = "";
let n = 0;

const start = async (mode: "files" | "vcs") => {
  root = `/home/dev/atlas${++n}`;
  repos = repos.length ? [{ path: root, rel: ".", name: "atlas", branch: "main", is_jj: false, dirty_count: 0 }] : [];
  const sp = store.addSpace("atlas", null, root);
  store.selectSpace(sp.id);
  store.activeView()!.explorerMode = mode;
  onOpenDiff = vi.fn();
  explorer = createExplorer({ onOpenFile: vi.fn(), onOpenDiff } as never);
  document.body.append(explorer.el);
  explorer.render();
  await later();
};
const names = () => [...explorer.el.querySelectorAll(".vcs-fname")].map((e) => e.textContent);
const commit = (text: string) => {
  const box = explorer.el.querySelector<HTMLTextAreaElement>(".vcs-commit-input")!;
  box.value = text;
  box.dispatchEvent(new Event("input"));
  explorer.el.querySelector<HTMLButtonElement>(".vcs-commit-btn")!.click();
};

beforeEach(() => {
  document.body.innerHTML = "";
  files = [M("a.py")];
  repos = [1];
  entries = ["a.py"];
  calls.length = 0;
});

describe("Source Control", () => {
  // Regression: the rows of repository A stayed while B was chosen, and Discard then ran in B.
  it("shows no rows of the last repository after a change, and the question names the repository", async () => {
    await start("vcs");
    const two = [
      { path: `${root}/a`, rel: "a", name: "a", branch: "main", is_jj: false, dirty_count: 1 },
      { path: `${root}/b`, rel: "b", name: "b", branch: "main", is_jj: false, dirty_count: 0 },
    ];
    const old = invokeMock.getMockImplementation()!;
    invokeMock.mockImplementation(async (cmd, args = {}) => {
      if (cmd === "repo_discover") return two;
      if (cmd === "repo_status" && args.cwd === two[1].path) throw "timed out";
      return old(cmd, args);
    });
    try {
      explorer.el.remove();
      document.body.innerHTML = "";
      explorer = createExplorer({ onOpenFile: vi.fn(), onOpenDiff } as never);
      document.body.append(explorer.el);
      explorer.render();
      await later(20);
      expect(names()).toEqual(["a.py"]);
      explorer.el.querySelector<HTMLElement>('[title^="Discard all"]')!.click();
      expect(question()).toBe('Discard the changes to "a.py" in a?');
      button("Cancel").click();
      const row = [...explorer.el.querySelectorAll<HTMLElement>(".vcs-repo-row")].find((r) => r.querySelector(".vcs-repo-name")!.textContent === "b")!;
      row.click();
      expect(names()).toEqual([]);
      await later(20);
      expect(names()).toEqual([]);
    } finally {
      invokeMock.mockImplementation(old);
    }
  });

  // Regression: it sent no names, so Git reset the whole folder. And after a change of Space, the question
  // of the old Space acted on the new machine.
  it("Discard all sends the listed files, to the machine that listed them", async () => {
    files = [M("a.py"), M("b.py"), { path: "new.py", status: "U", staged: false }];
    await start("vcs");
    const cwd = root;
    explorer.el.querySelector<HTMLElement>('[title^="Discard all"]')!.click();
    const other = store.addSpace("far", "devbox", "/home/dev/far");
    store.selectSpace(other.id);
    explorer.render();
    await later();
    button("Discard").click();
    await later();
    expect(invokeMock.mock.calls.filter((c) => c[0] === "repo_discard").pop()![1]).toEqual({
      cwd, paths: ["a.py", "b.py"], untracked: false, jj: false, deleteForever: false, machine: null,
    });
  });

  it("discards edits to the stash and new files to the trash", async () => {
    files = [M("a.py"), M("b.py"), { path: "new.py", status: "U", staged: false }];
    await start("vcs");
    const sent = () => invokeMock.mock.calls.filter((c) => c[0] === "repo_discard").map((c) => c[1]);
    const from = sent().length;
    const discard = async (name: string, says: string) => {
      const icon = [...explorer.el.querySelectorAll<HTMLElement>('[title="Discard changes"]')].find((b) => b.parentElement!.closest("[title]")?.textContent?.includes(name) || b.closest(".vcs-row, .vcs-file-row, .tree-row")?.textContent?.includes(name))!;
      expect(icon, name).toBeTruthy();
      icon.click();
      expect(document.querySelector(".dialog-detail")?.textContent).toContain(says);
      button("Discard").click();
      await later();
    };
    await discard("a.py", "kept in git stash");
    [...explorer.el.querySelectorAll<HTMLElement>(".vcs-sec-head")].find((x) => /new files/i.test(x.textContent!))!.click();
    await discard("new.py", 'Moves the new file "new.py" to the trash');
    expect(sent().slice(from)).toMatchObject([
      { paths: ["a.py"], untracked: false, jj: false, deleteForever: false },
      { paths: ["new.py"], untracked: true, deleteForever: false },
    ]);
  });

  it("shows a file that an agent changed, and keeps the message field and its text", async () => {
    await start("vcs");
    const box = explorer.el.querySelector<HTMLTextAreaElement>(".vcs-commit-input")!;
    box.value = "Fix the";
    box.dispatchEvent(new Event("input"));
    box.focus();
    files.push(M("b.py"));
    await explorer.poll();
    expect(names()).toEqual(["a.py", "b.py"]);
    const now = explorer.el.querySelector<HTMLTextAreaElement>(".vcs-commit-input")!;
    expect(document.activeElement).toBe(now);
    expect(now.value).toBe("Fix the");
  });

  it("opens at the click with what is known, while a remote machine has not answered yet", async () => {
    await start("files");
    files.push(M("b.py"));
    let answer = () => {};
    const usual = invokeMock.getMockImplementation()!;
    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd === "repo_status") await new Promise<void>((r) => (answer = r));
      return usual(cmd, args);
    });
    store.activeView()!.explorerMode = "vcs";
    explorer.render();
    expect(explorer.el.querySelector(".exp-tab.active")!.getAttribute("title")).toContain("Source Control");
    expect(names()).toEqual(["a.py"]);
    await later();
    answer();
    await later();
    expect(names()).toEqual(["a.py", "b.py"]);

    // Closed and opened again: it looks again.
    invokeMock.mockImplementation(usual);
    store.activeView()!.explorerMode = null;
    explorer.render();
    files.push(M("c.py"));
    store.activeView()!.explorerMode = "vcs";
    explorer.render();
    await later();
    expect(names()).toEqual(["a.py", "b.py", "c.py"]);
  });

  it("follows a background status with the same number of files", async () => {
    await start("vcs");
    store.setSpaceStatus(store.state.activeSpaceId, { branch: "main", ahead: 0, behind: 0, is_jj: false, files: [M("other.py")] });
    explorer.render();
    expect(names()).toEqual(["other.py"]);
  });

  it("the question before a commit counts what the commit will take, also when it changes during the question", async () => {
    await start("vcs");
    files.push(M("b.py"));
    commit("msg");
    await later();
    expect(question()).toBe("Commit 2 changed files?");
    files.push(M("c.py"));
    button("Commit").click();
    await later();
    expect(calls).not.toContain("repo_commit");
    expect(question()).toBe("Commit 3 changed files?");
    button("Commit").click();
    await later();
    expect(calls).toContain("repo_commit");
  });

  it("asks about unsaved text before a commit, and saves it first", async () => {
    await start("vcs");
    store.openDoc({ kind: "editor", title: "a.py", path: `${root}/a.py`, machine: null });
    const id = store.docsUnder(null, root)[0];
    let dirty = true;
    const save = vi.fn(async () => {
      dirty = false;
      return true;
    });
    const untrack = trackDoc(id, { title: "a.py", isDirty: () => dirty, save });
    commit("msg");
    await later();
    expect(question()).toContain("Save changes");
    button("Save").click();
    await later();
    expect(save).toHaveBeenCalled();
    expect(question()).toBe("Commit 1 changed file?");
    button("Cancel").click();
    await later();
    expect(calls).not.toContain("repo_commit");
    untrack();
  });

  it("a staged row opens the staged content, not the working file", async () => {
    files = [M("a.py", true)];
    await start("vcs");
    explorer.el.querySelector<HTMLElement>(".vcs-file-row")!.click();
    expect(onOpenDiff).toHaveBeenCalledWith(root, "a.py", null, expect.objectContaining({ rev: ":0" }));
  });

  it("a folder without git says so and has no commit field", async () => {
    repos = [];
    files = [];
    await start("vcs");
    expect(explorer.el.textContent).toContain("not a git repository");
    expect(explorer.el.querySelector(".vcs-commit-input")).toBeNull();
  });
});

describe("The commit box", () => {
  it("is ready only with a message, and keeps the message while another Space is open", async () => {
    await start("vcs");
    const first = store.activeSpace().id;
    const box = () => explorer.el.querySelector<HTMLTextAreaElement>(".vcs-commit-input")!;
    const ready = () => !explorer.el.querySelector<HTMLButtonElement>(".vcs-commit-btn")!.disabled;
    expect(ready()).toBe(false);
    box().value = "Half a message";
    box().dispatchEvent(new Event("input"));
    expect(ready()).toBe(true);

    const atlas = repos;
    repos = [{ path: "/home/dev/birch", rel: ".", name: "birch", branch: "main", is_jj: false, dirty_count: 0 }];
    const other = store.addSpace("birch", null, "/home/dev/birch");
    store.selectSpace(other.id);
    store.activeView()!.explorerMode = "vcs";
    explorer.render();
    await later();
    expect(box().value).toBe("");
    repos = atlas;
    store.selectSpace(first);
    explorer.render();
    await later();
    expect(box().value).toBe("Half a message");
    expect(ready()).toBe(true);
  });
});

describe("Files", () => {
  it("shows a new file of an agent, and says why a delete failed", async () => {
    await start("files");
    entries = ["a.py", "new.py"];
    await explorer.poll();
    const row = [...explorer.el.querySelectorAll<HTMLElement>(".tree-row")].find((r) => r.textContent?.includes("new.py"))!;
    expect(row).toBeTruthy();
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    [...document.querySelectorAll<HTMLElement>(".ctx-item")].find((i) => i.textContent === "Delete")!.click();
    button("Move to Trash").click();
    await later();
    const toast = document.querySelector<HTMLElement>(".toast-item")!;
    expect(toast.textContent).toContain("Permission denied");
    toast.click(); // an error waits for a click
    expect(toast.isConnected).toBe(false);
  });

  it("a folder can become the Space folder from its menu", async () => {
    await start("files");
    entries = ["lib/"];
    await explorer.poll();
    const sp = store.activeSpace();
    const old = sp.cwd;
    const row = [...explorer.el.querySelectorAll<HTMLElement>(".tree-row")].find((r) => r.textContent?.includes("lib"))!;
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    [...document.querySelectorAll<HTMLElement>(".ctx-item")].find((i) => i.textContent === "Use as Space Folder")!.click();
    await later();
    expect(store.activeSpace().id).toBe(sp.id);
    expect(sp.cwd).toBe(`${old}/lib`);
  });

  it("deletes for good only after a second question, when there is no trash", async () => {
    await start("files");
    const ask = async () => {
      explorer.el.querySelector<HTMLElement>(".tree-row")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      [...document.querySelectorAll<HTMLElement>(".ctx-item")].find((i) => i.textContent === "Delete")!.click();
      button("Move to Trash").click();
      await later();
    };
    const usual = rmError;
    rmError = "Cannot move to the trash: disk full";
    removed.length = 0;
    await ask();
    expect(question()).toContain("Permanently delete");
    button("Cancel").click();
    await later();
    expect(removed).toEqual([false]);
    await ask();
    button("Delete Permanently").click();
    await later();
    expect(removed).toEqual([false, false, true]);
    rmError = usual;
  });

  it("Search does not take the keyboard when another View has it open", async () => {
    await start("files");
    store.toggleExplorer("search");
    explorer.render();
    await later(40);
    const field = explorer.el.querySelector<HTMLInputElement>(".search-box input")!;
    expect(document.activeElement).toBe(field);
    field.blur();
    const v = store.createView(store.state.activeSpaceId);
    v.explorerMode = "search";
    explorer.render();
    await explorer.refresh();
    await later(40);
    expect(document.activeElement).toBe(document.body);
  });
});

it("renaming a file or its folder moves the open tab to the new name", () => {
  const doc = (kind: "editor" | "diff", path: string, extra = {}) => store.openDoc({ kind, title: path.split("/").pop()!, path, machine: null, ...extra });
  store.selectSpace(store.addSpace("birch", null, "/home/dev/birch").id);
  doc("editor", "/home/dev/birch/src/a.py");
  doc("editor", "/home/dev/birch/src2/b.py");
  const pane = Object.values(store.activeView()!.panes)[0] as { docs: { id: string; path: string; title: string }[]; activeDocId: string };
  const old = pane.docs[0].id;
  store.renameDocs(null, "/home/dev/birch/src", "/home/dev/birch/lib");
  expect(pane.docs.map((d) => d.path)).toEqual(["/home/dev/birch/lib/a.py", "/home/dev/birch/src2/b.py"]);
  expect(pane.docs[0].id).not.toBe(old); // the viewer is built again for the new path
  store.renameDocs(null, "/home/dev/birch/src2/b.py", "/home/dev/birch/src2/c.py");
  expect(pane.docs[1].title).toBe("c.py");
  expect(pane.activeDocId).toBe(pane.docs[1].id);
});

it("going to a pane that zoom hides ends the zoom", () => {
  store.selectSpace(store.addSpace("cedar", null, "/home/dev/cedar").id);
  const open = (address: string) => {
    store.openTerminalPane({ title: "sh", address, machine: null, cwd: "/home/dev/cedar", isAgent: false });
    return store.activeView()!.activePaneId!;
  };
  const a = open("p1");
  open("p2");
  store.toggleZoomPane();
  open("p1"); // already open: Alt+Down and Ctrl+P go there
  expect(store.activeView()!.activePaneId).toBe(a);
  expect(store.activeView()!.zoomedPaneId ?? null).toBeNull();
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

import { api } from "../api";
import { store } from "../store";
import { openSpaceModal } from "../ui/space_modal";

const flush = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
};
const missing = (p: string) => new Error(`ls: cannot access '${p}': No such file or directory`);

describe("New Space dialog", () => {
  let created: string[];
  let tree: Record<string, string[]>;

  beforeEach(() => {
    document.body.innerHTML = "";
    created = [];
    tree = {
      "/home/test": ["research/", "notes.txt", ".hidden/"],
      "/home/test/research": ["atlas/", "birch/"],
      "/home/test/research/atlas": [],
      "/home/test/research/birch": [],
    };
    vi.spyOn(api, "frequentDirs").mockResolvedValue(["/home/test/research/birch", "/home/test/research/gone"]);
    vi.spyOn(api, "listDir").mockImplementation(async (p: string) => {
      if (!(p in tree)) throw missing(p);
      return tree[p];
    });
    vi.spyOn(api, "fsMkdir").mockImplementation(async (p: string) => {
      created.push(p);
      tree[p] = [];
      const parent = p.slice(0, p.lastIndexOf("/"));
      tree[parent]?.push(`${p.slice(p.lastIndexOf("/") + 1)}/`);
    });
  });
  afterEach(() => vi.restoreAllMocks());

  const path = () => document.querySelector<HTMLInputElement>(".space-form input")!;
  const openBtn = () => document.querySelector<HTMLButtonElement>(".modal-foot .btn.primary")!;
  const rows = () => [...document.querySelectorAll<HTMLElement>(".modal-list .list-item")].map((r) => r.textContent!.trim());
  const row = (label: string) =>
    [...document.querySelectorAll<HTMLElement>(".modal-list .list-item")].find((r) => r.textContent!.trim() === label)!;

  it("lists subfolders only, enters a folder on click, and the button names it", async () => {
    const onSubmit = vi.fn();
    openSpaceModal({ homeDir: "/home/test", onSubmit });
    await flush();
    expect(rows()).toEqual(["..", "research", "New folder"]);
    row("research").click();
    await flush();
    row("atlas").click();
    await flush();
    expect(path().value).toBe("/home/test/research/atlas");
    expect(openBtn().textContent).toBe("Open atlas");
    openBtn().click();
    await flush();
    expect(onSubmit).toHaveBeenCalledWith("atlas", null, "/home/test/research/atlas");
  });

  it("typing after the folder filters its subfolders", async () => {
    openSpaceModal({ homeDir: "/home/test/research", onSubmit: vi.fn() });
    await flush();
    path().value = "/home/test/research/bir";
    path().dispatchEvent(new Event("input"));
    expect(rows()).toEqual(["..", "birch", "New folder"]);
    expect(openBtn().textContent).toBe("Open bir");
  });

  it("New folder creates the folder and enters it; Open then opens it", async () => {
    const onSubmit = vi.fn();
    openSpaceModal({ homeDir: "/home/test/research", onSubmit });
    await flush();
    row("New folder").click();
    const input = document.querySelector<HTMLInputElement>(".modal-list .tree-inline-input")!;
    input.value = "new-proj";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await flush();
    expect(created).toEqual(["/home/test/research/new-proj"]);
    expect(openBtn().textContent).toBe("Open new-proj");
    openBtn().click();
    await flush();
    expect(onSubmit).toHaveBeenCalledWith("new-proj", null, "/home/test/research/new-proj");
  });

  it("Temporary folder makes one on the chosen machine and opens it", async () => {
    const make = vi.spyOn(api, "fsMktemp").mockResolvedValue("/tmp/tmp-a1B2c3");
    const onSubmit = vi.fn();
    openSpaceModal({ homeDir: "/home/test", defaultMachine: "box", onSubmit });
    await flush();
    document.querySelector<HTMLButtonElement>(".space-temp")!.click();
    await flush();
    expect(make).toHaveBeenCalledWith("box");
    expect(onSubmit).toHaveBeenCalledWith("tmp-a1B2c3", "box", "/tmp/tmp-a1B2c3");
    expect(document.querySelector(".space-modal")).toBeNull();
  });

  it("shows the recent folders of the selected machine only", async () => {
    vi.spyOn(api, "frequentDirs").mockImplementation(async (m) =>
      m === "devbox" ? ["/home/test/research/atlas"] : ["/home/test/research/birch"],
    );
    store.state.spaces = store.state.spaces.filter((s) => s.machine !== "devbox");
    store.state.machines = [{ name: "devbox", state: "connected" }];
    openSpaceModal({ homeDir: "/home/test", onSubmit: vi.fn() });
    await flush();
    const recent = () => [...document.querySelectorAll(".space-recent-item .label")].map((r) => r.textContent);
    expect(recent()).toEqual(["birch"]);
    document.querySelector<HTMLElement>(".space-host")!.click();
    tree["~"] = [];
    document.querySelectorAll<HTMLElement>(".ctx-item")[1].click();
    await flush();
    expect(recent()).toEqual(["atlas"]);
    store.state.machines = [];
  });

  it("hides recent and temporary folders while the user browses", async () => {
    openSpaceModal({ homeDir: "/home/test", onSubmit: vi.fn() });
    await flush();
    const hidden = () => [".space-recent", ".space-temp"].map((c) => document.querySelector<HTMLElement>(c)!.hidden);
    expect(hidden()).toEqual([false, false]);
    row("research").click();
    await flush();
    expect(hidden()).toEqual([true, true]);
    row("..").click();
    await flush();
    expect(hidden()).toEqual([false, false]);
  });

  // Regression: the folder list arrived while the user typed on, and put the shorter path back.
  it("does not change the path while the user types", async () => {
    openSpaceModal({ homeDir: "/home/test", onSubmit: vi.fn() });
    await flush();
    path().value = "/home/test/research/";
    path().dispatchEvent(new Event("input"));
    path().value = "/home/test/research/at";
    path().dispatchEvent(new Event("input"));
    await flush();
    expect(path().value).toBe("/home/test/research/at");
    expect(rows()).toEqual(["..", "atlas", "New folder"]);
  });

  it("New folder refuses names with a path in them", async () => {
    openSpaceModal({ homeDir: "/home/test", onSubmit: vi.fn() });
    await flush();
    row("New folder").click();
    const input = document.querySelector<HTMLInputElement>(".modal-list .tree-inline-input")!;
    input.value = "../etc";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await flush();
    expect(created).toEqual([]);
  });

  // Regression: a Space was created for a folder that did not exist.
  it("a typed missing folder is only opened after the user creates it", async () => {
    const onSubmit = vi.fn();
    openSpaceModal({ homeDir: "/home/test", onSubmit });
    await flush();
    path().value = "/home/test/gone";
    openBtn().click();
    await flush();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(document.querySelector(".space-foot-msg")!.textContent).toContain("/home/test/gone does not exist");
    [...document.querySelectorAll<HTMLButtonElement>(".space-foot-msg button")].find((b) => b.textContent === "Create folder")!.click();
    await flush();
    expect(created).toEqual(["/home/test/gone"]);
    expect(onSubmit).toHaveBeenCalledWith("gone", null, "/home/test/gone");
  });

  it("recent is at the top, shows existing folders that are not Spaces, and opens on click", async () => {
    store.addSpace("atlas", null, "/home/test/research/atlas");
    const onSubmit = vi.fn();
    openSpaceModal({ homeDir: "/home/test", onSubmit });
    await flush();
    expect(document.querySelector(".space-scroll")!.children[0].className).toBe("space-recent");
    const items = [...document.querySelectorAll<HTMLElement>(".space-recent-item")];
    const labels = items.map((b) => b.textContent!.trim());
    expect(labels).toContain("birch~/research");
    expect(labels.some((l) => l!.startsWith("gone"))).toBe(false);
    expect(labels.some((l) => l!.startsWith("atlas"))).toBe(false);
    items.find((b) => b.textContent!.trim() === "birch~/research")!.click();
    await flush();
    expect(onSubmit).toHaveBeenCalledWith("birch", null, "/home/test/research/birch");
  });

  it("a folder under ~ on a machine is saved as a full path, and an automatic name follows it", async () => {
    tree["~"] = ["research/"];
    tree["~/research"] = [];
    vi.spyOn(api, "fullFolder").mockImplementation(async (p: string) => p.replace("~", "/home/dev"));
    const sp = store.addHomeSpace("devbox", "/home/test");
    const onSubmit = vi.fn();
    openSpaceModal({ homeDir: "/home/test", editSpace: sp, onSubmit });
    await flush();
    row("research").click();
    await flush();
    openBtn().click();
    await flush();
    expect(onSubmit).toHaveBeenCalledWith("research", "devbox", "/home/dev/research");
    store.renameSpace(sp.id, "my notes");
    expect(store.nameInFolder(sp, "/home/dev/research")).toBe("my notes");
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
import { api } from "../api";
import { store } from "../store";
import { matchNames, splitPathQuery, toggleQuickOpen } from "../ui/quick_open";

const TREE: Record<string, string[]> = {
  "/home/dev": [".zshrc", "data", "notes.md", "projects/"],
  "/home/dev/projects": ["atlas/", "todo.txt"],
  "/home/dev/data/": ["big.csv"],
  "/home/dev/data": ["big.csv"],
};

describe("a path in Ctrl+P", () => {
  const onOpenFile = vi.fn();
  let list: ReturnType<typeof vi.spyOn>;
  const input = () => document.querySelector<HTMLInputElement>(".quick-open-input")!;
  const labels = () => [...document.querySelectorAll(".qo-label")].map((e) => e.textContent);
  const wait = () => vi.advanceTimersByTimeAsync(100);
  const type = async (text: string) => {
    input().value = text;
    input().dispatchEvent(new Event("input"));
    await wait();
  };
  const press = async (key: string) => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true }));
    await wait();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    onOpenFile.mockClear();
    vi.spyOn(api, "fullFolder").mockResolvedValue("/home/dev");
    list = vi.spyOn(api, "listDir").mockImplementation(async (p) => {
      if (!TREE[p]) throw new Error("not a folder");
      return TREE[p];
    });
    store.addSpace("atlas", "devbox", "/srv/atlas");
    toggleQuickOpen("", { homeDir: "/home/local", onOpenFile } as never);
  });
  afterEach(async () => {
    if (input()) await press("Escape");
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("lists the home folder of the Space's machine, and Enter goes into a folder and opens a file", async () => {
    await type("~/");
    expect(list).toHaveBeenCalledWith("/home/dev", "devbox");
    expect(labels()).toEqual(["data", "notes.md", "projects", ".zshrc"]);
    await type("~/pro");
    expect(labels()).toEqual(["projects"]);
    await press("Enter");
    expect(input().value).toBe("~/projects/");
    expect(labels()).toEqual(["atlas", "todo.txt"]);
    await type("~/projects/todo.txt:12");
    await press("Enter");
    // The full path: the same file under two names would open twice.
    expect(onOpenFile).toHaveBeenCalledWith("/home/dev/projects/todo.txt", "devbox", { split: false, preview: false, line: 12 });
    expect(input()).toBeNull();
    expect(list).toHaveBeenCalledTimes(2); // each folder once
  });

  it("goes into a link to a folder, and Tab completes", async () => {
    await type("~/da");
    await press("Enter");
    expect(input().value).toBe("~/data/");
    expect(labels()).toEqual(["big.csv"]);
    await press("Tab");
    expect(input().value).toBe("~/data/big.csv");
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it("says when a folder cannot be read", async () => {
    await type("/nope/");
    expect(document.querySelector(".modal-empty")!.textContent).toBe("This folder does not exist or cannot be read");
  });

  it("splits a path and ranks names", () => {
    expect(splitPathQuery("~", "/home/dev")).toEqual({ dir: "/home/dev", name: "" });
    expect(splitPathQuery("~/a//b/../c", "/home/dev")).toEqual({ dir: "/home/dev/a", name: "c" });
    expect(splitPathQuery("/et", "/home/dev")).toEqual({ dir: "/", name: "et" });
    expect(matchNames([".bashrc", "my-bash", "bash/", "x"], "bash")).toEqual(["bash/", "my-bash", ".bashrc"]);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
let stat: () => unknown = () => "1:1";
const reads = vi.fn(async (): Promise<unknown> => btoa("picture"));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string) => (cmd === "file_stat" ? stat() : cmd.startsWith("file_read") ? reads() : {}),
  Channel: class {},
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
import { api } from "../api";
import { syncWithDisk } from "../panes/disk_sync";
import { registerImagePane } from "../panes/image";
import { getPanePlugin } from "../panes/registry";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());
const throwing = (text: string) => () => {
  throw text;
};

describe("an open text file", () => {
  it("says that the file was deleted, not for a short gap or a lost machine, and takes it back", async () => {
    const missing = vi.fn();
    vi.spyOn(api, "fileReadText").mockResolvedValue("a");
    const s = syncWithDisk({ path: "/a", machine: null, base: () => "a", isDirty: () => false, apply() {}, conflict() {}, missing });
    stat = throwing("machine devbox is not connected");
    await vi.advanceTimersByTimeAsync(6000);
    stat = throwing("/a: No such file or directory (os error 2)");
    await vi.advanceTimersByTimeAsync(2000);
    stat = () => "1:1"; // a program replaced the file
    await vi.advanceTimersByTimeAsync(2000);
    expect(missing).not.toHaveBeenCalled();
    stat = throwing("stat: cannot statx '/a': No such file or directory"); // from a remote machine
    await vi.advanceTimersByTimeAsync(6000);
    expect(missing.mock.calls).toEqual([[true]]);
    stat = () => "2:1";
    await vi.advanceTimersByTimeAsync(2000);
    expect(missing.mock.calls).toEqual([[true], [false]]);
    s.dispose();
  });

  it("tries a failed first load again while it is visible", async () => {
    const retry = vi.fn();
    const s = syncWithDisk({ path: "/a", machine: "devbox", base: () => null, isDirty: () => false, apply() {}, conflict() {}, retry });
    await vi.advanceTimersByTimeAsync(5000);
    expect(retry).toHaveBeenCalledTimes(1);
    s.setVisible(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(retry).toHaveBeenCalledTimes(1);
    s.dispose();
  });
});

it("an open image shows the new version of its file, only while visible", async () => {
  URL.createObjectURL = vi.fn(() => `blob:${Math.random()}`);
  URL.revokeObjectURL = vi.fn();
  registerImagePane();
  stat = () => "1:2";
  const box = document.createElement("div");
  const pane = getPanePlugin("image")!.mount(box, { id: "i", type: "image", title: "a.png", props: { path: "/a.png", machine: null } }, {} as never);
  await vi.advanceTimersByTimeAsync(0);
  const img = box.querySelector("img")!;
  const first = img.src;
  await vi.advanceTimersByTimeAsync(4000);
  expect(img.src).toBe(first);
  pane.setVisible!(false);
  stat = () => "2:2";
  await vi.advanceTimersByTimeAsync(4000);
  expect(img.src).toBe(first);
  pane.setVisible!(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(box.querySelector("img")).toBe(img); // the same element: zoom and place stay
  expect(img.src).not.toBe(first);
  const n = reads.mock.calls.length;
  pane.dispose();
  stat = () => "3:2";
  await vi.advanceTimersByTimeAsync(6000);
  expect(reads.mock.calls.length).toBe(n);
});

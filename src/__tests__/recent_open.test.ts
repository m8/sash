import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
import { store } from "../store";
import { recordRecentFile, toggleQuickOpen } from "../ui/quick_open";

const labels = () => [...document.querySelectorAll(".qo-label")].map((e) => e.textContent);
const press = (key: string) => window.dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true }));
const actions = { homeDir: "/home/dev", onOpenFile: vi.fn(), onOpenSettings: vi.fn() } as never;

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  localStorage.clear();
  store.addSpace("atlas", "devbox", "/srv/atlas");
});
afterEach(() => {
  press("Escape");
  vi.useRealTimers();
});

it("Ctrl+P starts with the files and commands used last, the newest first", () => {
  const open = (path: string, machine = "devbox") => {
    vi.advanceTimersByTime(1000);
    recordRecentFile(path, machine);
  };
  // Opened often, but long ago: it is not the newest.
  for (let i = 0; i < 5; i++) open("/srv/atlas/often.ts");
  open("/srv/atlas/src/a.ts");
  open("/home/dev/notes.md"); // outside the Space's folder
  open("/srv/other.ts", "box3"); // another machine
  toggleQuickOpen(">", actions);
  const input = document.querySelector<HTMLInputElement>(".quick-open-input")!;
  input.value = ">settings: open";
  input.dispatchEvent(new Event("input"));
  vi.advanceTimersByTime(1000);
  press("Enter");
  open("/srv/atlas/front.ts");
  store.openDoc({ kind: "editor", title: "front.ts", path: "/srv/atlas/front.ts", machine: "devbox" });

  toggleQuickOpen("", actions);
  expect(labels().slice(0, 4)).toEqual(["Settings: Open Settings", "notes.md", "a.ts", "often.ts"]);
  expect(labels().filter((l) => l === "a.ts")).toHaveLength(1);
  press("Escape");
  toggleQuickOpen(">", actions);
  expect(labels()[0]).toBe("Settings: Open Settings");
  expect(labels().filter((l) => l === "Settings: Open Settings")).toHaveLength(1);
});

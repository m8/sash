import { beforeEach, describe, expect, it, vi } from "vitest";
const invokeMock = vi.fn(async (cmd: string): Promise<unknown> => (cmd === "find_files" ? ["tests/test_a.py", "tests/test_b.py"] : []));
vi.mock("@tauri-apps/api/core", () => ({ invoke: (cmd: string) => invokeMock(cmd), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
import { confirmDialog } from "../ui/dialogs";
import { fileErrorText, errorText } from "../ui/error_text";
import { focusPaneAfterClicks, setPaneFocus } from "../ui/focus";
import { h } from "../ui/dom";
import { blockBrowserMenu, createMenu } from "../ui/menu";
import { toggleQuickOpen } from "../ui/quick_open";
import { toggleSettingsModal } from "../ui/settings_modal";
import { toggleShortcutsModal } from "../ui/shortcuts";

const later = (ms = 5) => new Promise((r) => setTimeout(r, ms));
/** Sends a key to the element with the keyboard, as the browser does. */
const press = (key: string) => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));

let term: HTMLTextAreaElement;
let got: string[];
beforeEach(() => {
  document.body.innerHTML = "";
  term = h("textarea", "xterm-helper-textarea");
  got = [];
  term.addEventListener("keydown", (e) => got.push(e.key));
  document.body.append(term);
  term.focus();
  setPaneFocus(() => term.focus());
});

describe("the keyboard comes back to the pane", () => {
  it("after Escape in Ctrl+P", async () => {
    toggleQuickOpen("", { homeDir: "/home/dev" } as never);
    expect(document.activeElement).not.toBe(term);
    press("Escape");
    await later();
    expect(document.activeElement).toBe(term);
  });

  it("after a dialog, and back to a text field when the dialog came from one", async () => {
    let answer = confirmDialog({ title: "T", message: "M" });
    press("Escape");
    await answer;
    await later();
    expect(document.activeElement).toBe(term);
    const field = h("input");
    document.body.append(field);
    field.focus();
    answer = confirmDialog({ title: "T", message: "M" });
    press("Escape");
    await answer;
    await later();
    expect(document.activeElement).toBe(field);
  });

  it("after a click on a button, but not while a menu is open", async () => {
    const stop = focusPaneAfterClicks();
    const button = h("button");
    document.body.append(button);
    button.focus();
    const menu = createMenu(() => menu.el.remove(), { left: 0 });
    document.body.append(menu.el);
    window.dispatchEvent(new MouseEvent("mouseup", { button: 0 }));
    await later();
    expect(document.activeElement).toBe(button);
    menu.el.remove();
    window.dispatchEvent(new MouseEvent("mouseup", { button: 0 }));
    await later();
    expect(document.activeElement).toBe(term);
    stop();
  });
});

describe("keys do not reach the terminal behind a window", () => {
  it("Keyboard Shortcuts and Settings take the keyboard, and Escape closes them", async () => {
    for (const open of [toggleShortcutsModal, () => toggleSettingsModal()]) {
      open();
      press("a");
      press("Escape");
      expect(document.querySelector(".modal-backdrop")).toBeNull();
      await later();
      expect(document.activeElement).toBe(term);
    }
    expect(got).toEqual([]);
  });

  it("Escape in a question above Settings closes only the question", async () => {
    toggleSettingsModal();
    const answer = confirmDialog({ title: "T", message: "M" });
    press("Escape");
    expect(await answer).toBe(false);
    expect(document.querySelectorAll(".modal-backdrop").length).toBe(1);
    press("Escape");
    expect(document.querySelector(".modal-backdrop")).toBeNull();
  });
});

describe("menus", () => {
  const open = () => {
    const menu = createMenu(() => menu.el.remove(), { left: 0 });
    document.body.append(menu.el);
    return menu.el;
  };
  it("Escape closes the menu, and the terminal does not get the key", () => {
    open();
    press("Escape");
    expect(document.querySelector(".ctx-menu")).toBeNull();
    expect(got).toEqual([]);
    press("Escape");
    expect(got).toEqual(["Escape"]);
  });
  it("a new menu closes the old one", () => {
    const first = open();
    const second = open();
    expect([...document.querySelectorAll(".ctx-menu")]).toEqual([second]);
    expect(first.isConnected).toBe(false);
  });
  it("the browser menu with Reload is blocked, except in text fields", () => {
    window.addEventListener("contextmenu", blockBrowserMenu);
    const div = h("div");
    document.body.append(div);
    const click = (el: HTMLElement) => el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    expect(click(div)).toBe(false);
    expect(click(term)).toBe(true);
    window.removeEventListener("contextmenu", blockBrowserMenu);
  });
});

it("Ctrl+P: a resting mouse does not take the selection, a moving one does", async () => {
  toggleQuickOpen(">", { homeDir: "/home/dev" } as never);
  await later();
  const rows = () => [...document.querySelectorAll<HTMLElement>(".quick-open-item")];
  const at = () => rows().findIndex((r) => r.classList.contains("selected"));
  const move = (x: number) => rows()[2].dispatchEvent(new MouseEvent("mousemove", { clientX: x, clientY: 9 }));
  rows()[2].dispatchEvent(new MouseEvent("mouseenter"));
  move(5);
  move(5);
  expect(at()).toBe(0);
  move(6);
  expect(at()).toBe(2);
  press("Escape");
});

it("errors say the reason first", () => {
  expect(errorText('Upload failed: {"error":{"kind":"unavailable","message":"devbox is not connected"}}')).toBe("Upload failed: devbox is not connected");
  expect(fileErrorText("/home/dev/atlas/a.txt: Permission denied (os error 13)")).toBe("No permission for this file");
  expect(fileErrorText("/home/dev/a.bin: stream did not contain valid UTF-8")).toBe("Not a UTF-8 text file");
  expect(fileErrorText("/home/dev/a: Is a directory (os error 21)")).toBe("Is a directory (os error 21)");
});

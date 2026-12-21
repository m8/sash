import { afterEach, describe, expect, it } from "vitest";
import { choiceDialog, confirmDialog, promptDialog } from "../ui/dialogs";

const press = (key: string) => window.dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true }));
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>(".dialog-foot .btn")].find((b) => b.textContent === label)!;

describe("dialogs", () => {
  afterEach(() => {
    expect(document.querySelector(".modal-backdrop")).toBeNull();
  });

  it("confirm: Enter accepts; Escape, Cancel and a click outside refuse", async () => {
    const opts = { title: "T", message: "M" };
    let answer = confirmDialog(opts);
    press("Enter");
    expect(await answer).toBe(true);
    answer = confirmDialog(opts);
    press("Escape");
    expect(await answer).toBe(false);
    answer = confirmDialog(opts);
    button("Cancel").click();
    expect(await answer).toBe(false);
    answer = confirmDialog(opts);
    document.querySelector<HTMLElement>(".modal-backdrop")!.click();
    expect(await answer).toBe(false);
  });

  it("prompt: returns the typed text, or null when cancelled", async () => {
    let answer = promptDialog({ title: "T", defaultValue: "old" });
    document.querySelector<HTMLInputElement>(".dialog-input")!.value = "new";
    press("Enter");
    expect(await answer).toBe("new");
    answer = promptDialog({ title: "T" });
    press("Escape");
    expect(await answer).toBeNull();
  });

  it("choice: returns the chosen id, and Enter alone chooses nothing", async () => {
    const answer = choiceDialog({ title: "T", message: "M", choices: [{ id: "a", label: "A" }, { id: "b", label: "B" }] });
    press("Enter");
    expect(document.querySelector(".modal-backdrop")).not.toBeNull();
    button("B").click();
    expect(await answer).toBe("b");
  });
});

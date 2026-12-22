import { afterEach, describe, expect, it, vi } from "vitest";
import { smoothDragSelect } from "../panes/drag_select";

const fire = (target: EventTarget, type: string, button = 0) => {
  const e = new Event(type, { bubbles: true });
  Object.defineProperty(e, "button", { value: button });
  target.dispatchEvent(e);
};

describe("selecting text with the mouse", () => {
  afterEach(() => vi.restoreAllMocks());
  const setup = () => {
    const node = document.createElement("div");
    const field = document.createElement("textarea");
    field.className = "inputarea";
    node.append(field);
    document.body.append(node);
    const real = vi.spyOn(HTMLTextAreaElement.prototype, "setSelectionRange").mockImplementation(() => {});
    return { node, field, real, stop: smoothDragSelect({ getDomNode: () => node }) };
  };

  it("holds the slow call back during a drag and makes only the last one", () => {
    const { node, field, real, stop } = setup();
    fire(node, "pointerdown");
    for (let i = 1; i < 6; i++) {
      fire(node, "pointermove");
      field.setSelectionRange(0, i); // Monaco, for each step
    }
    fire(field, "blur"); // focus inside the page is not the end
    expect(real).not.toHaveBeenCalled();
    fire(window, "pointerup"); // also outside the editor
    expect(real.mock.calls).toEqual([[0, 5]]);
    fire(node, "pointermove");
    field.setSelectionRange(1, 2);
    expect(real).toHaveBeenCalledTimes(2);
    stop();
  });

  it("leaves clicks, other buttons and plain moves alone", () => {
    const { node, field, real, stop } = setup();
    fire(node, "pointerdown");
    field.setSelectionRange(3, 3);
    fire(node, "pointerup");
    fire(node, "pointerdown", 2);
    fire(node, "pointermove");
    field.setSelectionRange(4, 4);
    expect(real).toHaveBeenCalledTimes(2);
    stop();
  });

  it("ends when the window loses the focus or the editor closes, and leaves no listener behind", () => {
    const { node, field, real, stop } = setup();
    fire(node, "pointerdown");
    fire(node, "pointermove");
    field.setSelectionRange(0, 7);
    fire(window, "blur");
    expect(real.mock.calls).toEqual([[0, 7]]);
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    fire(node, "pointerdown");
    fire(node, "pointermove");
    stop();
    expect(add.mock.calls.length).toBeGreaterThan(0);
    for (const [type] of add.mock.calls) expect(remove.mock.calls.map((c) => c[0])).toContain(type);
    field.setSelectionRange(0, 1);
    expect(real).toHaveBeenCalledTimes(2);
  });
});

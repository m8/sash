import { describe, expect, it, vi } from "vitest";
import { createMenu } from "../ui/menu";

describe("context menu", () => {
  it("shows a shortcut hint at the right, and the click still runs the action", () => {
    const action = vi.fn();
    const close = vi.fn();
    const { el, item } = createMenu(close, { left: 0, top: 0 });
    item("Close Pane", action, "danger", "Ctrl+Shift+X");
    item("Copy Address", vi.fn());
    const [withKeys, plain] = [...el.querySelectorAll<HTMLElement>(".ctx-item")];
    expect(withKeys.querySelector(".ctx-label")!.textContent).toBe("Close Pane");
    expect(withKeys.querySelector(".ctx-keys")!.textContent).toBe("Ctrl+Shift+X");
    expect(withKeys.classList.contains("danger")).toBe(true);
    expect(plain.querySelector(".ctx-keys")).toBeNull();
    expect(plain.textContent).toBe("Copy Address");
    withKeys.click();
    expect(close).toHaveBeenCalled();
    expect(action).toHaveBeenCalled();
  });
});

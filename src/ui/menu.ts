import { h } from "./dom";

/**
 * A context menu. `close` is the owner's way to close it: it runs before an item's action.
 * The owner adds `el` to the page.
 */
export function createMenu(
  close: () => void,
  pos: { left: number; top?: number; bottom?: number },
  className = "",
) {
  const el = h("div", `ctx-menu ${className}`.trim());
  for (const [side, px] of Object.entries(pos)) el.style.setProperty(side, `${px}px`);
  return {
    el,
    /** `keys` shows the item's keyboard shortcut in grey at the right edge, as VS Code does. */
    item: (content: string | { innerHTML: string; title?: string }, action: () => void, className = "", keys = "") => {
      const props = typeof content === "string" ? { textContent: content } : content;
      const item = h("div", `ctx-item ${className}`.trim(), props);
      if (keys) {
        const label = h("span", "ctx-label");
        label.append(...item.childNodes);
        item.append(label, h("span", "ctx-keys", { textContent: keys }));
      }
      item.onclick = (e) => {
        e.stopPropagation();
        close();
        action();
      };
      el.appendChild(item);
    },
    /** A line between two groups. Not at the top, and never two in a row. */
    sep: () => {
      if (el.lastElementChild && !el.lastElementChild.classList.contains("ctx-sep")) el.appendChild(h("div", "ctx-sep"));
    },
  };
}

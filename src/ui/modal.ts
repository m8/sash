import { h } from "./dom";
import { keepFocus } from "./focus";
import { uiIcon } from "./icons";

/**
 * Opens a dialog frame: title bar with a close button, and closing with Escape or a click outside.
 * With `capture: false`, fields inside the dialog get Escape first.
 */
export function openModal(
  className: string,
  title: string,
  { onClose, onEnter, capture = true }: { onClose?: () => void; onEnter?: () => void; capture?: boolean } = {},
) {
  const backdrop = h("div", "modal-backdrop");
  const modal = h("div", `modal ${className}`, { tabIndex: -1 });
  const giveFocusBack = keepFocus();
  const bar = h("div", "modal-titlebar");
  const closeBtn = h("button", "icon-btn", { innerHTML: uiIcon("close", 14) });
  bar.append(h("span", "", { textContent: title }), closeBtn);
  modal.append(bar);
  backdrop.append(modal);
  document.body.append(backdrop);
  modal.focus({ preventScroll: true }); // else keys still go to the terminal behind it

  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    window.removeEventListener("keydown", onKey, capture);
    backdrop.remove();
    giveFocusBack();
    onClose?.();
  };
  const onKey = (e: KeyboardEvent) => {
    const action = e.key === "Escape" ? close : e.key === "Enter" ? onEnter : undefined;
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    action();
  };
  window.addEventListener("keydown", onKey, capture);
  closeBtn.onclick = close;
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });
  return { modal, bar, closeBtn, close };
}

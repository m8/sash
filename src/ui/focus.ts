import { isTextField } from "./dom";

// The element with the keyboard often leaves the page (a closed dialog, a rebuilt list) or is only a
// button. Typing would then go nowhere, although a pane is still marked as active.

let focusPane: () => void = () => {};

/** The app shell tells here how to focus the active pane. */
export const setPaneFocus = (fn: () => void) => void (focusPane = fn);

/** Gives the keyboard to `back` when it is a text field, else to the active pane. Not when something has it. */
function giveBack(back: Element | null) {
  const now = document.activeElement;
  if (now && now !== document.body && now.isConnected) return;
  const dialogs = document.querySelectorAll<HTMLElement>(".modal-backdrop");
  const dialog = dialogs[dialogs.length - 1];
  if (back instanceof HTMLElement && back.isConnected && (dialog ? dialog.contains(back) : isTextField(back))) {
    back.focus({ preventScroll: true });
    if (document.activeElement === back) return;
  }
  if (dialog) dialog.querySelector<HTMLElement>(".modal")?.focus({ preventScroll: true });
  else focusPane();
}

/** Call when a dialog opens. The returned function gives the keyboard back after it closed. */
export function keepFocus(): () => void {
  const back = document.activeElement;
  // Later: what the dialog started (another dialog, a file) may take the keyboard itself.
  return () => void window.setTimeout(() => giveBack(back), 0);
}

/** Escape in a field of a side panel: back to the active pane. */
export function leaveField(field: HTMLElement) {
  field.blur();
  focusPane();
}

/** After a click on a title bar, a tab, a Space or a button, typing goes on in the active pane. */
export function focusPaneAfterClicks(): () => void {
  const onUp = (e: MouseEvent) => {
    if (e.button !== 0) return;
    window.setTimeout(() => {
      if (document.querySelector(".modal-backdrop, .ctx-menu")) return;
      const now = document.activeElement;
      if (!now || now === document.body || now.tagName === "BUTTON") focusPane();
    }, 0);
  };
  window.addEventListener("mouseup", onUp, true);
  return () => window.removeEventListener("mouseup", onUp, true);
}

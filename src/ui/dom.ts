/** Creates an element with its class and properties. Escape data that goes into `innerHTML` (see `html.ts`). */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  props: Partial<HTMLElementTagNameMap[K]> = {},
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  return Object.assign(el, props);
}

/** The text area of a Monaco editor, not its find or rename input. */
export function isEditorBody(el: HTMLElement | null): boolean {
  return Boolean(el?.closest(".monaco-editor")) && !el?.closest(".find-widget, .monaco-inputbox, .rename-box");
}

/** True for a text field that must not lose the keyboard. Terminals and editors are panes: focus may leave them. */
export function isTextField(el: HTMLElement | null): boolean {
  if (!el || el.classList.contains("xterm-helper-textarea") || isEditorBody(el)) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || Boolean(el.isContentEditable);
}

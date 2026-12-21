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

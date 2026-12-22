/**
 * Monaco copies the selection into a hidden text field. When a script selects text there, WebKitGTK also
 * writes it to the middle-click clipboard, which takes 14 to 18 ms: a whole frame for every step of a mouse
 * selection. This holds the call back while the mouse drags, and makes only the last one, at the end.
 */
export function smoothDragSelect(editor: { getDomNode(): HTMLElement | null }): () => void {
  const node = editor.getDomNode();
  if (!node) return () => {};
  let field: HTMLTextAreaElement | null = null;
  let last: Parameters<HTMLTextAreaElement["setSelectionRange"]> | null = null;

  // From the first move on, so that a click works as before.
  const onMove = () => {
    if (field) return;
    field = node.querySelector<HTMLTextAreaElement>("textarea.inputarea");
    if (field) field.setSelectionRange = (...args) => void (last = args);
  };
  const stop = (e?: Event) => {
    if (e?.type === "blur" && e.target instanceof Node) return; // focus moved inside the page
    window.removeEventListener("pointermove", onMove, true);
    for (const end of ["pointerup", "pointercancel", "blur"]) window.removeEventListener(end, stop, true);
    if (!field) return;
    delete (field as Partial<HTMLTextAreaElement>).setSelectionRange; // the browser's own again
    if (last) field.setSelectionRange(...last);
    field = last = null;
  };
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    window.addEventListener("pointermove", onMove, true);
    for (const end of ["pointerup", "pointercancel", "blur"]) window.addEventListener(end, stop, true);
  };
  node.addEventListener("pointerdown", onDown, true);
  return () => {
    node.removeEventListener("pointerdown", onDown, true);
    last = null;
    stop();
  };
}

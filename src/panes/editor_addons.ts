import type { editor } from "monaco-editor";

/** What an extension gets for each open text editor. */
export interface EditorHandle {
  editor: editor.IStandaloneCodeEditor;
  /** The editor pane, a vertical flex column: an extension may append a bar to it. */
  el: HTMLElement;
  save: () => Promise<boolean>;
  close: () => void;
}

/** Called for each open editor, now and later. Returns its cleanup. */
export type EditorAddon = (h: EditorHandle) => () => void;

const addons = new Set<EditorAddon>();
const open = new Map<EditorHandle, Map<EditorAddon, () => void>>();

export function registerEditorAddon(addon: EditorAddon): () => void {
  addons.add(addon);
  for (const [h, active] of open) active.set(addon, addon(h));
  return () => {
    addons.delete(addon);
    for (const active of open.values()) {
      active.get(addon)?.();
      active.delete(addon);
    }
  };
}

export function attachEditorAddons(h: EditorHandle): () => void {
  const active = new Map<EditorAddon, () => void>();
  open.set(h, active);
  for (const addon of addons) active.set(addon, addon(h));
  return () => {
    open.delete(h);
    for (const cleanup of active.values()) cleanup();
  };
}

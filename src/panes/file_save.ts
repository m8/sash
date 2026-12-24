import { api } from "../api";
import { settings } from "../settings";
import { confirmDialog } from "../ui/dialogs";

/** True only when the machine answered that the file does not exist (not for connection errors). */
export function isMissingFile(err: unknown): boolean {
  return /\(os error 2\)|\bno file \//.test(String(err));
}

/**
 * Writes `text`, but asks first when the file on disk is no longer `base`, the content it had when it
 * was loaded (agents edit the same files). Returns false when the user cancels; throws on errors.
 * `quiet` (auto save) never asks: it leaves a changed or deleted file alone and returns false.
 */
export async function saveChecked(path: string, machine: string | null, base: string, text: string, quiet = false): Promise<boolean> {
  const read = async () => {
    try {
      return await api.fileReadText(path, machine);
    } catch (err) {
      if (!isMissingFile(err)) throw err;
      return null;
    }
  };
  let known: string | null = base;
  // Read again after each answer: the file can change while the question is open.
  for (let disk = await read(); disk !== known && disk !== text; disk = await read()) {
    if (quiet) return false;
    const ok = await confirmDialog({
      title: disk === null ? "File Was Deleted" : "File Changed on Disk",
      message:
        disk === null
          ? "This file no longer exists. Save it again?"
          : "Something else changed this file after you opened it. Overwrite those changes?",
      detail: path,
      confirmLabel: disk === null ? "Save" : "Overwrite",
      danger: disk !== null,
    });
    if (!ok) return false;
    known = disk;
  }
  await api.fileWriteText(path, text, machine);
  return true;
}

/**
 * Ctrl+S inside `el` runs `save`. Monaco's own `addCommand` is one binding for all editors: the editor
 * that was opened last got the key, so Ctrl+S in any other editor saved nothing. Returns the remover.
 */
export function onSaveKey(el: HTMLElement, save: () => void): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "s") return;
    e.preventDefault();
    e.stopPropagation();
    save();
  };
  el.addEventListener("keydown", onKey, true);
  return () => el.removeEventListener("keydown", onKey, true);
}

const BOM = "\uFEFF";

/** `text` with the invisible mark at the start of `disk` (UTF-8 BOM), which Monaco leaves out. */
export const keepBom = (disk: string, text: string) => (disk.startsWith(BOM) && !text.startsWith(BOM) ? BOM + text : text);

/** The editor writes one kind of line end. In a file with several, a save changes lines that nobody touched. */
export const mixedLineEnds = (text: string) => /\r(?!\n)/.test(text) || (text.includes("\r\n") && /(^|[^\r])\n/.test(text));

/** Runs the saves of one document one after another: a close during an auto save waits for it. */
export function inTurn(write: (quiet: boolean) => Promise<boolean>): (quiet?: boolean) => Promise<boolean> {
  let last: Promise<unknown> = Promise.resolve();
  return (quiet = false) => {
    const run = last.then(() => write(quiet));
    last = run.catch(() => {});
    return run;
  };
}

const AUTO_SAVE_MS = 1000;

/** With the setting on: saves quietly after a pause in typing, and when the keyboard leaves `el`. */
export function autoSave(el: HTMLElement, isDirty: () => boolean, save: (quiet: boolean) => Promise<boolean>) {
  let timer = 0;
  const now = () => {
    window.clearTimeout(timer);
    if (settings.value.autoSave && isDirty()) void save(true);
  };
  /** Call after each edit. */
  const changed = () => {
    window.clearTimeout(timer);
    if (settings.value.autoSave && isDirty()) timer = window.setTimeout(now, AUTO_SAVE_MS);
  };
  const onLeave = (e: FocusEvent) => {
    if (!el.contains(e.relatedTarget as Node | null)) now();
  };
  el.addEventListener("focusout", onLeave);
  const unsubscribe = settings.subscribe(changed); // switched on while there is unsaved text
  return {
    changed,
    dispose: () => {
      window.clearTimeout(timer);
      el.removeEventListener("focusout", onLeave);
      unsubscribe();
    },
  };
}

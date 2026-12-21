import { api } from "../api";
import { confirmDialog } from "../ui/dialogs";

/** True only when the machine answered that the file does not exist (not for connection errors). */
export function isMissingFile(err: unknown): boolean {
  return /\(os error 2\)|\bno file \//.test(String(err));
}

/**
 * Writes `text`, but asks first when the file on disk is no longer `base`, the content it had when it
 * was loaded (agents edit the same files). Returns false when the user cancels; throws on errors.
 */
export async function saveChecked(path: string, machine: string | null, base: string, text: string): Promise<boolean> {
  let disk: string | null;
  try {
    disk = await api.fileReadText(path, machine);
  } catch (err) {
    if (!isMissingFile(err)) throw err;
    disk = null;
  }
  if (disk !== base && disk !== text) {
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

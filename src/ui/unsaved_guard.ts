import { unsavedDocs } from "../panes/unsaved";
import { settings } from "../settings";
import { choiceDialog } from "./dialogs";

let asking = false;

/**
 * Calls `close` at once when none of the documents has unsaved text. Otherwise asks to save, discard
 * or cancel first; with auto save on it saves, and asks only about what could not be saved. `ids` null means every open document. Resolves to false when nothing was closed.
 */
export async function guardUnsaved(ids: Iterable<string> | null, close: () => void): Promise<boolean> {
  let list = unsavedDocs(ids);
  if (list.length === 0) {
    close();
    return true;
  }
  if (asking) return false;
  asking = true;
  try {
    if (settings.value.autoSave) {
      await Promise.all(list.map((d) => d.save(true)));
      list = unsavedDocs(ids);
      if (list.length === 0) {
        close();
        return true;
      }
    }
    const choice = await choiceDialog<"discard" | "save">({
      title: "Unsaved Changes",
      message: list.length === 1 ? `Save changes to "${list[0].title}"?` : `Save changes to ${list.length} files?`,
      detail: list.length === 1 ? undefined : list.map((d) => d.title).join(", "),
      choices: [
        { id: "discard", label: "Don't Save", style: "danger" },
        { id: "save", label: "Save", style: "primary" },
      ],
    });
    if (!choice) return false;
    if (choice === "save") {
      for (const d of list) if (!(await d.save())) return false;
    }
    close();
    return true;
  } finally {
    asking = false;
  }
}

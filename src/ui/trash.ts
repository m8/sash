import { confirmDialog } from "./dialogs";
import { errorText } from "./error_text";

/** What the backend says when nothing was moved (NO_TRASH in fs.rs). */
const NO_TRASH = "Cannot move to the trash";

/**
 * Runs a move to the trash. When there is no usable trash, nothing was moved, and deleting for good is
 * a question of its own. Returns null when the item was deleted for good or the user said no.
 */
export async function trashOrAsk<T>(run: (deleteForever: boolean) => Promise<T>, message: string, detail: string): Promise<T | null> {
  try {
    return await run(false);
  } catch (err) {
    if (!errorText(err).includes(NO_TRASH)) throw err;
    const forever = await confirmDialog({
      title: "Delete Permanently",
      message,
      detail: `${detail}\n${errorText(err)}\nThis cannot be undone.`,
      confirmLabel: "Delete Permanently",
      danger: true,
    });
    if (forever) await run(true);
    return null;
  }
}

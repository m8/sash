// Open documents (editor, diff) whose text is not on disk yet. Every way to close a document asks
// this list first (ui/unsaved_guard.ts); automatic clean-up in the store leaves their Spaces alone.

export interface UnsavedDoc {
  title: string;
  isDirty: () => boolean;
  /** Writes the text to disk. False when it failed or the user cancelled. `quiet`: never ask, see saveChecked. */
  save: (quiet?: boolean) => Promise<boolean>;
}

const docs = new Map<string, UnsavedDoc>();

/** Registers an open document; call the returned function in dispose(). */
export function trackDoc(id: string, doc: UnsavedDoc): () => void {
  docs.set(id, doc);
  return () => {
    if (docs.get(id) === doc) docs.delete(id);
  };
}

/** Shows on the document's tab whether it has unsaved text. Typing does not redraw the tabs. */
export function markTab(id: string, dirty: boolean) {
  for (const tab of document.querySelectorAll<HTMLElement>(".doc-tab[data-doc-id]")) {
    if (tab.dataset.docId === id) tab.classList.toggle("unsaved", dirty);
  }
}

/** Documents with unsaved text: among `ids`, or all of them when `ids` is null. */
export function unsavedDocs(ids: Iterable<string> | null = null): UnsavedDoc[] {
  const wanted = ids ? new Set(ids) : null;
  return [...docs].filter(([id, d]) => (!wanted || wanted.has(id)) && d.isDirty()).map(([, d]) => d);
}

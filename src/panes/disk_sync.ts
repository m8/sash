import type { monaco } from "./monaco_slim";
import { api } from "../api";
import { isMissingFile } from "./file_save";

// Keeps an open text document equal to its file while other programs (agents, git) change that file.

type TextModel = ReturnType<typeof monaco.editor.createModel>;

export interface DiskSyncOptions {
  path: string;
  machine: string | null;
  /** The file content this document is based on, or null while a load or save is running. */
  base: () => string | null;
  isDirty: () => boolean;
  /** The file changed and there is no unsaved text: show `text`. */
  apply: (text: string) => void;
  /** The file changed, but there is unsaved text (true), or that is over (false). */
  conflict: (on: boolean) => void;
  /** The file is gone (true), or it could be read again (false). */
  missing?: (on: boolean) => void;
  /** The first load failed because the machine was away: try it again. */
  retry?: () => void;
}

export interface DiskSync {
  setVisible: (visible: boolean) => void;
  check: () => Promise<void>;
  dispose: () => void;
}

/** Looks at the file every 2 s (5 s on remote machines) while the document is visible. */
export function syncWithDisk(o: DiskSyncOptions): DiskSync {
  let disposed = false;
  let visible = true;
  let inFlight = false;
  let conflict = false;
  let misses = 0;
  let gone = false;
  /** Stamp of the content in `base`. Unknown at first, so the first check compares the text. */
  let seen = "";
  let seenBase: string | null = null;

  const setConflict = (on: boolean) => {
    if (on === conflict) return;
    conflict = on;
    o.conflict(on);
  };

  const check = async () => {
    const base = o.base();
    if (disposed || !visible || document.hidden || inFlight) return;
    if (base === null) return o.retry?.();
    inFlight = true;
    try {
      // The stamp is read before the text: a change in between is then found by the next check.
      const stamp = await api.fileStat(o.path, o.machine);
      misses = 0;
      if (gone) o.missing?.((gone = false));
      if (disposed || !stamp || (stamp === seen && base === seenBase)) return;
      const text = await api.fileReadText(o.path, o.machine);
      // A load or save finished (or started) meanwhile, so `text` may be older than the document.
      if (disposed || o.base() !== base) return;
      if (text !== base && o.isDirty()) {
        setConflict(true);
        return;
      }
      seen = stamp;
      seenBase = text;
      setConflict(false);
      if (text !== base) o.apply(text);
    } catch (err) {
      // The machine is offline, or a program replaces the file right now: keep the text, try again later.
      const deleted = isMissingFile(err) || /\bstat\b.*No such file/.test(String(err));
      misses = deleted ? misses + 1 : 0;
      if (!disposed && misses === 2) o.missing?.((gone = true));
    } finally {
      inFlight = false;
    }
  };

  const timer = window.setInterval(() => void check(), o.machine ? 5000 : 2000);
  return {
    check,
    setVisible: (v) => {
      if (v === visible) return;
      visible = v;
      if (v) void check();
    },
    dispose: () => {
      disposed = true;
      window.clearInterval(timer);
    },
  };
}

/** The changed lines between two texts as one edit (1-based lines, whole lines only). */
export function lineEdit(before: string, after: string): { start: number; end: number; lines: string[] } | null {
  if (before === after) return null;
  const a = before.split("\n");
  const b = after.split("\n");
  const max = Math.min(a.length, b.length) - 1; // keep at least one line on each side
  let head = 0;
  while (head < max && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < max - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return { start: head + 1, end: a.length - tail, lines: b.slice(head, b.length - tail) };
}

/** Replaces only the changed lines, so cursor, selection, scroll position and undo survive. */
export function updateModelText(model: TextModel, text: string) {
  const eol = model.getEOL();
  const crlf = text.includes("\r\n");
  const lf = /(^|[^\r])\n/.test(text);
  if ((crlf && lf) || (crlf && eol === "\n") || (lf && eol === "\r\n")) {
    model.setValue(text); // other line endings: an edit would silently keep the old ones
    return;
  }
  const edit = lineEdit(model.getValue().split(eol).join("\n"), text.split("\r\n").join("\n"));
  if (!edit) return;
  model.pushStackElement();
  model.pushEditOperations(
    null,
    [
      {
        range: {
          startLineNumber: edit.start,
          startColumn: 1,
          endLineNumber: edit.end,
          endColumn: model.getLineMaxColumn(edit.end),
        },
        text: edit.lines.join(eol),
      },
    ],
    () => null,
  );
  model.pushStackElement();
}

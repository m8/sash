import type { monaco } from "./monaco_slim";
import { api } from "../api";

// Bars beside the line numbers for the lines that differ from the last commit, as in VS Code.

export type ChangeKind = "add" | "mod" | "del";
/** Lines `from`..`to` of the new text (from 1). A "del" marks the line before which lines are gone. */
export interface Change {
  kind: ChangeKind;
  from: number;
  to: number;
}

const MAX_EDITS = 1500;

/** The changed line ranges of `now` against `old` (Myers' diff on whole lines). */
export function lineChanges(old: string[], now: string[]): Change[] {
  let pre = 0;
  while (pre < old.length && pre < now.length && old[pre] === now[pre]) pre++;
  let suf = 0;
  while (suf < old.length - pre && suf < now.length - pre && old[old.length - 1 - suf] === now[now.length - 1 - suf]) suf++;
  const a = old.slice(pre, old.length - suf);
  const b = now.slice(pre, now.length - suf);
  const out: Change[] = [];
  /** `del` old lines were replaced by `ins` new lines that start at index `at` of b. */
  const push = (at: number, del: number, ins: number) => {
    if (!del && !ins) return;
    const from = pre + at + 1;
    if (ins) out.push({ kind: del ? "mod" : "add", from, to: from + ins - 1 });
    else out.push({ kind: "del", from: Math.min(from, Math.max(1, now.length)), to: Math.min(from, Math.max(1, now.length)) });
  };
  const n = a.length;
  const m = b.length;
  if (n === 0 || m === 0) {
    push(0, n, m);
    return out;
  }
  // Forward pass: v[k] is the furthest x on diagonal k after d edits; every v is kept to walk back.
  const max = Math.min(n + m, MAX_EDITS);
  const off = max + 1;
  let v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) {
    push(0, n, m); // too different to compare line by line
    return out;
  }
  // Walk back and collect the edits, last first.
  const edits: { at: number; del: number; ins: number }[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const pv = trace[d];
    const k = x - y;
    const down = k === -d || (k !== d && pv[off + k - 1] < pv[off + k + 1]);
    const pk = down ? k + 1 : k - 1;
    const px = pv[off + pk];
    const py = px - pk;
    while (x > px && y > py) {
      x--;
      y--;
    }
    if (down) edits.push({ at: py, del: 0, ins: 1 });
    else edits.push({ at: y, del: 1, ins: 0 });
    x = px;
    y = py;
  }
  edits.reverse();
  // Edits that touch each other form one change.
  let cur: { at: number; del: number; ins: number } | null = null;
  for (const e of edits) {
    if (cur && e.at <= cur.at + cur.ins) {
      cur.del += e.del;
      cur.ins += e.ins;
    } else {
      if (cur) push(cur.at, cur.del, cur.ins);
      cur = { ...e };
    }
  }
  if (cur) push(cur.at, cur.del, cur.ins);
  return out;
}

const lines = (text: string) => {
  const l = text.split(/\r?\n/);
  if (l[l.length - 1] === "") l.pop();
  return l;
};

type Editor = ReturnType<typeof monaco.editor.create>;

/** Shows the bars in `editor` and keeps them current while the text changes. */
export function attachChangeBars(editor: Editor, model: monaco.editor.ITextModel, path: string, machine: string | null) {
  const marks = editor.createDecorationsCollection?.();
  if (!marks) return { refresh() {}, dispose() {} };
  const cut = path.lastIndexOf("/");
  let base: string[] | null = null;
  let disposed = false;
  let timer = 0;
  let gen = 0;

  const draw = () => {
    timer = 0;
    if (disposed || !base) return marks.clear();
    marks.set(
      lineChanges(base, lines(model.getValue())).map((c) => ({
        range: { startLineNumber: c.from, startColumn: 1, endLineNumber: c.to, endColumn: 1 },
        options: { linesDecorationsClassName: `change-bar ${c.kind}` },
      })),
    );
  };
  const later = () => {
    if (!timer) timer = window.setTimeout(draw, 250);
  };
  /** Reads the committed text again: after a save, a commit, or when the pane is shown. */
  const refresh = () => {
    const mine = ++gen;
    api
      .repoOriginalFile(path.slice(0, cut) || "/", `./${path.slice(cut + 1)}`, machine)
      .then((text) => {
        if (disposed || mine !== gen) return;
        // Empty means: not in a repository, or a new file. Then there is nothing to compare with.
        base = text ? lines(text) : null;
        draw();
      })
      .catch(() => {});
  };
  const sub = model.onDidChangeContent(later);
  refresh();
  return {
    refresh,
    dispose() {
      disposed = true;
      window.clearTimeout(timer);
      sub.dispose();
      marks.clear();
    },
  };
}

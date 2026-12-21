// The surround commands of vim-surround for Sash's Vim mode: ds, cs, ys and S in visual mode.
// monaco-vim has no plugins, and its key matcher takes "d" as a finished operator, so "ds" cannot be
// a mapping. This file therefore has the text logic (pure, on a string) and a small key reader.

export interface TextEdit {
  start: number;
  end: number;
  text: string;
}

const PAIRS: Record<string, [string, string]> = {
  "(": ["(", ")"],
  ")": ["(", ")"],
  b: ["(", ")"],
  "[": ["[", "]"],
  "]": ["[", "]"],
  "{": ["{", "}"],
  "}": ["{", "}"],
  B: ["{", "}"],
  "<": ["<", ">"],
  ">": ["<", ">"],
  '"': ['"', '"'],
  "'": ["'", "'"],
  "`": ["`", "`"],
  $: ["$", "$"],
};

/** The two characters to put around text for a target key, or null when the key names no pair. */
export const pairFor = (key: string): [string, string] | null => PAIRS[key] ?? null;

/** [start of opener, end of opener, start of closer, end of closer] around `at`, or null. */
export function findSurround(text: string, at: number, key: string): [number, number, number, number] | null {
  if (key === "t") return findTag(text, at);
  if (key === "c") return findCommand(text, at);
  if (key === "e") return findEnvironment(text, at);
  const pair = PAIRS[key];
  if (!pair) return null;
  const [open, close] = pair;
  if (open === close) {
    // Quotes pair up from the start of the line; a backslash hides one.
    const lineStart = text.lastIndexOf("\n", at - 1) + 1;
    let lineEnd = text.indexOf("\n", at);
    if (lineEnd < 0) lineEnd = text.length;
    let first = -1;
    for (let i = lineStart; i < lineEnd; i++) {
      if (text[i] === "\\") i++;
      else if (text[i] === open) {
        if (first < 0) first = i;
        else {
          if (at >= first && at <= i) return [first, first + 1, i, i + 1];
          first = -1;
        }
      }
    }
    return null;
  }
  let depth = 0;
  let start = -1;
  for (let i = text[at] === close ? at - 1 : at; i >= 0; i--) {
    if (text[i] === close) depth++;
    else if (text[i] === open) {
      if (depth === 0) {
        start = i;
        break;
      }
      depth--;
    }
  }
  if (start < 0) return null;
  depth = 0;
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === open) depth++;
    else if (text[i] === close) {
      if (depth === 0) return [start, start + 1, i, i + 1];
      depth--;
    }
  }
  return null;
}

const COMMAND_HEAD = /\\[A-Za-z@]+\*?(?:\[[^\]\n]*\])*$/;

/** LaTeX, as in vimtex: the nearest \\name[…]{ … } around `at`, also with the cursor on the name. */
function findCommand(text: string, at: number): [number, number, number, number] | null {
  const lineStart = text.lastIndexOf("\n", at - 1) + 1;
  let lineEnd = text.indexOf("\n", at);
  if (lineEnd < 0) lineEnd = text.length;
  const onName = /\\[A-Za-z@]+\*?(?:\[[^\]\n]*\])*\{/g;
  const line = text.slice(lineStart, lineEnd);
  let from = at;
  for (let m = onName.exec(line); m; m = onName.exec(line)) {
    const s = lineStart + m.index;
    if (s <= at && at < s + m[0].length) from = s + m[0].length; // just inside its brace
  }
  for (let pos = from; pos >= 0; ) {
    const b = findSurround(text, pos, "{");
    if (!b) return null;
    const head = COMMAND_HEAD.exec(text.slice(Math.max(0, b[0] - 200), b[0]));
    if (head) return [b[0] - head[0].length, b[1], b[2], b[3]];
    pos = b[0] - 1; // a plain group: look further out
  }
  return null;
}

/** LaTeX: the nearest \\begin{name} … \\end{name} around `at`. */
function findEnvironment(text: string, at: number): [number, number, number, number] | null {
  const re = /\\(begin|end)\{([^}\n]*)\}/g;
  const stack: Array<{ name: string; start: number; end: number }> = [];
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[1] === "begin") {
      stack.push({ name: m[2], start: m.index, end: re.lastIndex });
      continue;
    }
    const open = stack.pop();
    if (open && open.name === m[2] && open.start <= at && at < re.lastIndex) {
      return [open.start, open.end, m.index, re.lastIndex];
    }
  }
  return null;
}

/** csc and cse: a new name for the command or the environment around `at`. */
export function renameSurround(text: string, at: number, key: "c" | "e", name: string): TextEdit[] | null {
  const f = findSurround(text, at, key);
  if (!f || !name) return null;
  if (key === "c") {
    const old = /^\\[A-Za-z@]+\*?/.exec(text.slice(f[0], f[1]))!;
    return [{ start: f[0], end: f[0] + old[0].length, text: `\\${name}` }];
  }
  return [
    { start: f[0], end: f[1], text: `\\begin{${name}}` },
    { start: f[2], end: f[3], text: `\\end{${name}}` },
  ];
}

/** ys…c and Sc: \\name{ … } around a range. */
export function wrapCommand(start: number, end: number, name: string): TextEdit[] | null {
  return name ? [
    { start, end: start, text: `\\${name}{` },
    { start: end, end, text: "}" },
  ] : null;
}

/** The nearest <tag …> … </tag> around `at`. */
function findTag(text: string, at: number): [number, number, number, number] | null {
  const tagRe = /<(\/?)([A-Za-z][\w.-]*)[^<>]*?(\/?)>/g;
  const stack: Array<{ name: string; start: number; end: number }> = [];
  let best: [number, number, number, number] | null = null;
  for (let m = tagRe.exec(text); m; m = tagRe.exec(text)) {
    if (m[3]) continue; // <br/>
    if (!m[1]) {
      stack.push({ name: m[2], start: m.index, end: tagRe.lastIndex });
      continue;
    }
    let i = stack.length - 1;
    while (i >= 0 && stack[i].name !== m[2]) i--;
    if (i < 0) continue;
    const open = stack[i];
    stack.length = i;
    if (open.start <= at && at < tagRe.lastIndex) {
      // Tags close inside out, so the first match is the nearest one.
      best = [open.start, open.end, m.index, tagRe.lastIndex];
      break;
    }
  }
  return best;
}

export function deleteSurround(text: string, at: number, key: string): TextEdit[] | null {
  const f = findSurround(text, at, key);
  return f && [
    { start: f[0], end: f[1], text: "" },
    { start: f[2], end: f[3], text: "" },
  ];
}

export function changeSurround(text: string, at: number, from: string, to: string): TextEdit[] | null {
  const f = findSurround(text, at, from);
  const pair = pairFor(to);
  return f && pair && [
    { start: f[0], end: f[1], text: pair[0] },
    { start: f[2], end: f[3], text: pair[1] },
  ];
}

export function wrap(start: number, end: number, to: string): TextEdit[] | null {
  const pair = pairFor(to);
  return pair && start <= end ? [
    { start, end: start, text: pair[0] },
    { start: end, end, text: pair[1] },
  ] : null;
}

/** The range of a text object for "ys": iw, iW, the line (for yss), or inside/around a pair. */
export function objectRange(text: string, at: number, scope: "i" | "a" | "line", obj: string): [number, number] | null {
  if (scope === "line") {
    const lineStart = text.lastIndexOf("\n", at - 1) + 1;
    let lineEnd = text.indexOf("\n", at);
    if (lineEnd < 0) lineEnd = text.length;
    const line = text.slice(lineStart, lineEnd);
    const lead = line.length - line.trimStart().length;
    return line.trim() ? [lineStart + lead, lineStart + line.trimEnd().length] : null;
  }
  if (obj === "w" || obj === "W") {
    const isPart = (c: string | undefined) =>
      c !== undefined && (obj === "W" ? !/\s/.test(c) : /\w/.test(c) === /\w/.test(text[at] ?? "") && !/\s/.test(c));
    if (!text[at] || /\s/.test(text[at])) return null;
    let s = at;
    let e = at + 1;
    while (isPart(text[s - 1])) s--;
    while (isPart(text[e])) e++;
    return [s, e];
  }
  const f = findSurround(text, at, obj);
  return f && (scope === "i" ? [f[1], f[2]] : [f[0], f[3]]);
}

export interface SurroundHost {
  /** "normal", "visual", "insert" or "replace". */
  mode: () => string;
  /** The operator Vim waits to complete: "delete", "change", "yank" or null. */
  pendingOperator: () => string | null;
  /** Drops the pending operator, or leaves visual mode. */
  escape: () => void;
  text: () => string;
  cursor: () => number;
  selection: () => [number, number];
  apply: (edits: TextEdit[], cursor: number) => void;
}

const OP_KEY: Record<string, string> = { delete: "d", change: "c", yank: "y" };

/** Reads keys before Vim does. Returns true when the key belongs to a surround command. */
export function createSurroundKeys(host: SurroundHost): (e: KeyboardEvent) => boolean {
  let seq = "";
  // A name typed after csc, cse, ys…c or Sc, ended with Enter.
  let naming: { name: string; done: (name: string) => void } | null = null;
  const run = (edits: TextEdit[] | null, cursor: number) => {
    if (edits) host.apply(edits, cursor);
  };
  const askName = (done: (name: string) => void) => {
    naming = { name: "", done };
  };
  const wrapWith = (range: [number, number], k: string) => {
    if (k === "c") askName((name) => run(wrapCommand(range[0], range[1], name), range[0]));
    else run(wrap(range[0], range[1], k), range[0]);
  };
  return (e) => {
    if (e.key === "Shift") return false;
    if (naming) {
      const n = naming;
      if (e.key === "Enter") {
        naming = null;
        n.done(n.name);
      } else if (e.key === "Escape") naming = null;
      else if (e.key === "Backspace") n.name = n.name.slice(0, -1);
      else if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) n.name += e.key;
      return true;
    }
    if (e.ctrlKey || e.altKey || e.metaKey || e.key.length !== 1) {
      const was = seq;
      seq = "";
      return was !== "" && e.key === "Escape";
    }
    const k = e.key;
    const mode = host.mode();
    if (!seq) {
      if (mode === "visual" && k === "S") {
        seq = "S";
        return true;
      }
      const op = mode === "normal" && k === "s" ? OP_KEY[host.pendingOperator() ?? ""] : undefined;
      if (!op) return false;
      host.escape();
      seq = `${op}s`;
      return true;
    }
    const text = host.text();
    const at = host.cursor();
    const cur = seq;
    seq = "";
    if (cur === "ds") run(deleteSurround(text, at, k), findSurround(text, at, k)?.[0] ?? at);
    else if (cur === "cs") {
      if (!findSurround(text, at, k)) return true;
      if (k === "c" || k === "e") askName((name) => run(renameSurround(text, at, k, name), at));
      else seq = `cs${k}`;
    } else if (cur.length === 3 && cur.startsWith("cs")) {
      run(changeSurround(text, at, cur[2], k), findSurround(text, at, cur[2])?.[0] ?? at);
    } else if (cur === "ys") {
      if (k === "s" || k === "i" || k === "a") seq = `ys${k}`;
    } else if (cur === "yss") {
      const r = objectRange(text, at, "line", "");
      if (r) wrapWith(r, k);
    } else if (cur === "ysi" || cur === "ysa") {
      if (objectRange(text, at, cur[2] as "i" | "a", k)) seq = cur + k;
    } else if (cur.length === 4 && cur.startsWith("ys")) {
      const r = objectRange(text, at, cur[2] as "i" | "a", cur[3]);
      if (r) wrapWith(r, k);
    } else if (cur === "S") {
      const [s, end] = host.selection();
      host.escape();
      wrapWith([s, end], k);
    }
    return true;
  };
}

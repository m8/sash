import { describe, expect, it } from "vitest";
import {
  changeSurround,
  createSurroundKeys,
  deleteSurround,
  objectRange,
  wrap,
  type TextEdit,
} from "../extensions/builtins/vim_surround";

const applyEdits = (text: string, edits: TextEdit[] | null) => {
  if (!edits) return null;
  let out = text;
  for (const e of [...edits].sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
};

describe("vim surround text logic", () => {
  it("deletes quotes, brackets and tags around the cursor", () => {
    expect(applyEdits('say "hello world" now', deleteSurround('say "hello world" now', 8, '"'))).toBe("say hello world now");
    expect(applyEdits("f(a, (b), c)", deleteSurround("f(a, (b), c)", 3, ")"))).toBe("fa, (b), c");
    expect(applyEdits("f(a, (b), c)", deleteSurround("f(a, (b), c)", 6, "b"))).toBe("f(a, b, c)");
    expect(applyEdits("<p>a <b>bold</b> c</p>", deleteSurround("<p>a <b>bold</b> c</p>", 9, "t"))).toBe("<p>a bold c</p>");
    expect(deleteSurround("no quotes here", 3, '"')).toBeNull();
  });

  it("takes the quote pair the cursor is in, and skips an escaped quote", () => {
    const text = '"a" + "b \\" c"';
    expect(applyEdits(text, deleteSurround(text, 9, '"'))).toBe('"a" + b \\" c');
    expect(deleteSurround(text, 4, '"')).toBeNull(); // between two strings
  });

  it("changes one pair into another", () => {
    expect(applyEdits("x = 'abc'", changeSurround("x = 'abc'", 6, "'", '"'))).toBe('x = "abc"');
    expect(applyEdits("a[1]", changeSurround("a[1]", 2, "]", ")"))).toBe("a(1)");
    expect(changeSurround("a[1]", 2, "]", "z")).toBeNull();
  });

  it("finds a word, a line and the inside of a pair to put a pair around", () => {
    const text = "  let foo-bar = (x + y)";
    const word = objectRange(text, 7, "i", "w")!;
    expect(applyEdits(text, wrap(word[0], word[1], '"'))).toBe('  let "foo"-bar = (x + y)');
    const big = objectRange(text, 7, "i", "W")!;
    expect(applyEdits(text, wrap(big[0], big[1], ")"))).toBe("  let (foo-bar) = (x + y)");
    const line = objectRange(text, 7, "line", "")!;
    expect(applyEdits(text, wrap(line[0], line[1], "{"))).toBe("  {let foo-bar = (x + y)}");
    const inner = objectRange(text, 18, "i", "(")!;
    expect(applyEdits(text, wrap(inner[0], inner[1], "["))).toBe("  let foo-bar = ([x + y])");
  });
});

describe("vim surround keys", () => {
  const setup = (text: string, cursor: number, mode = "normal") => {
    const st = { text, cursor, mode, pending: null as string | null, escapes: 0, sel: [0, 0] as [number, number] };
    const onKey = createSurroundKeys({
      mode: () => st.mode,
      pendingOperator: () => st.pending,
      escape: () => {
        st.escapes++;
        st.pending = null;
      },
      text: () => st.text,
      cursor: () => st.cursor,
      selection: () => st.sel,
      apply: (edits) => {
        st.text = applyEdits(st.text, edits)!;
      },
    });
    const OPS: Record<string, string> = { d: "delete", c: "change", y: "yank" };
    // Like the editor: a key that surround does not take goes to Vim, where d, c and y wait for a motion.
    const type = (keys: string) =>
      [...keys].map((key) => {
        const taken = onKey(new KeyboardEvent("keydown", { key }));
        if (!taken) st.pending = st.mode === "normal" && !st.pending ? (OPS[key] ?? null) : null;
        return taken;
      });
    return { st, type, onKey };
  };

  it("runs ds, cs, ysiw and yss, and drops Vim's waiting operator", () => {
    const a = setup('say "hi" now', 6);
    expect(a.type('ds"')).toEqual([false, true, true]);
    expect(a.st.text).toBe("say hi now");
    expect(a.st.escapes).toBe(1);

    const b = setup("x = 'abc'", 6);
    b.type("cs'\"");
    expect(b.st.text).toBe('x = "abc"');

    const c = setup("let foo = 1", 5);
    expect(c.type("ysiw)")).toEqual([false, true, true, true, true]);
    expect(c.st.text).toBe("let (foo) = 1");

    const d = setup("  return x", 4);
    d.type("yss(");
    expect(d.st.text).toBe("  (return x)");
  });

  it("leaves other keys to Vim: s alone, dd, insert mode, and d after f", () => {
    const a = setup("abc", 1);
    expect(a.type("s")).toEqual([false]);
    expect(a.type("dd")).toEqual([false, false]);
    a.st.mode = "insert";
    expect(a.type("ds")).toEqual([false, false]);
    // "fd" then "s": Vim has no operator waiting, so s stays Vim's own key.
    const b = setup("abc", 1);
    b.onKey(new KeyboardEvent("keydown", { key: "f" }));
    b.onKey(new KeyboardEvent("keydown", { key: "d" }));
    expect(b.onKey(new KeyboardEvent("keydown", { key: "s" }))).toBe(false);
  });

  // vimtex: dsc, csc, dse, cse and ds$ for LaTeX.
  it("handles LaTeX commands, environments and math", () => {
    const a = setup("see \\textbf{bold \\emph{it} text} here", 13);
    expect(a.type("dsc")).toEqual([false, true, true]);
    expect(a.st.text).toBe("see bold \\emph{it} text here");

    const onName = setup("see \\textbf{bold} here", 6);
    onName.type("dsc");
    expect(onName.st.text).toBe("see bold here");

    const opt = setup("\\cite[p.~3]{knuth} and {plain \\x{y} group}", 14);
    opt.type("dsc");
    expect(opt.st.text).toBe("knuth and {plain \\x{y} group}");

    const b = setup("a \\textbf{word} b", 11);
    b.type("csc");
    for (const key of ["e", "m", "p", "x", "Backspace", "h", "Enter"]) b.onKey(new KeyboardEvent("keydown", { key }));
    expect(b.st.text).toBe("a \\emph{word} b");

    const c = setup("\\begin{itemize}\n\\item x\n\\end{itemize}", 18);
    c.type("dse");
    expect(c.st.text).toBe("\n\\item x\n");

    const d = setup("\\begin{itemize}\n\\item x\n\\end{itemize}", 18);
    d.type("cseenumerate");
    d.onKey(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(d.st.text).toBe("\\begin{enumerate}\n\\item x\n\\end{enumerate}");

    const e = setup("so $x + y$ holds", 6);
    e.type("ds$");
    expect(e.st.text).toBe("so x + y holds");

    const f = setup("a word b", 3);
    f.type("ysiwcemph");
    f.onKey(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(f.st.text).toBe("a \\emph{word} b");
  });

  it("puts a pair around the selection with S in visual mode", () => {
    const a = setup("call foo now", 5, "visual");
    a.st.sel = [5, 8];
    expect(a.type("S]")).toEqual([true, true]);
    expect(a.st.text).toBe("call [foo] now");
    expect(a.st.escapes).toBe(1);
  });
});

import { createLeaderKeys, LEADER_KEYS } from "../extensions/builtins/vim_leader";

describe("vim leader keys", () => {
  const setup = () => {
    const st = { mode: "normal", idle: true, ran: [] as string[] };
    const onKey = createLeaderKeys({
      mode: () => st.mode,
      idle: () => st.idle,
      run: (id, arg) => st.ran.push(arg ? `${id} ${arg}` : id),
    });
    const type = (keys: string) => [...keys].map((key) => onKey(new KeyboardEvent("keydown", { key })));
    return { st, type };
  };

  it("runs the Neovim leader keys and H, L", () => {
    const a = setup();
    expect(a.type(" e")).toEqual([true, true]);
    a.type(" gs");
    a.type(" gd");
    a.type(" fg");
    a.type("  ");
    a.type("HL");
    expect(a.st.ran).toEqual(["exp.files", "exp.vcs", "doc.diff", "quickopen #", "quickopen", "doc.prev", "doc.next"]);
  });

  it("drops an unknown key after Space, and stays out of the way elsewhere", () => {
    const a = setup();
    expect(a.type(" zj")).toEqual([true, true, false]); // z is dropped, j is Vim's again
    a.st.idle = false; // "f" typed: the next key is its argument
    expect(a.type("H ")).toEqual([false, false]);
    a.st.idle = true;
    a.st.mode = "insert";
    expect(a.type(" L")).toEqual([false, false]);
    expect(a.st.ran).toEqual([]);
  });

  it("has no key that hides a longer one", () => {
    const keys = Object.keys(LEADER_KEYS);
    for (const k of keys) expect(keys.some((o) => o !== k && o.startsWith(k))).toBe(false);
  });
});

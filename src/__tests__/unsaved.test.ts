import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn(async (..._a: unknown[]): Promise<unknown> => ({}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("monaco-editor/editor/editor.worker.js?worker", () => ({ default: class {} }));

const mon = vi.hoisted(() => ({ text: "", readOnly: false, edits: 0, change: () => {} }));
vi.mock("../panes/monaco_slim", () => ({
  monaco: {
    KeyMod: { CtrlCmd: 0 },
    KeyCode: { KeyS: 0 },
    editor: {
      defineTheme() {},
      setTheme() {},
      setModelLanguage() {},
      createModel: () => ({
        getValue: () => mon.text,
        setValue: (t: string) => {
          mon.text = t.replace(/\r\n/g, "\n");
          mon.change();
        },
        getEOL: () => "\n",
        getLineMaxColumn: (l: number) => mon.text.split("\n")[l - 1].length + 1,
        pushStackElement() {},
        pushEditOperations: (_b: unknown, [e]: { range: { startLineNumber: number; endLineNumber: number }; text: string }[]) => {
          const ls = mon.text.split("\n");
          ls.splice(e.range.startLineNumber - 1, e.range.endLineNumber - e.range.startLineNumber + 1, e.text);
          mon.text = ls.join("\n");
          mon.edits++;
          mon.change();
        },
        getLanguageId: () => "plaintext",
        onDidChangeContent: (f: () => void) => {
          mon.change = f;
          return { dispose() {} };
        },
        dispose() {},
      }),
      create: (_h: unknown, o: { readOnly: boolean }) => {
        mon.readOnly = o.readOnly;
        return {
          updateOptions: (u: { readOnly?: boolean }) => {
            if (u.readOnly !== undefined) mon.readOnly = u.readOnly;
          },
          addCommand() {},
          getDomNode: () => null,
          layout() {},
          focus() {},
          dispose() {},
        };
      },
    },
  },
}));
vi.mock("../panes/languages", () => ({
  bindMonacoLanguages() {},
  getExtensionThemeRules: () => [],
  langForPath: () => "plaintext",
  subscribeLanguages: () => () => {},
}));

import { api } from "../api";
import { registerEditorPane } from "../panes/editor";
import { lineEdit } from "../panes/disk_sync";
import { isMissingFile, keepBom, mixedLineEnds, onSaveKey, saveChecked } from "../panes/file_save";
import { getPanePlugin } from "../panes/registry";
import { prefetchText, takeText } from "../panes/text_prefetch";
import { trackDoc, unsavedDocs } from "../panes/unsaved";
import { store } from "../store";
import { settings } from "../settings";
import { guardUnsaved } from "../ui/unsaved_guard";

const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>(".modal button")].find((b) => b.textContent === label)!;

describe("unsaved and changed files", () => {
  let disk: string | Error;
  beforeEach(() => {
    document.body.innerHTML = "";
    mon.text = "";
    registerEditorPane();
    vi.spyOn(api, "fileReadText").mockImplementation(async () => {
      if (disk instanceof Error) throw disk;
      return disk;
    });
    vi.spyOn(api, "fsWrite").mockImplementation(async (_p, c) => {
      disk = c;
    });
  });
  afterEach(() => vi.restoreAllMocks());

  const open = async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const inst = getPanePlugin("editor")!.mount(
      host,
      { id: "d1", type: "editor", title: "a", props: { path: "/w/a.txt", machine: null } },
      { viewId: "v", openPdf: vi.fn(), closeSelf: vi.fn() },
    );
    await flush();
    const save = [...host.querySelectorAll("button")].find((b) => b.textContent!.startsWith("Save"))!;
    const type = (t: string) => {
      mon.text = t;
      mon.change();
    };
    return { inst, save, type };
  };

  it("saves when the disk is unchanged, and treats CRLF files as clean after loading", async () => {
    disk = "a\r\nb";
    const { inst, save, type } = await open();
    expect(unsavedDocs()).toHaveLength(0);
    type("mine");
    expect(unsavedDocs(["d1"])).toHaveLength(1);
    save.click();
    await flush();
    expect(disk).toBe("mine");
    expect(unsavedDocs()).toHaveLength(0);
    inst.dispose();
  });

  it("loading a file never pins its preview tab; typing does", async () => {
    disk = "a\r\nb\nc"; // mixed line endings, which Monaco changes on load
    const pinSelf = vi.fn();
    const inst = getPanePlugin("editor")!.mount(
      document.createElement("div"),
      { id: "d2", type: "editor", title: "a", props: { path: "/w/mixed.txt", machine: null } },
      { viewId: "v", openPdf: vi.fn(), closeSelf: vi.fn(), pinSelf },
    );
    await flush();
    expect(mon.text).toBe("a\nb\nc");
    expect(pinSelf).not.toHaveBeenCalled();
    mon.text = "typed";
    mon.change();
    expect(pinSelf).toHaveBeenCalled();
    inst.dispose();
  });

  it("uses a read started on mouse down once, and then reads again", async () => {
    disk = "v1";
    prefetchText("/w/p.txt", null);
    prefetchText("/w/p.txt", null);
    expect(await takeText("/w/p.txt", null)).toBe("v1");
    expect(api.fileReadText).toHaveBeenCalledTimes(1);
    disk = "v2";
    expect(await takeText("/w/p.txt", null)).toBe("v2");
  });

  it("asks before it overwrites a change made by someone else", async () => {
    disk = "base";
    const { inst, save, type } = await open();
    type("mine");
    disk = "agent";
    save.click();
    await flush();
    expect(disk).toBe("agent");
    button("Cancel").click();
    await flush();
    expect(disk).toBe("agent");
    expect(unsavedDocs()).toHaveLength(1);
    save.click();
    await flush();
    button("Overwrite").click();
    await flush();
    expect(disk).toBe("mine");
    inst.dispose();
    expect(unsavedDocs()).toHaveLength(0);
  });

  it("auto save writes after a pause and on leaving, and never over a change by someone else", async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(api, "fileStat").mockResolvedValue("1");
      disk = "base";
      const { inst, type } = await open();
      const leave = () => document.querySelector(".editor-toolbar")!.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      type("off");
      leave();
      await vi.advanceTimersByTimeAsync(3000);
      expect(disk).toBe("base"); // off by default
      settings.value.autoSave = true;
      type("one");
      await vi.advanceTimersByTimeAsync(900);
      type("one two");
      await vi.advanceTimersByTimeAsync(900);
      expect(disk).toBe("base");
      await vi.advanceTimersByTimeAsync(200);
      expect(disk).toBe("one two");
      expect(unsavedDocs()).toHaveLength(0);
      type("left");
      leave();
      await flush();
      expect(disk).toBe("left");

      type("closed");
      const close = vi.fn();
      await guardUnsaved(["d1"], close);
      expect([disk, close.mock.calls.length]).toEqual(["closed", 1]); // no question

      disk = "agent";
      type("mine");
      await vi.advanceTimersByTimeAsync(1100);
      expect(disk).toBe("agent");
      expect(document.querySelector(".modal")).toBeNull();
      expect(unsavedDocs()).toHaveLength(1);
      const asked = guardUnsaved(["d1"], close); // now it has to ask
      await flush();
      button("Cancel").click();
      expect(await asked).toBe(false);
      expect([disk, close.mock.calls.length]).toEqual(["agent", 1]);
      await vi.advanceTimersByTimeAsync(1); // the dialog gives the keyboard back
      inst.dispose();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      settings.value.autoSave = false;
      vi.useRealTimers();
    }
  });

  it("shows a change made on disk, but never over unsaved text", async () => {
    vi.useFakeTimers();
    try {
      disk = "a\nb\nc";
      let stamp = "1";
      vi.spyOn(api, "fileStat").mockImplementation(async () => stamp);
      const agentWrites = async (text: string) => {
        disk = text;
        stamp += "1";
        await vi.advanceTimersByTimeAsync(2100);
      };
      const { inst, save, type } = await open();
      const row = document.querySelector<HTMLElement>(".editor-toolbar")!;
      expect(row.hidden).toBe(true); // a second row only when there is something to say
      mon.edits = 0;
      await agentWrites("a\nB\nc");
      expect(mon.text).toBe("a\nB\nc");
      expect(mon.edits).toBe(1); // an edit, not a full reload, so the cursor stays
      expect(unsavedDocs()).toHaveLength(0);

      const reads = vi.mocked(api.fileReadText).mock.calls.length;
      await vi.advanceTimersByTimeAsync(6000);
      expect(api.fileReadText).toHaveBeenCalledTimes(reads); // unchanged stamp: no read

      inst.setVisible!(false);
      await agentWrites("hidden");
      expect(mon.text).toBe("a\nB\nc");
      inst.setVisible!(true);
      await flush();
      expect(mon.text).toBe("hidden");

      type("mine");
      await agentWrites("agent");
      expect(mon.text).toBe("mine");
      expect(document.querySelector(".editor-status")!.textContent).toContain("Changed on disk");
      expect(row.hidden).toBe(false);
      expect(save.hidden).toBe(false);
      save.click();
      await flush();
      button("Overwrite").click();
      await flush();
      expect(disk).toBe("mine");
      expect(row.hidden).toBe(true);
      await agentWrites("agent 2");
      expect(mon.text).toBe("agent 2");
      inst.dispose();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops a disk read that a save overtook", async () => {
    vi.useFakeTimers();
    try {
      disk = "old";
      vi.spyOn(api, "fileStat").mockResolvedValue("1");
      const { inst, save, type } = await open();
      let finish = (_t: string) => {};
      vi.mocked(api.fileReadText).mockImplementationOnce(() => new Promise((ok) => (finish = ok)));
      await vi.advanceTimersByTimeAsync(2100);
      type("new");
      save.click();
      await flush();
      finish("old");
      await flush();
      expect(mon.text).toBe("new");
      inst.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("lineEdit turns one text into the other", () => {
    const texts = ["", "\n", "a", "a\n", "a\nb", "a\nx\nb", "x\na\nb", "a\na", "a\na\na", "b\n\na\n", "a\nb\nc\nd"];
    for (const from of texts)
      for (const to of texts) {
        const e = lineEdit(from, to);
        const ls = from.split("\n");
        if (e) {
          expect(e.end).toBeGreaterThanOrEqual(e.start);
          ls.splice(e.start - 1, e.end - e.start + 1, ...e.lines);
        }
        expect(ls.join("\n")).toBe(to);
      }
  });

  it("stays read-only and never writes after a failed load", async () => {
    disk = new Error("timed out");
    const { inst, save, type } = await open();
    expect(mon.readOnly).toBe(true);
    type("typed");
    save.click();
    await flush();
    expect(api.fsWrite).not.toHaveBeenCalled();
    inst.dispose();
  });

  it("asks on close: cancel keeps, discard closes, a failed save keeps", async () => {
    const save = vi.fn(async () => false);
    const untrack = trackDoc("x", { title: "x.ts", isDirty: () => true, save });
    const close = vi.fn();
    void guardUnsaved(["other"], close);
    expect(close).toHaveBeenCalledTimes(1);
    for (const [label, calls] of [["Cancel", 1], ["Save", 1], ["Don't Save", 2]] as const) {
      const p = guardUnsaved(["x"], close);
      button(label).click();
      await p;
      expect(close).toHaveBeenCalledTimes(calls);
    }
    expect(save).toHaveBeenCalledTimes(1);
    untrack();
  });

  it("asks again when the user typed while the save was writing", async () => {
    let dirty = true;
    const save = vi.fn(async () => true); // written, but new text came meanwhile
    const untrack = trackDoc("y", { title: "y.ts", isDirty: () => dirty, save });
    const close = vi.fn();
    const p = guardUnsaved(["y"], close);
    button("Save").click();
    await flush();
    await new Promise((r) => setTimeout(r, 0));
    expect(close).not.toHaveBeenCalled();
    dirty = false;
    button("Save").click();
    expect(await p).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
    untrack();
  });

  it("automatic clean-up keeps a Space with unsaved text", () => {
    const keep = store.addSpace("mem-old", null, "/mem");
    store.openDoc({ kind: "editor", title: "n", path: "/mem/n", machine: null }, { spaceId: keep.id });
    const id = store.docIds({ spaceId: keep.id })[0];
    const untrack = trackDoc(id, { title: "n", isDirty: () => true, save: async () => true });
    expect(store.removeStaleMemorySpaces("other", "/mem")).toBe(0);
    untrack();
    expect(store.removeStaleMemorySpaces("other", "/mem")).toBe(1);
  });

  it("a save keeps the byte order mark, and finds mixed line ends", () => {
    expect(keepBom("\uFEFFa", "b")).toBe("\uFEFFb");
    expect(keepBom("a", "b")).toBe("b");
    expect(["a\r\nb\n", "a\rb", "a\r\nb\r\n", "a\nb"].map(mixedLineEnds)).toEqual([true, true, false, false]);
  });

  it("asks again when the file changes while the question is open", async () => {
    disk = "agent 1";
    const saved = saveChecked("/w/a.txt", null, "base", "mine");
    await flush();
    disk = "agent 2";
    button("Overwrite").click();
    await flush();
    expect(disk).toBe("agent 2");
    button("Cancel").click();
    expect(await saved).toBe(false);
    expect(disk).toBe("agent 2");
  });

  it("tells a missing file from a connection error", () => {
    expect(isMissingFile("/a: No such file or directory (os error 2)")).toBe(true);
    expect(isMissingFile('{"error":{"kind":"not_found","message":"no file /a"}}')).toBe(true);
    expect(isMissingFile("hc rpc timed out: file.read")).toBe(false);
    expect(isMissingFile('unknown machine "x"')).toBe(false);
  });

  it("sends terminal input one write at a time, in order, also after an error", async () => {
    const sent: string[] = [];
    const finish: Array<{ ok: () => void; fail: (e: Error) => void }> = [];
    invokeMock.mockImplementation((_c, a) => {
      sent.push(atob((a as { dataB64: string }).dataB64));
      return new Promise((ok, fail) => finish.push({ ok: () => ok({}), fail }));
    });
    const first = api.ptyWrite("t", "a").catch(() => {});
    void api.ptyWrite("t", "b");
    void api.ptyWrite("t", "c");
    expect(sent).toEqual(["a"]);
    finish[0].fail(new Error("x"));
    await first;
    await flush();
    expect(sent).toEqual(["a", "b"]);
    finish[1].ok();
    await flush();
    expect(sent).toEqual(["a", "b", "c"]);
    finish[2].ok();
    invokeMock.mockImplementation(async () => ({}));
  });
});

describe("Ctrl+S with several editors open", () => {
  // Monaco's addCommand was one binding for all editors: only the editor opened last could be saved.
  it("saves the editor that has the focus, and nothing after the pane is closed", () => {
    const a = document.createElement("div");
    const b = document.createElement("div");
    const inner = document.createElement("textarea");
    a.appendChild(inner);
    document.body.append(a, b);
    const saved: string[] = [];
    const removeA = onSaveKey(a, () => saved.push("a"));
    const removeB = onSaveKey(b, () => saved.push("b"));
    const press = (el: HTMLElement, init: KeyboardEventInit) =>
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "s", bubbles: true, cancelable: true, ...init }));

    expect(press(inner, { ctrlKey: true })).toBe(false); // handled: the browser's own save dialog stays closed
    expect(saved).toEqual(["a"]);
    press(inner, {}); // a plain "s" is text
    press(inner, { ctrlKey: true, shiftKey: true });
    expect(saved).toEqual(["a"]);
    press(b, { ctrlKey: true });
    expect(saved).toEqual(["a", "b"]);

    removeA();
    removeB();
    press(inner, { ctrlKey: true });
    expect(saved).toEqual(["a", "b"]);
    a.remove();
    b.remove();
  });
});

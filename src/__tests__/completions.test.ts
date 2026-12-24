import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => ({})), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
import { api } from "../api";
import { latexExtension } from "../extensions/builtins/latex";
import { labelsIn, latexPlace, parseBib, shortAuthors } from "../extensions/builtins/latex_index";
import { completionOptions, countWords, installCompletions, registerCompletionSource, setCompletionFile } from "../panes/completions";

const model = (text: string, lang: string, version = 1) => ({
  getLanguageId: () => lang,
  getVersionId: () => version,
  getValue: () => text,
  getValueLength: () => text.length,
  getValueInRange: () => text, // the cursor is at the end
  getWordUntilPosition: () => ({ startColumn: text.length - /\w*$/.exec(text)![0].length + 1 }),
  getWordAtPosition: () => ({ word: /\w*$/.exec(text)![0] }),
  isDisposed: () => false,
});
type Row = { label: string | { label: string; description?: string }; insertText: string; filterText?: string; range: { startColumn: number } };
type Provide = (m: unknown, pos: unknown, ctx: unknown) => Promise<{ suggestions: Row[] }>;

const models: unknown[] = [];
let provide!: Provide;
installCompletions({
  languages: {
    registerCompletionItemProvider: (_: string, p: { provideCompletionItems: Provide }) => (provide = p.provideCompletionItems),
    getLanguages: () => [{ id: "python", loader: async () => ({ language: { keywords: ["else", "if", "return", 3] } }) }],
    CompletionItemKind: { Text: 18, Reference: 21 },
    CompletionTriggerKind: { Invoke: 0, TriggerCharacter: 1 },
  },
  editor: { getModels: () => models },
} as never);
const ask = async (m: ReturnType<typeof model>, triggerKind = 0) =>
  (await provide(m, { lineNumber: 1, column: m.getValue().length + 1 }, { triggerKind })).suggestions;

describe("word completion", () => {
  it("offers words of this file, keywords, then words of open files in the same language", async () => {
    const m = model("total_count = 1\nretu", "python");
    models.push(m, model("other_file", "python"), model("fn rusty", "rust"));
    expect((await ask(m)).map((r) => r.insertText)).toEqual(["total_count", "else", "return", "other_file"]);
  });

  it("offers the typed word only when it also stands elsewhere, and nothing after a trigger character", async () => {
    expect((await ask(model("alpha\nalpha", "go"))).map((r) => r.insertText)).toEqual(["alpha"]);
    expect(await ask(model("alpha {", "go"), 1)).toEqual([]);
  });

  it("counts words with accents and leaves out short and very long ones", () => {
    expect([...countWords(`größe ab größe ${"f".repeat(80)}`)]).toEqual([["größe", 2]]);
  });

  it("does not open by itself while the user writes prose", () => {
    expect(completionOptions("latex").quickSuggestions).toBe(false);
    expect(completionOptions("python").quickSuggestions).toMatchObject({ other: true, comments: false });
  });
});

describe("LaTeX completion", () => {
  it("knows where a citation or a label is typed", () => {
    expect(latexPlace("split \\cite{")).toEqual({ kind: "cite", typed: "" });
    expect(latexPlace("\\citep[see][p. 3]{lee23, Kim 20")).toEqual({ kind: "cite", typed: "Kim 20" });
    expect(latexPlace("\\cite{a,\n  b")).toEqual({ kind: "cite", typed: "b" });
    expect(latexPlace("\\Cref{fig:a")).toEqual({ kind: "ref", typed: "fig:a" });
    for (const t of ["\\cite{a} and ", "\\href{http", "\\textbf{x", "{"]) expect(latexPlace(t)).toBeNull();
    expect(labelsIn("\\label{a} \\label{sec:b}")).toEqual(["a", "sec:b"]);
  });

  it("reads BibTeX entries with nested braces, accents and quotes", () => {
    const rows = parseBib(`@string{x = "y"}
@inproceedings{lee2023cache,
  booktitle = {Not This},
  author = {Lee, Ann and M{\\"u}ller, Jo and Others, A.},
  title = {{CACHE}: Efficient
           Tiering \\& More},
  year = 2023,
}
@article{ kim , title = "A {"}quoted{"} word", author="Ann Kim", date = {2020-05-01} }
@article{lee2023cache, title={again}}`);
    expect(rows).toEqual([
      expect.objectContaining({ text: "lee2023cache", detail: "Lee et al. 2023 · CACHE: Efficient Tiering & More" }),
      expect.objectContaining({ text: "kim", detail: 'Kim 2020 · A "quoted" word' }),
    ]);
    expect(rows[0].search).toContain("Muller");
    expect(shortAuthors("Ann Lee and Bo Kim")).toBe("Lee and Kim");
  });

  it("asks once, answers at once from then on, and replaces only the typed key", async () => {
    vi.useFakeTimers();
    const off: Array<() => void> = [];
    const stop = latexExtension.activate({
      registerCompletions: (l: string[], s: never) => off.push(registerCompletionSource(l, s)),
      log: { warn() {} },
    } as never) as () => void;
    const index = vi.spyOn(api, "latexIndex").mockResolvedValue({ bib: "@book{one, title={T}}", labels: [["sec:a", "a.tex"]] });
    const m = model("\\cite{on", "latex");
    setCompletionFile(m, "/p/a.tex", "devbox");
    const [row] = await ask(m, 1);
    expect(row).toMatchObject({ label: { label: "one", description: "T" }, insertText: "one", range: { startColumn: 7 } });
    const r = model("\\label{new} \\label{sec:a} \\ref{", "latex");
    setCompletionFile(r, "/p/a.tex", "devbox");
    expect((await ask(r, 1)).map((x) => x.insertText)).toEqual(["new", "sec:a"]);
    expect(index).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + 6000);
    index.mockResolvedValue({ bib: "@book{two, title={T}}", labels: [] });
    expect((await ask(m, 1))[0].insertText).toBe("one"); // not a wait
    expect((await ask(m, 1))[0].insertText).toBe("two");

    vi.setSystemTime(Date.now() + 6000);
    index.mockRejectedValue(new Error("machine is away"));
    expect((await ask(m, 1))[0].insertText).toBe("two"); // the last good answer stays
    stop();
    off.forEach((f) => f());
    expect(await ask(m, 1)).toEqual([]);
    vi.useRealTimers();
  });
});

// Regression: the LaTeX extension was imported in main.ts but never registered, so it did nothing.
it("main.ts registers every built-in extension", () => {
  const dir = "src/extensions/builtins";
  const main = readFileSync("src/main.ts", "utf8");
  const names = readdirSync(dir).flatMap((f) => [...readFileSync(`${dir}/${f}`, "utf8").matchAll(/export const (\w+): WorkbenchExtension/g)].map((m) => m[1]));
  expect(names).toContain("latexExtension");
  for (const n of names) expect(main).toContain(`extensions.register(${n},`);
});

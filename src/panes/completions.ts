import type { editor, languages, Position } from "monaco-editor";
import type { monaco as Monaco } from "./monaco_slim";

// The completion list of the editor, without a language server: the words of the open files of the same
// language and the keywords of that language. An extension adds a source, such as the citations of a paper.

export interface CompletionItem {
  text: string;
  /** Grey text at the right of the row. */
  detail?: string;
  /** More text that finds this row, such as the title of a paper. */
  search?: string;
}

export interface CompletionPlace {
  path: string;
  machine: string | null;
  /** The text before the cursor: its line and a few lines above. */
  before: string;
  /** The whole text of the document. */
  text: () => string;
}

/** Null when the cursor is not at a place for this source. `typed` is what an accepted row replaces. */
export type CompletionSource = (at: CompletionPlace) => null | { typed: string; items: Promise<CompletionItem[]> };

const sources = new Map<CompletionSource, string[]>();

export function registerCompletionSource(langs: string[], source: CompletionSource): () => void {
  sources.set(source, langs);
  return () => void sources.delete(source);
}

/** Prose: the list opens for a source or with Ctrl+Space, not while the user writes sentences. */
const PROSE = new Set(["plaintext", "markdown", "latex"]);

export const completionOptions = (lang: string): editor.IEditorOptions & editor.IGlobalEditorOptions => ({
  quickSuggestions: PROSE.has(lang) ? false : { other: true, comments: false, strings: false },
  wordBasedSuggestions: "off", // Monaco's own needs its worker for each word
  acceptSuggestionOnEnter: "smart", // a word that is already complete: Enter is a new line
  suggest: { showIcons: false },
});

const files = new WeakMap<object, { path: string; machine: string | null }>();

/** Says which file a model shows, for the sources. */
export const setCompletionFile = (model: object, path: string, machine: string | null) => void files.set(model, { path, machine });

const WORD = /[\p{L}_$][\p{L}\p{N}_$]{2,}/gu;
const MAX_TEXT = 1_000_000;
const MAX_WORDS = 5000;

/** Each word with how often it stands in the text. */
export function countWords(text: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const [w] of text.matchAll(WORD)) {
    if (w.length > 60) continue; // a hash or encoded data
    const n = out.get(w);
    if (n === undefined && out.size >= MAX_WORDS) continue;
    out.set(w, (n ?? 0) + 1);
  }
  return out;
}

const counted = new WeakMap<object, { version: number; words: Map<string, number> }>();

function wordsOf(model: editor.ITextModel): Map<string, number> {
  const version = model.getVersionId();
  const old = counted.get(model);
  if (old?.version === version) return old.words;
  const words = model.getValueLength() > MAX_TEXT ? new Map<string, number>() : countWords(model.getValue());
  counted.set(model, { version, words });
  return words;
}

const keywords = new Map<string, Promise<string[]>>();

/** The keywords in Monaco's grammar of a language. */
function keywordsOf(monaco: typeof Monaco, lang: string): Promise<string[]> {
  let p = keywords.get(lang);
  if (!p) {
    type Lazy = languages.ILanguageExtensionPoint & { loader?: () => Promise<{ language?: { keywords?: unknown } }> };
    const def = (monaco.languages.getLanguages() as Lazy[]).find((l) => l.id === lang && l.loader);
    p = Promise.resolve(def?.loader?.()).then(
      (m) => {
        const all = m?.language?.keywords;
        return Array.isArray(all) ? all.filter((k): k is string => typeof k === "string" && /^[a-z_]\w{2,}$/i.test(k)) : [];
      },
      () => [],
    );
    keywords.set(lang, p);
  }
  return p;
}

const BEFORE_LINES = 5;

export function installCompletions(monaco: typeof Monaco) {
  const place = (model: editor.ITextModel, pos: Position): CompletionPlace => {
    const from = { startLineNumber: Math.max(1, pos.lineNumber - BEFORE_LINES), startColumn: 1 };
    return {
      ...(files.get(model) ?? { path: "", machine: null }),
      before: model.getValueInRange({ ...from, endLineNumber: pos.lineNumber, endColumn: pos.column }, 1),
      text: () => model.getValue(),
    };
  };

  monaco.languages?.registerCompletionItemProvider("*", {
    // For the sources only. The words need none of them.
    triggerCharacters: ["{", ",", " ", ":", "-", ".", "/"],
    async provideCompletionItems(model, pos, context) {
      const lang = model.getLanguageId();
      const row = (label: string | languages.CompletionItemLabel, insertText: string, startColumn: number, more: Partial<languages.CompletionItem>) => ({
        label,
        insertText,
        kind: monaco.languages.CompletionItemKind.Text,
        range: { startLineNumber: pos.lineNumber, endLineNumber: pos.lineNumber, startColumn, endColumn: pos.column },
        ...more,
      });

      for (const [source, langs] of sources) {
        if (!langs.includes(lang)) continue;
        const found = source(place(model, pos));
        if (!found) continue;
        const items = await found.items;
        const start = pos.column - found.typed.length;
        return {
          suggestions: items.map((it, i) =>
            row({ label: it.text, description: it.detail }, it.text, start, {
              filterText: it.search ? `${it.text} ${it.search}` : it.text,
              sortText: String(i).padStart(6, "0"),
              kind: monaco.languages.CompletionItemKind.Reference,
            }),
          ),
        };
      }
      if (context.triggerKind === monaco.languages.CompletionTriggerKind.TriggerCharacter) return { suggestions: [] };

      const at = model.getWordUntilPosition(pos);
      const here = model.getWordAtPosition(pos)?.word;
      const seen = new Set<string>();
      const suggestions: languages.CompletionItem[] = [];
      const add = (w: string, order: string) => {
        if (seen.has(w)) return;
        seen.add(w);
        suggestions.push(row(w, w, at.startColumn, { sortText: order + w }));
      };
      for (const [w, n] of wordsOf(model)) if (w !== here || n > 1) add(w, "0"); // not the word being typed
      for (const k of await keywordsOf(monaco, lang)) add(k, "1");
      for (const m of monaco.editor.getModels()) {
        if (m !== model && !m.isDisposed() && m.getLanguageId() === lang) for (const w of wordsOf(m).keys()) add(w, "2");
      }
      return { suggestions };
    },
  });
}

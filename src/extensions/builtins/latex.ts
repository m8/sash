import { api } from "../../api";
import type { CompletionItem } from "../../panes/completions";
import type { WorkbenchExtension } from "../sdk";
import { labelsIn, latexPlace, parseBib } from "./latex_index";

interface PaperIndex {
  cites: CompletionItem[];
  labels: CompletionItem[];
}

const FRESH_MS = 5000;

/** Completion inside \\cite{…} and \\ref{…}. */
export const latexExtension: WorkbenchExtension = {
  id: "latex",
  name: "LaTeX",
  description: "Suggests citations inside \\cite{ } and labels inside \\ref{ }.",
  version: "1.0.0",
  defaultEnabled: true,
  activate(ctx) {
    /** Per folder: the last answer, and when it was asked for. */
    const papers = new Map<string, { at: number; index: Promise<PaperIndex> }>();

    const load = async (dir: string, machine: string | null): Promise<PaperIndex> => {
      const { bib, labels } = await api.latexIndex(dir, machine);
      return { cites: parseBib(bib), labels: labels.map(([text, detail]) => ({ text, detail })) };
    };

    /** The known index at once, read again behind it when it is old. The first time it waits. */
    const indexOf = (path: string, machine: string | null): Promise<PaperIndex> => {
      const dir = path.slice(0, path.lastIndexOf("/")) || "/";
      const key = `${machine ?? ""}:${dir}`;
      const known = papers.get(key);
      if (known && Date.now() - known.at < FRESH_MS) return known.index;
      const next = load(dir, machine);
      const entry = { at: Date.now(), index: known?.index ?? next };
      papers.set(key, entry);
      next.then(
        () => (entry.index = next),
        (err) => {
          ctx.log.warn(`citations: ${String(err)}`);
          if (!known) papers.delete(key); // ask again next time
        },
      );
      return entry.index;
    };

    ctx.registerCompletions(["latex"], (at) => {
      const place = latexPlace(at.before);
      if (!place || !at.path) return null;
      const index = indexOf(at.path, at.machine).catch((): PaperIndex => ({ cites: [], labels: [] }));
      const items = index.then((p) => {
        if (place.kind === "cite") return p.cites;
        const saved = new Set(p.labels.map((l) => l.text));
        const unsaved = [...new Set(labelsIn(at.text()))].filter((l) => !saved.has(l));
        return [...unsaved.map((text) => ({ text })), ...p.labels];
      });
      return { typed: place.typed, items };
    });
    return () => papers.clear();
  },
};

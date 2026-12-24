import type { CompletionItem } from "../../panes/completions";

/** One field of a BibTeX entry, with braces, accents and line breaks removed. */
function field(body: string, name: string): string {
  const m = new RegExp(`(?:^|[,\\s])${name}\\s*=\\s*`, "i").exec(body);
  if (!m) return "";
  const start = m.index + m[0].length;
  const open = body[start];
  let end = start;
  if (open === "{" || open === '"') {
    let depth = 0;
    for (end = start; end < body.length; end++) {
      if (body[end] === "{") depth++;
      else if (body[end] === "}") depth--;
      if (open === "{" ? depth === 0 : end > start && depth === 0 && body[end] === '"') break;
    }
  } else {
    while (end < body.length && !/[,}\n]/.test(body[end])) end++;
  }
  return body
    .slice(open === "{" || open === '"' ? start + 1 : start, end)
    .replace(/\\(?:[a-zA-Z]+\s*|[^a-zA-Z])/g, (c) => (/^\\[&%$#_]/.test(c) ? c[1] : ""))
    .replace(/[{}]/g, "")
    .replace(/[\s~]+/g, " ")
    .trim();
}

/** "Lee", "Lee and Kim" or "Lee et al." */
export function shortAuthors(authors: string): string {
  const names = authors
    .split(/ and /i)
    .map((n) => (n.includes(",") ? n.split(",")[0] : (n.trim().split(" ").pop() ?? "")).trim())
    .filter(Boolean);
  if (names.length > 2 || /^others$/i.test(names[1] ?? "")) return `${names[0]} et al.`;
  return names.join(" and ");
}

/** The entries of .bib files as rows: the key, then authors, year and title. */
export function parseBib(text: string): CompletionItem[] {
  const heads = [...text.matchAll(/^[ \t]*@(\w+)\s*[{(]\s*([^\s,{}()=]+)\s*,/gm)].filter((m) => !/^(comment|string|preamble)$/i.test(m[1]));
  const out = new Map<string, CompletionItem>();
  heads.forEach((m, i) => {
    if (out.has(m[2])) return;
    const body = text.slice(m.index + m[0].length, heads[i + 1]?.index ?? text.length);
    const authors = field(body, "author") || field(body, "editor");
    const year = field(body, "year") || field(body, "date").slice(0, 4);
    const title = field(body, "title");
    const who = [shortAuthors(authors), year].filter(Boolean).join(" ");
    out.set(m[2], { text: m[2], detail: [who, title].filter(Boolean).join(" · "), search: `${authors} ${year} ${title}` });
  });
  return [...out.values()];
}

export const labelsIn = (text: string): string[] => [...text.matchAll(/\\label\{([^{}]+)\}/g)].map((m) => m[1]);

/** The key being typed inside \\cite{…} or \\ref{…} and their relatives, or null elsewhere. */
export function latexPlace(before: string): { kind: "cite" | "ref"; typed: string } | null {
  const m = /\\([a-zA-Z]+)\*?(?:\s*\[[^\]]*\])*\{([^{}]*)$/.exec(before);
  if (!m) return null;
  const kind = /cite/i.test(m[1]) ? "cite" : /ref$/i.test(m[1]) && m[1] !== "href" ? "ref" : null;
  return kind && { kind, typed: /[^,\n]*$/.exec(m[2])![0].trimStart() };
}

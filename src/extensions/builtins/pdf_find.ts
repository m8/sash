/** Text of one PDF page prepared for search. Character i of `text` comes from item `item[i]`, offsets `from[i]`..`to[i]`. */
export interface PageText {
  text: string;
  item: number[];
  from: number[];
  to: number[];
}

/**
 * Lower case, without accents and ligatures, with single spaces, and with words joined again that
 * were hyphenated at a line end. `items` are the text items of PDF.js in order.
 */
export function foldPage(items: Array<{ str: string; hasEOL?: boolean }>): PageText {
  const out: string[] = [];
  const p: PageText = { text: "", item: [], from: [], to: [] };
  const push = (c: string, item: number, from: number, to: number) => {
    if (c === " " && (out.length === 0 || out[out.length - 1] === " ")) return;
    out.push(c);
    p.item.push(item);
    p.from.push(from);
    p.to.push(to);
  };
  let lineEnded = false;
  items.forEach(({ str, hasEOL }, n) => {
    let off = 0;
    for (const ch of str) {
      if (lineEnded) {
        lineEnded = false;
        if (out[out.length - 1] === "-" && /\p{L}/u.test(out[out.length - 2] ?? "") && /\p{Ll}/u.test(ch)) {
          out.pop();
          p.item.pop();
          p.from.pop();
          p.to.pop();
        } else {
          push(" ", n, off, off);
        }
      }
      // LaTeX may write an accent as a separate character (¨) before a dotless ı.
      const folded = ch
        .replace(/[^\x00-\x7f]/u, (c) => (/\p{Sk}/u.test(c) ? "" : c))
        .normalize("NFKD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/ı/g, "i");
      for (const c of folded) for (const unit of c.split("")) push(/\s/.test(unit) ? " " : unit, n, off, off + ch.length);
      off += ch.length;
    }
    if (hasEOL) lineEnded = true;
  });
  p.text = out.join("");
  return p;
}

/** Start and end (exclusive) of every match in `page.text`. */
export function findInPage(page: PageText, query: string): Array<[number, number]> {
  const q = foldPage([{ str: query }]).text.trim();
  const hits: Array<[number, number]> = [];
  if (!q) return hits;
  for (let i = page.text.indexOf(q); i >= 0; i = page.text.indexOf(q, i + q.length)) hits.push([i, i + q.length]);
  return hits;
}

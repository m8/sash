import { describe, expect, it } from "vitest";
import { findInPage, foldPage } from "../extensions/builtins/pdf_find";

/** The original text of every match, taken from the items through the stored offsets. */
const found = (items: Array<{ str: string; hasEOL?: boolean }>, query: string) => {
  const page = foldPage(items);
  return findInPage(page, query).map(([s, e]) => {
    const a = page.item[s];
    const b = page.item[e - 1];
    if (a === b) return items[a].str.slice(page.from[s], page.to[e - 1]);
    return `${items[a].str.slice(page.from[s])}|${items[b].str.slice(0, page.to[e - 1])}`;
  });
};

describe("PDF text search", () => {
  it("finds every match on a page, not only the first", () => {
    expect(found([{ str: "Needle and needle" }, { str: ", NEEDLE" }], "needle")).toEqual(["Needle", "needle", "NEEDLE"]);
  });

  it("finds words that the PDF splits over items, lines and hyphens", () => {
    expect(found([{ str: "sched" }, { str: "uler" }], "scheduler")).toEqual(["sched|uler"]);
    expect(found([{ str: "resource", hasEOL: true }, { str: "sharing" }], "resource sharing")).toEqual(["resource|sharing"]);
    expect(found([{ str: "perfor-", hasEOL: true }, { str: "mance" }], "performance")).toEqual(["perfor-|mance"]);
    expect(found([{ str: "perfor-" }, { str: "", hasEOL: true }, { str: "mance" }], "performance")).toEqual(["perfor-|mance"]);
  });

  it("ignores ligatures and accents", () => {
    expect(found([{ str: "an eﬃcient oﬀer" }], "efficient")).toEqual(["eﬃcient"]);
    expect(found([{ str: "Naïve" }], "naive")).toEqual(["Naïve"]);
    expect(found([{ str: "Na¨ıve" }], "naïve")).toEqual(["Na¨ıve"]);
    expect(found([{ str: "İstanbul" }], "istanbul")).toEqual(["İstanbul"]);
  });

  it("returns nothing for an empty query", () => {
    expect(found([{ str: "a b" }], "  ")).toEqual([]);
  });
});

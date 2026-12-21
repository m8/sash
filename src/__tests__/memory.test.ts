import { describe, expect, it } from "vitest";
import { markSeen, parseLog, unseen } from "../extensions/builtins/memory_model";

const DAY = `2026-12-16
==========

## sash
- [10:48] claude@laptop: a
  why a
- 11:19 claude@laptop: b

## cedar
- [11:38] claude@devbox: c
- merged summary without time
`;

describe("memory day file", () => {
  it("parses project sections, entries and continuation lines", () => {
    const es = parseLog("2026-12-16", DAY);
    expect(es.map((e) => [e.project, e.time, e.who, e.text])).toEqual([
      ["sash", "10:48", "claude@laptop", "a\nwhy a"],
      ["sash", "11:19", "claude@laptop", "b"],
      ["cedar", "11:38", "claude@devbox", "c"],
      ["cedar", "", "", "merged summary without time"],
    ]);
  });

  it("tracks which entries were seen", () => {
    localStorage.removeItem("workbench.memorySeen");
    const es = parseLog("2026-12-16", DAY);
    expect(unseen(es).length).toBe(4);
    markSeen(es.slice(0, 3).map((e) => e.key));
    expect(unseen(es).map((e) => e.text)).toEqual(["merged summary without time"]);
  });
});

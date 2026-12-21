import { describe, expect, it } from "vitest";
import { lineChanges } from "../panes/change_bars";

const L = (s: string) => s.split("");

describe("change bars", () => {
  it("finds added, changed and deleted lines", () => {
    expect(lineChanges(L("abc"), L("abc"))).toEqual([]);
    expect(lineChanges(L("abc"), L("abxc"))).toEqual([{ kind: "add", from: 3, to: 3 }]);
    expect(lineChanges(L("abc"), L("aXc"))).toEqual([{ kind: "mod", from: 2, to: 2 }]);
    expect(lineChanges(L("abcd"), L("ad"))).toEqual([{ kind: "del", from: 2, to: 2 }]);
    expect(lineChanges(L("abc"), L("ab"))).toEqual([{ kind: "del", from: 2, to: 2 }]);
    expect(lineChanges([], L("ab"))).toEqual([{ kind: "add", from: 1, to: 2 }]);
  });

  it("keeps separate changes apart", () => {
    expect(lineChanges(L("abcdefgh"), L("aXcdefYZgh1"))).toEqual([
      { kind: "mod", from: 2, to: 2 },
      { kind: "add", from: 7, to: 8 },
      { kind: "add", from: 11, to: 11 },
    ]);
    expect(lineChanges(L("abcdef"), L("acdXYf"))).toEqual([
      { kind: "del", from: 2, to: 2 },
      { kind: "mod", from: 4, to: 5 },
    ]);
  });

  it("marks everything between the equal ends when the texts differ too much", () => {
    const old = Array.from({ length: 4000 }, (_, i) => `o${i}`);
    const now = Array.from({ length: 4000 }, (_, i) => `n${i}`);
    expect(lineChanges(["s", ...old, "e"], ["s", ...now, "e"])).toEqual([{ kind: "mod", from: 2, to: 4001 }]);
  });
});

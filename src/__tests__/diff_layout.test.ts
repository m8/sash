import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { fitDiff } from "../panes/diff_layout";

describe("diff editor size", () => {
  // Regression: a diff kept its first height after a resize, and was empty after it had been a hidden tab.
  it("follows its host, and keeps the last size while hidden", () => {
    const layout = vi.fn();
    fitDiff({ layout }, { clientWidth: 800, clientHeight: 600 });
    fitDiff({ layout }, { clientWidth: 0, clientHeight: 0 });
    expect(layout.mock.calls).toEqual([[{ width: 800, height: 600 }]]);
  });

  it("is never laid out without a size", () => {
    const src = readFileSync(resolve(__dirname, "../panes/diff.ts"), "utf8");
    expect(src).not.toContain("diffEditor.layout()");
    expect(src.match(/fitDiff\(diffEditor, host\)/g)).toHaveLength(2);
  });
});

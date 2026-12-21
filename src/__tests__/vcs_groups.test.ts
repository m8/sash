import { describe, expect, it } from "vitest";
import { groupChanges } from "../ui/vcs_groups";

const f = (path: string, status = "U") => ({ path, status, staged: false });

describe("source control groups", () => {
  it("keeps tracked changes apart and puts new files under one folder row per top folder", () => {
    const g = groupChanges([
      f("docs/paper/plan.md", "M"),
      f("log/results/2026-12/14/a.csv"),
      f("log/results/2026-12/15/b.csv"),
      f("docs/paper/review.md"),
      f("docs/paper/pdf/x.pdf"),
      f("notes.txt"),
      f("scratch/"),
    ]);
    expect(g.tracked.map((x) => x.path)).toEqual(["docs/paper/plan.md"]);
    expect(g.untracked.map((u) => [u.dir, u.files.length])).toEqual([
      ["", 1],
      ["docs/paper", 2],
      ["log/results/2026-12", 2],
      ["scratch", 1],
    ]);
  });
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { rootLoadMessage } from "../ui/explorer";

// Tauri's drag-region script already toggles maximize on a double-click.
// A second dblclick -> toggleMaximize handler cancels it (window never maximizes).
describe("window chrome", () => {
  it("does not toggle maximize from a dblclick handler on drag regions", () => {
    const src = readFileSync(resolve(__dirname, "../main.ts"), "utf8");
    const dbl = /addEventListener\("dblclick"[\s\S]{0,300}?toggleMaximize/;
    expect(dbl.test(src)).toBe(false);
  });
});

// Agent rows: hover like Space rows, but no color change when an agent is selected.
describe("agent rows", () => {
  it("hover like Space rows, have no selected background, and keep the state dot visible", () => {
    const css = readFileSync(resolve(__dirname, "../style.css"), "utf8");
    expect(css).toMatch(/\.agent-row:hover\s*\{\s*background: var\(--hover\);\s*\}/);
    expect(css).not.toMatch(/\.agent-row\.active\s*\{/);
    expect(css).not.toMatch(/\.agent-row:hover \.agent-dot\s*\{/);
  });
});

describe("explorer root error", () => {
  // Regression: a deleted folder on a connected machine was reported as "devbox unreachable".
  it("says the folder is missing instead of unreachable", () => {
    const err = "ls: cannot access '/home/u/research/gone': No such file or directory";
    expect(rootLoadMessage(err, "/home/u/research/gone", "devbox")).toBe("/home/u/research/gone does not exist on devbox");
    expect(rootLoadMessage("ssh: connect timed out", "/x", "devbox")).toBe("devbox unreachable — will retry when reconnected");
    expect(rootLoadMessage("Permission denied", "/root", null)).toBe("No permission to read /root");
  });
});

describe("new Space folder checks", () => {
  it("tells a missing folder from other errors", async () => {
    const { folderMissing, isPlainFolderName } = await import("../ui/space_modal");
    expect(folderMissing("ls: cannot access '/x': No such file or directory")).toBe(true);
    expect(folderMissing("/x: No such file or directory (os error 2)")).toBe(true);
    expect(folderMissing("machine devbox is not connected")).toBe(false);
    expect(isPlainFolderName("google-traces")).toBe(true);
    for (const bad of ["", ".", "..", "a/b", "../x", "a b"]) expect(isPlainFolderName(bad)).toBe(false);
  });
});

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

describe("sidebar footer", () => {
  // Regression: the footer's padding and gaps left 62px for the label, so it showed "This co…".
  it("leaves room for \"This computer\" at the default width", () => {
    const css = readFileSync(resolve(__dirname, "../style.css"), "utf8");
    const px = (selector: string, prop: string) => {
      const start = css.indexOf(`\n${selector} {`);
      expect(start, selector).toBeGreaterThan(-1);
      const rule = css.slice(start, css.indexOf("}", start));
      const value = rule.match(new RegExp(`[\\s;]${prop}: (?:0 )?(\\d+)px`));
      expect(value, `${selector} ${prop}`).not.toBeNull();
      return Number(value![1]);
    };
    const actions = 2 * px(".icon-btn", "min-width") + px(".pane-actions", "gap");
    const button = px(".sidebar", "width") - 2 * px(".rail-bottom", "padding") - px(".rail-bottom", "gap") - actions;
    const icons = 13 + px(".machine-dot", "width") + 11; // monitor, dot, chevron
    const inside = 2 * (px(".rail-host-btn", "padding") + px(".rail-host-btn", "border")) + 3 * px(".rail-host-btn", "gap");
    const label = Math.min(button, px(".rail-host-btn", "max-width")) - inside - icons;
    expect(label).toBeGreaterThanOrEqual(83); // the text in Inter Medium 12px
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

describe("terminal title bar", () => {
  it("offers a new Space for the shell's folder in its menu, not as a button", () => {
    const src = readFileSync(resolve(__dirname, "../main.ts"), "utf8");
    expect(src).not.toContain("promote-space-btn");
    expect(src).toMatch(/add\(`Convert View to Space "\$\{basename\(cwd\)\}"`, \(\) => convertViewToSpace\(viewId, pane\.id\)\)/);
  });
});

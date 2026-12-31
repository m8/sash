import { describe, expect, it, vi } from "vitest";
import { installMockBridge } from "./mock_bridge";
installMockBridge({ invoke: async () => (null) });
import { fileTypeIcon, setiIconOf } from "../ui/icons";
import { SETI_GLYPHS } from "../ui/file_icons_seti";
import { withDefaults } from "../settings";

describe("file icons, as VS Code's Seti theme draws them", () => {
  it("picks the icon and colour VS Code picks", () => {
    expect(setiIconOf("main.ts")).toEqual(["typescript", "blue"]);
    expect(setiIconOf("app.test.ts")).toEqual(["typescript", "orange"]); // the longer extension wins
    expect(setiIconOf("package.json")).toEqual(["json", "yellow"]);
    expect(setiIconOf("tsconfig.json")).toEqual(["tsconfig", "blue"]);
    expect(setiIconOf("README.md")).toEqual(["info", "blue"]);
    expect(setiIconOf("LICENSE")).toEqual(["license", "yellow"]);
    expect(setiIconOf(".gitignore")).toEqual(["git", "ignore"]);
    expect(setiIconOf("Makefile")).toEqual(["makefile", "orange"]);
    expect(setiIconOf("lib.rs")).toEqual(["rust", "grey"]);
    expect(setiIconOf("install.sh")).toEqual(["shell", "green"]);
    expect(setiIconOf("paper.tex")).toEqual(["tex", "blue"]);
    expect(setiIconOf("notes.unknownext")).toEqual(["default", "white"]);
  });

  it("every rule has a glyph, and an icon is one coloured SVG", () => {
    for (const name of ["a.ts", "b.py", "c.pdf", "d.png", "Dockerfile", "x"]) {
      const [glyph] = setiIconOf(name);
      expect(SETI_GLYPHS[glyph], name).toBeDefined();
    }
    const svg = fileTypeIcon("main.ts", false);
    expect(svg).toMatch(/^<svg class="svg-icon seti-icon"[^>]*fill="var\(--fi-blue\)"/);
    expect(svg).not.toMatch(/#[0-9a-f]{6}|<style|Gradient/i); // the theme gives the colour
  });

  it("a saved theme that no longer exists falls back to the default", () => {
    expect(withDefaults({ fileIcons: "vscode" }).fileIcons).toBe("sash");
    expect(withDefaults({ fileIcons: "material" }).fileIcons).toBe("material");
  });
});

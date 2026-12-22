import { afterEach, describe, expect, it } from "vitest";
import { applyFileIconTheme, applyThemePalette, THEME, THEMES } from "../theme";

const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const css = (name: string) => document.documentElement.style.getPropertyValue(name);

describe("themes", () => {
  afterEach(() => {
    applyThemePalette("dark-modern");
    applyFileIconTheme("sash");
  });

  it("the light theme is readable: text and status colors on every background", () => {
    const t = THEMES["github-light"];
    for (const bg of [t.bg, t.surface, t.panel, t.hover]) {
      for (const c of [t.fg, t.bright, t.muted, t.accent, t.green, t.yellow, t.red, t.purple]) {
        expect(contrast(c, bg), `${c} on ${bg}`).toBeGreaterThan(4);
      }
    }
  });

  it("going back to a dark theme leaves nothing of the light one", () => {
    applyThemePalette("github-light");
    applyFileIconTheme("sash");
    const lightIcon = css("--fi-blue");
    expect([THEME.light, css("color-scheme"), css("--tint")]).toEqual([true, "light", "0, 0, 0"]);
    applyThemePalette("github-dark");
    applyFileIconTheme("sash");
    expect([THEME.light, css("color-scheme"), css("--tint")]).toEqual([false, "dark", "255, 255, 255"]);
    expect(css("--fi-blue")).not.toBe(lightIcon);
  });
});

// Cohesive theme presets shared by CSS variables, Monaco editor, xterm.js, and Source Control.

export interface ThemePalette {
  id: string;
  label: string;
  bg: string;
  surface: string;
  surfaceDeep: string;
  panel: string;
  hover: string;
  selected: string;
  border: string;
  borderFocus: string;
  fg: string;
  bright: string;
  muted: string;
  dim: string;
  accent: string;
  green: string;
  yellow: string;
  red: string;
  purple: string;
  cyan: string;
  selection: string;
  lineHighlight: string;
  /** Dark text on a light background: Monaco, overlays, shadows and the terminal's black and white follow. */
  light?: boolean;
}

export const THEMES: Record<string, ThemePalette> = {
  "dark-modern": {
    id: "dark-modern",
    label: "Dark Modern",
    bg: "#181818",
    surface: "#1e1e1e",
    surfaceDeep: "#141414",
    panel: "#222224",
    hover: "#2a2a2d",
    selected: "#31343b",
    border: "#2c2c2f",
    borderFocus: "#4a6b8a",
    fg: "#d4d4d4",
    bright: "#f3f3f3",
    muted: "#9a9a9e",
    dim: "#828286",
    accent: "#569cd6",
    green: "#73c991",
    yellow: "#e2c08d",
    red: "#e06c75",
    purple: "#b392f0",
    cyan: "#56b6c2",
    selection: "#264f78",
    lineHighlight: "#252528",
  },
  "tokyo-night": {
    id: "tokyo-night",
    label: "Tokyo Night",
    bg: "#16161e",
    surface: "#1a1b26",
    surfaceDeep: "#12131a",
    panel: "#1f2335",
    hover: "#262b40",
    selected: "#2e3650",
    border: "#292e42",
    borderFocus: "#7aa2f7",
    fg: "#c0caf5",
    bright: "#e4eaff",
    muted: "#8c96b8",
    dim: "#7680a5",
    accent: "#7aa2f7",
    green: "#9ece6a",
    yellow: "#e0af68",
    red: "#f7768e",
    purple: "#bb9af7",
    cyan: "#7dcfff",
    selection: "#2f3f6b",
    lineHighlight: "#222536",
  },
  "github-dark": {
    id: "github-dark",
    label: "GitHub Dark",
    bg: "#0d1117",
    surface: "#131820",
    surfaceDeep: "#090c10",
    panel: "#161b22",
    hover: "#21262d",
    selected: "#29313d",
    border: "#2b313a",
    borderFocus: "#58a6ff",
    fg: "#c9d1d9",
    bright: "#f0f6fc",
    muted: "#8b949e",
    dim: "#767e89",
    accent: "#58a6ff",
    green: "#3fb950",
    yellow: "#d29922",
    red: "#f85149",
    purple: "#bc8cff",
    cyan: "#39c5cf",
    selection: "#1f3a5f",
    lineHighlight: "#1b212b",
  },
  catppuccin: {
    id: "catppuccin",
    label: "Catppuccin Mocha",
    bg: "#181825",
    surface: "#1e1e2e",
    surfaceDeep: "#11111b",
    panel: "#242437",
    hover: "#2c2c42",
    selected: "#363650",
    border: "#313244",
    borderFocus: "#89b4fa",
    fg: "#cdd6f4",
    bright: "#f5f7ff",
    muted: "#a6adc8",
    dim: "#7d8299",
    accent: "#89b4fa",
    green: "#a6e3a1",
    yellow: "#f9e2af",
    red: "#f38ba8",
    purple: "#cba6f7",
    cyan: "#94e2d5",
    selection: "#3b4261",
    lineHighlight: "#26263a",
  },
  "github-light": {
    id: "github-light",
    label: "GitHub Light",
    light: true,
    bg: "#f6f8fa",
    surface: "#ffffff",
    surfaceDeep: "#eef1f4",
    panel: "#ffffff",
    hover: "#eaeef2",
    selected: "#dce3ea",
    border: "#d1d9e0",
    borderFocus: "#0969da",
    fg: "#1f2328",
    bright: "#0b0e12",
    muted: "#59636e",
    dim: "#67717d",
    accent: "#0969da",
    green: "#1a7f37",
    yellow: "#9a6700",
    red: "#cf222e",
    purple: "#8250df",
    cyan: "#1b7c83",
    selection: "#b6d7ff",
    lineHighlight: "#f3f5f8",
  },
};

// Mutable active theme reference so existing imports (`THEME.surface`, etc.) stay live.
export const THEME: ThemePalette = { ...THEMES["dark-modern"] };

export function applyThemePalette(themeId: string): ThemePalette {
  const next = THEMES[themeId] ?? THEMES["dark-modern"];
  Object.assign(THEME, { light: false }, next);
  const root = document.documentElement.style;
  root.setProperty("--bg", next.bg);
  root.setProperty("--surface", next.surface);
  root.setProperty("--surface-deep", next.surfaceDeep);
  root.setProperty("--panel", next.panel);
  root.setProperty("--hover", next.hover);
  root.setProperty("--selected", next.selected);
  root.setProperty("--border", next.border);
  root.setProperty("--border-focus", next.borderFocus);
  root.setProperty("--fg", next.fg);
  root.setProperty("--bright", next.bright);
  root.setProperty("--muted", next.muted);
  root.setProperty("--dim", next.dim);
  root.setProperty("--accent", next.accent);
  root.setProperty("--green", next.green);
  root.setProperty("--yellow", next.yellow);
  root.setProperty("--red", next.red);
  root.setProperty("--purple", next.purple);
  root.setProperty("--cyan", next.cyan);
  root.setProperty("--tint", next.light ? "0, 0, 0" : "255, 255, 255");
  root.setProperty("--shade", next.light ? "0.4" : "1");
  root.setProperty("--on-accent", next.light ? "#fff" : "#111");
  root.setProperty("color-scheme", next.light ? "light" : "dark");
  return next;
}

const FILE_ICON_ROLES = ["folder", "blue", "grey", "green", "yellow", "orange", "red", "purple", "pink", "white", "ignore"] as const;

/** Colors of the file icons, in the order of FILE_ICON_ROLES. A single color is used for every role. */
export const FILE_ICON_THEMES: Record<string, { label: string; colors: string[]; light?: string[] }> = {
  // VS Code's Seti colors (extensions/theme-seti). Folders have no icon in the explorer, as in VS Code.
  sash: {
    label: "Seti, as in VS Code",
    colors: ["#90949c", "#519aba", "#6d8086", "#8dc149", "#cbcb41", "#e37933", "#cc3e44", "#a074c4", "#f55385", "#d4d7d6", "#4d5a5e"],
    light: ["#6d7178", "#498ba7", "#627379", "#7fae42", "#b7b73b", "#cc6d2e", "#b8383d", "#9068b0", "#dd4b78", "#9a9e9d", "#3b4b52"],
  },
  simple: { label: "Simple (all grey)", colors: ["var(--muted)"] },
  material: {
    label: "Material",
    colors: ["#90a4ae", "#42a5f5", "#90a4ae", "#8bc34a", "#ffca28", "#ff7043", "#ef5350", "#ab47bc", "#ec407a", "#cfd8dc", "#607d8b"],
  },
  match: {
    label: "Same as the theme",
    colors: [
      "var(--muted)",
      "var(--accent)",
      "var(--muted)",
      "var(--green)",
      "var(--yellow)",
      "var(--yellow)",
      "var(--red)",
      "var(--purple)",
      "var(--red)",
      "var(--fg)",
      "var(--dim)",
    ],
  },
};

export function applyFileIconTheme(id: string) {
  const theme = FILE_ICON_THEMES[id] ?? FILE_ICON_THEMES.sash;
  const colors = (THEME.light && theme.light) || theme.colors;
  FILE_ICON_ROLES.forEach((role, i) =>
    document.documentElement.style.setProperty(`--fi-${role}`, colors[i] ?? colors[0]),
  );
}

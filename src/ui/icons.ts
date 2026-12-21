// Consistent VS Code Codicon-style UI icons + Seti/Material-style file-type SVGs.
// Licences of these icon sets: see THIRD-PARTY-NOTICES.md.
// Every icon uses a crisp 16x16 coordinate grid so stroke weights and vertical alignment match everywhere.

export type UiIconName =
  | "files"
  | "search"
  | "sourceControl"
  | "gitBranch"
  | "newFile"
  | "newFolder"
  | "refresh"
  | "chevronRight"
  | "chevronDown"
  | "chevronLeft"
  | "chevronsLeft"
  | "sidebarLeft"
  | "sidebarExplorer"
  | "plus"
  | "splitRight"
  | "splitDown"
  | "popOut"
  | "close"
  | "terminal"
  | "agent"
  | "diff"
  | "globe"
  | "filePdf"
  | "zoomIn"
  | "zoomOut"
  | "folderUp"
  | "winMin"
  | "winMax"
  | "unzoom"
  | "minus"
  | "discard"
  | "arrowUp"
  | "arrowDown"
  | "openFile"
  | "download"
  | "copy"
  | "check"
  | "more"
  | "monitor"
  | "server"
  | "settings"
  | "puzzle"
  | "timer"
  | "layoutGrid"
  | "layoutCols"
  | "layoutRows"
  | "layoutMainStack"
  | "layoutEqualize"
  | "layoutScroll"
  | "pin"
  | "memory";

const UI_PATHS: Record<UiIconName, string> = {
  // VS Code Codicon-inspired 16x16 crisp strokes
  files: `<path d="M2 3.5A1.5 1.5 0 0 1 3.5 2h3.1a1 1 0 0 1 .75.34l.9 1.06h4.25A1.5 1.5 0 0 1 14 4.9v7.6a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12.5v-9z" fill="currentColor" fill-opacity="0.16" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/>`,
  search: `<circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" stroke-width="1.35"/><path d="M10.4 10.4L14 14" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>`,
  sourceControl: `<circle cx="4.5" cy="3.5" r="1.6" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="11.5" cy="5" r="1.6" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="4.5" cy="12.5" r="1.6" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M4.5 5.1v5.8M11.5 6.6v1.2a2.5 2.5 0 0 1-2.5 2.5H4.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>`,
  gitBranch: `<circle cx="4.5" cy="3.5" r="1.5" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="11.5" cy="5.5" r="1.5" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="4.5" cy="12.5" r="1.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M4.5 5v6M11.5 7v1a2.5 2.5 0 0 1-2.5 2.5H4.5" fill="none" stroke="currentColor" stroke-width="1.3"/>`,
  newFile: `<path d="M4 2h5.2L12.5 5.3V13a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/><path d="M9 2v3.5h3.5M7.75 7.5v4M5.75 9.5h4" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"/>`,
  newFolder: `<path d="M2 4a1 1 0 0 1 1-1h3.2l1.2 1.4H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4z" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/><path d="M8 7v3.6M6.2 8.8h3.6" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"/>`,
  refresh: `<path d="M13 8a5 5 0 1 1-1.35-3.42" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/><path d="M13 2.75v2.75h-2.75" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>`,
  chevronRight: `<path d="M6 3.5L10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>`,
  chevronDown: `<path d="M3.5 6L8 10.5 12.5 6" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>`,
  chevronLeft: `<path d="M10 3.5L5.5 8 10 12.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>`,
  chevronsLeft: `<path d="M8.5 4L4.5 8l4 4M12.5 4l-4 4 4 4" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>`,
  sidebarLeft: `<rect x="2" y="2.5" width="12" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.25"/><path d="M6 2.5v11" stroke="currentColor" stroke-width="1.25"/><rect x="2.6" y="3.1" width="2.9" height="9.8" fill="currentColor" fill-opacity="0.25"/>`,
  sidebarExplorer: `<rect x="2" y="2.5" width="12" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.25"/><path d="M7.5 2.5v11M4 5.5h2M4 8h2M4 10.5h1.5" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>`,
  plus: `<path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>`,
  splitRight: `<rect x="2" y="2.5" width="12" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.25"/><path d="M8 2.5v11" stroke="currentColor" stroke-width="1.25"/>`,
  splitDown: `<rect x="2" y="2.5" width="12" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.25"/><path d="M2 8h12" stroke="currentColor" stroke-width="1.25"/>`,
  popOut: `<path d="M9.5 2.5h4v4M13.5 2.5L7.5 8.5M12 9.2v3.3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3.3" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>`,
  close: `<path d="M4.25 4.25l7.5 7.5M11.75 4.25l-7.5 7.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>`,
  terminal: `<rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.25"/><path d="M4.5 6.2L6.8 8.2 4.5 10.2M8.2 10.2h3.1" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>`,
  agent: `<path d="M8 2.2v2.1M6.4 2.2h3.2" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"/><rect x="2.6" y="4.4" width="10.8" height="8.6" rx="2.1" fill="currentColor" fill-opacity="0.16" stroke="currentColor" stroke-width="1.25"/><circle cx="6" cy="8.5" r="1.05" fill="currentColor"/><circle cx="10" cy="8.5" r="1.05" fill="currentColor"/><path d="M6.1 11h3.8M1.3 7.6v2.2M14.7 7.6v2.2" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>`,
  diff: `<rect x="2" y="2.5" width="12" height="11" rx="1.4" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M8 2.5v11M4 6.5h2M5 5.5v2M10 9.5h2" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"/>`,
  globe: `<circle cx="8" cy="8" r="5.75" fill="none" stroke="currentColor" stroke-width="1.25"/><ellipse cx="8" cy="8" rx="2.7" ry="5.75" fill="none" stroke="currentColor" stroke-width="1.15"/><path d="M2.5 6h11M2.5 10h11" stroke="currentColor" stroke-width="1.15"/>`,
  filePdf: `<path d="M3.5 1.8h6.2L13 5.1v9.1a.9.9 0 0 1-.9.9H3.5a.9.9 0 0 1-.9-.9V2.7a.9.9 0 0 1 .9-.9z" fill="var(--fi-red)" fill-opacity="0.16" stroke="var(--fi-red)" stroke-width="1.2" stroke-linejoin="round"/><path d="M9.5 1.9V5h3.2" fill="none" stroke="var(--fi-red)" stroke-width="1.2"/><text x="8" y="11.6" text-anchor="middle" font-size="4.4" font-weight="700" font-family="Inter,system-ui,sans-serif" fill="var(--fi-red)">PDF</text>`,
  zoomIn: `<circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M10.4 10.4L14 14M7 5v4M5 7h4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>`,
  zoomOut: `<circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M10.4 10.4L14 14M5 7h4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>`,
  folderUp: `<path d="M2 4a1 1 0 0 1 1-1h3.2l1.2 1.4H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4z" fill="none" stroke="currentColor" stroke-width="1.25"/><path d="M8 10.5v-4M6.2 8.2L8 6.4l1.8 1.8" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/>`,
  winMin: `<path d="M3.5 8h9" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/>`,
  winMax: `<rect x="3.5" y="3.5" width="9" height="9" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.3"/>`,
  unzoom: `<path d="M6.5 2.5v4h-4M9.5 13.5v-4h4M13.5 6.5h-4v-4M2.5 9.5h4v4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>`,
  minus: `<path d="M3.5 8h9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>`,
  discard: `<path d="M4 6.5H10a3 3 0 1 1 0 6H6" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/><path d="M6.2 4.2L3.8 6.5l2.4 2.3" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>`,
  arrowUp: `<path d="M8 12.5v-9M4.5 7L8 3.5 11.5 7" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>`,
  arrowDown: `<path d="M8 3.5v9M4.5 9L8 12.5 11.5 9" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>`,
  openFile: `<path d="M3.5 2h6L13 5.5V13a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/><path d="M9.5 2v3.5H13" fill="none" stroke="currentColor" stroke-width="1.25"/>`,
  download: `<path d="M8 2.5v7.5M5 7.2L8 10.2l3-3M3 12.5h10" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>`,
  copy: `<rect x="5.5" y="5.5" width="8" height="8" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.25"/><path d="M10.5 5.5V3.7a1.2 1.2 0 0 0-1.2-1.2H3.7a1.2 1.2 0 0 0-1.2 1.2v5.6a1.2 1.2 0 0 0 1.2 1.2h1.8" fill="none" stroke="currentColor" stroke-width="1.25"/>`,
  more: `<circle cx="3.5" cy="8" r="1.25" fill="currentColor"/><circle cx="8" cy="8" r="1.25" fill="currentColor"/><circle cx="12.5" cy="8" r="1.25" fill="currentColor"/>`,
  check: `<path d="M3.5 8.5L6.5 11.5 12.5 4.5" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/>`,
  monitor: `<rect x="2" y="2.6" width="12" height="8.2" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.25"/><path d="M5.5 13.4h5M8 10.8v2.6" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"/>`,
  server: `<rect x="2.5" y="2.4" width="11" height="4.8" rx="1.1" fill="none" stroke="currentColor" stroke-width="1.2"/><rect x="2.5" y="8.8" width="11" height="4.8" rx="1.1" fill="none" stroke="currentColor" stroke-width="1.2"/><circle cx="5" cy="4.8" r="0.7" fill="currentColor"/><circle cx="5" cy="11.2" r="0.7" fill="currentColor"/>`,
  settings: `<path d="M6.40 3.37 L6.56 1.76 L9.44 1.76 L9.60 3.37 L10.15 3.60 L11.39 2.57 L13.43 4.61 L12.40 5.85 L12.63 6.40 L14.24 6.56 L14.24 9.44 L12.63 9.60 L12.40 10.15 L13.43 11.39 L11.39 13.43 L10.15 12.40 L9.60 12.63 L9.44 14.24 L6.56 14.24 L6.40 12.63 L5.85 12.40 L4.61 13.43 L2.57 11.39 L3.60 10.15 L3.37 9.60 L1.76 9.44 L1.76 6.56 L3.37 6.40 L3.60 5.85 L2.57 4.61 L4.61 2.57 L5.85 3.60Z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><circle cx="8" cy="8" r="2" fill="none" stroke="currentColor" stroke-width="1.2"/>`,
  puzzle: `<path d="M6.2 3.2a1.4 1.4 0 1 1 2.6 0H12a1 1 0 0 1 1 1v2.9a1.4 1.4 0 1 1 0 2.6V13a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V9.7a1.4 1.4 0 1 0 0-2.6V4.2a1 1 0 0 1 1-1h3.2z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>`,
  timer: `<circle cx="8" cy="9" r="5" fill="none" stroke="currentColor" stroke-width="1.25"/><path d="M8 6.2V9l2 1.4M6.2 2h3.6M8 2v2" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/>`,
  layoutGrid: `<rect x="2" y="2.5" width="12" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.25"/><path d="M8 2.5v11M2 8h12" stroke="currentColor" stroke-width="1.2"/>`,
  layoutCols: `<rect x="2" y="2.5" width="12" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.25"/><path d="M6 2.5v11M10 2.5v11" stroke="currentColor" stroke-width="1.2"/>`,
  layoutRows: `<rect x="2" y="2.5" width="12" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.25"/><path d="M2 6.2h12M2 9.8h12" stroke="currentColor" stroke-width="1.2"/>`,
  layoutMainStack: `<rect x="2" y="2.5" width="12" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.25"/><path d="M8.5 2.5v11M8.5 8h5.5" stroke="currentColor" stroke-width="1.2"/>`,
  layoutScroll: `<rect x="4.5" y="2.5" width="7" height="11" rx="1.3" fill="none" stroke="currentColor" stroke-width="1.25"/><path d="M1.5 3.5v9M14.5 3.5v9" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"/>`,
  layoutEqualize: `<path d="M3 5.5h10M3 10.5h10M6 3.2L3.5 5.5 6 7.8M10 8.2l2.5 2.3L10 12.8" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/>`,
  memory: `<path d="M3 2.5h7.5L13 5v8.5H3z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M5.5 7h5M5.5 9.5h5M5.5 12h3" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/>`,
  pin: `<path d="M5.5 2.5h5l-.8 3.6 2 1.9v1.2H8.5v4.3l-.5.7-.5-.7V9.2H4.3V8l2-1.9-.8-3.6z" fill="currentColor" fill-opacity="0.2" stroke="currentColor" stroke-width="1.15" stroke-linejoin="round"/>`,
};

export function uiIcon(name: UiIconName, size = 15): string {
  return `<svg class="svg-icon" width="${size}" height="${size}" viewBox="0 0 16 16" aria-hidden="true">${UI_PATHS[name]}</svg>`;
}

function docBadge(color: string, label: string, fontSize = 4.9): string {
  return `<svg class="svg-icon" width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M3.4 1.8h6.2L13 5.2v9a.9.9 0 0 1-.9.9H3.4a.9.9 0 0 1-.9-.9V2.7a.9.9 0 0 1 .9-.9z" fill="${color}" fill-opacity="0.15" stroke="${color}" stroke-width="1.15" stroke-linejoin="round"/>
    <path d="M9.4 1.9v3.2h3.2" fill="none" stroke="${color}" stroke-width="1.15"/>
    <text x="7.8" y="11.9" text-anchor="middle" font-size="${fontSize}" font-weight="700" font-family="Inter,system-ui,sans-serif" fill="${color}">${label}</text>
  </svg>`;
}

function folderSvg(color: string, open: boolean): string {
  if (open) {
    return `<svg class="svg-icon" width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M1.8 4.2a1.1 1.1 0 0 1 1.1-1.1h3.3l1.1 1.3h5.4a1.1 1.1 0 0 1 1.1 1.1v1H3.2L1.8 12.2v-8z" fill="${color}" fill-opacity="0.32" stroke="${color}" stroke-width="1.1" stroke-linejoin="round"/>
      <path d="M2.9 6.6h11.3l-1.3 5.8a1 1 0 0 1-1 .8H2.6a.8.8 0 0 1-.8-1l1.1-5.6z" fill="${color}" fill-opacity="0.58" stroke="${color}" stroke-width="1.1" stroke-linejoin="round"/>
    </svg>`;
  }
  return `<svg class="svg-icon" width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M1.8 4a1.1 1.1 0 0 1 1.1-1.1h3.3l1.1 1.4h5.8a1.1 1.1 0 0 1 1.1 1.1v6.8a1.1 1.1 0 0 1-1.1 1.1H2.9a1.1 1.1 0 0 1-1.1-1.1V4z" fill="${color}" fill-opacity="0.45" stroke="${color}" stroke-width="1.1" stroke-linejoin="round"/>
  </svg>`;
}

// SVG icons for folders and files. The --fi-* colors come from the icon theme (FILE_ICON_THEMES in theme.ts).
export function fileTypeIcon(name: string, isDir: boolean, open = false): string {
  const lower = name.toLowerCase();

  // One color for all folders: coloring by directory name adds noise (calm UI rule).
  if (isDir) return folderSvg("var(--fi-folder)", open);

  // Exact filename matches
  if (lower === ".gitignore" || lower === ".gitmodules" || lower === ".gitattributes") {
    return `<svg class="svg-icon" width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 1.6L14.4 8 8 14.4 1.6 8 8 1.6z" fill="var(--fi-red)" fill-opacity="0.22" stroke="var(--fi-red)" stroke-width="1.2" stroke-linejoin="round"/>
      <circle cx="8" cy="6" r="1.2" fill="var(--fi-red)"/><circle cx="8" cy="10.4" r="1.2" fill="var(--fi-red)"/><circle cx="10.5" cy="8.2" r="1.1" fill="var(--fi-red)"/>
      <path d="M8 6v4.4M8 6.8l2.2 1.2" stroke="var(--fi-red)" stroke-width="1.1"/>
    </svg>`;
  }

  if (lower === "cargo.toml" || lower === "cargo.lock" || lower === "package.json" || lower === "package-lock.json") {
    const c = lower.startsWith("cargo") ? "var(--fi-orange)" : "var(--fi-green)";
    return `<svg class="svg-icon" width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 1.8l5.2 2.8v6.8L8 14.2l-5.2-2.8V4.6L8 1.8z" fill="${c}" fill-opacity="0.2" stroke="${c}" stroke-width="1.2" stroke-linejoin="round"/>
      <path d="M2.8 4.6L8 7.5l5.2-2.9M8 7.5v6.7" fill="none" stroke="${c}" stroke-width="1.15"/>
    </svg>`;
  }

  if (lower === "makefile" || lower === "cmakelists.txt" || lower === "dockerfile") {
    return `<svg class="svg-icon" width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2.2" y="2.8" width="11.6" height="10.4" rx="1.6" fill="var(--fi-green)" fill-opacity="0.16" stroke="var(--fi-green)" stroke-width="1.2"/>
      <path d="M4.8 6.4L7 8.2 4.8 10M8.2 10h3" fill="none" stroke="var(--fi-green)" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>`;
  }

  const ext = lower.includes(".") ? (lower.split(".").pop() ?? "") : "";

  switch (ext) {
    case "rs":
      return `<svg class="svg-icon" width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="5.3" fill="var(--fi-orange)" fill-opacity="0.18" stroke="var(--fi-orange)" stroke-width="1.25"/>
        <text x="8" y="10.4" text-anchor="middle" font-size="6.8" font-weight="700" font-family="Inter,system-ui,sans-serif" fill="var(--fi-orange)">R</text>
      </svg>`;
    case "ts":
    case "mts":
      return docBadge("var(--fi-blue)", "TS");
    case "tsx":
    case "jsx":
      return docBadge("var(--fi-cyan)", "TX");
    case "js":
    case "mjs":
    case "cjs":
      return docBadge("var(--fi-yellow)", "JS");
    case "py":
      return docBadge("var(--fi-cyan)", "PY");
    case "c":
      return docBadge("var(--fi-blue)", "C", 5.5);
    case "h":
    case "hpp":
      return docBadge("var(--fi-purple)", "H", 5.5);
    case "cpp":
    case "cc":
    case "cxx":
      return docBadge("var(--fi-blue)", "C+", 4.7);
    case "go":
      return docBadge("var(--fi-cyan)", "GO");
    case "lua":
      return docBadge("var(--fi-cyan)", "LU");
    case "md":
    case "mdx":
      return `<svg class="svg-icon" width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
        <rect x="2" y="3.2" width="12" height="9.6" rx="1.4" fill="var(--fi-blue)" fill-opacity="0.18" stroke="var(--fi-blue)" stroke-width="1.2"/>
        <path d="M4.2 10.3V5.8l2 2.2 2-2.2v4.5M11.3 5.8v4.3M9.8 8.7l1.5 1.5 1.5-1.5" fill="none" stroke="var(--fi-blue)" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`;
    case "tex":
    case "sty":
    case "cls":
      return docBadge("var(--fi-green)", "TX");
    case "bib":
      return docBadge("var(--fi-yellow)", "BI");
    case "pdf":
      return uiIcon("filePdf", 15);
    case "json":
    case "jsonc":
      return `<svg class="svg-icon" width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M6.2 3c-1.1 0-1.6.6-1.6 1.6v1.6c0 .8-.5 1.3-1.2 1.8.7.5 1.2 1 1.2 1.8v1.6c0 1 .5 1.6 1.6 1.6M9.8 3c1.1 0 1.6.6 1.6 1.6v1.6c0 .8.5 1.3 1.2 1.8-.7.5-1.2 1-1.2 1.8v1.6c0 1-.5 1.6-1.6 1.6" fill="none" stroke="var(--fi-yellow)" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`;
    case "toml":
    case "yaml":
    case "yml":
    case "ini":
    case "conf":
      return `<svg class="svg-icon" width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="2.3" fill="none" stroke="var(--fi-file)" stroke-width="1.25"/>
        <path d="M8 2.2v1.6M8 12.2v1.6M2.2 8h1.6M12.2 8h1.6M3.9 3.9l1.1 1.1M11 11l1.1 1.1M12.1 3.9L11 5M5 11l-1.1 1.1" stroke="var(--fi-file)" stroke-width="1.25" stroke-linecap="round"/>
      </svg>`;
    case "sh":
    case "bash":
    case "zsh":
      return `<svg class="svg-icon" width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
        <rect x="2" y="3" width="12" height="10" rx="1.5" fill="var(--fi-green)" fill-opacity="0.16" stroke="var(--fi-green)" stroke-width="1.2"/>
        <path d="M4.8 6.4L7 8.1 4.8 9.8M8.3 9.8h2.8" fill="none" stroke="var(--fi-green)" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`;
    case "css":
    case "scss":
    case "less":
      return docBadge("var(--fi-purple)", "CS");
    case "html":
    case "htm":
    case "xml":
      return `<svg class="svg-icon" width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M5.5 4.5L2.2 8l3.3 3.5M10.5 4.5L13.8 8l-3.3 3.5M8.8 3.5L7.2 12.5" fill="none" stroke="var(--fi-red)" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`;
    case "png":
    case "jpg":
    case "jpeg":
    case "gif":
    case "webp":
    case "svg":
    case "bmp":
      return `<svg class="svg-icon" width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
        <rect x="2" y="2.8" width="12" height="10.4" rx="1.4" fill="var(--fi-green)" fill-opacity="0.16" stroke="var(--fi-green)" stroke-width="1.2"/>
        <circle cx="5.6" cy="6" r="1.1" fill="var(--fi-yellow)"/>
        <path d="M2.6 11.4l3.1-3.1 2.2 2.1 2-2.2 3.5 3.2" fill="none" stroke="var(--fi-green)" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`;
    default:
      return `<svg class="svg-icon" width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M3.5 1.9h6.1L12.8 5.1v9a.9.9 0 0 1-.9.9H3.5a.9.9 0 0 1-.9-.9V2.8a.9.9 0 0 1 .9-.9z" fill="var(--fi-file)" fill-opacity="0.1" stroke="var(--fi-file)" stroke-width="1.15" stroke-linejoin="round"/>
        <path d="M9.4 2v3.2h3.2" fill="none" stroke="var(--fi-file)" stroke-width="1.15"/>
      </svg>`;
  }
}

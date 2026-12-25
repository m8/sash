// Consistent VS Code Codicon-style UI icons + Seti/Material-style file-type SVGs.
// Licences of these icon sets: see THIRD-PARTY-NOTICES.md.
import { SETI_DEFAULT, SETI_EXTENSIONS, SETI_GLYPHS, SETI_NAMES } from "./file_icons_seti";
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
  | "chevronUp"
  | "chevronLeft"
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
  | "archive"
  | "box"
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
  chevronUp: `<path d="M3.5 10L8 5.5 12.5 10" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>`,
  chevronLeft: `<path d="M10 3.5L5.5 8 10 12.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>`,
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
  archive: `<path d="M2.6 6v6.4a1.1 1.1 0 0 0 1.1 1.1h8.6a1.1 1.1 0 0 0 1.1-1.1V6M6.2 8.7h3.6" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/><rect x="1.8" y="2.5" width="12.4" height="3.5" rx="0.9" fill="none" stroke="currentColor" stroke-width="1.2"/>`,
  box: `<path d="M8 1.8l5.6 2.9v6.6L8 14.2l-5.6-2.9V4.7zM2.4 4.7L8 7.6l5.6-2.9M8 7.6v6.6" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>`,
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

// Folders and files. File icons are VS Code's Seti icons, chosen by the same rules as in VS Code: the file
// name first, then the longest extension ("test.ts" before "ts"). The --fi-* colors come from the icon
// theme (FILE_ICON_THEMES in theme.ts).
export function setiIconOf(name: string): [string, string] {
  const lower = name.toLowerCase();
  const byName = SETI_NAMES[lower];
  if (byName) return byName;
  const parts = lower.split(".");
  for (let i = 1; i < parts.length; i++) {
    const hit = SETI_EXTENSIONS[parts.slice(i).join(".")];
    if (hit) return hit;
  }
  return SETI_DEFAULT;
}

export function fileTypeIcon(name: string, isDir: boolean, open = false): string {
  if (isDir) return folderSvg("var(--fi-folder)", open);
  const [glyph, role] = setiIconOf(name);
  const [box, shapes] = SETI_GLYPHS[glyph] ?? SETI_GLYPHS[SETI_DEFAULT[0]];
  return `<svg class="svg-icon seti-icon" width="20" height="20" viewBox="${box}" fill="var(--fi-${role})" aria-hidden="true">${shapes}</svg>`;
}

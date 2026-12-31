import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";
import { confirmDialog, showToast } from "../ui/dialogs";
import { pasteSafe } from "./paste_safe";
import { api, machineOf } from "../api";
import { logger } from "../log";
import { store } from "../store";
import { registerPane, type PaneContext, type PaneInstance, type PluginPaneInput } from "./registry";
import { THEME } from "../theme";
import { settings } from "../settings";
import { isGlobalShortcut } from "../ui/shortcuts";
import { h } from "../ui/dom";

const ptyReceivers = new Map<string, (bytes: Uint8Array) => void>();
const ptyExitHandlers = new Map<string, () => void>();
let globalListenersAttached = false;

function ensurePtyListeners() {
  if (globalListenersAttached) return;
  globalListenersAttached = true;
  api.onPtyData(({ id, data_b64 }) => {
    const fn = ptyReceivers.get(id);
    if (!fn) return;
    const bin = atob(data_b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    fn(bytes);
  });
  api.onPtyExit((id) => {
    ptyExitHandlers.get(id)?.();
  });
}

/** The text of an OSC 52 clipboard write (`c;<base64>`). Empty for a read request (`?`) and for bad data. */
/** WebKit keeps at most 16 WebGL contexts, and each one holds memory. Above this count the
 *  terminals that were hidden first give theirs back; each hidden one does so after 10 minutes. */
export const MAX_WEBGL_CONTEXTS = 8;
const WEBGL_KEEP_HIDDEN_MS = 600_000;

export const MAX_OSC8_LINKS = 512;
export const PRUNE_OSC8_LINKS_TO = 256;

interface InternalBufferLine {
  _extendedAttrs?: Record<number, { urlId?: number }>;
}

interface InternalBuffer {
  lines: { length: number; get(i: number): InternalBufferLine | undefined };
}

interface InternalOscEntry {
  id: number;
  lines: Array<{ dispose(): void; isDisposed?: boolean }>;
}

interface InternalOscLinkService {
  registerLink(data: { uri: string; id?: string }): number;
  _bufferService?: {
    buffer?: InternalBuffer;
    buffers?: { normal?: InternalBuffer; alt?: InternalBuffer };
  };
  _dataByLinkId?: Map<number, InternalOscEntry>;
}

/**
 * Work around @xterm/xterm 5.5.0's OSC 8 hyperlink Marker leak:
 * Full-screen TUIs (Claude Code, Antigravity) repaint lines via CSI H / CSI K with fresh OSC 8 links
 * without calling clearMarkers(), causing buffer.markers and _oscLinkService._dataByLinkId to grow
 * without bound (~1.9 KB/marker, O(N^2) clearMarkers stalls, and multi-GB memory growth).
 *
 * When tracked links hit MAX_OSC8_LINKS, scan sparse _extendedAttrs across both buffers to keep
 * every link still visible in the buffer, dispose dead Markers, and cap overflow FIFO.
 */
export function installOsc8MarkerGuard(term: Terminal): void {
  const core = (term as unknown as { _core?: { _oscLinkService?: InternalOscLinkService } })._core;
  const svc = core?._oscLinkService;
  if (!svc || typeof svc.registerLink !== "function" || !(svc._dataByLinkId instanceof Map)) return;

  const origRegister = svc.registerLink.bind(svc);
  const collectLiveUrlIds = (): Set<number> | null => {
    const bs = svc._bufferService;
    if (!bs) return null;
    const bufs: InternalBuffer[] = [];
    if (bs.buffers?.normal) bufs.push(bs.buffers.normal);
    if (bs.buffers?.alt && bs.buffers.alt !== bs.buffers.normal) bufs.push(bs.buffers.alt);
    if (bufs.length === 0 && bs.buffer) bufs.push(bs.buffer);
    if (bufs.length === 0) return null;

    const live = new Set<number>();
    let sawExtendedAttrsShape = false;
    for (const buf of bufs) {
      const len = buf.lines?.length ?? 0;
      for (let i = 0; i < len; i++) {
        const line = buf.lines.get(i);
        const ext = line?._extendedAttrs;
        if (!ext || typeof ext !== "object") continue;
        sawExtendedAttrsShape = true;
        for (const k in ext) {
          const urlId = ext[k]?.urlId;
          if (urlId && urlId > 0) live.add(urlId);
        }
      }
    }
    return sawExtendedAttrsShape ? live : null;
  };

  const disposeEntry = (entry: InternalOscEntry) => {
    for (const m of [...entry.lines]) {
      try {
        m.dispose();
      } catch {}
    }
  };

  svc.registerLink = (data) => {
    const map = svc._dataByLinkId!;
    if (map.size >= MAX_OSC8_LINKS) {
      const live = collectLiveUrlIds();
      if (live) {
        for (const [id, entry] of [...map.entries()]) {
          if (!live.has(id)) disposeEntry(entry);
        }
      }
      if (map.size >= MAX_OSC8_LINKS) {
        for (const [, entry] of [...map.entries()]) {
          if (map.size <= PRUNE_OSC8_LINKS_TO) break;
          disposeEntry(entry);
        }
      }
    }
    return origRegister(data);
  };
}
let webglCount = 0;
const hiddenWebgl = new Map<HTMLElement, () => void>(); // hidden first comes first
const trimHiddenWebgl = () => {
  for (const drop of [...hiddenWebgl.values()]) {
    if (webglCount <= MAX_WEBGL_CONTEXTS) break;
    drop();
  }
};

const RESIZE_REDRAW_MS = [120, 400];
/** A terminal is never fitted below this size; the pane then keeps its last size. */
export const MIN_FIT_ROWS = 4;
export const MIN_FIT_COLS = 20;

export function osc52Text(data: string): string {
  const b64 = data.slice(data.indexOf(";") + 1);
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
  } catch {
    return "";
  }
}

// Resolve OSC 8 `file://` hyperlinks and plain-text code/doc/PDF/image paths in terminal output.
const FILE_EXTS =
  "c|h|cc|cpp|cxx|hh|hpp|hxx|cu|cuh|ptx|s|asm|rs|py|pyi|ts|tsx|mts|cts|js|jsx|mjs|cjs|go|java|kt|scala|zig|nim|lua|rb|php|sh|bash|zsh|fish|nix|md|mdx|tex|bib|cls|sty|json|jsonc|toml|yaml|yml|ini|cfg|conf|cmake|mk|txt|csv|tsv|log|sql|proto|graphql|html|htm|css|scss|less|xml|svg|png|jpg|jpeg|gif|webp|bmp|ico|pdf|lock|env|diff|patch";

const FILE_LINK_RE = new RegExp(
  `(?:(?:~\\/|\\/|\\.\\.?\\/|[A-Za-z0-9_.@-]+\\/)*[A-Za-z0-9_.@+-]+\\.(?:${FILE_EXTS})|(?:~\\/|\\/|\\.\\.?\\/|[A-Za-z0-9_.@-]+\\/)*(?:Makefile|CMakeLists\\.txt|Dockerfile|Justfile|Cargo\\.toml))(?:(?::\\d+(?:[:-]\\d+)?|#L\\d+(?:-L?\\d+)?))?(?=$|[\\s,;)\\]>"'\`])`,
  "gi",
);

export interface ParsedFileLink {
  path: string;
  line?: number;
  hasLine: boolean;
}

export interface BufferMatch {
  row: number;
  col: number;
  len: number;
}

export function findBufferMatches(
  lines: string[],
  query: string,
  caseSensitive: boolean,
): BufferMatch[] {
  if (!query) return [];
  const needle = caseSensitive ? query : query.toLowerCase();
  const out: BufferMatch[] = [];
  for (let row = 0; row < lines.length; row++) {
    const hay = caseSensitive ? lines[row] : lines[row].toLowerCase();
    let pos = 0;
    while (pos <= hay.length - needle.length) {
      const idx = hay.indexOf(needle, pos);
      if (idx < 0) break;
      out.push({ row, col: idx, len: needle.length });
      pos = idx + Math.max(1, needle.length);
    }
  }
  return out;
}

function normalizePosixPath(p: string): string {
  const isAbs = p.startsWith("/");
  const isHome = p === "~" || p.startsWith("~/");
  const rawParts = (isHome ? p.slice(2) : p).split("/");
  const out: string[] = [];
  for (const part of rawParts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (out.length > 0 && out[out.length - 1] !== "..") out.pop();
      else if (!isAbs && !isHome) out.push("..");
    } else {
      out.push(part);
    }
  }
  if (isHome) return out.length ? `~/${out.join("/")}` : "~";
  if (isAbs) return `/${out.join("/")}`;
  return out.join("/");
}

export function parseFileLinkTarget(raw: string, baseCwd: string | null): ParsedFileLink | null {
  let text = raw.trim();
  if (!text) return null;

  // Reject web/network URLs (handled by WebLinksAddon / window.open)
  if (/^(?:https?|mailto|ftp|ssh|data|javascript):/i.test(text)) {
    return null;
  }

  // Unwrap `vscode://file/...`, `cursor://file/...`, or `file://[host]/...`
  if (/^(?:vscode|cursor):\/\/file\//i.test(text)) {
    text = text.replace(/^(?:vscode|cursor):\/\/file/i, "");
  } else if (/^file:\/\//i.test(text)) {
    const rest = text.slice("file://".length);
    if (rest.startsWith("/")) {
      text = rest;
    } else {
      const slash = rest.indexOf("/");
      if (slash < 0) return null;
      text = rest.slice(slash);
    }
  }

  // Extract trailing line locator: `#L100-L103`, `#L100C5`, `#L100`, `#100`, `:100-103`, `:100:5`, `:100`
  let line: number | undefined;
  let hasLine = false;
  const hashMatch = text.match(/#L?(\d+)(?:(?:-L?\d+)|(?:C\d+))?$/i);
  if (hashMatch) {
    const n = Number(hashMatch[1]);
    if (Number.isFinite(n) && n > 0) {
      line = n;
      hasLine = true;
    }
    text = text.slice(0, hashMatch.index);
  } else {
    const colonMatch = text.match(/:(\d+)(?:[:-]\d+)?$/);
    if (colonMatch) {
      const n = Number(colonMatch[1]);
      if (Number.isFinite(n) && n > 0) {
        line = n;
        hasLine = true;
      }
      text = text.slice(0, colonMatch.index);
    }
  }

  // Strip query string if present on file:// URI
  const qIdx = text.indexOf("?");
  if (qIdx >= 0) text = text.slice(0, qIdx);

  try {
    text = decodeURIComponent(text);
  } catch {}

  text = text.trim();
  if (!text) return null;

  // Resolve relative path against live terminal / Space CWD
  if (!text.startsWith("/") && !text.startsWith("~/")) {
    const base = baseCwd?.trim().replace(/\/+$/, "");
    if (!base) return null;
    text = `${base}/${text}`;
  }

  const normalized = normalizePosixPath(text);
  if (!normalized || normalized === "/" || normalized === "~") return null;
  return { path: normalized, line, hasLine };
}

export interface BufferOccupancy {
  filledRows: number;
  baseY: number;
  rows: number;
}

export function isBufferCollapsedAfterClear(
  baseline: BufferOccupancy,
  current: BufferOccupancy,
): boolean {
  if (baseline.filledRows < 10 && baseline.baseY === 0) return false;
  if (current.baseY > 0) return false;
  const targetRows = Math.max(
    8,
    Math.min(Math.floor(baseline.filledRows * 0.55), Math.floor(current.rows * 0.5)),
  );
  return current.filledRows < targetRows;
}

export function shouldReleaseFreeze(opts: {
  clearSeen: boolean;
  bytesAfterClear: number;
  sawEnd: boolean;
  collapsed?: boolean;
}): "immediate" | "settle" | "hold" {
  if (!opts.clearSeen || opts.bytesAfterClear < 400 || opts.collapsed) return "hold";
  return opts.sawEnd ? "immediate" : "settle";
}

export function freezeSettleDelayMs(opts: {
  action: "immediate" | "settle";
  bytesAfterClear: number;
}): number {
  if (opts.bytesAfterClear >= 8192) {
    return opts.action === "immediate" ? 80 : 180;
  }
  return opts.action === "immediate" ? 40 : 120;
}

function measureBufferOccupancy(term: Terminal): BufferOccupancy {
  const rows = Math.max(1, term.rows);
  const buf = term.buffer?.active;
  const baseY = buf?.baseY ?? 0;
  const vpY = buf?.viewportY ?? 0;
  let filledRows = 0;
  for (let r = 0; r < rows; r++) {
    const line = buf?.getLine?.(vpY + r);
    if (line && line.translateToString(true).trim().length > 0) {
      filledRows++;
    }
  }
  return { filledRows, baseY, rows };
}

function paletteColorToCss(
  idx: number,
  theme: {
    black?: string;
    red?: string;
    green?: string;
    yellow?: string;
    blue?: string;
    magenta?: string;
    cyan?: string;
    white?: string;
    brightBlack?: string;
    brightWhite?: string;
  } | undefined,
  fallback: string,
): string {
  const base8 = [
    theme?.black ?? "#181818",
    theme?.red ?? "#e06c75",
    theme?.green ?? "#73c991",
    theme?.yellow ?? "#e2c08d",
    theme?.blue ?? "#569cd6",
    theme?.magenta ?? "#b392f0",
    theme?.cyan ?? "#56b6c2",
    theme?.white ?? fallback,
  ];
  if (idx >= 0 && idx < 8) return base8[idx];
  if (idx >= 8 && idx < 16) {
    if (idx === 8) return theme?.brightBlack ?? "#6d6d72";
    if (idx === 15) return theme?.brightWhite ?? "#f3f3f3";
    return base8[idx - 8];
  }
  if (idx >= 16 && idx < 232) {
    const n = idx - 16;
    const steps = [0, 95, 135, 175, 215, 255];
    const r = steps[Math.floor(n / 36) % 6];
    const g = steps[Math.floor(n / 6) % 6];
    const b = steps[n % 6];
    return `rgb(${r},${g},${b})`;
  }
  if (idx >= 232 && idx <= 255) {
    const v = 8 + (idx - 232) * 10;
    return `rgb(${v},${v},${v})`;
  }
  return fallback;
}

function rgbNumToCss(rgb: number): string {
  const r = (rgb >> 16) & 0xff;
  const g = (rgb >> 8) & 0xff;
  const b = rgb & 0xff;
  return `rgb(${r},${g},${b})`;
}

/**
 * Where the held picture draws the old rows in a pane that already has its new size: at the size that the
 * letters had, never squeezed or stretched, and moved up when the last line with text would be cut off.
 */
export function heldRowLayout(screen: { width: number; height: number }, cols: number, rows: number, usedRows: number, boxH: number) {
  const cellW = screen.width / cols;
  const cellH = screen.height / rows;
  return { cellW, cellH, top: Math.min(0, boxH - usedRows * cellH) };
}

function renderBufferSnapshot(
  ctx2d: CanvasRenderingContext2D,
  w: number,
  h: number,
  cssW: number,
  screen: { width: number; height: number },
  term: Terminal,
  bgHex: string,
  fgHex: string,
): void {
  ctx2d.fillStyle = bgHex;
  ctx2d.fillRect(0, 0, w, h);

  const cols = Math.max(1, term.cols);
  const rows = Math.max(1, term.rows);
  const dpr = w / Math.max(1, cssW);
  const fontSizePx = Math.max(8, Math.round((Number(term.options.fontSize) || 13) * dpr));
  ctx2d.font = `${term.options.fontWeight ?? 400} ${fontSizePx}px ${term.options.fontFamily || "monospace"}`;
  ctx2d.textBaseline = "middle";

  const buf = term.buffer?.active;
  if (!buf?.getLine) return;
  const vpY = buf.viewportY ?? 0;
  const nullCell = typeof buf.getNullCell === "function" ? buf.getNullCell() : undefined;
  const theme = term.options.theme;
  let used = rows;
  while (used > 1 && !buf.getLine(vpY + used - 1)?.translateToString(true).trim()) used--;
  const { cellW, cellH, top } = heldRowLayout({ width: screen.width * dpr, height: screen.height * dpr }, cols, rows, used, h);

  for (let row = 0; row < rows; row++) {
    const line = buf.getLine(vpY + row);
    if (!line) continue;
    const yPx = Math.round(top + row * cellH);
    const midPx = Math.round(top + (row + 0.5) * cellH);

    if (nullCell && typeof line.getCell === "function") {
      let runStart = 0;
      let runFg = "";
      let runText = "";

      const flushRun = () => {
        if (runText.trim().length > 0) {
          ctx2d.fillStyle = runFg || fgHex;
          ctx2d.fillText(runText, runStart * cellW, midPx);
        }
        runText = "";
      };

      for (let col = 0; col < cols; col++) {
        const cell = line.getCell(col, nullCell);
        if (!cell) continue;
        const width = cell.getWidth();
        if (width === 0) continue;

        if (cell.isBgRGB()) {
          ctx2d.fillStyle = rgbNumToCss(cell.getBgColor());
          ctx2d.fillRect(col * cellW, yPx, Math.ceil(cellW * width), Math.ceil(cellH));
        } else if (cell.isBgPalette()) {
          ctx2d.fillStyle = paletteColorToCss(cell.getBgColor(), theme, bgHex);
          ctx2d.fillRect(col * cellW, yPx, Math.ceil(cellW * width), Math.ceil(cellH));
        }

        const ch = cell.getChars() || " ";
        let fg = fgHex;
        if (cell.isFgRGB()) {
          fg = rgbNumToCss(cell.getFgColor());
        } else if (cell.isFgPalette()) {
          fg = paletteColorToCss(cell.getFgColor(), theme, fgHex);
        }

        if (runText.length > 0 && fg === runFg) {
          runText += ch;
        } else {
          flushRun();
          runStart = col;
          runFg = fg;
          runText = ch;
        }
      }
      flushRun();
    } else {
      const text = line.translateToString(true);
      if (text.trim().length > 0) {
        ctx2d.fillStyle = fgHex;
        ctx2d.fillText(text, 0, midPx);
      }
    }
  }
}

const SYNC_BSU = [0x1b, 0x5b, 0x3f, 0x32, 0x30, 0x32, 0x36, 0x68] as const; // \x1b[?2026h
const SYNC_ESU = [0x1b, 0x5b, 0x3f, 0x32, 0x30, 0x32, 0x36, 0x6c] as const; // \x1b[?2026l
const CLEAR_SEQS: readonly (readonly number[])[] = [
  [0x1b, 0x5b, 0x31, 0x3b, 0x31, 0x48, 0x1b, 0x5b, 0x4a], // \x1b[1;1H\x1b[J
  [0x1b, 0x5b, 0x48, 0x1b, 0x5b, 0x30, 0x4a],             // \x1b[H\x1b[0J
  [0x1b, 0x5b, 0x48, 0x1b, 0x5b, 0x4a],                   // \x1b[H\x1b[J
  [0x1b, 0x5b, 0x32, 0x4a],                               // \x1b[2J
  [0x1b, 0x5b, 0x33, 0x4a],                               // \x1b[3J
];

const ALT_SCREEN_SEQS: readonly (readonly number[])[] = [
  [0x1b, 0x5b, 0x3f, 0x31, 0x30, 0x34, 0x39], // \x1b[?1049
  [0x1b, 0x5b, 0x3f, 0x31, 0x30, 0x34, 0x37], // \x1b[?1047
  [0x1b, 0x5b, 0x3f, 0x34, 0x37],             // \x1b[?47
];

/**
 * When a hidden terminal accumulates multiple full-screen inline redraws (e.g. `agy`
 * repainting `\x1b[3J\x1b[2J\x1b[H...` on every tick), drop all superseded earlier frames
 * and keep only the latest clear-cluster + frame content so switching back never replays
 * from the top and scrolls through stale redraws.
 */
export function pruneSupersededClearBuffer(data: Uint8Array): Uint8Array {
  if (data.length < 32) return data;
  let lastBsuPos = -1;
  const clusters: Array<{ start: number; end: number }> = [];

  for (let i = 0; i < data.length; i++) {
    if (data[i] !== 0x1b) continue;
    for (const alt of ALT_SCREEN_SEQS) {
      if (matchesSeq(data, i, alt)) {
        return data;
      }
    }
    if (matchesSeq(data, i, SYNC_BSU)) {
      lastBsuPos = i;
      i += SYNC_BSU.length - 1;
      continue;
    }
    for (const seq of CLEAR_SEQS) {
      if (matchesSeq(data, i, seq)) {
        const hitStart = lastBsuPos >= 0 && i - lastBsuPos <= 16 ? lastBsuPos : i;
        lastBsuPos = -1;
        const hitEnd = i + seq.length;
        const prev = clusters[clusters.length - 1];
        if (prev && hitStart - prev.end <= 24) {
          prev.end = hitEnd;
        } else {
          clusters.push({ start: hitStart, end: hitEnd });
        }
        i += seq.length - 1;
        break;
      }
    }
  }

  for (let c = clusters.length - 1; c >= 0; c--) {
    if (data.length - clusters[c].end >= 16) {
      return clusters[c].start > 0 ? data.subarray(clusters[c].start) : data;
    }
  }
  return data;
}

function matchesSeq(buf: Uint8Array, pos: number, pat: readonly number[]): boolean {
  if (pos + pat.length > buf.length) return false;
  for (let j = 0; j < pat.length; j++) {
    if (buf[pos + j] !== pat[j]) return false;
  }
  return true;
}

export function scanSyncOutputMarkers(
  bytes: Uint8Array,
  inSync: boolean,
  prevTail: Uint8Array,
): { inSync: boolean; sawEnd: boolean; sawClear: boolean; tail: Uint8Array } {
  const prevLen = prevTail.length;
  let buf = bytes;
  if (prevLen > 0) {
    const merged = new Uint8Array(prevLen + bytes.length);
    merged.set(prevTail, 0);
    merged.set(bytes, prevLen);
    buf = merged;
  }

  let curSync = inSync;
  let sawEnd = false;
  let sawClear = false;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] !== 0x1b) continue;
    if (i + 8 > prevLen && matchesSeq(buf, i, SYNC_BSU)) {
      curSync = true;
      i += 7;
      continue;
    }
    if (i + 8 > prevLen && matchesSeq(buf, i, SYNC_ESU)) {
      curSync = false;
      sawEnd = true;
      i += 7;
      continue;
    }
    for (const seq of CLEAR_SEQS) {
      if (i + seq.length > prevLen && matchesSeq(buf, i, seq)) {
        sawClear = true;
        i += seq.length - 1;
        break;
      }
    }
  }

  const tailLen = Math.min(8, buf.length);
  const tail = tailLen > 0 ? buf.slice(buf.length - tailLen) : new Uint8Array(0);
  return { inSync: curSync, sawEnd, sawClear, tail };
}

// A terminal address as hc prints it: "t7", "t5d", or "machine/t5d". It needs a digit, so words like "the" never match.
const TERM_ADDR_RE = /(?<![\w./-])(?:([A-Za-z0-9][\w.-]*)\/)?(t(?=[a-z0-9]*\d)[a-z0-9]{1,6})(?![\w/-])/g;

/**
 * Terminal addresses in a line of terminal text that name a live terminal. A bare "t7" in a terminal on
 * machine M means M/t7 first, as hc there prints it. `isLive` says whether hc lists an address.
 */
export function findTerminalAddressLinks(
  line: string,
  machine: string | null,
  isLive: (address: string) => boolean,
): Array<{ start: number; end: number; text: string; address: string }> {
  const out: Array<{ start: number; end: number; text: string; address: string }> = [];
  TERM_ADDR_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TERM_ADDR_RE.exec(line)) !== null) {
    const [text, host, id] = m;
    const tries = host ? [`${host}/${id}`, ...(host === machine ? [id] : [])] : [...(machine ? [`${machine}/${id}`] : []), id];
    const address = tries.find(isLive);
    if (address) out.push({ start: m.index, end: m.index + text.length, text, address });
  }
  return out;
}

export function findTerminalFileLinks(line: string): Array<{ start: number; end: number; text: string }> {
  const results: Array<{ start: number; end: number; text: string }> = [];
  FILE_LINK_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = FILE_LINK_RE.exec(line)) !== null) {
    const start = m.index;
    const text = m[0];
    // Skip paths embedded inside `http://...`, `https://...`, `file://...` URLs
    const before = line.slice(0, start);
    const prevToken = before.slice(Math.max(before.lastIndexOf(" "), before.lastIndexOf("\t")) + 1);
    if (/[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(prevToken + text)) continue;
    // Skip matches immediately preceded by an identifier character (avoid matching inside words)
    if (start > 0 && /[A-Za-z0-9_$-]/.test(line[start - 1])) continue;
    results.push({ start, end: start + text.length, text });
  }
  return results;
}

/**
 * Seen on a GPU in WebKitGTK: a terminal that is shown again stays blank although xterm draws it, and
 * the picture appears as soon as any dialog opens over the page. WebKit shows the new WebGL frame only
 * when it puts the page's layers together again. A layer over the page for a moment makes it do that.
 */
let compositorNudge: HTMLElement | null = null;
function nudgeCompositor() {
  if (compositorNudge) return;
  const el = (compositorNudge = document.createElement("div"));
  el.className = "compositor-nudge";
  document.body.appendChild(el);
  window.setTimeout(() => {
    el.remove();
    compositorNudge = null;
  }, 60);
}

export function registerTerminalPane() {
  ensurePtyListeners();

  registerPane({
    type: "terminal",
    label: "Terminal",
    mount(container: HTMLElement, pane: PluginPaneInput, ctx: PaneContext): PaneInstance {
      const host = h("div", "term-host");
      // FitAddon measures the xterm parent's computed height; with border-box padding on
      // .term-host that includes the padding and over-counts rows (last line clipped).
      // Mount xterm into an unpadded inner box so fit sees the real content area.
      const termMount = h("div", "term-mount");
      host.appendChild(termMount);

      const bottomPill = h("button", "term-bottom-pill", { type: "button", textContent: "↓ Bottom" });
      bottomPill.style.display = "none";
      bottomPill.title = "Jump back to live output";
      host.appendChild(bottomPill);

      const findBar = h("div", "term-find-bar");
      findBar.style.display = "none";
      const findIn = h("input", "term-find-input", { placeholder: "Find in terminal…" });
      const findCount = h("span", "term-find-count", { textContent: "0/0" });
      const findCase = h("button", "term-find-btn", { type: "button", textContent: "Aa", title: "Match case" });
      const findPrev = h("button", "term-find-btn", {
        type: "button",
        textContent: "↑",
        title: "Previous match (Shift+Enter)",
      });
      const findNext = h("button", "term-find-btn", { type: "button", textContent: "↓", title: "Next match (Enter)" });
      const findClose = h("button", "term-find-btn", { type: "button", textContent: "✕", title: "Close (Esc)" });
      findBar.append(findIn, findCount, findCase, findPrev, findNext, findClose);
      host.appendChild(findBar);

      container.appendChild(host);

      const address = (pane.props.address as string | null) ?? null;
      const cwd = (pane.props.cwd as string | null) ?? null;
      const machine = (pane.props.machine as string | null) ?? (address ? machineOf(address) : null);

      const buildTermTheme = () => ({
        background: THEME.surface,
        foreground: THEME.fg,
        cursor: THEME.fg,
        selectionBackground: THEME.selection,
        black: THEME.light ? THEME.fg : THEME.bg,
        red: THEME.red,
        green: THEME.green,
        yellow: THEME.yellow,
        blue: THEME.accent,
        magenta: THEME.purple,
        cyan: THEME.cyan,
        white: THEME.light ? THEME.muted : THEME.fg,
        brightBlack: THEME.dim,
        brightWhite: THEME.light ? THEME.dim : THEME.bright,
      });
      // Programs often choose colors for a dark terminal; on a light one xterm darkens what is hard to read.
      const contrast = () => (THEME.light ? 4.5 : 1);

      const isAgent = Boolean(pane.props.isAgent);
      const s0 = settings.value;

      const getBaseCwd = (): string | null => ctx.getCwd?.() ?? cwd;
      const openResolvedLink = (raw: string) => {
        const parsed = parseFileLinkTarget(raw, getBaseCwd());
        if (!parsed) return false;
        if (ctx.openFile) {
          ctx.openFile(parsed.path, machine, { line: parsed.line, preview: false });
        } else if (parsed.path.toLowerCase().endsWith(".pdf")) {
          ctx.openPdf(parsed.path, machine, true);
        }
        return true;
      };

      const term = new Terminal({
        fontFamily: s0.monoFont,
        fontSize: s0.fontSize,
        fontWeight: s0.fontWeight,
        fontWeightBold: "700",
        lineHeight: s0.terminalLineHeight,
        letterSpacing: 0,
        // Agent TUIs (agy/claude/codex) render their own cursor; disabling xterm's blink
        // avoids 2Hz idle WebGL2 repaints when an agent terminal is open.
        cursorBlink: !isAgent && s0.cursorBlink,
        scrollback: s0.terminalScrollback,
        allowProposedApi: true,
        theme: buildTermTheme(),
        minimumContrastRatio: contrast(),
        linkHandler: {
          activate(ev, uri) {
            if (ev.button !== 0 || term.hasSelection()) return;
            if (/^https?:\/\//i.test(uri)) {
              window.open(uri, "_blank", "noopener");
              return;
            }
            openResolvedLink(uri);
          },
        },
      });

      const fit = new FitAddon();
      term.loadAddon(fit);
      term.loadAddon(new WebLinksAddon());
      term.open(termMount);
      installOsc8MarkerGuard(term);

      // Use the GPU-accelerated WebGL2 renderer. A hidden terminal keeps its context for a while,
      // because a new one delays the first drawn frame by about 250 ms when its View comes back.
      let disposed = false;
      let webgl: WebglAddon | null = null;
      let isVisible = true;
      let webglHibernateTimer: number | null = null;
      let webglLostAt = 0;
      let watchedCanvases: HTMLCanvasElement[] = [];
      // WebKit takes the context of the terminal that drew least recently when there are too many, and
      // may give it back. xterm then draws with empty letter textures: the pane is blank until a resize.
      // So a lost or returned context always gets a new renderer (at once, or when the pane is shown).
      const onContextEvent = (e: Event) => {
        if (disposed || !webgl) return;
        logger.warn("pty", `Terminal WebGL context ${e.type === "webglcontextlost" ? "lost" : "restored"} (${address ?? sessionId}); renderer rebuilt`);
        const retry = Date.now() - webglLostAt > 10_000;
        webglLostAt = Date.now();
        detachWebgl();
        if (retry) attachWebgl();
        if (isVisible) term.refresh(0, term.rows - 1);
      };
      const contextIsLost = () =>
        webglCanvases().some((c) => {
          const gl = c.getContext("webgl2") as (WebGL2RenderingContext & { isContextLost?: () => boolean }) | null;
          return Boolean(gl?.isContextLost?.());
        });
      const attachWebgl = () => {
        if (disposed || webgl || !isVisible) return;
        try {
          const addon = new WebglAddon();
          addon.onContextLoss(() => {
            if (webgl !== addon) return;
            // One new try; a second loss within a minute leaves xterm's slower DOM renderer in place.
            const retry = Date.now() - webglLostAt > 60_000;
            webglLostAt = Date.now();
            logger.warn("pty", `Terminal lost its WebGL context (${address ?? sessionId})`);
            detachWebgl();
            if (retry) attachWebgl();
          });
          term.loadAddon(addon);
          webgl = addon;
          webglCount++;
          watchedCanvases = webglCanvases();
          for (const c of watchedCanvases) {
            c.addEventListener("webglcontextlost", onContextEvent);
            c.addEventListener("webglcontextrestored", onContextEvent);
          }
          trimHiddenWebgl();
        } catch (err) {
          logger.warn("pty", `WebGL is not available for a terminal: ${String(err)}`);
        }
      };
      /** WebKit keeps at most 16 contexts and frees unused ones late, so give them back at once. */
      const releaseContexts = (canvases: Iterable<HTMLCanvasElement>) => {
        for (const c of canvases) c.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext();
      };
      const webglCanvases = () =>
        webgl ? [...termMount.querySelectorAll<HTMLCanvasElement>(".xterm-screen canvas")] : [];
      const detachWebgl = () => {
        if (!webgl) return;
        const addon = webgl;
        const canvases = webglCanvases();
        for (const c of watchedCanvases) {
          c.removeEventListener("webglcontextlost", onContextEvent);
          c.removeEventListener("webglcontextrestored", onContextEvent);
        }
        watchedCanvases = [];
        webgl = null;
        webglCount--;
        hiddenWebgl.delete(termMount);
        try {
          addon.dispose(); // puts xterm's DOM renderer back
        } catch (err) {
          logger.error("pty", `Could not remove the WebGL renderer: ${String(err)}`);
        }
        releaseContexts(canvases);
      };
      attachWebgl();

      // Detect code/doc/PDF/image file paths (with optional `:line`, `:line-end`, `#L100`)
      // and open them directly in Sash's built-in editor/viewer at the exact line.
      term.registerLinkProvider({
        provideLinks(y, callback) {
          const line = term.buffer.active.getLine(y - 1)?.translateToString(true) ?? "";
          const hits = findTerminalFileLinks(line);
          if (!hits.length) {
            callback(undefined);
            return;
          }
          const links = hits.map((h) => ({
            range: {
              start: { x: h.start + 1, y },
              end: { x: h.end, y },
            },
            text: h.text,
            activate(ev: MouseEvent) {
              if (ev.button !== 0 || term.hasSelection()) return;
              const parsed = parseFileLinkTarget(h.text, getBaseCwd());
              if (!parsed) return;
              // Open on Ctrl/Cmd+click for any file path, or plain click when an explicit `:line` / `#Lline` locator is present
              const allowPlainClick = parsed.hasLine && term.modes?.mouseTrackingMode === "none";
              if (ev.ctrlKey || ev.metaKey || allowPlainClick) {
                openResolvedLink(h.text);
              }
            },
          }));
          callback(links);
        },
      });

      // Ctrl+click on a terminal address ("t7", "machine/t7") opens that terminal in peek, as in Herdr.
      if (ctx.peekTerminal) {
        const peek = ctx.peekTerminal;
        const isLive = (a: string) => store.state.terminals.some((x) => x.address === a && x.state === "live");
        term.registerLinkProvider({
          provideLinks(y, callback) {
            const line = term.buffer.active.getLine(y - 1)?.translateToString(true) ?? "";
            const hits = findTerminalAddressLinks(line, machine, isLive).filter((x) => x.address !== address);
            callback(
              hits.length
                ? hits.map((hit) => ({
                    range: { start: { x: hit.start + 1, y }, end: { x: hit.end, y } },
                    text: hit.text,
                    activate(ev: MouseEvent) {
                      if (ev.button === 0 && (ev.ctrlKey || ev.metaKey) && !term.hasSelection()) peek(hit.address);
                    },
                  }))
                : undefined,
            );
          },
        });
      }

      const sessionId = pane.id;

      // Programs that take the mouse (Claude, vim, tmux) copy with OSC 52, also from a remote machine.
      // Only writes, and only just after the user's own input here: background or replayed output
      // must not replace the clipboard.
      let lastInputAt = 0;
      const copyDisp = term.parser.registerOscHandler(52, (data) => {
        const text = osc52Text(data);
        if (text && Date.now() - lastInputAt < 5000) api.clipboardWrite(text).catch(() => {});
        return true;
      });

      const doCopy = () => {
        const sel = term.getSelection();
        if (sel) api.clipboardWrite(sel).catch(() => {});
      };

      /** Text from elsewhere must not run by itself: see `pasteSafe`. */
      const pasteText = async (raw: string) => {
        const text = pasteSafe(raw);
        if (
          !term.modes.bracketedPasteMode &&
          /[\r\n]./.test(text) &&
          !(await confirmDialog({
            title: "Paste several lines?",
            message: "This program takes each pasted line as if you had pressed Enter.",
            detail: text.length > 300 ? `${text.slice(0, 300)}…` : text,
            confirmLabel: "Paste",
          }))
        )
          return;
        if (!disposed) term.paste(text);
      };

      const doPaste = () => {
        api
          .clipboardReadForTerminal(address, machine, false)
          .then((res) => {
            if (disposed) return;
            if (res.kind === "image") {
              term.paste(res.path);
            } else if (res.kind === "text" && res.text) {
              void pasteText(res.text);
            }
          })
          .catch(() => {});
      };

      const doCtrlV = () => {
        api
          .clipboardReadForTerminal(address, machine, true)
          .then((res) => {
            if (disposed) return;
            if (res.kind === "image") {
              term.paste(res.path);
            } else {
              // Not an image: forward raw Ctrl+V (\x16) to the PTY (Vim visual-block, bash quoted-insert, etc.)
              api.ptyWrite(sessionId, "\x16").catch(() => {});
            }
          })
          .catch(() => {
            if (!disposed) api.ptyWrite(sessionId, "\x16").catch(() => {});
          });
      };

      const saveBlobAndPaste = async (file: File) => {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let bin = "";
        const CHUNK = 0x8000;
        for (let i = 0; i < bytes.length; i += CHUNK) {
          bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
        }
        const nameOrExt =
          file.name?.trim() ||
          `paste.${file.type.split("/")[1]?.replace("jpeg", "jpg") || "png"}`;
        const savedPath = await api.saveTempImage(btoa(bin), nameOrExt, address, machine);
        if (!disposed && savedPath) term.paste(savedPath);
      };

      // Handle native DOM paste events (e.g. menu paste or WebKit paste) (images, and text to be cleaned)
      host.addEventListener(
        "paste",
        (ev) => {
          const items = ev.clipboardData?.items;
          if (!items) return;
          for (const item of items) {
            if (item.type.startsWith("image/")) {
              const file = item.getAsFile();
              if (file) {
                ev.preventDefault();
                ev.stopPropagation();
                saveBlobAndPaste(file).catch(() => {});
                return;
              }
            }
          }
          const text = ev.clipboardData?.getData("text/plain");
          if (!text) return;
          ev.preventDefault();
          ev.stopPropagation();
          void pasteText(text);
        },
        true,
      );

      // Drag & drop ANY local file onto the terminal to upload via `terminal.put` and paste its path
      host.addEventListener("dragover", (ev) => {
        if (ev.dataTransfer?.types?.includes("Files")) {
          ev.preventDefault();
          ev.dataTransfer.dropEffect = "copy";
        }
      });
      host.addEventListener("drop", (ev) => {
        const files = ev.dataTransfer?.files;
        if (!files || files.length === 0) return;
        ev.preventDefault();
        ev.stopPropagation();
        const dropped = [...files];
        (async () => {
          for (const f of dropped) {
            await saveBlobAndPaste(f).catch((err) => showToast(`Could not send ${f.name}: ${String(err)}`, "error"));
          }
        })();
      });

      // Right-click in terminal: copy if selection exists, otherwise paste (like Windows Terminal / tmux / Herdr)
      host.addEventListener("contextmenu", (ev) => {
        ev.preventDefault();
        if (term.hasSelection()) {
          doCopy();
          term.clearSelection();
        } else {
          doPaste();
        }
      });

      // Match Herdr's terminal keymap + let global Workbench shortcuts pass through cleanly.
      term.attachCustomKeyEventHandler((ev) => {
        if (ev.type !== "keydown") return true;
        if (isGlobalShortcut(ev)) return false;

        const k = ev.key.toLowerCase();
        // Copy / Paste (Ctrl+Shift+C / Ctrl+Shift+V / Ctrl+Insert / Shift+Insert)
        if ((ev.ctrlKey && ev.shiftKey && k === "c") || (ev.ctrlKey && ev.key === "Insert")) {
          doCopy();
          ev.preventDefault();
          return false;
        }
        if ((ev.ctrlKey && ev.shiftKey && k === "v") || (ev.shiftKey && ev.key === "Insert")) {
          doPaste();
          ev.preventDefault();
          return false;
        }
        // Ctrl+V: prevent WebKitGTK from swallowing image clipboard; paste image path (local or remote!) or pass \x16
        if (ev.ctrlKey && !ev.shiftKey && !ev.altKey && !ev.metaKey && k === "v") {
          doCtrlV();
          ev.preventDefault();
          return false;
        }
        // Word navigation & delete matching Herdr's keys.json "terminal" section
        if (ev.ctrlKey && !ev.shiftKey && !ev.altKey && ev.key === "Backspace") {
          api.ptyWrite(sessionId, "\x17").catch(() => {});
          ev.preventDefault();
          return false;
        }
        if (ev.ctrlKey && !ev.shiftKey && !ev.altKey && ev.key === "ArrowLeft") {
          api.ptyWrite(sessionId, "\x1bb").catch(() => {});
          ev.preventDefault();
          return false;
        }
        if (ev.ctrlKey && !ev.shiftKey && !ev.altKey && ev.key === "ArrowRight") {
          api.ptyWrite(sessionId, "\x1bf").catch(() => {});
          ev.preventDefault();
          return false;
        }
        if (ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && k === "f") {
          openFind();
          ev.preventDefault();
          return false;
        }
        return true;
      });

      let findMatches: BufferMatch[] = [];
      let findIndex = -1;
      let findCaseSensitive = false;

      const updateBottomPill = () => {
        if (disposed) return;
        const buf = term.buffer.active;
        const away =
          !stickyBottom && buf.type !== "alternate" && buf.baseY - buf.viewportY > 2;
        bottomPill.style.display = away ? "inline-flex" : "none";
      };

      const applyFindMatch = (idx: number) => {
        if (findMatches.length === 0) {
          findCount.textContent = "0/0";
          return;
        }
        findIndex = ((idx % findMatches.length) + findMatches.length) % findMatches.length;
        const m = findMatches[findIndex];
        findCount.textContent = `${findIndex + 1}/${findMatches.length}`;
        stickyBottom = false;
        term.scrollToLine(Math.max(0, m.row - Math.floor(term.rows / 3)));
        term.select(m.col, m.row, m.len);
        updateBottomPill();
      };

      const runFind = (step = 0) => {
        const q = findIn.value;
        if (!q) {
          findMatches = [];
          findIndex = -1;
          findCount.textContent = "0/0";
          term.clearSelection();
          return;
        }
        if (step === 0 || findMatches.length === 0) {
          const buf = term.buffer.active;
          const lines: string[] = [];
          for (let i = 0; i < buf.length; i++) {
            lines.push(buf.getLine(i)?.translateToString(true) ?? "");
          }
          findMatches = findBufferMatches(lines, q, findCaseSensitive);
          findIndex = findMatches.length > 0 ? findMatches.length - 1 : -1;
          if (findIndex >= 0) applyFindMatch(findIndex);
          else findCount.textContent = "0/0";
        } else {
          applyFindMatch(findIndex + step);
        }
      };

      const openFind = () => {
        findBar.style.display = "flex";
        const sel = term.getSelection();
        if (sel && !sel.includes("\n") && sel.length <= 80 && !findIn.value) {
          findIn.value = sel;
        }
        findIn.focus();
        findIn.select();
        if (findIn.value) runFind(0);
      };

      const closeFind = () => {
        findBar.style.display = "none";
        term.focus();
      };

      findIn.addEventListener("input", () => runFind(0));
      findIn.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          runFind(e.shiftKey ? -1 : 1);
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          closeFind();
        }
      });
      findCase.onclick = () => {
        findCaseSensitive = !findCaseSensitive;
        findCase.classList.toggle("active", findCaseSensitive);
        runFind(0);
      };
      findPrev.onclick = () => runFind(-1);
      findNext.onclick = () => runFind(1);
      findClose.onclick = closeFind;
      bottomPill.onclick = () => {
        stickyBottom = true;
        term.scrollToBottom();
        bottomPill.style.display = "none";
        term.focus();
      };
      const onFindEvt = () => openFind();
      host.addEventListener("sash:term-find", onFindEvt);

      // Coalesce incoming PTY chunks per animation frame to avoid IPC/render storms on streaming agents.
      let pendingChunks: Uint8Array[] = [];
      let pendingBytes = 0;
      const MAX_HIDDEN_BUFFER = 256 * 1024;
      const MAX_SYNC_BUFFER = 1024 * 1024;
      const SYNC_TIMEOUT_MS = 250;
      const CLEAR_SETTLE_MAX_MS = 220;
      const CLEAR_SETTLE_IDLE_MS = 45;
      const RESIZE_WINDOW_MS = 450;
      const RESIZE_IDLE_MS = 40;
      let flushRaf = 0;
      let inSyncUpdate = false;
      let syncTail: Uint8Array = new Uint8Array(0);
      let syncDeadlineTimer: number | null = null;
      let resizeCoalesceUntil = 0;
      let pendingResizeRedrawUntil = 0;
      let resizeIdleTimer: number | null = null;
      let revealCloakTimer: number | null = null;
      let flushingReveal = false;
      let freezeCanvas: HTMLCanvasElement | null = null;
      let freezeActive = false;
      let freezeClearSeen = false;
      let freezeBytesAfterClear = 0;
      let freezeStartedAt = 0;
      const FREEZE_HARD_MAX_MS = 2400;
      let freezeBaseline: BufferOccupancy | null = null;
      let freezeIdleTimer: number | null = null;
      let freezeMaxTimer: number | null = null;

      const clearRevealCloak = () => {
        if (revealCloakTimer !== null) {
          window.clearTimeout(revealCloakTimer);
          revealCloakTimer = null;
        }
        flushingReveal = false;
        termMount.style.opacity = "";
      };

      const unfreezeFrame = (flushScroll = false) => {
        if (freezeIdleTimer !== null) {
          window.clearTimeout(freezeIdleTimer);
          freezeIdleTimer = null;
        }
        if (freezeMaxTimer !== null) {
          window.clearTimeout(freezeMaxTimer);
          freezeMaxTimer = null;
        }
        freezeActive = false;
        freezeClearSeen = false;
        freezeBytesAfterClear = 0;
        freezeStartedAt = 0;
        freezeBaseline = null;
        if (freezeCanvas) {
          freezeCanvas.remove();
          freezeCanvas = null;
        }
        if (flushScroll && !disposed && isVisible) {
          restoreScroll();
        }
      };

      const unfreezeAfterParse = (force = false) => {
        if (disposed) return;
        clearCoalesceTimers();
        resizeCoalesceUntil = 0;
        if (flushRaf) {
          cancelAnimationFrame(flushRaf);
          flushRaf = 0;
        }
        if (pendingChunks.length > 0) {
          flushWrites(false);
        }
        term.write("", () => {
          if (disposed || !freezeActive) return;
          if (
            !force &&
            freezeClearSeen &&
            freezeBaseline &&
            isBufferCollapsedAfterClear(freezeBaseline, measureBufferOccupancy(term))
          ) {
            return;
          }
          unfreezeFrame(true);
        });
      };

      const scheduleFreezeMaxTimer = (ms: number) => {
        if (freezeMaxTimer !== null) window.clearTimeout(freezeMaxTimer);
        freezeMaxTimer = window.setTimeout(() => unfreezeAfterParse(true), Math.max(50, ms));
      };

      const captureFreezeFrame = (_reason: "resize") => {
        if (!isAgent || !isVisible || disposed) return;

        if (freezeActive) {
          freezeClearSeen = false;
          freezeBytesAfterClear = 0;
          freezeStartedAt = Date.now();
          scheduleFreezeMaxTimer(2000);
          if (freezeIdleTimer !== null) window.clearTimeout(freezeIdleTimer);
          freezeIdleTimer = window.setTimeout(() => {
            freezeIdleTimer = null;
            if (!freezeClearSeen) unfreezeAfterParse(true);
          }, 450);
          return;
        }

        const baseline = measureBufferOccupancy(term);
        const cssW = termMount.clientWidth || host.clientWidth;
        const cssH = termMount.clientHeight || host.clientHeight;
        const dpr = window.devicePixelRatio || 1;
        const snapW = Math.round(cssW * dpr);
        const snapH = Math.round(cssH * dpr);
        if (snapW <= 0 || snapH <= 0) return;

        const snap = h("canvas", "term-freeze-overlay");
        snap.width = snapW;
        snap.height = snapH;
        snap.style.width = `${cssW}px`;
        snap.style.height = `${cssH}px`;
        const ctx2d = snap.getContext("2d");
        if (!ctx2d) return;

        // Read visible cells from xterm's buffer (~1.5ms CPU, zero WebGL GPU readback stall).
        const el = termMount.querySelector<HTMLElement>(".xterm-screen"); // still has the size before the change
        const screen = el?.clientWidth && el.clientHeight ? { width: el.clientWidth, height: el.clientHeight } : { width: cssW, height: cssH };
        renderBufferSnapshot(ctx2d, snapW, snapH, cssW, screen, term, THEME.surface, THEME.fg);

        termMount.appendChild(snap);
        freezeCanvas = snap;
        freezeActive = true;
        freezeBaseline = baseline;
        freezeClearSeen = false;
        freezeBytesAfterClear = 0;
        freezeStartedAt = Date.now();
        scheduleFreezeMaxTimer(2000);
        freezeIdleTimer = window.setTimeout(() => {
          freezeIdleTimer = null;
          if (!freezeClearSeen) unfreezeAfterParse(true);
        }, 450);
      };

      const clearCoalesceTimers = () => {
        if (syncDeadlineTimer !== null) {
          window.clearTimeout(syncDeadlineTimer);
          syncDeadlineTimer = null;
        }
        if (resizeIdleTimer !== null) {
          window.clearTimeout(resizeIdleTimer);
          resizeIdleTimer = null;
        }
      };

      const takePending = (): Uint8Array => {
        let all = pendingChunks[0];
        if (pendingChunks.length > 1) {
          all = new Uint8Array(pendingBytes);
          let off = 0;
          for (const c of pendingChunks) {
            all.set(c, off);
            off += c.length;
          }
        }
        pendingChunks = [];
        pendingBytes = 0;
        return all;
      };

      const flushWrites = (isRevealCatchup: boolean) => {
        flushRaf = 0;
        if (disposed || !isVisible || pendingChunks.length === 0) {
          if (disposed) {
            pendingChunks = [];
            pendingBytes = 0;
          }
          if (isRevealCatchup) clearRevealCloak();
          return;
        }
        let payload = takePending();
        if (isRevealCatchup) {
          payload = pruneSupersededClearBuffer(payload);
        }

        const follow = stickyBottom;
        const onDone = isRevealCatchup
          ? () => {
              if (!disposed && isVisible) {
                restoreScroll();
              }
              clearRevealCloak();
              if (!disposed && isVisible) {
                doFitNow();
                restoreScroll();
              }
            }
          : follow
            ? () => {
                if (!disposed && stickyBottom) {
                  term.scrollToBottom();
                }
              }
            : undefined;
        term.write(payload, onDone);
      };
      const flushPending = () => flushWrites(false);

      const handlePtyBytes = (bytes: Uint8Array) => {
        if (disposed) return;
        pendingChunks.push(bytes);
        pendingBytes += bytes.length;
        if (!isVisible) {
          inSyncUpdate = false;
          syncTail = new Uint8Array(0);
          resizeCoalesceUntil = 0;
          pendingResizeRedrawUntil = 0;
          clearCoalesceTimers();
          // Bound the buffer by parsing it, never by cutting it: a program that sends only screen
          // changes (Claude in fullscreen mode) needs every byte, and a cut can split a color code.
          if (pendingBytes > MAX_HIDDEN_BUFFER) term.write(pruneSupersededClearBuffer(takePending()));
          return;
        }

        const scan = scanSyncOutputMarkers(bytes, inSyncUpdate, syncTail);
        inSyncUpdate = scan.inSync;
        syncTail = scan.tail;

        const now = Date.now();
        if (scan.sawClear) {
          resizeCoalesceUntil = Math.max(resizeCoalesceUntil, now + CLEAR_SETTLE_MAX_MS);
          if (freezeActive) {
            freezeClearSeen = true;
            freezeBytesAfterClear = 0;
            if (freezeIdleTimer !== null) {
              window.clearTimeout(freezeIdleTimer);
              freezeIdleTimer = null;
            }
          }
        }
        if (freezeActive && freezeClearSeen) {
          freezeBytesAfterClear += bytes.length;
          if (freezeBytesAfterClear >= 1024) {
            const elapsed = now - freezeStartedAt;
            if (elapsed < FREEZE_HARD_MAX_MS - 300) {
              scheduleFreezeMaxTimer(Math.min(1800, FREEZE_HARD_MAX_MS - elapsed));
            }
          }
          const act = shouldReleaseFreeze({
            clearSeen: freezeClearSeen,
            bytesAfterClear: freezeBytesAfterClear,
            sawEnd: scan.sawEnd,
          });
          if (act !== "hold") {
            if (freezeIdleTimer !== null) window.clearTimeout(freezeIdleTimer);
            const delay = freezeSettleDelayMs({ action: act, bytesAfterClear: freezeBytesAfterClear });
            freezeIdleTimer = window.setTimeout(() => {
              freezeIdleTimer = null;
              unfreezeAfterParse(false);
            }, delay);
          }
        }

        if (inSyncUpdate && pendingBytes < MAX_SYNC_BUFFER) {
          if (syncDeadlineTimer === null) {
            syncDeadlineTimer = window.setTimeout(() => {
              syncDeadlineTimer = null;
              inSyncUpdate = false;
              if (!disposed && isVisible && !flushRaf && pendingChunks.length > 0) {
                flushRaf = requestAnimationFrame(flushPending);
              }
            }, SYNC_TIMEOUT_MS);
          }
          return;
        }

        if (scan.sawEnd) {
          clearCoalesceTimers();
          resizeCoalesceUntil = 0;
          if (!flushRaf) flushRaf = requestAnimationFrame(flushPending);
          return;
        }

        const inClearHold = scan.sawClear || resizeIdleTimer !== null;
        const inResizeBurst = now < pendingResizeRedrawUntil && bytes.length >= 64;
        if ((inClearHold || inResizeBurst) && now < resizeCoalesceUntil && pendingBytes < MAX_SYNC_BUFFER) {
          if (resizeIdleTimer !== null) window.clearTimeout(resizeIdleTimer);
          const idleCap = scan.sawClear ? CLEAR_SETTLE_IDLE_MS : RESIZE_IDLE_MS;
          const delay = Math.min(idleCap, Math.max(10, resizeCoalesceUntil - now));
          resizeIdleTimer = window.setTimeout(() => {
            resizeIdleTimer = null;
            resizeCoalesceUntil = 0;
            if (!disposed && isVisible && !flushRaf && pendingChunks.length > 0) {
              flushRaf = requestAnimationFrame(flushPending);
            }
          }, delay);
          return;
        }

        clearCoalesceTimers();
        if (!flushRaf) flushRaf = requestAnimationFrame(flushPending);
      };

      ptyReceivers.set(sessionId, handlePtyBytes);

      const remoteHost = address ? machineOf(address) : null;
      let detached = false;
      // The terminal no longer exists in hc (the computer restarted, or the program exited): never retry.
      let ended = false;
      let reconnecting = false;
      let reconnectTimer: number | null = null;
      let reconnectDelayMs = 1500;
      let shownAuthUrl = "";
      let lastHostState = remoteHost
        ? store.state.machines.find((m) => m.name === remoteHost)?.state ?? ""
        : "connected";

      const isHostConnected = (): boolean => {
        if (!remoteHost) return true;
        const m = store.state.machines.find((x) => x.name === remoteHost);
        return !m || m.state === "connected" || m.state === "online";
      };

      const isSessionLiveInHc = (): boolean => {
        if (!address) return false;
        return store.state.terminals.some((t) => t.address === address && t.state === "live");
      };

      const isSessionConfirmedDead = (): boolean => {
        if (!address) return true;
        // A machine that is not in the list (renamed, removed) says nothing about its terminals.
        if (remoteHost && (!isHostConnected() || !store.state.machines.some((m) => m.name === remoteHost))) return false;
        if (store.state.terminals.length === 0) return false;
        return !isSessionLiveInHc();
      };

      const clearReconnectTimer = () => {
        if (reconnectTimer !== null) {
          window.clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
      };

      const attemptAttach = (isRetry: boolean) => {
        if (disposed || reconnecting || ended) return;
        clearReconnectTimer();
        reconnecting = true;
        detached = false;
        if (isRetry) {
          logger.info("pty", `Reconnecting ${address ?? sessionId}`);
          term.writeln(`\r\n\x1b[90m[reconnecting${remoteHost ? ` to ${remoteHost}` : ""}…]\x1b[0m`);
        }
        doFitNow();
        const openCols = term.cols;
        const openRows = term.rows;
        api
          .ptyOpen(sessionId, {
            address,
            cwd,
            cols: Math.max(20, openCols),
            rows: Math.max(8, openRows),
            onData: handlePtyBytes,
          })
          .then(() => {
            reconnecting = false;
            reconnectDelayMs = 1500;
            // The backend drops a resize that arrives before the terminal is open (a window that grows at startup).
            if (!disposed && (term.cols !== openCols || term.rows !== openRows)) {
              api.ptyResize(sessionId, term.cols, term.rows).catch(() => {});
            }
          })
          .catch((err) => {
            reconnecting = false;
            if (disposed) return;
            detached = true;
            if (address && /has finished|no terminal/i.test(String(err))) {
              ended = true;
              logger.info("pty", `${address} has ended`);
              term.writeln(
                `\r\n\x1b[90m[this ${isAgent ? "agent" : "terminal"} has ended${ctx.restartSelf ? " — press Enter to start it again here" : ""}]\x1b[0m`,
              );
              return;
            }
            term.writeln(`\x1b[31mFailed to attach terminal: ${String(err)}\x1b[0m`);
            if (address) {
              scheduleReconnect();
            }
          });
      };

      const scheduleReconnect = () => {
        if (disposed || !address || reconnectTimer !== null) return;
        const delay = reconnectDelayMs;
        reconnectDelayMs = Math.min(8000, Math.round(reconnectDelayMs * 1.7));
        reconnectTimer = window.setTimeout(() => {
          reconnectTimer = null;
          if (disposed || !detached || reconnecting) return;
          if (document.hidden) {
            scheduleReconnect();
            return;
          }
          // Only hammer `hc attach` when the remote machine is connected (or local) and session isn't confirmed dead
          if (remoteHost && !isHostConnected()) {
            scheduleReconnect();
            return;
          }
          if (isSessionConfirmedDead()) {
            if (!isAgent) ctx.closeSelf();
            return;
          }
          attemptAttach(true);
        }, delay);
      };

      ptyExitHandlers.set(sessionId, () => {
        if (disposed) return;
        reconnecting = false;
        // Close plain shells only when the session actually ended (not on transient remote disconnect!)
        if (!isAgent && (!address || isSessionConfirmedDead())) {
          ctx.closeSelf();
          return;
        }
        detached = true;
        if (address && (!isSessionConfirmedDead() || (remoteHost && !isHostConnected()))) {
          logger.warn("pty", `Detached from ${address}, waiting to reconnect`);
          term.writeln(
            `\r\n\x1b[90m[detached — auto-reconnecting${remoteHost ? ` when ${remoteHost} is reachable` : ""}… (Enter to retry now)]\x1b[0m`,
          );
          scheduleReconnect();
        } else {
          term.writeln("\r\n\x1b[90m[detached / exited]\x1b[0m");
        }
      });

      const unsubStore = address
        ? store.subscribe(() => {
            if (disposed) return;
            const curState = remoteHost
              ? store.state.machines.find((m) => m.name === remoteHost)?.state ?? ""
              : "connected";
            const justReconnected =
              remoteHost !== null &&
              curState !== lastHostState &&
              (curState === "connected" || curState === "online");
            lastHostState = curState;

            if (detached && !reconnecting) {
              const authUrl = remoteHost ? (store.state.machineAuthUrls[remoteHost] ?? "") : "";
              if (authUrl && authUrl !== shownAuthUrl) {
                shownAuthUrl = authUrl;
                term.writeln(`\r\n\x1b[33m[auth required for ${remoteHost}: ${authUrl}]\x1b[0m`);
              }
              if (justReconnected) {
                shownAuthUrl = "";
              }
              if (justReconnected || (isHostConnected() && isSessionLiveInHc() && reconnectTimer === null)) {
                reconnectDelayMs = 1500;
                attemptAttach(true);
              }
            }
          })
        : null;

      const dataDisp = term.onData((data) => {
        if (disposed) return;
        if (ended) {
          if (data === "\r" || data === "\n") ctx.restartSelf?.();
          return;
        }
        if (detached && address) {
          if (data === "\r" || data === "\n") {
            reconnectDelayMs = 1500;
            attemptAttach(true);
          }
          return;
        }
        // Only snap back to bottom on real user input — NEVER on mouse wheel reports,
        // focus in/out reports, or terminal query responses (CSI/OSC) that xterm emits via onData!
        const isSyntheticReport =
          data.startsWith("\x1b[<") ||
          data.startsWith("\x1b[M") ||
          data.startsWith("\x1b[I") ||
          data.startsWith("\x1b[O") ||
          data.startsWith("\x1b]") ||
          /^\x1b\[[\d;?]*[RnMc]$/.test(data);
        // A pressed or dragged mouse button is input too; code 35 is a move without a button.
        if (!isSyntheticReport || /^\x1b\[<(?!35;)/.test(data)) lastInputAt = Date.now();
        if (!isSyntheticReport) {
          if (freezeActive) unfreezeFrame(true);
          stickyBottom = true;
          term.scrollToBottom();
        }
        api.ptyWrite(sessionId, data).catch(() => {});
      });

      // Track whether the user was following the bottom while visible so WebKitGTK's
      // visibility/layout changes on Space/View switches never jump to the top, while
      // scrolling up with wheel/trackpad immediately detaches auto-follow.
      let stickyBottom = true;
      let savedViewportY = 0;
      let restoringScroll = false;
      let revealRaf = 0;
      // Last time the user did something that can legitimately scroll the terminal
      // (wheel, scrollbar drag, Shift+PageUp...). Scroll jumps without recent intent come
      // from layout changes: moving the pane in the DOM on a split (Ctrl+Shift+E/O) resets
      // .xterm-viewport scrollTop to 0, which would otherwise unstick the bottom.
      let lastUserScrollAt = 0;
      let spuriousRestoreRaf = 0;
      const markUserScroll = () => {
        lastUserScrollAt = Date.now();
      };
      const onHostWheel = (ev: WheelEvent) => {
        markUserScroll();
        if (ev.deltaY < 0) {
          stickyBottom = false;
          savedViewportY = term.buffer.active.viewportY;
        }
      };
      host.addEventListener("wheel", onHostWheel, { passive: true });
      host.addEventListener("mousedown", markUserScroll, true);
      host.addEventListener("keydown", markUserScroll, true);

      const scrollDisp = term.onScroll(() => {
        if (disposed || !isVisible || restoringScroll || flushingReveal || freezeActive || host.offsetHeight === 0) return;
        const buf = term.buffer.active;
        const atBottom = buf.baseY - buf.viewportY <= 0;
        if (stickyBottom && !atBottom && Date.now() - lastUserScrollAt > 800) {
          // Spurious jump (DOM re-parent / layout reset): stay pinned to the bottom.
          if (!spuriousRestoreRaf) {
            spuriousRestoreRaf = requestAnimationFrame(() => {
              spuriousRestoreRaf = 0;
              restoreScroll();
            });
          }
          return;
        }
        savedViewportY = buf.viewportY;
        stickyBottom = atBottom;
        updateBottomPill();
      });

      const restoreScroll = () => {
        if (disposed || !isVisible) return;
        restoringScroll = true;
        try {
          if (stickyBottom) {
            term.scrollToBottom();
            const vp = host.querySelector<HTMLElement>(".xterm-viewport");
            if (vp) vp.scrollTop = vp.scrollHeight;
          } else if (savedViewportY > 0) {
            term.scrollToLine(savedViewportY);
          }
          term.refresh(0, Math.max(0, term.rows - 1));
        } finally {
          restoringScroll = false;
        }
        updateBottomPill();
      };

      let resizeRedrawRaf = 0;
      let resizeRedrawTimers: number[] = [];
      const cancelResizeRedraw = () => {
        cancelAnimationFrame(resizeRedrawRaf);
        resizeRedrawTimers.forEach((t) => window.clearTimeout(t));
        resizeRedrawTimers = [];
      };
      /** WebKit shows a stale or empty WebGL picture after a size change: what xterm draws in the first
       *  frames is not shown, not even new output. So the screen is drawn again a little later. */
      const redrawAfterResize = () => {
        cancelResizeRedraw();
        const redraw = () => {
          if (disposed || !isVisible) return;
          term.refresh(0, Math.max(0, term.rows - 1));
          nudgeCompositor();
        };
        resizeRedrawRaf = requestAnimationFrame(redraw);
        resizeRedrawTimers = RESIZE_REDRAW_MS.map((ms, i) =>
          window.setTimeout(() => {
            if (i === RESIZE_REDRAW_MS.length - 1) pictureCheckWanted = true;
            redraw();
          }, ms),
        );
      };
      // After the last of these draws, the picture is read back and compared with the text (below).
      let pictureCheckWanted = false;
      let lastPicture = "not checked";
      let lastPictureRepair = 0;
      /** Whether the WebGL picture shows the text of the screen. Only right just after xterm drew. */
      const readPicture = (): "text" | "empty" | "unknown" => {
        const canvas = webglCanvases().find((c) => c.getContext("webgl2"));
        const gl = canvas?.getContext("webgl2");
        if (!canvas || !gl || gl.isContextLost()) return "unknown";
        const buf = term.buffer.active;
        const rows: number[] = [];
        for (let y = 0; y < term.rows && rows.length < 6; y++) {
          const text = buf.getLine(buf.viewportY + y)?.translateToString(true) ?? "";
          if (/[A-Za-z0-9]{3}/.test(text)) rows.push(y);
        }
        if (rows.length === 0 || canvas.width === 0) return "unknown";
        const cellH = canvas.height / term.rows;
        const px = new Uint8Array(canvas.width * 4);
        for (const y of rows) {
          for (const part of [0.4, 0.6]) {
            gl.readPixels(0, Math.round(canvas.height - (y + part) * cellH), canvas.width, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
            for (let i = 4; i < px.length; i += 4) {
              if (px[i] !== px[0] || px[i + 1] !== px[1] || px[i + 2] !== px[2] || px[i + 3] !== px[3]) return "text";
            }
          }
        }
        return "empty";
      };
      let warnedTinyAt = 0;
      let wasTiny = false;
      /** What decides whether the screen is drawn, for the log: to find out why a pane is blank. */
      const drawState = () => {
        const rs = (term as unknown as { _core?: { _renderService?: { _isPaused?: boolean } } })._core?._renderService;
        const r = termMount.getBoundingClientRect();
        const sizes = [...termMount.querySelectorAll("canvas")].map((c) => `${c.width}x${c.height}`).join(",");
        return (
          `${term.cols}x${term.rows} mount=${Math.round(r.width)}x${Math.round(r.height)} canvas=${sizes || "none"} ` +
          `webgl=${webgl ? (contextIsLost() ? "lost" : "yes") : "no"} paused=${String(rs?._isPaused)} ` +
          `opacity=${termMount.style.opacity || "1"} overlay=${termMount.querySelector(".term-freeze-overlay") ? "yes" : "no"} ` +
          `held=${pendingChunks.length} picture=${lastPicture}`
        );
      };
      /** A new renderer with a new canvas: the sure way to get a wrong or empty picture drawn again. */
      const rebuildRenderer = (why: string) => {
        if (disposed || !isVisible) return;
        logger.warn("pty", `Terminal redrawn (${why}, ${address ?? sessionId}): ${drawState()}`);
        detachWebgl();
        attachWebgl();
        term.refresh(0, term.rows - 1);
        redrawAfterResize();
      };
      // xterm can draw an empty picture although the screen has text. Nothing else notices that.
      const renderSub = term.onRender?.(() => {
        if (!pictureCheckWanted || disposed || !isVisible || !webgl) return;
        pictureCheckWanted = false;
        const picture = readPicture();
        if (lastPicture === "not checked") logger.info("pty", `First picture check (${address ?? sessionId}): ${picture}`);
        lastPicture = `${picture} at ${new Date().toTimeString().slice(0, 8)}`;
        if (picture !== "empty") return;
        const now = Date.now();
        if (now - lastPictureRepair > 5000) {
          lastPictureRepair = now;
          rebuildRenderer("picture was empty");
          return;
        }
        // A new renderer drew an empty picture too: use xterm's slower renderer until the next show.
        logger.warn("pty", `Terminal picture stayed empty (${address ?? sessionId}); WebGL is off for it: ${drawState()}`);
        detachWebgl();
        term.refresh(0, term.rows - 1);
      });
      const onRepairAll = () => rebuildRenderer("asked");
      window.addEventListener("sash:redraw-terminals", onRepairAll);
      let lastCols = 0;
      let lastRows = 0;
      let fitTimer: number | null = null;

      const doFitNow = () => {
        if (fitTimer !== null) {
          window.clearTimeout(fitTimer);
          fitTimer = null;
        }
        if (disposed || !isVisible || host.offsetWidth === 0 || host.offsetHeight === 0) return;
        const follow = stickyBottom;
        try {
          const dims = typeof fit.proposeDimensions === "function" ? fit.proposeDimensions() : undefined;
          // A pane that is a few pixels high for a moment (window start, layout change) must not reach
          // the program: it would draw its whole screen into one row, and again when the size returns.
          if (dims && (dims.rows < MIN_FIT_ROWS || dims.cols < MIN_FIT_COLS)) {
            if (Date.now() - warnedTinyAt > 1000) {
              // The sizes of the boxes around the pane, to find which one collapsed.
              const chain: string[] = [];
              for (let el: HTMLElement | null = termMount; el && el !== document.body && chain.length < 14; el = el.parentElement) {
                chain.push(`${el.className.split(" ").slice(0, 2).join(".") || el.tagName}=${el.offsetWidth}x${el.offsetHeight}${el.style.flex ? `[${el.style.flex}]` : ""}`);
              }
              logger.warn("pty", `Ignored pane size ${dims.cols}x${dims.rows} (${address ?? sessionId}): ${chain.join(" < ")}`);
            }
            warnedTinyAt = Date.now();
            wasTiny = true;
            return;
          }
          // WebKit can leave the picture empty after the pane was a few pixels high, also at the same
          // size in rows and columns, and then even new output is not shown.
          if (wasTiny) {
            wasTiny = false;
            rebuildRenderer("pane was tiny");
          }
          if (
            dims &&
            dims.cols === term.cols &&
            dims.rows === term.rows &&
            lastCols === term.cols &&
            lastRows === term.rows
          ) {
            return;
          }
          if (isAgent && lastCols !== 0 && dims && (dims.cols !== lastCols || dims.rows !== lastRows)) {
            captureFreezeFrame("resize");
          }
          fit.fit();
          if (follow) {
            restoreScroll();
          }
          // WebKit leaves the WebGL picture empty after a size change, until the next output. An idle
          // program sends none, and a redraw in the same frame as the size change is lost too.
          redrawAfterResize();
          if (term.cols !== lastCols || term.rows !== lastRows) {
            if (lastCols !== 0 || lastRows !== 0) {
              const now = Date.now();
              pendingResizeRedrawUntil = now + 600;
              resizeCoalesceUntil = Math.max(resizeCoalesceUntil, now + RESIZE_WINDOW_MS);
            }
            lastCols = term.cols;
            lastRows = term.rows;
            api.ptyResize(sessionId, term.cols, term.rows).catch(() => {});
          }
        } catch {}
      };

      const scheduleFit = () => {
        if (disposed || !isVisible || document.body.classList.contains("is-resizing")) return;
        if (fitTimer) window.clearTimeout(fitTimer);
        fitTimer = window.setTimeout(() => {
          fitTimer = null;
          if (!disposed && isVisible && !document.body.classList.contains("is-resizing")) {
            doFitNow();
          }
        }, 50);
      };

      const ro = new ResizeObserver(scheduleFit);
      ro.observe(host);

      const unsubSettings = settings.subscribe((s) => {
        if (disposed) return;
        term.options.fontFamily = s.monoFont;
        term.options.fontSize = s.fontSize;
        term.options.fontWeight = s.fontWeight;
        term.options.lineHeight = s.terminalLineHeight;
        term.options.scrollback = s.terminalScrollback;
        term.options.cursorBlink = isVisible && !isAgent && s.cursorBlink;
        term.options.theme = buildTermTheme();
        term.options.minimumContrastRatio = contrast();
        if (isVisible) scheduleFit();
      });

      const openRaf = requestAnimationFrame(() => {
        if (disposed) return;
        attemptAttach(false);
      });

      const cancelDrawing = () => {
        cancelAnimationFrame(flushRaf);
        cancelAnimationFrame(revealRaf);
        flushRaf = revealRaf = 0;
      };

      return {
        focus: () => {
          restoreScroll();
          term.focus();
        },
        resize: () => {
          if (!isVisible) return;
          doFitNow();
          // main.ts calls this after it moved the pane in the page. WebKit then shows an empty WebGL
          // picture until the next draw, and at the same size nothing else would draw.
          redrawAfterResize();
        },
        setVisible: (visible: boolean) => {
          if (disposed || visible === isVisible) return;
          isVisible = visible;
          if (!visible) {
            clearRevealCloak();
            unfreezeFrame(false);
            inSyncUpdate = false;
            syncTail = new Uint8Array(0);
            resizeCoalesceUntil = 0;
            pendingResizeRedrawUntil = 0;
            clearCoalesceTimers();
            cancelDrawing();
            term.options.cursorBlink = false;
            if (webglHibernateTimer !== null) window.clearTimeout(webglHibernateTimer);
            if (webgl) hiddenWebgl.set(termMount, detachWebgl);
            trimHiddenWebgl();
            webglHibernateTimer = window.setTimeout(() => {
              webglHibernateTimer = null;
              if (!disposed && !isVisible) detachWebgl();
            }, WEBGL_KEEP_HIDDEN_MS);
          } else {
            if (webglHibernateTimer !== null) {
              window.clearTimeout(webglHibernateTimer);
              webglHibernateTimer = null;
            }
            term.options.cursorBlink = !isAgent && settings.value.cursorBlink;
            hiddenWebgl.delete(termMount);
            if (webgl && contextIsLost()) detachWebgl();
            attachWebgl();
            // The draws of the first frames can be lost in WebKit (see redrawAfterResize), and a kept
            // WebGL context gets no later draw when the size is the same. So draw again a little later.
            redrawAfterResize();
            if (pendingChunks.length > 0) {
              cancelDrawing();
              flushingReveal = true;
              termMount.style.opacity = "0";
              if (revealCloakTimer !== null) window.clearTimeout(revealCloakTimer);
              revealCloakTimer = window.setTimeout(() => {
                revealCloakTimer = null;
                flushingReveal = false;
                if (!disposed && isVisible) restoreScroll();
                termMount.style.opacity = "";
              }, 3000);
              flushWrites(true);
            } else {
              restoreScroll();
              if (revealRaf) cancelAnimationFrame(revealRaf);
              revealRaf = requestAnimationFrame(() => {
                revealRaf = 0;
                doFitNow();
                restoreScroll();
              });
            }
          }
        },
        dispose: () => {
          if (disposed) return;
          disposed = true;
          cancelAnimationFrame(openRaf);
          cancelResizeRedraw();
          clearRevealCloak();
          unfreezeFrame(false);
          clearReconnectTimer();
          clearCoalesceTimers();
          inSyncUpdate = false;
          syncTail = new Uint8Array(0);
          resizeCoalesceUntil = 0;
          pendingResizeRedrawUntil = 0;
          if (webglHibernateTimer !== null) {
            window.clearTimeout(webglHibernateTimer);
            webglHibernateTimer = null;
          }
          if (revealRaf) {
            cancelAnimationFrame(revealRaf);
            revealRaf = 0;
          }
          unsubStore?.();
          unsubSettings();
          if (flushRaf) cancelAnimationFrame(flushRaf);
          if (fitTimer) window.clearTimeout(fitTimer);
          ro.disconnect();
          if (spuriousRestoreRaf) cancelAnimationFrame(spuriousRestoreRaf);
          host.removeEventListener("wheel", onHostWheel);
          host.removeEventListener("mousedown", markUserScroll, true);
          host.removeEventListener("keydown", markUserScroll, true);
          host.removeEventListener("sash:term-find", onFindEvt);
          findBar.remove();
          bottomPill.remove();
          scrollDisp.dispose();
          copyDisp.dispose();
          dataDisp.dispose();
          ptyReceivers.delete(sessionId);
          ptyExitHandlers.delete(sessionId);
          api.ptyClose(sessionId).catch(() => {});
          // Do NOT call webgl.dispose() separately before term.dispose():
          // term.dispose() sets _isDisposed=true first and disposes all loaded addons once.
          window.removeEventListener("sash:redraw-terminals", onRepairAll);
          renderSub?.dispose();
          const canvases = webglCanvases();
          for (const c of watchedCanvases) {
            c.removeEventListener("webglcontextlost", onContextEvent);
            c.removeEventListener("webglcontextrestored", onContextEvent);
          }
          watchedCanvases = [];
          if (webgl) webglCount--;
          hiddenWebgl.delete(termMount);
          webgl = null;
          try {
            term.dispose();
          } catch {}
          releaseContexts(canvases);
        },
      };
    },
  });
}

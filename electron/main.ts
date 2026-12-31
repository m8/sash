// Electron main process for Sash: thin native shell over the headless Rust `sash-backend`.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  protocol,
  session,
  shell,
} from "electron";
import { RustBackend } from "./backend";
import { DEV_CSP, PROD_CSP } from "./csp";

const MIME_BY_EXT: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
};

function resolveBackendBinary(): string {
  if (process.env.SASH_BACKEND_BIN && fs.existsSync(process.env.SASH_BACKEND_BIN)) {
    return process.env.SASH_BACKEND_BIN;
  }
  const suffix = process.platform === "win32" ? ".exe" : "";
  const binName = `sash-backend${suffix}`;
  const candidates = [
    path.join(process.resourcesPath, binName),
    path.resolve(__dirname, "..", "src-backend", "target", "release", binName),
    path.resolve(__dirname, "..", "src-backend", "target", "debug", binName),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error(`sash-backend binary not found (searched: ${candidates.join(", ")})`);
}

// Pass `--sandbox <name> <cmd>...` straight through to `sash-backend` before starting Chromium.
const sandboxIdx = process.argv.indexOf("--sandbox");
if (sandboxIdx >= 1) {
  try {
    const bin = resolveBackendBinary();
    const res = spawnSync(bin, process.argv.slice(sandboxIdx), { stdio: "inherit" });
    process.exit(res.status ?? 127);
  } catch (err) {
    process.stderr.write(`sash: ${String(err)}\n`);
    process.exit(127);
  }
}

// Native Wayland when available (crisp fractional scaling & zero XWayland latency), X11 fallback otherwise.
if (process.platform === "linux") {
  app.commandLine.appendSwitch("ozone-platform-hint", "auto");
}
app.setName("sash");
// Keep Chromium's profile data out of ~/.config/sash/ (which holds Sash's user-editable JSON files).
const xdgData = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
app.setPath("userData", path.join(xdgData, "sash", "electron"));

// Serve the production bundle over a stable custom origin (`sash://app/`) so localStorage persists
// across AppImage launches, ES modules and PDF workers load cleanly, and strict CSP headers apply.
protocol.registerSchemesAsPrivileged([
  {
    scheme: "sash",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
]);

function percentDecodeFileUri(uri: string): string | null {
  const trimmed = uri.trim();
  if (!trimmed.startsWith("file://")) return null;
  let rest = trimmed.slice("file://".length);
  if (rest.startsWith("localhost/")) rest = rest.slice("localhost".length);
  if (!rest.startsWith("/")) return null;
  try {
    return decodeURIComponent(rest);
  } catch {
    return rest;
  }
}

function readClipboardFilePaths(): string[] {
  const formats = clipboard.availableFormats();
  if (!formats.includes("text/uri-list")) return [];
  const raw = clipboard.readBuffer("text/uri-list").toString("utf8");
  const out: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const p = percentDecodeFileUri(line);
    if (p) out.push(p);
  }
  return out;
}

function validateExternalUrl(url: string): string {
  const trimmed = url.trim();
  if (!(trimmed.startsWith("https://") || trimmed.startsWith("http://")) || /[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new Error("invalid URL");
  }
  return trimmed;
}

interface SashPerfStats {
  rss_kb: number;
  webkit_rss_kb: number;
  webkit_procs: number;
  open_fds: number;
  threads: number;
  active_ptys: number;
}

let mainWindow: BrowserWindow | null = null;
let backend: RustBackend | null = null;
let forceClose = false;
let hasCloseGuard = false;
let relaunching = false;

function resolveAppExe(): string {
  if (process.env.APPIMAGE) return process.env.APPIMAGE;
  if (process.env.SASH_DEV_URL || !app.isPackaged) {
    return path.resolve(__dirname, "..", "src-backend", "target", "release", "sash-backend");
  }
  return process.execPath;
}

function resolveIconPath(): string | undefined {
  const candidates = [
    path.join(process.resourcesPath, "icon.png"),
    path.resolve(__dirname, "..", "assets", "icons", "icon.png"),
  ];
  return candidates.find((p) => fs.existsSync(p));
}

function setupProdProtocol() {
  const distDir = path.resolve(__dirname, "..", "dist");
  protocol.handle("sash", async (request) => {
    const u = new URL(request.url);
    let relPath = decodeURIComponent(u.pathname);
    if (!relPath || relPath === "/") relPath = "/index.html";
    const resolved = path.resolve(distDir, `.${relPath}`);
    if (resolved !== distDir && !resolved.startsWith(`${distDir}${path.sep}`)) {
      return new Response("Forbidden", { status: 403 });
    }
    try {
      const data = await fs.promises.readFile(resolved);
      const ext = path.extname(resolved).toLowerCase();
      const mime = MIME_BY_EXT[ext] ?? "application/octet-stream";
      const headers: Record<string, string> = {
        "Content-Type": mime,
        "Cache-Control": "no-store",
      };
      if (ext === ".html") {
        headers["Content-Security-Policy"] = PROD_CSP;
      }
      return new Response(data, { status: 200, headers });
    } catch {
      return new Response("Not Found", { status: 404 });
    }
  });
}

function registerIpcHandlers(rust: RustBackend) {
  ipcMain.handle("sash:invoke", async (_ev, cmd: string, args?: Record<string, unknown>) => {
    switch (cmd) {
      case "clipboard_write": {
        clipboard.writeText(String(args?.text ?? ""));
        return null;
      }
      case "clipboard_write_image": {
        let buf: Buffer | null = null;
        const b64 = typeof args?.bytesB64 === "string" ? args.bytesB64.trim() : "";
        if (b64) {
          buf = Buffer.from(b64, "base64");
        } else if (typeof args?.path === "string" && args.path.trim()) {
          const remoteB64 = await rust.invoke<string>("file_read_b64", {
            path: args.path,
            machine: args.machine ?? null,
          });
          buf = Buffer.from(remoteB64, "base64");
        } else {
          throw new Error("no image bytes or path provided");
        }
        if (!buf || buf.length === 0) throw new Error("image is empty");
        const img = nativeImage.createFromBuffer(buf);
        if (img.isEmpty()) throw new Error("failed to decode image");
        clipboard.writeImage(img);
        return null;
      }
      case "clipboard_read_for_terminal": {
        const address = (args?.address as string | null | undefined) ?? null;
        const machine = (args?.machine as string | null | undefined) ?? null;
        const imageOnly = Boolean(args?.imageOnly);

        const uris = readClipboardFilePaths();
        if (uris.length > 0) {
          const prepared = await rust.invoke<{ kind: string; text?: string; path?: string; mime?: string; bytes?: number }>(
            "clipboard_prepare_files",
            { paths: uris, address, machine, imageOnly },
          );
          if (prepared.kind !== "empty") return prepared;
        }

        const text = imageOnly ? "" : clipboard.readText();
        const formats = clipboard.availableFormats();
        const hasImageFormat = formats.some((f) => f.startsWith("image/"));
        if (hasImageFormat && (imageOnly || !text)) {
          const img = clipboard.readImage();
          if (!img.isEmpty()) {
            const png = img.toPNG();
            if (png.length > 0) {
              const savedPath = await rust.invoke<string>("save_temp_image", {
                bytesB64: png.toString("base64"),
                ext: "paste.png",
                address,
                machine,
              });
              return { kind: "image", path: savedPath, mime: "image/png", bytes: png.length };
            }
          }
          return { kind: "empty" };
        }
        if (imageOnly) return { kind: "empty" };
        if (text) return { kind: "text", text };
        return { kind: "empty" };
      }
      case "pick_local_paths": {
        const directory = Boolean(args?.directory);
        const opts: Electron.OpenDialogOptions = {
          title: directory ? "Upload Folder(s)" : "Upload File(s)",
          properties: directory
            ? ["openDirectory", "multiSelections"]
            : ["openFile", "multiSelections"],
        };
        const res = mainWindow
          ? await dialog.showOpenDialog(mainWindow, opts)
          : await dialog.showOpenDialog(opts);
        return res.canceled ? [] : res.filePaths;
      }
      case "open_external_url": {
        const safeUrl = validateExternalUrl(String(args?.url ?? ""));
        await shell.openExternal(safeUrl);
        return null;
      }
      case "sash_perf_stats": {
        const rustStats = await rust.invoke<SashPerfStats>("sash_perf_stats", {});
        const metrics = app.getAppMetrics();
        let electronRssKb = 0;
        for (const m of metrics) {
          electronRssKb += Math.round(m.memory.workingSetSize ?? 0);
        }
        return {
          ...rustStats,
          webkit_rss_kb: electronRssKb,
          webkit_procs: metrics.length,
        };
      }
      case "workbench_relaunch": {
        if (relaunching) return null;
        relaunching = true;
        forceClose = true;
        await rust.shutdown();
        app.relaunch();
        app.exit(0);
        return null;
      }
      default:
        return rust.invoke(cmd, args);
    }
  });

  ipcMain.on("sash:pty-write", (_ev, id: string, bytes: Uint8Array) => {
    if (typeof id === "string" && bytes) {
      rust.ptyWrite(id, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
    }
  });

  ipcMain.on("sash:pty-resize", (_ev, id: string, cols: number, rows: number) => {
    if (typeof id === "string") {
      rust.ptyResize(id, cols, rows);
    }
  });

  ipcMain.handle("sash:win-minimize", () => {
    mainWindow?.minimize();
  });
  ipcMain.handle("sash:win-toggle-maximize", () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.handle("sash:win-close", () => {
    mainWindow?.close();
  });
  ipcMain.handle("sash:win-destroy", () => {
    forceClose = true;
    mainWindow?.destroy();
  });
  ipcMain.on("sash:win-close-guard", (_ev, enabled: boolean) => {
    hasCloseGuard = Boolean(enabled);
  });
}

function createWindow() {
  const devUrl = process.env.SASH_DEV_URL;
  const preloadPath = path.join(__dirname, "preload.cjs");

  const win = new BrowserWindow({
    title: "Sash",
    width: 1440,
    height: 900,
    minWidth: 800,
    minHeight: 500,
    frame: false,
    show: false,
    backgroundColor: "#181818",
    icon: resolveIconPath(),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  mainWindow = win;

  win.once("ready-to-show", () => {
    win.maximize();
    win.show();
  });

  // Disable touchpad pinch-to-zoom on the page (replaces GTK gesture hack).
  win.webContents.on("did-finish-load", () => {
    void win.webContents.setVisualZoomLevelLimits(1, 1);
  });

  // External links (`window.open(..., "_blank", "noopener")`) open in the system browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  const allowedOrigin = devUrl ? new URL(devUrl).origin : "sash://app";
  win.webContents.on("will-navigate", (ev, url) => {
    try {
      if (new URL(url).origin !== allowedOrigin) {
        ev.preventDefault();
      }
    } catch {
      ev.preventDefault();
    }
  });

  win.webContents.on("will-attach-webview", (ev) => {
    ev.preventDefault();
  });

  win.on("close", (ev) => {
    if (forceClose || !hasCloseGuard) return;
    ev.preventDefault();
    win.webContents.send("sash:close-requested");
  });

  win.on("closed", () => {
    mainWindow = null;
  });

  if (devUrl) {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      if (details.url.startsWith(devUrl)) {
        callback({
          responseHeaders: {
            ...details.responseHeaders,
            "Content-Security-Policy": [DEV_CSP],
          },
        });
      } else {
        callback({ responseHeaders: details.responseHeaders });
      }
    });
    void win.loadURL(devUrl);
  } else {
    void win.loadURL("sash://app/index.html");
  }
}

app.whenReady().then(async () => {
  if (!process.env.SASH_DEV_URL) {
    setupProdProtocol();
  }

  const binPath = resolveBackendBinary();
  backend = new RustBackend(binPath, resolveAppExe(), {
    onEvent: (event, payload) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("sash:event", event, payload);
      }
    },
    onPtyData: (paneId, bytes) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("sash:pty-data", paneId, bytes);
      }
    },
  });
  await backend.waitReady();
  registerIpcHandlers(backend);
  createWindow();
}).catch((err) => {
  process.stderr.write(`sash: failed to start: ${String(err)}\n`);
  app.exit(1);
});

app.on("window-all-closed", () => {
  app.quit();
});

let cleaningUp = false;
app.on("before-quit", (ev) => {
  if (cleaningUp || !backend) return;
  cleaningUp = true;
  ev.preventDefault();
  void backend.shutdown().finally(() => {
    backend = null;
    app.exit(0);
  });
});

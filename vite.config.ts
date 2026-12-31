import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const git = (...args: string[]) => {
  try {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return ""; // not a git checkout
  }
};

export default defineConfig({
  // Shown in Settings, Sash (src/updates.ts).
  define: {
    __SASH_BUILD__: JSON.stringify({
      version: JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version,
      commit: git("rev-parse", "--short", "HEAD"),
      changed: git("status", "--porcelain", "--", "src", "electron", "src-backend") !== "",
      time: new Date().toISOString(),
    }),
  },
  clearScreen: false,
  resolve: {
    alias: [
      // monaco-vim must use the same Monaco modules as monaco_slim.ts: its default browser build
      // brings a second Monaco, and its import paths predate Monaco's current exports.
      {
        find: /^monaco-vim$/,
        replacement: fileURLToPath(new URL("./node_modules/monaco-vim/dist/index.mjs", import.meta.url)),
      },
      { find: /^monaco-editor\/esm\/vs\//, replacement: "monaco-editor/" },
    ],
  },
  server: {
    port: 1420,
    strictPort: true,
    headers: {
      "Cache-Control": "no-store",
    },
    watch: {
      ignored: ["**/src-backend/**", "**/dist-electron/**"],
    },
  },
  optimizeDeps: {
    exclude: ["pdfjs-dist"],
  },
});

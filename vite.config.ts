import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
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
  plugins: [
    {
      name: "webkit-fresh-css",
      transformIndexHtml(html, ctx) {
        if (ctx.server) {
          return html.replace(
            'href="/src/style.css"',
            `href="/src/style.css?direct&v=${Date.now()}"`,
          );
        }
        return html;
      },
      configureServer(server) {
        server.watcher.on("change", (file) => {
          if (file.endsWith(".css")) {
            server.ws.send({ type: "full-reload" });
          }
        });
      },
      handleHotUpdate({ file, server }) {
        if (file.endsWith(".css")) {
          server.ws.send({ type: "full-reload" });
          return [];
        }
      },
    },
  ],
  server: {
    port: 1420,
    strictPort: true,
    headers: {
      "Cache-Control": "no-store",
    },
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  optimizeDeps: {
    exclude: ["pdfjs-dist"],
  },
});

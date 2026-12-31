# AGENTS.md — Sash

Sash is Herdr with the parts of VS Code that are used every day: files, editor, diff, source control. It is an Electron app (Chromium/V8 renderer, plain TypeScript frontend) backed by a headless native Rust sidecar (`sash-backend`). Terminals, remote machines and agent state come from herdr-core (`hc`).

Simplicity is the main feature. Keep the core small and fast. Optional parts are extensions in `src/extensions/builtins/`. Do not turn Sash into a VS Code clone.

## Where things are

- `src/main.ts` app shell and pane mounting; `src/store.ts` all state; `src/api.ts` one wrapper per backend command; `src/sash_bridge.ts` typed `window.sash` preload bridge; `src/settings.ts` settings.
- `src/panes/` terminal, editor and diff (Monaco, lazy), tab group, image, `helpers` (the agents that an agent started), `pane_tabs` (the one row of tabs of each pane: files, terminals, started agents); `src/ui/` sidebar, explorer, Ctrl+P, settings, shortcuts.
- `src/extensions/sdk.ts` extension API; `builtins/` pdf, vim, quota, memory, tailscale, docker, quiet.
- `electron/`: thin native Electron shell — `main.ts` (frameless `BrowserWindow`, `sash://app/` protocol + CSP, OS clipboard, native file picker, window controls, IPC bridge), `preload.ts` (`contextBridge` exposing `window.sash`), `backend.ts` (framed binary stdio client to `sash-backend`), `csp.ts` (shared CSP).
- `src-backend/src/`: headless Rust sidecar binary (`sash-backend`) — `lib.rs` startup, `rpc.rs` framed binary stdio RPC + PTY dispatcher, one file per topic: `shell` (running programs, argv checks), `fs` (`fs_rm`, `fs_mv`, `fs_write` and the rest that changes files), `guard` (Verus-verified delete guard), `pty`, `hc`, `files`, `vcs`, `search`, `clipboard`, `machines`, `sandbox` (a Space that can change one folder, bubblewrap), `docker`, `config`, `herdr`, `app`; `hc_client.rs` the persistent `hc connect` connection; Rust tests in `tests.rs`.

Data flow: UI event → `store` mutation → `renderAll()`. Mounted terminals and editors are cached and moved, never rebuilt. A place in the layout (`LayoutLeaf`) holds one pane or several as tabs; `paneId` is the one in front.

## Workflow

```bash
npm run typecheck && npm run test:all && npm run build
```

- Run all three before you finish. Add a regression test for every bug fix.
- `npm run dev` runs Vite + Electron against `sash-backend`; `npm run package` builds `.deb` and `.AppImage`.
- Commit each tested change on its own. Push only after the owner says yes to that push.

## Rules

- No frontend framework, no CSS framework. Build elements with `h()` (`ui/dom.ts`), menus with `createMenu`, dialogs with `openModal`.
- Everything remote goes through `hc`. Do not add an SSH or session layer.
- Calm UI: greys and one accent colour. A setting is one row; prefer a fixed default over a new row.
- Every listener, timer, rAF and observer is removed in `dispose()`. The leak tests count them.
- Hidden terminals are not touched: no `fit()`, no resize, no per-chunk writes.
- Guard async results with a generation counter; the user may have switched Space meanwhile.
- Every close or reload goes through `guardUnsaved`; save editor text with `saveChecked`.
- Batch remote commands (`api.listDirs`); each one costs about 80 ms.
- Check `shortcuts.ts` before adding a key; terminal keys follow Herdr. The tmux prefix keys are in `ui/tmux_keys.ts`.

## Security

- Renderer runs with `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, and strict `PROD_CSP` (`electron/csp.ts`). Never expose Node `fs` or `child_process` to the renderer.
- User data goes to `sh -c` only as positional `"$1"`, `"$2"`, never in the script text.
- Writing, moving and deleting go through `src-backend/src/fs.rs`; a test checks it. `fs_rm` moves to the trash; `delete_forever` only after its own question.
- Every delete needs a `Checked` path from `src-backend/src/guard.rs`, which Verus proves. After a change there, run `scripts/verus.sh`.
- Prefer plain programs (`run_at`, `git`) to shell scripts.
- Validate argv with `validate_non_flag`, `validate_rev`, `validate_repo_rel_path`.
- Escape data with `escapeHtml` before `innerHTML`.
- Automatic git calls use `-c core.fsmonitor=false`: a folder's git settings must not run code.
- A new command: Rust function in `blocking(...)` in its topic file, dispatch arm in `src-backend/src/rpc.rs`, wrapper in `src/api.ts`, Rust test.

## Pitfalls that cost time before

- Keep `@xterm/addon-webgl` at 0.18 while xterm is 5.5.
- `@xterm/xterm` 5.5.0 leaks OSC 8 hyperlink `Marker`s on alt-screen `CSI H`/`CSI K` repaints; `installOsc8MarkerGuard` in `src/panes/terminal.ts` prunes dead markers and caps active links.
- Mount xterm in the unpadded `.term-mount`, and keep `.term-host` and `.term-mount` absolutely positioned; otherwise fit is off by a row or the terminal is blank.
- Moving a terminal in the DOM resets its scroll; `terminal.ts` snaps back unless the user scrolled.
- A width change makes agent TUIs redraw everything; do not resize terminals without need.
- `monaco-vim` must share Monaco through the aliases in `vite.config.ts`.
- Do not import Monaco `languages/features/*` or workers; new grammars go to `panes/language_grammars.ts`.
- A closed dialog or a rebuilt list leaves the keyboard nowhere: use `keepFocus` in `ui/focus.ts` (`openModal` does).
- An agent changes files at any time: read the state again right before an action that depends on it, such as a commit.
- `scrollIntoView` and `focus` need `preventScroll`.
- Desktop-only bridge APIs (`window.sash`) exist only inside Electron; guard with `isDesktopApp()` / `window.sash?.…`.
- Touchpad pinch zoom is disabled via `win.webContents.setVisualZoomLevelLimits(1, 1)` in `electron/main.ts`.

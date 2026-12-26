# AGENTS.md — Sash

Sash is Herdr with the parts of VS Code that are used every day: files, editor, diff, source control. It is a Tauri v2 app (Linux, WebKitGTK) with a plain TypeScript frontend. Terminals, remote machines and agent state come from herdr-core (`hc`).

Simplicity is the main feature. Keep one binary of about 9 MB and a small core. Optional parts are extensions in `src/extensions/builtins/`. Do not turn Sash into a VS Code clone.

## Where things are

- `src/main.ts` app shell and pane mounting; `src/store.ts` all state; `src/api.ts` one wrapper per Tauri command; `src/settings.ts` settings.
- `src/panes/` terminal, editor and diff (Monaco, lazy), tab group, image, `helpers` (the agents that an agent started), `pane_tabs` (the one row of tabs of each pane: files, terminals, started agents); `src/ui/` sidebar, explorer, Ctrl+P, settings, shortcuts.
- `src/extensions/sdk.ts` extension API; `builtins/` pdf, vim, quota, memory, tailscale, docker, quiet.
- `src-tauri/src/`: `lib.rs` starts the app and lists every command; one file per topic: `shell` (running programs, argv checks), `fs` (`fs_rm`, `fs_mv`, `fs_write` and the rest that changes files), `pty`, `hc`, `files`, `vcs`, `search`, `clipboard`, `machines`, `sandbox` (a Space that can change one folder, bubblewrap), `docker`, `config`, `herdr`, `app`; `hc_client.rs` the persistent `hc connect` connection; Rust tests in `tests.rs`.

Data flow: UI event → `store` mutation → `renderAll()`. Mounted terminals and editors are cached and moved, never rebuilt. A place in the layout (`LayoutLeaf`) holds one pane or several as tabs; `paneId` is the one in front.

## Workflow

```bash
npx tsc --noEmit && npm run test:all && npm run tauri build
```

- Run all three before you finish. Add a regression test for every bug fix.
- Build only with `npm run tauri build`; bare `cargo build` gives a blank window.
- Commit each tested change on its own to `main`. Push only after the owner says yes to that push.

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

- User data goes to `sh -c` only as positional `"$1"`, `"$2"`, never in the script text.
- Writing, moving and deleting go through `fs.rs`; a test checks it. `fs_rm` moves to the trash; `delete_forever` only after its own question.
- Every delete needs a `Checked` path from `guard.rs`, which Verus proves. After a change there, run `scripts/verus.sh`.
- Prefer plain programs (`run_at`, `git`) to shell scripts.
- Validate argv with `validate_non_flag`, `validate_rev`, `validate_repo_rel_path`.
- Escape data with `escapeHtml` before `innerHTML`.
- Automatic git calls use `-c core.fsmonitor=false`: a folder's git settings must not run code.
- A new command: Rust function in `blocking(...)` in its topic file, entry in `generate_handler!` in `lib.rs`, wrapper in `api.ts`, Rust test.

## Pitfalls that cost time before

- Keep `@xterm/addon-webgl` at 0.18 while xterm is 5.5.
- WebKitGTK shows a stale WebGL frame after a resize; `terminal.ts` redraws three times (`redrawAfterResize`).
- Mount xterm in the unpadded `.term-mount`, and keep `.term-host` and `.term-mount` absolutely positioned; otherwise fit is off by a row or the terminal is blank.
- Moving a terminal in the DOM resets its scroll; `terminal.ts` snaps back unless the user scrolled.
- A width change makes agent TUIs redraw everything; do not resize terminals without need.
- WebKitGTK drops the picture and the scroll place of an element that moves in the page: use `willReadFrequently` for a canvas, and `ui/scroll_place.ts`.
- `monaco-vim` must share Monaco through the aliases in `vite.config.ts`.
- Do not import Monaco `languages/features/*` or workers; new grammars go to `panes/language_grammars.ts`.
- A closed dialog or a rebuilt list leaves the keyboard nowhere: use `keepFocus` in `ui/focus.ts` (`openModal` does).
- An agent changes files at any time: read the state again right before an action that depends on it, such as a commit.
- `scrollIntoView` and `focus` need `preventScroll`, or WebKitGTK cuts off the title bar.
- Tauri drag-drop exists only inside Tauri; guard it with `"__TAURI_INTERNALS__" in window`.
- A touchpad pinch zooms the whole WebKitGTK page and pushes the window buttons out of view; `no_pinch_zoom` in `app.rs` switches that gesture off.

# Third-party software

The Sash binary contains these projects. Each keeps its own licence; the full texts are in the packages
(`node_modules/<name>/LICENSE` after `npm ci`, and the crate sources of Cargo).

| Project | Used for | Licence |
|---|---|---|
| [Monaco Editor](https://github.com/microsoft/monaco-editor) | Editor and diff view | MIT |
| [xterm.js](https://github.com/xtermjs/xterm.js) and its fit, web-links and WebGL addons | Terminals | MIT |
| [monaco-vim](https://github.com/brijeshb42/monaco-vim) | Vim mode | MIT |
| [PDF.js](https://github.com/mozilla/pdf.js) | PDF viewer | Apache-2.0 |
| [Tauri](https://github.com/tauri-apps/tauri) | Window, web view bridge | MIT or Apache-2.0 |
| [portable-pty](https://github.com/wezterm/wezterm/tree/main/pty) | Local terminals | MIT |
| [serde](https://github.com/serde-rs/serde), [serde_json](https://github.com/serde-rs/json), [base64](https://github.com/marshallpierce/rust-base64) | Data formats | MIT or Apache-2.0 |
| [gtk-rs](https://github.com/gtk-rs/gtk3-rs) (gtk, gdk, gdk-pixbuf) | Clipboard | MIT |

## Icons

The icons in `src/ui/icons.ts` were drawn after the look of these icon sets. Where a shape follows one of them, it is used under its licence:

| Icon set | Licence |
|---|---|
| [Codicons](https://github.com/microsoft/vscode-codicons), © Microsoft Corporation | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| [Seti UI](https://github.com/jesseweed/seti-ui), © Jesse Weed | MIT |
| [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme), © Material Extensions | MIT |

## Further crates

The Rust crates above bring further crates with them; `cargo tree` in `src-tauri/` lists them.
Sash is not affiliated with these projects.

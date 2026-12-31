# Third-party software

The Sash binary contains these projects. Each keeps its own licence; the full texts are in the packages
(`node_modules/<name>/LICENSE` after `npm ci`, and the crate sources of Cargo).

| Project | Used for | Licence |
|---|---|---|
| [Monaco Editor](https://github.com/microsoft/monaco-editor) | Editor and diff view | MIT |
| [xterm.js](https://github.com/xtermjs/xterm.js) and its fit, web-links and WebGL addons | Terminals | MIT |
| [monaco-vim](https://github.com/brijeshb42/monaco-vim) | Vim mode | MIT |
| [PDF.js](https://github.com/mozilla/pdf.js) | PDF viewer | Apache-2.0 |
| [Electron](https://github.com/electron/electron) | Desktop window, Chromium/V8 runtime, OS clipboard and dialogs | MIT |
| [tokio](https://github.com/tokio-rs/tokio) | Async runtime for the Rust backend | MIT |
| [portable-pty](https://github.com/wezterm/wezterm/tree/main/pty) | Local terminals | MIT |
| [serde](https://github.com/serde-rs/serde), [serde_json](https://github.com/serde-rs/json), [base64](https://github.com/marshallpierce/rust-base64) | Data formats | MIT or Apache-2.0 |

## Icons

The icons in `src/ui/icons.ts` were drawn after the look of these icon sets. Where a shape follows one of them, it is used under its licence:

| Icon set | Licence |
|---|---|
| [Codicons](https://github.com/microsoft/vscode-codicons), © Microsoft Corporation | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| [Seti UI](https://github.com/jesseweed/seti-ui), © Jesse Weed | MIT |
| [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme), © Material Extensions | MIT |

## File icons

`src/ui/file_icons_seti.ts` holds the file-type icons of [Seti UI](https://github.com/jesseweed/seti-ui) and the rules of VS Code's Seti theme ([extensions/theme-seti](https://github.com/microsoft/vscode/tree/main/extensions/theme-seti)) that pick an icon and a colour for each file. Both are under the MIT licence:

```
Copyright (c) 2014 Jesse Weed

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

```
MIT License

Copyright (c) 2015 - present Microsoft Corporation

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Further crates

The Rust crates above bring further crates with them; `cargo tree` in `src-backend/` lists them.
Sash is not affiliated with these projects.

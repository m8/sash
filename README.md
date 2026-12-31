# Sash

**Just what you need: your coding agents and a real editor in one window.**

Run several agents at once, such as Claude Code or Codex, and read and edit the code in the same window. Close the window, and the agents keep running. Sash is a small Linux app built on [Herdr](https://herdr.dev).

![The editor in the middle, with three Claude Code agents](docs/screenshots/hero.png)

## Install

On Ubuntu 24.04 or newer (64-bit Intel or AMD), install the package:

```bash
wget -O sash.deb https://github.com/m8/sash/releases/latest/download/sash_amd64.deb &&
sudo apt install ./sash.deb
```

`apt` also installs the system libraries that Sash needs. To remove Sash, run `sudo apt remove sash`. On the first start Sash offers to install Herdr's core (`hc`) if it is missing.

On another Linux with glibc 2.39 or newer, take the AppImage. It is one file that needs no installation:

```bash
wget -O Sash.AppImage https://github.com/m8/sash/releases/latest/download/sash_x86_64.AppImage &&
chmod +x Sash.AppImage && ./Sash.AppImage
```

Or build it from source:

```bash
git clone https://github.com/m8/sash.git && sash/install.sh
```

If something is missing, the script prints one command that installs it and stops; it never calls `sudo` itself. It links the result as `~/.local/bin/sash` into the clone, so keep that folder. To update, run `git pull` and the script again.

## Why Sash

Simplicity is the main feature. Herdr keeps agents running. VS Code shows files and diffs. Sash joins the two in an Electron shell over a small Rust backend and leaves the rest out.

| From Herdr | From VS Code | Left out |
|---|---|---|
| Spaces: one folder per project | Files | Accounts |
| Terminals and agents that stay alive | Editor | Marketplace |
| Agent state: working, waiting, finished | Diff | Telemetry |
| Remote machines over SSH | Source control | Language servers, debugger |

## Agents that keep running

Herdr runs your agents in a background process on your own machines, so closing the window stops nothing. Each agent shows its state, on this computer and on every SSH machine.

```
$ hc ls
             AGENT        WHERE         STATUS
● t5         claude-code  sash          idle
○ t6         zsh          sash          running
● t7         claude-code  sash-website  done
● devbox/t6  claude-code  sash-tests    working
```

## Agents limited to one folder

Switch on “Only this folder” for a new Space on this computer. Agents and shells in it can change that folder, but not the system or your other projects.

- Your tools and the logins of Claude Code, Codex and OpenCode work inside it, without a container image.
- The agents share their real login and history folders with it, so a program inside can change or delete those. Most settings, hooks and skills are read-only there, but not a settings file that is a link or does not exist yet.
- The rest of your home folder, such as SSH keys and other projects, is hidden. Tools and shell setup files stay readable.
- It protects against mistakes, not against a hostile program: agents can still use the network and read their own login files.

The switch appears when [bubblewrap](https://github.com/containers/bubblewrap) (`bwrap`) is installed and works, so only on Linux.

## A built-in editor, a diff view and a Git workflow

The parts of VS Code that are used every day, beside the agent that writes the code.

| | |
|---|---|
| Built-in editor | Monaco, the editor inside VS Code, with tabs, split panes and an optional Vim mode. |
| Diff view | Side by side or inline. In the editor, bars mark every line that differs from the last commit. |
| Git workflow | Stage, commit, push and switch branches. Changed files and new files are listed separately. jj works for commit and push. |
| Ctrl+P | Open a file by name. Start with `#` to search text, `!` for agents or `>` for commands. |

| Editor and agent | Diff |
|---|---|
| ![The file explorer, the editor and an agent](docs/screenshots/editor.webp) | ![A side-by-side diff](docs/screenshots/diff.webp) |
| Source control | Text search with `Ctrl+P` and `#` |
| ![Source control, the diff of a new test and a shell](docs/screenshots/git.webp) | ![Text search](docs/screenshots/palette.webp) |

## Extensions, and your own in one file

Optional parts are extensions, and you switch each one on or off in Settings.

| Extension | Default | What it does |
|---|---|---|
| PDF viewer | on | Shows PDF files in a tab, with text search. |
| LaTeX | on | Suggests citations inside `\cite{}` and labels inside `\ref{}`. |
| Tailscale login | on | Shows an Auth button when a machine asks for a Tailscale SSH login. |
| Quiet tabs | on | Lists the tabs and Spaces that you have not looked at for 2 hours and where nothing runs, to close or archive them. |
| Vim mode | off | Vim keys in the editor, with surround and Space-leader keys. |
| Quota display | off | Shows the usage limits of Claude and Codex. It reads their login files and asks their servers. |
| Agent memory | off | Opens a notes folder that your agents share through git, and syncs it on all connected machines. |
| Docker | off | Lists the containers of the Space's machine, with a shell, logs, start, stop and restart. Open it from Ctrl+P or from Extensions in the sidebar. |

![The Extensions page in Settings](docs/screenshots/extensions.webp)

Your own extension is one JavaScript file in `~/.config/sash/extensions/`, with no build step. Sash is built from plain web page elements (the DOM), without a framework, so an extension is ordinary web code. An extension file runs with the full rights of the app, so install only files you trust.

## Coming from tmux

Switch on “tmux keys” in Settings, Keys. Sash asks once when it finds your `tmux.conf`, and takes the prefix from it.

| tmux | Sash |
|---|---|
| Session | Space |
| Window | View |
| Pane | Pane |
| Detach | Close the window; terminals and agents keep running |

After the prefix, these keys work: `%` and `"` split, the arrow keys and `o` move between panes, `c` `n` `p` and `1`–`9` are for Views, `z` zooms, `x` closes, `,` renames, `s` lists the Spaces and `?` shows all shortcuts.

You can also keep tmux and run it in a Sash terminal. There the prefix and its keys go to tmux. When Sash cannot see tmux, for example behind your own `ssh`, press the prefix twice.

## Next to similar tools

| | Sash | [Herdr app](https://herdr.dev) | [Orca](https://github.com/stablyai/orca) | [T3 Code](https://github.com/pingdotgg/t3code) |
|---|:-:|:-:|:-:|:-:|
| Code editor | ✓ | –\*\* | ✓ | – |
| Diff view | ✓ | ✓ | ✓ | ✓ |
| Remote machines | ✓ | ✓ | ✓ | ✓ |
| Phone app | ✓* | ✓ | ✓ | ✓ |
| No Electron | ✓ | ✓ | – | – |

\* Through Herdr's phone app, which shows the same terminals and agents.

\*\* It shows files read-only. Mods made by its users add an editor.

Orca and T3 Code are Electron apps of more than 200 MB. Sash and the Herdr app are native.

From their public pages and releases, December 2026.

## Requirements

| | |
|---|---|
| System | Linux (Wayland or X11). Other systems are not tested. |
| To build | Node 20+, Rust 1.85+ (through rustup), and a C compiler. `install.sh` prints the command for Debian, Fedora and Arch. |
| At run time | `hc` on `PATH` (Sash can install it). Optional: `bwrap` for “Only this folder”. |

## Development

```bash
npm install
npm run typecheck       # TypeScript checks (frontend + Electron)
npm run test:all        # frontend and Rust tests
npm run dev             # hot reload (Vite + Electron)
npm run build           # production frontend, Electron bundle, and Rust backend
npm run package         # .deb and .AppImage packages
```

Press `Alt+,` in the app for the shortcuts. Change any of them in Settings, Keys; they are saved in `~/.config/sash/keys.json`. Notes for contributors are in [AGENTS.md](AGENTS.md).

The screenshots show real Claude Code sessions on the code of Sash; “devbox” is a second Herdr server on the same computer. Sash is an independent project, not affiliated with Herdr or VS Code. Visual Studio Code and VS Code are trademarks of Microsoft. Herdr is a trademark of its owner.

## License

MIT, see [LICENSE](LICENSE). The projects that Sash bundles are listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

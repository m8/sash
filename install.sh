#!/bin/sh
# Builds Sash (Electron + headless Rust backend) from source and links it into ~/.local/bin.
#
#   git clone https://github.com/m8/sash.git && sash/install.sh
#
# To update: git pull, then run it again. It never calls sudo: when a system package is
# missing it prints the command and stops.
set -eu

REPO="https://github.com/m8/sash.git"
SRC="${SASH_SRC:-$HOME/.local/share/sash}"
BIN="$HOME/.local/bin"

say() { printf '\033[1m%s\033[0m\n' "$*"; }
die() { printf 'sash: %s\n' "$*" >&2; exit 1; }
has() { command -v "$1" >/dev/null 2>&1; }

[ "$(uname -s)" = "Linux" ] || die "only Linux is supported."

# Everything that is missing is collected first, so one command installs it all.
missing=""
for tool in git node npm cargo cc; do
  has "$tool" || missing="$missing $tool"
done
if [ -n "$missing" ]; then
  rust=""
  has cargo || rust=" rustup"
  if has apt-get; then
    node=""
    has node && has npm || node=" nodejs npm"
    hint="sudo apt install git build-essential$node$rust"
  elif has dnf; then
    hint="sudo dnf install git gcc nodejs npm$rust"
  elif has pacman; then
    hint="sudo pacman -S --needed git base-devel nodejs npm$rust"
  else
    hint="Install Node 20 or newer, Rust (https://rustup.rs), git, and a C compiler."
  fi
  die "missing:$missing

  $hint

Then run this script again."
fi

node_major=$(node -p 'process.versions.node.split(".")[0]')
[ "$node_major" -ge 20 ] || die "Node 20 or newer is needed, found $(node -v). See https://nodejs.org"

# A fresh rustup has no compiler yet.
if has rustup && ! cargo --version >/dev/null 2>&1; then
  say "Fetching the Rust compiler"
  rustup default stable
fi
# A Rust from the distribution is often too old.
rust=$(rustc --version 2>/dev/null | awk '{print $2}')
rust_minor=$(printf '%s' "$rust" | awk -F. '$1 == 1 {print $2 + 0}')
[ -n "$rust_minor" ] && [ "$rust_minor" -ge 85 ] || die "Rust 1.85 or newer is needed, found ${rust:-none}.
  Run 'rustup update', or install Rust with https://rustup.rs"

# Source: the checkout this script is in, or a clone in $SRC.
here=$(CDPATH= cd -- "$(dirname -- "$0")" 2>/dev/null && pwd || true)
if [ -n "$here" ] && [ -f "$here/electron/main.ts" ]; then
  SRC="$here"
elif [ -d "$SRC/.git" ]; then
  say "Updating $SRC"
  git -C "$SRC" pull --ff-only
else
  say "Cloning into $SRC"
  git clone --depth 1 "$REPO" "$SRC"
fi

cd "$SRC"
say "Building (the first build takes a minute)"
npm ci --no-audit --no-fund
npm run build

mkdir -p "$BIN"
rm -f "$BIN/sash"
cat > "$BIN/sash" <<EOF
#!/bin/sh
if [ "\${1:-}" = "--sandbox" ]; then
  exec "$SRC/src-backend/target/release/sash-backend" "\$@"
fi
extra=""
if [ "\$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" = "1" ] &&
   [ ! -u "$SRC/node_modules/electron/dist/chrome-sandbox" ]; then
  extra="--no-sandbox"
fi
exec "$SRC/node_modules/electron/dist/electron" "$SRC" \$extra "\$@"
EOF
chmod +x "$BIN/sash"

# A menu entry, unless one is already there.
entry="$HOME/.local/share/applications/sash.desktop"
if [ ! -e "$entry" ]; then
  mkdir -p "$(dirname "$entry")"
  cat > "$entry" <<EOF
[Desktop Entry]
Type=Application
Name=Sash
Comment=Herdr with files, an editor and diffs
Exec="$BIN/sash"
Icon=$SRC/assets/icons/icon.png
Terminal=false
Categories=Development;
StartupWMClass=sash
EOF
fi

say "Installed: $BIN/sash"
case ":$PATH:" in
  *":$BIN:"*) ;;
  *) echo "Add $BIN to your PATH to start it with 'sash'." ;;
esac

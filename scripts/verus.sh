#!/bin/sh
# Proves the delete check in src-backend/src/guard.rs. Verus and its Rust stay in ~/.cache/sash-verus (750 MB).
set -eu
version=0.2026.12.20.7c69201
sum=eadaef1792343e7bb8c220d63411d228d898085f5a66bca79e15754cf443b365
dir="${XDG_CACHE_HOME:-$HOME/.cache}/sash-verus"
export RUSTUP_HOME="$dir/rustup" CARGO_HOME="$dir/cargo"
if [ ! -x "$dir/verus/verus" ]; then
  mkdir -p "$dir"
  curl -fsSL -o "$dir/verus.zip" "https://github.com/verus-lang/verus/releases/download/release/$version/verus-$version-x86-linux.zip"
  echo "$sum  $dir/verus.zip" | sha256sum -c -
  unzip -q "$dir/verus.zip" -d "$dir"
  mv "$dir/verus-x86-linux" "$dir/verus"
fi
rustup toolchain list | grep -q 1.100.1 || rustup toolchain install 1.100.1 --profile minimal --no-self-update
exec "$dir/verus/verus" --crate-type=lib -Z "crate-attr=feature(proc_macro_hygiene)" "$(dirname "$0")/../src-backend/src/guard.rs"

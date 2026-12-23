#!/bin/sh
# Builds the Ubuntu package and the AppImage on this computer and publishes them as a GitHub release.
#
#   ./make_release.sh          the version in tauri.conf.json
#   ./make_release.sh 0.2.0    sets this version first, in a commit of its own
#
# It releases the last commit; changes that are not committed stay out. Everything runs locally
# until the question at the end. Only the answer "yes" pushes the commits and publishes.
# Needs Docker, git, npm and gh. The build runs in Ubuntu 24.04, so both files also run on newer systems.
set -eu
cd "$(dirname "$0")"

REPO=m8/sash
IMAGE=sash-release-build
OUT=dist-release

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
die() { printf 'make_release: %s\n' "$*" >&2; exit 1; }

for tool in docker git npm gh; do
  command -v "$tool" >/dev/null || die "$tool is missing."
done
docker info >/dev/null 2>&1 || die "Docker does not run, or you may not use it."
gh auth status >/dev/null 2>&1 || die "log in to GitHub first: gh auth login"
[ "$(git branch --show-current)" = main ] || die "switch to the branch main first."
git fetch -q origin main
git merge-base --is-ancestor origin/main HEAD || die "GitHub has commits that are not here. Run git pull first."

# --- version ---
current=$(node -p 'require("./src-tauri/tauri.conf.json").version')
version=${1:-$current}
printf '%s' "$version" | grep -qE '^[0-9]+\.[0-9]+\.[0-9]+$' || die "a version looks like 0.2.0."
if [ -n "$(git ls-remote origin "refs/tags/v$version")" ]; then
  die "version $version is already released. Give a new one: ./make_release.sh 0.2.0"
fi
if [ "$version" != "$current" ]; then
  files="package.json package-lock.json src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock"
  # shellcheck disable=SC2086
  git diff --quiet HEAD -- $files || die "commit your changes in these files first: $files"
  npm version "$version" --no-git-tag-version --allow-same-version >/dev/null
  sed -i "s/^  \"version\": \".*\"/  \"version\": \"$version\"/" src-tauri/tauri.conf.json
  sed -i "s/^version = \".*\"/version = \"$version\"/" src-tauri/Cargo.toml
  sed -i "/^name = \"sash\"$/{n;s/^version = .*/version = \"$version\"/}" src-tauri/Cargo.lock
  # shellcheck disable=SC2086
  git commit -q -m "Version $version" -- $files
  say "Version $current -> $version"
fi
commit=$(git rev-parse HEAD)

# --- build and test, in Ubuntu 24.04 ---
say "Preparing the build container (the first time takes a few minutes)"
docker build -q -t "$IMAGE" - <<'EOF'
FROM node:22-bookworm-slim AS node
FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends build-essential ca-certificates curl file git \
  libgtk-3-dev librsvg2-dev libwebkit2gtk-4.1-dev pkg-config && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
  && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
ENV RUSTUP_HOME=/opt/rust CARGO_HOME=/opt/rust PATH=/opt/rust/bin:/usr/local/bin:/usr/bin:/bin
RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable
RUN git config --system safe.directory '*' && mkdir /cache && chmod 1777 /cache
EOF

say "Building and testing Sash $version"
rm -rf "$OUT"
mkdir "$OUT"
docker run --rm --init --cpu-shares 256 --user "$(id -u):$(id -g)" \
  -e APPIMAGE_EXTRACT_AND_RUN=1 -e HOME=/cache/home -e CARGO_HOME=/cache/cargo -e CARGO_TARGET_DIR=/cache/target -e COMMIT="$commit" \
  -v "$PWD/.git:/repo.git:ro" -v "$PWD/$OUT:/out" -v sash-release-cache:/cache \
  "$IMAGE" sh -euc '
    mkdir -p "$HOME"
    git clone -q --single-branch --branch main /repo.git /tmp/sash
    cd /tmp/sash
    git checkout -q "$COMMIT"
    npm ci --no-audit --no-fund
    npx tsc --noEmit
    npm run test:all
    rm -rf "$CARGO_TARGET_DIR/release/bundle"
    npm run tauri build -- --bundles deb,appimage --config "{\"bundle\":{\"active\":true}}"
    cp "$CARGO_TARGET_DIR"/release/bundle/deb/*.deb /out/sash_amd64.deb
    cp "$CARGO_TARGET_DIR"/release/bundle/appimage/*.AppImage /out/sash_x86_64.AppImage'

say "Installing the package in a clean Ubuntu 24.04"
docker run --rm -v "$PWD/$OUT:/out:ro" ubuntu:24.04 sh -euc '
  apt-get update -qq
  apt-get install -y -qq /out/sash_amd64.deb >/tmp/log 2>&1 || { tail -20 /tmp/log; exit 1; }
  if ldd /usr/bin/sash | grep "not found"; then exit 1; fi
  dpkg-query -W sash'

say "Starting the AppImage in a clean Ubuntu 24.04"
# The packages are what every desktop has and an AppImage therefore leaves out: X11, OpenGL, fonts.
docker run --rm --init -v "$PWD/$OUT:/out:ro" ubuntu:24.04 sh -euc '
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends xvfb xauth procps dbus \
    libegl1 libgl1 libgles2 libgbm1 fontconfig fonts-dejavu-core libfribidi0 libharfbuzz0b libfreetype6 >/tmp/log 2>&1 || { tail -20 /tmp/log; exit 1; }
  export APPIMAGE_EXTRACT_AND_RUN=1
  xvfb-run -a dbus-run-session -- /out/sash_x86_64.AppImage >/tmp/log 2>&1 &
  for i in $(seq 30); do
    if pgrep -f WebKitWebProcess >/dev/null && [ -s "$HOME/.config/sash/sash.log" ]; then echo "The window opened."; exit 0; fi
    sleep 1
  done
  tail -20 /tmp/log
  exit 1'

# --- private words: this computer and this user, and in the commits also unknown home folders ---
words=$(
  {
    id -un
    hostname -s
    getent passwd "$(id -un)" | cut -d: -f5 | tr ', ' '\n\n'
    git config --global user.email || true
    cat "$HOME/.config/sash/private_words" 2>/dev/null || true
  } | awk 'length > 2' | sort -u
)
in_commits() {
  grep -inF -e "$words" "$work/commits" || true
  grep -noE '/home/[a-z]+' "$work/commits" | grep -vE '/home/(dev|test|demo|agent)$' || true
}
# Whole words only: a program contains long words that can include a short name.
in_package() { grep -inwF -e "$words" "$work/package" || true; }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git log -p --text origin/main.."$commit" >"$work/commits"
# The AppImage holds the same program; the rest of it comes from Ubuntu.
dpkg-deb -R "$OUT/sash_amd64.deb" "$work/deb"
find "$work/deb" -type f -exec strings -n 6 {} + >"$work/package"

say "Ready: Sash $version"
du -h "$PWD/$OUT"/*
echo "Commits that would be pushed to $REPO:"
git log --format='  %h %s' origin/main.."$commit"
[ -n "$(git status --porcelain)" ] && echo "Not in this release, because not committed:" && git status --short
for part in commits package; do
  found=$("in_$part" | cut -c1-160 | head -20)
  [ -z "$found" ] || printf '\nPRIVATE WORDS in the %s:\n%s\n' "$part" "$found"
done

printf '\nPush and publish this for everyone? Type yes: '
answer=
read -r answer || true
if [ "$answer" != yes ]; then
  echo "Nothing was published."
  exit 0
fi
git push -q origin "$commit:main"
gh release create "v$version" "$OUT/sash_amd64.deb" "$OUT/sash_x86_64.AppImage" --repo "$REPO" --target "$commit" \
  --title "Sash $version" --notes "sash_amd64.deb: Ubuntu 24.04 or newer. sash_x86_64.AppImage: other Linux systems with glibc 2.39 or newer. Both for 64-bit Intel or AMD."

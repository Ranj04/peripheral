#!/usr/bin/env bash
# Pulls the Pluely upstream into this folder and sets up the fork.
# Safe to run once, on an otherwise-empty project folder containing only scaffolding.
set -euo pipefail

UPSTREAM="https://github.com/iamsrikanthnani/pluely.git"
TMP=".upstream-tmp"

say()  { printf '\033[1;34m==>\033[0m %s\n' "$1"; }
warn() { printf '\033[1;33m!!\033[0m %s\n' "$1"; }
die()  { printf '\033[1;31mxx\033[0m %s\n' "$1" >&2; exit 1; }

# --- preflight -------------------------------------------------------------
[[ "$(uname -s)" == "Darwin" ]] || die "macOS only. The CoreAudio tap has no equivalent here."

MACOS_VER=$(sw_vers -productVersion)
MAJOR=${MACOS_VER%%.*}
# `cut -d. -f2` returns the whole string when there is no dot, so "14" would
# parse as minor 14 and slip past the 14.4 floor. Strip explicitly instead.
if [[ "$MACOS_VER" == *.* ]]; then
  MINOR=${MACOS_VER#*.}; MINOR=${MINOR%%.*}
else
  MINOR=0
fi
if (( MAJOR < 14 )) || { (( MAJOR == 14 )) && (( ${MINOR:-0} < 4 )); }; then
  die "macOS $MACOS_VER detected. The CoreAudio process tap requires 14.4+. Stop here."
fi
say "macOS $MACOS_VER — OK"

command -v git   >/dev/null || die "git not found"
command -v cargo >/dev/null || die "Rust not found. Install: https://rustup.rs"
command -v bun   >/dev/null || die "Bun not found. Install: https://bun.sh"
xcode-select -p  >/dev/null 2>&1 || die "Xcode CLT not found. Run: xcode-select --install"
say "toolchain — OK"

[[ -d src-tauri ]] && die "src-tauri already exists — bootstrap has already run."

# --- pull upstream ---------------------------------------------------------
say "cloning upstream Pluely"
rm -rf "$TMP"
git clone --depth 1 "$UPSTREAM" "$TMP" >/dev/null 2>&1

say "merging upstream tree into project root"
mv "$TMP/README.md" docs/UPSTREAM-README.md 2>/dev/null || true

# Our .gitignore ships with the scaffolding and must survive, but upstream's
# rules are still worth having. Merge the lines we don't already carry rather
# than discarding the file — deleting it outright means the first
# `git add -A` commits node_modules/ and src-tauri/target/.
if [[ -f "$TMP/.gitignore" ]]; then
  if [[ -f .gitignore ]]; then
    say "merging upstream .gitignore into ours"
    {
      printf '\n# --- merged from upstream Pluely at bootstrap ---\n'
      grep -vxFf .gitignore "$TMP/.gitignore" || true
    } >> .gitignore
  else
    warn "no scaffolding .gitignore found — adopting upstream's wholesale"
    mv "$TMP/.gitignore" .gitignore
  fi
  rm -f "$TMP/.gitignore"
fi
# move everything except .git
(shopt -s dotglob nullglob; for f in "$TMP"/*; do
  [[ "$(basename "$f")" == ".git" ]] && continue
  mv "$f" ./ 2>/dev/null || warn "skipped $(basename "$f") (already present)"
done)
rm -rf "$TMP"

# --- git -------------------------------------------------------------------
if [[ ! -d .git ]]; then
  say "initialising git on 'main'"
  # docs/04-protocol.md, verify.sh's audio fence and review.sh all diff against
  # 'main'. Don't leave the branch name to the machine's init.defaultBranch.
  git init -q -b main 2>/dev/null \
    || { git init -q; git symbolic-ref HEAD refs/heads/main; }
fi
git remote get-url upstream >/dev/null 2>&1 || git remote add upstream "$UPSTREAM"
say "upstream remote set — pull fixes with: git fetch upstream && git merge upstream/main"

# --- deps ------------------------------------------------------------------
say "installing frontend deps"
bun install

say "pre-building Rust (first build is slow — grab a coffee)"
(cd src-tauri && cargo fetch)

cat <<'DONE'

  Bootstrap complete.

  Next — and do NOT skip this:

    bun run tauri dev

  Then join a real call and confirm the transcript contains the OTHER
  party's words, not just yours. That gate decides whether this project
  is viable. See prompts/00-bootstrap.md.

  Do not hand an audio failure to an agent.

DONE

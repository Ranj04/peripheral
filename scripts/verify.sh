#!/usr/bin/env bash
# The gate. A task is done when this is green — not when the code looks right.
#
# Two things this does that a plain lint runner does not:
#
#   1. THE AUDIO FENCE. src-tauri/src/speaker/** is off-limits (CLAUDE.md hard
#      rule 1). The fence FAILS CLOSED: if it cannot prove the directory is
#      untouched — no repo, no base branch, no HEAD — it fails rather than
#      staying quiet. It checks the working tree as well as commits, because
#      the likely path is an agent editing speaker/ and running the gate
#      before committing.
#
#   2. BASELINE AWARENESS. Upstream Pluely ships zero tests, no CI, and does
#      not pass clippy. Blocking on inherited breakage makes the gate
#      unpassable on day one, which trains everyone to ignore it. So:
#
#        ./scripts/verify.sh --baseline    record what is ALREADY broken
#        ./scripts/verify.sh               block only on NEW breakage
#
#      Run --baseline exactly once, on the untouched tree, at the end of
#      Track 0. Commit .verify-baseline/. See docs/05-decisions.md ADR-004.
#
# Env:
#   PERIPHERAL_BASE_BRANCH   branch the fence diffs against (default: main)
#                            (the old name ASIDE_BASE_BRANCH still works)

set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1

BASE="${PERIPHERAL_BASE_BRANCH:-${ASIDE_BASE_BRANCH:-main}}"

# One Rust build directory for every worktree (ADR-019). Four private targets
# cost ~26GB and filled the disk mid-run; the same compiled dependencies four
# times over was never worth the isolation. Cargo locks a shared target dir, so
# concurrent track builds serialise rather than corrupt. Override if you need to.
: "${CARGO_TARGET_DIR:=$HOME/.aside-cargo-target}"
export CARGO_TARGET_DIR
FENCED_DIR="src-tauri/src/speaker"
BASELINE_DIR=".verify-baseline"
BASELINE_STATE="$BASELINE_DIR/state"
BASELINE_TOOLS="$BASELINE_DIR/toolchain"

MODE=run
case "${1:-}" in
  --baseline) MODE=baseline ;;
  "") ;;
  *) echo "usage: verify.sh [--baseline]" >&2; exit 2 ;;
esac

FAIL=0; INHERITED=0; SKIPPED=0
LOGDIR="$(mktemp -d)"; trap 'rm -rf "$LOGDIR"' EXIT
NEW_STATE="$LOGDIR/state.new"; : > "$NEW_STATE"

blue() { printf '\033[1;34m==>\033[0m %s\n' "$1"; }
ok()   { printf '\033[1;32m  ok\033[0m %s\n' "${1:-}"; }
bad()  { printf '\033[1;31m  FAILED\033[0m %s\n' "${1:-}"; }
inh()  { printf '\033[1;33m  INHERITED\033[0m %s\n' "${1:-}"; }
skp()  { printf '\033[1;90m  skipped\033[0m %s\n' "${1:-}"; }
red()  { printf '\033[1;31m%s\033[0m\n' "$1"; }

# --- baseline lookup -------------------------------------------------------
baseline_status() {
  [[ -f "$BASELINE_STATE" ]] || { echo UNKNOWN; return; }
  local v; v="$(awk -F'\t' -v k="$1" '$1==k{print $2}' "$BASELINE_STATE")"
  echo "${v:-UNKNOWN}"
}

# --- step runner -----------------------------------------------------------
# step <key> <label> <command...>
step() {
  local key="$1" label="$2"; shift 2
  blue "$label"
  local log="$LOGDIR/$key.log"

  if "$@" >"$log" 2>&1; then
    [[ $MODE == baseline ]] && printf '%s\tPASS\n' "$key" >> "$NEW_STATE"
    ok
    return
  fi

  if [[ $MODE == baseline ]]; then
    printf '%s\tFAIL\n' "$key" >> "$NEW_STATE"
    inh "(recording as inherited breakage)"
    tail -3 "$log" | sed 's/^/     /'
    return
  fi

  case "$(baseline_status "$key")" in
    FAIL)
      inh "already failing before this branch — not blocking"
      tail -3 "$log" | sed 's/^/     /'
      INHERITED=$((INHERITED + 1))
      ;;
    PASS)
      bad "this step passed at baseline — you broke it"
      tail -20 "$log" | sed 's/^/     /'
      FAIL=1
      ;;
    *)
      bad "no baseline recorded for this step"
      tail -20 "$log" | sed 's/^/     /'
      FAIL=1
      ;;
  esac
}

skip_step() { blue "$1"; skp "$2"; SKIPPED=$((SKIPPED + 1)); }

# --- availability probes ---------------------------------------------------
have()     { command -v "$1" >/dev/null 2>&1; }

# A rustup toolchain lives in ~/.cargo/bin, which interactive zsh picks up from
# ~/.zshenv but a process that launches an agent may not. Finding it here is
# the difference between running the Rust half of the gate and skipping it.
if ! have cargo && [[ -x "$HOME/.cargo/bin/cargo" ]]; then
  PATH="$HOME/.cargo/bin:$PATH"; export PATH
fi

have_rust() { [[ -f src-tauri/Cargo.toml ]] && have cargo; }

pkg_script() {  # pkg_script <name> -> 0 if package.json defines that script
  [[ -f package.json ]] || return 1
  if have jq; then
    jq -e --arg s "$1" '.scripts[$s] // empty' package.json >/dev/null 2>&1
  else
    grep -qE "\"$1\"[[:space:]]*:" package.json
  fi
}

# --- the audio fence -------------------------------------------------------
# Fails closed. Never let this be the quiet line in the file.
fence() {
  blue "audio fence ($FENCED_DIR is off-limits)"
  local violated=0

  if ! git rev-parse --git-dir >/dev/null 2>&1; then
    if [[ ! -d "$FENCED_DIR" ]]; then
      skp "not a git repo and no audio core present yet (pre-bootstrap)"
      SKIPPED=$((SKIPPED + 1))
      return
    fi
    bad "not a git repository — cannot prove the audio core is untouched"
    printf '     The fence refuses to pass on faith. Initialise git first.\n'
    FAIL=1
    return
  fi

  # 1. Working tree: uncommitted edits and untracked files. -uall is required,
  #    otherwise git collapses an untracked directory to "src-tauri/" and the
  #    pathspec match is lost.
  local dirty
  dirty="$(git status --porcelain -uall -- "$FENCED_DIR" 2>/dev/null)"
  if [[ -n "$dirty" ]]; then
    bad "uncommitted changes under $FENCED_DIR"
    printf '%s\n' "$dirty" | sed 's/^/     /'
    violated=1
  fi

  # 2. Commits on this branch, relative to the base.
  if ! git rev-parse --verify --quiet HEAD >/dev/null; then
    : # no commits yet; the working-tree check above is the whole story
  elif git rev-parse --verify --quiet "$BASE" >/dev/null; then
    local committed
    committed="$(git diff --name-only "$BASE...HEAD" -- "$FENCED_DIR" 2>/dev/null)"
    if [[ -n "$committed" ]]; then
      bad "this branch commits changes under $FENCED_DIR"
      printf '%s\n' "$committed" | sed 's/^/     /'
      violated=1
    fi
  else
    bad "base branch '$BASE' does not resolve — cannot check committed changes"
    printf '     Create it, or set PERIPHERAL_BASE_BRANCH. The fence will not\n'
    printf '     pass without a base to compare against.\n'
    violated=1
  fi

  if (( violated )); then
    red "   That directory is a working black box. Revert and escalate to Ranjiv."
    FAIL=1
  else
    ok
  fi
}

# --- changed Rust files, for scoped formatting -----------------------------
changed_rs() {
  {
    if git rev-parse --verify --quiet HEAD >/dev/null 2>&1 \
       && git rev-parse --verify --quiet "$BASE" >/dev/null 2>&1; then
      git diff --name-only --diff-filter=ACMR "$BASE...HEAD" -- '*.rs' 2>/dev/null
    fi
    git diff --name-only --diff-filter=ACMR -- '*.rs' 2>/dev/null
    git ls-files --others --exclude-standard -- '*.rs' 2>/dev/null
  } | grep -v "^$FENCED_DIR/" | sort -u | while read -r f; do
    [[ -n "$f" && -f "$f" ]] && printf '%s\n' "$f"
  done
}

fmt_changed() {
  local files edition
  files="$(changed_rs)"
  [[ -n "$files" ]] || return 0
  edition="$(sed -n 's/^edition[[:space:]]*=[[:space:]]*"\([0-9]*\)".*/\1/p' \
             src-tauri/Cargo.toml 2>/dev/null | head -1)"
  # skip_children=true is load-bearing, not a nicety: rustfmt follows `mod`
  # declarations, so checking lib.rs would recurse into the fenced
  # src-tauri/src/speaker/** and report diffs in code nobody is allowed to fix.
  # Without it, every branch that touches lib.rs fails fmt forever. Verified
  # that it still catches real misformatting in the named file.
  # shellcheck disable=SC2086
  printf '%s\n' "$files" \
    | xargs rustfmt --check --edition "${edition:-2021}" --config skip_children=true
}

# ===========================================================================
if [[ $MODE == baseline ]]; then
  blue "recording inherited breakage as the baseline"
  printf '    Run this ONCE, on the untouched upstream tree, at the end of\n'
  printf '    Track 0 — not after you have started changing things.\n\n'
elif [[ ! -f "$BASELINE_STATE" ]]; then
  printf '\033[1;33m!!\033[0m No baseline recorded yet (%s missing).\n' "$BASELINE_STATE"
  printf '   Upstream does not pass clippy and ships no tests, so every step\n'
  printf '   below will block until you record what was already broken:\n\n'
  printf '     ./scripts/verify.sh --baseline\n\n'
fi

# --- frontend --------------------------------------------------------------
if ! have bun; then
  skip_step "typecheck"      "bun not installed"
  skip_step "frontend tests" "bun not installed"
elif [[ ! -f package.json ]]; then
  skip_step "typecheck"      "no package.json yet — bootstrap has not run"
  skip_step "frontend tests" "no package.json yet — bootstrap has not run"
else
  step ts_typecheck "typecheck" bun run tsc --noEmit
  if pkg_script test; then
    step ts_tests "frontend tests" bun run test --run
  else
    skip_step "frontend tests" "package.json defines no 'test' script"
  fi
fi

# --- rust ------------------------------------------------------------------
if ! have_rust; then
  if [[ -f src-tauri/Cargo.toml ]]; then
    # Fail closed, like the fence. A Tauri crate is present and we cannot
    # compile it: skipping three steps would report a green gate for a track
    # whose Rust never built.
    blue "rust toolchain"
    bad "src-tauri/Cargo.toml exists but cargo is not on PATH"
    printf '     Refusing to skip clippy, tests and fmt on a crate that is\n'
    printf '     right there. Install the toolchain or add ~/.cargo/bin to\n'
    printf '     PATH, then re-run.\n'
    FAIL=1
  else
    skip_step "rust fmt"    "no src-tauri/Cargo.toml"
    skip_step "rust clippy" "no src-tauri/Cargo.toml"
    skip_step "rust tests"  "no src-tauri/Cargo.toml"
  fi
else
  # fmt is scoped to files this branch actually touched. Upstream's formatting
  # is not our problem; code we write is. No baseline needed — this is
  # deterministic and must always be clean.
  if [[ -n "$(changed_rs)" ]]; then
    step rs_fmt "rust fmt (changed files only)" fmt_changed
  else
    skip_step "rust fmt" "no Rust files changed on this branch"
  fi
  step rs_clippy "rust clippy" \
    cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
  step rs_tests "rust tests" cargo test --manifest-path src-tauri/Cargo.toml
fi

# --- the fence (always runs, even if steps above failed) -------------------
fence

# --- write or compare the baseline ----------------------------------------
if [[ $MODE == baseline ]]; then
  if (( FAIL )); then
    red $'\nfence failed — refusing to record a baseline from a tree that already'
    red 'violates the audio fence. Fix that first.'
    exit 1
  fi
  mkdir -p "$BASELINE_DIR"
  sort "$NEW_STATE" > "$BASELINE_STATE"
  {
    printf 'recorded-on\t%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf 'macos\t%s\n' "$(sw_vers -productVersion 2>/dev/null || echo n/a)"
    printf 'rustc\t%s\n' "$(rustc --version 2>/dev/null || echo n/a)"
    printf 'cargo-clippy\t%s\n' "$(cargo clippy --version 2>/dev/null || echo n/a)"
    printf 'bun\t%s\n' "$(bun --version 2>/dev/null || echo n/a)"
  } > "$BASELINE_TOOLS"
  printf '\n\033[1;32mbaseline recorded\033[0m → %s\n' "$BASELINE_STATE"
  sed 's/^/  /' "$BASELINE_STATE"
  printf '\nCommit this directory. Every worktree shares it.\n'
  exit 0
fi

# Toolchain drift makes an inherited-clippy baseline unreliable.
if [[ -f "$BASELINE_TOOLS" ]] && have rustc; then
  want="$(awk -F'\t' '$1=="rustc"{print $2}' "$BASELINE_TOOLS")"
  got="$(rustc --version 2>/dev/null)"
  if [[ -n "$want" && "$want" != "n/a" && "$want" != "$got" ]]; then
    printf '\n\033[1;33m!!\033[0m toolchain drift: baseline recorded on %s, running %s\n' "$want" "$got"
    printf '   Clippy output varies by version. Re-record with --baseline if\n'
    printf '   inherited counts look wrong.\n'
  fi
fi

# --- verdict ---------------------------------------------------------------
printf '\n'
(( SKIPPED ))   && printf '\033[1;90m%d step(s) skipped\033[0m\n' "$SKIPPED"
(( INHERITED )) && printf '\033[1;33m%d step(s) failing from inherited upstream code — not blocking.\033[0m\n' "$INHERITED"

if (( FAIL )); then
  red 'verify FAILED — not done.'
  exit 1
fi
printf '\033[1;32mverify passed\033[0m\n'

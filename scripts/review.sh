#!/usr/bin/env bash
# Run a cross-review round.
#   ./scripts/review.sh <track: a|b|c> <round: 1|2>
# Reviewer is chosen automatically to be the model that did NOT build the track.
#
# Round 1 reviews the whole change. Round 2 reviews only what changed SINCE
# round 1 — the protocol says the reviewer re-checks fixes, not the whole diff
# again. The round-1 tip is recorded in .review/<track>/1/reviewed-at.sha.
#
# Env:
#   PERIPHERAL_BASE_BRANCH   branch to diff against (default: main)
#                            (the old name ASIDE_BASE_BRANCH still works)
set -euo pipefail

TRACK="${1:?usage: review.sh <a|b|c> <round>}"
ROUND="${2:-1}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BASE="${PERIPHERAL_BASE_BRANCH:-${ASIDE_BASE_BRANCH:-main}}"
WT="$ROOT/../aside-track-$TRACK"
OUT="$ROOT/.review/$TRACK/$ROUND"

# Tracks A, C and D are built by Claude → reviewed by Codex.
# Track B is built by Codex → reviewed by Claude.
case "$TRACK" in
  a|c|d) REVIEWER=codex  ;;
  b)     REVIEWER=claude ;;
  *)     echo "unknown track: $TRACK" >&2; exit 1 ;;
esac

[[ "$ROUND" =~ ^[12]$ ]] || {
  echo "round must be 1 or 2. A third round means the disagreement is about" >&2
  echo "design, not correctness — escalate to Ranjiv instead." >&2; exit 1; }

[[ -d "$WT" ]] || { echo "worktree missing: $WT" >&2; exit 1; }
git -C "$WT" rev-parse --verify --quiet "$BASE" >/dev/null || {
  echo "base branch '$BASE' does not resolve in $WT" >&2
  echo "set PERIPHERAL_BASE_BRANCH if your base is named differently" >&2; exit 1; }

mkdir -p "$OUT" "$WT/tests/review"

HEAD_SHA="$(git -C "$WT" rev-parse HEAD)"

# --- capture the diff under review ----------------------------------------
echo "==> capturing diff for track $TRACK round $ROUND"
git -C "$WT" diff "$BASE...HEAD" > "$OUT/cumulative.patch"

SCOPE_NOTE=""
if [[ "$ROUND" == "1" ]]; then
  cp "$OUT/cumulative.patch" "$OUT/diff.patch"
  SCOPE_NOTE="This is the full change: everything on this branch since $BASE."
else
  PREV_SHA_FILE="$ROOT/.review/$TRACK/$((ROUND - 1))/reviewed-at.sha"
  if [[ -f "$PREV_SHA_FILE" ]]; then
    PREV_SHA="$(cat "$PREV_SHA_FILE")"
    git -C "$WT" diff "$PREV_SHA..HEAD" > "$OUT/diff.patch"
    SCOPE_NOTE="This is ONLY what changed since round $((ROUND - 1)) (${PREV_SHA:0:8}..${HEAD_SHA:0:8}) —
the builder's response to your previous findings. Re-check those fixes.
Do not re-litigate the rest of the diff; the full change is at
$OUT/cumulative.patch for context only.

Watch specifically for test theatre: a 'fix' that weakens or deletes your
round-1 test rather than satisfying it. That is a BLOCKER regardless of the
original severity."
  else
    echo "!! no reviewed-at.sha from round $((ROUND - 1)) — falling back to the full diff" >&2
    cp "$OUT/cumulative.patch" "$OUT/diff.patch"
    SCOPE_NOTE="No round-$((ROUND - 1)) marker was found, so this is the full diff."
  fi
fi

[[ -s "$OUT/diff.patch" ]] || { echo "empty diff — nothing to review" >&2; exit 1; }
printf '%s\n' "$HEAD_SHA" > "$OUT/reviewed-at.sha"

echo "==> reviewer: $REVIEWER  ($(wc -l < "$OUT/diff.patch") diff lines)"

PROMPT="$(cat "$ROOT/prompts/90-review.md")

---

Track under review: $TRACK, round $ROUND.
The diff to review is at $OUT/diff.patch.
The working tree is $WT.
Write any failing tests to $WT/tests/review/.

$SCOPE_NOTE

Set \"track\": \"$TRACK\" and \"round\": $ROUND in your output."

if [[ "$REVIEWER" == codex ]]; then
  (cd "$WT" && codex exec \
      -m gpt-5.6-sol \
      --sandbox workspace-write \
      --output-schema "$ROOT/schemas/findings.schema.json" \
      -o "$OUT/findings.json" \
      "$PROMPT")
else
  # Claude has no --output-schema; the prompt carries the contract instead.
  (cd "$WT" && claude --model fable -p "$PROMPT

Emit ONLY JSON conforming to $ROOT/schemas/findings.schema.json. No prose,
no markdown fences." \
      > "$OUT/findings.json")
fi

# --- report ----------------------------------------------------------------
echo "==> findings written to $OUT/findings.json"

if command -v jq >/dev/null; then
  if ! jq empty "$OUT/findings.json" 2>/dev/null; then
    echo "!! findings.json is not valid JSON — the reviewer emitted prose." >&2
    echo "   Inspect it before feeding anything back to the builder." >&2
    head -20 "$OUT/findings.json" >&2
    exit 1
  fi
  # The conditional half of the evidence rule. The schema cannot express this
  # without if/then, which is not reliably supported by constrained-decoding
  # backends, so it is checked here instead.
  BAD="$(jq -r '
    .findings[]
    | select(
        (.evidence_type == "failing-test"       and (.failing_test_path // "") == "")
        or (.evidence_type == "file-line-scenario" and (.line // 0) == 0)
      )
    | "  \(.id): evidence_type=\(.evidence_type) but " +
      (if .evidence_type == "failing-test"
       then "no failing_test_path"
       else "no line" end)
  ' "$OUT/findings.json")"
  if [[ -n "$BAD" ]]; then
    echo "!! findings violating the evidence rule (docs/04-protocol.md rule 1):" >&2
    printf '%s\n' "$BAD" >&2
    echo "   These are not findings. Send them back, or drop them to observations." >&2
  fi

  # Scope discipline: a finding must trace to a line the author changed.
  OFF="$(jq -r '.findings[] | select(.traces_to_changed_line == false)
                | "  \(.id) (\(.file)) — pre-existing, belongs in docs/05-decisions.md"' \
         "$OUT/findings.json")"
  if [[ -n "$OFF" ]]; then
    echo "!! findings that do not trace to a changed line (scope creep):" >&2
    printf '%s\n' "$OFF" >&2
  fi

  jq -r '
    if (.findings | length) == 0 then "  no findings — clean round"
    else (.findings[]
          | "  [\(.severity)] \(.id) \(.file)\(if .line then ":\(.line)" else "" end) — \(.summary)")
    end' "$OUT/findings.json"
  BLOCKERS="$(jq '[.findings[] | select(.severity=="BLOCKER" or .severity=="MAJOR")] | length' "$OUT/findings.json")"
  echo
  echo "==> $BLOCKERS blocking finding(s). Round $ROUND of 2."
  if [[ "$ROUND" == "2" && "$BLOCKERS" -gt 0 ]]; then
    echo "    Anything still disputed after this goes to prompts/91-adjudicate.md."
  fi
else
  cat "$OUT/findings.json"
fi

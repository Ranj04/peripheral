# The two-model build protocol

Aside is built by two models working in parallel and reviewing each other.
This document is the contract. Both `CLAUDE.md` and `AGENTS.md` point here.

## Cast

| Role | Model | Runs as |
|---|---|---|
| **Orchestrator** | Claude Opus 5 | Your interactive Claude Code session |
| **Builder / Reviewer A** | Claude Fable 5 | `claude --model fable` (subagent or separate terminal) |
| **Builder / Reviewer B** | Codex gpt-5.6-sol | `codex exec -m gpt-5.6-sol` |

The orchestrator never writes implementation code. It assigns work, runs the
adjudication step, and is the only party that talks to Ranjiv.

## Track ownership

Roles alternate so that **each model is reviewed by the other on some track**.
A model never reviews its own work.

This table is **authoritative**. It must list every path a track's own prompt
tells it to edit — hard rule 3 forbids editing anything outside it, so a path
the prompt requires but the table omits makes the task unexecutable. If you
find a gap, that is an escalation, not a licence to edit anyway.

| Track | Builder | Reviewer | Owns outright | May extend (additive only) |
|---|---|---|---|---|
| **A — Archive search** | Claude (Fable 5) | Codex | `src/features/archive/**`, `src-tauri/src/db/**`, `src/pages/chats/**` | `src-tauri/src/lib.rs` (ADR-010) |
| **B — Research lookup** | Codex | Claude (Fable 5) | `src/features/research/**`, `src/lib/tools/**` | `src/config/ai-providers.constants.ts`, `src/hooks/use*Completion.ts` |
| **C — Hardening** | Claude (Fable 5) | Codex | `src-tauri/src/keychain.rs`, `src/lib/storage/**`, `src-tauri/src/capture.rs`, `src-tauri/src/api.rs` | `src/config/stt.constants.ts`, `src-tauri/tauri.conf.json`, `src-tauri/info.plist`, `src-tauri/src/lib.rs` (ADR-010), `src-tauri/src/activate.rs` — the three `secure_storage_*` commands only (ADR-009), `src/contexts/app.context.tsx` — one `SECURE_PERSIST_FAILED_EVENT` listener only (ADR-018) |
| **D — Distribution** | Claude (Fable 5) | Codex | `src-tauri/tauri.conf.json`, `src-tauri/info.plist`, `README.md`, `src-tauri/icons/**` | `package.json` and `src-tauri/Cargo.toml` (identity fields only), plus the rename sweep across `src/**` and `src-tauri/src/**` — **strings and identifiers only, no behaviour** (ADR-017) |

**Owns outright** — the track may create, rewrite, or delete freely.

**May extend (additive only)** — a shared file the track needs but does not
own. Add to it; do not restructure it, reformat it, or change behaviour other
tracks depend on. B extends the provider registry (`ai-providers.constants.ts`)
with tool definitions; C changes streaming flags in `stt.constants.ts`. These
are different files, so A, B and C do not collide.

Every track additionally owns `tests/**` for tests it writes, and may append to
`docs/05-decisions.md`. **No track may touch `src-tauri/src/speaker/**` —
`verify.sh` enforces this and fails closed.**

`src-tauri/src/lib.rs` is the app's command-registration file and **both A and
C need it** (ADR-010). Additive only: a `mod` declaration and entries in
`generate_handler![]`. Do not reorder or restructure it — the other track is
appending to the same list in a parallel worktree. The one sanctioned deletion
is C5 removing the PostHog registration, and only once ADR-002 is decided.

Track D is the one track that may edit strings across paths other tracks own.
That is only safe because it runs on a **quiesced tree** — after A, B and C are
merged and before anything new starts (ADR-017). It renames; it does not change
behaviour. Track C's **C4** is transferred to D, since it edits the same two
config files.

`src-tauri/Cargo.toml` is shared build config, orchestrator-owned on the same
grounds as `package.json` (ADR-006). `keyring = "4"` is already added for C1;
anything further is an escalation.

The test harness itself — `package.json`, `bun.lock`, `vitest.config.ts` — is
**orchestrator-owned shared infrastructure** (ADR-006), not track work. Vitest
is already installed and `bun run test` already runs; write tests into
`tests/**` or beside the source and they will be picked up. Needing anything
more from those three files (a `jsdom` environment, a new dependency) is an
escalation, not a licence to edit them — three tracks editing `package.json` in
parallel worktrees is a guaranteed conflict.

Each track runs in its own git worktree on its own branch:

```bash
git worktree add ../aside-track-a -b track/a-archive
git worktree add ../aside-track-b -b track/b-research
git worktree add ../aside-track-c -b track/c-hardening
```

Parallel agents editing one working tree will corrupt each other's edits.
Worktrees are not optional.

---

## The loop

```
  ROUND 1   builder implements + writes own tests    → verify.sh green
            reviewer reads diff, writes adversarial  → findings.json
                     tests, emits findings
  ROUND 2   builder responds to each finding:        → response.json
                     FIXED | REBUTTED | ACCEPTED-DEFERRED
            reviewer re-checks fixes only            → verdicts
  ---- if anything is still DISPUTED ----
  ADJUDICATE  orchestrator (Opus 5) reads both       → decision + rationale
              positions, decides or escalates
```

**Two rounds maximum.** A third round is a signal that the disagreement is
about design, not correctness — escalate to Ranjiv instead of looping.

---

## Rule 1 — Evidence or it isn't a finding

A finding is actionable only if the reviewer can produce **one of**:

- a **failing test** committed to `tests/review/` that passes once fixed, or
- a specific `file:line` plus a **concrete failure scenario**: inputs or state
  → the wrong output or crash that results.

Not findings: "this could be cleaner", "consider extracting a helper",
"might be a performance concern", "unusual pattern". Those go in
`docs/05-decisions.md` as observations, and nobody is obliged to act.

This single rule is what keeps cross-review from degenerating into two models
politely rewriting each other forever.

## Rule 2 — Reviewers do not edit

The reviewer writes tests and findings. The **builder** fixes their own code.
A reviewer that edits implementation code creates work nobody reviewed.

## Rule 3 — Severity governs what blocks

| Severity | Meaning | Blocks merge? |
|---|---|---|
| `BLOCKER` | Data loss, credential exposure, crash on a normal path, silent wrong answer | Yes |
| `MAJOR` | Wrong behaviour on a plausible path, missing error handling on a fallible call, resource leak | Yes |
| `MINOR` | Cosmetic, naming, non-load-bearing duplication | No — logged only |

Reviewers over-report severity by default. The adjudication step corrects it.

## Rule 4 — No mush merges

When builder and reviewer propose different solutions, the orchestrator picks
**one**. Implementing both "to be safe" produces layered defensive code that
nobody understands and neither model actually endorsed. If the two solutions
are genuinely both needed, that's two findings, not one compromise.

## Rule 5 — Named failure modes to watch for

The orchestrator explicitly checks for these in adjudication:

- **Sycophantic collapse** — reviewer withdraws a correct finding as soon as
  the builder pushes back. Check: did the rebuttal contain evidence, or just
  confidence? If just confidence, reinstate the finding.
- **Scope creep by review** — reviewer demands refactors unrelated to the diff.
  Check: does the finding trace to a line the builder actually changed?
- **Test theatre** — builder "fixes" by weakening or deleting the reviewer's
  test. Check: does the reviewer's test still assert the original behaviour?
- **Confident fabrication** — a finding citing an API, config key, or crate
  feature that does not exist. Check: does the cited symbol appear in the repo
  or in real upstream docs?

---

## Artifacts

Every round writes to `.review/<track>/<round>/`:

```
.review/a/1/diff.patch          the change under review THIS round
.review/a/1/cumulative.patch    the whole branch vs main, for context
.review/a/1/reviewed-at.sha     tip reviewed — round 2 diffs forward from here
.review/a/1/findings.json       reviewer output — see schemas/findings.schema.json
.review/a/1/response.json       builder's per-finding response
.review/a/1/decision.md         orchestrator's adjudication (only if disputed)
```

In round 1 `diff.patch` is the full change. In round 2 it is **only what
changed since round 1** — the builder's response to the findings. That is
deliberate: the reviewer re-checks fixes, and does not get a second bite at
parts of the diff it already passed.

`.review/` is gitignored. Anything worth keeping is promoted to
`docs/05-decisions.md` as an ADR.

---

## Invocation

**Builder — Claude:**
```bash
cd ../aside-track-a
claude --model fable -p "$(cat ../peripheral.ai/prompts/01-track-a-archive.md)"
```

**Reviewer — Codex:**
```bash
cd ../aside-track-a
git diff main...HEAD > ../peripheral.ai/.review/a/1/diff.patch
codex exec -m gpt-5.6-sol \
  --sandbox workspace-write \
  --output-schema ../peripheral.ai/schemas/findings.schema.json \
  -o ../peripheral.ai/.review/a/1/findings.json \
  "$(cat ../peripheral.ai/prompts/90-review.md)"
```

**Builder — Codex:**
```bash
cd ../aside-track-b
codex exec -m gpt-5.6-sol --sandbox workspace-write \
  "$(cat ../peripheral.ai/prompts/02-track-b-research.md)"
```

**Reviewer — Claude:**
```bash
cd ../aside-track-b
claude --model fable -p "$(cat ../peripheral.ai/prompts/90-review.md)"
```

`scripts/review.sh` wraps the reviewer invocations so you don't type these.

---

## Cost warning — read this once

In non-interactive mode (`claude -p`) and through the Agent SDK, **Claude Code
never shows the usage-credits consent prompt.** When a Fable 5 request would
bill usage credits, it bills them silently. An unattended cross-review loop can
therefore spend without ever asking.

Mitigations, in order of how much they matter:

1. **Cap rounds at two.** Already in this protocol. Enforce it.
2. **Run the first pass of any track interactively** before automating it, so
   you see the shape of the spend.
3. **Consider Sonnet for the reviewer role.** Reviewing a diff against an
   explicit evidence rule is a much smaller job than authoring the feature, and
   Fable's advantage — sustained multi-hour autonomous work — is largely wasted
   on it. Swap `--model fable` for `--model sonnet` in the reviewer invocation
   if cost outruns value.
4. Check `/cost` in the interactive session periodically.

Ranjiv specified Fable 5 for the Claude side; this protocol honours that for
the **builder** role and flags the reviewer role as the obvious place to
economise if you want to.

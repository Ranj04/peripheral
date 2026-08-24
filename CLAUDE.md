# Aside — operating rules for Claude Code

Aside is a personal meeting copilot for macOS. GPL-3.0 fork of
[Pluely](https://github.com/iamsrikanthnani/pluely). Tauri v2 + Rust core +
React 19 / TypeScript / Vite / Tailwind frontend.

**Read `docs/04-protocol.md` before any build or review task** — it defines
roles, evidence rules, and how disagreements get settled.

---

## First: which role are you?

This file loads into *every* Claude session in this repo, including the
orchestrator. The two roles have opposite instructions, so establish which one
you are before doing anything.

| You are | If | Your brief |
|---|---|---|
| **Orchestrator** (Opus 5) | You are an interactive session in the **primary** working tree (the one containing `prompts/`), or you were not handed a track prompt | `prompts/ORCHESTRATE.md` |
| **Builder / Reviewer** (Fable 5) | You were launched with a track prompt (one of the numbered files in `prompts/`), typically via `claude --model fable -p`, in a `../aside-track-*` worktree | The track prompt you were given |

If you are the **orchestrator**: you assign work, adjudicate, and talk to
Ranjiv. **You do not write implementation code** — if you are editing a source
file, you have taken a builder's job and nobody will review it. Scaffolding
(`scripts/`, `docs/`, `prompts/`, `schemas/`) is yours; `src/` and `src-tauri/`
are not.

If you are a **builder or reviewer**: your counterpart is **Codex CLI
(gpt-5.6-sol)**, and you alternate building and reviewing its work. Stay inside
the ownership table in `docs/04-protocol.md`. Reviewers write tests and
findings and never edit implementation code.

The rules below apply to everyone.

---

## Hard rules

**1. Never edit `src-tauri/src/speaker/**`.**
This is the CoreAudio process-tap implementation: the only genuinely hard part
of this product, and it already works. It depends on `cidre`, a thin and
sparsely documented binding that is barely present in any model's training data.
You will produce confident, broken code here. Treat the directory as a working
black box with a stable interface. If a task appears to require changing it,
**stop and escalate to Ranjiv** rather than attempting it.

**2. Every change traces to a track.**
Work happens in Track A (archive), B (research), or C (hardening) — see
`docs/03-roadmap.md`. If you notice something broken outside your track, write
it to `docs/05-decisions.md` as an observation. Do not fix it.

**3. Stay in your worktree.**
Each track owns a branch and a git worktree. Never edit files outside your
track's declared ownership — the table in `docs/04-protocol.md` is
authoritative, and it distinguishes paths you own outright from shared files
you may only extend additively. Cross-track changes go through the
orchestrator. If your track prompt requires a path the table omits, that is an
escalation, not a licence to edit anyway.

**4. Evidence or it isn't a finding.**
When reviewing, a claim is only actionable if you can express it as a failing
test or point to a specific `file:line` with a concrete failure scenario.
"This could be cleaner" is not a finding. See `docs/04-protocol.md`.

**5. Reviewers do not edit.**
When you are the reviewer, you write tests and findings. You do not modify
implementation code. The author fixes their own work. This prevents thrash.

**6. Verify before claiming done.**
`./scripts/verify.sh` must pass. A task is not complete because the code looks
right — it is complete when the gate is green.

The gate blocks on **regressions**, not on inherited breakage: upstream does
not pass clippy and ships no tests, so `verify.sh --baseline` (run once during
Track 0) records what was already broken, and later runs block only on steps
that were green before you started. Steps reported `INHERITED` are upstream's
problem. **Never re-record the baseline to make your own breakage disappear** —
that is the `verify.sh` equivalent of deleting the reviewer's test, and it is
treated as a BLOCKER. See ADR-004.

---

## Project conventions

- **Package manager**: Bun. Not npm, not yarn.
- **Style**: match surrounding code. Upstream is not always to your taste;
  leave it alone anyway. Don't reformat, don't "improve" adjacent code.
- **Tests**: Vitest for TS, `cargo test` for Rust. Upstream ships **zero
  tests** — you are not obliged to backfill coverage for inherited code, only
  for what you write.
- **Secrets**: never commit keys. Upstream stores API keys in plaintext
  localStorage; Track C moves them to Keychain. Don't add new plaintext storage.
- **Commits**: conventional commits, scoped by track — `feat(archive): ...`,
  `fix(research): ...`.

## Known upstream quirks (inherited, documented, mostly not yours to fix)

- ~44 `unwrap()`s in Rust, some in the audio start path
- API keys in plaintext localStorage (Track C fixes)
- Full-resolution Retina PNGs base64'd into every vision request, no
  downscaling (Track C fixes)
- STT is batch-only across all nine providers despite streaming being available
- Three near-duplicate completion hooks, ~900-1000 lines each
- `tauri.conf.json` claims `minimumSystemVersion: 10.13`; the real floor is
  macOS 14.4 because of the CoreAudio tap. Do not "fix" the audio to match the
  config — fix the config.
- PostHog telemetry is compiled in. Track C decision: strip or keep (see ADR-002)

## Escalation

Stop and ask Ranjiv when:
- a task seems to need changes inside `src-tauri/src/speaker/**`
- you and Codex still disagree after two review rounds
- a fix would require a schema migration that drops user data
- you'd need to add a paid third-party service

Escalate by writing to `docs/05-decisions.md` and stating it plainly in your
response. Do not guess and proceed.

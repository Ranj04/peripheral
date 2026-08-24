# Aside — operating rules for Codex

Aside is a personal meeting copilot for macOS. GPL-3.0 fork of
[Pluely](https://github.com/iamsrikanthnani/pluely). Tauri v2 + Rust core +
React 19 / TypeScript / Vite / Tailwind frontend.

Your counterpart on this project is **Claude Code (Fable 5)**. You will
alternate between building and reviewing its work. **Read `docs/04-protocol.md`
before any build or review task** — it defines roles, evidence rules, and how
disagreements get settled.

---

## Hard rules

**1. Never edit `src-tauri/src/speaker/**`.**
This is the CoreAudio process-tap implementation: the only genuinely hard part
of this product, and it already works. It depends on `cidre`, a thin and
sparsely documented binding that is barely present in any model's training data.
Confident wrong code is the expected failure mode here. Treat the directory as a
working black box with a stable interface. If a task appears to require changing
it, **stop and escalate to Ranjiv** rather than attempting it.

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
Style preferences and speculative refactors are not findings. When emitting
findings, conform to `schemas/findings.schema.json` — use `--output-schema`.

**5. Reviewers do not edit.**
When you are the reviewer, you write tests and findings. You do not modify
implementation code. The author fixes their own work.

**6. Verify before claiming done.**
`./scripts/verify.sh` must pass. Green gate, not plausible-looking code.

The gate blocks on **regressions**, not inherited breakage. Upstream does not
pass clippy and ships no tests, so `verify.sh --baseline` (run once in Track 0)
records what was already broken and later runs block only on steps that were
green before you started. Steps reported `INHERITED` are upstream's problem.
**Never re-record the baseline to bury your own breakage** — that is treated as
a BLOCKER, same as deleting a reviewer's test. See ADR-004.

---

## Project conventions

- **Package manager**: Bun. Not npm, not yarn.
- **Style**: match surrounding code. Don't reformat or improve adjacent code.
- **Tests**: Vitest for TS, `cargo test` for Rust. Upstream ships zero tests —
  backfill only what you write, not inherited code.
- **Secrets**: never commit keys, never add plaintext credential storage.
- **Commits**: conventional commits scoped by track — `feat(archive): ...`.
- **Sandbox**: run with `--sandbox workspace-write`. Do not request
  `danger-full-access` on this project.

## Known upstream quirks (inherited, documented, mostly not yours to fix)

- ~44 `unwrap()`s in Rust, some in the audio start path
- API keys in plaintext localStorage (Track C fixes)
- Full-resolution Retina PNGs base64'd into every vision request (Track C fixes)
- STT is batch-only across all nine providers
- Three near-duplicate completion hooks, ~900-1000 lines each
- `tauri.conf.json` claims `minimumSystemVersion: 10.13`; the real floor is
  macOS 14.4. Fix the config, never the audio.
- PostHog telemetry compiled in — see ADR-002

## Escalation

Stop and ask Ranjiv when:
- a task seems to need changes inside `src-tauri/src/speaker/**`
- you and Claude still disagree after two review rounds
- a fix would require a schema migration that drops user data
- you'd need to add a paid third-party service

Write the escalation to `docs/05-decisions.md` and state it plainly in your
final message. Do not guess and proceed.

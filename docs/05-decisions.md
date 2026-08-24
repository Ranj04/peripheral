# Decision log

Append-only. One entry per decision that would otherwise get re-litigated.
Agents append observations here rather than acting outside their track.

---

## ADR-001 — Fork Pluely rather than build from scratch or fork an alternative

**Date:** 2026-08-18 · **Status:** Accepted

**Context.** Six open-source Cluely alternatives were assessed at source level
(`docs/01-assessment.md`). The only hard problem in this category is capturing
the far end of a call on macOS.

**Decision.** Fork Pluely.

**Rationale.** Of six projects, two are mic-only on macOS despite marketing
otherwise (disqualified — a copilot that can't hear the other person isn't one).
Two more work only via a prebuilt, sourceless Swift binary of unverifiable
provenance, unsigned, requiring system-audio entitlements — rejected on
supply-chain grounds. Natively is the most complete but is **not open source**
despite its framing: personal use only, no forking, IP assignment, payment-provider
DRM compiled in. Pluely is the only candidate with a readable, source-included,
GPL-3.0 CoreAudio tap.

**Consequences.** GPL-3.0 obligations on distribution. macOS 14.4 floor. Solo
upstream maintainer — expect to carry our own patches. Inherits zero tests.

---

## ADR-002 — PostHog telemetry: keep or strip

**Date:** 2026-08-18 · **Status:** OPEN — decide during Track C

Upstream compiles PostHog telemetry into `lib.rs:52` despite "no trace"
marketing. For a personal tool capturing meeting audio, phoning home is at odds
with the point. Options: strip entirely, or gate behind an off-by-default flag.
Recommend strip — there's no one to send analytics to.

---

## ADR-003 — Name

**Date:** 2026-08-18 · **Status:** Provisional

"Aside" — the theatrical aside: a line delivered to you that others on stage
don't hear. Describes the mechanic honestly, carries no cheating connotation,
short binary name. Checked clear in this product space; `Marginalia` and `Mnemo`
were ruled out as taken.

Provisional because Ranjiv hasn't confirmed. Rename cost is four lines — see
README.

---

## ADR-004 — `verify.sh` blocks on regressions, not on inherited breakage

**Date:** 2026-08-18 · **Status:** Accepted

**Context.** Hard rule 6 says a task is done when `./scripts/verify.sh` is
green. But the gate runs `cargo clippy -- -D warnings`, `cargo fmt --check` and
`bun run test` against upstream Pluely, which per `docs/01-assessment.md` has
**no tests, no CI, and ~44 `unwrap()`s**. The overwhelmingly likely day-one
outcome was a red gate for entirely inherited reasons. A gate that cannot go
green on day one does not get fixed — it gets ignored, and then hard rule 6
means nothing.

**Decision.** The gate blocks on **regressions**, not on absolute cleanliness.

- `./scripts/verify.sh --baseline`, run once on the untouched tree at the end
  of Track 0, records PASS/FAIL per step into `.verify-baseline/state`.
- Later runs report a step that was already failing as `INHERITED` — loudly,
  with output, but non-blocking.
- A step that was **green at baseline and is now red** is a hard failure.
- A step with **no baseline entry** is a hard failure. Fail closed.
- `.verify-baseline/` is **committed**, not ignored, so every worktree and both
  models share one notion of "already broken".

`cargo fmt` is exempt from all of this: it is scoped to the Rust files the
branch actually changed, so upstream's formatting is never our problem and our
own code must always be clean.

**Consequences.**

- Re-recording the baseline would silently launder a regression into
  "inherited". This is the `verify.sh` equivalent of deleting the reviewer's
  test, and is called out in both `CLAUDE.md` and `AGENTS.md` as a BLOCKER.
  Baseline changes should appear in a diff and get reviewed like anything else.
- Granularity is per-step, not per-warning. If clippy was failing at baseline
  and a track adds *new* clippy warnings to an already-red step, the gate will
  not catch it. Stated plainly rather than papered over: the honest fix is to
  drive the inherited failures to zero and re-baseline, after which every step
  is PASS and the gate becomes absolute. Until then, reviewers should read
  clippy output rather than trusting the step's colour.
- The baseline is toolchain-sensitive (clippy output varies by rustc version).
  `.verify-baseline/toolchain` records the versions and the gate warns on drift.

---

## ADR-005 — Track ownership table is authoritative and must cover the prompts

**Date:** 2026-08-18 · **Status:** Accepted

**Context.** The ownership table in `docs/04-protocol.md` and the per-track
prompts disagreed. Track C's prompt requires editing `src/config/stt.constants.ts`
(C3), `src-tauri/tauri.conf.json` and `src-tauri/info.plist` (C4); none were
listed as owned. Under hard rule 3 — never edit outside declared ownership —
**C3 and C4 were literally unexecutable**. Track A (`src/pages/chats/**`) and
Track B (the provider registry and completion hooks) had the same gap.

**Decision.** The table is authoritative and now carries two columns: **owns
outright** (create, rewrite, delete freely) and **may extend, additive only**
(shared files a track needs but must not restructure). The prompts were the
correct account of the work, so the table widened to match them.

**Consequences.** A track prompt requiring a path the table omits is an
escalation, not a licence to proceed — stated in both agent files. Whenever a
prompt changes, the table must be re-checked. B extends
`ai-providers.constants.ts` while C extends `stt.constants.ts`; different files,
so no collision.

---

## Observations

*Agents: append findings outside your track here. Do not fix them.*

**OBS-001 — inherited clippy debt is 6 trivial lints, not broken code.**
*2026-08-24, orchestrator.* The Track 0 baseline records `rs_clippy` as FAIL.
Read carefully before inferring anything from that: the crate **compiles
cleanly** (`rs_tests` PASS, `ts_typecheck` PASS). The failure is 6 clippy lints
promoted to errors by `-D warnings`:

- `useless use of format!` ×2
- expression creates a reference immediately dereferenced by the compiler
- `struct ChatRequest is never constructed` (dead code)
- `struct ChatResponse is never constructed` (dead code)
- explicit `.into_iter()` in a function argument accepting `IntoIterator`

None are correctness defects; all are cosmetic. Per ADR-004 the per-step
baseline cannot catch *new* clippy lints added to an already-red step, and the
stated fix is to drive inherited failures to zero and re-baseline. At 6 trivial
lints that is unusually cheap here — an hour of work would make the clippy gate
absolute for the rest of the project.

Not actioned: it belongs to no current track, and hard rule 2 forbids fixing it
outside one. If Ranjiv wants it, the natural home is a Track C item (C0) run
before A and B start, so every later track inherits an absolute gate.

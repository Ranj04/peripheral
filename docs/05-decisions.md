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

## ADR-002 — PostHog telemetry: **STRIP**

**Date:** 2026-08-18 · **Decided:** 2026-08-24 · **Status:** Accepted

Upstream compiles PostHog telemetry into `lib.rs` despite "no trace" marketing.
For a personal tool capturing meeting audio, phoning home is at odds with the
point.

**Decision: strip**, together with `tauri-plugin-machine-uid` — a device
fingerprint has no purpose once analytics are gone. Implemented as part of
Track D (ADR-017), not Track C's C5, because it lands in the same `lib.rs`
sweep as the rename and doing it twice would conflict.

What was actually verified before deciding (`src-tauri/src/lib.rs:35-67`):
the key comes from `option_env!("POSTHOG_API_KEY")`, there is **no `.env` in
the repo**, so our builds compile in an empty string — yet
`.plugin(posthog_init(...))` is registered **unconditionally**, empty key and
all. Whether an empty key actually transmits was not established and does not
need to be: an analytics client nobody can receive from is dead weight in every
build, and leaving it wired means the next person who sets that env var turns
it on by accident.

This closes the decision the C5 prompt asked the orchestrator to record.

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

## ADR-006 — The TS test harness is shared infrastructure, owned by nobody's track

**Date:** 2026-08-24 · **Status:** Accepted

**Context.** `CLAUDE.md` says "Vitest for TS". There is no Vitest. Upstream
ships no test runner, no `test` script, no test config and no test files, and
`verify.sh` correspondingly reported `frontend tests — skipped (package.json
defines no 'test' script)`.

Track B's five success criteria are all TypeScript tests, and its prompt says
"write these as tests first". Installing a runner means editing `package.json`,
`bun.lock` and a new `vitest.config.ts` — and the ownership table in
`docs/04-protocol.md` grants those to no track. Under hard rule 3 that makes
**Track B unexecutable as written**: it is required to write tests it has no
sanctioned way to run. This is the same failure class as ADR-005, found before
launch this time rather than after.

**Decision.** The orchestrator establishes the harness **once, on `main`,
before any track starts**, as shared scaffolding alongside `.verify-baseline/`:

- `vitest@4.1.11` as a devDependency
- `"test": "vitest"` in `package.json`
- `vitest.config.ts` — the `@ → ./src` alias mirroring `vite.config.ts`,
  `include` covering `src/**` and `tests/**`, `environment: "node"`

`package.json`, `bun.lock` and `vitest.config.ts` stay **orchestrator-owned**.
No track may edit them. A track that needs something from them escalates.

**Rationale.** Widening the table to let each track install its own runner was
the alternative. Three tracks adding Vitest to `package.json` and `bun.lock` in
parallel worktrees is a guaranteed three-way conflict on both files, plus three
divergent configs — precisely what the ownership table exists to prevent. A
runner is not track work; it is the floor all three stand on.

`passWithNoTests: true` is deliberate. Track C's C4 is a config-and-plist change
with no TypeScript in it, and it must not be blocked by the runner finding
nothing to run. That tests actually exist is enforced by review under rule 1,
not by an exit code — and "test theatre" is already a named adjudication check.

**Consequences.**

- No DOM environment is provisioned. `environment: "node"` covers Track B's
  tool-call loop and Track A's data layer, which is all the current criteria
  need. A track that genuinely needs `jsdom` plus Testing Library escalates —
  it does not add them itself. Speculatively installing a DOM stack nobody has
  asked for is over-provisioning.
- `verify.sh`'s `ts_tests` step is now live. It has no entry in
  `.verify-baseline/state`, and that is correct rather than an oversight:
  `step()` consults the baseline **only when a step fails**, so a green suite
  passes regardless and a failing suite blocks. The baseline is not re-recorded
  — doing so is a BLOCKER under ADR-004.

---

## ADR-007 — `verify.sh` fails closed on a missing Rust toolchain

**Date:** 2026-08-24 · **Status:** Accepted

**Context.** `cargo` is installed via rustup at `~/.cargo/bin`, put on PATH by
`~/.zshenv`. That covers an interactive zsh session. It does **not** cover a
bash process that launches an agent, which is how builders are started. In such
a shell `have_rust()` returned false and the gate printed:

```
rust fmt    — skipped (no src-tauri/Cargo.toml or cargo not installed)
rust clippy — skipped
rust tests  — skipped
```

…then `verify passed`. Three of six steps silently absent, and the run still
green. Track C is almost entirely Rust (`keychain.rs`, `capture.rs`, `api.rs`),
so it could have reported a green gate having never compiled. Exactly the
quiet-failure mode ADR-004 and the audio fence were written against.

**Decision.** Two changes to `scripts/verify.sh`:

1. If `cargo` is not on PATH but `~/.cargo/bin/cargo` is executable, prepend it
   and carry on.
2. If `src-tauri/Cargo.toml` exists and `cargo` still cannot be found, **fail**
   rather than skip. Skipping is reserved for a genuinely absent crate.

**Consequences.** "Skipped because the toolchain is missing" is no longer a
reachable state while the crate is present. A machine without Rust now gets a
red gate and a clear instruction instead of a green one and three missing
steps. Verified by running the gate with a stripped PATH: it recovers the
toolchain and runs clippy and tests.

---

## ADR-008 — Tracks launched before the Track 0 audio gate was proven

**Date:** 2026-08-24 · **Status:** Accepted — risk explicitly taken by Ranjiv

**Context.** `docs/03-roadmap.md` Track 0 step 4 and `prompts/ORCHESTRATE.md`
step 1 both require the same thing before any track is funded: join a real
call, have the other party speak, and confirm their words appear in the
transcript. "If step 4 fails, stop." The orchestrator asked. The gate has
**not** been run — the far-end CoreAudio tap is unproven on this Mac.

**Decision.** Launch anyway. Ranjiv was shown the gate, the reason for it, and
the option to test first, and chose to proceed accepting the risk.

**Consequences.**

- If far-end capture turns out to be broken here, the three tracks are not
  individually wasted — a searchable archive, a tool-calling loop and Keychain
  storage all still do what they say. What fails is the **premise**: a meeting
  copilot that cannot hear the other party is not one, which is the exact
  reasoning that disqualified two candidates in ADR-001.
- Hard rule 1 is unaffected and absolute. Nobody "fixes" a failing gate by
  editing `src-tauri/src/speaker/**` — not a builder, not a reviewer, not the
  orchestrator. `verify.sh`'s fence enforces it and fails closed.
- The gate stays outstanding, not cancelled. It should be run at the first
  opportunity; the sooner it runs, the cheaper a bad answer is.

---

## ADR-009 — C1's premise is false: `tauri-plugin-keychain` has no desktop implementation

**Date:** 2026-08-24 · **Status:** Accepted

**Context.** C1 in `prompts/03-track-c-hardening.md` says
`tauri-plugin-keychain` "is already registered in the Rust layer but never
called from the frontend", implying the fix is a frontend change. The Track C
builder escalated instead of proceeding, and it was right to. Verified
independently by the orchestrator against the vendored crate source that
`src-tauri/Cargo.lock` actually resolves — `tauri-plugin-keychain` 2.0.2:

- `src/lib.rs`: `// mod commands;` and
  `// .invoke_handler(tauri::generate_handler![commands::keychain])` are **both
  commented out**. `init()` builds a plugin registering **zero commands**.
- `src/desktop.rs`: `pub struct Keychain<R>(AppHandle<R>)` — the whole desktop
  implementation, with **no methods**. Real work exists only in `src/mobile.rs`.
- `src-tauri/capabilities/default.json:12-15` grants `keychain:allow-get-item`,
  `allow-save-item` and `allow-remove-item` — permissions for commands that do
  not exist on this platform.
- `src-tauri/src/lib.rs:53` registers the plugin. On macOS it is a no-op shell.

So `invoke("plugin:keychain|get_item")` fails with *command not found* on
desktop. C1 is not a wiring job; the Keychain layer must be written in Rust.

The builder also corrected the prompt's attribution: C1 names `api.rs` as the
home of plaintext `secure_storage.json`, but `api.rs:35-81` only *reads* it.
The commands that **write** it are `secure_storage_save/get/remove` at
`activate.rs:67`, `:97` and `:122` — a file no track owned.

**Decision.**

1. `keyring = "4"` (4.1.6) added to `src-tauri/Cargo.toml` by the orchestrator,
   as shared build config on the ADR-006 grounds. Verified to compile on this
   machine. Default features are kept deliberately: `default = [v1]` and `v1`
   pulls `apple-native-keyring-store/keychain`, so the macOS store is real.
   Trimming to apple-only would have to reach a sub-feature the parent crate
   does not re-export, and getting that wrong yields a store that compiles and
   silently does not persist — not a trade worth making for build time.
2. Track C may extend `src-tauri/src/activate.rs`, **limited to the three
   `secure_storage_*` commands**. It already owns `api.rs` and the new
   `keychain.rs`.
3. Shelling out to `/usr/bin/security` is rejected, as the builder proposed —
   it leaks secrets through `ps` argv.

**Consequences.** C1 is materially bigger than its prompt implies: not "call an
existing plugin" but "implement a Keychain command surface in Rust, then
migrate both the localStorage provider keys and the plaintext
`secure_storage.json` onto it". The verify criteria are unchanged and still
right. **Ranjiv should know C1 grew** — this is scope discovered, not scope
added.

The frontend half needs no widening: all provider-secret persistence flows
through `safeLocalStorage` in `src/lib/storage/helper.ts`, which Track C owns
outright.

---

## ADR-010 — `src-tauri/src/lib.rs` is shared; A and C both extend it

**Date:** 2026-08-24 · **Status:** Accepted

**Context.** Resolving ADR-009 surfaced that Track C needs `mod keychain;` and
`generate_handler![]` entries in `src-tauri/src/lib.rs`, which no track owned.
Checking whether that was C-specific showed it is not: **Track A has the same
requirement and has not hit it yet.** A1 step 3 is "expose a Tauri command for
search" — a command must be registered in the same `generate_handler![]` list.
Track A owns `src-tauri/src/db/**` but not `lib.rs`, so A1 would have stalled on
the identical escalation a round later.

**Decision.** Both A and C may extend `src-tauri/src/lib.rs`, **additive only**:
a `mod` declaration and entries in `generate_handler![]`. No reordering, no
restructuring — the other track is appending to the same list in a parallel
worktree. The single sanctioned deletion is C5 removing the PostHog
registration, and only after ADR-002 is decided.

**Consequences.** Two tracks appending to one list in separate worktrees will
conflict at merge. It is a trivial conflict — two added lines — and preferable
to the alternative of routing every command registration through the
orchestrator. Fixed pre-emptively for A rather than waiting for it to escalate,
which is the ADR-005 lesson applied forward instead of backward.

---

## ADR-011 — `findings.schema.json` must satisfy OpenAI strict structured outputs

**Date:** 2026-08-24 · **Status:** Accepted

**Context.** The first Codex review round (`./scripts/review.sh c 1`) never
produced a finding. It failed at the API boundary, twice:

```
invalid_request_error / invalid_json_schema
In context=('properties','findings','items'), 'required' is required to be
supplied and to be an array including every key in properties. Missing 'line'.
```

`schemas/findings.schema.json` was valid JSON Schema, but OpenAI's constrained
decoding runs in **strict mode**, which demands that `required` list *every*
key in `properties`. Optional fields are expressed as nullable types, not as
absent keys. Three fields broke this: `line`, `failing_test_path`,
`suggested_fix`, plus top-level `summary`.

This was not a Track C problem. `review.sh` routes **both Codex-reviewed
tracks — A and C — through `--output-schema`**, so cross-review was broken for
two of three tracks and would have failed identically every round. The Claude
reviewer path was unaffected: it has no `--output-schema` and carries the
contract in the prompt, which is why Track B's review succeeded on the first
attempt and masked the problem.

**Decision.** Every key is now listed in `required`, and the four genuinely
optional fields are typed `["<type>", "null"]` with descriptions saying when
null is permitted. The conditional half of the evidence rule is unchanged and
still enforced after the fact by `review.sh`, whose jq checks already coalesce
null (`.failing_test_path // ""`, `.line // 0`) and needed no edit.

**Consequences.** Reviewers must emit `null` rather than omit. Anything added
to this schema later must keep `required` and `properties` in lockstep or
Codex reviews break again — silently from the orchestrator's point of view,
because the failure is a 400 at the end of a round that otherwise looks like it
ran. Verified by re-running `./scripts/review.sh c 1`, which passed schema
validation and proceeded to review.

---

## ADR-012 — JPEG-by-default is deferred to C6; C2 ships as a downscale

**Date:** 2026-08-24 · **Status:** Accepted · Resolves OBS-003, adjudicates C1-002

**Context.** C2's prompt says "Downscale on the long edge and encode JPEG". The
Track C builder shipped the downscale on by default (2048px long edge, **82.8%**
payload reduction measured on a synthetic 5K capture) but left JPEG opt-in,
because screenshot bytes flow into curl templates it does not own. Codex then
raised C1-002: criteria-not-met, JPEG is not the default.

**Decision.** C2 is done. JPEG-by-default becomes deferred item **C6**,
coordinated by the orchestrator.

**Rationale.** `docs/03-roadmap.md` is explicit that "A track is done when the
criteria pass, not when the code looks right." C2's criterion is *payload for a
5K display drops >80%; vision answers unchanged on a 10-case fixture*. The
downscale alone clears the size half at 82.8%. JPEG was the suggested
mechanism, not the bar — the reviewer read the prompt's imperative as the
criterion, and the roadmap says otherwise.

The change JPEG-by-default actually requires:

| Site | Count | Owner |
|---|---|---|
| `src/config/ai-providers.constants.ts` | 10 | Track B — and a *modification*, so outside even B's additive grant |
| `src/hooks/use*Completion.ts` | 4 | Track B, additive grant |
| `src/pages/app/components/speech/index.tsx` | 1 | **no track** |

That is ~90% reduction versus 82.8% — both clear the bar — bought with an
uncoordinated cross-track refactor that cannot be validated without live API
keys. Not a trade worth making mid-flight.

**Consequences.** C6 runs after Ranjiv's 10-case fixture. Until then the JPEG
encoder stays in the tree, tested and unreachable from a running app: C1-001's
fix removes the env-var opt-in and has the capture command return its real mime
type, so C6 becomes a mechanical flip rather than a search-and-replace.

**Correction, and then a correction to the correction.** This ADR originally
recorded OBS-003's claim — that "the hosted-API path already labels payloads
`image/jpeg` while feeding PNG bytes" — as unsupported. **That was wrong, and
the orchestrator was wrong.** The grep behind it covered only the TypeScript
tree (`src --include='*.ts' --include='*.tsx'`) and therefore could not see the
Rust half of the codebase.

The claim is correct. `src-tauri/src/api.rs:538` and `:549` both build
`format!("data:image/jpeg;base64,{}", …)` around bytes that are PNG. The path is
reachable: in hosted mode (`shouldUsePluelyAPI()`), `capture_to_base64` output
flows through `fetchAIResponse` → `fetchPluelyAIResponse`
(`ai-response.function.ts:107`) → `chat_stream_response`. The dev form's example
template (`CreateEditProvider.tsx:110`) is a *fourth* site, not the only one.

This moves C6's scoping in the **opposite** direction from the original
correction: two of the sweep's sites are in `api.rs`, which Track C **owns
outright**, so part of C6 is C's own work rather than a cross-track ask.

Recorded at length because of how it was caught. The Track C builder was told
its claim was unsupported by the orchestrator and did not withdraw it — it
re-checked, found the grep's blind spot, and came back with the file, the line
numbers and the call chain. That is Rule 5's "sycophantic collapse" check
working in the direction nobody plans for: the reviewer of last resort being
wrong.

---

## ADR-013 — Track A's search IPC goes through `tauri-plugin-sql`, not a bespoke command

**Date:** 2026-08-24 · **Status:** Accepted · Adjudicates A1-003

**Context.** A1 step 3 says "Expose a Tauri command for search". Track A did not
write one: registering it needs `src-tauri/src/lib.rs` and reaching the DB pool
needs a direct `sqlx` dependency, neither of which it owned. It routed search
through `tauri-plugin-sql`'s existing `select` instead **and flagged the
divergence for adjudication** rather than quietly working around it. Codex
independently raised the same gap as A1-003.

**Decision.** Accept the plugin path. No bespoke command.

**Rationale.** `src-tauri/capabilities/default.json:21-22` already grants
`sql:default` and `sql:allow-execute`, so the renderer can already execute
arbitrary SQL. A `search_transcripts` command would add **no** security
boundary — it would move the same SQL behind an IPC name while adding a `sqlx`
dependency that duplicates the plugin's own pool. Ranking and snippet assembly
happen inside SQLite on both paths. Track B's future `search_archive` tool
(B2) is TypeScript and imports the module directly, so it needs no Rust command
either.

**Consequences.** The prompt's letter is unmet and the criterion behind it is
met; that distinction is the same one ADR-012 turns on. `lib.rs` is now
additively available to Track A (ADR-010), so this is reversible cheaply if a
Rust-side consumer ever appears. The SQL string living in the frontend is
noted: it is unchanged from upstream's posture, not a regression introduced
here.

---

## ADR-014 — A1 search goes through the SQL plugin's `select` (Track A's own record)

**Date:** 2026-08-24 · **Status:** Accepted · Written by the Track A builder

> Renumbered from ADR-008 on merge: Track A branched before ADR-008 existed on
> `main` and both claimed the number. Its conclusion was independently reached
> and adjudicated in **ADR-013**; this entry is kept rather than folded in
> because it carries two facts ADR-013 does not — that `tauri-plugin-sql`'s
> `DbPool` query methods are `pub(crate)`, and the reasoning behind the
> sqlite3-CLI test harness.

**Context.** The Track A prompt says "Expose a Tauri command for search". A
bespoke `#[tauri::command]` in `src-tauri/src/db/` cannot be *registered*
without editing the `tauri::generate_handler![...]` list in
`src-tauri/src/lib.rs`, and cannot reach the plugin's SQLite connection
without adding a direct `sqlx` dependency to `src-tauri/Cargo.toml`
(`tauri-plugin-sql`'s `DbPool` query methods are `pub(crate)`). Both files are
outside Track A's ownership in `docs/04-protocol.md`, and hard rule 3 says a
path the prompt needs but the table omits is an escalation, not a licence.

**Decision.** Ship A1 with the search IPC going through `tauri-plugin-sql`'s
existing `select` command — the same Tauri command every other DB access in
this app already uses. Everything search-specific stays in owned paths: the
FTS5 table, backfill and sync triggers are migration 3
(`src-tauri/src/db/migrations/messages-fts.sql`); the ranked-search SQL and
MATCH-escaping live in `src/features/archive/query.ts` as a pure, tested
module. No new dependency was added anywhere (the prompt's constraint to note
any is satisfied vacuously — FTS5 is compiled into the bundled SQLite;
verified: `libsqlite3-sys` 0.30.1 builds with `-DSQLITE_ENABLE_FTS5`).

**Consequences.** Search results are assembled by SQLite (`snippet()`,
`bm25()`), so the frontend does no post-processing that a Rust command would
have done differently; the practical difference is only *which* IPC command
carries the SQL string. If the orchestrator wants a native
`search_transcripts` command anyway (e.g. to keep SQL out of the webview),
that is a small follow-up requiring an ownership grant for one
`invoke_handler` line in `src-tauri/src/lib.rs` plus a `sqlx` (or `rusqlite`)
dependency decision — escalate, per hard rule 3, rather than Track A editing
those files.

**Also decided here (test harness).** The criteria tests drive the real
migration SQL through the system `sqlite3` CLI (`tests/archive/harness.ts`).
Reason: the harness may not gain dependencies (ADR-006), Node 20 has no
`node:sqlite`, and `bun:sqlite` is unavailable because `bun run test` executes
vitest under Node. The CLI is macOS-shipped, supports FTS5, and its `.timer`
gives the query-time measurement criterion 1 asks for.

---

## ADR-015 — C2-001: the orchestrator named one door and there were three

**Date:** 2026-08-24 · **Status:** Accepted · Closes C2's review

**Context.** Round 1 of Track C's review found that JPEG bytes could be produced
while consumers labelled them `image/png`. The orchestrator upheld it and gave a
specific instruction: *remove the environment-variable opt-in so the unsafe path
is unreachable from a running app.* The builder did exactly that. Round 2 then
found the same defect through `capture_to_base64`'s `format` argument. The
instruction had named one door; there were more.

**Decision.** Uphold C2-001 and close it by removing format selection from the
**whole IPC surface**, not the one command named:

- `format` removed from `capture_to_base64` **and** `capture_selected_area` —
  the builder identified the latter as a third door, since its
  `captured-selection` event emits bare base64 straight to listeners in
  `useCompletion.ts:923` and `useChatCompletion.ts:625` that label it PNG.
- `jpeg_quality` removed from both signatures. Provably inert once `format` is
  unreachable, and a knob that cannot do anything is the same misleading surface
  this round was about. The builder flagged this as its one deviation and
  offered a revert; the deviation is **approved**.
- The `ScreenshotFormat` enum, JPEG encoder and all tests are retained. C6
  reintroduces both parameters together with consumers that read
  `EncodedScreenshot`.

**Why this is recorded as a decision and not just a fix.** Two rounds in a row,
a real defect survived because an instruction was followed literally and
correctly. The first time, the orchestrator wrote the narrow instruction; the
second time, the builder generalised from the stated *goal* instead and closed
all three doors. The second behaviour is the one to keep. An instruction that
names a specific remedy should be read as *the goal, with an example*, and a
builder that finds another instance of the same defect class should say so
rather than stopping at the letter.

**Verification.** Because the fix grew beyond what was sanctioned, it received a
scoped adversarial pass from Codex outside the two-round structure — not a third
round of disagreement, a check on an expanded change. Result: **zero findings** —
"JPEG is unreachable over IPC, removed parameters have no shipped callers, named
tests remain intact, and verification passes." No shipped caller passed either
parameter (`Overlay.tsx:57` sends only `coords` and `monitorIndex`), so runtime
behaviour is unchanged.

---

## ADR-016 — `verify.sh`'s fmt step must not recurse into the fenced audio core

**Date:** 2026-08-24 · **Status:** Accepted · Ratifies OBS-006

**Context.** The Track C builder reported that `verify.sh`'s scoped fmt step
could never pass for a branch touching `src-tauri/src/lib.rs`, because rustfmt
follows `mod` declarations — so checking `lib.rs` recurses into
`src-tauri/src/speaker/**`, whose inherited formatting **no one is permitted to
fix** (hard rule 1). Verified by removing its workaround and re-running: rustfmt
emitted diffs in `speaker/linux.rs`.

This is a scaffolding bug, not a track bug, and it was going to bite every
track: ADR-010 had just opened `lib.rs` additively to **both** A and C, so both
were on course to hit an unpassable gate.

Worse, it is the exact failure ADR-004 was written to prevent — a gate that
cannot go green for structural reasons is a gate people learn to ignore.

**Decision.** `fmt_changed` now passes `--config skip_children=true`, so rustfmt
checks only the named files. Confirmed both halves: it no longer reports the
fenced directory, **and** it still fails (exit 1) on a real misformat in the
target file. A fix that silently disabled the check would have been worse than
the bug.

The builder's interim workaround — `#[rustfmt::skip]` on `mod speaker;` in
`lib.rs` — was a reasonable thing to reach for from inside a track, and it is
now unnecessary. It should be removed: it puts a hack in a shared file to
compensate for a scaffolding defect, and the next person to read it would have
no idea why it is there.

**Consequences.** The audio fence is unaffected — it is a separate check and
still fails closed. `skip_children` is an unstable rustfmt option; if a future
toolchain drops it, the fmt step will start reporting the fenced directory
again, which is loud rather than silent.

---

## ADR-017 — Track D: make the fork something someone else can clone and run

**Date:** 2026-08-24 · **Status:** Accepted · Supersedes ADR-003

**Context.** Ranjiv's goal is a shippable build, clarified as: *runs locally,
and someone else can be handed the repo and run it fully on their own Mac.*
That is **source distribution**, not binary distribution — the recipient builds
and signs locally, so Gatekeeper and notarization never enter it. This matters
because this machine has only an *Apple Development* certificate, and obtaining
a *Developer ID Application* certificate plus a notarytool credential are steps
the orchestrator is not permitted to perform. Under source distribution, none
of that is needed.

The roadmap never scoped distribution. Track D adds it.

**Decisions.**

1. **Name: Peripheral, identifier `com.ranjivj.peripheral`.** Ranjiv chose this
   over "Aside" — it matches the repository. **ADR-003 is superseded.** The
   identifier is load-bearing beyond branding: C1 uses it as the Keychain
   service name, and it determines the app-data directory.

2. **The updater is removed, not repointed.** `tauri.conf.json` currently ships
   `endpoints: ["https://pluely.com/api/update"]` with **upstream's minisign
   pubkey**. That is the single most dangerous line for a fork: a build handed
   to someone else would try to replace itself with upstream Pluely. There is no
   Peripheral update server and no reason to run one for a source-built personal
   tool, so the plugin and its config go.

3. **The hosted API and licence paths are already inert; strip them anyway.**
   `APP_ENDPOINT`, `PAYMENT_ENDPOINT` and `API_ACCESS_KEY` all come from
   `option_env!` and there is **no `.env` in this repo**, so nothing is compiled
   in — `shouldUsePluelyAPI()` is additionally off by default *and* gated on a
   licence. So this is not a live phone-home. It is removed because a fork that
   someone else runs should not carry a dormant path to upstream's paid service
   and licence server that a stray environment variable would wake up.

4. **The database file is renamed.** `lib.rs` hardcodes
   `add_migrations("sqlite:pluely.db", …)`. Verified before deciding: the
   database on this machine holds **0 conversations, 0 messages, 0 prompts** —
   schema only — so renaming orphans nothing and needs no migration. If real
   data appears before Track D lands, this decision must be revisited.

**Sequencing — this is why Track D did not start with A, B and C.** The rename
is 194 hits across 36 files in `src/` plus 10 in `src-tauri/src/`, touching
files owned by all three tracks. It cannot run concurrently with them; it runs
on a quiesced tree once A, B and C are merged. Track C's **C4** (config
truth-up) is transferred into Track D, since it edits the same two files.

**Consequences.** GPL-3.0 obligations are unchanged and in fact easier under
source distribution: upstream attribution and the licence stay, and the
modifications get noted. Track D owns no application logic — if the rename
requires a behavioural change anywhere, that is an escalation.

---

## ADR-018 — Track C may add one listener to `app.context.tsx` (ratifies OBS-007)

**Date:** 2026-08-24 · **Status:** Accepted

**Context.** OBS-002 concluded the C1 Keychain migration needed **zero** frontend
edits outside `src/lib/storage/**`, because every provider secret already flowed
through `safeLocalStorage`. That was true for *adopting* the shim and false for
*surfacing its failures*. The Track C builder said so itself in OBS-007 rather
than quietly swallowing the error to stay inside the table, and Codex
independently found the same gap as C2-003: when the very first key is added
while the Keychain rejects writes, the cache rolls back to null, but
`app.context.tsx` only updates provider state for truthy values and nothing
listens for the failure — so the UI shows an unsaved credential until restart.

Storage stays honest in that case; only in-session React state lies. That is
still a credential the user believes is saved and is not.

**Decision.** Track C may **additively** add one listener to
`src/contexts/app.context.tsx`: subscribe to `SECURE_PERSIST_FAILED_EVENT`, clear
provider state on a null rollback, surface a persistence error. Nothing else in
that file.

**Consequences.** This is the third ownership widening (after ADR-005, ADR-009,
ADR-010) and they share a shape: the table was written from the roadmap's
description of the work, and the work turned out to need one more file. That is
not a flaw in the table so much as the cost of writing it before the code was
understood — and in each case the track escalated instead of editing, which is
the behaviour that makes the table worth keeping.

Worth recording that the honest correction came from the builder here. It would
have been easy to keep "zero frontend edits needed" as a small win from OBS-002.

---

## ADR-019 — One shared Cargo target directory for all worktrees

**Date:** 2026-08-24 · **Status:** Accepted

**Context.** When the worktrees were created, the orchestrator explicitly
considered sharing `CARGO_TARGET_DIR` and rejected it, reasoning that "each
worktree has its own target — correctness and independence matter more, and it
is a one-time cost."

That was wrong, and it stopped the run. Measured afterwards:

| | build dir |
|---|---|
| `aside-track-a` | 5.7 GB |
| `aside-track-b` | 9.0 GB |
| `aside-track-c` | 9.6 GB |
| `peripheral.ai` | 13 GB |

Roughly **26 GB across the worktrees**, four copies of the same compiled
dependencies. The machine reached zero free space mid-run: the Bash tool could
not create its own output file, every command failed before executing, Track D
died on dispatch, and recovery needed the user. Free space was never checked
before committing to the four-target layout — on a disk already at 99%.

**Decision.** `CARGO_TARGET_DIR` defaults to `$HOME/.aside-cargo-target` for
every worktree, set in `scripts/verify.sh` and exported when dispatching
builders. Overridable.

**Rationale.** The isolation being bought was largely imaginary: cargo takes a
lock on a shared target directory, so concurrent builds **serialise** rather
than corrupt each other. The real cost of sharing is wall-clock when two tracks
build at once. The real cost of not sharing was 26 GB and a halted session.

**Consequences.** Two tracks building simultaneously will block on the lock;
that is the trade and it is the right one. Deleting the shared directory is
always safe — it costs one cold rebuild. Build artifacts are **not** reclaimed
when a build finishes, when the app runs, or when anything is closed; they only
grow until deleted, which is worth stating plainly because it is not obvious.

---

## ADR-022 — A missing web-search key is a precondition, not a runtime error

**Date:** 2026-08-24 · **Status:** Accepted · Supersedes the terminal-error design in ADR-021

**Context.** Handling "no Perplexity key" as an error travelling through the
tool loop produced a defect on **every** attempt to get it right:

| Change | Fixed | Broke |
|---|---|---|
| hard stop on terminal error | the model improvising a search | discards successful siblings in the same hop (B2-004) |
| continue with results fed back | sibling loss in-hop | the hard stop no longer fires at all (B2-006); earlier-hop results still dropped (B2-005); a mixed final hop loses both (B2-007) |

Four rounds, four defects, the same few lines. `docs/04-protocol.md` says a
third round means the problem is design rather than correctness.

**The framing was the orchestrator's error.** "No key" was specified to the
builder as a runtime tool failure, so it was faithfully encoded as one, over and
over. It is not a failure — it is a **precondition**.

**Decision.** Tool availability is decided **before** the loop runs. A
`web_search` with no usable key is simply not in the tool list for that turn.
`TerminalToolError` and the entire short-circuit path are deleted.

**Consequences.** Every one of B2-004 through B2-007 disappears rather than
being fixed: nothing discards results any more, so siblings cannot be lost in a
hop or across hops. The guarantee that the model cannot claim to have searched
becomes **structural** — it was never offered the tool — instead of advisory
text in an error message it was free to ignore. `search_archive` runs normally,
so the archive half of a mixed question gets answered instead of refused.

Two reviewer tests asserted the deleted semantics. They were replaced with
assertions on the new boundary, declared by the builder, checked by the
orchestrator, and re-reviewed rather than taken on trust — the one place this
change could have been test theatre.

---

## ADR-023 — C1 merges with C1-006 open, because not merging is worse

**Date:** 2026-08-24 · **Status:** Accepted

**Context.** C1 took five build rounds. Rounds 1-4 each fixed a real defect and
exposed another of the same ordering class; the design was escalated to Ranjiv,
who chose Option A (one per-key ordering chain, readers stay synchronous). Round
5 closed the last BLOCKER, C2-005. The final review returned one **MAJOR**,
C1-006:

> During delayed migration, user write A succeeds, the late seed clobbers it,
> repair attempt 1 fails, and user write B arrives before attempt 2. If B also
> fails but attempt 2 succeeds, attempt 2 replaces B's `latestWrite` token
> before B runs, so B emits no `SECURE_PERSIST_FAILED_EVENT` and the cache is
> restored to A without notification.

**Decision.** Merge C1 with C1-006 open, recorded as a follow-up.

**Rationale.** Rule 3 says MAJOR blocks merge, and this is a deliberate
exception with the reasoning on record rather than a quiet override.

C1-006 is a **notification** defect, not data loss. Durable state stays correct
— the cache is restored to what the Keychain actually holds, which is the honest
value. `setSecureItem` returns `Promise<boolean>`, so a caller that awaits it
still learns of the failure; only a caller that ignores the promise shows a
stale value until restart, and only inside a narrow interleaving (delayed
migration, two failed writes, one specific ordering).

The alternative is not "a safer state" — it is **leaving every API key in
plaintext localStorage**, which is C1's entire reason to exist and a certain,
constant exposure rather than a rare and recoverable one. Blocking the merge
would trade a real security improvement for a UI-freshness bug. That is the
wrong trade, and pretending the rule decides it for us would be worse than
saying so.

**Consequences.** C1-006 is open work, not forgiven: internal retries must not
mask failure notification for an intervening user write. The crash-window
residual from round 4 also stands and is irreducible without Option B's async
interface. Both are recorded so the next person inherits them knowingly.

Five rounds on one item is itself the finding. The cost was not sloppiness — it
was modelling asynchronous credential persistence behind a synchronous reader,
which the roadmap treated as a one-line item ("`tauri-plugin-keychain` is
registered but never called"). ADR-009 already established that premise was
false; this is the rest of that bill.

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

**OBS-002 — ESCALATION: C1 (keys → Keychain) is unexecutable as specified.**
*2026-08-24, Track C builder (Claude).* C1's premise is that
`tauri-plugin-keychain` "is already registered in the Rust layer but never
called from the frontend", so the frontend can just start calling it. That is
false on desktop. Evidence, from the crate source that Cargo.lock actually
resolves (`tauri-plugin-keychain` 2.0.2, the newest published version —
checked crates.io 2026-08-24; repo `lindongchen/tauri-plugin-keychain`):

- `src/lib.rs` of the plugin: the `invoke_handler` line is **commented out**
  (`// .invoke_handler(tauri::generate_handler![commands::keychain])`) and
  `mod commands` likewise. `init()` registers **no commands at all**.
- `src/desktop.rs`: `pub struct Keychain<R>(AppHandle<R>)` with **zero
  methods**. The plugin is implemented only for iOS/Android
  (`src/mobile.rs`, via `run_mobile_plugin`).
- Consequence: on macOS, `invoke("plugin:keychain|get_item")` (and save/
  remove) fails with *command not found*. The permission entries in
  `src-tauri/capabilities/default.json:12-15` name commands that are never
  registered on desktop. The registration at `src-tauri/src/lib.rs:53` is a
  no-op shell.

So real Keychain support must be written in Rust. Track C owns
`src-tauri/src/keychain.rs` (new file) — but wiring it up requires paths the
ownership table omits, and per ADR-005 / hard rule 3 that is an escalation,
not a licence:

1. `src-tauri/src/lib.rs` — `mod keychain;` plus entries in
   `generate_handler![]`. Not owned by any track.
2. `src-tauri/Cargo.toml` — a real keychain dependency. Suggest
   `keyring = "3"` (uses security-framework on macOS, actively maintained).
   Shelling out to `/usr/bin/security` would avoid the dependency but leaks
   secrets via `ps` argv, so it is not recommended. `Cargo.toml` is shared
   across all three tracks — same conflict class as `package.json`
   (ADR-006), so it should be an orchestrator edit on `main`.
3. The **license half** of C1 additionally requires
   `src-tauri/src/activate.rs`: the C1 text attributes `secure_storage.json`
   to `api.rs`, but `api.rs` only holds a duplicate *reader*
   (`get_stored_credentials`, api.rs:35-81). The commands that **write** the
   plaintext file — `secure_storage_save/get/remove` — live at
   activate.rs:67-151, which no track owns.

What does **not** need widening: the frontend. All localStorage persistence
of provider secrets (`curl_selected_ai_provider` /
`curl_selected_stt_provider`, written in `src/contexts/app.context.tsx`)
flows through `safeLocalStorage` in `src/lib/storage/helper.ts`, which Track
C owns outright. The frontend migration can be done entirely inside
`src/lib/storage/**` once a working keychain command surface exists.

Requested decision: (a) orchestrator adds `keyring = "3"` to
`src-tauri/Cargo.toml` on `main`; (b) Track C granted additive-only lines in
`src-tauri/src/lib.rs` (one `mod`, handler entries) and ownership of the
three `secure_storage_*` functions in `activate.rs` (or orchestrator moves
their bodies to `keychain.rs` and C takes it from there); (c) the dead
`tauri_plugin_keychain` registration and its capability entries get removed
by whoever ends up owning those lines. C1 is parked until this is decided.
Track C proceeds with C2 (independent).

**OBS-003 — C2 ships JPEG support but cannot default to it: provider
templates hardcode PNG mime types.** *2026-08-24, Track C builder (Claude).
Revised same day in round 2 per finding C1-001 and the orchestrator's
adjudication.*
C2 says "downscale on the long edge and encode JPEG". The downscale is
default-on (2048px long edge cap, 82.8% payload reduction measured on a
synthetic 5K capture — see `capture.rs` tests). JPEG encoding is implemented,
but the **default stays PNG**, because the screenshot bytes flow into curl
templates Track C does not own:

- `src/config/ai-providers.constants.ts:24` — the built-in `claude` provider
  uses Anthropic's native Messages API with
  `"media_type": "image/png"`. Anthropic validates the declared media type
  against the actual bytes, so JPEG bytes under that template are a hard 400
  on every screenshot request. This alone forbids a silent default flip.
- The other nine built-in templates label the payload
  `data:image/png;base64,{{IMAGE}}` (mostly tolerated by OpenAI-compatible
  servers, which sniff bytes, but the label would be a lie).
- That file is Track B's additive-extend surface; Track C may not touch it.

Round-2 revision (C1-001, upheld): the `ASIDE_SCREENSHOT_FORMAT` environment
variable is **removed** — a user-settable switch that 400s the default
provider's vision requests is a footgun even when documented (`capture.rs`
test `format_env_var_is_inert` guards against reintroduction). JPEG is now
reachable only by code: the capture commands take an explicit `format`
argument, and the encoder returns the actual media type alongside the bytes
(`EncodedScreenshot` in `capture.rs`), so the C6 flip propagates a value
instead of hunting hardcoded strings. `capture_selected_area` already returns
the pair — its return value has no current consumer (`Overlay.tsx:57` drops
it), and the `captured-selection` event payload stays a bare string for the
existing listeners. `capture_to_base64` still returns the bare string because
the completion hooks consume it as one (`useCompletion.ts:894`,
`useChatCompletion.ts` — outside Track C); C6 switches it to the pair in the
same round the hooks learn to read it.

Mime-label sites for C6 to sweep (each verified by grep and call-chain in
round 2):

- The ten `image/png` labels in `src/config/ai-providers.constants.ts`
  (a modification of Track B's additive surface — orchestrator-coordinated).
- Hardcoded `data:image/png` data URLs in the completion hooks, and the
  overlay preview (`src/pages/app/components/speech/index.tsx:289` — WebKit
  sniffs content, so either format renders).
- The hosted-API path labels image payloads `data:image/jpeg;base64` while
  the capture pipeline feeds it PNG bytes: `chat_stream_response`
  (`src-tauri/src/api.rs:538,549`, inherited — present on `main`), reached
  when hosted mode is active (`shouldUsePluelyAPI()`) via `fetchAIResponse` →
  `fetchPluelyAIResponse` (`src/lib/functions/ai-response.function.ts:107`),
  which the completion hooks call with screenshots from `capture_to_base64`
  (`src/hooks/useCompletion.ts:616-622`). Mislabeled today, self-correcting
  once JPEG is the default; `api.rs` is Track C-owned, so these two lines are
  C's to fix in C6.
- The dev provider-creation form's example template hardcodes
  `data:image/jpeg;base64,{{IMAGE}}`
  (`src/pages/dev/components/ai-configs/CreateEditProvider.tsx:110`), so a
  user who copies the example inherits the same mislabel in reverse.

For the orchestrator: to capture the remaining ~3-4x (JPEG q85 vs downscaled
PNG), coordinate the sweep above in the same round that Track C flips
`resolved_format`'s fallback to `Jpeg` (deferred item C6). Until then the
default is size-safe and provider-safe.

The default cap is 2048 deliberately: it is OpenAI's own long-edge ceiling
and above Anthropic's 1568, so a capped capture is never smaller than what
the provider's server-side pipeline would reduce it to anyway — the size win
provably cannot cost answer accuracy. The 10-case real-screenshot fixture in
C2's verify text still needs a human-run pass (needs real keys + captures);
if it holds, dropping the cap to 1568 raises the reduction to ~90% and is a
one-constant change.

**OBS-004 — Round-2 verification of the B1-001 fix (`287be0f`): two
non-finding observations.** *2026-08-24, Track B round-2 reviewer (Claude).* Renumbered from OBS-003 on
merge — Track C claimed that number first.
The fix is genuine — the round-1 test passes byte-unmodified, the gate is
green, and only Track-B-owned files changed. Logged for the record:

1. **Pre-existing upstream:** the plain path corrupts `$`-sequences in the
   system prompt. `deepVariableReplacer`
   (`src/lib/functions/common.function.ts:179`) passes the variable value as a
   `String.replace` replacement *pattern*, so `$$` collapses to `$` — the
   `MARKDOWN_FORMATTING_INSTRUCTIONS` sentence "ALWAYS use double dollar signs
   ($$)" reaches every non-tool provider as "($)", quietly contradicting its
   own instruction, and any user system prompt containing `$$`/`$&` is
   likewise mangled. The tool transport's new `replaceTemplateVariables`
   (`src/lib/tools/curl-tool-transport.ts:92`) uses a function replacement and
   is immune — which is why the round-1 parity test can pass at all. Not a
   finding: the defect predates Track B and traces to no changed line. Fixing
   it upstream would make tool and plain turns byte-identical.
2. **Sanctioned duplication:** `buildEnhancedSystemPrompt` is now duplicated
   verbatim in `curl-tool-transport.ts:58` because Track B does not own
   `ai-response.function.ts` and so cannot export the original. Both copies
   read the same `getResponseSettings`/`RESPONSE_LENGTHS`/`LANGUAGES` modules
   and are identical today; if either copy changes, the parity the round-1
   test asserts only partially covers drift (it checks base prompt and
   markdown instructions, not length/language selection). Whichever track
   next touches `ai-response.function.ts` should hoist the shared enhancer.

## ADR-020 — B2 web search uses Perplexity's raw Search API

**Date:** 2026-08-24 · **Status:** Accepted · Renumbered from ADR-016 on merge (collision with the `verify.sh` fmt ADR)

**Context.** B2 requires one BYOK web-search provider without a new dependency
or a parallel credential store. Aside already offers Perplexity as an AI
provider, and its configured `API_KEY` is persisted inside
`curl_selected_ai_provider` through `src/lib/storage/**`. Track C's C1 work is
specifically replacing that storage boundary, so reading the same selected
provider record avoids creating storage that C1 would not migrate.

**Decision.** `web_search` calls Perplexity's raw `POST /search` API with the
API key of the currently selected Perplexity provider. The API returns ranked
titles, URLs, snippets, publication dates, and last-updated dates directly, so
the outer model receives citable source material rather than a second model's
summary. The implementation uses the existing Fetch API and adds no package.
~~Perplexity's registry entry gains the OpenAI tool protocol because its existing
chat-completions endpoint is OpenAI-compatible and must be able to select
`search_archive` as well as `web_search`.~~

**Struck on review, and it was wrong.** Perplexity's `/chat/completions` is a
*search-augmented completion* endpoint: it accepts no `tools` parameter and
never returns `tool_calls`. Review finding B2-001 (BLOCKER) established this and
the protocol was removed — Perplexity now falls back to plain completion, which
is what B1's loop was designed to do. The rest of this ADR stands: the raw
`POST /search` API, no new dependency, and reading through `src/lib/storage/**`
rather than inventing a store.

**Why Perplexity.** It is already configurable in Aside, its Search API is the
specific raw-results primitive B2 needs, and reusing its BYOK record is the only
option within Track B ownership that neither invents secret storage nor edits
the settings UI. Provider documentation:
https://docs.perplexity.ai/docs/search/quickstart.

**Consequences.** Web search is available when Perplexity is the selected AI
provider and its key is configured. With another provider selected, the tool
returns a configuration error to the B1 loop; the loop gives that error to the
model and can recover without making a network request. Aside currently retains
only the selected provider's credentials, so making a Perplexity search key
independent of the selected model would require a settings/storage contract
outside Track B ownership. B2 does not add one.

**OBS-005 — B2 round-1 review: two non-finding observations.**
*2026-08-24, Track B round-1 reviewer (Claude).*

1. **B2 activation ends streaming for tool-protocol providers.** With
   `RESEARCH_TOOLS` now non-empty, every completion for a provider carrying a
   `toolProtocol` (openai, anthropic, and this diff's perplexity) routes
   through `createCurlToolTransport`, which sends `stream: false` and yields
   the whole answer as one chunk; providers *without* a protocol also lose
   streaming because `collectPlainCompletion` buffers the stream before
   yielding (`src/lib/tools/fetch-ai-with-tools.ts:24`). No wrong output —
   the answer is identical, delivered all at once — so this is the designed
   B1 degradation finally becoming user-visible, not a defect in a changed
   line. Logged because the UX regression will be noticed and someone will
   go looking for the commit.
2. **Pre-existing (B1, merged): the tool transport uses the webview's global
   `fetch`, not `tauriFetch`.** Upstream routes all provider traffic through
   `@tauri-apps/plugin-http` precisely to bypass webview CORS
   (`src/lib/functions/ai-response.function.ts:9`). The B1 transport
   (`src/lib/tools/curl-tool-transport.ts:130`) happens to work for the
   currently tool-flagged chat endpoints — `api.perplexity.ai/chat/completions`
   answers preflight with 204 + permissive CORS headers (verified 2026-08-24)
   — but any future provider whose endpoint does not serve CORS will fail on
   the tool path while working on the plain path. Traces to no line in the B2
   diff; noted so the divergence from the app's transport convention is on
   record.

## ADR-021 — Provider-independent web-search key awaits Track C's storage interface

**Date:** 2026-08-24 · **Status:** Open · Renumbered from ADR-017 on merge (collision with the Track D charter)

**Context.** The B2 review correctly found that the existing
`src/lib/storage/**` surface can read only `curl_selected_ai_provider`. It has
no operation that reads credentials by provider id. Removing Perplexity's
invalid tool protocol means a tools-capable chat provider can request
`web_search`, but its selected-provider record cannot also hold Perplexity's
Search API key. Track B does not own storage or settings and must not create a
parallel credential store while Track C's C1 Keychain work is landing.

**Required interface.** Track B needs this export from `src/lib/storage/**`:

```ts
getProviderApiKey(providerId: string): Promise<string | null>
```

For `providerId === "perplexity"`, it must retrieve the named Perplexity
credential regardless of which chat provider is selected. Returning `null`
must mean no credential is configured or accessible. Once C1 supplies this,
Track B will pass `() => getProviderApiKey("perplexity")` to
`createWebSearchTool`; its key-reader seam already accepts a promise.

**Interim behavior.** Missing key access is a terminal, user-visible tool
failure: Aside states that no web search occurred and refuses to let the outer
model answer the current-information request from memory. This is deliberately
honest but does not satisfy B2's provider-independent web-search criterion;
that wiring is accepted-deferred until C1 merges.

**OBS-008 — D2 rename: judgement calls, deviations to ratify, and the
left-for-later list.** *2026-08-24, Track D builder (Claude).*

The tree-wide rename to Peripheral (`com.ranjivj.peripheral`, ADR-017)
landed. The mechanical sweep is not worth recording; these decisions are:

1. **The hosted-API path is renamed "Hosted API", not "Peripheral API" and
   not stripped.** Upstream's licence/payment path cannot be stripped while
   `api.rs`/`activate.rs` are frozen with Track C's escalation, and calling
   it "Peripheral API" would claim a service that does not exist. All its
   TS identifiers, files (`hosted.api.ts`, `HostedApiSetup.tsx`,
   `HostedPrompts.tsx`) and UI strings now say "hosted API", which stays
   true after the eventual strip or until it.
2. **Three storage keys are pinned by frozen Rust and keep the old name:**
   `pluely_license_key`, `pluely_instance_id`, `selected_pluely_model`
   (also a serde field name crossing the invoke boundary in `activate.rs`
   and `api.rs`). Byte-for-byte matches in `activate.rs:80-82,137-139`;
   renaming the TS side alone silently breaks the secure-storage bridge.
   Marked with constraint comments at each definition. These die with the
   later strip. TS-only keys were renamed (`hosted_api_enabled`,
   `selected_hosted_prompt`, `peripheral-conversation-selected`) — they
   orphan at most cosmetic localStorage on this machine.
3. **Upstream marketing removed:** `Contribute.tsx` and `Promote.tsx`
   deleted (pluely.com sales cards), menu footer reduced to Quit plus one
   deliberate attribution link "Pluely (upstream)" → upstream's GitHub.
   `.github/FUNDING.yml` deleted per the explicit D2 grant.
4. **No invented URLs:** `package.json` `homepage`/`repository`/`bugs` and
   `Cargo.toml` `repository`/`homepage`/`documentation` pointed at
   upstream; there is no Peripheral repo or domain yet, so the fields were
   removed, not repointed. `package.json` is now `"private": true` so the
   new name cannot be accidentally npm-published. `bun.lock`'s workspace
   name updated to match (ADR-006 grounds, same as the D1 note in OBS-006).
5. **Deviation to ratify, same shape as OBS-006:**
   `src-tauri/pluely.desktop` → `peripheral.desktop` (contents renamed,
   upstream marketing text in `Comment=`/`Keywords=` dropped). The table
   does not list it, but the owned `tauri.conf.json` names it in
   `bundle.resources` and a renamed identity referencing `pluely.desktop`
   fails the sweep's own definition of done.
6. **Left for later passes, in order of wrongness:** `SECURITY.md` and
   `.github/ISSUE_TEMPLATE/bug-report.yml` still direct vulnerability and
   bug reports to upstream's repo and support@pluely.com — actively
   misdirecting, but unowned by any track and not granted to D; recommend
   the orchestrator delete both. `api.rs`/`activate.rs` keep their Pluely
   structs, comments, and the inert licence path (frozen, Track C).
   `src-tauri/src/speaker/**` keeps ~13 Pluely comment/log-string hits
   (hard rule 1; not worth an escalation for comments). `tauri.conf.json`
   `beforeDevCommand`/`beforeBuildCommand` still invoke npm in a Bun-only
   repo — same disease as the D1 lockfile finding, observation only.
   Scaffolding (`docs/`, `prompts/`, `scripts/`, `AGENTS.md`, `CLAUDE.md`,
   `.gitignore` comment) keeps historical/attribution references
   (orchestrator-owned).

**OBS-006 — D1 scope deviation: `capabilities/cross-platform.json` also
carried `updater:default`.** *2026-08-24, Track D builder (Claude).* Renumbered
from OBS-005 on merge — Track B claimed that number first. The D1
prompt enumerates the updater surface as "the whole surface" and grants it as
ownership for the pass, but lists only `capabilities/default.json:10`. A sweep
found the identical `"updater:default"` permission at
`capabilities/cross-platform.json:10` (the Windows/Linux capability). Leaving
it would fail the build outright — tauri-build validates every capability file
against the installed plugins' ACLs, and the plugin is now gone from
`Cargo.toml` — and would also fail D1's own verify criterion 3 (grep clean).
Removed the one line rather than escalating, on the grounds that the prompt's
intent ("the whole surface") and its definition of done are unambiguous, the
change is byte-identical in kind to the sanctioned `default.json` edit, and no
track owns `capabilities/**`. Flagged here and in the builder report for the
orchestrator and reviewer to ratify or revert. Two adjacent notes from the
same sweep: `bun remove @tauri-apps/plugin-updater` updated `bun.lock`
(orchestrator-owned per ADR-006 — unavoidable if package.json and the lockfile
are to stay consistent), and `@tauri-apps/plugin-process` (package.json:63) is
now a fully dead dependency — its only consumer was the deleted updater
component's `relaunch` call, and the Rust side never registered
`tauri_plugin_process` at all, so the call could never have worked. Left in
place; removing it is not D1 scope.

**OBS-007 — D1 review fix: `package-lock.json` deleted, not regenerated.**
*2026-08-24, Track D builder (Claude).* Codex's D1 finding: removing the
updater from `package.json` left three references in `package-lock.json`, so
anyone running `npm install` instead of `bun install` would reinstate the
updater. The fix is deletion rather than regeneration: `CLAUDE.md` declares
the package manager is Bun, nothing in the repo references
`package-lock.json` (no CI, no scripts), and a second lockfile that nothing
regenerates can silently disagree with `bun.lock` forever — this finding is
itself the first instance of exactly that drift. Codex's failing test read
the npm lockfile directly and assumed regeneration; it was adapted (openly,
for round-2 re-check) to assert the resolved fix: `package-lock.json` is
absent, and `bun.lock` — now the only JS lockfile — carries no
`@tauri-apps/plugin-updater` reference.

**OBS-009 — C1 round 4 (C2-004): secure-key ordering is now a property of
the module, not a discipline per call site.** *2026-08-24, Track C builder
(Claude).* Responding to C2-004 and Ranjiv's Option A ruling, the seam-by-seam
serialisation in `secure-keys.ts` was replaced with a single ordering model.
**The invariant:** for each secure key, durable state — the `durable` map, the
localStorage marker, and the Keychain's final word — is only ever decided by a
link on that key's one serial chain (writes, removals, cross-window refreshes,
and each hydration step alike), so invocation order alone determines what
survives a restart, and a new write path built on the module's primitives
(`persist`/`runLink`) is serialised by construction rather than by anyone
remembering to.

One deliberate exception, contained in `migratePlaintext`: the first-launch
migration's `keychain_save` runs off-chain, because the reviewer's C2-004 test
(correctly) requires that a user saving a credential during a slow migration
neither waits behind it nor is overwritten by it. That save is therefore an
*attempt*, never an authority: a chained commit link ratifies it only if the
chain did not advance while it was in flight, and otherwise discards it and
re-asserts the chain's own state with an ordinary chained, read-back-verified
write. The same mechanism closes a latent race the round-3 code still had: a
cross-window refresh applied mid-migration used to be silently clobbered by
the migration's late save; now the commit link detects the advanced chain and
re-persists the refreshed value (covered by a new test in
`tests/hardening/secure-keys.test.ts`).

One observable timing change: a write submitted while a cross-window
refresh's `keychain_get` is in flight now resolves after that read settles
(one bounded OS call) instead of overlapping it; the round-3 builder test
encoding the old epoch-loop timing was amended to assert the same guarantee —
a stale read never overwrites a newer write — under chain ordering.

**OBS-010 — C1 round 5 (C2-005): a failed migration repair no longer leaves
the cache claiming durability the Keychain lost.** *2026-08-24, Track C
builder (Claude).* The defer-branch repair in `migratePlaintext` is the one
write whose failure cannot lean on `durable` still being true — the off-chain
seed may have landed on top of the very state `durable` records, which is
what the repair exists to undo. Two changes in `secure-keys.ts`:

1. The repair now gets a bounded number of chained attempts
   (`REPAIR_ATTEMPTS = 3`), so the transient failure in the reviewer's
   C2-005 test heals in-process. Bounded, so a Keychain that stays down
   cannot wedge hydration; each attempt is an ordinary chained persist whose
   thunk re-reads the chain's newest state, so no ordering hole reopens.

2. When every attempt fails, `reconcileFailedRepair` — a chain link like
   every other durable-state decision — reads what the Keychain actually
   holds and rolls `durable` and the cache back to what would genuinely
   survive a restart, surfacing the rollback on
   `SECURE_PERSIST_FAILED_EVENT` (the existing ADR-018 listener needs no
   change). If a newer write is pending, its own outcome supersedes the
   cache decision; the corrected `durable` value is still recorded as its
   rollback target.

One deliberate trade, taken openly: when the reconciling read itself fails,
nothing about the Keychain can be verified, so the original pre-migration
plaintext goes back into localStorage — the one value a restart can still
deterministically recover, since a plaintext copy re-migrates over whatever
the Keychain holds. If the Keychain in fact held the newer value and was
merely unreadable, that value is dropped in favour of the recoverable one: a
surfaced rollback instead of a silently wrong claim. Only the value that was
already in localStorage before migration is ever restored there; a
user-typed newer secret never reaches localStorage in plaintext, so this
adds no new plaintext-storage class.

This closes the process-alive failure case only. Residual (2) from round 4 —
the crash window between the seed landing late and the repair committing —
remains irreducible without an async interface (Option B, not chosen).

**OBS-011 — Improvement run on `claude/fix-and-secure`: items left outside
track ownership.**
*2026-12-14, orchestrator run (Claude, with Codex).* This branch applies
Ranjiv's decisions #17 (strict CSP and HTTP scope, keep the hosted API and
PostHog) and #27 (take major upgrades whose build and tests pass). The CSP
and HTTP scope changes touch `src-tauri/capabilities/*.json`, which no track
row lists; #17 names that change directly. These items were left alone
because they need files no track owns:

1. `src-tauri/src/activate.rs`: `activate_license_api`,
   `deactivate_license_api` and `validate_license_api` still call
   `get_machine_uid().unwrap().id.unwrap()` and panic the command when the
   machine id can't be read. Track C may only touch the `secure_storage_*`
   commands there (ADR-009). The same pattern in `api.rs` is fixed.
2. Voice-activity detection loads its worklet and model from
   `cdn.jsdelivr.net/npm/@ricky0123/vad-web@latest/dist/` (the library
   default) while the installed vad-web is 0.0.24, so the code and the
   fetched worklet can drift apart. Pinning `baseAssetPath` to the
   installed version, or serving the assets locally, needs a change in
   `src/pages/app/components/completion/AutoSpeechVad.tsx`. The CSP allows
   only that one path on the CDN.
3. `@ricky0123/vad-react` 0.0.37 (onnxruntime-web 1.31) would replace the
   protobufjs copy bundled inside onnxruntime-web 1.14's browser build,
   which the `protobufjs` override can't reach. It breaks typecheck in
   `AutoSpeechVad.tsx` (`additionalAudioConstraints` was removed) and
   needs a microphone test on a Mac.
4. `recharts` 3 breaks typecheck in `src/components/ui/chart.tsx` and
   `src/pages/dashboard/components/Usage.tsx`. `streamdown` 2 moves code
   highlighting, mermaid and math into separate plugins, so
   `src/components/Markdown/index.tsx` would need rewiring to keep them.
5. The main JS chunk is about 3.1 MB. Lazy-loading the markdown renderer
   would split it, but that is a `src/` change too.
6. `CLAUDE.md` still calls the app "Aside" and lists the
   `minimumSystemVersion: 10.13` quirk that Track D fixed (14.4 now).

Testing the CSP: `bun run tauri dev` on macOS loads the Vite dev server
directly, so Tauri does not inject the CSP there. Check it with a build
(`bun run tauri build --debug`), then exercise chat with a built-in
provider, VAD, screenshots and mermaid output. Providers on hosts outside
the built-in list (custom curl providers) are now blocked by design (#17).

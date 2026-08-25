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

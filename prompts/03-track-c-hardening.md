# Track C — Hardening

**Builder: Claude (Fable 5). Reviewer: Codex (gpt-5.6-sol).**
Read `CLAUDE.md` and `docs/04-protocol.md` first. Work only in
`../aside-track-c` on branch `track/c-hardening`.

Five independent items. Do them **one at a time**, each as its own commit,
each reviewed separately. Do not batch them — a single review round covering
five unrelated changes produces bad review.

## C1 — API keys to Keychain

Upstream stores BYOK API keys in **plaintext localStorage**
(`src/lib/storage/ai-providers.ts`) and license data in plaintext
`secure_storage.json` (`src-tauri/src/api.rs`). `tauri-plugin-keychain` is
already registered in the Rust layer but never called from the frontend.

**Verify:** after migration, no API key appears in localStorage or on disk in
plaintext; keys survive an app restart; a first-run user with no stored keys
sees the normal setup flow, not an error.

## C2 — Screenshot cost control

`src-tauri/src/capture.rs` sends **full-resolution Retina PNGs** base64'd into
every vision request. Zero downscaling, no JPEG, no dedupe. On a 5K display this
is enormous and it's paid per request.

Downscale on the long edge and encode JPEG. Make the target configurable with a
sane default.

**Verify:** payload size for a 5K display drops by >80%; vision answers are
unchanged across a 10-case fixture of real screenshots (text-heavy, chart,
code editor, dense dashboard, error dialog…). If answer quality degrades, the
downscale is too aggressive — raise it and re-measure. **Do not ship a size win
that costs accuracy.**

## C3 — Streaming STT for one provider

All nine STT providers are configured `streaming: false`
(`src/config/stt.constants.ts`), so transcripts arrive only after an utterance
completes. Pick **one** provider that supports streaming and wire it, behind a
setting, without disturbing the batch path for the rest.

**Verify:** time-to-first-token on a 30-second utterance drops measurably
against the batch path; the other eight providers still work unchanged.

## C4 — Config truth-up

`src-tauri/tauri.conf.json` declares `minimumSystemVersion: "10.13"`, and
`src-tauri/info.plist` claims system audio uses virtual audio devices. Both are
stale — the real floor is **macOS 14.4** because of the CoreAudio process tap,
and no virtual device is involved.

Fix the config and the plist string. **Never "fix" the audio to match the
config.**

**Verify:** config states 14.4; plist text describes what the code actually does.

## C5 — PostHog telemetry decision (ADR-002)

`docs/05-decisions.md` ADR-002 is **OPEN** and this track closes it. Upstream
compiles PostHog telemetry into `src-tauri/src/lib.rs` (around line 52) despite
"no trace" marketing. For a personal tool capturing meeting audio, phoning home
is at odds with the point. The recommendation on record is **strip** — there is
no one to send analytics to.

Do not decide unilaterally: report what you find (every call site, what is
actually sent, whether it fires on launch) and let the orchestrator record the
decision in ADR-002. Then implement whatever it says.

**Verify:** ADR-002 status is no longer OPEN; if stripped, launching the app
produces no network call to any posthog host, and no PostHog symbol remains in
the binary.

## Explicit non-goal

Do **not** attempt a general `unwrap()` cleanup. There are ~44 inherited, most
unreachable in practice, some in the audio start path you must not touch. Fix
one only when you have a test demonstrating it panicking.

## When done, per item

1. `./scripts/verify.sh` green
2. Commit with `fix(hardening): ...` or `perf(hardening): ...`
3. Stop and request review before starting the next item.

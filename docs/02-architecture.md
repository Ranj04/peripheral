# Architecture

## The pipeline

```
  ┌─ far-end audio ──┐   CoreAudio process tap (Rust, cidre)     [INHERITED — DO NOT TOUCH]
  │                  │     └─ aggregate device → ringbuf → Stream
  ├─ mic audio ──────┤   separate capture path
  │                  ▼
  │              energy VAD ──── utterance segments (WAV b64)     [INHERITED]
  │                  ▼
  │              STT provider ── 9 cloud options, all batch       [INHERITED — Track C: streaming]
  │                  ▼
  ├─ screen ─────► xcap capture ─ full-res PNG                    [INHERITED — Track C: downscale]
  │                  ▼
  └──────────► context assembly ──► LLM (curl-template registry)  [INHERITED]
                     │                    │
                     │                    └──► tool loop          [TRACK B — build]
                     ▼
                 SQLite (tauri-plugin-sql)                        [INHERITED — schema exists]
                     │
                     └──► FTS5 + optional vec search              [TRACK A — build]
```

## Layer map — where work happens

| Layer | Path | Language | Touch? |
|---|---|---|---|
| Audio capture | `src-tauri/src/speaker/**` | Rust + `cidre` | **NEVER** |
| Screen capture | `src-tauri/src/capture.rs` | Rust + `xcap` | Track C only |
| DB / migrations | `src-tauri/src/db/**` | Rust + SQL | Track A |
| Credential storage | `src-tauri/src/api.rs`, `src/lib/storage/**` | Rust + TS | Track C |
| LLM provider registry | `src/config/ai-providers.constants.ts` | TS | Track B (extend, don't rewrite) |
| Completion hooks | `src/hooks/use*Completion.ts` | TS | Track B |
| UI | `src/pages/**`, `src/components/**` | React + TS | A and B |

## Why the audio core is fenced off

`src-tauri/src/speaker/macos.rs` builds a CoreAudio process tap, wraps it in a
private aggregate device, and pumps f32 samples through a ring buffer exposed as
a `futures::Stream`. It is correct, it is the reason this fork was chosen over
five alternatives, and it uses `cidre` — a binding with almost no public
documentation and almost no presence in model training data.

The expected failure mode when an agent edits this file is not a compile error.
It is code that compiles, looks plausible, and silently captures nothing, or
captures with a drift that only shows up in a 40-minute call. That class of bug
costs more to find than the entire rest of the project.

Interface it exposes (stable, treat as API):
- Tauri commands in `src-tauri/src/speaker/commands.rs`
- Emitted events carrying WAV-base64 utterance segments
- Consumed frontend-side by `src/hooks/useSystemAudio.ts`

**All four product goals are reachable from above that line.**

## Data model additions (Track A)

Upstream ships `conversations` and `messages` via
`src-tauri/src/db/migrations/chat-history.sql`. Track A adds:

- `transcripts_fts` — FTS5 virtual table over transcript text, `porter unicode61`
- triggers to keep FTS in sync with `messages` on insert/update/delete
- `vec_chunks` (optional, phase 2) — `sqlite-vec` for semantic recall

Retention is a user setting. Default to keeping everything locally; this is a
personal archive, not a service.

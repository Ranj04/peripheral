# Track A — Searchable archive

**Builder: Claude (Fable 5). Reviewer: Codex (gpt-5.6-sol).**
Read `CLAUDE.md` and `docs/04-protocol.md` first. Work only in
`../aside-track-a` on branch `track/a-archive`.

## Context

This is a fork of Pluely, a macOS meeting copilot. It already captures both
sides of a call, transcribes them, and persists conversations to SQLite via
`tauri-plugin-sql`. Migrations live in
`src-tauri/src/db/migrations/chat-history.sql`.

The problem: search is a client-side substring match over conversation **titles**
only (`src/pages/chats/index.tsx`). Transcript bodies — the actual valuable
content — cannot be searched at all.

## Your ownership

`src/features/archive/**`, `src-tauri/src/db/**`, and the search UI in
`src/pages/chats/**`. Nothing else. **Never touch `src-tauri/src/speaker/**`.**

## Phase A1 — keyword search (do this only, then stop for review)

1. Add an FTS5 virtual table over transcript text. Use `porter unicode61`
   tokenization. Keep it in sync with the `messages` table via triggers on
   insert, update, and delete — not application-level writes, which drift.
2. Write a migration that backfills existing rows.
3. Expose a Tauri command for search returning ranked results with enough
   context to render a snippet.
4. Build the search UI: query box → ranked results → clicking a result opens
   that conversation at that message.

## Success criteria — these are the definition of done

Write these as tests before you write the implementation.

1. Seed 500 synthetic transcripts. A distinctive phrase appearing only in row
   250 is found, and returned in under 100ms.
2. Deleting that row removes it from search results — the trigger fires.
3. Updating a message's text updates what it matches.
4. Search across 500 rows returns results ranked by BM25 relevance, not insert
   order.
5. An empty query and a query of only stopwords both return cleanly — no crash,
   no full table scan.
6. `./scripts/verify.sh` is green.

## Constraints

- Match surrounding code style. Upstream is under-factored in places; leave
  that alone, don't refactor adjacent code.
- Don't add dependencies without noting why in `docs/05-decisions.md`. FTS5 is
  built into SQLite — you should not need a new crate for A1.
- No cloud calls. This is a local archive.
- Phase A2 (semantic search via `sqlite-vec`) is **out of scope** for this pass.
  Don't start it. A1 ships and gets reviewed first.

## When done

1. `./scripts/verify.sh` green
2. Commit with `feat(archive): ...`
3. State plainly: what you built, what you tested, what you deliberately
   did **not** do, and anything you're unsure about. Do not oversell — the
   reviewer will find it and it wastes a round.

# Roadmap

Every track states **verifiable acceptance criteria**. A track is done when the
criteria pass, not when the code looks right.

---

## Track 0 — Bootstrap (human-gated, no agents)

**Goal:** prove the inherited audio actually works on this Mac before any
feature work is funded.

1. `sw_vers -productVersion` → must be **14.4 or higher**
2. `./scripts/bootstrap.sh` completes without error
3. `bun run tauri dev` launches the overlay
4. Join a real call. Speak. Have the other party speak.
   **→ verify: the transcript contains the other party's words, not just yours**
5. Grant Screen Recording + Microphone permissions when prompted
6. `./scripts/verify.sh --baseline` — record what upstream already fails, so
   the gate blocks on *your* regressions rather than inherited breakage
   (ADR-004). Commit `.verify-baseline/`. **Do this before any track starts**,
   on the untouched tree; a baseline recorded later launders real breakage.

**If step 4 fails, stop.** Nothing downstream matters. Escalate rather than
letting an agent "fix" the audio.

---

## Track A — Searchable archive  *(Claude builds, Codex reviews)*

Upstream persists conversations to SQLite but search is a client-side substring
match on conversation **titles**. The transcript body is unsearchable.

**Phase A1 — keyword search**
- FTS5 virtual table over transcript text, kept in sync by triggers
- Backfill migration for existing rows
- Search UI: query → ranked results → jump to the moment in the conversation
- **verify:** seed 500 synthetic transcripts; a phrase in row 250 is found in
  <100ms; deleting the row removes it from results

**Phase A2 — semantic recall (optional, only after A1 ships)**
- `sqlite-vec` table + embedding pipeline, local model preferred
- Hybrid ranking: FTS5 BM25 + vector similarity
- **verify:** a paraphrase that shares no keywords with the source still
  retrieves it in the top 5

**Non-goals:** cloud sync, sharing, multi-user.

---

## Track B — In-call research lookup  *(Codex builds, Claude reviews)*

Nothing exists here — no tool calling, no web search, no MCP client anywhere in
the upstream codebase. This is the largest greenfield piece.

**Phase B1 — tool-calling loop**
- Generic tool-call loop over the existing curl-template provider registry
- Must degrade gracefully: providers without tool support fall back to plain
  completion rather than erroring
- **verify:** a prompt requiring two sequential tool calls completes; a provider
  with no tool support returns a plain answer and logs a warning

**Phase B2 — search + recall tools**
- `web_search` tool (single provider, BYOK)
- `search_archive` tool wrapping Track A — *depends on A1*
- **verify:** "what did we agree on pricing last month" hits the archive, not
  the web; "what's their latest funding round" hits the web

**Phase B3 — in-call surfacing**
- Results appear in the overlay without stealing focus
- **verify:** typing in the foreground app is uninterrupted while results render

**Non-goals:** autonomous agents, background research, multi-hop chains beyond 3.

---

## Track C — Hardening  *(Claude builds, Codex reviews)*

Independent of A and B; can run in parallel throughout.

| Item | Verify |
|---|---|
| API keys → Keychain (`tauri-plugin-keychain` is registered but never called) | No key appears in localStorage or `secure_storage.json`; keys survive restart |
| Screenshot cost control — downscale + JPEG instead of full-res PNG | Payload for a 5K display drops >80%; vision answers unchanged on a 10-case fixture |
| Streaming STT for at least one provider | Time-to-first-token on a 30s utterance drops measurably vs. batch |
| `minimumSystemVersion` corrected 10.13 → 14.4 | Build config matches the real floor |
| Decide PostHog telemetry (ADR-002) | Decision recorded; if stripped, no network call to posthog on launch |

**Explicit non-goal:** do not attempt a general `unwrap()` cleanup. The
44 `unwrap()`s are inherited and most are unreachable in practice. Fix one only
when a test demonstrates it panicking.

---

## Sequencing

```
Track 0 ──► gate ──┬──► Track A ──► A1 ──► A2
                   ├──► Track B ──► B1 ──► B2 (needs A1) ──► B3
                   └──► Track C (parallel throughout)
```

A and C start together. B1 starts together with them; B2 waits on A1.

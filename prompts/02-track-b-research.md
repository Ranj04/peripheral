# Track B — In-call research lookup

**Builder: Codex (gpt-5.6-sol). Reviewer: Claude (Fable 5).**
Read `AGENTS.md` and `docs/04-protocol.md` first. Work only in
`../aside-track-b` on branch `track/b-research`.

## Context

This is a fork of Pluely, a macOS meeting copilot. It can already hear both
sides of a call, see the screen, and send both to an LLM.

What it cannot do: look anything up. There is **no tool calling, no function
calling, no web search, and no MCP client anywhere in the codebase.** The model
is closed-book. This track is the largest greenfield piece in the project.

The existing LLM layer is unusual and worth understanding before you touch it:
providers are stored as **curl templates** with `{{API_KEY}}`, `{{MODEL}}`,
`{{IMAGE}}` placeholders in `src/config/ai-providers.constants.ts`, parsed at
runtime by `@bany/curl-to-json` in `src/lib/functions/ai-response.function.ts`.
It's a genuinely extensible design. **Extend it; do not rewrite it into a
conventional SDK-per-provider layer.**

## Your ownership

`src/features/research/**`, `src/lib/tools/**`, and additive changes to the
provider registry. **Never touch `src-tauri/src/speaker/**`.**

## Phase B1 — tool-calling loop (do this only, then stop for review)

1. A generic tool-call loop: model requests a tool → execute → feed result back
   → repeat. Cap at 3 hops.
2. Tool definitions declared once, translated per provider (OpenAI-style
   `tools`, Anthropic-style `tools`, etc.) inside the curl-template system.
3. **Graceful degradation is a hard requirement.** Providers without tool
   support must fall back to a plain completion and log a warning. They must
   not error, and they must not silently drop the user's question.

## Success criteria — write these as tests first

1. A prompt requiring two sequential tool calls completes with both results
   incorporated.
2. A provider configured without tool support returns a plain answer and emits
   exactly one warning.
3. A tool that throws is caught; the model receives an error result and can
   recover, rather than the whole turn failing.
4. The 3-hop cap is enforced — a tool that always requests another tool
   terminates.
5. A malformed tool-call response from the model is handled without crashing.
6. `./scripts/verify.sh` is green.

## Constraints

- Extend the curl-template registry. Do not replace it.
- No new runtime dependency without justification in `docs/05-decisions.md`.
- Don't build the actual tools yet — B1 is the loop only. `web_search` and
  `search_archive` are B2, and `search_archive` depends on Track A1 landing.
- Don't touch the three completion hooks beyond what B1 requires. They're
  duplicated and ugly; that's known and it's not this track's job.

## When done

1. `./scripts/verify.sh` green
2. Commit with `feat(research): ...`
3. State plainly: what you built, what you tested, what you deliberately did
   **not** do, and anything you're unsure about. Understate rather than
   oversell — the reviewer will find gaps and it costs a round.

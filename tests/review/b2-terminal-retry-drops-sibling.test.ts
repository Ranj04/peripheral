// Review finding B2-005 (track b, round 2 — verification of the B2-004 fix).
//
// The B2-004 fix (a858e53) holds the "never drop a successful sibling"
// invariant only within a single hop. The terminal return at
// src/lib/tools/tool-loop.ts:142-149 builds the final content exclusively
// from the *current* hop's terminalContent values, so any successful result
// computed on an earlier hop is silently discarded.
//
// The path is not exotic — it is the natural continuation of the very case
// the fix targets. Hop 1: parallel [search_archive OK, web_search terminal]
// → mixed, so the loop (correctly) feeds both results back. The error result
// the model receives says "No web search was performed; do not answer the
// current-information request from memory" — the compliant reaction is to
// retry web_search. Hop 2: web_search alone throws TerminalToolError again →
// terminalResults.length === results.length → the loop returns ONLY the
// terminal message. The archive result ("We agreed on $29 per seat."),
// successfully computed one hop earlier, never reaches the caller:
// fetch-ai-with-tools.ts:78 yields result.content and nothing else.
//
// These tests fail now. They pass once the terminal return surfaces
// previously computed successful tool results alongside the terminal
// message(s); they deliberately do not pin how the two are combined.

import { describe, expect, it, vi } from "vitest";
import {
  runToolCallLoop,
  TerminalToolError,
  type ResearchTool,
} from "@/lib/tools";

const baseTool: ResearchTool = {
  name: "lookup",
  description: "Look up a value",
  inputSchema: {
    type: "object",
    properties: { query: { type: "string" } },
    required: ["query"],
  },
  execute: async () => "unused",
};

function openAIToolCalls(
  calls: Array<{ id: string; name: string; argumentsJson: string }>
) {
  return {
    choices: [
      {
        message: {
          role: "assistant",
          content: null,
          tool_calls: calls.map(({ id, name, argumentsJson }) => ({
            id,
            type: "function",
            function: { name, arguments: argumentsJson },
          })),
        },
      },
    ],
  };
}

describe("B2-005: terminal return drops successful results from earlier hops", () => {
  it("keeps the archive result when the model retries the terminal web search", async () => {
    const archiveLookup: ResearchTool = {
      ...baseTool,
      name: "search_archive",
      execute: vi.fn(async () => "We agreed on $29 per seat."),
    };
    const webLookup: ResearchTool = {
      ...baseTool,
      name: "web_search",
      execute: vi.fn(async () => {
        throw new TerminalToolError(
          "No web search was performed; do not answer the current-information request from memory."
        );
      }),
    };
    const request = vi
      .fn()
      // Hop 1: the mixed parallel hop the B2-004 fix targets.
      .mockResolvedValueOnce(
        openAIToolCalls([
          {
            id: "call-archive",
            name: "search_archive",
            argumentsJson: '{"query":"pricing"}',
          },
          {
            id: "call-web",
            name: "web_search",
            argumentsJson: '{"query":"latest funding round"}',
          },
        ])
      )
      // Hop 2: the model obeys "do not answer from memory" and retries the
      // search instead — the only tool call this hop, and terminal again.
      .mockResolvedValueOnce(
        openAIToolCalls([
          {
            id: "call-web-retry",
            name: "web_search",
            argumentsJson: '{"query":"latest funding round"}',
          },
        ])
      );

    const result = await runToolCallLoop({
      provider: { id: "openai", toolProtocol: "openai" },
      initialMessages: [
        {
          role: "user",
          content:
            "What did we agree on pricing, and what's their latest funding round?",
        },
      ],
      tools: [archiveLookup, webLookup],
      request,
      plainCompletion: vi.fn(),
    });

    // The archive half of the question was answered successfully on hop 1.
    // Whatever shape the final content takes, that answer must be in it —
    // and the honest terminal message must survive with it.
    expect(result.content).toContain("We agreed on $29 per seat.");
    expect(result.content).toContain("No web search was performed");
  });
});

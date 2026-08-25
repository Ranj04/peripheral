// Review finding B2-005 originally demonstrated that the terminal-error path
// could discard an archive result from an earlier hop. That path no longer
// exists: a missing web-search key is a precondition, so web_search must be
// absent from the model's tool list before the first hop. This replacement
// keeps the review regression test at the new structural boundary and also
// verifies that the archive half of a mixed question can still complete.

import { describe, expect, it, vi } from "vitest";
import {
  createResearchTools,
  WEB_SEARCH_UNAVAILABLE_WARNING,
} from "@/features/research";
import { runToolCallLoop } from "@/lib/tools";

function openAIToolCall(id: string, name: string, argumentsJson: string) {
  return {
    choices: [
      {
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id,
              type: "function",
              function: { name, arguments: argumentsJson },
            },
          ],
        },
      },
    ],
  };
}

function openAIText(content: string) {
  return { choices: [{ message: { role: "assistant", content } }] };
}

describe("B2-005: unavailable web search is excluded before the loop", () => {
  it("offers only archive search and preserves its result for a mixed question", async () => {
    const searchArchive = vi.fn(async () => [
      {
        messageId: "message-1",
        conversationId: "conversation-1",
        conversationTitle: "Pricing review",
        role: "assistant" as const,
        timestamp: Date.UTC(2026, 6, 18, 16, 30),
        snippet: "We agreed on $29 per seat.",
        rank: -4.2,
      },
    ]);
    const warning = vi.fn();
    const fetcher = vi.fn();
    const tools = await createResearchTools({
      searchArchive,
      fetcher,
      getWebSearchApiKey: () => null,
      logger: { warn: warning },
    });
    const request = vi
      .fn()
      .mockImplementationOnce(async ({ tools: offeredTools }) => {
        expect(JSON.stringify(offeredTools)).toContain("search_archive");
        expect(JSON.stringify(offeredTools)).not.toContain("web_search");
        return openAIToolCall(
          "call-archive",
          "search_archive",
          '{"query":"pricing"}'
        );
      })
      .mockImplementationOnce(async ({ messages, tools: offeredTools }) => {
        expect(JSON.stringify(offeredTools)).not.toContain("web_search");
        expect(JSON.stringify(messages)).toContain("We agreed on $29 per seat.");
        return openAIText("We agreed on $29 per seat.");
      });

    const result = await runToolCallLoop({
      provider: { id: "openai", toolProtocol: "openai" },
      initialMessages: [
        {
          role: "user",
          content:
            "What did we agree on pricing, and what's their latest funding round?",
        },
      ],
      tools,
      request,
      plainCompletion: vi.fn(),
    });

    expect(result).toEqual({
      content: "We agreed on $29 per seat.",
      hops: 1,
      termination: "completed",
    });
    expect(searchArchive).toHaveBeenCalledOnce();
    expect(fetcher).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledWith(WEB_SEARCH_UNAVAILABLE_WARNING);
  });
});

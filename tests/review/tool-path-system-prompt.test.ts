// Review finding B1-001 (track b, round 1).
//
// The plain completion path always sends buildEnhancedSystemPrompt(systemPrompt)
// as the system prompt — base prompt + the user's response-length prompt + the
// user's language prompt + MARKDOWN_FORMATTING_INSTRUCTIONS
// (src/lib/functions/ai-response.function.ts:192, :18-44).
//
// The tool-protocol path replaces {{SYSTEM_PROMPT}} with the raw, un-enhanced
// prompt (src/lib/tools/curl-tool-transport.ts:118). Once RESEARCH_TOOLS is
// non-empty (B2), every tool-capable turn silently loses the user's language
// and response-length settings and the markdown formatting contract, while
// degraded providers keep them. These tests fail now and pass once the tool
// transport sends the same enhanced prompt the plain path sends.

import { afterEach, describe, expect, it, vi } from "vitest";
import { AI_PROVIDERS } from "@/config";
import { MARKDOWN_FORMATTING_INSTRUCTIONS } from "@/config/constants";
import { fetchAIResponseWithTools, type ResearchTool } from "@/lib/tools";

const lookupTool: ResearchTool = {
  name: "lookup",
  description: "Look up a value",
  inputSchema: { type: "object" },
  execute: async () => "unused",
};

afterEach(() => {
  vi.unstubAllGlobals();
});

async function drain(iterable: AsyncIterable<string>): Promise<string> {
  let content = "";
  for await (const chunk of iterable) {
    content += chunk;
  }
  return content;
}

describe("tool-path system prompt parity (B1-001)", () => {
  it("sends the enhanced system prompt on the OpenAI tool path", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "done" } }],
          }),
          { status: 200 }
        )
    );
    vi.stubGlobal("fetch", fetcher);
    const provider = AI_PROVIDERS.find(({ id }) => id === "openai");
    expect(provider).toBeDefined();

    await drain(
      fetchAIResponseWithTools({
        provider,
        selectedProvider: {
          provider: "openai",
          variables: { api_key: "secret", model: "test-model" },
        },
        systemPrompt: "Answer as a pirate.",
        userMessage: "hello",
        tools: [lookupTool],
      })
    );

    expect(fetcher).toHaveBeenCalledOnce();
    const body = JSON.parse(fetcher.mock.calls[0][1].body as string);
    const systemMessage = body.messages.find(
      (message: { role: string }) => message.role === "system"
    );
    expect(systemMessage?.content).toContain("Answer as a pirate.");
    expect(systemMessage?.content).toContain(MARKDOWN_FORMATTING_INSTRUCTIONS);
  });

  it("sends the enhanced system prompt on the Anthropic tool path", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ content: [{ type: "text", text: "done" }] }),
          { status: 200 }
        )
    );
    vi.stubGlobal("fetch", fetcher);
    const provider = AI_PROVIDERS.find(({ id }) => id === "claude");
    expect(provider).toBeDefined();

    await drain(
      fetchAIResponseWithTools({
        provider,
        selectedProvider: {
          provider: "claude",
          variables: { api_key: "secret", model: "test-model" },
        },
        systemPrompt: "Answer as a pirate.",
        userMessage: "hello",
        tools: [lookupTool],
      })
    );

    expect(fetcher).toHaveBeenCalledOnce();
    const body = JSON.parse(fetcher.mock.calls[0][1].body as string);
    expect(body.system).toContain("Answer as a pirate.");
    expect(body.system).toContain(MARKDOWN_FORMATTING_INSTRUCTIONS);
  });
});

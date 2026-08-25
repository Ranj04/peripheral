import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createResearchTools,
  getSelectedPerplexityApiKey,
  RESEARCH_TOOLS,
  WEB_SEARCH_UNAVAILABLE_MESSAGE,
} from "@/features/research";
import { runToolCallLoop } from "@/lib/tools";
import type { TranscriptSearchResult } from "@/features/archive/query";
import { AI_PROVIDERS } from "@/config";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";

vi.mock("@tauri-apps/plugin-http", () => ({ fetch: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(tauriFetch).mockReset();
});

function openAIToolCall(name: string, input: Record<string, unknown>) {
  return {
    choices: [
      {
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: `call-${name}`,
              type: "function",
              function: { name, arguments: JSON.stringify(input) },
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

describe("research search tools", () => {
  it("routes a prior pricing agreement to the archive without a network call", async () => {
    const archiveResult: TranscriptSearchResult = {
      messageId: "message-1",
      conversationId: "conversation-1",
      conversationTitle: "Pricing review",
      role: "assistant",
      timestamp: Date.UTC(2026, 6, 18, 16, 30),
      snippet: "We \u0002agreed\u0003 on $29 per seat.",
      rank: -4.2,
    };
    const searchArchive = vi.fn(async () => [archiveResult]);
    const fetcher = vi.fn();
    const tools = createResearchTools({
      searchArchive,
      fetcher,
      getWebSearchApiKey: () => "perplexity-key",
    });
    const prompt = "what did we agree on pricing last month";
    const request = vi
      .fn()
      .mockResolvedValueOnce(
        openAIToolCall("search_archive", { query: "pricing" })
      )
      .mockImplementationOnce(async ({ messages }) => {
        const toolResult = JSON.stringify(messages);
        expect(toolResult).toContain("Pricing review");
        expect(toolResult).toContain("We agreed on $29 per seat.");
        expect(toolResult).toContain("2026-07-18T16:30:00.000Z");
        return openAIText("We agreed on $29 per seat.");
      });

    const result = await runToolCallLoop({
      provider: { id: "openai", toolProtocol: "openai" },
      prompt,
      initialMessages: [{ role: "user", content: prompt }],
      tools,
      request,
      plainCompletion: vi.fn(),
    });

    expect(result.content).toBe("We agreed on $29 per seat.");
    expect(searchArchive).toHaveBeenCalledWith("pricing", 5);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("routes a latest funding question to the web, not the archive", async () => {
    const searchArchive = vi.fn();
    const fetcher = vi.fn(async () =>
      new Response(
        JSON.stringify({
          results: [
            {
              title: "Acme raises a Series C",
              url: "https://example.com/acme-series-c",
              snippet: "Acme raised $80 million in its latest funding round.",
              date: "2026-08-20",
              last_updated: "2026-08-21",
            },
          ],
        }),
        { status: 200 }
      )
    );
    const tools = createResearchTools({
      searchArchive,
      fetcher,
      getWebSearchApiKey: () => "perplexity-key",
    });
    const prompt = "what's their latest funding round";
    const request = vi
      .fn()
      .mockResolvedValueOnce(
        openAIToolCall("web_search", { query: "Acme latest funding round" })
      )
      .mockImplementationOnce(async ({ messages }) => {
        const toolResult = JSON.stringify(messages);
        expect(toolResult).toContain("Acme raises a Series C");
        expect(toolResult).toContain("https://example.com/acme-series-c");
        expect(toolResult).toContain("2026-08-20");
        return openAIText("Acme's latest round was an $80 million Series C.");
      });

    const result = await runToolCallLoop({
      provider: { id: "openai", toolProtocol: "openai" },
      prompt,
      initialMessages: [{ role: "user", content: prompt }],
      tools,
      request,
      plainCompletion: vi.fn(),
    });

    expect(result.content).toContain("$80 million Series C");
    expect(searchArchive).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledWith(
      "https://api.perplexity.ai/search",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer perplexity-key",
        }),
      })
    );
  });

  it("registers both tools with mutually scoped routing descriptions", () => {
    const tools = createResearchTools({
      searchArchive: vi.fn(),
      fetcher: vi.fn(),
      getWebSearchApiKey: vi.fn(),
    });

    expect(tools.map(({ name }) => name)).toEqual([
      "search_archive",
      "web_search",
    ]);
    expect(tools[0].description).toMatch(/past meetings|prior conversations/i);
    expect(tools[1].description).toMatch(/current|latest/i);
    expect(RESEARCH_TOOLS.map(({ name }) => name)).toEqual([
      "search_archive",
      "web_search",
    ]);
    expect(
      AI_PROVIDERS.find(({ id }) => id === "perplexity")
    ).not.toHaveProperty("toolProtocol");
  });

  it("reads the web key through storage only for the selected Perplexity provider", () => {
    const getItem = vi.fn(() =>
      JSON.stringify({
        provider: "perplexity",
        variables: { api_key: " stored-key " },
      })
    );
    vi.stubGlobal("window", {});
    vi.stubGlobal("localStorage", { getItem });

    expect(getSelectedPerplexityApiKey()).toBe("stored-key");
    expect(getItem).toHaveBeenCalledWith("curl_selected_ai_provider");
  });

  it("uses Tauri HTTP rather than the webview fetch by default", async () => {
    const webviewFetch = vi.fn(() => {
      throw new Error("CORS blocked");
    });
    vi.stubGlobal("fetch", webviewFetch);
    vi.mocked(tauriFetch).mockResolvedValue(
      new Response(JSON.stringify({ results: [] }), { status: 200 })
    );
    const tools = createResearchTools({
      searchArchive: vi.fn(),
      getWebSearchApiKey: () => "perplexity-key",
    });

    await expect(
      tools.find(({ name }) => name === "web_search")?.execute({
        query: "latest funding round",
      })
    ).resolves.toMatchObject({ source: "web" });

    expect(tauriFetch).toHaveBeenCalledOnce();
    expect(webviewFetch).not.toHaveBeenCalled();
  });

  it("ends the loop honestly when web search has no configured key", async () => {
    const fetcher = vi.fn();
    const tools = createResearchTools({
      searchArchive: vi.fn(),
      fetcher,
      getWebSearchApiKey: () => null,
    });
    const request = vi
      .fn()
      .mockResolvedValueOnce(
        openAIToolCall("web_search", { query: "latest funding round" })
      );

    const result = await runToolCallLoop({
      provider: { id: "openai", toolProtocol: "openai" },
      initialMessages: [{ role: "user", content: "latest funding round" }],
      tools,
      request,
      plainCompletion: vi.fn(),
    });

    expect(result).toEqual({
      content: WEB_SEARCH_UNAVAILABLE_MESSAGE,
      hops: 1,
      termination: "terminal_tool_error",
    });
    expect(request).toHaveBeenCalledOnce();
    expect(fetcher).not.toHaveBeenCalled();
  });
});

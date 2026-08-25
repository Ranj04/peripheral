import { afterEach, describe, expect, it, vi } from "vitest";
import { AI_PROVIDERS } from "@/config";
import {
  createCurlToolTransport,
  fetchAIResponseWithTools,
} from "@/lib/tools";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createCurlToolTransport", () => {
  it("keeps the curl template as the request source and injects tool fields", async () => {
    const fetcher = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "done" } }],
        }),
        { status: 200 }
      )
    );
    const provider = AI_PROVIDERS.find(({ id }) => id === "openai");
    expect(provider).toBeDefined();

    const transport = createCurlToolTransport({
      provider: provider!,
      selectedProvider: {
        provider: "openai",
        variables: { api_key: "secret", model: "test-model" },
      },
      systemPrompt: "Be concise",
      history: [],
      userMessage: "Research this",
      imagesBase64: [],
      fetcher,
    });
    const messages = [
      ...transport.initialMessages,
      { role: "tool", tool_call_id: "call-1", content: '"result"' },
    ];
    const tools = [
      {
        type: "function",
        function: {
          name: "lookup",
          description: "Look up a value",
          parameters: { type: "object" },
        },
      },
    ];

    await transport.request({ protocol: "openai", messages, tools });

    expect(fetcher).toHaveBeenCalledOnce();
    const [url, request] = fetcher.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect(request.headers).toMatchObject({
      Authorization: "Bearer secret",
      "Content-Type": "application/json",
    });
    expect(JSON.parse(request.body as string)).toMatchObject({
      model: "test-model",
      messages,
      tools,
      stream: false,
    });
    expect(JSON.stringify(transport.initialMessages)).toContain(
      "Research this"
    );
  });

  it("composes the curl transport with the tool loop", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: [
                    {
                      id: "call-1",
                      type: "function",
                      function: {
                        name: "lookup",
                        arguments: '{"query":"composed"}',
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        )
      )
      .mockImplementationOnce(async (_url, request) => {
        expect(request?.body).toContain("composed-result");
        return new Response(
          JSON.stringify({
            choices: [
              { message: { role: "assistant", content: "Composed answer" } },
            ],
          }),
          { status: 200 }
        );
      });
    vi.stubGlobal("fetch", fetcher);
    const provider = AI_PROVIDERS.find(({ id }) => id === "openai");

    let content = "";
    for await (const chunk of fetchAIResponseWithTools({
      provider,
      selectedProvider: {
        provider: "openai",
        variables: { api_key: "secret", model: "test-model" },
      },
      userMessage: "Use the composed loop",
      tools: [
        {
          name: "lookup",
          description: "Look up a value",
          inputSchema: { type: "object" },
          execute: async ({ query }) => `${query}-result`,
        },
      ],
    })) {
      content += chunk;
    }

    expect(content).toBe("Composed answer");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

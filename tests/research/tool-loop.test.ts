import { describe, expect, it, vi } from "vitest";
import {
  MAX_TOOL_HOPS,
  runToolCallLoop,
  TerminalToolError,
  translateToolDefinitions,
  type ResearchTool,
} from "@/lib/tools";

const lookupTool: ResearchTool = {
  name: "lookup",
  description: "Look up a value",
  inputSchema: {
    type: "object",
    properties: { query: { type: "string" } },
    required: ["query"],
  },
  execute: vi.fn(async ({ query }) => `${query}-result`),
};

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

function openAIParallelToolCalls(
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

function openAIText(content: string) {
  return { choices: [{ message: { role: "assistant", content } }] };
}

describe("runToolCallLoop", () => {
  it("completes a prompt requiring two sequential tool calls", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(
        openAIToolCall("call-1", "lookup", '{"query":"first"}')
      )
      .mockImplementationOnce(async ({ messages }) => {
        expect(JSON.stringify(messages)).toContain("first-result");
        return openAIToolCall("call-2", "lookup", '{"query":"second"}');
      })
      .mockImplementationOnce(async ({ messages }) => {
        const serialized = JSON.stringify(messages);
        expect(serialized).toContain("first-result");
        expect(serialized).toContain("second-result");
        return openAIText("Used first-result and second-result.");
      });

    const result = await runToolCallLoop({
      provider: { id: "openai", toolProtocol: "openai" },
      initialMessages: [{ role: "user", content: "Look up both values" }],
      tools: [lookupTool],
      request,
      plainCompletion: vi.fn(),
    });

    expect(result).toEqual({
      content: "Used first-result and second-result.",
      hops: 2,
      termination: "completed",
    });
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("uses plain completion and warns exactly once without tool support", async () => {
    const warning = vi.fn();
    const plainCompletion = vi.fn(async (prompt: string) =>
      `Plain answer to: ${prompt}`
    );
    const request = vi.fn();

    const result = await runToolCallLoop({
      provider: { id: "legacy-provider" },
      prompt: "Do not lose this question",
      initialMessages: [
        { role: "user", content: "Do not lose this question" },
      ],
      tools: [lookupTool],
      request,
      plainCompletion,
      logger: { warn: warning },
    });

    expect(result.content).toBe("Plain answer to: Do not lose this question");
    expect(result.termination).toBe("plain_completion");
    expect(plainCompletion).toHaveBeenCalledOnce();
    expect(plainCompletion).toHaveBeenCalledWith("Do not lose this question");
    expect(request).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledOnce();
  });

  it("feeds a thrown tool error back to the model so it can recover", async () => {
    const failingTool: ResearchTool = {
      ...lookupTool,
      name: "unstable_lookup",
      execute: vi.fn(async () => {
        throw new Error("service unavailable");
      }),
    };
    const request = vi
      .fn()
      .mockResolvedValueOnce(
        openAIToolCall("call-1", "unstable_lookup", "{}")
      )
      .mockImplementationOnce(async ({ messages }) => {
        const serialized = JSON.stringify(messages);
        expect(serialized).toContain("service unavailable");
        expect(serialized).toContain("error");
        return openAIText("I recovered without that lookup.");
      });

    const result = await runToolCallLoop({
      provider: { id: "openai", toolProtocol: "openai" },
      initialMessages: [{ role: "user", content: "Try the lookup" }],
      tools: [failingTool],
      request,
      plainCompletion: vi.fn(),
    });

    expect(result.content).toBe("I recovered without that lookup.");
    expect(result.termination).toBe("completed");
  });

  it("returns a terminal tool error without asking the model to improvise", async () => {
    const unavailableTool: ResearchTool = {
      ...lookupTool,
      name: "current_lookup",
      execute: vi.fn(async () => {
        throw new TerminalToolError(
          "Current lookup is unavailable; no lookup was performed."
        );
      }),
    };
    const request = vi
      .fn()
      .mockResolvedValueOnce(openAIToolCall("call-1", "current_lookup", "{}"));

    const result = await runToolCallLoop({
      provider: { id: "openai", toolProtocol: "openai" },
      initialMessages: [{ role: "user", content: "What is current?" }],
      tools: [unavailableTool],
      request,
      plainCompletion: vi.fn(),
    });

    expect(result).toEqual({
      content: "Current lookup is unavailable; no lookup was performed.",
      hops: 1,
      termination: "terminal_tool_error",
    });
    expect(request).toHaveBeenCalledOnce();
  });

  it("keeps successful sibling results when a parallel tool call fails terminally", async () => {
    const archiveLookup: ResearchTool = {
      ...lookupTool,
      name: "search_archive",
      execute: vi.fn(async () => "We agreed on $29 per seat."),
    };
    const webLookup: ResearchTool = {
      ...lookupTool,
      name: "web_search",
      execute: vi.fn(async () => {
        throw new TerminalToolError(
          "No web search was performed; do not answer the current-information request from memory."
        );
      }),
    };
    const request = vi
      .fn()
      .mockResolvedValueOnce(
        openAIParallelToolCalls([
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
      .mockImplementationOnce(async ({ messages }) => {
        const serialized = JSON.stringify(messages);
        expect(serialized).toContain("We agreed on $29 per seat.");
        expect(serialized).toContain("No web search was performed");
        expect(serialized).toContain(
          "do not answer the current-information request from memory"
        );
        return openAIText(
          "We agreed on $29 per seat. I could not search the latest funding round."
        );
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
      tools: [archiveLookup, webLookup],
      request,
      plainCompletion: vi.fn(),
    });

    expect(result).toEqual({
      content:
        "We agreed on $29 per seat. I could not search the latest funding round.",
      hops: 1,
      termination: "completed",
    });
    expect(archiveLookup.execute).toHaveBeenCalledOnce();
    expect(webLookup.execute).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("terminates a model that always requests another tool at three hops", async () => {
    const execute = vi.fn(async () => "another-result");
    const request = vi.fn(async () =>
      openAIToolCall(
        `call-${request.mock.calls.length}`,
        "lookup",
        '{"query":"again"}'
      )
    );

    const result = await runToolCallLoop({
      provider: { id: "openai", toolProtocol: "openai" },
      initialMessages: [{ role: "user", content: "Keep looking" }],
      tools: [{ ...lookupTool, execute }],
      request,
      plainCompletion: vi.fn(),
    });

    expect(result.termination).toBe("max_hops");
    expect(result.hops).toBe(MAX_TOOL_HOPS);
    expect(request).toHaveBeenCalledTimes(MAX_TOOL_HOPS);
    expect(execute).toHaveBeenCalledTimes(MAX_TOOL_HOPS);
  });

  it("turns a malformed tool call into an error result instead of crashing", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(openAIToolCall("call-1", "lookup", "{not-json"))
      .mockImplementationOnce(async ({ messages }) => {
        const serialized = JSON.stringify(messages);
        expect(serialized).toContain("Malformed arguments");
        return openAIText("Recovered from the malformed call.");
      });

    await expect(
      runToolCallLoop({
        provider: { id: "openai", toolProtocol: "openai" },
        initialMessages: [{ role: "user", content: "Look something up" }],
        tools: [lookupTool],
        request,
        plainCompletion: vi.fn(),
      })
    ).resolves.toMatchObject({
      content: "Recovered from the malformed call.",
      termination: "completed",
    });
  });

  it("round-trips Anthropic tool_use and tool_result content blocks", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce({
        content: [
          {
            type: "tool_use",
            id: "toolu-1",
            name: "lookup",
            input: { query: "anthropic" },
          },
        ],
      })
      .mockImplementationOnce(async ({ messages }) => {
        expect(messages.at(-1)).toEqual({
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu-1",
              content: '"anthropic-result"',
            },
          ],
        });
        return { content: [{ type: "text", text: "Anthropic completed." }] };
      });

    const result = await runToolCallLoop({
      provider: { id: "claude", toolProtocol: "anthropic" },
      initialMessages: [{ role: "user", content: "Look this up" }],
      tools: [lookupTool],
      request,
      plainCompletion: vi.fn(),
    });

    expect(result.content).toBe("Anthropic completed.");
    expect(result.hops).toBe(1);
  });
});

describe("translateToolDefinitions", () => {
  it("translates one declaration to OpenAI and Anthropic formats", () => {
    expect(translateToolDefinitions("openai", [lookupTool])).toEqual([
      {
        type: "function",
        function: {
          name: "lookup",
          description: "Look up a value",
          parameters: lookupTool.inputSchema,
        },
      },
    ]);

    expect(translateToolDefinitions("anthropic", [lookupTool])).toEqual([
      {
        name: "lookup",
        description: "Look up a value",
        input_schema: lookupTool.inputSchema,
      },
    ]);
  });
});

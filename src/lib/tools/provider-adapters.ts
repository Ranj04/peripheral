import type {
  NormalizedToolCall,
  NormalizedToolResult,
  ParsedToolResponse,
  ResearchTool,
  ToolInput,
  ToolProtocol,
} from "./types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseInput(value: unknown, label: string): {
  input?: ToolInput;
  error?: string;
} {
  if (!isRecord(value)) {
    return { error: `Malformed arguments for ${label}: expected an object` };
  }

  return { input: value };
}

function parseOpenAICall(value: unknown, index: number): NormalizedToolCall {
  const fallbackId = `malformed-tool-call-${index + 1}`;
  if (!isRecord(value)) {
    return { id: fallbackId, error: "Malformed tool call: expected an object" };
  }

  const id = typeof value.id === "string" ? value.id : fallbackId;
  if (!isRecord(value.function)) {
    return { id, error: "Malformed tool call: missing function" };
  }

  const name =
    typeof value.function.name === "string" ? value.function.name : undefined;
  if (!name) {
    return { id, error: "Malformed tool call: missing function name" };
  }

  if (typeof value.function.arguments !== "string") {
    return {
      id,
      name,
      error: `Malformed arguments for ${name}: expected a JSON string`,
    };
  }

  try {
    const parsed = JSON.parse(value.function.arguments) as unknown;
    return { id, name, ...parseInput(parsed, name) };
  } catch (error) {
    const detail = error instanceof Error ? error.message : "invalid JSON";
    return { id, name, error: `Malformed arguments for ${name}: ${detail}` };
  }
}

function parseOpenAIResponse(response: unknown): ParsedToolResponse {
  if (!isRecord(response) || !Array.isArray(response.choices)) {
    return {
      assistantMessage: null,
      content: "",
      toolCalls: [],
      malformed: "OpenAI response did not contain choices",
    };
  }

  const choice = response.choices[0];
  if (!isRecord(choice) || !isRecord(choice.message)) {
    return {
      assistantMessage: null,
      content: "",
      toolCalls: [],
      malformed: "OpenAI response did not contain a message",
    };
  }

  const message = choice.message;
  const content = typeof message.content === "string" ? message.content : "";
  if (message.tool_calls !== undefined && !Array.isArray(message.tool_calls)) {
    return {
      assistantMessage: message,
      content,
      toolCalls: [],
      malformed: "OpenAI message contained malformed tool_calls",
    };
  }

  return {
    assistantMessage: message,
    content,
    toolCalls: Array.isArray(message.tool_calls)
      ? message.tool_calls.map(parseOpenAICall)
      : [],
  };
}

function parseAnthropicCall(
  value: Record<string, unknown>,
  index: number
): NormalizedToolCall {
  const id =
    typeof value.id === "string"
      ? value.id
      : `malformed-tool-call-${index + 1}`;
  const name = typeof value.name === "string" ? value.name : undefined;
  if (!name) {
    return { id, error: "Malformed tool call: missing tool name" };
  }

  return { id, name, ...parseInput(value.input, name) };
}

function parseAnthropicResponse(response: unknown): ParsedToolResponse {
  if (!isRecord(response) || !Array.isArray(response.content)) {
    return {
      assistantMessage: null,
      content: "",
      toolCalls: [],
      malformed: "Anthropic response did not contain content blocks",
    };
  }

  const text: string[] = [];
  const calls: NormalizedToolCall[] = [];
  for (const block of response.content) {
    if (!isRecord(block)) {
      return {
        assistantMessage: { role: "assistant", content: response.content },
        content: text.join(""),
        toolCalls: calls,
        malformed: "Anthropic response contained a malformed content block",
      };
    }

    if (block.type === "text" && typeof block.text === "string") {
      text.push(block.text);
    } else if (block.type === "tool_use") {
      calls.push(parseAnthropicCall(block, calls.length));
    }
  }

  return {
    assistantMessage: { role: "assistant", content: response.content },
    content: text.join(""),
    toolCalls: calls,
  };
}

export function translateToolDefinitions(
  protocol: ToolProtocol,
  tools: ResearchTool[]
): unknown[] {
  if (protocol === "anthropic") {
    return tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.inputSchema,
    }));
  }

  return tools.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    },
  }));
}

export function parseToolResponse(
  protocol: ToolProtocol,
  response: unknown
): ParsedToolResponse {
  return protocol === "anthropic"
    ? parseAnthropicResponse(response)
    : parseOpenAIResponse(response);
}

export function appendToolResults(
  protocol: ToolProtocol,
  messages: unknown[],
  assistantMessage: unknown,
  results: NormalizedToolResult[]
): unknown[] {
  if (protocol === "anthropic") {
    return [
      ...messages,
      assistantMessage,
      {
        role: "user",
        content: results.map((result) => ({
          type: "tool_result",
          tool_use_id: result.id,
          content: result.content,
          ...(result.isError ? { is_error: true } : {}),
        })),
      },
    ];
  }

  return [
    ...messages,
    assistantMessage,
    ...results.map((result) => ({
      role: "tool",
      tool_call_id: result.id,
      content: result.content,
    })),
  ];
}

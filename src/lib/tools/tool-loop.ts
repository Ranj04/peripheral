import {
  appendToolResults,
  parseToolResponse,
  translateToolDefinitions,
} from "./provider-adapters";
import { TerminalToolError } from "./types";
import type {
  NormalizedToolCall,
  NormalizedToolResult,
  ResearchTool,
  ToolCallLoopOptions,
  ToolLoopResult,
} from "./types";

export const MAX_TOOL_HOPS = 3;
export const MAX_TOOL_HOPS_MESSAGE =
  "Tool call limit reached before the model produced a final answer.";
export const MALFORMED_TOOL_RESPONSE_MESSAGE =
  "The model returned a malformed tool response.";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function serializeResult(value: unknown): string {
  const serialized = JSON.stringify(value);
  return serialized === undefined ? String(value) : serialized;
}

async function executeToolCall(
  call: NormalizedToolCall,
  tools: Map<string, ResearchTool>
): Promise<NormalizedToolResult> {
  const name = call.name ?? "unknown";
  if (call.error) {
    return {
      id: call.id,
      name,
      content: serializeResult({ error: call.error }),
      isError: true,
    };
  }

  const tool = call.name ? tools.get(call.name) : undefined;
  if (!tool) {
    return {
      id: call.id,
      name,
      content: serializeResult({ error: `Unknown tool: ${name}` }),
      isError: true,
    };
  }

  try {
    return {
      id: call.id,
      name,
      content: serializeResult(await tool.execute(call.input ?? {})),
      isError: false,
    };
  } catch (error) {
    const message = errorMessage(error);
    return {
      id: call.id,
      name,
      content: serializeResult({
        error: `Tool ${name} failed: ${message}`,
      }),
      isError: true,
      ...(error instanceof TerminalToolError
        ? { terminalContent: message }
        : {}),
    };
  }
}

export async function runToolCallLoop({
  provider,
  prompt = "",
  initialMessages,
  tools,
  request,
  plainCompletion,
  logger = console,
  maxHops = MAX_TOOL_HOPS,
}: ToolCallLoopOptions): Promise<ToolLoopResult> {
  if (tools.length === 0) {
    return {
      content: await plainCompletion(prompt),
      hops: 0,
      termination: "plain_completion",
    };
  }

  const protocol = provider.toolProtocol;
  if (!protocol) {
    logger.warn(
      `Provider ${provider.id ?? "unknown"} does not support tool calls; using plain completion.`
    );
    return {
      content: await plainCompletion(prompt),
      hops: 0,
      termination: "plain_completion",
    };
  }

  const availableTools = new Map(tools.map((tool) => [tool.name, tool]));
  const translatedTools = translateToolDefinitions(protocol, tools);
  let messages = [...initialMessages];
  let hops = 0;

  while (hops < maxHops) {
    const response = await request({
      protocol,
      messages,
      tools: translatedTools,
    });
    const parsed = parseToolResponse(protocol, response);

    if (parsed.malformed) {
      return {
        content: parsed.content || MALFORMED_TOOL_RESPONSE_MESSAGE,
        hops,
        termination: "malformed_response",
      };
    }

    if (parsed.toolCalls.length === 0) {
      return {
        content: parsed.content,
        hops,
        termination: "completed",
      };
    }

    const results = await Promise.all(
      parsed.toolCalls.map((call) => executeToolCall(call, availableTools))
    );
    const terminalResults = results.filter(
      (result) => result.terminalContent !== undefined
    );
    if (terminalResults.length === results.length) {
      return {
        content: terminalResults
          .map((result) => result.terminalContent)
          .join("\n\n"),
        hops: hops + 1,
        termination: "terminal_tool_error",
      };
    }
    messages = appendToolResults(
      protocol,
      messages,
      parsed.assistantMessage,
      results
    );
    hops += 1;
  }

  return {
    content: MAX_TOOL_HOPS_MESSAGE,
    hops,
    termination: "max_hops",
  };
}

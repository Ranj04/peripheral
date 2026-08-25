export type ToolProtocol = "openai" | "anthropic";

export type JsonSchema = Record<string, unknown>;
export type ToolInput = Record<string, unknown>;

export class TerminalToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TerminalToolError";
  }
}

export interface ResearchTool {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  execute: (input: ToolInput) => unknown | Promise<unknown>;
}

export interface ToolProvider {
  id?: string;
  toolProtocol?: ToolProtocol;
}

export interface ToolModelRequest {
  protocol: ToolProtocol;
  messages: unknown[];
  tools: unknown[];
}

export type ToolModelRequester = (
  request: ToolModelRequest
) => Promise<unknown>;

export type ToolLoopTermination =
  | "completed"
  | "plain_completion"
  | "max_hops"
  | "malformed_response"
  | "terminal_tool_error";

export interface ToolLoopResult {
  content: string;
  hops: number;
  termination: ToolLoopTermination;
}

export interface ToolLoopLogger {
  warn: (message: string) => void;
}

export interface ToolCallLoopOptions {
  provider: ToolProvider;
  prompt?: string;
  initialMessages: unknown[];
  tools: ResearchTool[];
  request: ToolModelRequester;
  plainCompletion: (prompt: string) => Promise<string>;
  logger?: ToolLoopLogger;
  maxHops?: number;
}

export interface NormalizedToolCall {
  id: string;
  name?: string;
  input?: ToolInput;
  error?: string;
}

export interface NormalizedToolResult {
  id: string;
  name: string;
  content: string;
  isError: boolean;
  terminalContent?: string;
}

export interface ParsedToolResponse {
  assistantMessage: unknown;
  content: string;
  toolCalls: NormalizedToolCall[];
  malformed?: string;
}

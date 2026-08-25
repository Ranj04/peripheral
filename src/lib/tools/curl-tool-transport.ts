import curl2Json from "@bany/curl-to-json";
import type { Message, TYPE_PROVIDER } from "@/types";
import {
  buildDynamicMessages,
  deepVariableReplacer,
  extractVariables,
} from "@/lib/functions/common.function";
import type { ToolModelRequester, ToolProtocol } from "./types";

interface ParsedCurl {
  url?: string;
  method?: string;
  header?: Record<string, string>;
  data?: unknown;
}

interface ToolAwareProvider extends TYPE_PROVIDER {
  toolProtocol?: ToolProtocol;
}

export interface CurlToolTransportOptions {
  provider: TYPE_PROVIDER;
  selectedProvider: {
    provider: string;
    variables: Record<string, string>;
  };
  systemPrompt?: string;
  history?: Message[];
  userMessage: string;
  imagesBase64?: string[];
  signal?: AbortSignal;
  fetcher?: typeof fetch;
}

export interface CurlToolTransport {
  initialMessages: unknown[];
  request: ToolModelRequester;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseCurl(curl: string): ParsedCurl {
  try {
    return curl2Json(curl) as ParsedCurl;
  } catch (error) {
    throw new Error(
      `Failed to parse curl for tool request: ${
        error instanceof Error ? error.message : "Unknown error"
      }`
    );
  }
}

export function getToolProtocol(
  provider: TYPE_PROVIDER | undefined
): ToolProtocol | undefined {
  const protocol = (provider as ToolAwareProvider | undefined)?.toolProtocol;
  return protocol === "openai" || protocol === "anthropic"
    ? protocol
    : undefined;
}

export function createCurlToolTransport({
  provider,
  selectedProvider,
  systemPrompt,
  history = [],
  userMessage,
  imagesBase64 = [],
  signal,
  fetcher = fetch,
}: CurlToolTransportOptions): CurlToolTransport {
  if (!userMessage) {
    throw new Error("User message is required");
  }
  if (imagesBase64.length > 0 && !provider.curl.includes("{{IMAGE}}")) {
    throw new Error(
      `Provider ${provider.id ?? "unknown"} does not support image input`
    );
  }

  const curlJson = parseCurl(provider.curl);
  const requiredVariables = extractVariables(provider.curl);
  for (const { key } of requiredVariables) {
    if (!selectedProvider.variables[key]?.trim()) {
      throw new Error(
        `Missing required variable: ${key}. Please configure it in settings.`
      );
    }
  }

  if (!isRecord(curlJson.data)) {
    throw new Error("Tool-capable curl template must contain a JSON body");
  }

  const messagesKey = Object.keys(curlJson.data).find((key) =>
    ["messages", "contents", "conversation", "history"].includes(key)
  );
  if (!messagesKey || !Array.isArray(curlJson.data[messagesKey])) {
    throw new Error("Tool-capable curl template must contain a messages array");
  }

  const dynamicMessages = buildDynamicMessages(
    curlJson.data[messagesKey],
    history,
    userMessage,
    imagesBase64
  );
  const variables = {
    ...Object.fromEntries(
      Object.entries(selectedProvider.variables).map(([key, value]) => [
        key.toUpperCase(),
        value,
      ])
    ),
    SYSTEM_PROMPT: systemPrompt ?? "",
  };
  const baseBody = deepVariableReplacer(
    { ...curlJson.data, [messagesKey]: dynamicMessages },
    variables
  ) as Record<string, unknown>;
  const initialMessages = baseBody[messagesKey];
  if (!Array.isArray(initialMessages)) {
    throw new Error("Failed to build messages for tool request");
  }

  const url = deepVariableReplacer(curlJson.url ?? "", variables) as string;
  const headers = deepVariableReplacer(
    curlJson.header ?? {},
    variables
  ) as Record<string, string>;
  headers["Content-Type"] = "application/json";
  const method = curlJson.method ?? "POST";

  return {
    initialMessages,
    request: async ({ messages, tools }) => {
      const body = {
        ...baseBody,
        [messagesKey]: messages,
        tools,
        stream: false,
      };
      const response = await fetcher(url, {
        method,
        headers,
        body: method === "GET" ? undefined : JSON.stringify(body),
        signal,
      });

      if (!response.ok) {
        let detail = "";
        try {
          detail = await response.text();
        } catch {
          // Keep the status-only error if the response body cannot be read.
        }
        throw new Error(
          `Tool request failed: ${response.status} ${response.statusText}${
            detail ? ` - ${detail}` : ""
          }`
        );
      }

      try {
        return await response.json();
      } catch (error) {
        throw new Error(
          `Failed to parse tool response: ${
            error instanceof Error ? error.message : "Unknown error"
          }`
        );
      }
    },
  };
}

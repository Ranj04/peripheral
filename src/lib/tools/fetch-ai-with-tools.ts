import type { Message, TYPE_PROVIDER } from "@/types";
import { fetchAIResponse } from "@/lib/functions/ai-response.function";
import {
  createCurlToolTransport,
  getToolProtocol,
} from "./curl-tool-transport";
import { runToolCallLoop } from "./tool-loop";
import type { ResearchTool } from "./types";

export interface FetchAIResponseWithToolsParams {
  provider: TYPE_PROVIDER | undefined;
  selectedProvider: {
    provider: string;
    variables: Record<string, string>;
  };
  systemPrompt?: string;
  history?: Message[];
  userMessage: string;
  imagesBase64?: string[];
  signal?: AbortSignal;
  tools: ResearchTool[];
}

async function collectPlainCompletion(
  params: Omit<FetchAIResponseWithToolsParams, "tools">
): Promise<string> {
  let content = "";
  for await (const chunk of fetchAIResponse(params)) {
    content += chunk;
  }
  return content;
}

export async function* fetchAIResponseWithTools({
  tools,
  ...params
}: FetchAIResponseWithToolsParams): AsyncIterable<string> {
  if (tools.length === 0) {
    yield* fetchAIResponse(params);
    return;
  }

  const protocol = getToolProtocol(params.provider);
  const plainCompletion = () => collectPlainCompletion(params);
  if (!params.provider || !protocol) {
    const result = await runToolCallLoop({
      provider: { id: params.provider?.id },
      prompt: params.userMessage,
      initialMessages: [
        ...(params.history ?? []),
        { role: "user", content: params.userMessage },
      ],
      tools,
      request: async () => {
        throw new Error("Tool request cannot run without a tool protocol");
      },
      plainCompletion,
    });
    if (result.content) {
      yield result.content;
    }
    return;
  }

  const transport = createCurlToolTransport({
    ...params,
    provider: params.provider,
  });
  const result = await runToolCallLoop({
    provider: { id: params.provider.id, toolProtocol: protocol },
    prompt: params.userMessage,
    initialMessages: transport.initialMessages,
    tools,
    request: transport.request,
    plainCompletion,
  });

  if (result.content) {
    yield result.content;
  }
}

import { STORAGE_KEYS } from "@/config";
import { safeLocalStorage } from "@/lib/storage";
import {
  TerminalToolError,
  type ResearchTool,
  type ToolInput,
} from "@/lib/tools";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";

export const PERPLEXITY_SEARCH_URL = "https://api.perplexity.ai/search";
export const WEB_SEARCH_UNAVAILABLE_MESSAGE =
  "Web search requires a configured Perplexity API key. No usable key is available, so I did not search the web and will not answer this current-information request from memory. Configure the search key and try again.";
const DEFAULT_RESULT_LIMIT = 5;

type Fetcher = typeof fetch;
type ApiKeyReader = () => string | null | Promise<string | null>;

interface PerplexitySearchResult {
  title?: unknown;
  url?: unknown;
  snippet?: unknown;
  date?: unknown;
  last_updated?: unknown;
}

interface PerplexitySearchResponse {
  results?: unknown;
}

interface SelectedProviderState {
  provider?: unknown;
  variables?: Record<string, unknown>;
}

export function getSelectedPerplexityApiKey(): string | null {
  const saved = safeLocalStorage.getItem(STORAGE_KEYS.SELECTED_AI_PROVIDER);
  if (!saved) return null;

  try {
    const selected = JSON.parse(saved) as SelectedProviderState;
    if (selected.provider !== "perplexity") return null;
    const apiKey = selected.variables?.api_key;
    return typeof apiKey === "string" && apiKey.trim() !== ""
      ? apiKey.trim()
      : null;
  } catch {
    return null;
  }
}

function queryFrom(input: ToolInput): string {
  if (typeof input.query !== "string" || input.query.trim() === "") {
    throw new Error("web_search requires a non-empty query");
  }
  return input.query.trim();
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== ""
    ? value.trim()
    : null;
}

function parseResults(payload: PerplexitySearchResponse) {
  if (!Array.isArray(payload.results)) {
    throw new Error("Perplexity search returned an invalid response");
  }

  return (payload.results as PerplexitySearchResult[])
    .map((result) => ({
      title: stringOrNull(result.title),
      url: stringOrNull(result.url),
      snippet: stringOrNull(result.snippet),
      publishedAt: stringOrNull(result.date),
      lastUpdatedAt: stringOrNull(result.last_updated),
    }))
    .filter((result) => result.title !== null && result.url !== null)
    .slice(0, DEFAULT_RESULT_LIMIT)
    .map((result, index) => ({ rank: index + 1, ...result }));
}

export function createWebSearchTool(
  fetcher: Fetcher = tauriFetch,
  getApiKey: ApiKeyReader = getSelectedPerplexityApiKey
): ResearchTool {
  return {
    name: "web_search",
    description:
      "Search the public web for current or external information, including latest news, company funding, recent events, and facts not contained in the user's meetings. Do not use it to recall prior conversations or agreements.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "A focused web search query.",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
    execute: async (input) => {
      const query = queryFrom(input);
      const apiKey = await getApiKey();
      if (!apiKey) {
        throw new TerminalToolError(WEB_SEARCH_UNAVAILABLE_MESSAGE);
      }

      const response = await fetcher(PERPLEXITY_SEARCH_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          query,
          max_results: DEFAULT_RESULT_LIMIT,
          max_tokens_per_page: 1024,
        }),
      });
      if (!response.ok) {
        throw new Error(`Perplexity search failed with HTTP ${response.status}`);
      }

      let payload: PerplexitySearchResponse;
      try {
        payload = (await response.json()) as PerplexitySearchResponse;
      } catch {
        throw new Error("Perplexity search returned invalid JSON");
      }

      return {
        source: "web",
        query,
        results: parseResults(payload),
      };
    },
  };
}

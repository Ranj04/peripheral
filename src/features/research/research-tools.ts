import type { ResearchTool } from "@/lib/tools";
import {
  createSearchArchiveTool,
  type ArchiveSearch,
} from "./search-archive";
import {
  createWebSearchTool,
  getSelectedPerplexityApiKey,
  WEB_SEARCH_UNAVAILABLE_WARNING,
} from "./web-search";

export interface ResearchToolDependencies {
  searchArchive?: ArchiveSearch;
  fetcher?: typeof fetch;
  getWebSearchApiKey?: () => string | null | Promise<string | null>;
  logger?: Pick<Console, "warn">;
}

export async function createResearchTools({
  searchArchive,
  fetcher,
  getWebSearchApiKey,
  logger = console,
}: ResearchToolDependencies = {}): Promise<ResearchTool[]> {
  const tools = [createSearchArchiveTool(searchArchive)];
  const apiKey = (
    await (getWebSearchApiKey ?? getSelectedPerplexityApiKey)()
  )?.trim();

  if (!apiKey) {
    logger.warn(WEB_SEARCH_UNAVAILABLE_WARNING);
    return tools;
  }

  return [...tools, createWebSearchTool(apiKey, fetcher)];
}

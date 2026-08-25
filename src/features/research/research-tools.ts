import type { ResearchTool } from "@/lib/tools";
import {
  createSearchArchiveTool,
  type ArchiveSearch,
} from "./search-archive";
import {
  createWebSearchTool,
  getSelectedPerplexityApiKey,
} from "./web-search";

export interface ResearchToolDependencies {
  searchArchive?: ArchiveSearch;
  fetcher?: typeof fetch;
  getWebSearchApiKey?: () => string | null;
}

export function createResearchTools({
  searchArchive,
  fetcher,
  getWebSearchApiKey,
}: ResearchToolDependencies = {}): ResearchTool[] {
  return [
    createSearchArchiveTool(searchArchive),
    createWebSearchTool(
      fetcher,
      getWebSearchApiKey ?? getSelectedPerplexityApiKey
    ),
  ];
}

export const RESEARCH_TOOLS: ResearchTool[] = createResearchTools();

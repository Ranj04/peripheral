import {
  parseSnippet,
  type TranscriptSearchResult,
} from "@/features/archive/query";
import { searchTranscripts } from "@/features/archive/search";
import type { ResearchTool, ToolInput } from "@/lib/tools";

export type ArchiveSearch = (
  query: string,
  limit?: number
) => Promise<TranscriptSearchResult[]>;

function queryFrom(input: ToolInput): string {
  if (typeof input.query !== "string" || input.query.trim() === "") {
    throw new Error("search_archive requires a non-empty query");
  }
  return input.query.trim();
}

function limitFrom(input: ToolInput): number {
  if (input.limit === undefined) return 5;
  if (!Number.isInteger(input.limit) || Number(input.limit) < 1) {
    throw new Error("search_archive limit must be a positive integer");
  }
  return Math.min(Number(input.limit), 10);
}

function plainSnippet(snippet: string): string {
  return parseSnippet(snippet)
    .map(({ text }) => text)
    .join("");
}

export function createSearchArchiveTool(
  searchArchive: ArchiveSearch = searchTranscripts
): ResearchTool {
  return {
    name: "search_archive",
    description:
      "Search the user's past meetings and prior conversations. Use this for earlier discussions, decisions, commitments, or agreements (for example, what was agreed on pricing last month). Search distinctive words likely to appear in the transcript; omit question phrasing and relative dates. Do not use it for current public information from the web.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "Distinctive keywords likely to appear verbatim in saved meeting titles or transcripts, without question phrasing or relative dates.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 10,
          description: "Maximum ranked matches to return. Defaults to 5.",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
    execute: async (input) => {
      const query = queryFrom(input);
      const limit = limitFrom(input);
      const results = await searchArchive(query, limit);

      return {
        source: "archive",
        query,
        results: results.map((result, index) => ({
          rank: index + 1,
          conversationId: result.conversationId,
          conversationTitle: result.conversationTitle,
          messageId: result.messageId,
          matchedIn:
            result.messageId === null ? "conversation_title" : "transcript",
          speaker: result.role,
          occurredAt: new Date(result.timestamp).toISOString(),
          excerpt: plainSnippet(result.snippet),
        })),
      };
    },
  };
}

import { getDatabase } from "@/lib";
import {
  SEARCH_LIMIT,
  SEARCH_SQL,
  TranscriptSearchResult,
  buildMatchQuery,
} from "./query";

/**
 * Row shape returned by SEARCH_SQL (snake_case column aliases).
 */
interface SearchRow {
  message_id: string;
  conversation_id: string;
  conversation_title: string;
  role: "user" | "assistant" | "system";
  timestamp: number;
  snippet: string;
  rank: number;
}

/**
 * Full-text search over all transcript messages, ranked by BM25 relevance.
 * Returns [] for input with nothing searchable in it (empty, whitespace,
 * punctuation-only) without touching the database.
 */
export async function searchTranscripts(
  input: string,
  limit: number = SEARCH_LIMIT
): Promise<TranscriptSearchResult[]> {
  const match = buildMatchQuery(input);
  if (match === null) {
    return [];
  }

  const db = await getDatabase();
  const rows = await db.select<SearchRow[]>(SEARCH_SQL, [match, limit]);

  return rows.map((row) => ({
    messageId: row.message_id,
    conversationId: row.conversation_id,
    conversationTitle: row.conversation_title,
    role: row.role,
    timestamp: row.timestamp,
    snippet: row.snippet,
    rank: row.rank,
  }));
}

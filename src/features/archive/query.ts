/**
 * Pure query-building layer for transcript search (Track A, Phase A1).
 *
 * Everything here is side-effect free and independent of the Tauri runtime so
 * the exact SQL and MATCH-escaping that production runs can be exercised in
 * node tests against a real SQLite database (tests/archive/).
 */

/**
 * Snippet highlight markers. Control characters (STX/ETX) cannot realistically
 * appear in transcript text, so splitting on them in the UI is unambiguous and
 * involves no HTML in the data path.
 */
export const SNIPPET_START = "\u0002";
export const SNIPPET_END = "\u0003";

/** Number of tokens of context around a match in a snippet. */
const SNIPPET_TOKENS = 12;

/** Default maximum number of search results. */
export const SEARCH_LIMIT = 50;

/**
 * One search hit, denormalised with just enough context to render a result
 * row and open the conversation at the matched message.
 *
 * A hit is either a message whose content matched (messageId/role set) or a
 * conversation whose title matched (messageId and role are null; the snippet
 * is the highlighted title and timestamp is the conversation's updated_at).
 */
export interface TranscriptSearchResult {
  messageId: string | null;
  conversationId: string;
  conversationTitle: string;
  role: "user" | "assistant" | "system" | null;
  timestamp: number;
  /** Matched text fragment with SNIPPET_START/SNIPPET_END around each hit. */
  snippet: string;
  /** bm25() score: more negative = more relevant. Results arrive sorted. */
  rank: number;
}

/**
 * Ranked full-text search over message content and conversation titles.
 * Binds: [match, limit] — the CTE lets one bound expression drive both MATCH
 * clauses. `rank` is FTS5's built-in bm25 ordering (ascending = most relevant
 * first); a conversation matched both ways yields a row per matched message
 * plus one title row.
 */
export const SEARCH_SQL = `
WITH q(pattern) AS (SELECT ?)
SELECT * FROM (
  SELECT
    m.id AS message_id,
    m.conversation_id AS conversation_id,
    c.title AS conversation_title,
    m.role AS role,
    m.timestamp AS timestamp,
    snippet(messages_fts, 0, '${SNIPPET_START}', '${SNIPPET_END}', '…', ${SNIPPET_TOKENS}) AS snippet,
    messages_fts.rank AS rank
  FROM messages_fts
  JOIN messages m ON m.rowid = messages_fts.rowid
  JOIN conversations c ON c.id = m.conversation_id
  WHERE messages_fts MATCH (SELECT pattern FROM q)
  UNION ALL
  SELECT
    NULL AS message_id,
    c.id AS conversation_id,
    c.title AS conversation_title,
    NULL AS role,
    c.updated_at AS timestamp,
    snippet(conversations_fts, 0, '${SNIPPET_START}', '${SNIPPET_END}', '…', ${SNIPPET_TOKENS}) AS snippet,
    conversations_fts.rank AS rank
  FROM conversations_fts
  JOIN conversations c ON c.rowid = conversations_fts.rowid
  WHERE conversations_fts MATCH (SELECT pattern FROM q)
)
ORDER BY rank
LIMIT ?
`;

/**
 * Turn raw user input into a safe FTS5 MATCH expression, or null if there is
 * nothing searchable in it (empty, whitespace, punctuation only).
 *
 * Every token is double-quoted so FTS5 operators (AND, OR, NEAR, -, :, *) in
 * user input are treated as literal text, which makes syntax errors
 * unreachable. Only the final token gets a prefix star, supporting
 * search-as-you-type without turning every word into a prefix scan.
 */
export function buildMatchQuery(input: string): string | null {
  const tokens = input
    .split(/\s+/)
    .map((token) => token.replace(/"/g, ""))
    .filter((token) => /[\p{L}\p{N}]/u.test(token));

  if (tokens.length === 0) {
    return null;
  }

  return tokens
    .map((token, index) =>
      index === tokens.length - 1 ? `"${token}"*` : `"${token}"`
    )
    .join(" ");
}

export interface SnippetSegment {
  text: string;
  /** True if this segment was inside highlight markers (a matched term). */
  match: boolean;
}

/**
 * Split a snippet into plain/matched segments for rendering. Never interprets
 * the text as HTML; markers are removed from the output.
 */
export function parseSnippet(snippet: string): SnippetSegment[] {
  const segments: SnippetSegment[] = [];
  for (const [index, chunk] of snippet.split(SNIPPET_START).entries()) {
    if (index === 0) {
      if (chunk !== "") segments.push({ text: chunk, match: false });
      continue;
    }
    const end = chunk.indexOf(SNIPPET_END);
    if (end === -1) {
      // Marker never closed (should not happen); treat as plain text.
      if (chunk !== "") segments.push({ text: chunk, match: false });
      continue;
    }
    segments.push({ text: chunk.slice(0, end), match: true });
    const rest = chunk.slice(end + SNIPPET_END.length);
    if (rest !== "") segments.push({ text: rest, match: false });
  }
  return segments;
}

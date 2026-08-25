import { useEffect, useState } from "react";
import { TranscriptSearchResult, buildMatchQuery } from "./query";
import { searchTranscripts } from "./search";
import { SettledSearch, deriveSearchView } from "./searchState";

const SEARCH_DEBOUNCE_MS = 200;

export interface UseTranscriptSearchReturn {
  query: string;
  setQuery: React.Dispatch<React.SetStateAction<string>>;
  /** True while the user has typed anything non-blank: the UI should show
   * search results instead of the conversation list. */
  isActive: boolean;
  results: TranscriptSearchResult[];
  isSearching: boolean;
  /** Non-null when the search for the current query failed (as opposed to
   * succeeding with no matches). The UI should surface it, not "No matches". */
  error: string | null;
  /** Re-run the current query's search immediately, e.g. after a failure. */
  retry: () => void;
}

/**
 * Debounced full-text search over transcripts (titles and message bodies),
 * ranked by BM25 relevance (see src/features/archive/query.ts).
 *
 * Two staleness guards (see searchState.ts): the effect cleanup cancels the
 * previous query's in-flight response, and deriveSearchView refuses to show a
 * settled outcome for any input other than the one that produced it. A slow
 * "alpha" response can therefore neither overwrite nor outlive "beta".
 */
export function useTranscriptSearch(): UseTranscriptSearchReturn {
  const [query, setQuery] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<SettledSearch | null>(null);

  useEffect(() => {
    if (buildMatchQuery(query) === null) {
      return;
    }

    let cancelled = false;
    const handle = setTimeout(async () => {
      let outcome: SettledSearch;
      try {
        outcome = { query, results: await searchTranscripts(query), error: null };
      } catch (error) {
        console.error("Transcript search failed:", error);
        outcome = {
          query,
          results: [],
          error: error instanceof Error ? error.message : String(error),
        };
      }
      if (!cancelled) {
        setSettled(outcome);
      }
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [query, attempt]);

  return {
    query,
    setQuery,
    isActive: query.trim().length > 0,
    ...deriveSearchView(query, settled),
    retry: () => {
      setSettled(null);
      setAttempt((n) => n + 1);
    },
  };
}

import { useEffect, useState } from "react";
import { TranscriptSearchResult, buildMatchQuery } from "./query";
import { searchTranscripts } from "./search";

const SEARCH_DEBOUNCE_MS = 200;

export interface UseTranscriptSearchReturn {
  query: string;
  setQuery: React.Dispatch<React.SetStateAction<string>>;
  /** True while the user has typed anything non-blank: the UI should show
   * search results instead of the conversation list. */
  isActive: boolean;
  results: TranscriptSearchResult[];
  isSearching: boolean;
}

/**
 * Debounced full-text search over transcripts. Results are ranked by BM25
 * relevance (see src/features/archive/query.ts).
 */
export function useTranscriptSearch(): UseTranscriptSearchReturn {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<TranscriptSearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);

  useEffect(() => {
    if (buildMatchQuery(query) === null) {
      setResults([]);
      setIsSearching(false);
      return;
    }

    let cancelled = false;
    setIsSearching(true);
    const handle = setTimeout(async () => {
      try {
        const found = await searchTranscripts(query);
        if (!cancelled) {
          setResults(found);
        }
      } catch (error) {
        console.error("Transcript search failed:", error);
        if (!cancelled) {
          setResults([]);
        }
      } finally {
        if (!cancelled) {
          setIsSearching(false);
        }
      }
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [query]);

  return {
    query,
    setQuery,
    isActive: query.trim().length > 0,
    results,
    isSearching,
  };
}

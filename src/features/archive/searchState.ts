import { TranscriptSearchResult, buildMatchQuery } from "./query";

/**
 * A search that finished — successfully or not — tagged with the exact input
 * that produced it.
 */
export interface SettledSearch {
  query: string;
  results: TranscriptSearchResult[];
  /** Human-readable failure, or null if the search succeeded. */
  error: string | null;
}

/** What the search UI should render for the current input. */
export interface SearchView {
  results: TranscriptSearchResult[];
  /** Non-null when the search for the CURRENT query failed. Distinct from an
   * empty result set, which is a successful search with no matches. */
  error: string | null;
  /** True while a searchable query has no settled outcome yet (debounce or
   * in-flight database query). */
  isSearching: boolean;
}

/**
 * Derive the visible search state for the current input from the last settled
 * search. Results and errors surface only for the exact query that produced
 * them, so the moment the input changes the previous query's results (and any
 * failure) disappear instead of lingering as clickable stale rows.
 */
export function deriveSearchView(
  query: string,
  settled: SettledSearch | null
): SearchView {
  const current = settled !== null && settled.query === query ? settled : null;
  return {
    results: current === null ? [] : current.results,
    error: current === null ? null : current.error,
    isSearching: buildMatchQuery(query) !== null && current === null,
  };
}

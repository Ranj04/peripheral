import { describe, expect, it } from "vitest";
import { TranscriptSearchResult } from "@/features/archive/query";
import {
  SettledSearch,
  deriveSearchView,
} from "@/features/archive/searchState";

/**
 * Display policy for search results (review findings A1-002 and A1-004):
 * a settled search surfaces only for the exact query that produced it, and a
 * failed search is reported as an error, never as an empty result set. The
 * hook (useTranscriptSearch) delegates to deriveSearchView, so this is the
 * logic that decides what a user can see and click.
 */

function hit(messageId: string): TranscriptSearchResult {
  return {
    messageId,
    conversationId: "conv-1",
    conversationTitle: "Alpha planning",
    role: "user",
    timestamp: 1,
    snippet: "alpha",
    rank: -1,
  };
}

function settledOk(query: string, ...ids: string[]): SettledSearch {
  return { query, results: ids.map(hit), error: null };
}

describe("staleness (A1-004)", () => {
  it("hides another query's results the moment the input differs", () => {
    // "alpha" resolved, then the user typed "beta": nothing clickable may
    // remain from "alpha" during beta's debounce + query time.
    const view = deriveSearchView("beta", settledOk("alpha", "msg-1"));
    expect(view.results).toEqual([]);
    expect(view.isSearching).toBe(true);
  });

  it("an out-of-order response cannot resurface under a newer query", () => {
    // Slow "alpha" settling AFTER fast "beta" still carries query:"alpha",
    // so with the input at "beta" it is never displayed.
    const slowAlpha = settledOk("alpha", "msg-1");
    expect(deriveSearchView("beta", slowAlpha).results).toEqual([]);
    // ...and beta's own outcome is.
    const beta = settledOk("beta", "msg-2");
    expect(deriveSearchView("beta", beta).results.map((r) => r.messageId))
      .toEqual(["msg-2"]);
  });

  it("shows results for exactly the query that produced them", () => {
    const view = deriveSearchView("alpha", settledOk("alpha", "msg-1"));
    expect(view.results).toHaveLength(1);
    expect(view.isSearching).toBe(false);
  });

  it("is searching while a valid query has no settled outcome yet", () => {
    const view = deriveSearchView("alpha", null);
    expect(view.isSearching).toBe(true);
    expect(view.results).toEqual([]);
    expect(view.error).toBeNull();
  });

  it("a blank or unsearchable input is never 'searching'", () => {
    expect(deriveSearchView("", null).isSearching).toBe(false);
    expect(deriveSearchView("   ", null).isSearching).toBe(false);
    expect(deriveSearchView("?!.,", null).isSearching).toBe(false);
  });
});

describe("failure is not an empty result set (A1-002)", () => {
  const failed: SettledSearch = {
    query: "alpha",
    results: [],
    error: "database is locked",
  };

  it("surfaces the error for the query that failed", () => {
    const view = deriveSearchView("alpha", failed);
    expect(view.error).toBe("database is locked");
    expect(view.isSearching).toBe(false);
  });

  it("a successful empty search reports no error", () => {
    const view = deriveSearchView("alpha", settledOk("alpha"));
    expect(view.error).toBeNull();
    expect(view.results).toEqual([]);
    expect(view.isSearching).toBe(false);
  });

  it("an old failure does not stick to a new query", () => {
    const view = deriveSearchView("beta", failed);
    expect(view.error).toBeNull();
    expect(view.isSearching).toBe(true);
  });
});

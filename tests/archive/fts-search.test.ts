import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  SEARCH_SQL,
  SNIPPET_END,
  SNIPPET_START,
  buildMatchQuery,
  parseSnippet,
} from "@/features/archive/query";
import { FtsTestDb, migrationSql } from "./harness";

/**
 * Track A success criteria for Phase A1 (keyword search), run against the
 * real migration SQL and the real search SQL/query-builder that production
 * uses. See prompts/01-track-a-archive.md.
 *
 * Seeding happens BEFORE the FTS migration is applied, so criterion 1 also
 * proves the backfill: every seeded row is only searchable if the migration's
 * backfill INSERT picked it up.
 */

interface ResultRow {
  message_id: string;
  conversation_id: string;
  conversation_title: string;
  role: string;
  timestamp: number;
  snippet: string;
  rank: number;
}

const SEED_COUNT = 500;
const BASE_TS = 1700000000000;

// Distinctive phrases. None of these words (nor anything porter-stemming to
// them) appears in the filler pool below.
const NEEDLE_250 = "quixotic marmalade zeppelin";
const NEEDLE_CASCADE = "obsidian waterfall kaleidoscope";

const FILLER_POOL = [
  "the", "and", "for", "with", "about", "meeting", "project", "timeline",
  "review", "action", "items", "follow", "discussed", "agreed", "customer",
  "release", "metrics", "dashboard", "deploy", "latency", "revenue",
  "quarter", "planning", "roadmap", "design", "feedback", "sprint",
  "standup", "blocked", "priority", "launch", "testing", "infra", "notes",
  "summary", "decision", "owner", "deadline", "risk", "scope",
];

// Deterministic filler prose so failures reproduce exactly.
let lcgState = 42;
function nextRand(): number {
  lcgState = (lcgState * 1103515245 + 12345) % 2147483648;
  return lcgState / 2147483648;
}
function filler(words: number): string {
  const out: string[] = [];
  for (let i = 0; i < words; i++) {
    out.push(FILLER_POOL[Math.floor(nextRand() * FILLER_POOL.length)]);
  }
  return out.join(" ");
}

function pad(n: number): string {
  return String(n).padStart(3, "0");
}

function esc(s: string): string {
  return s.replace(/'/g, "''");
}

let db: FtsTestDb;

function search(input: string, limit = 50) {
  const match = buildMatchQuery(input);
  if (match === null) throw new Error(`expected searchable input: ${input}`);
  return db.query<ResultRow>(SEARCH_SQL, [match, limit]);
}

beforeAll(() => {
  db = new FtsTestDb();
  db.exec(migrationSql("chat-history.sql"));

  // 500 conversations x 3 messages, planted content at fixed rows.
  const stmts: string[] = ["BEGIN;"];
  for (let i = 1; i <= SEED_COUNT; i++) {
    const cid = `conv-${pad(i)}`;
    const ts = BASE_TS + i * 1000;
    stmts.push(
      `INSERT INTO conversations (id, title, created_at, updated_at) ` +
        `VALUES ('${cid}', 'synthetic transcript ${i}', ${ts}, ${ts});`
    );
    for (let j = 1; j <= 3; j++) {
      const mid = `msg-${pad(i)}-${j}`;
      const role = j === 2 ? "assistant" : "user";
      let content = filler(25);
      if (i === 250 && j === 2) {
        content = `${filler(8)} ${NEEDLE_250} ${filler(8)}`;
      } else if (i === 400 && j === 2) {
        content = `${filler(8)} ${NEEDLE_CASCADE} ${filler(8)}`;
      } else if (i === 300 && j === 1) {
        content = `we are negotiating the quarterly budget ${filler(10)}`;
      } else if (i === 50 && j === 2) {
        // BM25 fixtures: term frequency and document length are engineered so
        // relevance order (50, 350, 200) matches neither insert order
        // (50, 200, 350) nor reverse insert order (350, 200, 50).
        content = `falconry falconry falconry ${filler(3)}`;
      } else if (i === 200 && j === 2) {
        content = `falconry ${filler(60)}`;
      } else if (i === 350 && j === 2) {
        content = `falconry falconry ${filler(15)}`;
      }
      stmts.push(
        `INSERT INTO messages (id, conversation_id, role, content, timestamp, attached_files) ` +
          `VALUES ('${mid}', '${cid}', '${role}', '${esc(content)}', ${ts + j * 10}, NULL);`
      );
    }
  }
  stmts.push("COMMIT;");
  db.exec(stmts.join("\n"));

  // Applied after seeding: existing rows are only findable via the backfill.
  db.exec(migrationSql("messages-fts.sql"));
});

afterAll(() => {
  db?.close();
});

describe("criterion 1 — distinctive phrase in row 250 of 500", () => {
  it("finds exactly the one message, via backfill, in under 100ms", () => {
    const { rows, queryMs } = search(NEEDLE_250);
    expect(rows).toHaveLength(1);
    expect(rows[0].message_id).toBe("msg-250-2");
    expect(rows[0].conversation_id).toBe("conv-250");
    expect(rows[0].conversation_title).toBe("synthetic transcript 250");
    expect(rows[0].role).toBe("assistant");
    expect(queryMs).toBeLessThan(100);
  });

  it("matches stemmed forms (porter): 'negotiate' finds 'negotiating'", () => {
    const { rows } = search("negotiate budget");
    expect(rows.map((r) => r.message_id)).toContain("msg-300-1");
  });

  it("indexes rows inserted after the migration (insert trigger)", () => {
    db.exec(
      `INSERT INTO messages (id, conversation_id, role, content, timestamp, attached_files) ` +
        `VALUES ('msg-new-1', 'conv-001', 'user', 'the hovercraft is full of eels', ${BASE_TS + 999000}, NULL);`
    );
    const { rows } = search("hovercraft eels");
    expect(rows).toHaveLength(1);
    expect(rows[0].message_id).toBe("msg-new-1");
  });

  it("returns a snippet with the match marked", () => {
    const { rows } = search("zeppelin");
    expect(rows).toHaveLength(1);
    expect(rows[0].snippet).toContain(
      `${SNIPPET_START}zeppelin${SNIPPET_END}`
    );
    const segments = parseSnippet(rows[0].snippet);
    expect(segments.some((s) => s.match && s.text === "zeppelin")).toBe(true);
    // Round-trip: segments reassemble the snippet text without markers.
    expect(segments.map((s) => s.text).join("")).toBe(
      rows[0].snippet.replaceAll(SNIPPET_START, "").replaceAll(SNIPPET_END, "")
    );
  });
});

describe("criterion 4 — BM25 relevance ranking, not insert order", () => {
  it("orders by term frequency / document length, ascending rank", () => {
    const { rows } = search("falconry");
    const ids = rows.map((r) => r.message_id);
    expect(ids).toEqual(["msg-050-2", "msg-350-2", "msg-200-2"]);

    // rank is bm25(): more negative = more relevant, so ascending.
    const ranks = rows.map((r) => r.rank);
    expect([...ranks].sort((a, b) => a - b)).toEqual(ranks);

    // And that is genuinely not chronological/insert order in either direction.
    const byTimestamp = [...rows]
      .sort((a, b) => a.timestamp - b.timestamp)
      .map((r) => r.message_id);
    expect(ids).not.toEqual(byTimestamp);
    expect(ids).not.toEqual([...byTimestamp].reverse());
  });
});

describe("criterion 3 — updating a message updates what it matches", () => {
  it("stops matching old text and starts matching new text", () => {
    expect(search("xylophone").rows).toHaveLength(0);

    db.exec(
      `UPDATE messages SET content = 'now discussing the xylophone rehearsal schedule' WHERE id = 'msg-100-2';`
    );
    const after = search("xylophone").rows;
    expect(after).toHaveLength(1);
    expect(after[0].message_id).toBe("msg-100-2");

    db.exec(
      `UPDATE messages SET content = 'rescheduled to next week' WHERE id = 'msg-100-2';`
    );
    expect(search("xylophone").rows).toHaveLength(0);
    expect(
      search("rescheduled").rows.map((r) => r.message_id)
    ).toContain("msg-100-2");
  });
});

describe("criterion 2 — deletion removes rows from the index", () => {
  it("direct message delete: the row-250 phrase disappears", () => {
    expect(search(NEEDLE_250).rows).toHaveLength(1);
    db.exec(`DELETE FROM messages WHERE id = 'msg-250-2';`);
    expect(search(NEEDLE_250).rows).toHaveLength(0);
  });

  it("conversation delete cascades into the index", () => {
    expect(search(NEEDLE_CASCADE).rows).toHaveLength(1);
    db.exec(`DELETE FROM conversations WHERE id = 'conv-400';`);
    expect(search(NEEDLE_CASCADE).rows).toHaveLength(0);
    // The cascade actually removed the messages rows themselves...
    expect(
      db.query<{ n: number }>(
        `SELECT count(*) AS n FROM messages WHERE conversation_id = ?`,
        ["conv-400"]
      ).rows[0].n
    ).toBe(0);
  });

  it("the external-content index is still consistent after all mutations", () => {
    // FTS5's own integrity check over an external-content table throws if
    // index and messages table have drifted (i.e. a trigger misfired).
    db.exec(
      `INSERT INTO messages_fts(messages_fts, rank) VALUES('integrity-check', 1);`
    );
  });
});

describe("criterion 5 — degenerate queries return cleanly", () => {
  it("empty and whitespace-only input produce no MATCH query at all", () => {
    expect(buildMatchQuery("")).toBeNull();
    expect(buildMatchQuery("   ")).toBeNull();
    expect(buildMatchQuery("\n\t")).toBeNull();
  });

  it("punctuation-only input (tokenizes to nothing) produces no query", () => {
    expect(buildMatchQuery("?!.,")).toBeNull();
    expect(buildMatchQuery('"""')).toBeNull();
    expect(buildMatchQuery("((( ---")).toBeNull();
    expect(buildMatchQuery("* * *")).toBeNull();
  });

  it("a stopword-ish query executes cleanly and fast", () => {
    // porter/unicode61 has no stopword list, so these are ordinary terms;
    // the criterion is: no crash, no table scan — an indexed lookup that
    // returns promptly even though the terms are in most documents.
    const { queryMs } = search("the and for with");
    expect(queryMs).toBeLessThan(100);
  });

  it("hostile input never produces an FTS syntax error or SQL injection", () => {
    const inputs = [
      '"unbalanced',
      'a"b"c',
      "NEAR/3 foo",
      "title:secret",
      "(paren OR",
      "foo AND -bar",
      "*star",
      "'; DROP TABLE messages; --",
      "don't panic",
    ];
    for (const input of inputs) {
      const match = buildMatchQuery(input);
      if (match === null) continue;
      expect(() => db.query<ResultRow>(SEARCH_SQL, [match, 50])).not.toThrow();
    }
    // messages survived the injection attempt
    const { rows } = db.query<{ n: number }>(
      `SELECT count(*) AS n FROM messages`
    );
    expect(rows[0].n).toBeGreaterThan(1000);
  });

  it("respects the LIMIT bind", () => {
    const { rows } = search("the", 5);
    expect(rows.length).toBeLessThanOrEqual(5);
  });
});

describe("buildMatchQuery unit behaviour", () => {
  it("quotes every token and prefix-stars only the last", () => {
    expect(buildMatchQuery("hello world")).toBe('"hello" "world"*');
    expect(buildMatchQuery("  hello  ")).toBe('"hello"*');
  });

  it("strips embedded double quotes, keeps apostrophes", () => {
    expect(buildMatchQuery('say "hi"')).toBe('"say" "hi"*');
    expect(buildMatchQuery("don't panic")).toBe('"don\'t" "panic"*');
  });

  it("keeps numeric tokens", () => {
    expect(buildMatchQuery("q3 revenue")).toBe('"q3" "revenue"*');
  });

  it("drops tokens with no letters or digits", () => {
    expect(buildMatchQuery("foo --- bar")).toBe('"foo" "bar"*');
  });
});

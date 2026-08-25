import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  SEARCH_SQL,
  SNIPPET_END,
  SNIPPET_START,
  buildMatchQuery,
} from "@/features/archive/query";
import { FtsTestDb, migrationSql } from "./harness";

/**
 * Conversation-title search (review finding A1-001): a conversation must be
 * findable by its title even when no message contains the words, in addition
 * to — not instead of — ranked body search. Runs the real migration SQL and
 * the real SEARCH_SQL, like fts-search.test.ts.
 */

interface ResultRow {
  message_id: string | null;
  conversation_id: string;
  conversation_title: string;
  role: string | null;
  timestamp: number;
  snippet: string;
  rank: number;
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
  // Seeded BEFORE the FTS migration: findable only via the title backfill.
  db.exec(
    `INSERT INTO conversations (id, title, created_at, updated_at)
     VALUES ('conv-zephyr', 'Project Zephyr sync', 1000, 1000);
     INSERT INTO messages (id, conversation_id, role, content, timestamp)
     VALUES ('msg-zephyr-1', 'conv-zephyr', 'user', 'ordinary meeting notes', 1010);
     INSERT INTO conversations (id, title, created_at, updated_at)
     VALUES ('conv-both', 'Quarterly falcon review', 2000, 2000);
     INSERT INTO messages (id, conversation_id, role, content, timestamp)
     VALUES ('msg-both-1', 'conv-both', 'assistant', 'the falcon budget doubled', 2010);`
  );
  db.exec(migrationSql("messages-fts.sql"));
});

afterAll(() => {
  db?.close();
});

describe("title-only matches", () => {
  it("finds a conversation whose messages never mention the query", () => {
    const { rows } = search("zephyr");
    expect(rows).toHaveLength(1);
    expect(rows[0].conversation_id).toBe("conv-zephyr");
  });

  it("title hits carry no message identity and highlight the title", () => {
    const { rows } = search("zephyr");
    expect(rows[0].message_id).toBeNull();
    expect(rows[0].role).toBeNull();
    expect(rows[0].conversation_title).toBe("Project Zephyr sync");
    expect(rows[0].snippet).toContain(
      `${SNIPPET_START}Zephyr${SNIPPET_END}`
    );
    // timestamp falls back to the conversation's updated_at (which the
    // chat-history triggers bumped to the last message's timestamp, 1010)
    const updatedAt = db.query<{ updated_at: number }>(
      `SELECT updated_at FROM conversations WHERE id = ?`,
      ["conv-zephyr"]
    ).rows[0].updated_at;
    expect(rows[0].timestamp).toBe(updatedAt);
  });

  it("stems titles like bodies (porter): 'reviewing' finds 'review'", () => {
    const { rows } = search("reviewing");
    expect(rows.map((r) => r.conversation_id)).toContain("conv-both");
  });
});

describe("title and body search compose", () => {
  it("a query matching both yields the message row AND the title row", () => {
    const { rows } = search("falcon");
    const forConv = rows.filter((r) => r.conversation_id === "conv-both");
    expect(forConv).toHaveLength(2);
    expect(forConv.map((r) => r.message_id)).toContain(null);
    expect(forConv.map((r) => r.message_id)).toContain("msg-both-1");
  });

  it("results stay in ascending rank order across both branches", () => {
    const ranks = search("falcon").rows.map((r) => r.rank);
    expect([...ranks].sort((a, b) => a - b)).toEqual(ranks);
  });

  it("the LIMIT bind caps the union, not each branch", () => {
    const { rows } = search("falcon", 1);
    expect(rows).toHaveLength(1);
  });
});

describe("title index stays in sync", () => {
  it("indexes conversations created after the migration (insert trigger)", () => {
    db.exec(
      `INSERT INTO conversations (id, title, created_at, updated_at)
       VALUES ('conv-new', 'Hovercraft procurement', 3000, 3000);`
    );
    const { rows } = search("hovercraft");
    expect(rows.map((r) => r.conversation_id)).toContain("conv-new");
  });

  it("renaming re-indexes: old title stops matching, new one matches", () => {
    db.exec(
      `UPDATE conversations SET title = 'Dirigible procurement' WHERE id = 'conv-new';`
    );
    expect(search("hovercraft").rows).toHaveLength(0);
    expect(search("dirigible").rows.map((r) => r.conversation_id)).toContain(
      "conv-new"
    );
  });

  it("message inserts (which bump updated_at) do not duplicate title rows", () => {
    db.exec(
      `INSERT INTO messages (id, conversation_id, role, content, timestamp)
       VALUES ('msg-zephyr-2', 'conv-zephyr', 'assistant', 'more notes', 1020);`
    );
    const titleRows = search("zephyr").rows.filter(
      (r) => r.message_id === null
    );
    expect(titleRows).toHaveLength(1);
  });

  it("deleting a conversation removes its title from the index", () => {
    db.exec(`DELETE FROM conversations WHERE id = 'conv-new';`);
    expect(search("dirigible").rows).toHaveLength(0);
  });

  it("the title index passes FTS5's own integrity check after mutations", () => {
    db.exec(
      `INSERT INTO conversations_fts(conversations_fts, rank) VALUES('integrity-check', 1);`
    );
  });
});

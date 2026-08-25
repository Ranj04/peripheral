import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SEARCH_SQL, buildMatchQuery } from "@/features/archive/query";
import { FtsTestDb, migrationSql } from "../archive/harness";

interface ResultRow {
  conversation_id: string;
}

describe("Track A review — existing title search", () => {
  let db: FtsTestDb;

  beforeEach(() => {
    db = new FtsTestDb();
    db.exec(migrationSql("chat-history.sql"));
    db.exec(
      `INSERT INTO conversations (id, title, created_at, updated_at)
       VALUES ('title-only', 'Project Zephyr', 1, 1);
       INSERT INTO messages (id, conversation_id, role, content, timestamp)
       VALUES ('unrelated-message', 'title-only', 'user', 'ordinary meeting notes', 1);`
    );
    db.exec(migrationSql("messages-fts.sql"));
  });

  afterEach(() => {
    db.close();
  });

  it("still finds a conversation when the query occurs only in its title", () => {
    const match = buildMatchQuery("Zephyr");
    expect(match).not.toBeNull();

    const { rows } = db.query<ResultRow>(SEARCH_SQL, [match!, 50]);

    expect(rows.map((row) => row.conversation_id)).toContain("title-only");
  });
});

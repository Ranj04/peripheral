-- Full-text search over message content (Track A, Phase A1).
--
-- External-content FTS5 table: the index stores only tokens and reads the
-- text back from `messages` by rowid, so transcript text is not duplicated.
-- porter = stemming ("negotiate" matches "negotiating"), unicode61 = the
-- standard unicode-aware tokenizer.
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
    content,
    content='messages',
    content_rowid='rowid',
    tokenize='porter unicode61'
);

-- Backfill: index every message that existed before this migration ran.
INSERT INTO messages_fts(rowid, content)
SELECT rowid, content FROM messages;

-- Keep the index in sync with the messages table via triggers, not
-- application-level writes (which drift). This is the canonical FTS5
-- external-content pattern: 'delete' entries must be fed the OLD content so
-- the index can remove the right tokens.
--
-- Note: with foreign_keys ON (sqlx's default), ON DELETE CASCADE from
-- conversations fires the delete trigger for each cascaded message row.
CREATE TRIGGER IF NOT EXISTS messages_fts_after_insert
AFTER INSERT ON messages
FOR EACH ROW
BEGIN
    INSERT INTO messages_fts(rowid, content) VALUES (NEW.rowid, NEW.content);
END;

CREATE TRIGGER IF NOT EXISTS messages_fts_after_delete
AFTER DELETE ON messages
FOR EACH ROW
BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, content)
    VALUES ('delete', OLD.rowid, OLD.content);
END;

CREATE TRIGGER IF NOT EXISTS messages_fts_after_update
AFTER UPDATE ON messages
FOR EACH ROW
BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, content)
    VALUES ('delete', OLD.rowid, OLD.content);
    INSERT INTO messages_fts(rowid, content) VALUES (NEW.rowid, NEW.content);
END;

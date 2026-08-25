-- Full-text search over message content and conversation titles
-- (Track A, Phase A1).
--
-- External-content FTS5 tables: each index stores only tokens and reads the
-- text back from its source table by rowid, so no text is duplicated.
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

-- Conversation titles get the same treatment, so a conversation is findable
-- by its name even when no message contains the words. Same tokenizer as
-- messages_fts: one MATCH expression queries both indexes consistently.
CREATE VIRTUAL TABLE IF NOT EXISTS conversations_fts USING fts5(
    title,
    content='conversations',
    content_rowid='rowid',
    tokenize='porter unicode61'
);

INSERT INTO conversations_fts(rowid, title)
SELECT rowid, title FROM conversations;

CREATE TRIGGER IF NOT EXISTS conversations_fts_after_insert
AFTER INSERT ON conversations
FOR EACH ROW
BEGIN
    INSERT INTO conversations_fts(rowid, title) VALUES (NEW.rowid, NEW.title);
END;

CREATE TRIGGER IF NOT EXISTS conversations_fts_after_delete
AFTER DELETE ON conversations
FOR EACH ROW
BEGIN
    INSERT INTO conversations_fts(conversations_fts, rowid, title)
    VALUES ('delete', OLD.rowid, OLD.title);
END;

-- OF title: chat-history.sql bumps conversations.updated_at on every message
-- write, and that torrent of updates must not reindex an unchanged title.
CREATE TRIGGER IF NOT EXISTS conversations_fts_after_update
AFTER UPDATE OF title ON conversations
FOR EACH ROW
BEGIN
    INSERT INTO conversations_fts(conversations_fts, rowid, title)
    VALUES ('delete', OLD.rowid, OLD.title);
    INSERT INTO conversations_fts(rowid, title) VALUES (NEW.rowid, NEW.title);
END;

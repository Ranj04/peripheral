use tauri_plugin_sql::{Migration, MigrationKind};

/// Returns all database migrations
pub fn migrations() -> Vec<Migration> {
    vec![
        // Migration 1: Create system_prompts table with indexes and triggers
        Migration {
            version: 1,
            description: "create_system_prompts_table",
            sql: include_str!("migrations/system-prompts.sql"),
            kind: MigrationKind::Up,
        },
        // Migration 2: Create chat history tables (conversations and messages)
        Migration {
            version: 2,
            description: "create_chat_history_tables",
            sql: include_str!("migrations/chat-history.sql"),
            kind: MigrationKind::Up,
        },
        // Migration 3: FTS5 indexes over message content and conversation
        // titles, with backfill and sync triggers (Track A archive search)
        Migration {
            version: 3,
            description: "create_messages_fts_index",
            sql: include_str!("migrations/messages-fts.sql"),
            kind: MigrationKind::Up,
        },
    ]
}

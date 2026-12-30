use crate::error::AppResult;
use rusqlite::Connection;

pub const LATEST_SCHEMA_VERSION: i32 = 5;

/// 幂等 SQLite Schema 迁移器（基于 PRAGMA user_version）。
/// 单一本地事实源，开启 WAL 与外键约束。
pub fn run_migrations(conn: &Connection) -> AppResult<()> {
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    conn.pragma_update(None, "busy_timeout", 5000)?;

    let current: i32 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if current < 1 {
        apply_v1(conn)?;
    }
    if current < 2 {
        apply_v2(conn)?;
    }
    if current < 3 {
        apply_v3(conn)?;
    }
    if current < 4 {
        apply_v4(conn)?;
    }
    if current < 5 {
        apply_v5(conn)?;
    }
    if current < LATEST_SCHEMA_VERSION {
        conn.pragma_update(None, "user_version", LATEST_SCHEMA_VERSION)?;
    }
    Ok(())
}

fn apply_v2(conn: &Connection) -> AppResult<()> {
    let mut stmt = conn.prepare("PRAGMA table_info(project_meta)")?;
    let cols: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<Result<Vec<_>, _>>()?;
    if !cols.iter().any(|c| c == "volumes_json") {
        conn.execute("ALTER TABLE project_meta ADD COLUMN volumes_json TEXT", [])?;
    }
    Ok(())
}

fn apply_v3(conn: &Connection) -> AppResult<()> {
    let mut stmt = conn.prepare("PRAGMA table_info(project_meta)")?;
    let cols: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<Result<Vec<_>, _>>()?;
    if !cols.iter().any(|c| c == "fact_ledger_json") {
        conn.execute("ALTER TABLE project_meta ADD COLUMN fact_ledger_json TEXT", [])?;
    }
    if !cols.iter().any(|c| c == "key_items_json") {
        conn.execute("ALTER TABLE project_meta ADD COLUMN key_items_json TEXT", [])?;
    }
    Ok(())
}

fn apply_v4(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS chunk_embeddings (
            content_hash TEXT NOT NULL,
            model_key TEXT NOT NULL,
            dims INTEGER NOT NULL,
            vector_blob BLOB NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (content_hash, model_key)
        );
        CREATE INDEX IF NOT EXISTS idx_chunk_embeddings_model
            ON chunk_embeddings(model_key);
        "#,
    )?;
    Ok(())
}

fn apply_v5(conn: &Connection) -> AppResult<()> {
    let mut stmt = conn.prepare("PRAGMA table_info(project_meta)")?;
    let cols: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<Result<Vec<_>, _>>()?;
    if !cols.iter().any(|c| c == "wiki_json") {
        conn.execute("ALTER TABLE project_meta ADD COLUMN wiki_json TEXT", [])?;
    }
    Ok(())
}

fn apply_v1(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS project_meta (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            subtitle TEXT NOT NULL DEFAULT '',
            cover_tone TEXT NOT NULL DEFAULT 'slate',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            setup_json TEXT NOT NULL,
            architecture_json TEXT NOT NULL,
            cover_config_json TEXT
        );

        CREATE TABLE IF NOT EXISTS story_secrets (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            sort_order INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS characters (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            role TEXT NOT NULL,
            alive INTEGER NOT NULL DEFAULT 1,
            death_chapter INTEGER,
            payload_json TEXT NOT NULL,
            sort_order INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS character_aliases (
            id TEXT PRIMARY KEY,
            character_id TEXT NOT NULL,
            alias_name TEXT NOT NULL,
            valid_through_chapter INTEGER,
            FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS character_proposals (
            id TEXT PRIMARY KEY,
            character_id TEXT NOT NULL,
            status TEXT NOT NULL,
            payload_json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS plot_threads (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            schedule_kind TEXT NOT NULL DEFAULT 'now',
            status TEXT NOT NULL,
            due_chapter INTEGER NOT NULL,
            payload_json TEXT NOT NULL,
            sort_order INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS blueprints (
            chapter_number INTEGER PRIMARY KEY,
            title TEXT NOT NULL,
            locked INTEGER NOT NULL DEFAULT 0,
            base_hash TEXT NOT NULL,
            payload_json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS blueprint_suggestions (
            id TEXT PRIMARY KEY,
            chapter_number INTEGER NOT NULL,
            status TEXT NOT NULL,
            payload_json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS chapters (
            chapter_number INTEGER PRIMARY KEY,
            id TEXT NOT NULL UNIQUE,
            title TEXT NOT NULL,
            status TEXT NOT NULL,
            word_count INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL,
            payload_json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS chapter_trash (
            id TEXT PRIMARY KEY,
            chapter_number INTEGER NOT NULL,
            deleted_at TEXT NOT NULL,
            payload_json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS knowledge_docs (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            material_role TEXT NOT NULL,
            source_chapter INTEGER,
            updated_at TEXT NOT NULL,
            payload_json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS reference_archives (
            id TEXT PRIMARY KEY,
            source_title TEXT NOT NULL,
            intent TEXT NOT NULL,
            created_at TEXT NOT NULL,
            payload_json TEXT NOT NULL
        );

        -- FTS5 索引表（M3 扩展中文 bigram 分词检索）
        CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts USING fts5(
            doc_id UNINDEXED,
            material_role UNINDEXED,
            source_chapter UNINDEXED,
            title,
            body
        );
        "#,
    )?;
    Ok(())
}

use crate::error::{AppError, AppResult};
use crate::storage::cover::{save_cover_config_atomic, save_cover_image_atomic};
use crate::storage::migrations::run_migrations;
use crate::workspace::write_bytes_atomic;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookSummary {
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub cover_tone: String,
    pub updated_at: String,
    pub chapter_count: i64,
    pub finalized_count: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlueprintCasPatch {
    pub chapter_number: i64,
    pub base_hash: String,
    pub patch_json: Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlueprintCasResult {
    pub applied_chapters: Vec<i64>,
    pub stale_chapters: Vec<i64>,
    pub skipped_finalized: Vec<i64>,
}

fn default_unsaved_version() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnsavedCopyRecord {
    #[serde(default = "default_unsaved_version")]
    pub version: u32,
    pub chapter_number: i64,
    pub content: String,
    #[serde(default)]
    pub base_content: Option<String>,
    #[serde(default)]
    pub open_annotations: Vec<Value>,
    pub saved_at: String,
}

pub fn sha256_hex(content: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(content.as_bytes());
    format!("{:x}", hasher.finalize())
}

fn encode_f32_vec(vec: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(vec.len() * 4);
    for v in vec {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

fn decode_f32_vec(blob: &[u8]) -> Vec<f32> {
    if blob.len() % 4 != 0 {
        return Vec::new();
    }
    blob.chunks_exact(4)
        .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect()
}

fn sanitize_book_id(book_id: &str) -> AppResult<&str> {
    let trimmed = book_id.trim();
    if trimmed.is_empty()
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
    {
        return Err(AppError::InvalidInput("invalid book id".into()));
    }
    Ok(trimmed)
}

/// 单一本地书房存储管理器：<books_dir>/<bookId>/{project.sqlite, cover/, unsaved.json}
#[derive(Debug, Clone)]
pub struct LibraryStore {
    books_dir: PathBuf,
}

impl LibraryStore {
    pub fn new(books_dir: PathBuf) -> AppResult<Self> {
        fs::create_dir_all(&books_dir)?;
        Ok(Self { books_dir })
    }

    pub fn book_dir(&self, book_id: &str) -> AppResult<PathBuf> {
        Ok(self.books_dir.join(sanitize_book_id(book_id)?))
    }

    fn db_path(&self, book_id: &str) -> AppResult<PathBuf> {
        Ok(self.book_dir(book_id)?.join("project.sqlite"))
    }

    fn open_conn(&self, book_id: &str) -> AppResult<Connection> {
        let dir = self.book_dir(book_id)?;
        fs::create_dir_all(&dir)?;
        let conn = Connection::open(dir.join("project.sqlite"))?;
        run_migrations(&conn)?;
        Ok(conn)
    }

    fn open_existing_conn(&self, book_id: &str) -> AppResult<Connection> {
        let path = self.db_path(book_id)?;
        if !path.exists() {
            return Err(AppError::BookNotFound(book_id.to_string()));
        }
        let conn = Connection::open(path)?;
        run_migrations(&conn)?;
        Ok(conn)
    }

    pub fn list_books_summary(&self) -> AppResult<Vec<BookSummary>> {
        let mut out = Vec::new();
        if !self.books_dir.exists() {
            return Ok(out);
        }
        for entry in fs::read_dir(&self.books_dir)? {
            let entry = entry?;
            if !entry.file_type()?.is_dir() {
                continue;
            }
            let db_file = entry.path().join("project.sqlite");
            if !db_file.exists() {
                continue;
            }
            let Ok(conn) = Connection::open(&db_file) else {
                continue;
            };
            if run_migrations(&conn).is_err() {
                continue;
            }
            let meta = conn
                .query_row(
                    "SELECT id, title, subtitle, cover_tone, updated_at FROM project_meta LIMIT 1",
                    [],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, String>(2)?,
                            row.get::<_, String>(3)?,
                            row.get::<_, String>(4)?,
                        ))
                    },
                )
                .optional()?;
            if let Some((id, title, subtitle, cover_tone, updated_at)) = meta {
                let chapter_count: i64 =
                    conn.query_row("SELECT COUNT(*) FROM chapters", [], |r| r.get(0))?;
                let finalized_count: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM chapters WHERE status = 'finalized'",
                    [],
                    |r| r.get(0),
                )?;
                out.push(BookSummary {
                    id,
                    title,
                    subtitle,
                    cover_tone,
                    updated_at,
                    chapter_count,
                    finalized_count,
                });
            }
        }
        out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        Ok(out)
    }

    /// 在单个 SQLite IMMEDIATE 事务内持久化完整作品对象（匹配前端 BookProject JSON）。
    pub fn save_book_full(&self, book: &Value) -> AppResult<String> {
        let id = book
            .get("id")
            .and_then(|v| v.as_str())
            .ok_or_else(|| AppError::InvalidInput("book.id is required".into()))?;
        let mut conn = self.open_conn(id)?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;

        let title = book.get("title").and_then(|v| v.as_str()).unwrap_or("");
        let subtitle = book.get("subtitle").and_then(|v| v.as_str()).unwrap_or("");
        let cover_tone = book
            .get("coverTone")
            .and_then(|v| v.as_str())
            .unwrap_or("slate");
        let created_at = book.get("createdAt").and_then(|v| v.as_str()).unwrap_or("");
        let updated_at = book.get("updatedAt").and_then(|v| v.as_str()).unwrap_or("");
        let setup_json = serde_json::to_string(book.get("setup").unwrap_or(&json!({})))?;
        let arch_json = serde_json::to_string(book.get("architecture").unwrap_or(&json!({})))?;
        let cover_cfg_json = book
            .get("coverConfig")
            .map(serde_json::to_string)
            .transpose()?;
        let volumes_json = book
            .get("volumes")
            .map(serde_json::to_string)
            .transpose()?;
        let fact_ledger_json = book
            .get("factLedger")
            .map(serde_json::to_string)
            .transpose()?;
        let key_items_json = book
            .get("keyItems")
            .map(serde_json::to_string)
            .transpose()?;
        let wiki_json = book
            .get("wiki")
            .map(serde_json::to_string)
            .transpose()?;

        tx.execute("DELETE FROM project_meta", [])?;
        tx.execute(
            "INSERT INTO project_meta (id, title, subtitle, cover_tone, created_at, updated_at, setup_json, architecture_json, cover_config_json, volumes_json, fact_ledger_json, key_items_json, wiki_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            params![
                id,
                title,
                subtitle,
                cover_tone,
                created_at,
                updated_at,
                setup_json,
                arch_json,
                cover_cfg_json,
                volumes_json,
                fact_ledger_json,
                key_items_json,
                wiki_json
            ],
        )?;

        tx.execute("DELETE FROM story_secrets", [])?;
        if let Some(arr) = book.get("storySecrets").and_then(|v| v.as_array()) {
            for (idx, item) in arr.iter().enumerate() {
                tx.execute(
                    "INSERT INTO story_secrets (id, title, payload_json, sort_order) VALUES (?1, ?2, ?3, ?4)",
                    params![
                        item.get("id").and_then(|v| v.as_str()).unwrap_or(""),
                        item.get("title").and_then(|v| v.as_str()).unwrap_or(""),
                        serde_json::to_string(item)?,
                        idx as i64
                    ],
                )?;
            }
        }

        tx.execute("DELETE FROM character_aliases", [])?;
        tx.execute("DELETE FROM characters", [])?;
        if let Some(arr) = book.get("characters").and_then(|v| v.as_array()) {
            for (idx, item) in arr.iter().enumerate() {
                let cid = item.get("id").and_then(|v| v.as_str()).unwrap_or("");
                tx.execute(
                    "INSERT INTO characters (id, name, role, alive, death_chapter, payload_json, sort_order)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![
                        cid,
                        item.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                        item.get("role").and_then(|v| v.as_str()).unwrap_or(""),
                        if item.get("alive").and_then(|v| v.as_bool()).unwrap_or(true) {
                            1
                        } else {
                            0
                        },
                        item.get("deathChapter").and_then(|v| v.as_i64()),
                        serde_json::to_string(item)?,
                        idx as i64
                    ],
                )?;
                if let Some(aliases) = item.get("aliases").and_then(|v| v.as_array()) {
                    for (aidx, alias) in aliases.iter().enumerate() {
                        if let Some(name) = alias.as_str() {
                            tx.execute(
                                "INSERT INTO character_aliases (id, character_id, alias_name, valid_through_chapter)
                                 VALUES (?1, ?2, ?3, NULL)",
                                params![format!("{cid}-alias-{aidx}"), cid, name],
                            )?;
                        }
                    }
                }
            }
        }

        tx.execute("DELETE FROM character_proposals", [])?;
        if let Some(arr) = book.get("characterProposals").and_then(|v| v.as_array()) {
            for item in arr {
                tx.execute(
                    "INSERT INTO character_proposals (id, character_id, status, payload_json) VALUES (?1, ?2, ?3, ?4)",
                    params![
                        item.get("id").and_then(|v| v.as_str()).unwrap_or(""),
                        item.get("characterId").and_then(|v| v.as_str()).unwrap_or(""),
                        item.get("status").and_then(|v| v.as_str()).unwrap_or("pending"),
                        serde_json::to_string(item)?
                    ],
                )?;
            }
        }

        tx.execute("DELETE FROM plot_threads", [])?;
        if let Some(arr) = book.get("threads").and_then(|v| v.as_array()) {
            for (idx, item) in arr.iter().enumerate() {
                tx.execute(
                    "INSERT INTO plot_threads (id, title, schedule_kind, status, due_chapter, payload_json, sort_order)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![
                        item.get("id").and_then(|v| v.as_str()).unwrap_or(""),
                        item.get("title").and_then(|v| v.as_str()).unwrap_or(""),
                        item.get("scheduleKind").and_then(|v| v.as_str()).unwrap_or("now"),
                        item.get("status").and_then(|v| v.as_str()).unwrap_or("seeded"),
                        item.get("dueChapter").and_then(|v| v.as_i64()).unwrap_or(1),
                        serde_json::to_string(item)?,
                        idx as i64
                    ],
                )?;
            }
        }

        tx.execute("DELETE FROM blueprints", [])?;
        if let Some(arr) = book.get("blueprints").and_then(|v| v.as_array()) {
            for item in arr {
                let raw = serde_json::to_string(item)?;
                tx.execute(
                    "INSERT INTO blueprints (chapter_number, title, locked, base_hash, payload_json)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![
                        item.get("chapterNumber").and_then(|v| v.as_i64()).unwrap_or(1),
                        item.get("title").and_then(|v| v.as_str()).unwrap_or(""),
                        if item.get("locked").and_then(|v| v.as_bool()).unwrap_or(false) {
                            1
                        } else {
                            0
                        },
                        sha256_hex(&raw),
                        raw
                    ],
                )?;
            }
        }

        tx.execute("DELETE FROM blueprint_suggestions", [])?;
        if let Some(arr) = book.get("blueprintSuggestions").and_then(|v| v.as_array()) {
            for item in arr {
                tx.execute(
                    "INSERT INTO blueprint_suggestions (id, chapter_number, status, payload_json) VALUES (?1, ?2, ?3, ?4)",
                    params![
                        item.get("id").and_then(|v| v.as_str()).unwrap_or(""),
                        item.get("chapterNumber").and_then(|v| v.as_i64()).unwrap_or(1),
                        item.get("status").and_then(|v| v.as_str()).unwrap_or("pending"),
                        serde_json::to_string(item)?
                    ],
                )?;
            }
        }

        tx.execute("DELETE FROM chapters", [])?;
        if let Some(arr) = book.get("chapters").and_then(|v| v.as_array()) {
            for item in arr {
                let content = item.get("content").and_then(|v| v.as_str()).unwrap_or("");
                tx.execute(
                    "INSERT INTO chapters (chapter_number, id, title, status, word_count, updated_at, payload_json)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![
                        item.get("chapterNumber").and_then(|v| v.as_i64()).unwrap_or(1),
                        item.get("id").and_then(|v| v.as_str()).unwrap_or(""),
                        item.get("title").and_then(|v| v.as_str()).unwrap_or(""),
                        item.get("status").and_then(|v| v.as_str()).unwrap_or("planned"),
                        content.chars().filter(|c| !c.is_whitespace()).count() as i64,
                        item.get("updatedAt").and_then(|v| v.as_str()).unwrap_or(""),
                        serde_json::to_string(item)?
                    ],
                )?;
            }
        }

        tx.execute("DELETE FROM chapter_trash", [])?;
        if let Some(arr) = book.get("trash").and_then(|v| v.as_array()) {
            for item in arr {
                tx.execute(
                    "INSERT INTO chapter_trash (id, chapter_number, deleted_at, payload_json) VALUES (?1, ?2, ?3, ?4)",
                    params![
                        item.get("id").and_then(|v| v.as_str()).unwrap_or(""),
                        item.get("chapterNumber").and_then(|v| v.as_i64()).unwrap_or(1),
                        item.get("deletedAt").and_then(|v| v.as_str()).unwrap_or(""),
                        serde_json::to_string(item)?
                    ],
                )?;
            }
        }

        tx.execute("DELETE FROM knowledge_docs", [])?;
        tx.execute("DELETE FROM knowledge_fts", [])?;
        if let Some(arr) = book.get("knowledge").and_then(|v| v.as_array()) {
            for item in arr {
                let doc_id = item.get("id").and_then(|v| v.as_str()).unwrap_or("");
                let doc_title = item.get("title").and_then(|v| v.as_str()).unwrap_or("");
                let role = item
                    .get("materialRole")
                    .and_then(|v| v.as_str())
                    .unwrap_or("author-material");
                let src_ch = item.get("sourceChapter").and_then(|v| v.as_i64());
                let body = item.get("content").and_then(|v| v.as_str()).unwrap_or("");
                tx.execute(
                    "INSERT INTO knowledge_docs (id, title, material_role, source_chapter, updated_at, payload_json)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![
                        doc_id,
                        doc_title,
                        role,
                        src_ch,
                        item.get("updatedAt").and_then(|v| v.as_str()).unwrap_or(""),
                        serde_json::to_string(item)?
                    ],
                )?;
                tx.execute(
                    "INSERT INTO knowledge_fts (doc_id, material_role, source_chapter, title, body) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![doc_id, role, src_ch.unwrap_or(0), doc_title, body],
                )?;
            }
        }

        tx.execute("DELETE FROM reference_archives", [])?;
        if let Some(arr) = book.get("referenceArchives").and_then(|v| v.as_array()) {
            for item in arr {
                tx.execute(
                    "INSERT INTO reference_archives (id, source_title, intent, created_at, payload_json)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![
                        item.get("id").and_then(|v| v.as_str()).unwrap_or(""),
                        item.get("sourceTitle").and_then(|v| v.as_str()).unwrap_or(""),
                        item.get("intent").and_then(|v| v.as_str()).unwrap_or("style-only"),
                        item.get("createdAt").and_then(|v| v.as_str()).unwrap_or(""),
                        serde_json::to_string(item)?
                    ],
                )?;
            }
        }

        tx.commit()?;
        Ok(id.to_string())
    }

    pub fn load_book_full(&self, book_id: &str) -> AppResult<Value> {
        let conn = self.open_existing_conn(book_id)?;
        let (
            id,
            title,
            subtitle,
            cover_tone,
            created_at,
            updated_at,
            setup_raw,
            arch_raw,
            cover_raw,
            volumes_raw,
            fact_ledger_raw,
            key_items_raw,
            wiki_raw,
        ) = conn.query_row(
            "SELECT id, title, subtitle, cover_tone, created_at, updated_at, setup_json, architecture_json, cover_config_json, volumes_json, fact_ledger_json, key_items_json, wiki_json FROM project_meta LIMIT 1",
            [],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, String>(7)?,
                    row.get::<_, Option<String>>(8)?,
                    row.get::<_, Option<String>>(9)?,
                    row.get::<_, Option<String>>(10)?,
                    row.get::<_, Option<String>>(11)?,
                    row.get::<_, Option<String>>(12)?,
                ))
            },
        )?;

        let read_list = |sql: &str| -> AppResult<Vec<Value>> {
            let mut stmt = conn.prepare(sql)?;
            let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
            let mut items = Vec::new();
            for row in rows {
                items.push(serde_json::from_str(&row?)?);
            }
            Ok(items)
        };

        let mut obj = json!({
            "id": id,
            "title": title,
            "subtitle": subtitle,
            "coverTone": cover_tone,
            "createdAt": created_at,
            "updatedAt": updated_at,
            "setup": serde_json::from_str::<Value>(&setup_raw)?,
            "architecture": serde_json::from_str::<Value>(&arch_raw)?,
            "storySecrets": read_list("SELECT payload_json FROM story_secrets ORDER BY sort_order ASC")?,
            "characters": read_list("SELECT payload_json FROM characters ORDER BY sort_order ASC")?,
            "characterProposals": read_list("SELECT payload_json FROM character_proposals")?,
            "threads": read_list("SELECT payload_json FROM plot_threads ORDER BY sort_order ASC")?,
            "blueprints": read_list("SELECT payload_json FROM blueprints ORDER BY chapter_number ASC")?,
            "blueprintSuggestions": read_list("SELECT payload_json FROM blueprint_suggestions")?,
            "chapters": read_list("SELECT payload_json FROM chapters ORDER BY chapter_number ASC")?,
            "trash": read_list("SELECT payload_json FROM chapter_trash ORDER BY deleted_at DESC")?,
            "knowledge": read_list("SELECT payload_json FROM knowledge_docs ORDER BY updated_at DESC")?,
            "referenceArchives": read_list("SELECT payload_json FROM reference_archives ORDER BY created_at DESC")?,
        });

        if let Some(cfg) = cover_raw {
            obj["coverConfig"] = serde_json::from_str(&cfg)?;
        }
        if let Some(vols) = volumes_raw {
            obj["volumes"] = serde_json::from_str(&vols)?;
        }
        if let Some(facts) = fact_ledger_raw {
            obj["factLedger"] = serde_json::from_str(&facts)?;
        }
        if let Some(items) = key_items_raw {
            obj["keyItems"] = serde_json::from_str(&items)?;
        }
        if let Some(wiki) = wiki_raw {
            obj["wiki"] = serde_json::from_str(&wiki)?;
        }
        match self.load_unsaved_copy_checked(book_id)? {
            (Some(unsaved), _) => {
                obj["unsavedCopy"] = serde_json::to_value(unsaved)?;
            }
            (None, true) => {
                obj["unsavedCopyDamaged"] = json!(true);
            }
            (None, false) => {}
        }
        Ok(obj)
    }

    pub fn delete_book(&self, book_id: &str) -> AppResult<()> {
        let dir = self.book_dir(book_id)?;
        if dir.exists() {
            fs::remove_dir_all(dir)?;
        }
        Ok(())
    }

    /// 蓝图区间联动微调单卡原子 CAS：
    /// 逐章核验未定稿、未锁定且 base_hash 严格匹配，否则记入 stale_chapters / skipped_finalized。
    pub fn apply_blueprint_ripple_cas(
        &self,
        book_id: &str,
        patches: &[BlueprintCasPatch],
    ) -> AppResult<BlueprintCasResult> {
        let mut conn = self.open_existing_conn(book_id)?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut result = BlueprintCasResult {
            applied_chapters: Vec::new(),
            stale_chapters: Vec::new(),
            skipped_finalized: Vec::new(),
        };

        for patch in patches {
            let finalized: Option<String> = tx
                .query_row(
                    "SELECT status FROM chapters WHERE chapter_number = ?1",
                    [patch.chapter_number],
                    |r| r.get(0),
                )
                .optional()?;
            if finalized.as_deref() == Some("finalized") {
                result.skipped_finalized.push(patch.chapter_number);
                continue;
            }

            let row: Option<(i64, String, String)> = tx
                .query_row(
                    "SELECT locked, base_hash, payload_json FROM blueprints WHERE chapter_number = ?1",
                    [patch.chapter_number],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;

            let Some((locked, current_hash, payload_raw)) = row else {
                result.stale_chapters.push(patch.chapter_number);
                continue;
            };
            if locked != 0 {
                result.skipped_finalized.push(patch.chapter_number);
                continue;
            }
            if current_hash != patch.base_hash {
                result.stale_chapters.push(patch.chapter_number);
                continue;
            }

            let mut current_val: Value = serde_json::from_str(&payload_raw)?;
            if let (Some(dst), Some(src)) = (current_val.as_object_mut(), patch.patch_json.as_object()) {
                for (k, v) in src {
                    dst.insert(k.clone(), v.clone());
                }
            }
            let updated_raw = serde_json::to_string(&current_val)?;
            let next_title = current_val
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            tx.execute(
                "UPDATE blueprints SET title = ?1, base_hash = ?2, payload_json = ?3 WHERE chapter_number = ?4",
                params![next_title, sha256_hex(&updated_raw), updated_raw, patch.chapter_number],
            )?;
            result.applied_chapters.push(patch.chapter_number);
        }

        tx.commit()?;
        Ok(result)
    }

    pub fn save_cover_image(&self, book_id: &str, bytes: &[u8]) -> AppResult<String> {
        let cover_dir = self.book_dir(book_id)?.join("cover");
        save_cover_image_atomic(&cover_dir, bytes)
    }

    pub fn save_cover_config(&self, book_id: &str, config_json: &str) -> AppResult<()> {
        let cover_dir = self.book_dir(book_id)?.join("cover");
        save_cover_config_atomic(&cover_dir, config_json)
    }

    pub fn save_unsaved_copy(&self, book_id: &str, record: &UnsavedCopyRecord) -> AppResult<()> {
        let path = self.book_dir(book_id)?.join("unsaved.json");
        write_bytes_atomic(&path, &serde_json::to_vec_pretty(record)?)
    }

    pub fn load_unsaved_copy(&self, book_id: &str) -> AppResult<Option<UnsavedCopyRecord>> {
        let (rec, _) = self.load_unsaved_copy_checked(book_id)?;
        Ok(rec)
    }

    /// 读取未保存留存镜像；若文件损坏（JSON 解析失败或章号非法），
    /// 绝不静默删除，而是改名为 `unsaved.json.<short_id>.bad` 保留供作者排查。
    pub fn load_unsaved_copy_checked(
        &self,
        book_id: &str,
    ) -> AppResult<(Option<UnsavedCopyRecord>, bool)> {
        let path: PathBuf = self.book_dir(book_id)?.join("unsaved.json");
        if !path.exists() {
            return Ok((None, false));
        }
        let raw = fs::read_to_string(&path)?;
        match serde_json::from_str::<UnsavedCopyRecord>(&raw) {
            Ok(rec) if rec.chapter_number >= 1 => Ok((Some(rec), false)),
            _ => {
                let tag = &uuid::Uuid::new_v4().to_string()[..8];
                let bad_path = path.with_file_name(format!("unsaved.json.{tag}.bad"));
                let _ = fs::rename(&path, &bad_path);
                Ok((None, true))
            }
        }
    }

    pub fn clear_unsaved_copy(&self, book_id: &str) -> AppResult<()> {
        let path: PathBuf = self.book_dir(book_id)?.join("unsaved.json");
        if path.exists() {
            fs::remove_file(path)?;
        }
        Ok(())
    }

    /// 批量读取指定模型下已持久化的文本片段向量（按 content_hash 索引）。
    pub fn load_embeddings_batch(
        &self,
        book_id: &str,
        model_key: &str,
        hashes: &[String],
    ) -> AppResult<HashMap<String, Vec<f32>>> {
        let mut out = HashMap::new();
        if hashes.is_empty() {
            return Ok(out);
        }
        let conn = self.open_existing_conn(book_id)?;
        let wanted: HashSet<&str> = hashes.iter().map(String::as_str).collect();
        let mut stmt = conn.prepare(
            "SELECT content_hash, vector_blob FROM chunk_embeddings WHERE model_key = ?1",
        )?;
        let rows = stmt.query_map(params![model_key], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?))
        })?;
        for row in rows {
            let (hash, blob) = row?;
            if wanted.contains(hash.as_str()) {
                let vec = decode_f32_vec(&blob);
                if !vec.is_empty() {
                    out.insert(hash, vec);
                }
            }
        }
        Ok(out)
    }

    /// 批量写入文本片段向量至作品 SQLite 持久化缓存表（原子事务，自动覆盖旧值）。
    pub fn upsert_embeddings_batch(
        &self,
        book_id: &str,
        model_key: &str,
        items: &[(String, Vec<f32>)],
    ) -> AppResult<usize> {
        if items.is_empty() {
            return Ok(0);
        }
        let mut conn = self.open_existing_conn(book_id)?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now = chrono::Utc::now().to_rfc3339();
        let mut written = 0usize;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO chunk_embeddings (content_hash, model_key, dims, vector_blob, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(content_hash, model_key) DO UPDATE SET
                   dims = excluded.dims,
                   vector_blob = excluded.vector_blob,
                   updated_at = excluded.updated_at",
            )?;
            for (hash, vec) in items {
                if vec.is_empty() {
                    continue;
                }
                let blob = encode_f32_vec(vec);
                stmt.execute(params![hash, model_key, vec.len() as i64, blob, &now])?;
                written += 1;
            }
        }
        tx.commit()?;
        Ok(written)
    }

    /// 统计给定内容哈希集合在指定向量模型下已缓存的数量。
    pub fn count_embeddings_for_hashes(
        &self,
        book_id: &str,
        model_key: &str,
        hashes: &[String],
    ) -> AppResult<usize> {
        if hashes.is_empty() {
            return Ok(0);
        }
        let conn = self.open_existing_conn(book_id)?;
        let wanted: HashSet<&str> = hashes.iter().map(String::as_str).collect();
        let mut stmt =
            conn.prepare("SELECT content_hash FROM chunk_embeddings WHERE model_key = ?1")?;
        let rows = stmt.query_map(params![model_key], |row| row.get::<_, String>(0))?;
        let mut hits = 0usize;
        for row in rows {
            if wanted.contains(row?.as_str()) {
                hits += 1;
            }
        }
        Ok(hits)
    }

    #[allow(dead_code)]
    pub fn blueprint_hash(&self, book_id: &str, chapter_number: i64) -> AppResult<String> {
        let conn = self.open_existing_conn(book_id)?;
        let hash: String = conn.query_row(
            "SELECT base_hash FROM blueprints WHERE chapter_number = ?1",
            [chapter_number],
            |r| r.get(0),
        )?;
        Ok(hash)
    }

    #[allow(dead_code)]
    pub fn root(&self) -> &Path {
        &self.books_dir
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_book() -> Value {
        json!({
            "id": "book-test-1",
            "title": "潮汐灯塔",
            "subtitle": "测试作品",
            "coverTone": "slate",
            "createdAt": "2026-12-28T00:00:00Z",
            "updatedAt": "2026-12-28T01:00:00Z",
            "setup": { "genre": "悬疑", "targetChapters": 10, "wordsPerChapter": 3000 },
            "architecture": { "premise": "测试前提", "premiseConfirmed": true },
            "storySecrets": [{ "id": "s1", "title": "秘密A", "visibility": "restricted", "revealChapter": 8, "knownBy": {} }],
            "characters": [{ "id": "c1", "name": "沈青", "role": "主角", "aliases": ["沈小姐"], "alive": true, "timeline": [], "relations": [] }],
            "characterProposals": [],
            "threads": [{ "id": "t1", "title": "暗红蜡屑", "scheduleKind": "later", "status": "seeded", "dueChapter": 6 }],
            "blueprints": [
                { "chapterNumber": 1, "title": "第一章", "goal": "开篇", "locked": false },
                { "chapterNumber": 2, "title": "第二章", "goal": "推进", "locked": false }
            ],
            "blueprintSuggestions": [],
            "chapters": [
                { "id": "ch1", "chapterNumber": 1, "title": "第一章", "status": "finalized", "content": "定稿正文", "updatedAt": "2026-12-28T01:00:00Z" },
                { "id": "ch2", "chapterNumber": 2, "title": "第二章", "status": "draft", "content": "草稿正文", "updatedAt": "2026-12-28T01:00:00Z" }
            ],
            "trash": [],
            "knowledge": [{ "id": "kb1", "title": "设定.md", "materialRole": "author-material", "content": "灯塔规则", "chunks": ["灯塔规则"], "updatedAt": "2026-12-28T01:00:00Z" }],
            "referenceArchives": []
        })
    }

    #[test]
    fn sqlite_roundtrip_and_blueprint_cas_protection() {
        let dir = std::env::temp_dir().join(format!("inkwell-sqlite-test-{}", uuid::Uuid::new_v4()));
        let store = LibraryStore::new(dir.clone()).unwrap();

        let book = sample_book();
        store.save_book_full(&book).unwrap();

        let list = store.list_books_summary().unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].finalized_count, 1);
        assert_eq!(list[0].chapter_count, 2);

        let loaded = store.load_book_full("book-test-1").unwrap();
        assert_eq!(loaded["title"], "潮汐灯塔");
        assert_eq!(loaded["storySecrets"].as_array().unwrap().len(), 1);
        assert_eq!(loaded["characters"][0]["aliases"][0], "沈小姐");

        // 测试 CAS：第 1 章已定稿应跳过；第 2 章错误哈希记入 stale；正确哈希更新成功
        let h1 = store.blueprint_hash("book-test-1", 1).unwrap();
        let h2 = store.blueprint_hash("book-test-1", 2).unwrap();

        let stale_res = store
            .apply_blueprint_ripple_cas(
                "book-test-1",
                &[
                    BlueprintCasPatch {
                        chapter_number: 1,
                        base_hash: h1,
                        patch_json: json!({ "goal": "被拦截" }),
                    },
                    BlueprintCasPatch {
                        chapter_number: 2,
                        base_hash: "wrong-hash".into(),
                        patch_json: json!({ "goal": "被拦截" }),
                    },
                ],
            )
            .unwrap();
        assert_eq!(stale_res.skipped_finalized, vec![1]);
        assert_eq!(stale_res.stale_chapters, vec![2]);
        assert!(stale_res.applied_chapters.is_empty());

        let ok_res = store
            .apply_blueprint_ripple_cas(
                "book-test-1",
                &[BlueprintCasPatch {
                    chapter_number: 2,
                    base_hash: h2,
                    patch_json: json!({ "goal": "更新后的目标" }),
                }],
            )
            .unwrap();
        assert_eq!(ok_res.applied_chapters, vec![2]);

        let reloaded = store.load_book_full("book-test-1").unwrap();
        assert_eq!(reloaded["blueprints"][1]["goal"], "更新后的目标");

        // 测试崩溃未保存副本
        store
            .save_unsaved_copy(
                "book-test-1",
                &UnsavedCopyRecord {
                    version: 1,
                    chapter_number: 2,
                    content: "未保存内容".into(),
                    base_content: None,
                    open_annotations: vec![],
                    saved_at: "2026-12-28T02:00:00Z".into(),
                },
            )
            .unwrap();
        let with_unsaved = store.load_book_full("book-test-1").unwrap();
        assert_eq!(with_unsaved["unsavedCopy"]["content"], "未保存内容");
        store.clear_unsaved_copy("book-test-1").unwrap();
        assert!(store.load_unsaved_copy("book-test-1").unwrap().is_none());

        store.delete_book("book-test-1").unwrap();
        assert!(store.list_books_summary().unwrap().is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn unsaved_copy_persists_and_quarantines_corrupted_file_as_bad() {
        let dir = std::env::temp_dir().join(format!(
            "inkwell-unsaved-test-{}",
            uuid::Uuid::new_v4()
        ));
        let store = LibraryStore::new(dir.clone()).unwrap();
        let mut book = sample_book();
        book["id"] = json!("book-unsaved-1");
        store.save_book_full(&book).unwrap();

        let rec = UnsavedCopyRecord {
            version: 1,
            chapter_number: 1,
            content: "未保存的新段落".into(),
            base_content: Some("原段落".into()),
            open_annotations: vec![json!({ "id": "a1", "quote": "原段落", "comment": "加细节" })],
            saved_at: "2026-12-29T07:00:00Z".into(),
        };
        store.save_unsaved_copy("book-unsaved-1", &rec).unwrap();
        let (loaded, damaged) = store.load_unsaved_copy_checked("book-unsaved-1").unwrap();
        assert!(!damaged);
        let loaded = loaded.expect("unsaved copy should load");
        assert_eq!(loaded.content, "未保存的新段落");
        assert_eq!(loaded.open_annotations.len(), 1);

        // Corrupt the file and ensure it is quarantined to *.bad rather than deleted
        let unsaved_path = dir.join("book-unsaved-1").join("unsaved.json");
        fs::write(&unsaved_path, "{broken json").unwrap();
        let (loaded2, damaged2) = store.load_unsaved_copy_checked("book-unsaved-1").unwrap();
        assert!(loaded2.is_none());
        assert!(damaged2);
        assert!(!unsaved_path.exists());
        let bad_exists = fs::read_dir(dir.join("book-unsaved-1"))
            .unwrap()
            .filter_map(|e| e.ok())
            .any(|e| e.file_name().to_string_lossy().ends_with(".bad"));
        assert!(bad_exists);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn chunk_embeddings_cache_persists_binary_vectors_and_isolates_by_model() {
        let dir = std::env::temp_dir().join(format!(
            "inkwell-emb-cache-test-{}",
            uuid::Uuid::new_v4()
        ));
        let store = LibraryStore::new(dir.clone()).unwrap();
        let mut book = sample_book();
        book["id"] = json!("book-emb-1");
        store.save_book_full(&book).unwrap();

        let h1 = sha256_hex("雾钟只在涨潮前鸣响");
        let h2 = sha256_hex("铜铃编号规则");
        let written = store
            .upsert_embeddings_batch(
                "book-emb-1",
                "model-a",
                &[
                    (h1.clone(), vec![0.25, -0.5, 0.75]),
                    (h2.clone(), vec![1.0, 0.0, 0.0]),
                ],
            )
            .unwrap();
        assert_eq!(written, 2);

        let loaded = store
            .load_embeddings_batch("book-emb-1", "model-a", &[h1.clone(), h2.clone()])
            .unwrap();
        assert_eq!(loaded.len(), 2);
        assert!((loaded[&h1][0] - 0.25).abs() < 1e-6);
        assert!((loaded[&h1][1] + 0.5).abs() < 1e-6);

        // Switching embedding model isolates vector space cleanly
        assert_eq!(
            store
                .count_embeddings_for_hashes("book-emb-1", "model-a", &[h1.clone(), h2.clone()])
                .unwrap(),
            2
        );
        assert_eq!(
            store
                .count_embeddings_for_hashes("book-emb-1", "model-b", &[h1.clone(), h2.clone()])
                .unwrap(),
            0
        );

        let _ = fs::remove_dir_all(&dir);
    }
}

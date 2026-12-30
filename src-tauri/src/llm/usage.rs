use crate::error::AppResult;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmUsageStats {
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub total_tokens: Option<u64>,
    pub cached_input_tokens: Option<u64>,
}

impl LlmUsageStats {
    pub fn merge_from(&mut self, other: &LlmUsageStats) {
        if other.input_tokens.is_some() {
            self.input_tokens = other.input_tokens;
        }
        if other.output_tokens.is_some() {
            self.output_tokens = other.output_tokens;
        }
        if other.total_tokens.is_some() {
            self.total_tokens = other.total_tokens;
        }
        if other.cached_input_tokens.is_some() {
            self.cached_input_tokens = other.cached_input_tokens;
        }
    }

    pub fn is_empty(&self) -> bool {
        self.input_tokens.is_none()
            && self.output_tokens.is_none()
            && self.total_tokens.is_none()
            && self.cached_input_tokens.is_none()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmUsageRecord {
    pub id: String,
    pub book_id: String,
    pub chapter_number: Option<i64>,
    pub stage: String,
    pub model_name: String,
    pub protocol: String,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub total_tokens: Option<u64>,
    pub cached_input_tokens: Option<u64>,
    pub ttft_ms: Option<u64>,
    pub duration_ms: u64,
    pub status: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmUsageSummary {
    pub total_calls: u64,
    pub success_calls: u64,
    pub total_input_tokens: u64,
    pub total_output_tokens: u64,
    pub total_cached_tokens: u64,
    pub reported_usage_calls: u64,
    pub reported_cache_calls: u64,
    pub avg_ttft_ms: Option<u64>,
    pub records: Vec<LlmUsageRecord>,
}

/// 物理级 LLM 调用台账（独立 SQLite，不锁作品库，零密钥落盘）。
#[derive(Debug, Clone)]
pub struct UsageStore {
    db_path: PathBuf,
}

impl UsageStore {
    pub fn new(db_path: PathBuf) -> AppResult<Self> {
        let store = Self { db_path };
        let conn = store.open()?;
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS llm_usage_log (
                id TEXT PRIMARY KEY,
                book_id TEXT NOT NULL,
                chapter_number INTEGER,
                stage TEXT NOT NULL,
                model_name TEXT NOT NULL,
                protocol TEXT NOT NULL,
                input_tokens INTEGER,
                output_tokens INTEGER,
                total_tokens INTEGER,
                cached_input_tokens INTEGER,
                ttft_ms INTEGER,
                duration_ms INTEGER NOT NULL,
                status TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_usage_book_created
                ON llm_usage_log (book_id, created_at DESC);
            "#,
        )?;
        Ok(store)
    }

    fn open(&self) -> AppResult<Connection> {
        if let Some(parent) = self.db_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(&self.db_path)?;
        let _ = conn.pragma_update(None, "journal_mode", "WAL");
        let _ = conn.pragma_update(None, "busy_timeout", 3000);
        Ok(conn)
    }

    pub fn record(&self, rec: &LlmUsageRecord) {
        let Ok(conn) = self.open() else {
            return;
        };
        let _ = conn.execute(
            "INSERT OR REPLACE INTO llm_usage_log
             (id, book_id, chapter_number, stage, model_name, protocol, input_tokens, output_tokens, total_tokens, cached_input_tokens, ttft_ms, duration_ms, status, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
            params![
                rec.id,
                rec.book_id,
                rec.chapter_number,
                rec.stage,
                rec.model_name,
                rec.protocol,
                rec.input_tokens.map(|v| v as i64),
                rec.output_tokens.map(|v| v as i64),
                rec.total_tokens.map(|v| v as i64),
                rec.cached_input_tokens.map(|v| v as i64),
                rec.ttft_ms.map(|v| v as i64),
                rec.duration_ms as i64,
                rec.status,
                rec.created_at
            ],
        );
    }

    pub fn summarize(&self, book_id: Option<&str>, limit: usize) -> AppResult<LlmUsageSummary> {
        let conn = self.open()?;
        let clamped_limit = limit.clamp(1, 200) as i64;

        let (
            total_calls,
            success_calls,
            total_input_tokens,
            total_output_tokens,
            total_cached_tokens,
            reported_usage_calls,
            reported_cache_calls,
            avg_ttft,
        ): (i64, i64, i64, i64, i64, i64, i64, Option<f64>) = if let Some(bid) = book_id {
            conn.query_row(
                "SELECT
                    COUNT(*),
                    COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(COALESCE(input_tokens, 0)), 0),
                    COALESCE(SUM(COALESCE(output_tokens, 0)), 0),
                    COALESCE(SUM(COALESCE(cached_input_tokens, 0)), 0),
                    COALESCE(SUM(CASE WHEN input_tokens IS NOT NULL OR output_tokens IS NOT NULL THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN cached_input_tokens IS NOT NULL THEN 1 ELSE 0 END), 0),
                    AVG(ttft_ms)
                 FROM llm_usage_log
                 WHERE book_id = ?1",
                params![bid],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                    ))
                },
            )?
        } else {
            conn.query_row(
                "SELECT
                    COUNT(*),
                    COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(COALESCE(input_tokens, 0)), 0),
                    COALESCE(SUM(COALESCE(output_tokens, 0)), 0),
                    COALESCE(SUM(COALESCE(cached_input_tokens, 0)), 0),
                    COALESCE(SUM(CASE WHEN input_tokens IS NOT NULL OR output_tokens IS NOT NULL THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN cached_input_tokens IS NOT NULL THEN 1 ELSE 0 END), 0),
                    AVG(ttft_ms)
                 FROM llm_usage_log",
                [],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                    ))
                },
            )?
        };

        let mut records = Vec::new();
        let row_mapper = |r: &rusqlite::Row<'_>| -> rusqlite::Result<LlmUsageRecord> {
            Ok(LlmUsageRecord {
                id: r.get(0)?,
                book_id: r.get(1)?,
                chapter_number: r.get(2)?,
                stage: r.get(3)?,
                model_name: r.get(4)?,
                protocol: r.get(5)?,
                input_tokens: r.get::<_, Option<i64>>(6)?.map(|v| v.max(0) as u64),
                output_tokens: r.get::<_, Option<i64>>(7)?.map(|v| v.max(0) as u64),
                total_tokens: r.get::<_, Option<i64>>(8)?.map(|v| v.max(0) as u64),
                cached_input_tokens: r.get::<_, Option<i64>>(9)?.map(|v| v.max(0) as u64),
                ttft_ms: r.get::<_, Option<i64>>(10)?.map(|v| v.max(0) as u64),
                duration_ms: r.get::<_, i64>(11)?.max(0) as u64,
                status: r.get(12)?,
                created_at: r.get(13)?,
            })
        };

        if let Some(bid) = book_id {
            let mut stmt = conn.prepare(
                "SELECT id, book_id, chapter_number, stage, model_name, protocol, input_tokens, output_tokens, total_tokens, cached_input_tokens, ttft_ms, duration_ms, status, created_at
                 FROM llm_usage_log
                 WHERE book_id = ?1
                 ORDER BY created_at DESC
                 LIMIT ?2",
            )?;
            let rows = stmt.query_map(params![bid, clamped_limit], row_mapper)?;
            for row in rows {
                records.push(row?);
            }
        } else {
            let mut stmt = conn.prepare(
                "SELECT id, book_id, chapter_number, stage, model_name, protocol, input_tokens, output_tokens, total_tokens, cached_input_tokens, ttft_ms, duration_ms, status, created_at
                 FROM llm_usage_log
                 ORDER BY created_at DESC
                 LIMIT ?1",
            )?;
            let rows = stmt.query_map(params![clamped_limit], row_mapper)?;
            for row in rows {
                records.push(row?);
            }
        }

        Ok(LlmUsageSummary {
            total_calls: total_calls.max(0) as u64,
            success_calls: success_calls.max(0) as u64,
            total_input_tokens: total_input_tokens.max(0) as u64,
            total_output_tokens: total_output_tokens.max(0) as u64,
            total_cached_tokens: total_cached_tokens.max(0) as u64,
            reported_usage_calls: reported_usage_calls.max(0) as u64,
            reported_cache_calls: reported_cache_calls.max(0) as u64,
            avg_ttft_ms: avg_ttft.map(|v| v.round().max(0.0) as u64),
            records,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_and_summarizes_usage_per_book() {
        let dir = std::env::temp_dir().join(format!("inkwell-usage-test-{}", uuid::Uuid::new_v4()));
        let store = UsageStore::new(dir.join("usage.db")).unwrap();

        store.record(&LlmUsageRecord {
            id: "inv-1".into(),
            book_id: "book-a".into(),
            chapter_number: Some(1),
            stage: "正文起草".into(),
            model_name: "DeepSeek".into(),
            protocol: "openai-compatible".into(),
            input_tokens: Some(4000),
            output_tokens: Some(1200),
            total_tokens: Some(5200),
            cached_input_tokens: Some(2500),
            ttft_ms: Some(620),
            duration_ms: 4800,
            status: "completed".into(),
            created_at: "2026-12-30T10:00:00Z".into(),
        });
        store.record(&LlmUsageRecord {
            id: "inv-2".into(),
            book_id: "book-b".into(),
            chapter_number: Some(2),
            stage: "AI 审稿".into(),
            model_name: "Gemini".into(),
            protocol: "gemini".into(),
            input_tokens: Some(3000),
            output_tokens: Some(600),
            total_tokens: Some(3600),
            cached_input_tokens: None,
            ttft_ms: Some(400),
            duration_ms: 2200,
            status: "completed".into(),
            created_at: "2026-12-30T10:05:00Z".into(),
        });

        let a = store.summarize(Some("book-a"), 20).unwrap();
        assert_eq!(a.total_calls, 1);
        assert_eq!(a.total_input_tokens, 4000);
        assert_eq!(a.total_cached_tokens, 2500);
        assert_eq!(a.reported_cache_calls, 1);
        assert_eq!(a.avg_ttft_ms, Some(620));

        let all = store.summarize(None, 20).unwrap();
        assert_eq!(all.total_calls, 2);
        assert_eq!(all.reported_cache_calls, 1); // book-b cache was None, not counted as reported 0

        let _ = std::fs::remove_dir_all(&dir);
    }
}

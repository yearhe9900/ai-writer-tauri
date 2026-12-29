use crate::error::{AppError, AppResult};
use chrono::Utc;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Mutex;
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RunStatus {
    Running,
    Completed,
    Cancelled,
    Failed,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunRecord {
    pub id: String,
    pub book_id: String,
    pub chapter_number: Option<i64>,
    pub title: String,
    pub model_name: String,
    pub status: RunStatus,
    pub stream_output: String,
    pub recovery_candidate: Option<String>,
    pub error_code: Option<String>,
    pub started_at: String,
    pub last_progress_at: String,
    pub finished_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RunStreamEvent {
    Started {
        run_id: String,
    },
    Delta {
        run_id: String,
        delta: String,
        accumulated_len: usize,
        timestamp: String,
    },
    Completed {
        run_id: String,
        text: String,
    },
    Cancelled {
        run_id: String,
        recovery_candidate: Option<String>,
    },
    Failed {
        run_id: String,
        error_code: String,
        recovery_candidate: Option<String>,
    },
}

/// 异步生成任务中心：基于 CancellationToken 实现即时取消与失败恢复候选留存。
#[derive(Default)]
pub struct RunManager {
    tokens: Mutex<HashMap<String, CancellationToken>>,
    records: Mutex<Vec<RunRecord>>,
}

impl RunManager {
    pub fn start_run(
        &self,
        id: String,
        book_id: String,
        chapter_number: Option<i64>,
        title: String,
        model_name: String,
    ) -> AppResult<CancellationToken> {
        let now = Utc::now().to_rfc3339();
        let token = CancellationToken::new();
        {
            let mut tokens = self
                .tokens
                .lock()
                .map_err(|_| AppError::Internal("run tokens mutex poisoned".into()))?;
            tokens.insert(id.clone(), token.clone());
        }
        {
            let mut records = self
                .records
                .lock()
                .map_err(|_| AppError::Internal("run records mutex poisoned".into()))?;
            records.insert(
                0,
                RunRecord {
                    id,
                    book_id,
                    chapter_number,
                    title,
                    model_name,
                    status: RunStatus::Running,
                    stream_output: String::new(),
                    recovery_candidate: None,
                    error_code: None,
                    started_at: now.clone(),
                    last_progress_at: now,
                    finished_at: None,
                },
            );
            records.truncate(80);
        }
        Ok(token)
    }

    pub fn append_delta(&self, id: &str, delta: &str) {
        let now = Utc::now().to_rfc3339();
        if let Ok(mut records) = self.records.lock() {
            if let Some(rec) = records.iter_mut().find(|r| r.id == id) {
                rec.stream_output.push_str(delta);
                rec.last_progress_at = now;
            }
        }
    }

    pub fn finish_completed(&self, id: &str, final_text: String) {
        let now = Utc::now().to_rfc3339();
        if let Ok(mut tokens) = self.tokens.lock() {
            tokens.remove(id);
        }
        if let Ok(mut records) = self.records.lock() {
            if let Some(rec) = records.iter_mut().find(|r| r.id == id) {
                rec.status = RunStatus::Completed;
                rec.stream_output = final_text;
                rec.finished_at = Some(now);
            }
        }
    }

    pub fn finish_cancelled(&self, id: &str) -> Option<String> {
        let now = Utc::now().to_rfc3339();
        if let Ok(mut tokens) = self.tokens.lock() {
            tokens.remove(id);
        }
        if let Ok(mut records) = self.records.lock() {
            if let Some(rec) = records.iter_mut().find(|r| r.id == id) {
                rec.status = RunStatus::Cancelled;
                rec.finished_at = Some(now);
                let candidate = (!rec.stream_output.trim().is_empty())
                    .then(|| rec.stream_output.clone());
                rec.recovery_candidate = candidate.clone();
                return candidate;
            }
        }
        None
    }

    pub fn finish_failed(&self, id: &str, error_code: String) -> Option<String> {
        let now = Utc::now().to_rfc3339();
        if let Ok(mut tokens) = self.tokens.lock() {
            tokens.remove(id);
        }
        if let Ok(mut records) = self.records.lock() {
            if let Some(rec) = records.iter_mut().find(|r| r.id == id) {
                rec.status = RunStatus::Failed;
                rec.error_code = Some(error_code);
                rec.finished_at = Some(now);
                let candidate = (!rec.stream_output.trim().is_empty())
                    .then(|| rec.stream_output.clone());
                rec.recovery_candidate = candidate.clone();
                return candidate;
            }
        }
        None
    }

    pub fn cancel(&self, id: &str) -> AppResult<()> {
        let token = self
            .tokens
            .lock()
            .map_err(|_| AppError::Internal("run tokens mutex poisoned".into()))?
            .get(id)
            .cloned();
        if let Some(tok) = token {
            tok.cancel();
            Ok(())
        } else {
            Err(AppError::RunNotFound(id.to_string()))
        }
    }

    pub fn list_runs(&self) -> AppResult<Vec<RunRecord>> {
        let records = self
            .records
            .lock()
            .map_err(|_| AppError::Internal("run records mutex poisoned".into()))?;
        Ok(records.clone())
    }

    pub fn discard_recovery(&self, id: &str) -> AppResult<()> {
        let mut records = self
            .records
            .lock()
            .map_err(|_| AppError::Internal("run records mutex poisoned".into()))?;
        if let Some(rec) = records.iter_mut().find(|r| r.id == id) {
            rec.recovery_candidate = None;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn run_manager_preserves_recovery_on_cancel_and_discards() {
        let mgr = RunManager::default();
        let tok = mgr
            .start_run("r1".into(), "b1".into(), Some(3), "起草第3章".into(), "DeepSeek".into())
            .unwrap();
        mgr.append_delta("r1", "海雾涌上石阶");
        mgr.cancel("r1").unwrap();
        assert!(tok.is_cancelled());

        let candidate = mgr.finish_cancelled("r1");
        assert_eq!(candidate.as_deref(), Some("海雾涌上石阶"));

        let runs = mgr.list_runs().unwrap();
        assert_eq!(runs[0].status, RunStatus::Cancelled);
        assert_eq!(runs[0].recovery_candidate.as_deref(), Some("海雾涌上石阶"));

        mgr.discard_recovery("r1").unwrap();
        let runs_after = mgr.list_runs().unwrap();
        assert!(runs_after[0].recovery_candidate.is_none());
    }
}

use crate::error::{AppError, AppResult};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Mutex;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LeaseInfo {
    pub book_id: String,
    pub lease_id: String,
    pub owner_window: String,
}

/// 进程内项目会话租约锁：防止多窗口或失效会话同时写入同一作品 SQLite。
#[derive(Default)]
pub struct SessionLeaseRegistry {
    active: Mutex<HashMap<String, LeaseInfo>>,
}

impl SessionLeaseRegistry {
    pub fn acquire(&self, book_id: &str, owner_window: &str) -> AppResult<LeaseInfo> {
        let mut map = self
            .active
            .lock()
            .map_err(|_| AppError::Internal("lease mutex poisoned".into()))?;
        if let Some(existing) = map.get(book_id) {
            if existing.owner_window != owner_window {
                return Err(AppError::LeaseConflict(format!(
                    "book {} is locked by {}",
                    book_id, existing.owner_window
                )));
            }
            return Ok(existing.clone());
        }
        let info = LeaseInfo {
            book_id: book_id.to_string(),
            lease_id: Uuid::new_v4().to_string(),
            owner_window: owner_window.to_string(),
        };
        map.insert(book_id.to_string(), info.clone());
        Ok(info)
    }

    pub fn release(&self, book_id: &str, lease_id: &str) -> AppResult<()> {
        let mut map = self
            .active
            .lock()
            .map_err(|_| AppError::Internal("lease mutex poisoned".into()))?;
        if let Some(existing) = map.get(book_id) {
            if existing.lease_id == lease_id {
                map.remove(book_id);
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lease_prevents_concurrent_window_conflict_and_releases() {
        let reg = SessionLeaseRegistry::default();
        let l1 = reg.acquire("book-1", "win-main").unwrap();
        // 同窗口重入幂等
        let l1_again = reg.acquire("book-1", "win-main").unwrap();
        assert_eq!(l1.lease_id, l1_again.lease_id);
        // 另一窗口被拒
        let err = reg.acquire("book-1", "win-secondary").unwrap_err();
        assert_eq!(err.code(), "LEASE_CONFLICT");
        // 释放后可重新获取
        reg.release("book-1", &l1.lease_id).unwrap();
        let l2 = reg.acquire("book-1", "win-secondary").unwrap();
        assert_ne!(l1.lease_id, l2.lease_id);
    }
}

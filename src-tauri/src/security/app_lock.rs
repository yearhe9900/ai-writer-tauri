use crate::error::{AppError, AppResult};
use crate::workspace::write_bytes_atomic;
use argon2::{
    password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
    Argon2,
};
use rand_core::OsRng;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

/// 磁盘持久化结构：仅保存 Argon2id 加盐哈希，绝不落明文密码。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct PersistedAppLock {
    enabled: bool,
    password_hash: Option<String>,
    hint: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppLockStatus {
    pub enabled: bool,
    pub has_passcode: bool,
    pub hint: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppLockUpdateInput {
    pub enabled: bool,
    pub current_passcode: Option<String>,
    pub new_passcode: Option<String>,
    pub hint: Option<String>,
}

pub struct AppLockStore {
    path: PathBuf,
    data: PersistedAppLock,
}

impl AppLockStore {
    pub fn load(path: PathBuf) -> AppResult<Self> {
        let data = if path.exists() {
            let raw = fs::read_to_string(&path)?;
            serde_json::from_str::<PersistedAppLock>(&raw).unwrap_or_default()
        } else {
            PersistedAppLock::default()
        };
        Ok(Self { path, data })
    }

    pub fn status(&self) -> AppLockStatus {
        AppLockStatus {
            enabled: self.data.enabled,
            has_passcode: self.data.password_hash.is_some(),
            hint: self.data.hint.clone(),
        }
    }

    pub fn verify(&self, passcode: &str) -> AppResult<bool> {
        if !self.data.enabled {
            return Ok(true);
        }
        let hash_str = self
            .data
            .password_hash
            .as_deref()
            .ok_or(AppError::LockNotConfigured)?;
        let parsed = PasswordHash::new(hash_str).map_err(|_| AppError::LockHashError)?;
        Ok(Argon2::default()
            .verify_password(passcode.as_bytes(), &parsed)
            .is_ok())
    }

    pub fn update(&mut self, input: AppLockUpdateInput) -> AppResult<AppLockStatus> {
        // 如果当前已启用且已有密码，修改密码或关闭锁时需先核验旧密码（若传入）
        if self.data.enabled && self.data.password_hash.is_some() {
            if let Some(current) = input.current_passcode.as_deref() {
                if !self.verify(current)? {
                    return Err(AppError::LockInvalidPasscode);
                }
            }
        }

        if let Some(new_pwd) = input.new_passcode.filter(|p| !p.is_empty()) {
            let salt = SaltString::generate(&mut OsRng);
            let hash = Argon2::default()
                .hash_password(new_pwd.as_bytes(), &salt)
                .map_err(|_| AppError::LockHashError)?
                .to_string();
            self.data.password_hash = Some(hash);
        }

        if input.enabled && self.data.password_hash.is_none() {
            return Err(AppError::LockPasscodeRequired);
        }

        self.data.enabled = input.enabled;
        if let Some(hint) = input.hint {
            self.data.hint = hint.trim().to_string();
        }

        let json = serde_json::to_vec_pretty(&self.data)?;
        write_bytes_atomic(&self.path, &json)?;
        Ok(self.status())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_lock_hashes_and_verifies_without_plaintext() {
        let dir = std::env::temp_dir().join(format!("inkwell-lock-test-{}", std::process::id()));
        let path = dir.join("app_lock.json");
        let _ = fs::remove_dir_all(&dir);

        let mut store = AppLockStore::load(path.clone()).unwrap();
        assert!(!store.status().enabled);

        // 未设密码时禁止开启锁
        let err = store
            .update(AppLockUpdateInput {
                enabled: true,
                current_passcode: None,
                new_passcode: None,
                hint: None,
            })
            .unwrap_err();
        assert_eq!(err.code(), "LOCK_PASSCODE_REQUIRED");

        // 设置密码并开启锁
        let status = store
            .update(AppLockUpdateInput {
                enabled: true,
                current_passcode: None,
                new_passcode: Some("secret-2026".into()),
                hint: Some("年份".into()),
            })
            .unwrap();
        assert!(status.enabled && status.has_passcode);

        // 确认落盘不含明文
        let raw = fs::read_to_string(&path).unwrap();
        assert!(!raw.contains("secret-2026"));
        assert!(raw.contains("$argon2id$"));

        // 校验正确与错误密码
        assert!(store.verify("secret-2026").unwrap());
        assert!(!store.verify("wrong").unwrap());

        // 重新加载后仍有效
        let reloaded = AppLockStore::load(path).unwrap();
        assert!(reloaded.verify("secret-2026").unwrap());

        let _ = fs::remove_dir_all(&dir);
    }
}

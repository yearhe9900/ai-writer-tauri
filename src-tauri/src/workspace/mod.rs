use crate::error::AppResult;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};

/// 应用全局数据目录定位器
#[derive(Debug, Clone)]
pub struct AppDataPaths {
    pub root: PathBuf,
}

impl AppDataPaths {
    pub fn new(root: PathBuf) -> AppResult<Self> {
        fs::create_dir_all(&root)?;
        Ok(Self { root })
    }

    pub fn lock_config_path(&self) -> PathBuf {
        self.root.join("app_lock.json")
    }

    pub fn books_dir(&self) -> PathBuf {
        self.root.join("books")
    }

    pub fn backups_dir(&self) -> PathBuf {
        self.root.join("backups")
    }

    pub fn usage_db_path(&self) -> PathBuf {
        self.root.join("usage.db")
    }
}

/// 原子写入文件：先写入同目录临时文件并 fsync，再 rename 替换，
/// 避免断电或进程异常退出留下半截 JSON 配置。
pub fn write_bytes_atomic(path: &Path, bytes: &[u8]) -> AppResult<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp_name = format!(
        ".{}.tmp.{}",
        path.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file"),
        std::process::id()
    );
    let tmp_path = path.with_file_name(tmp_name);

    {
        let mut file = File::create(&tmp_path)?;
        file.write_all(bytes)?;
        file.sync_all()?;
    }

    fs::rename(&tmp_path, path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_write_creates_and_replaces_file() {
        let dir = std::env::temp_dir().join(format!("inkwell-atomic-test-{}", std::process::id()));
        let target = dir.join("config.json");
        write_bytes_atomic(&target, br#"{"v":1}"#).unwrap();
        assert_eq!(fs::read(&target).unwrap(), br#"{"v":1}"#);
        write_bytes_atomic(&target, br#"{"v":2}"#).unwrap();
        assert_eq!(fs::read(&target).unwrap(), br#"{"v":2}"#);
        let _ = fs::remove_dir_all(&dir);
    }
}

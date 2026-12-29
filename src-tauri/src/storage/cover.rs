use crate::error::{AppError, AppResult};
use crate::workspace::write_bytes_atomic;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::Path;

const MAX_COVER_BYTES: usize = 10 * 1024 * 1024;

/// 魔数校验：仅允许真实 PNG / JPEG / WebP，拒绝伪造后缀文件。
pub fn detect_image_ext(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 8 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" {
        return Some("png");
    }
    if bytes.len() >= 3 && &bytes[0..3] == b"\xFF\xD8\xFF" {
        return Some("jpg");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("webp");
    }
    None
}

/// 原子保存封面图片（带 SHA-256 文件名与大小/魔数校验）。
pub fn save_cover_image_atomic(cover_dir: &Path, bytes: &[u8]) -> AppResult<String> {
    if bytes.is_empty() || bytes.len() > MAX_COVER_BYTES {
        return Err(AppError::CoverInvalidImage("size out of range (1B–10MB)".into()));
    }
    let ext = detect_image_ext(bytes)
        .ok_or_else(|| AppError::CoverInvalidImage("unsupported magic bytes".into()))?;

    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let hex = format!("{:x}", hasher.finalize());
    let file_name = format!("cover-{}.{}", &hex[..16], ext);
    let target = cover_dir.join(&file_name);

    write_bytes_atomic(&target, bytes)?;
    Ok(file_name)
}

/// 原子写入封面配置 JSON（提交点）。
pub fn save_cover_config_atomic(cover_dir: &Path, config_json: &str) -> AppResult<()> {
    let target = cover_dir.join("cover.json");
    write_bytes_atomic(&target, config_json.as_bytes())
}

#[allow(dead_code)]
pub fn read_cover_config(cover_dir: &Path) -> AppResult<Option<String>> {
    let target = cover_dir.join("cover.json");
    if !target.exists() {
        return Ok(None);
    }
    Ok(Some(fs::read_to_string(target)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_magic_bytes_and_saves_cover() {
        let dir = std::env::temp_dir().join(format!("inkwell-cover-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);

        // 非法文件拒绝
        let err = save_cover_image_atomic(&dir, b"not an image").unwrap_err();
        assert_eq!(err.code(), "COVER_INVALID_IMAGE");

        // 合法 PNG 头
        let png = b"\x89PNG\r\n\x1a\nfake-body-data";
        let name = save_cover_image_atomic(&dir, png).unwrap();
        assert!(name.starts_with("cover-") && name.ends_with(".png"));
        assert!(dir.join(name).exists());

        let _ = fs::remove_dir_all(&dir);
    }
}

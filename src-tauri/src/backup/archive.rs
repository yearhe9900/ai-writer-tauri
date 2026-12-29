use crate::error::{AppError, AppResult};
use crate::storage::repository::{sha256_hex, LibraryStore};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{Cursor, Read, Write};
use std::path::Path;
use uuid::Uuid;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

pub const ARCHIVE_FORMAT: &str = "inkwell-portable-v1";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveManifest {
    pub format: String,
    pub exported_at: String,
    pub book_title: String,
    pub checksums: BTreeMap<String, String>,
}

/// 导出合并 Markdown 或纯文本 TXT。
pub fn export_book_text(book: &Value, format: &str, only_finalized: bool) -> String {
    let title = book.get("title").and_then(|v| v.as_str()).unwrap_or("Untitled");
    let subtitle = book
        .get("setup")
        .and_then(|s| s.get("logline"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .or_else(|| book.get("subtitle").and_then(|v| v.as_str()))
        .unwrap_or("");
    let chapters = book
        .get("chapters")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let filtered: Vec<&Value> = chapters
        .iter()
        .filter(|c| !only_finalized || c.get("status").and_then(|s| s.as_str()) == Some("finalized"))
        .collect();

    if format.eq_ignore_ascii_case("txt") {
        let mut parts = vec![format!("{title}\n{}", "=".repeat(title.chars().count().max(4) * 2))];
        for ch in filtered {
            let num = ch.get("chapterNumber").and_then(|v| v.as_i64()).unwrap_or(0);
            let ch_title = ch.get("title").and_then(|v| v.as_str()).unwrap_or("");
            let content = ch.get("content").and_then(|v| v.as_str()).unwrap_or("");
            parts.push(format!("第{num}章 {ch_title}\n\n{content}"));
        }
        parts.join("\n\n---\n\n")
    } else {
        let mut parts = vec![if subtitle.is_empty() {
            format!("# {title}")
        } else {
            format!("# {title}\n\n> {subtitle}")
        }];
        for ch in filtered {
            let num = ch.get("chapterNumber").and_then(|v| v.as_i64()).unwrap_or(0);
            let ch_title = ch.get("title").and_then(|v| v.as_str()).unwrap_or("");
            let content = ch.get("content").and_then(|v| v.as_str()).unwrap_or("");
            parts.push(format!("## 第 {num} 章 · {ch_title}\n\n{content}"));
        }
        parts.join("\n\n---\n\n")
    }
}

/// 将单部作品打包为 .ainovel ZIP 字节流（含 manifest.json、book.json 与 cover/ 资产）。
pub fn build_portable_archive_bytes(library: &LibraryStore, book_id: &str) -> AppResult<(String, Vec<u8>)> {
    let book = library.load_book_full(book_id)?;
    let book_title = book
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("Untitled")
        .to_string();
    let book_json = serde_json::to_string_pretty(&book)?;

    let mut checksums = BTreeMap::new();
    checksums.insert("book.json".into(), sha256_hex(&book_json));

    let mut buf = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut buf);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

        zip.start_file("book.json", opts)
            .map_err(|e| AppError::ArchiveInvalid(e.to_string()))?;
        zip.write_all(book_json.as_bytes())?;

        // 附带封面目录中的受管资产（如果存在）
        let cover_dir = library.book_dir(book_id)?.join("cover");
        if cover_dir.is_dir() {
            for entry in fs::read_dir(&cover_dir)? {
                let entry = entry?;
                if !entry.file_type()?.is_file() {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().to_string();
                if name.starts_with('.') {
                    continue;
                }
                let data = fs::read(entry.path())?;
                let zip_key = format!("cover/{name}");
                checksums.insert(zip_key.clone(), sha256_hex(&String::from_utf8_lossy(&data)));
                zip.start_file(&zip_key, opts)
                    .map_err(|e| AppError::ArchiveInvalid(e.to_string()))?;
                zip.write_all(&data)?;
            }
        }

        let manifest = ArchiveManifest {
            format: ARCHIVE_FORMAT.into(),
            exported_at: Utc::now().to_rfc3339(),
            book_title: book_title.clone(),
            checksums,
        };
        let manifest_json = serde_json::to_string_pretty(&manifest)?;
        zip.start_file("manifest.json", opts)
            .map_err(|e| AppError::ArchiveInvalid(e.to_string()))?;
        zip.write_all(manifest_json.as_bytes())?;
        zip.finish()
            .map_err(|e| AppError::ArchiveInvalid(e.to_string()))?;
    }

    Ok((book_title, buf.into_inner()))
}

pub fn export_portable_archive(library: &LibraryStore, book_id: &str, dest_path: &Path) -> AppResult<String> {
    let (_, bytes) = build_portable_archive_bytes(library, book_id)?;
    if let Some(parent) = dest_path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut file = File::create(dest_path)?;
    file.write_all(&bytes)?;
    file.sync_all()?;
    Ok(dest_path.to_string_lossy().to_string())
}

/// 校验并恢复 .ainovel 便携归档：强制校验 SHA-256，并始终另存为新副本（不覆盖现有作品）。
pub fn restore_portable_archive_bytes(library: &LibraryStore, bytes: &[u8]) -> AppResult<String> {
    let mut archive = ZipArchive::new(Cursor::new(bytes))
        .map_err(|e| AppError::ArchiveInvalid(format!("invalid zip: {e}")))?;

    let mut manifest_raw = String::new();
    archive
        .by_name("manifest.json")
        .map_err(|_| AppError::ArchiveInvalid("missing manifest.json".into()))?
        .read_to_string(&mut manifest_raw)?;
    let manifest: ArchiveManifest = serde_json::from_str(&manifest_raw)
        .map_err(|e| AppError::ArchiveInvalid(format!("bad manifest: {e}")))?;

    if manifest.format != ARCHIVE_FORMAT {
        return Err(AppError::ArchiveInvalid(format!(
            "unsupported format: {}",
            manifest.format
        )));
    }

    let mut book_raw = String::new();
    archive
        .by_name("book.json")
        .map_err(|_| AppError::ArchiveInvalid("missing book.json".into()))?
        .read_to_string(&mut book_raw)?;

    let expected_hash = manifest
        .checksums
        .get("book.json")
        .ok_or_else(|| AppError::ArchiveInvalid("missing book.json checksum".into()))?;
    if &sha256_hex(&book_raw) != expected_hash {
        return Err(AppError::ArchiveInvalid("book.json checksum mismatch".into()));
    }

    let mut book: Value = serde_json::from_str(&book_raw)
        .map_err(|e| AppError::ArchiveInvalid(format!("bad book.json: {e}")))?;
    let new_id = format!("book-{}", Uuid::new_v4().simple());
    let old_title = book
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("Untitled")
        .to_string();
    book["id"] = Value::String(new_id.clone());
    book["title"] = Value::String(format!("{old_title}（归档恢复副本）"));
    book["updatedAt"] = Value::String(Utc::now().to_rfc3339());

    library.save_book_full(&book)?;
    Ok(new_id)
}

pub fn restore_portable_archive(library: &LibraryStore, src_path: &Path) -> AppResult<String> {
    let bytes = fs::read(src_path)?;
    restore_portable_archive_bytes(library, &bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn exports_verifies_and_restores_archive_as_new_copy() {
        let dir = std::env::temp_dir().join(format!("inkwell-archive-test-{}", Uuid::new_v4()));
        let lib = LibraryStore::new(dir.clone()).unwrap();
        let book = json!({
            "id": "orig-1",
            "title": "潮汐灯塔",
            "subtitle": "旧闻",
            "coverTone": "slate",
            "createdAt": "2026-12-28T00:00:00Z",
            "updatedAt": "2026-12-28T00:00:00Z",
            "setup": { "logline": "孤岛谜案" },
            "architecture": {},
            "chapters": [
                { "id": "c1", "chapterNumber": 1, "title": "雾墙", "status": "finalized", "content": "定稿正文", "updatedAt": "2026-12-28T00:00:00Z" },
                { "id": "c2", "chapterNumber": 2, "title": "草稿", "status": "draft", "content": "未定稿内容", "updatedAt": "2026-12-28T00:00:00Z" }
            ]
        });
        lib.save_book_full(&book).unwrap();

        // 仅定稿导出过滤掉草稿
        let md = export_book_text(&book, "md", true);
        assert!(md.contains("定稿正文"));
        assert!(!md.contains("未定稿内容"));

        // 打包 -> 恢复为新副本
        let (_, bytes) = build_portable_archive_bytes(&lib, "orig-1").unwrap();
        let restored_id = restore_portable_archive_bytes(&lib, &bytes).unwrap();
        assert_ne!(restored_id, "orig-1");
        let list = lib.list_books_summary().unwrap();
        assert_eq!(list.len(), 2);

        // 篡改内容后校验拒绝
        let mut bad_buf = Cursor::new(Vec::new());
        {
            let mut zw = ZipWriter::new(&mut bad_buf);
            let opts = SimpleFileOptions::default();
            zw.start_file("manifest.json", opts).unwrap();
            zw.write_all(br#"{"format":"inkwell-portable-v1","exportedAt":"2026","bookTitle":"x","checksums":{"book.json":"deadbeef"}}"#).unwrap();
            zw.start_file("book.json", opts).unwrap();
            zw.write_all(br#"{"id":"x","title":"tampered"}"#).unwrap();
            zw.finish().unwrap();
        }
        let err = restore_portable_archive_bytes(&lib, &bad_buf.into_inner()).unwrap_err();
        assert_eq!(err.code(), "ARCHIVE_INVALID");

        let _ = fs::remove_dir_all(&dir);
    }
}

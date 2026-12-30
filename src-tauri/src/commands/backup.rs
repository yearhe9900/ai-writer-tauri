use crate::backup::archive::{
    build_portable_archive_bytes, export_book_text, export_portable_archive,
    restore_portable_archive, restore_portable_archive_bytes,
};
use crate::backup::epub::{build_epub_bytes, build_split_chapters_zip_bytes};
use crate::backup::importer::{parse_imported_document_bytes, ParsedImportedDocument};
use crate::backup::webdav::{test_webdav, upload_archive, WebDavConfig, WebDavResult};
use crate::error::{AppError, AppResult};
use crate::llm::types::ProxyConfig;
use crate::skills::{scan_skill_safety, SkillSafetyReport};
use crate::AppState;
use serde::Serialize;
use serde_json::Value;
use std::path::Path;
use tauri::State;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveBytesPayload {
    pub file_name: String,
    pub bytes: Vec<u8>,
}

#[tauri::command]
pub fn export_book_formatted(
    state: State<'_, AppState>,
    book_id: String,
    format: String,
    only_finalized: bool,
) -> AppResult<String> {
    let book = state.library.load_book_full(&book_id)?;
    Ok(export_book_text(&book, &format, only_finalized))
}

#[tauri::command]
pub fn export_book_epub_bytes(
    state: State<'_, AppState>,
    book_id: String,
    only_finalized: bool,
) -> AppResult<ArchiveBytesPayload> {
    let (title, bytes) = build_epub_bytes(&state.library, &book_id, only_finalized)?;
    let safe_title: String = title
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '_'
            } else {
                c
            }
        })
        .collect();
    Ok(ArchiveBytesPayload {
        file_name: format!("{}.epub", safe_title.trim()),
        bytes,
    })
}

#[tauri::command]
pub fn export_book_split_zip_bytes(
    state: State<'_, AppState>,
    book_id: String,
    only_finalized: bool,
) -> AppResult<ArchiveBytesPayload> {
    let (title, bytes) = build_split_chapters_zip_bytes(&state.library, &book_id, only_finalized)?;
    let safe_title: String = title
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '_'
            } else {
                c
            }
        })
        .collect();
    Ok(ArchiveBytesPayload {
        file_name: format!("{}-chapters.zip", safe_title.trim()),
        bytes,
    })
}

#[tauri::command]
pub fn backup_export_archive(
    state: State<'_, AppState>,
    book_id: String,
    dest_path: String,
) -> AppResult<String> {
    export_portable_archive(&state.library, &book_id, Path::new(&dest_path))
}

#[tauri::command]
pub fn backup_restore_archive(state: State<'_, AppState>, src_path: String) -> AppResult<String> {
    restore_portable_archive(&state.library, Path::new(&src_path))
}

#[tauri::command]
pub fn backup_export_archive_bytes(
    state: State<'_, AppState>,
    book_id: String,
) -> AppResult<ArchiveBytesPayload> {
    let (title, bytes) = build_portable_archive_bytes(&state.library, &book_id)?;
    let safe_title: String = title
        .chars()
        .map(|c| {
            if c == '/' || c == '\\' || c == ':' || c == '*' || c == '?' || c == '"' {
                '_'
            } else {
                c
            }
        })
        .collect();
    Ok(ArchiveBytesPayload {
        file_name: format!("{}.ainovel", safe_title.trim()),
        bytes,
    })
}

#[tauri::command]
pub fn backup_restore_archive_bytes(
    state: State<'_, AppState>,
    bytes: Vec<u8>,
) -> AppResult<Value> {
    let new_id = restore_portable_archive_bytes(&state.library, &bytes)?;
    state.library.load_book_full(&new_id)
}

#[tauri::command]
pub fn import_parse_document_bytes(
    file_name: String,
    bytes: Vec<u8>,
) -> AppResult<ParsedImportedDocument> {
    parse_imported_document_bytes(&file_name, &bytes)
}

#[tauri::command]
pub async fn webdav_test_connection(
    config: WebDavConfig,
    proxy: ProxyConfig,
) -> AppResult<WebDavResult> {
    test_webdav(&config, &proxy).await
}

#[tauri::command]
pub async fn webdav_upload_book_archive(
    state: State<'_, AppState>,
    book_id: String,
    config: WebDavConfig,
    proxy: ProxyConfig,
) -> AppResult<WebDavResult> {
    let (title, bytes) = build_portable_archive_bytes(&state.library, &book_id)?;
    let safe_title: String = title
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    let file_name = format!("{safe_title}.ainovel");
    upload_archive(&config, &proxy, &file_name, bytes).await
}

#[tauri::command]
pub fn skill_scan_markdown(content: String) -> AppResult<SkillSafetyReport> {
    let report = scan_skill_safety(&content);
    if !report.safe {
        return Err(AppError::SkillUnsafeContent(
            report.blocked_reasons.join(", "),
        ));
    }
    Ok(report)
}

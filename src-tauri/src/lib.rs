mod backup;
mod commands;
mod domain;
mod error;
mod llm;
mod retrieval;
mod security;
mod skills;
mod storage;
mod workflow;
mod workspace;

use llm::usage::UsageStore;
use security::app_lock::AppLockStore;
use std::sync::Mutex;
use storage::lease::SessionLeaseRegistry;
use storage::repository::LibraryStore;
use tauri::Manager;
use workflow::RunManager;
use workspace::AppDataPaths;

pub struct AppState {
    pub paths: AppDataPaths,
    pub lock_store: Mutex<AppLockStore>,
    pub library: LibraryStore,
    pub leases: SessionLeaseRegistry,
    pub runs: RunManager,
    pub usage_store: UsageStore,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let root = app
                .path()
                .app_data_dir()
                .map_err(|_| error::AppError::AppDataUnavailable)?;
            let paths = AppDataPaths::new(root)?;
            security::keyring_store::init_store(paths.root.clone())?;
            let lock_store = AppLockStore::load(paths.lock_config_path())?;
            let library = LibraryStore::new(paths.books_dir())?;
            let leases = SessionLeaseRegistry::default();
            let runs = RunManager::default();
            let usage_store = UsageStore::new(paths.usage_db_path())?;
            app.manage(AppState {
                paths,
                lock_store: Mutex::new(lock_store),
                library,
                leases,
                runs,
                usage_store,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::system::app_info,
            commands::system::lock_get_status,
            commands::system::lock_verify,
            commands::system::lock_update,
            commands::system::secret_set,
            commands::system::secret_has,
            commands::system::secret_delete,
            commands::library::library_list_books,
            commands::library::library_get_book,
            commands::library::library_save_book,
            commands::library::library_delete_book,
            commands::library::library_acquire_lease,
            commands::library::library_release_lease,
            commands::library::library_apply_blueprint_cas,
            commands::library::library_save_cover_image,
            commands::library::library_save_cover_config,
            commands::library::library_save_unsaved_copy,
            commands::library::library_clear_unsaved_copy,
            commands::llm::llm_discover_clis,
            commands::llm::llm_test_connection,
            commands::llm::llm_fetch_models,
            commands::llm::llm_probe_context_window,
            commands::llm::llm_stream_run,
            commands::llm::llm_list_usage,
            commands::llm::workflow_cancel_run,
            commands::llm::workflow_list_runs,
            commands::llm::workflow_discard_recovery,
            commands::retrieval::kb_search_lanes,
            commands::retrieval::kb_search_hybrid,
            commands::retrieval::kb_embedding_status,
            commands::retrieval::kb_sync_embeddings,
            commands::retrieval::kb_check_conflict,
            commands::retrieval::kb_chunk_preview,
            commands::retrieval::context_assemble_chapter,
            commands::writing::patch_apply_paragraph,
            commands::writing::patch_filter_review_drift,
            commands::writing::style_select_samples,
            commands::writing::style_detect_leaks,
            commands::writing::character_check_death_state,
            commands::writing::prompt_build_workflow,
            commands::backup::export_book_formatted,
            commands::backup::export_book_epub_bytes,
            commands::backup::export_book_split_zip_bytes,
            commands::backup::backup_export_archive,
            commands::backup::backup_restore_archive,
            commands::backup::backup_export_archive_bytes,
            commands::backup::backup_restore_archive_bytes,
            commands::backup::import_parse_document_bytes,
            commands::backup::webdav_test_connection,
            commands::backup::webdav_upload_book_archive,
            commands::backup::skill_scan_markdown,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

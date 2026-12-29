use crate::error::AppResult;
use crate::storage::lease::LeaseInfo;
use crate::storage::repository::{
    BlueprintCasPatch, BlueprintCasResult, BookSummary, UnsavedCopyRecord,
};
use crate::AppState;
use serde_json::Value;
use tauri::State;

#[tauri::command]
pub fn library_list_books(state: State<'_, AppState>) -> AppResult<Vec<BookSummary>> {
    state.library.list_books_summary()
}

#[tauri::command]
pub fn library_get_book(state: State<'_, AppState>, book_id: String) -> AppResult<Value> {
    state.library.load_book_full(&book_id)
}

#[tauri::command]
pub fn library_save_book(state: State<'_, AppState>, book: Value) -> AppResult<String> {
    state.library.save_book_full(&book)
}

#[tauri::command]
pub fn library_delete_book(state: State<'_, AppState>, book_id: String) -> AppResult<()> {
    state.library.delete_book(&book_id)
}

#[tauri::command]
pub fn library_acquire_lease(
    state: State<'_, AppState>,
    book_id: String,
    owner_window: String,
) -> AppResult<LeaseInfo> {
    state.leases.acquire(&book_id, &owner_window)
}

#[tauri::command]
pub fn library_release_lease(
    state: State<'_, AppState>,
    book_id: String,
    lease_id: String,
) -> AppResult<()> {
    state.leases.release(&book_id, &lease_id)
}

#[tauri::command]
pub fn library_apply_blueprint_cas(
    state: State<'_, AppState>,
    book_id: String,
    patches: Vec<BlueprintCasPatch>,
) -> AppResult<BlueprintCasResult> {
    state.library.apply_blueprint_ripple_cas(&book_id, &patches)
}

#[tauri::command]
pub fn library_save_cover_image(
    state: State<'_, AppState>,
    book_id: String,
    bytes: Vec<u8>,
) -> AppResult<String> {
    state.library.save_cover_image(&book_id, &bytes)
}

#[tauri::command]
pub fn library_save_cover_config(
    state: State<'_, AppState>,
    book_id: String,
    config_json: String,
) -> AppResult<()> {
    state.library.save_cover_config(&book_id, &config_json)
}

#[tauri::command]
pub fn library_save_unsaved_copy(
    state: State<'_, AppState>,
    book_id: String,
    record: UnsavedCopyRecord,
) -> AppResult<()> {
    state.library.save_unsaved_copy(&book_id, &record)
}

#[tauri::command]
pub fn library_clear_unsaved_copy(state: State<'_, AppState>, book_id: String) -> AppResult<()> {
    state.library.clear_unsaved_copy(&book_id)
}

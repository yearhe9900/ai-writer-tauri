use crate::error::AppResult;
use crate::security::app_lock::{AppLockStatus, AppLockUpdateInput};
use crate::security::keyring_store;
use crate::AppState;
use serde::Serialize;
use tauri::State;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub name: &'static str,
    pub version: &'static str,
    pub platform: &'static str,
    pub arch: &'static str,
    pub data_dir: String,
}

#[tauri::command]
pub fn app_info(state: State<'_, AppState>) -> AppInfo {
    AppInfo {
        name: "Inkwell Studio",
        version: env!("CARGO_PKG_VERSION"),
        platform: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        data_dir: state.paths.root.to_string_lossy().to_string(),
    }
}

#[tauri::command]
pub fn lock_get_status(state: State<'_, AppState>) -> AppResult<AppLockStatus> {
    let guard = state
        .lock_store
        .lock()
        .map_err(|_| crate::error::AppError::Internal("lock mutex poisoned".into()))?;
    Ok(guard.status())
}

#[tauri::command]
pub fn lock_verify(state: State<'_, AppState>, passcode: String) -> AppResult<bool> {
    let guard = state
        .lock_store
        .lock()
        .map_err(|_| crate::error::AppError::Internal("lock mutex poisoned".into()))?;
    guard.verify(&passcode)
}

#[tauri::command]
pub fn lock_update(
    state: State<'_, AppState>,
    input: AppLockUpdateInput,
) -> AppResult<AppLockStatus> {
    let mut guard = state
        .lock_store
        .lock()
        .map_err(|_| crate::error::AppError::Internal("lock mutex poisoned".into()))?;
    guard.update(input)
}

#[tauri::command]
pub fn secret_set(key: String, value: String) -> AppResult<()> {
    keyring_store::set_secret(&key, &value)
}

#[tauri::command]
pub fn secret_has(key: String) -> AppResult<bool> {
    keyring_store::has_secret(&key)
}

#[tauri::command]
pub fn secret_delete(key: String) -> AppResult<()> {
    keyring_store::delete_secret(&key)
}

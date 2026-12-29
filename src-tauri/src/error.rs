use serde::Serialize;
use std::collections::BTreeMap;

/// 统一结构化错误：后端仅返回稳定错误码与参数，
/// 由前端按当前界面语言 (zh-CN / en-US / ja-JP) 本地化渲染。
#[derive(Debug, Clone, Serialize)]
pub struct ErrorPayload {
    pub code: &'static str,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub params: BTreeMap<String, String>,
}

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("IO_ERROR")]
    Io(#[from] std::io::Error),

    #[error("JSON_ERROR")]
    Json(#[from] serde_json::Error),

    #[error("APP_DATA_UNAVAILABLE")]
    AppDataUnavailable,

    #[error("LOCK_NOT_CONFIGURED")]
    LockNotConfigured,

    #[error("LOCK_INVALID_PASSCODE")]
    LockInvalidPasscode,

    #[error("LOCK_PASSCODE_REQUIRED")]
    LockPasscodeRequired,

    #[error("LOCK_HASH_ERROR")]
    LockHashError,

    #[error("KEYRING_ERROR")]
    KeyringError(String),

    #[error("INVALID_INPUT")]
    InvalidInput(String),

    #[error("INTERNAL_ERROR")]
    Internal(String),

    #[error("STORAGE_DB_ERROR")]
    Db(#[from] rusqlite::Error),

    #[error("BOOK_NOT_FOUND")]
    BookNotFound(String),

    #[error("LEASE_CONFLICT")]
    LeaseConflict(String),

    #[error("CAS_MISMATCH")]
    CasMismatch(String),

    #[error("CHAPTER_FINALIZED_READONLY")]
    ChapterFinalizedReadonly(i64),

    #[error("COVER_INVALID_IMAGE")]
    CoverInvalidImage(String),

    #[error("LLM_INVALID_URL")]
    LlmInvalidUrl(String),

    #[error("LLM_NETWORK_ERROR")]
    LlmNetworkError(String),

    #[error("LLM_HTTP_ERROR")]
    LlmHttpError { status: u16, detail: String },

    #[error("LLM_CANCELLED")]
    LlmCancelled,

    #[error("LLM_CONTEXT_TOO_LONG")]
    LlmContextTooLong(String),

    #[error("RUN_NOT_FOUND")]
    RunNotFound(String),

    #[error("PATCH_INVALID")]
    PatchInvalid(String),

    #[error("PATCH_AUTHOR_NOTE_SKIPPED")]
    PatchAuthorNoteSkipped(String),

    #[error("PATCH_CONTRADICTORY_SKIP")]
    PatchContradictorySkip(String),

    #[error("ARCHIVE_INVALID")]
    ArchiveInvalid(String),

    #[error("WEBDAV_ERROR")]
    WebDavError(String),

    #[error("SKILL_UNSAFE_CONTENT")]
    SkillUnsafeContent(String),
}

impl AppError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Io(_) => "IO_ERROR",
            Self::Json(_) => "JSON_ERROR",
            Self::AppDataUnavailable => "APP_DATA_UNAVAILABLE",
            Self::LockNotConfigured => "LOCK_NOT_CONFIGURED",
            Self::LockInvalidPasscode => "LOCK_INVALID_PASSCODE",
            Self::LockPasscodeRequired => "LOCK_PASSCODE_REQUIRED",
            Self::LockHashError => "LOCK_HASH_ERROR",
            Self::KeyringError(_) => "KEYRING_ERROR",
            Self::InvalidInput(_) => "INVALID_INPUT",
            Self::Internal(_) => "INTERNAL_ERROR",
            Self::Db(_) => "STORAGE_DB_ERROR",
            Self::BookNotFound(_) => "BOOK_NOT_FOUND",
            Self::LeaseConflict(_) => "LEASE_CONFLICT",
            Self::CasMismatch(_) => "CAS_MISMATCH",
            Self::ChapterFinalizedReadonly(_) => "CHAPTER_FINALIZED_READONLY",
            Self::CoverInvalidImage(_) => "COVER_INVALID_IMAGE",
            Self::LlmInvalidUrl(_) => "LLM_INVALID_URL",
            Self::LlmNetworkError(_) => "LLM_NETWORK_ERROR",
            Self::LlmHttpError { .. } => "LLM_HTTP_ERROR",
            Self::LlmCancelled => "LLM_CANCELLED",
            Self::LlmContextTooLong(_) => "LLM_CONTEXT_TOO_LONG",
            Self::RunNotFound(_) => "RUN_NOT_FOUND",
            Self::PatchInvalid(_) => "PATCH_INVALID",
            Self::PatchAuthorNoteSkipped(_) => "PATCH_AUTHOR_NOTE_SKIPPED",
            Self::PatchContradictorySkip(_) => "PATCH_CONTRADICTORY_SKIP",
            Self::ArchiveInvalid(_) => "ARCHIVE_INVALID",
            Self::WebDavError(_) => "WEBDAV_ERROR",
            Self::SkillUnsafeContent(_) => "SKILL_UNSAFE_CONTENT",
        }
    }

    pub fn to_payload(&self) -> ErrorPayload {
        let mut params = BTreeMap::new();
        match self {
            Self::Io(err) => {
                params.insert("detail".into(), err.to_string());
            }
            Self::Json(err) => {
                params.insert("detail".into(), err.to_string());
            }
            Self::KeyringError(detail)
            | Self::InvalidInput(detail)
            | Self::Internal(detail)
            | Self::BookNotFound(detail)
            | Self::LeaseConflict(detail)
            | Self::CasMismatch(detail)
            | Self::CoverInvalidImage(detail)
            | Self::LlmInvalidUrl(detail)
            | Self::LlmNetworkError(detail)
            | Self::LlmContextTooLong(detail)
            | Self::RunNotFound(detail)
            | Self::PatchInvalid(detail)
            | Self::PatchAuthorNoteSkipped(detail)
            | Self::PatchContradictorySkip(detail)
            | Self::ArchiveInvalid(detail)
            | Self::WebDavError(detail)
            | Self::SkillUnsafeContent(detail) => {
                params.insert("detail".into(), detail.clone());
            }
            Self::LlmHttpError { status, detail } => {
                params.insert("status".into(), status.to_string());
                params.insert("detail".into(), detail.clone());
            }
            Self::Db(err) => {
                params.insert("detail".into(), err.to_string());
            }
            Self::ChapterFinalizedReadonly(ch) => {
                params.insert("chapter".into(), ch.to_string());
            }
            _ => {}
        }
        ErrorPayload {
            code: self.code(),
            params,
        }
    }
}

impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        self.to_payload().serialize(serializer)
    }
}

pub type AppResult<T> = Result<T, AppError>;

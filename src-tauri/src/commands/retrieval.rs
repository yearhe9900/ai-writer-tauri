use crate::domain::context::{
    assemble_chapter_context_with_overrides, AssembledContext, ChapterPromptOverrides,
};
use crate::error::AppResult;
use crate::llm::types::{ModelConfig, ProxyConfig};
use crate::retrieval::chunker::chunk_text;
use crate::retrieval::search::{
    check_knowledge_conflict, search_knowledge_lanes, ConflictCheckResult, KnowledgeDocInput,
    LaneSearchResult,
};
use crate::retrieval::semantic::hybrid_search_knowledge_lanes;
use crate::AppState;
use tauri::State;

fn read_docs(state: &State<'_, AppState>, book_id: &str) -> AppResult<Vec<KnowledgeDocInput>> {
    let book = state.library.load_book_full(book_id)?;
    let docs: Vec<KnowledgeDocInput> = book
        .get("knowledge")
        .and_then(|v| serde_json::from_value(v.clone()).ok())
        .unwrap_or_default();
    Ok(docs)
}

#[tauri::command]
pub fn kb_search_lanes(
    state: State<'_, AppState>,
    book_id: String,
    query: String,
    current_chapter: i64,
    include_finalized_lane: bool,
) -> AppResult<LaneSearchResult> {
    let docs = read_docs(&state, &book_id)?;
    Ok(search_knowledge_lanes(
        &docs,
        &query,
        current_chapter,
        include_finalized_lane,
    ))
}

#[tauri::command]
pub async fn kb_search_hybrid(
    state: State<'_, AppState>,
    book_id: String,
    query: String,
    current_chapter: i64,
    include_finalized_lane: bool,
    embedding_model: Option<ModelConfig>,
    rerank_model: Option<ModelConfig>,
    proxy: ProxyConfig,
) -> AppResult<LaneSearchResult> {
    let docs = read_docs(&state, &book_id)?;
    Ok(hybrid_search_knowledge_lanes(
        &docs,
        &query,
        current_chapter,
        include_finalized_lane,
        embedding_model.as_ref(),
        rerank_model.as_ref(),
        &proxy,
    )
    .await)
}

#[tauri::command]
pub fn kb_check_conflict(
    state: State<'_, AppState>,
    book_id: String,
    title: String,
    content: String,
    material_role: String,
) -> AppResult<ConflictCheckResult> {
    let docs = read_docs(&state, &book_id)?;
    Ok(check_knowledge_conflict(
        &docs,
        &title,
        &content,
        &material_role,
    ))
}

#[tauri::command]
pub fn kb_chunk_preview(content: String, max_len: Option<usize>) -> Vec<String> {
    chunk_text(&content, max_len.unwrap_or(320))
}

#[tauri::command]
pub fn context_assemble_chapter(
    state: State<'_, AppState>,
    book_id: String,
    chapter_number: i64,
    author_note: Option<String>,
    active_skills: Option<Vec<String>>,
    custom_guidance: Option<String>,
    role_tone: Option<String>,
    creative_strategy: Option<String>,
) -> AppResult<AssembledContext> {
    let book = state.library.load_book_full(&book_id)?;
    let overrides = ChapterPromptOverrides {
        custom_guidance: custom_guidance.as_deref(),
        role_tone: role_tone.as_deref(),
        creative_strategy: creative_strategy.as_deref(),
    };
    Ok(assemble_chapter_context_with_overrides(
        &book,
        chapter_number,
        author_note.as_deref().unwrap_or(""),
        active_skills.as_deref().unwrap_or(&[]),
        &overrides,
    ))
}

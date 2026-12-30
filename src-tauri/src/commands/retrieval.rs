use crate::domain::context::{
    assemble_chapter_context_with_hits, build_knowledge_query_seed, AssembledContext,
    ChapterPromptOverrides,
};
use crate::error::AppResult;
use crate::llm::types::{ModelConfig, ProxyConfig};
use crate::retrieval::chunker::chunk_text;
use crate::retrieval::search::{
    check_knowledge_conflict, search_knowledge_lanes, ConflictCheckResult, KnowledgeDocInput,
    LaneSearchResult,
};
use crate::retrieval::semantic::{
    get_book_embedding_status, hybrid_search_knowledge_lanes_cached, sync_book_embeddings,
    EmbeddingIndexStatus,
};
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
    Ok(hybrid_search_knowledge_lanes_cached(
        Some(&state.library),
        Some(&book_id),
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
pub fn kb_embedding_status(
    state: State<'_, AppState>,
    book_id: String,
    embedding_model: ModelConfig,
) -> AppResult<EmbeddingIndexStatus> {
    let docs = read_docs(&state, &book_id)?;
    Ok(get_book_embedding_status(
        &state.library,
        &book_id,
        &docs,
        &embedding_model,
    ))
}

#[tauri::command]
pub async fn kb_sync_embeddings(
    state: State<'_, AppState>,
    book_id: String,
    embedding_model: ModelConfig,
    proxy: ProxyConfig,
) -> AppResult<EmbeddingIndexStatus> {
    let docs = read_docs(&state, &book_id)?;
    Ok(sync_book_embeddings(
        &state.library,
        &book_id,
        &docs,
        &embedding_model,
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
pub async fn context_assemble_chapter(
    state: State<'_, AppState>,
    book_id: String,
    chapter_number: i64,
    author_note: Option<String>,
    active_skills: Option<Vec<String>>,
    custom_guidance: Option<String>,
    role_tone: Option<String>,
    creative_strategy: Option<String>,
    embedding_model: Option<ModelConfig>,
    rerank_model: Option<ModelConfig>,
    proxy: Option<ProxyConfig>,
) -> AppResult<AssembledContext> {
    let book = state.library.load_book_full(&book_id)?;
    let overrides = ChapterPromptOverrides {
        custom_guidance: custom_guidance.as_deref(),
        role_tone: role_tone.as_deref(),
        creative_strategy: creative_strategy.as_deref(),
    };
    let precomputed = if embedding_model.is_some() || rerank_model.is_some() {
        let docs: Vec<KnowledgeDocInput> = book
            .get("knowledge")
            .and_then(|v| serde_json::from_value(v.clone()).ok())
            .unwrap_or_default();
        let query_seed = build_knowledge_query_seed(&book, chapter_number);
        let eff_proxy = proxy.unwrap_or_default();
        Some(
            hybrid_search_knowledge_lanes_cached(
                Some(&state.library),
                Some(&book_id),
                &docs,
                &query_seed,
                chapter_number,
                true,
                embedding_model.as_ref(),
                rerank_model.as_ref(),
                &eff_proxy,
            )
            .await,
        )
    } else {
        None
    };
    Ok(assemble_chapter_context_with_hits(
        &book,
        chapter_number,
        author_note.as_deref().unwrap_or(""),
        active_skills.as_deref().unwrap_or(&[]),
        &overrides,
        precomputed,
    ))
}

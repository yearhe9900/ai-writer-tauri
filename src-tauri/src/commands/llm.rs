use crate::error::{AppError, AppResult};
use crate::llm::cli::{self, DetectedLocalCli};
use crate::llm::service;
use crate::llm::types::{LlmHealthResult, LlmMessage, ModelConfig, ProxyConfig};
use crate::llm::usage::{LlmUsageRecord, LlmUsageSummary};
use crate::workflow::{RunRecord, RunStreamEvent};
use crate::AppState;
use chrono::Utc;
use std::time::Instant;
use tauri::ipc::Channel;
use tauri::State;
use uuid::Uuid;

#[tauri::command]
pub async fn llm_discover_clis() -> Vec<DetectedLocalCli> {
    cli::discover_local_clis().await
}

#[tauri::command]
pub async fn llm_test_connection(
    model: ModelConfig,
    proxy: ProxyConfig,
) -> AppResult<LlmHealthResult> {
    service::test_connection(&model, &proxy).await
}

#[tauri::command]
pub async fn llm_fetch_models(model: ModelConfig, proxy: ProxyConfig) -> AppResult<Vec<String>> {
    service::fetch_model_list(&model, &proxy).await
}

#[tauri::command]
pub async fn llm_probe_context_window(
    model: ModelConfig,
    proxy: ProxyConfig,
) -> Option<service::ProbedContextWindow> {
    service::probe_context_window(&model, &proxy).await
}

#[tauri::command]
pub async fn llm_stream_run(
    state: State<'_, AppState>,
    book_id: String,
    chapter_number: Option<i64>,
    title: String,
    model: ModelConfig,
    proxy: ProxyConfig,
    messages: Vec<LlmMessage>,
    on_event: Channel<RunStreamEvent>,
) -> AppResult<String> {
    let started_wall = Instant::now();
    let run_id = Uuid::new_v4().to_string();
    let token = state.runs.start_run(
        run_id.clone(),
        book_id.clone(),
        chapter_number,
        title.clone(),
        model.name.clone(),
    )?;
    let _ = on_event.send(RunStreamEvent::Started {
        run_id: run_id.clone(),
    });

    let runs_ref = &state.runs;
    let res = service::stream_completion(&model, &proxy, &messages, token, |delta, full| {
        runs_ref.append_delta(&run_id, delta);
        let _ = on_event.send(RunStreamEvent::Delta {
            run_id: run_id.clone(),
            delta: delta.to_string(),
            accumulated_len: full.len(),
            timestamp: Utc::now().to_rfc3339(),
        });
    })
    .await;

    let protocol_str = serde_json::to_value(model.protocol)
        .ok()
        .and_then(|v| v.as_str().map(ToString::to_string))
        .unwrap_or_else(|| "openai-compatible".into());

    match res {
        Ok(outcome) => {
            state.usage_store.record(&LlmUsageRecord {
                id: run_id.clone(),
                book_id,
                chapter_number,
                stage: title,
                model_name: model.name.clone(),
                protocol: protocol_str,
                input_tokens: outcome.usage.input_tokens,
                output_tokens: outcome.usage.output_tokens,
                total_tokens: outcome.usage.total_tokens,
                cached_input_tokens: outcome.usage.cached_input_tokens,
                ttft_ms: outcome.ttft_ms,
                duration_ms: outcome.duration_ms,
                status: "completed".into(),
                created_at: Utc::now().to_rfc3339(),
            });
            state.runs.finish_completed(&run_id, outcome.text.clone());
            let _ = on_event.send(RunStreamEvent::Completed {
                run_id: run_id.clone(),
                text: outcome.text,
            });
            Ok(run_id)
        }
        Err(AppError::LlmCancelled) => {
            state.usage_store.record(&LlmUsageRecord {
                id: run_id.clone(),
                book_id,
                chapter_number,
                stage: title,
                model_name: model.name.clone(),
                protocol: protocol_str,
                input_tokens: None,
                output_tokens: None,
                total_tokens: None,
                cached_input_tokens: None,
                ttft_ms: None,
                duration_ms: started_wall.elapsed().as_millis() as u64,
                status: "cancelled".into(),
                created_at: Utc::now().to_rfc3339(),
            });
            let candidate = state.runs.finish_cancelled(&run_id);
            let _ = on_event.send(RunStreamEvent::Cancelled {
                run_id: run_id.clone(),
                recovery_candidate: candidate,
            });
            Ok(run_id)
        }
        Err(err) => {
            let code = err.code().to_string();
            state.usage_store.record(&LlmUsageRecord {
                id: run_id.clone(),
                book_id,
                chapter_number,
                stage: title,
                model_name: model.name.clone(),
                protocol: protocol_str,
                input_tokens: None,
                output_tokens: None,
                total_tokens: None,
                cached_input_tokens: None,
                ttft_ms: None,
                duration_ms: started_wall.elapsed().as_millis() as u64,
                status: format!("failed:{code}"),
                created_at: Utc::now().to_rfc3339(),
            });
            let candidate = state.runs.finish_failed(&run_id, code.clone());
            let _ = on_event.send(RunStreamEvent::Failed {
                run_id: run_id.clone(),
                error_code: code,
                recovery_candidate: candidate,
            });
            Err(err)
        }
    }
}

#[tauri::command]
pub fn llm_list_usage(
    state: State<'_, AppState>,
    book_id: Option<String>,
    limit: Option<usize>,
) -> AppResult<LlmUsageSummary> {
    state
        .usage_store
        .summarize(book_id.as_deref(), limit.unwrap_or(60))
}

#[tauri::command]
pub fn workflow_cancel_run(state: State<'_, AppState>, run_id: String) -> AppResult<()> {
    state.runs.cancel(&run_id)
}

#[tauri::command]
pub fn workflow_list_runs(state: State<'_, AppState>) -> AppResult<Vec<RunRecord>> {
    state.runs.list_runs()
}

#[tauri::command]
pub fn workflow_discard_recovery(state: State<'_, AppState>, run_id: String) -> AppResult<()> {
    state.runs.discard_recovery(&run_id)
}

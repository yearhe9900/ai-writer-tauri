use crate::domain::patch::{
    apply_paragraph_patch, filter_surviving_issues_for_drift, DriftFilterResult, DriftIssueInput,
    PatchApplyResult, PatchEdit, SkippedNote,
};
use crate::domain::prompts::{build_workflow_prompt, BuiltPrompt, PromptBuildInput};
use crate::domain::style::{
    detect_style_leaks, select_style_samples, writes_death_state, StyleSampleChapter,
    StyleSampleReport,
};
use crate::error::AppResult;

#[tauri::command]
pub fn patch_apply_paragraph(
    original_text: String,
    edits: Vec<PatchEdit>,
    skipped: Vec<SkippedNote>,
    protected_issue_ids: Vec<String>,
) -> AppResult<PatchApplyResult> {
    apply_paragraph_patch(&original_text, &edits, &skipped, &protected_issue_ids)
}

#[tauri::command]
pub fn patch_filter_review_drift(
    issues: Vec<DriftIssueInput>,
    current_content: String,
) -> DriftFilterResult {
    filter_surviving_issues_for_drift(&issues, &current_content)
}

#[tauri::command]
pub fn style_select_samples(
    chapters: Vec<StyleSampleChapter>,
    min_chars: Option<usize>,
) -> StyleSampleReport {
    select_style_samples(&chapters, min_chars.unwrap_or(200))
}

#[tauri::command]
pub fn style_detect_leaks(style_summary: String, forbidden_terms: Vec<String>) -> Vec<String> {
    detect_style_leaks(&style_summary, &forbidden_terms)
}

#[tauri::command]
pub fn character_check_death_state(value: String) -> bool {
    writes_death_state(&value)
}

#[tauri::command]
pub fn prompt_build_workflow(input: PromptBuildInput) -> BuiltPrompt {
    build_workflow_prompt(&input)
}

use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexedParagraph {
    pub index: usize, // 1-based P1..Pn
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchEdit {
    pub op: String, // "replace" | "insert_after" | "delete"
    pub p: usize,
    pub text: Option<String>,
    #[serde(default, rename = "for")]
    pub for_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedNote {
    pub id: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchBlock {
    pub kind: &'static str, // "same" | "changed" | "added" | "removed"
    pub paragraph_index: usize,
    pub original: String,
    pub revised: String,
    pub for_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchApplyResult {
    pub blocks: Vec<PatchBlock>,
    pub skipped: Vec<SkippedNote>,
    pub merged_text: String,
    pub applied_edit_count: usize,
}

pub fn index_paragraphs(text: &str) -> Vec<IndexedParagraph> {
    text.split("\n\n")
        .map(|s| s.replace('\r', ""))
        .filter(|s| !s.trim().is_empty())
        .enumerate()
        .map(|(i, t)| IndexedParagraph { index: i + 1, text: t })
        .collect()
}

fn preserve_leading_indent(original: &str, revised: &str) -> String {
    let indent_len = original
        .chars()
        .take_while(|c| matches!(c, ' ' | '\t' | '\u{3000}'))
        .map(char::len_utf8)
        .sum::<usize>();
    let indent = &original[..indent_len];

    // 剥离模型可能回显的 [P1] / [1] 前缀
    let mut cleaned = revised.trim_start_matches([' ', '\t']);
    if let Some(rest) = cleaned.strip_prefix('[') {
        if let Some(end) = rest.find(']') {
            let tag = rest[..end].trim_start_matches(['P', 'p']);
            if !tag.is_empty() && tag.chars().all(|c| c.is_ascii_digit()) {
                cleaned = rest[end + 1..].trim_start_matches([' ', '\t']);
            }
        }
    }

    if !indent.is_empty() && !cleaned.starts_with([' ', '\t', '\u{3000}']) {
        format!("{indent}{cleaned}")
    } else {
        cleaned.to_string()
    }
}

/// 段落级补丁应用器：
/// - 未命中段字节级原样保留（含全角空格缩进）
/// - 禁止作者意见 / 重开意见出现在 skipped 中
/// - 禁止同一意见同时出现在实际生效 edits[].for 与 skipped[].id
pub fn apply_paragraph_patch(
    original_text: &str,
    edits: &[PatchEdit],
    skipped: &[SkippedNote],
    protected_issue_ids: &[String],
) -> AppResult<PatchApplyResult> {
    let protected: HashSet<&str> = protected_issue_ids.iter().map(String::as_str).collect();
    for sk in skipped {
        if protected.contains(sk.id.as_str()) {
            return Err(AppError::PatchAuthorNoteSkipped(sk.id.clone()));
        }
    }

    let paras = index_paragraphs(original_text);
    let max_p = paras.len();

    let mut replace_map: HashMap<usize, &PatchEdit> = HashMap::new();
    let mut delete_map: HashMap<usize, &PatchEdit> = HashMap::new();
    let mut insert_map: HashMap<usize, Vec<&PatchEdit>> = HashMap::new();
    let mut effective_for_ids: HashSet<String> = HashSet::new();

    for edit in edits {
        if edit.p > max_p {
            return Err(AppError::PatchInvalid(format!(
                "paragraph index {} out of range (max {})",
                edit.p, max_p
            )));
        }
        match edit.op.as_str() {
            "replace" => {
                if edit.p == 0 {
                    return Err(AppError::PatchInvalid("replace requires p >= 1".into()));
                }
                replace_map.insert(edit.p, edit);
            }
            "delete" => {
                if edit.p == 0 {
                    return Err(AppError::PatchInvalid("delete requires p >= 1".into()));
                }
                delete_map.insert(edit.p, edit);
            }
            "insert_after" => {
                insert_map.entry(edit.p).or_default().push(edit);
            }
            other => {
                return Err(AppError::PatchInvalid(format!("unknown op: {other}")));
            }
        }
        for fid in &edit.for_ids {
            effective_for_ids.insert(fid.clone());
        }
    }

    for sk in skipped {
        if effective_for_ids.contains(&sk.id) {
            return Err(AppError::PatchContradictorySkip(sk.id.clone()));
        }
    }

    let mut blocks = Vec::new();
    let mut merged_paras = Vec::new();
    let mut applied_edit_count = 0usize;

    if let Some(head_inserts) = insert_map.get(&0) {
        for ins in head_inserts {
            let txt = ins.text.clone().unwrap_or_default();
            if !txt.trim().is_empty() {
                applied_edit_count += 1;
                merged_paras.push(txt.clone());
                blocks.push(PatchBlock {
                    kind: "added",
                    paragraph_index: 0,
                    original: String::new(),
                    revised: txt,
                    for_ids: ins.for_ids.clone(),
                });
            }
        }
    }

    for para in &paras {
        if let Some(del) = delete_map.get(&para.index) {
            applied_edit_count += 1;
            blocks.push(PatchBlock {
                kind: "removed",
                paragraph_index: para.index,
                original: para.text.clone(),
                revised: String::new(),
                for_ids: del.for_ids.clone(),
            });
        } else if let Some(rep) = replace_map.get(&para.index) {
            let raw_next = rep.text.as_deref().unwrap_or(&para.text);
            let next_text = preserve_leading_indent(&para.text, raw_next);
            let changed = next_text != para.text;
            if changed {
                applied_edit_count += 1;
            }
            merged_paras.push(next_text.clone());
            blocks.push(PatchBlock {
                kind: if changed { "changed" } else { "same" },
                paragraph_index: para.index,
                original: para.text.clone(),
                revised: next_text,
                for_ids: rep.for_ids.clone(),
            });
        } else {
            merged_paras.push(para.text.clone());
            blocks.push(PatchBlock {
                kind: "same",
                paragraph_index: para.index,
                original: para.text.clone(),
                revised: para.text.clone(),
                for_ids: Vec::new(),
            });
        }

        if let Some(afters) = insert_map.get(&para.index) {
            for ins in afters {
                let txt = ins.text.clone().unwrap_or_default();
                if !txt.trim().is_empty() {
                    applied_edit_count += 1;
                    merged_paras.push(txt.clone());
                    blocks.push(PatchBlock {
                        kind: "added",
                        paragraph_index: para.index,
                        original: String::new(),
                        revised: txt,
                        for_ids: ins.for_ids.clone(),
                    });
                }
            }
        }
    }

    Ok(PatchApplyResult {
        blocks,
        skipped: skipped.to_vec(),
        merged_text: merged_paras.join("\n\n"),
        applied_edit_count,
    })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriftIssueInput {
    pub id: String,
    pub quote: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DriftFilterResult {
    pub surviving_ids: Vec<String>,
    pub dropped_ids: Vec<String>,
}

/// 宽松引文归一化：忽略中英文引号样式与空白/换行，保留正文字符完全一致比对。
fn normalize_relaxed_quote(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_whitespace())
        .map(|c| match c {
            '“' | '”' | '「' | '」' | '『' | '』' | '"' => '"',
            '‘' | '’' | '\'' => '\'',
            other => other,
        })
        .collect()
}

/// 审后正文漂移筛选（B !== A）：仅保留在 B 中仍能唯一定位（精确或宽松归一化唯一）或无引文的意见。
pub fn filter_surviving_issues_for_drift(
    issues: &[DriftIssueInput],
    current_content: &str,
) -> DriftFilterResult {
    let mut surviving_ids = Vec::new();
    let mut dropped_ids = Vec::new();
    let norm_content = normalize_relaxed_quote(current_content);

    for issue in issues {
        match issue.quote.as_deref().map(str::trim).filter(|q| !q.is_empty()) {
            None => surviving_ids.push(issue.id.clone()),
            Some(q) => {
                let exact_first = current_content.find(q);
                let exact_last = current_content.rfind(q);
                if exact_first.is_some() && exact_first == exact_last {
                    surviving_ids.push(issue.id.clone());
                    continue;
                }
                let norm_q = normalize_relaxed_quote(q);
                if !norm_q.is_empty() {
                    let nf = norm_content.find(&norm_q);
                    let nl = norm_content.rfind(&norm_q);
                    if nf.is_some() && nf == nl {
                        surviving_ids.push(issue.id.clone());
                        continue;
                    }
                }
                dropped_ids.push(issue.id.clone());
            }
        }
    }

    DriftFilterResult {
        surviving_ids,
        dropped_ids,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_fullwidth_indent_and_unmodified_paragraphs() {
        let orig = "\u{3000}\u{3000}第一段原文。\n\n\u{3000}\u{3000}第二段含 wet 词。";
        let res = apply_paragraph_patch(
            orig,
            &[PatchEdit {
                op: "replace".into(),
                p: 2,
                text: Some("[P2] 第二段已改好。".into()),
                for_ids: vec!["rev-1".into()],
            }],
            &[],
            &[],
        )
        .unwrap();

        assert_eq!(res.applied_edit_count, 1);
        assert_eq!(res.blocks[0].kind, "same");
        assert_eq!(res.blocks[0].original, "\u{3000}\u{3000}第一段原文。");
        assert_eq!(res.blocks[1].revised, "\u{3000}\u{3000}第二段已改好。");
    }

    #[test]
    fn rejects_skipping_author_notes_and_contradictory_skip() {
        let orig = "第一段。";
        let err = apply_paragraph_patch(
            orig,
            &[],
            &[SkippedNote {
                id: "author-1".into(),
                reason: "不想改".into(),
            }],
            &["author-1".into()],
        )
        .unwrap_err();
        assert_eq!(err.code(), "PATCH_AUTHOR_NOTE_SKIPPED");

        let err2 = apply_paragraph_patch(
            orig,
            &[PatchEdit {
                op: "replace".into(),
                p: 1,
                text: Some("改写".into()),
                for_ids: vec!["ai-1".into()],
            }],
            &[SkippedNote {
                id: "ai-1".into(),
                reason: "跳过".into(),
            }],
            &[],
        )
        .unwrap_err();
        assert_eq!(err2.code(), "PATCH_CONTRADICTORY_SKIP");
    }

    #[test]
    fn drift_filter_keeps_unique_or_quoteless_issues_only() {
        let issues = vec![
            DriftIssueInput {
                id: "i1".into(),
                quote: Some("唯一句子".into()),
            },
            DriftIssueInput {
                id: "i2".into(),
                quote: Some("已删除".into()),
            },
            DriftIssueInput {
                id: "i3".into(),
                quote: Some("重复".into()),
            },
            DriftIssueInput {
                id: "i4".into(),
                quote: None,
            },
            DriftIssueInput {
                id: "i5".into(),
                quote: Some("\"快走！\" 他喊道".into()),
            },
        ];
        let res = filter_surviving_issues_for_drift(
            &issues,
            "唯一句子 重复 重复 “快走！”他喊道",
        );
        assert_eq!(res.surviving_ids, vec!["i1", "i4", "i5"]);
        assert_eq!(res.dropped_ids, vec!["i2", "i3"]);
    }
}

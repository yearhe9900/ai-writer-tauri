use crate::retrieval::chunker::tokenize_for_search;
use crate::storage::repository::sha256_hex;
use serde::{Deserialize, Serialize};

pub const AUTHOR_MATERIAL_LIMIT: usize = 16;
pub const FINALIZED_CHAPTER_LIMIT: usize = 5;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeDocInput {
    pub id: String,
    pub title: String,
    pub material_role: String, // "author-material" | "finalized-chapter" | "reference"
    pub source_chapter: Option<i64>,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub chunks: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub doc_id: String,
    pub doc_title: String,
    pub material_role: String,
    pub source_chapter: Option<i64>,
    pub snippet: String,
    pub score: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaneSearchResult {
    pub author_material: Vec<SearchHit>,
    pub finalized_chapter: Vec<SearchHit>,
    pub retrieval_mode: String,
    pub cached_chunks: usize,
    pub newly_embedded_chunks: usize,
    pub total_candidate_chunks: usize,
    pub rerank_applied: bool,
}

/// 分道检索：创作资料道与定稿章节道独立配额，硬排除拆书参考书与未来章节定稿。
pub fn search_knowledge_lanes(
    docs: &[KnowledgeDocInput],
    query: &str,
    current_chapter: i64,
    include_finalized_lane: bool,
) -> LaneSearchResult {
    let tokens = tokenize_for_search(query);
    if tokens.is_empty() {
        return LaneSearchResult {
            author_material: Vec::new(),
            finalized_chapter: Vec::new(),
            retrieval_mode: "lexical".into(),
            cached_chunks: 0,
            newly_embedded_chunks: 0,
            total_candidate_chunks: 0,
            rerank_applied: false,
        };
    }

    let mut author_hits = Vec::new();
    let mut final_hits = Vec::new();

    for doc in docs {
        // 拆书参考书硬排除
        if doc.material_role == "reference" {
            continue;
        }
        // 防剧透边界：定稿章节仅返回严格早于 current_chapter 的章
        if doc.material_role == "finalized-chapter" {
            if !include_finalized_lane {
                continue;
            }
            if doc.source_chapter.unwrap_or(i64::MAX) >= current_chapter {
                continue;
            }
        }

        let candidates: Vec<&str> = if doc.chunks.is_empty() {
            vec![doc.content.as_str()]
        } else {
            doc.chunks.iter().map(|s| s.as_str()).collect()
        };

        for chunk in candidates {
            let lower = chunk.to_lowercase();
            let mut score = 0u32;
            for (i, tok) in tokens.iter().enumerate() {
                if lower.contains(tok) {
                    score += if i == 0 { 10 } else { 3 };
                }
            }
            if score > 0 {
                let hit = SearchHit {
                    doc_id: doc.id.clone(),
                    doc_title: doc.title.clone(),
                    material_role: doc.material_role.clone(),
                    source_chapter: doc.source_chapter,
                    snippet: chunk.to_string(),
                    score,
                };
                if doc.material_role == "author-material" {
                    author_hits.push(hit);
                } else {
                    final_hits.push(hit);
                }
            }
        }
    }

    author_hits.sort_by(|a, b| b.score.cmp(&a.score));
    final_hits.sort_by(|a, b| b.score.cmp(&a.score));
    author_hits.truncate(AUTHOR_MATERIAL_LIMIT);
    final_hits.truncate(FINALIZED_CHAPTER_LIMIT);

    LaneSearchResult {
        author_material: author_hits,
        finalized_chapter: final_hits,
        retrieval_mode: "lexical".into(),
        cached_chunks: 0,
        newly_embedded_chunks: 0,
        total_candidate_chunks: 0,
        rerank_applied: false,
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ConflictCheckResult {
    None,
    Identical { existing_id: String },
    Conflict { existing_id: String, title: String },
}

/// 同名资料导入冲突检查：内容哈希相同直接去重，不同则返回冲突由作者决策。
pub fn check_knowledge_conflict(
    docs: &[KnowledgeDocInput],
    title: &str,
    content: &str,
    material_role: &str,
) -> ConflictCheckResult {
    let incoming_hash = sha256_hex(content.trim());
    for doc in docs {
        if doc.material_role == material_role && doc.title == title.trim() {
            let existing_hash = sha256_hex(doc.content.trim());
            if existing_hash == incoming_hash {
                return ConflictCheckResult::Identical {
                    existing_id: doc.id.clone(),
                };
            }
            return ConflictCheckResult::Conflict {
                existing_id: doc.id.clone(),
                title: doc.title.clone(),
            };
        }
    }
    ConflictCheckResult::None
}

/// 预留可选向量检索与重排 Trait（V1 默认纯本地全文检索，不引入重型向量库依赖）。
#[allow(dead_code)]
pub trait EmbeddingProvider: Send + Sync {
    fn embed_batch(&self, texts: &[String]) -> Result<Vec<Vec<f32>>, String>;
}

#[allow(dead_code)]
pub trait RerankProvider: Send + Sync {
    fn rerank(&self, query: &str, passages: &[String]) -> Result<Vec<usize>, String>;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn separates_lanes_and_blocks_reference_and_future_chapters() {
        let docs = vec![
            KnowledgeDocInput {
                id: "a1".into(),
                title: "灯塔规则.md".into(),
                material_role: "author-material".into(),
                source_chapter: None,
                content: "雾钟只在涨潮前鸣响".into(),
                chunks: vec!["雾钟只在涨潮前鸣响".into()],
            },
            KnowledgeDocInput {
                id: "c1".into(),
                title: "第1章".into(),
                material_role: "finalized-chapter".into(),
                source_chapter: Some(1),
                content: "夜里雾钟响了两回".into(),
                chunks: vec!["夜里雾钟响了两回".into()],
            },
            KnowledgeDocInput {
                id: "c4".into(),
                title: "第4章".into(),
                material_role: "finalized-chapter".into(),
                source_chapter: Some(4),
                content: "雾钟真相揭晓".into(),
                chunks: vec!["雾钟真相揭晓".into()],
            },
            KnowledgeDocInput {
                id: "r1".into(),
                title: "参考书".into(),
                material_role: "reference".into(),
                source_chapter: None,
                content: "另一本书的雾钟".into(),
                chunks: vec!["另一本书的雾钟".into()],
            },
        ];

        let res = search_knowledge_lanes(&docs, "雾钟", 3, true);
        assert_eq!(res.author_material.len(), 1);
        assert_eq!(res.finalized_chapter.len(), 1);
        assert_eq!(res.finalized_chapter[0].doc_id, "c1");

        // 审稿/修稿关闭定稿章节道
        let review_res = search_knowledge_lanes(&docs, "雾钟", 3, false);
        assert_eq!(review_res.author_material.len(), 1);
        assert!(review_res.finalized_chapter.is_empty());
    }

    #[test]
    fn detects_identical_and_conflicting_imports() {
        let docs = vec![KnowledgeDocInput {
            id: "d1".into(),
            title: "设定.md".into(),
            material_role: "author-material".into(),
            source_chapter: None,
            content: "旧内容".into(),
            chunks: vec![],
        }];

        assert!(matches!(
            check_knowledge_conflict(&docs, "设定.md", "旧内容", "author-material"),
            ConflictCheckResult::Identical { .. }
        ));
        assert!(matches!(
            check_knowledge_conflict(&docs, "设定.md", "新内容", "author-material"),
            ConflictCheckResult::Conflict { .. }
        ));
        assert!(matches!(
            check_knowledge_conflict(&docs, "别的文件.md", "新内容", "author-material"),
            ConflictCheckResult::None
        ));
    }
}

use crate::llm::adapters::normalize_base_url;
use crate::llm::network::build_http_client;
use crate::llm::types::{LlmProtocol, ModelConfig, ProxyConfig};
use crate::retrieval::search::{
    search_knowledge_lanes, KnowledgeDocInput, LaneSearchResult, SearchHit, AUTHOR_MATERIAL_LIMIT,
    FINALIZED_CHAPTER_LIMIT,
};
use crate::security::keyring_store;
use serde_json::{json, Value};
use std::collections::HashMap;

/// 余弦相似度计算（纯 Rust 零依赖）。
pub fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    if a.is_empty() || a.len() != b.len() {
        return 0.0;
    }
    let mut dot = 0.0f32;
    let mut norm_a = 0.0f32;
    let mut norm_b = 0.0f32;
    for (x, y) in a.iter().zip(b.iter()) {
        dot += x * y;
        norm_a += x * x;
        norm_b += y * y;
    }
    let denom = norm_a.sqrt() * norm_b.sqrt();
    if denom <= f32::EPSILON {
        0.0
    } else {
        dot / denom
    }
}

/// Reciprocal Rank Fusion (RRF) 混合排序融合（融合词法召回与语义召回，保留较高分片段）。
pub fn rrf_merge_hits(lexical: Vec<SearchHit>, semantic: Vec<SearchHit>, limit: usize) -> Vec<SearchHit> {
    const K: f32 = 60.0;
    let mut scores: HashMap<String, (f32, SearchHit)> = HashMap::new();

    for (rank, hit) in lexical.into_iter().enumerate() {
        let key = format!("{}::{}", hit.doc_id, hit.snippet);
        let inc = 1.0 / (K + (rank as f32) + 1.0);
        scores
            .entry(key)
            .and_modify(|(s, _)| *s += inc)
            .or_insert((inc, hit));
    }

    for (rank, hit) in semantic.into_iter().enumerate() {
        let key = format!("{}::{}", hit.doc_id, hit.snippet);
        let inc = 1.25 / (K + (rank as f32) + 1.0);
        scores
            .entry(key)
            .and_modify(|(s, _)| *s += inc)
            .or_insert((inc, hit));
    }

    let mut merged: Vec<(f32, SearchHit)> = scores.into_values().collect();
    merged.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    merged
        .into_iter()
        .take(limit)
        .map(|(rrf, mut hit)| {
            hit.score = (rrf * 1000.0).round() as u32;
            hit
        })
        .collect()
}

fn load_model_api_key(model: &ModelConfig) -> Option<String> {
    keyring_store::get_secret(&format!("llm:{}", model.id))
        .ok()
        .flatten()
        .filter(|s| !s.trim().is_empty())
}

async fn fetch_embeddings_http(
    model: &ModelConfig,
    proxy: &ProxyConfig,
    texts: &[String],
) -> Option<Vec<Vec<f32>>> {
    if texts.is_empty() {
        return Some(Vec::new());
    }
    let base = normalize_base_url(model.protocol, &model.base_url);
    let url = if model.protocol == LlmProtocol::Ollama {
        let root = base.strip_suffix("/v1").unwrap_or(&base);
        format!("{root}/api/embed")
    } else if base.ends_with("/v1") {
        format!("{base}/embeddings")
    } else {
        format!("{base}/v1/embeddings")
    };

    let client = build_http_client(&url, proxy, 20).ok()?;
    let api_key = load_model_api_key(model);
    let body = json!({
        "model": model.model_name,
        "input": texts,
    });
    let mut req = client.post(&url).json(&body);
    if let Some(key) = api_key.as_deref() {
        req = req.bearer_auth(key);
    }
    let resp = req.send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let val: Value = resp.json().await.ok()?;

    // OpenAI compatible: { data: [{ index, embedding: [...] }] }
    if let Some(data) = val.get("data").and_then(|v| v.as_array()) {
        let mut items: Vec<(usize, Vec<f32>)> = Vec::with_capacity(data.len());
        for (i, entry) in data.iter().enumerate() {
            let idx = entry.get("index").and_then(|v| v.as_u64()).unwrap_or(i as u64) as usize;
            let vec: Vec<f32> = entry
                .get("embedding")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|n| n.as_f64().map(|f| f as f32))
                        .collect()
                })
                .unwrap_or_default();
            if !vec.is_empty() {
                items.push((idx, vec));
            }
        }
        items.sort_by_key(|(idx, _)| *idx);
        if items.len() == texts.len() {
            return Some(items.into_iter().map(|(_, v)| v).collect());
        }
    }

    // Ollama /api/embed: { embeddings: [[...], ...] }
    if let Some(embs) = val.get("embeddings").and_then(|v| v.as_array()) {
        let out: Vec<Vec<f32>> = embs
            .iter()
            .filter_map(|arr| {
                arr.as_array().map(|nums| {
                    nums.iter()
                        .filter_map(|n| n.as_f64().map(|f| f as f32))
                        .collect::<Vec<f32>>()
                })
            })
            .collect();
        if out.len() == texts.len() {
            return Some(out);
        }
    }

    None
}

async fn rerank_hits_http(
    model: &ModelConfig,
    proxy: &ProxyConfig,
    query: &str,
    hits: Vec<SearchHit>,
    limit: usize,
) -> Vec<SearchHit> {
    if hits.len() <= 1 {
        return hits;
    }
    let base = normalize_base_url(model.protocol, &model.base_url);
    let url = if base.ends_with("/v1") {
        format!("{base}/rerank")
    } else {
        format!("{base}/v1/rerank")
    };
    let Ok(client) = build_http_client(&url, proxy, 15) else {
        return hits;
    };
    let api_key = load_model_api_key(model);
    let documents: Vec<String> = hits.iter().map(|h| h.snippet.clone()).collect();
    let body = json!({
        "model": model.model_name,
        "query": query,
        "documents": documents,
        "top_n": limit.min(hits.len()),
    });
    let mut req = client.post(&url).json(&body);
    if let Some(key) = api_key.as_deref() {
        req = req.bearer_auth(key);
    }
    let Ok(resp) = req.send().await else {
        return hits;
    };
    if !resp.status().is_success() {
        return hits;
    }
    let Ok(val) = resp.json::<Value>().await else {
        return hits;
    };
    let Some(results) = val.get("results").and_then(|v| v.as_array()) else {
        return hits;
    };

    let mut ranked = Vec::new();
    for item in results {
        let Some(idx) = item.get("index").and_then(|v| v.as_u64()).map(|n| n as usize) else {
            continue;
        };
        if let Some(hit) = hits.get(idx) {
            let mut cloned = hit.clone();
            if let Some(rel) = item.get("relevance_score").and_then(|v| v.as_f64()) {
                cloned.score = (rel.max(0.0) * 1000.0).round() as u32;
            }
            ranked.push(cloned);
        }
    }
    if ranked.is_empty() {
        hits
    } else {
        ranked.truncate(limit);
        ranked
    }
}

/// 分道混合检索（词法 + 可选向量余弦 RRF + 可选 Rerank），
/// 严格守住拆书参考硬排除、防剧透未来章过滤与双道独立配额，任何模型异常自动平滑回退本地检索。
pub async fn hybrid_search_knowledge_lanes(
    docs: &[KnowledgeDocInput],
    query: &str,
    current_chapter: i64,
    include_finalized_lane: bool,
    embedding_model: Option<&ModelConfig>,
    rerank_model: Option<&ModelConfig>,
    proxy: &ProxyConfig,
) -> LaneSearchResult {
    let lexical = search_knowledge_lanes(docs, query, current_chapter, include_finalized_lane);
    if query.trim().is_empty() {
        return lexical;
    }

    let mut author_hits = lexical.author_material;
    let mut final_hits = lexical.finalized_chapter;

    // 可选向量语义召回（硬排除 reference 与 >= current_chapter 定稿）
    if let Some(emb_model) = embedding_model {
        let mut candidates: Vec<(&KnowledgeDocInput, String)> = Vec::new();
        for doc in docs {
            if doc.material_role == "reference" {
                continue;
            }
            if doc.material_role == "finalized-chapter" {
                if !include_finalized_lane {
                    continue;
                }
                if doc.source_chapter.unwrap_or(i64::MAX) >= current_chapter {
                    continue;
                }
            }
            if doc.chunks.is_empty() {
                if !doc.content.trim().is_empty() {
                    candidates.push((doc, doc.content.trim().chars().take(480).collect()));
                }
            } else {
                for ch in doc.chunks.iter().take(12) {
                    if !ch.trim().is_empty() {
                        candidates.push((doc, ch.trim().to_string()));
                    }
                }
            }
            if candidates.len() >= 48 {
                break;
            }
        }

        if !candidates.is_empty() {
            let mut inputs = Vec::with_capacity(candidates.len() + 1);
            inputs.push(query.trim().to_string());
            for (_, snippet) in &candidates {
                inputs.push(snippet.clone());
            }

            if let Some(vectors) = fetch_embeddings_http(emb_model, proxy, &inputs).await {
                if vectors.len() == inputs.len() {
                    let q_vec = &vectors[0];
                    let mut sem_author = Vec::new();
                    let mut sem_final = Vec::new();

                    for (idx, (doc, snippet)) in candidates.into_iter().enumerate() {
                        let sim = cosine_similarity(q_vec, &vectors[idx + 1]);
                        if sim <= 0.15 {
                            continue;
                        }
                        let hit = SearchHit {
                            doc_id: doc.id.clone(),
                            doc_title: doc.title.clone(),
                            material_role: doc.material_role.clone(),
                            source_chapter: doc.source_chapter,
                            snippet,
                            score: (sim * 1000.0).round() as u32,
                        };
                        if doc.material_role == "author-material" {
                            sem_author.push(hit);
                        } else {
                            sem_final.push(hit);
                        }
                    }

                    sem_author.sort_by(|a, b| b.score.cmp(&a.score));
                    sem_final.sort_by(|a, b| b.score.cmp(&a.score));
                    author_hits = rrf_merge_hits(author_hits, sem_author, AUTHOR_MATERIAL_LIMIT);
                    final_hits = rrf_merge_hits(final_hits, sem_final, FINALIZED_CHAPTER_LIMIT);
                }
            }
        }
    }

    // 可选精排 Rerank（分别对两道独立重排，绝不跨道挤占配额）
    if let Some(rr_model) = rerank_model {
        author_hits = rerank_hits_http(rr_model, proxy, query, author_hits, AUTHOR_MATERIAL_LIMIT).await;
        if include_finalized_lane {
            final_hits =
                rerank_hits_http(rr_model, proxy, query, final_hits, FINALIZED_CHAPTER_LIMIT).await;
        }
    }

    LaneSearchResult {
        author_material: author_hits,
        finalized_chapter: final_hits,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cosine_and_rrf_merge_rank_shared_hits_highest() {
        assert!((cosine_similarity(&[1.0, 0.0], &[1.0, 0.0]) - 1.0).abs() < 1e-5);
        assert!(cosine_similarity(&[1.0, 0.0], &[0.0, 1.0]).abs() < 1e-5);

        let h1 = SearchHit {
            doc_id: "d1".into(),
            doc_title: "港口志".into(),
            material_role: "author-material".into(),
            source_chapter: None,
            snippet: "雾钟只在涨潮前鸣响".into(),
            score: 10,
        };
        let h2 = SearchHit {
            doc_id: "d2".into(),
            doc_title: "器物考".into(),
            material_role: "author-material".into(),
            source_chapter: None,
            snippet: "铜铃编号规则".into(),
            score: 20,
        };
        let merged = rrf_merge_hits(vec![h2.clone(), h1.clone()], vec![h1.clone()], 5);
        assert_eq!(merged.len(), 2);
        // h1 appears in BOTH lexical and semantic lanes so RRF boosts it to #1
        assert_eq!(merged[0].doc_id, "d1");
    }
}

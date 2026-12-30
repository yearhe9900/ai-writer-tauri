use crate::llm::adapters::normalize_base_url;
use crate::llm::network::build_http_client;
use crate::llm::types::{LlmProtocol, ModelConfig, ProxyConfig};
use crate::retrieval::search::{
    search_knowledge_lanes, KnowledgeDocInput, LaneSearchResult, SearchHit, AUTHOR_MATERIAL_LIMIT,
    FINALIZED_CHAPTER_LIMIT,
};
use crate::security::keyring_store;
use crate::storage::repository::{sha256_hex, LibraryStore};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

const EMBED_BATCH_SIZE: usize = 32;
const MAX_CANDIDATE_CHUNKS_CACHED: usize = 400;
const MAX_LIVE_NEW_EMBEDS: usize = 96;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddingIndexStatus {
    pub total_chunks: usize,
    pub indexed_chunks: usize,
    pub newly_embedded: usize,
    pub model_name: String,
    pub ready: bool,
}

/// 生成稳定的向量模型空间标识（切换模型或端点时自动隔离向量缓存，防止不同维度混算）。
pub fn embedding_model_key(model: &ModelConfig) -> String {
    let base = normalize_base_url(model.protocol, &model.base_url);
    let proto = match model.protocol {
        LlmProtocol::OpenAiCompatible => "openai-compatible",
        LlmProtocol::OpenAiResponses => "openai-responses",
        LlmProtocol::Anthropic => "anthropic",
        LlmProtocol::Gemini => "gemini",
        LlmProtocol::Ollama => "ollama",
        LlmProtocol::LocalCli => "local-cli",
    };
    format!("{proto}|{base}|{}", model.model_name.trim())
}

struct CandidateChunk<'a> {
    doc: &'a KnowledgeDocInput,
    snippet: String,
    hash: String,
}

fn collect_eligible_chunks<'a>(
    docs: &'a [KnowledgeDocInput],
    current_chapter: Option<i64>,
    include_finalized_lane: bool,
    max_chunks: usize,
) -> Vec<CandidateChunk<'a>> {
    let mut out = Vec::new();
    for doc in docs {
        // 拆书参考书硬排除
        if doc.material_role == "reference" {
            continue;
        }
        if doc.material_role == "finalized-chapter" {
            if !include_finalized_lane {
                continue;
            }
            if let Some(ch_cap) = current_chapter {
                if doc.source_chapter.unwrap_or(i64::MAX) >= ch_cap {
                    continue;
                }
            }
        }
        if doc.chunks.is_empty() {
            let trimmed = doc.content.trim();
            if !trimmed.is_empty() {
                let snippet: String = trimmed.chars().take(640).collect();
                let hash = sha256_hex(&snippet);
                out.push(CandidateChunk { doc, snippet, hash });
            }
        } else {
            for ch in &doc.chunks {
                let trimmed = ch.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let snippet = trimmed.to_string();
                let hash = sha256_hex(&snippet);
                out.push(CandidateChunk { doc, snippet, hash });
                if out.len() >= max_chunks {
                    return out;
                }
            }
        }
        if out.len() >= max_chunks {
            break;
        }
    }
    out
}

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

/// 查询本书当前可索引切片的本地向量缓存覆盖率（纯本地 SQLite 查询，零网络请求）。
pub fn get_book_embedding_status(
    library: &LibraryStore,
    book_id: &str,
    docs: &[KnowledgeDocInput],
    embedding_model: &ModelConfig,
) -> EmbeddingIndexStatus {
    let chunks = collect_eligible_chunks(docs, None, true, 2000);
    let mut unique_hashes: Vec<String> = Vec::new();
    let mut seen = HashSet::new();
    for c in &chunks {
        if seen.insert(c.hash.clone()) {
            unique_hashes.push(c.hash.clone());
        }
    }
    let total_chunks = unique_hashes.len();
    let model_key = embedding_model_key(embedding_model);
    let indexed_chunks = library
        .count_embeddings_for_hashes(book_id, &model_key, &unique_hashes)
        .unwrap_or(0);
    EmbeddingIndexStatus {
        total_chunks,
        indexed_chunks,
        newly_embedded: 0,
        model_name: embedding_model.model_name.clone(),
        ready: total_chunks > 0 && indexed_chunks >= total_chunks,
    }
}

/// 批量增量补全本书缺失的知识库向量索引（每批 32 段，硬排除拆书参考书，写入 SQLite 持久缓存）。
pub async fn sync_book_embeddings(
    library: &LibraryStore,
    book_id: &str,
    docs: &[KnowledgeDocInput],
    embedding_model: &ModelConfig,
    proxy: &ProxyConfig,
) -> EmbeddingIndexStatus {
    let chunks = collect_eligible_chunks(docs, None, true, 2000);
    let mut unique: Vec<(String, String)> = Vec::new();
    let mut seen = HashSet::new();
    for c in &chunks {
        if seen.insert(c.hash.clone()) {
            unique.push((c.hash.clone(), c.snippet.clone()));
        }
    }
    let total_chunks = unique.len();
    let model_key = embedding_model_key(embedding_model);
    let hashes: Vec<String> = unique.iter().map(|(h, _)| h.clone()).collect();
    let existing = library
        .load_embeddings_batch(book_id, &model_key, &hashes)
        .unwrap_or_default();

    let missing: Vec<(String, String)> = unique
        .into_iter()
        .filter(|(h, _)| !existing.contains_key(h))
        .collect();

    let mut newly_embedded = 0usize;
    for batch in missing.chunks(EMBED_BATCH_SIZE) {
        let texts: Vec<String> = batch.iter().map(|(_, s)| s.clone()).collect();
        let Some(vecs) = fetch_embeddings_http(embedding_model, proxy, &texts).await else {
            break;
        };
        if vecs.len() != batch.len() {
            break;
        }
        let pairs: Vec<(String, Vec<f32>)> = batch
            .iter()
            .zip(vecs.into_iter())
            .map(|((h, _), v)| (h.clone(), v))
            .collect();
        if let Ok(written) = library.upsert_embeddings_batch(book_id, &model_key, &pairs) {
            newly_embedded += written;
        }
    }

    let indexed_chunks = existing.len() + newly_embedded;
    EmbeddingIndexStatus {
        total_chunks,
        indexed_chunks: indexed_chunks.min(total_chunks),
        newly_embedded,
        model_name: embedding_model.model_name.clone(),
        ready: total_chunks > 0 && indexed_chunks >= total_chunks,
    }
}

/// 分道混合检索（词法 + 持久化 SQLite 向量缓存余弦 RRF + 可选 Rerank），
/// 严格守住拆书参考硬排除、防剧透未来章过滤与双道独立配额，任何模型异常自动平滑回退本地检索。
pub async fn hybrid_search_knowledge_lanes_cached(
    library: Option<&LibraryStore>,
    book_id: Option<&str>,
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
    let mut semantic_applied = false;
    let mut cached_chunks = 0usize;
    let mut newly_embedded_chunks = 0usize;
    let mut total_candidate_chunks = 0usize;

    // 可选向量语义召回（硬排除 reference 与 >= current_chapter 定稿，优先复用 SQLite 持久缓存）
    if let Some(emb_model) = embedding_model {
        let candidates = collect_eligible_chunks(
            docs,
            Some(current_chapter),
            include_finalized_lane,
            MAX_CANDIDATE_CHUNKS_CACHED,
        );
        total_candidate_chunks = candidates.len();

        if !candidates.is_empty() {
            let model_key = embedding_model_key(emb_model);
            let mut unique_hashes: Vec<String> = Vec::new();
            let mut seen_hashes = HashSet::new();
            for c in &candidates {
                if seen_hashes.insert(c.hash.clone()) {
                    unique_hashes.push(c.hash.clone());
                }
            }

            let mut vector_map: HashMap<String, Vec<f32>> = match (library, book_id) {
                (Some(lib), Some(bid)) => lib
                    .load_embeddings_batch(bid, &model_key, &unique_hashes)
                    .unwrap_or_default(),
                _ => HashMap::new(),
            };
            cached_chunks = candidates
                .iter()
                .filter(|c| vector_map.contains_key(&c.hash))
                .count();

            // 仅对未缓存的片段按批增量向量化并写回 SQLite（单次查询上限 96 段避免冷启动卡顿）
            let mut missing: Vec<(String, String)> = Vec::new();
            let mut queued = HashSet::new();
            for c in &candidates {
                if !vector_map.contains_key(&c.hash) && queued.insert(c.hash.clone()) {
                    missing.push((c.hash.clone(), c.snippet.clone()));
                    if missing.len() >= MAX_LIVE_NEW_EMBEDS {
                        break;
                    }
                }
            }

            if !missing.is_empty() {
                let mut newly_persisted: Vec<(String, Vec<f32>)> = Vec::new();
                for batch in missing.chunks(EMBED_BATCH_SIZE) {
                    let texts: Vec<String> = batch.iter().map(|(_, s)| s.clone()).collect();
                    let Some(vecs) = fetch_embeddings_http(emb_model, proxy, &texts).await else {
                        break;
                    };
                    if vecs.len() != batch.len() {
                        break;
                    }
                    for ((h, _), v) in batch.iter().zip(vecs.into_iter()) {
                        newly_persisted.push((h.clone(), v.clone()));
                        vector_map.insert(h.clone(), v);
                    }
                }
                newly_embedded_chunks = newly_persisted.len();
                if let (Some(lib), Some(bid)) = (library, book_id) {
                    let _ = lib.upsert_embeddings_batch(bid, &model_key, &newly_persisted);
                }
            }

            // 对当前查询词做单次向量化并计算余弦相似度
            if !vector_map.is_empty() {
                let q_inputs = vec![query.trim().chars().take(600).collect::<String>()];
                if let Some(q_vecs) = fetch_embeddings_http(emb_model, proxy, &q_inputs).await {
                    if let Some(q_vec) = q_vecs.first() {
                        semantic_applied = true;
                        let mut sem_author = Vec::new();
                        let mut sem_final = Vec::new();

                        for c in candidates {
                            let Some(c_vec) = vector_map.get(&c.hash) else {
                                continue;
                            };
                            let sim = cosine_similarity(q_vec, c_vec);
                            if sim <= 0.18 {
                                continue;
                            }
                            let hit = SearchHit {
                                doc_id: c.doc.id.clone(),
                                doc_title: c.doc.title.clone(),
                                material_role: c.doc.material_role.clone(),
                                source_chapter: c.doc.source_chapter,
                                snippet: c.snippet,
                                score: (sim * 1000.0).round() as u32,
                            };
                            if c.doc.material_role == "author-material" {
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
    }

    // 可选精排 Rerank（分别对两道独立重排，绝不跨道挤占配额）
    let mut rerank_applied = false;
    if let Some(rr_model) = rerank_model {
        let before_author = author_hits.len();
        author_hits =
            rerank_hits_http(rr_model, proxy, query, author_hits, AUTHOR_MATERIAL_LIMIT).await;
        if before_author > 1 {
            rerank_applied = true;
        }
        if include_finalized_lane {
            let before_final = final_hits.len();
            final_hits =
                rerank_hits_http(rr_model, proxy, query, final_hits, FINALIZED_CHAPTER_LIMIT).await;
            if before_final > 1 {
                rerank_applied = true;
            }
        }
    }

    let retrieval_mode = match (semantic_applied, rerank_applied) {
        (true, true) => "hybrid+rerank",
        (true, false) => "hybrid",
        (false, true) => "lexical+rerank",
        (false, false) => "lexical",
    }
    .to_string();

    LaneSearchResult {
        author_material: author_hits,
        finalized_chapter: final_hits,
        retrieval_mode,
        cached_chunks,
        newly_embedded_chunks,
        total_candidate_chunks,
        rerank_applied,
    }
}

/// 兼容旧调用方的无缓存入口。
#[allow(dead_code)]
pub async fn hybrid_search_knowledge_lanes(
    docs: &[KnowledgeDocInput],
    query: &str,
    current_chapter: i64,
    include_finalized_lane: bool,
    embedding_model: Option<&ModelConfig>,
    rerank_model: Option<&ModelConfig>,
    proxy: &ProxyConfig,
) -> LaneSearchResult {
    hybrid_search_knowledge_lanes_cached(
        None,
        None,
        docs,
        query,
        current_chapter,
        include_finalized_lane,
        embedding_model,
        rerank_model,
        proxy,
    )
    .await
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

    #[test]
    fn embedding_status_excludes_reference_shelf_and_tracks_cached_chunks() {
        let dir = std::env::temp_dir().join(format!(
            "inkwell-emb-status-test-{}",
            uuid::Uuid::new_v4()
        ));
        let store = LibraryStore::new(dir.clone()).unwrap();
        store
            .save_book_full(&json!({
                "id": "book-rag-1",
                "title": "雾港",
                "setup": {},
                "architecture": {},
                "chapters": [],
                "blueprints": [],
                "characters": [],
                "threads": [],
                "storySecrets": [],
                "knowledge": [],
                "referenceArchives": []
            }))
            .unwrap();

        let docs = vec![
            KnowledgeDocInput {
                id: "k1".into(),
                title: "港口志".into(),
                material_role: "author-material".into(),
                source_chapter: None,
                content: String::new(),
                chunks: vec!["雾钟建于1920年".into(), "潮汐表藏于暗格".into()],
            },
            KnowledgeDocInput {
                id: "k2".into(),
                title: "拆书参考".into(),
                material_role: "reference".into(),
                source_chapter: None,
                content: String::new(),
                chunks: vec!["不可入库的参考书片段".into()],
            },
        ];
        let model = ModelConfig {
            id: "emb1".into(),
            name: "Local Embed".into(),
            protocol: LlmProtocol::Ollama,
            base_url: "http://127.0.0.1:11434".into(),
            model_name: "bge-m3".into(),
            context_window: 8192,
            is_local: true,
        };

        let st0 = get_book_embedding_status(&store, "book-rag-1", &docs, &model);
        assert_eq!(st0.total_chunks, 2);
        assert_eq!(st0.indexed_chunks, 0);
        assert!(!st0.ready);

        let key = embedding_model_key(&model);
        store
            .upsert_embeddings_batch(
                "book-rag-1",
                &key,
                &[
                    (sha256_hex("雾钟建于1920年"), vec![0.1, 0.2]),
                    (sha256_hex("潮汐表藏于暗格"), vec![0.3, 0.4]),
                ],
            )
            .unwrap();
        let st1 = get_book_embedding_status(&store, "book-rag-1", &docs, &model);
        assert_eq!(st1.total_chunks, 2);
        assert_eq!(st1.indexed_chunks, 2);
        assert!(st1.ready);

        let _ = std::fs::remove_dir_all(&dir);
    }
}

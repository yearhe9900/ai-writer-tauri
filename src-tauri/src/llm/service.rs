use crate::error::{AppError, AppResult};
use crate::llm::adapters::{
    build_request_body, completion_url, extract_context_window_from_error, extract_sse_parts,
    is_context_length_error, models_list_url, parse_models_response,
};
use crate::llm::cli;
use crate::llm::network::{build_http_client, is_local_or_lan_url};
use crate::llm::types::{LlmHealthResult, LlmMessage, LlmProtocol, ModelConfig, ProxyConfig};
use crate::llm::usage::LlmUsageStats;
use crate::security::keyring_store;
use futures_util::StreamExt;
use reqwest::RequestBuilder;
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;

fn keyring_key_for_model(model_id: &str) -> String {
    format!("llm:{model_id}")
}

fn load_api_key(model: &ModelConfig) -> Option<String> {
    if model.is_local || is_local_or_lan_url(&model.base_url) {
        return keyring_store::get_secret(&keyring_key_for_model(&model.id))
            .ok()
            .flatten()
            .filter(|k| !k.trim().is_empty());
    }
    keyring_store::get_secret(&keyring_key_for_model(&model.id))
        .ok()
        .flatten()
        .filter(|k| !k.trim().is_empty())
}

fn apply_auth_headers(
    mut req: RequestBuilder,
    protocol: LlmProtocol,
    api_key: Option<&str>,
) -> RequestBuilder {
    if let Some(key) = api_key {
        match protocol {
            LlmProtocol::Anthropic => {
                req = req
                    .header("x-api-key", key)
                    .header("anthropic-version", "2023-06-01");
            }
            LlmProtocol::Gemini => {
                // Gemini 流式端点已在 URL query 中带 key
                let _ = key;
            }
            _ => {
                req = req.bearer_auth(key);
            }
        }
    }
    req
}

pub async fn fetch_model_list(model: &ModelConfig, proxy: &ProxyConfig) -> AppResult<Vec<String>> {
    if model.protocol == LlmProtocol::LocalCli {
        return cli::fetch_cli_models(model).await;
    }
    let url = models_list_url(model);
    let timeout = if model.is_local || is_local_or_lan_url(&url) {
        120
    } else {
        30
    };
    let client = build_http_client(&url, proxy, timeout)?;
    let api_key = load_api_key(model);

    let req = if model.protocol == LlmProtocol::Gemini {
        let with_key = if let Some(k) = api_key.as_deref() {
            format!("{url}?key={k}")
        } else {
            url.clone()
        };
        client.get(with_key)
    } else {
        apply_auth_headers(client.get(&url), model.protocol, api_key.as_deref())
    };

    let resp = req
        .send()
        .await
        .map_err(|e| AppError::LlmNetworkError(e.to_string()))?;
    let status = resp.status();
    if !status.is_success() {
        let detail = resp.text().await.unwrap_or_default();
        return Err(AppError::LlmHttpError {
            status: status.as_u16(),
            detail,
        });
    }
    let val: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| AppError::LlmNetworkError(e.to_string()))?;
    Ok(parse_models_response(model.protocol, &val))
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbedContextWindow {
    pub context_window: u64,
    pub source: String, // "measured" | "provider"
}

fn origin_of_url(raw: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(raw.trim()).ok()?;
    let host = parsed.host_str()?;
    let port = parsed.port().map(|p| format!(":{p}")).unwrap_or_default();
    Some(format!("{}://{host}{port}", parsed.scheme()))
}

fn parse_ollama_num_ctx(parameters: &str) -> Option<u64> {
    for line in parameters.lines() {
        let mut parts = line.split_whitespace();
        if parts.next() == Some("num_ctx") {
            if let Some(val_str) = parts.next() {
                if let Ok(val) = val_str.parse::<u64>() {
                    if (512..=10_000_000).contains(&val) {
                        return Some(val);
                    }
                }
            }
        }
    }
    None
}

/// 静默探测服务商或本机运行实例的实际上下文窗口（失败返回 None，绝不报错打扰作者）：
/// - Ollama: 优先 `/api/ps` 观测运行值 `context_length`，未加载时再读 `/api/show` 的 `num_ctx`；不采用理论上限 `model_info`。
/// - LM Studio: 读 `/api/v1/models` 已加载实例的 `config.context_length`；不采用 `max_context_length`。
/// - Gemini: 读 `/v1beta/models/{model}` 的 `inputTokenLimit`。
pub async fn probe_context_window(
    model: &ModelConfig,
    proxy: &ProxyConfig,
) -> Option<ProbedContextWindow> {
    if model.protocol == LlmProtocol::LocalCli {
        return None;
    }
    let origin = origin_of_url(&model.base_url)?;
    let client = build_http_client(&origin, proxy, 5).ok()?;

    if model.protocol == LlmProtocol::Ollama || model.base_url.contains(":11434") {
        let ps_url = format!("{origin}/api/ps");
        if let Ok(resp) = client.get(&ps_url).send().await {
            if resp.status().is_success() {
                if let Ok(val) = resp.json::<serde_json::Value>().await {
                    if let Some(arr) = val.get("models").and_then(|v| v.as_array()) {
                        for item in arr {
                            let name = item.get("name").and_then(|v| v.as_str()).unwrap_or("");
                            let model_field = item.get("model").and_then(|v| v.as_str()).unwrap_or("");
                            if name == model.model_name
                                || model_field == model.model_name
                                || name.starts_with(&format!("{}:", model.model_name))
                            {
                                if let Some(ctx) =
                                    item.get("context_length").and_then(|v| v.as_u64())
                                {
                                    if ctx >= 512 {
                                        return Some(ProbedContextWindow {
                                            context_window: ctx,
                                            source: "measured".into(),
                                        });
                                    }
                                }
                            }
                        }
                    }
                    // /api/ps 正常应答但当前模型未加载，尝试读 /api/show 中的 Modelfile num_ctx
                    let show_url = format!("{origin}/api/show");
                    if let Ok(show_resp) = client
                        .post(&show_url)
                        .json(&serde_json::json!({ "name": model.model_name }))
                        .send()
                        .await
                    {
                        if show_resp.status().is_success() {
                            if let Ok(show_val) = show_resp.json::<serde_json::Value>().await {
                                if let Some(params) =
                                    show_val.get("parameters").and_then(|v| v.as_str())
                                {
                                    if let Some(ctx) = parse_ollama_num_ctx(params) {
                                        return Some(ProbedContextWindow {
                                            context_window: ctx,
                                            source: "provider".into(),
                                        });
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        return None;
    }

    if model.base_url.contains(":1234") || model.is_local {
        let lm_url = format!("{origin}/api/v1/models");
        if let Ok(resp) = client.get(&lm_url).send().await {
            if resp.status().is_success() {
                if let Ok(val) = resp.json::<serde_json::Value>().await {
                    if let Some(arr) = val.get("models").and_then(|v| v.as_array()) {
                        for item in arr {
                            let key = item.get("key").and_then(|v| v.as_str()).unwrap_or("");
                            if key == model.model_name {
                                if let Some(instances) =
                                    item.get("loaded_instances").and_then(|v| v.as_array())
                                {
                                    for inst in instances {
                                        if let Some(ctx) = inst
                                            .pointer("/config/context_length")
                                            .and_then(|v| v.as_u64())
                                        {
                                            if ctx >= 512 {
                                                return Some(ProbedContextWindow {
                                                    context_window: ctx,
                                                    source: "measured".into(),
                                                });
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        return None;
    }

    if model.protocol == LlmProtocol::Gemini {
        let api_key = load_api_key(model)?;
        let base = model.base_url.trim().trim_end_matches('/');
        let url = format!("{base}/v1beta/models/{}?key={api_key}", model.model_name);
        if let Ok(resp) = client.get(&url).send().await {
            if resp.status().is_success() {
                if let Ok(val) = resp.json::<serde_json::Value>().await {
                    if let Some(ctx) = val.get("inputTokenLimit").and_then(|v| v.as_u64()) {
                        if ctx >= 1024 {
                            return Some(ProbedContextWindow {
                                context_window: ctx,
                                source: "provider".into(),
                            });
                        }
                    }
                }
            }
        }
    }

    None
}

pub async fn test_connection(model: &ModelConfig, proxy: &ProxyConfig) -> AppResult<LlmHealthResult> {
    if model.protocol == LlmProtocol::LocalCli {
        return cli::test_cli_connection(model).await;
    }
    let started = Instant::now();
    let api_key = load_api_key(model);
    let url = completion_url(model, api_key.as_deref());
    let timeout = if model.is_local || is_local_or_lan_url(&url) {
        120
    } else {
        30
    };
    let client = build_http_client(&url, proxy, timeout)?;
    let messages = vec![LlmMessage {
        role: "user".into(),
        content: "Reply OK".into(),
    }];
    let body = build_request_body(model, &messages, false);

    let req = apply_auth_headers(client.post(&url), model.protocol, api_key.as_deref()).json(&body);
    let resp = req
        .send()
        .await
        .map_err(|e| AppError::LlmNetworkError(e.to_string()))?;
    let status = resp.status();
    let latency_ms = started.elapsed().as_millis() as u64;

    if !status.is_success() {
        let detail = resp.text().await.unwrap_or_default();
        if is_context_length_error(&detail) {
            let enriched = match extract_context_window_from_error(&detail) {
                Some(limit) => format!("maximum context length is {limit} | {detail}"),
                None => detail,
            };
            return Err(AppError::LlmContextTooLong(enriched));
        }
        return Err(AppError::LlmHttpError {
            status: status.as_u16(),
            detail,
        });
    }

    Ok(LlmHealthResult {
        ok: true,
        latency_ms,
        message: format!("HTTP {} · {}ms", status.as_u16(), latency_ms),
    })
}

#[derive(Debug, Clone)]
pub struct StreamCompletionOutcome {
    pub text: String,
    pub usage: LlmUsageStats,
    pub ttft_ms: Option<u64>,
    pub duration_ms: u64,
}

/// 发起多协议 SSE 流式补全，支持：
/// - CancellationToken 即时中断并保留已生成内容；
/// - 将 reasoning_content / thinking / thought 实时包装为 `<think>...</think>` 推送，前端可流式展示思考过程；
/// - 采集物理级用量（input/output/cached tokens）、首字延迟（TTFT）与总耗时；
/// - 原始字节行缓冲（避免跨包切分中文 UTF-8 字符导致乱码）；
/// - 收到 `[DONE]` / `message_stop` 立即结束（避免 keep-alive 长连接挂起卡死）；
/// - 单包空闲超时保护（防止半开连接无限卡住）。
pub async fn stream_completion<F>(
    model: &ModelConfig,
    proxy: &ProxyConfig,
    messages: &[LlmMessage],
    cancel: CancellationToken,
    mut on_delta: F,
) -> AppResult<StreamCompletionOutcome>
where
    F: FnMut(&str, &str),
{
    if model.protocol == LlmProtocol::LocalCli {
        return cli::stream_cli_completion(model, messages, cancel, on_delta).await;
    }
    let started = Instant::now();
    let api_key = load_api_key(model);
    let url = completion_url(model, api_key.as_deref());
    let is_local = model.is_local || is_local_or_lan_url(&url);
    let chunk_idle_timeout = Duration::from_secs(if is_local { 180 } else { 120 });
    // 流式请求不设总耗时硬上限，避免深度思考 + 长章生成超过 5 分钟时被误杀，仅以首包/单包空闲超时兜底
    let client = build_http_client(&url, proxy, 0)?;
    let body = build_request_body(model, messages, true);

    let req = apply_auth_headers(client.post(&url), model.protocol, api_key.as_deref()).json(&body);

    let resp = tokio::select! {
        _ = cancel.cancelled() => return Err(AppError::LlmCancelled),
        r = tokio::time::timeout(chunk_idle_timeout, req.send()) => {
            match r {
                Ok(Ok(resp)) => resp,
                Ok(Err(e)) => return Err(AppError::LlmNetworkError(e.to_string())),
                Err(_) => return Err(AppError::LlmNetworkError("等待模型服务首包响应超时".into())),
            }
        }
    };

    let status = resp.status();
    if !status.is_success() {
        let detail = resp.text().await.unwrap_or_default();
        if is_context_length_error(&detail) {
            let enriched = match extract_context_window_from_error(&detail) {
                Some(limit) => format!("maximum context length is {limit} | {detail}"),
                None => detail,
            };
            return Err(AppError::LlmContextTooLong(enriched));
        }
        return Err(AppError::LlmHttpError {
            status: status.as_u16(),
            detail,
        });
    }

    let mut stream = resp.bytes_stream();
    let mut raw_buf: Vec<u8> = Vec::with_capacity(4096);
    let mut accumulated = String::new();
    let mut in_reasoning = false;
    let mut usage = LlmUsageStats::default();
    let mut ttft_ms: Option<u64> = None;

    let emit = |piece: &str, acc: &mut String, ttft: &mut Option<u64>, cb: &mut F| {
        if piece.is_empty() {
            return;
        }
        if ttft.is_none() {
            *ttft = Some(started.elapsed().as_millis() as u64);
        }
        acc.push_str(piece);
        cb(piece, acc.as_str());
    };

    let handle_line = |line: &str,
                       acc: &mut String,
                       in_think: &mut bool,
                       usage_acc: &mut LlmUsageStats,
                       ttft: &mut Option<u64>,
                       cb: &mut F|
     -> bool {
        let Some(data) = line.strip_prefix("data:") else {
            return false;
        };
        let parts = extract_sse_parts(model.protocol, data);
        if let Some(u) = parts.usage.as_ref() {
            usage_acc.merge_from(u);
        }
        if let Some(thinking) = parts.thinking.as_deref() {
            if !*in_think {
                emit("<think>", acc, ttft, cb);
                *in_think = true;
            }
            emit(thinking, acc, ttft, cb);
        }
        if let Some(content) = parts.content.as_deref() {
            if *in_think {
                emit("</think>\n", acc, ttft, cb);
                *in_think = false;
            }
            emit(content, acc, ttft, cb);
        }
        parts.done
    };

    'outer: loop {
        let next = tokio::select! {
            _ = cancel.cancelled() => return Err(AppError::LlmCancelled),
            res = tokio::time::timeout(chunk_idle_timeout, stream.next()) => {
                match res {
                    Ok(item) => item,
                    Err(_) => {
                        if !accumulated.trim().is_empty() {
                            break 'outer;
                        }
                        return Err(AppError::LlmNetworkError("模型流式响应长时间无数据，已自动断开".into()));
                    }
                }
            }
        };
        let Some(chunk_res) = next else {
            break;
        };
        let bytes = chunk_res.map_err(|e| AppError::LlmNetworkError(e.to_string()))?;
        raw_buf.extend_from_slice(&bytes);

        while let Some(pos) = raw_buf.iter().position(|&b| b == b'\n') {
            let mut line_bytes = raw_buf.drain(..=pos).collect::<Vec<u8>>();
            if line_bytes.last() == Some(&b'\n') {
                line_bytes.pop();
            }
            if line_bytes.last() == Some(&b'\r') {
                line_bytes.pop();
            }
            let line = String::from_utf8_lossy(&line_bytes);
            if handle_line(
                &line,
                &mut accumulated,
                &mut in_reasoning,
                &mut usage,
                &mut ttft_ms,
                &mut on_delta,
            ) {
                break 'outer;
            }
        }
    }

    // 处理末尾不带换行符的残余数据行
    if !raw_buf.is_empty() {
        let line = String::from_utf8_lossy(&raw_buf);
        let _ = handle_line(
            line.trim_end_matches('\r'),
            &mut accumulated,
            &mut in_reasoning,
            &mut usage,
            &mut ttft_ms,
            &mut on_delta,
        );
    }

    if in_reasoning {
        emit("</think>\n", &mut accumulated, &mut ttft_ms, &mut on_delta);
    }

    if usage.total_tokens.is_none() {
        if let (Some(i), Some(o)) = (usage.input_tokens, usage.output_tokens) {
            usage.total_tokens = Some(i + o);
        }
    }

    Ok(StreamCompletionOutcome {
        text: accumulated,
        usage,
        ttft_ms,
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

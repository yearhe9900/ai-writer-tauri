use crate::llm::types::{LlmMessage, LlmProtocol, ModelConfig};
use crate::llm::usage::LlmUsageStats;
use serde_json::{json, Value};

/// 单条 SSE 载荷解析结果：区分深度思考增量、正文增量、用量统计与流结束标记。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SseDelta {
    pub thinking: Option<String>,
    pub content: Option<String>,
    pub usage: Option<LlmUsageStats>,
    pub done: bool,
}

/// 归一化不同协议的端点 URL。
pub fn normalize_base_url(protocol: LlmProtocol, raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    if protocol == LlmProtocol::Ollama && !trimmed.ends_with("/v1") {
        format!("{trimmed}/v1")
    } else {
        trimmed.to_string()
    }
}

pub fn completion_url(model: &ModelConfig, api_key: Option<&str>) -> String {
    let base = normalize_base_url(model.protocol, &model.base_url);
    match model.protocol {
        LlmProtocol::OpenAiCompatible | LlmProtocol::Ollama => {
            if base.ends_with("/v1") {
                format!("{base}/chat/completions")
            } else {
                format!("{base}/v1/chat/completions")
            }
        }
        LlmProtocol::OpenAiResponses => {
            if base.ends_with("/v1") {
                format!("{base}/responses")
            } else {
                format!("{base}/v1/responses")
            }
        }
        LlmProtocol::Anthropic => {
            if base.ends_with("/v1") {
                format!("{base}/messages")
            } else {
                format!("{base}/v1/messages")
            }
        }
        LlmProtocol::Gemini => {
            let key = api_key.unwrap_or("");
            format!(
                "{base}/v1beta/models/{}:streamGenerateContent?alt=sse&key={key}",
                model.model_name
            )
        }
        LlmProtocol::LocalCli => model.base_url.trim().to_string(),
    }
}

pub fn models_list_url(model: &ModelConfig) -> String {
    let base = normalize_base_url(model.protocol, &model.base_url);
    match model.protocol {
        LlmProtocol::Gemini => format!("{base}/v1beta/models"),
        _ => {
            if base.ends_with("/v1") {
                format!("{base}/models")
            } else {
                format!("{base}/v1/models")
            }
        }
    }
}

pub fn build_request_body(
    model: &ModelConfig,
    messages: &[LlmMessage],
    stream: bool,
) -> Value {
    match model.protocol {
        LlmProtocol::OpenAiCompatible | LlmProtocol::Ollama => json!({
            "model": model.model_name,
            "messages": messages,
            "stream": stream,
        }),
        LlmProtocol::OpenAiResponses => json!({
            "model": model.model_name,
            "input": messages,
            "stream": stream,
        }),
        LlmProtocol::Anthropic => {
            let system_text = messages
                .iter()
                .filter(|m| m.role == "system")
                .map(|m| m.content.as_str())
                .collect::<Vec<_>>()
                .join("\n\n");
            let non_system: Vec<Value> = messages
                .iter()
                .filter(|m| m.role != "system")
                .map(|m| json!({ "role": m.role, "content": m.content }))
                .collect();
            let mut body = json!({
                "model": model.model_name,
                "max_tokens": 4096,
                "messages": non_system,
                "stream": stream,
            });
            if !system_text.is_empty() {
                body["system"] = json!(system_text);
            }
            body
        }
        LlmProtocol::Gemini => {
            let contents: Vec<Value> = messages
                .iter()
                .filter(|m| m.role != "system")
                .map(|m| {
                    json!({
                        "role": if m.role == "assistant" { "model" } else { "user" },
                        "parts": [{ "text": m.content }]
                    })
                })
                .collect();
            let system_text = messages
                .iter()
                .filter(|m| m.role == "system")
                .map(|m| m.content.as_str())
                .collect::<Vec<_>>()
                .join("\n\n");
            let mut body = json!({ "contents": contents });
            if !system_text.is_empty() {
                body["systemInstruction"] = json!({
                    "parts": [{ "text": system_text }]
                });
            }
            body
        }
        LlmProtocol::LocalCli => json!({ "model": model.model_name }),
    }
}

fn non_empty_str(v: Option<&Value>) -> Option<String> {
    v.and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

/// 从单条 SSE `data: ...` JSON 载荷中抽取思考增量与正文增量（兼容四大协议与主流推理模型）。
pub fn extract_sse_parts(protocol: LlmProtocol, data_line: &str) -> SseDelta {
    let payload = data_line.trim();
    if payload.is_empty() {
        return SseDelta::default();
    }
    if payload == "[DONE]" {
        return SseDelta {
            done: true,
            ..Default::default()
        };
    }
    let Ok(val) = serde_json::from_str::<Value>(payload) else {
        return SseDelta::default();
    };

    match protocol {
        LlmProtocol::OpenAiCompatible | LlmProtocol::Ollama => {
            let thinking = non_empty_str(val.pointer("/choices/0/delta/reasoning_content"))
                .or_else(|| non_empty_str(val.pointer("/choices/0/delta/reasoning")))
                .or_else(|| non_empty_str(val.pointer("/choices/0/delta/thinking")));
            let content = non_empty_str(val.pointer("/choices/0/delta/content"));
            let usage = val.get("usage").and_then(|u| {
                let stats = LlmUsageStats {
                    input_tokens: u.get("prompt_tokens").and_then(|v| v.as_u64()),
                    output_tokens: u.get("completion_tokens").and_then(|v| v.as_u64()),
                    total_tokens: u.get("total_tokens").and_then(|v| v.as_u64()),
                    cached_input_tokens: u
                        .pointer("/prompt_tokens_details/cached_tokens")
                        .and_then(|v| v.as_u64())
                        .or_else(|| u.get("prompt_cache_hit_tokens").and_then(|v| v.as_u64())),
                };
                (!stats.is_empty()).then_some(stats)
            });
            let finish = val
                .pointer("/choices/0/finish_reason")
                .and_then(|v| v.as_str())
                .is_some_and(|r| !r.is_empty());
            let done = finish && thinking.is_none() && content.is_none() && usage.is_none();
            SseDelta {
                thinking,
                content,
                usage,
                done,
            }
        }
        LlmProtocol::OpenAiResponses => {
            let kind = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
            match kind {
                "response.output_text.delta" => SseDelta {
                    content: non_empty_str(val.get("delta")),
                    ..Default::default()
                },
                "response.reasoning_summary_text.delta" | "response.reasoning.delta" => SseDelta {
                    thinking: non_empty_str(val.get("delta")),
                    ..Default::default()
                },
                "response.completed" | "response.done" => {
                    let usage = val.pointer("/response/usage").and_then(|u| {
                        let stats = LlmUsageStats {
                            input_tokens: u.get("input_tokens").and_then(|v| v.as_u64()),
                            output_tokens: u.get("output_tokens").and_then(|v| v.as_u64()),
                            total_tokens: u.get("total_tokens").and_then(|v| v.as_u64()),
                            cached_input_tokens: u
                                .pointer("/input_tokens_details/cached_tokens")
                                .and_then(|v| v.as_u64()),
                        };
                        (!stats.is_empty()).then_some(stats)
                    });
                    SseDelta {
                        usage,
                        done: true,
                        ..Default::default()
                    }
                }
                _ => SseDelta::default(),
            }
        }
        LlmProtocol::Anthropic => {
            let kind = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
            match kind {
                "message_start" => {
                    let usage = val.pointer("/message/usage").and_then(|u| {
                        let stats = LlmUsageStats {
                            input_tokens: u.get("input_tokens").and_then(|v| v.as_u64()),
                            output_tokens: u.get("output_tokens").and_then(|v| v.as_u64()),
                            total_tokens: None,
                            cached_input_tokens: u
                                .get("cache_read_input_tokens")
                                .and_then(|v| v.as_u64()),
                        };
                        (!stats.is_empty()).then_some(stats)
                    });
                    SseDelta {
                        usage,
                        ..Default::default()
                    }
                }
                "message_delta" => {
                    let usage = val.get("usage").and_then(|u| {
                        let stats = LlmUsageStats {
                            input_tokens: u.get("input_tokens").and_then(|v| v.as_u64()),
                            output_tokens: u.get("output_tokens").and_then(|v| v.as_u64()),
                            total_tokens: None,
                            cached_input_tokens: u
                                .get("cache_read_input_tokens")
                                .and_then(|v| v.as_u64()),
                        };
                        (!stats.is_empty()).then_some(stats)
                    });
                    SseDelta {
                        usage,
                        ..Default::default()
                    }
                }
                "content_block_delta" => {
                    let thinking = non_empty_str(val.pointer("/delta/thinking"));
                    let content = non_empty_str(val.pointer("/delta/text"));
                    SseDelta {
                        thinking,
                        content,
                        usage: None,
                        done: false,
                    }
                }
                "message_stop" => SseDelta {
                    done: true,
                    ..Default::default()
                },
                _ => SseDelta::default(),
            }
        }
        LlmProtocol::Gemini => {
            let mut thinking_buf = String::new();
            let mut content_buf = String::new();
            if let Some(parts) = val
                .pointer("/candidates/0/content/parts")
                .and_then(|v| v.as_array())
            {
                for part in parts {
                    if let Some(text) = non_empty_str(part.get("text")) {
                        let is_thought = part
                            .get("thought")
                            .and_then(|v| v.as_bool())
                            .unwrap_or(false);
                        if is_thought {
                            thinking_buf.push_str(&text);
                        } else {
                            content_buf.push_str(&text);
                        }
                    }
                }
            }
            let usage = val.get("usageMetadata").and_then(|u| {
                let stats = LlmUsageStats {
                    input_tokens: u.get("promptTokenCount").and_then(|v| v.as_u64()),
                    output_tokens: u.get("candidatesTokenCount").and_then(|v| v.as_u64()),
                    total_tokens: u.get("totalTokenCount").and_then(|v| v.as_u64()),
                    cached_input_tokens: u.get("cachedContentTokenCount").and_then(|v| v.as_u64()),
                };
                (!stats.is_empty()).then_some(stats)
            });
            SseDelta {
                thinking: (!thinking_buf.is_empty()).then_some(thinking_buf),
                content: (!content_buf.is_empty()).then_some(content_buf),
                usage,
                done: false,
            }
        }
        LlmProtocol::LocalCli => SseDelta::default(),
    }
}

/// 从 /models 响应中抽取模型名列表。
pub fn parse_models_response(protocol: LlmProtocol, val: &Value) -> Vec<String> {
    if protocol == LlmProtocol::Gemini {
        val.get("models")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|m| m.get("name").and_then(|n| n.as_str()))
                    .map(|n| n.strip_prefix("models/").unwrap_or(n).to_string())
                    .collect()
            })
            .unwrap_or_default()
    } else {
        val.get("data")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|m| m.get("id").and_then(|n| n.as_str()))
                    .map(ToString::to_string)
                    .collect()
            })
            .unwrap_or_default()
    }
}

/// 判断服务端报错是否属于上下文超长（便于上层自动自学习窗口并提示作者）。
pub fn is_context_length_error(body: &str) -> bool {
    let lower = body.to_lowercase();
    lower.contains("context_length_exceeded")
        || lower.contains("maximum context length")
        || lower.contains("prompt is too long")
        || lower.contains("token limit")
        || lower.contains("exceeds the context")
        || lower.contains("context window")
}

/// 从服务商超长 400 错误体中提取真实上下文窗口上限（如 DeepSeek / SiliconFlow / OpenAI / Anthropic）。
pub fn extract_context_window_from_error(body: &str) -> Option<u64> {
    let lower = body.to_lowercase();
    let anchors = [
        "maximum context length is ",
        "context length is ",
        "max context length is ",
        "limit of ",
        "maximum is ",
        "context window of ",
        " > ",
    ];
    for anchor in anchors {
        if let Some(pos) = lower.find(anchor) {
            let rest = &lower[pos + anchor.len()..];
            let digits: String = rest
                .chars()
                .skip_while(|c| !c.is_ascii_digit())
                .take_while(|c| c.is_ascii_digit() || *c == ',')
                .filter(|c| c.is_ascii_digit())
                .collect();
            if let Ok(val) = digits.parse::<u64>() {
                if (1024..=10_000_000).contains(&val) {
                    return Some(val);
                }
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_sse_deltas_and_reasoning_across_all_four_protocols() {
        assert_eq!(
            extract_sse_parts(
                LlmProtocol::OpenAiCompatible,
                r#"{"choices":[{"delta":{"content":"海雾"}}]}"#
            ),
            SseDelta {
                thinking: None,
                content: Some("海雾".into()),
                usage: None,
                done: false,
            }
        );
        assert_eq!(
            extract_sse_parts(
                LlmProtocol::OpenAiCompatible,
                r#"{"choices":[{"delta":{"reasoning_content":"先梳理冲突"}}]}"#
            ),
            SseDelta {
                thinking: Some("先梳理冲突".into()),
                content: None,
                usage: None,
                done: false,
            }
        );
        assert!(extract_sse_parts(LlmProtocol::OpenAiCompatible, "[DONE]").done);
        assert_eq!(
            extract_sse_parts(
                LlmProtocol::OpenAiResponses,
                r#"{"type":"response.output_text.delta","delta":"灯塔"}"#
            )
            .content,
            Some("灯塔".into())
        );
        assert_eq!(
            extract_sse_parts(
                LlmProtocol::OpenAiResponses,
                r#"{"type":"response.reasoning_summary_text.delta","delta":"推理中"}"#
            )
            .thinking,
            Some("推理中".into())
        );
        assert_eq!(
            extract_sse_parts(
                LlmProtocol::Anthropic,
                r#"{"type":"content_block_delta","delta":{"thinking":"构思结构"}}"#
            )
            .thinking,
            Some("构思结构".into())
        );
        assert_eq!(
            extract_sse_parts(
                LlmProtocol::Anthropic,
                r#"{"type":"content_block_delta","delta":{"text":"怀表"}}"#
            )
            .content,
            Some("怀表".into())
        );
        assert_eq!(
            extract_sse_parts(
                LlmProtocol::Gemini,
                r#"{"candidates":[{"content":{"parts":[{"thought":true,"text":"暗线核对"},{"text":"潮声"}]}}]}"#
            ),
            SseDelta {
                thinking: Some("暗线核对".into()),
                content: Some("潮声".into()),
                usage: None,
                done: false,
            }
        );
    }

    #[test]
    fn parses_usage_and_cached_tokens_across_protocols() {
        let openai = extract_sse_parts(
            LlmProtocol::OpenAiCompatible,
            r#"{"choices":[],"usage":{"prompt_tokens":3200,"completion_tokens":800,"total_tokens":4000,"prompt_tokens_details":{"cached_tokens":2000}}}"#,
        );
        assert_eq!(
            openai.usage,
            Some(LlmUsageStats {
                input_tokens: Some(3200),
                output_tokens: Some(800),
                total_tokens: Some(4000),
                cached_input_tokens: Some(2000),
            })
        );

        let anth = extract_sse_parts(
            LlmProtocol::Anthropic,
            r#"{"type":"message_start","message":{"usage":{"input_tokens":5000,"cache_read_input_tokens":3600}}}"#,
        );
        assert_eq!(anth.usage.as_ref().and_then(|u| u.cached_input_tokens), Some(3600));

        let gem = extract_sse_parts(
            LlmProtocol::Gemini,
            r#"{"candidates":[],"usageMetadata":{"promptTokenCount":4100,"candidatesTokenCount":900,"totalTokenCount":5000,"cachedContentTokenCount":2400}}"#,
        );
        assert_eq!(gem.usage.as_ref().and_then(|u| u.cached_input_tokens), Some(2400));
    }

    #[test]
    fn detects_context_overflow_errors() {
        assert!(is_context_length_error("code: context_length_exceeded"));
        assert!(is_context_length_error("This model's maximum context length is 8192"));
        assert!(!is_context_length_error("invalid api key"));
        assert_eq!(
            extract_context_window_from_error(
                "This model's maximum context length is 65,536 tokens."
            ),
            Some(65536)
        );
        assert_eq!(
            extract_context_window_from_error("prompt is too long: 210000 tokens > 200000 maximum"),
            Some(200000)
        );
        assert_eq!(extract_context_window_from_error("invalid api key"), None);
    }

    #[test]
    fn normalizes_ollama_url_to_v1() {
        assert_eq!(
            normalize_base_url(LlmProtocol::Ollama, "http://127.0.0.1:11434/"),
            "http://127.0.0.1:11434/v1"
        );
    }
}

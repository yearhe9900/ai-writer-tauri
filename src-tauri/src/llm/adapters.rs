use crate::llm::types::{LlmMessage, LlmProtocol, ModelConfig};
use serde_json::{json, Value};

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
    }
}

/// 从单条 SSE `data: ...` JSON 载荷中抽取增量文本（兼容四类协议）。
pub fn extract_sse_delta(protocol: LlmProtocol, data_line: &str) -> Option<String> {
    let payload = data_line.trim();
    if payload.is_empty() || payload == "[DONE]" {
        return None;
    }
    let val: Value = serde_json::from_str(payload).ok()?;

    match protocol {
        LlmProtocol::OpenAiCompatible | LlmProtocol::Ollama => val
            .pointer("/choices/0/delta/content")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(ToString::to_string),
        LlmProtocol::OpenAiResponses => {
            if val.get("type").and_then(|v| v.as_str()) == Some("response.output_text.delta") {
                val.get("delta")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
            } else {
                None
            }
        }
        LlmProtocol::Anthropic => {
            if val.get("type").and_then(|v| v.as_str()) == Some("content_block_delta") {
                val.pointer("/delta/text")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
            } else {
                None
            }
        }
        LlmProtocol::Gemini => val
            .pointer("/candidates/0/content/parts/0/text")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(ToString::to_string),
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
    fn parses_sse_deltas_across_all_four_protocols() {
        assert_eq!(
            extract_sse_delta(
                LlmProtocol::OpenAiCompatible,
                r#"{"choices":[{"delta":{"content":"海雾"}}]}"#
            ),
            Some("海雾".into())
        );
        assert_eq!(
            extract_sse_delta(LlmProtocol::OpenAiCompatible, "[DONE]"),
            None
        );
        assert_eq!(
            extract_sse_delta(
                LlmProtocol::OpenAiResponses,
                r#"{"type":"response.output_text.delta","delta":"灯塔"}"#
            ),
            Some("灯塔".into())
        );
        assert_eq!(
            extract_sse_delta(
                LlmProtocol::Anthropic,
                r#"{"type":"content_block_delta","delta":{"text":"怀表"}}"#
            ),
            Some("怀表".into())
        );
        assert_eq!(
            extract_sse_delta(
                LlmProtocol::Gemini,
                r#"{"candidates":[{"content":{"parts":[{"text":"潮声"}]}}]}"#
            ),
            Some("潮声".into())
        );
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

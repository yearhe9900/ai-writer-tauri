use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum LlmProtocol {
    #[serde(rename = "openai-compatible")]
    OpenAiCompatible,
    #[serde(rename = "openai-responses")]
    OpenAiResponses,
    #[serde(rename = "anthropic")]
    Anthropic,
    #[serde(rename = "gemini")]
    Gemini,
    #[serde(rename = "ollama")]
    Ollama,
    #[serde(rename = "local-cli")]
    LocalCli,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelConfig {
    pub id: String,
    pub name: String,
    pub protocol: LlmProtocol,
    pub base_url: String,
    pub model_name: String,
    #[serde(default)]
    pub context_window: u32,
    #[serde(default)]
    pub is_local: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyConfig {
    pub enabled: bool,
    #[serde(rename = "type", default = "default_proxy_type")]
    pub proxy_type: String, // "http" | "socks5"
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: u16,
}

fn default_proxy_type() -> String {
    "http".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LlmMessage {
    pub role: String, // "system" | "user" | "assistant"
    pub content: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmHealthResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub message: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelRouting {
    pub planning: Option<String>,
    pub drafting: Option<String>,
    pub review: Option<String>,
    pub revision: Option<String>,
    pub post_finalize: Option<String>,
    pub embedding: Option<String>,
    pub rerank: Option<String>,
}

#[derive(Debug, Clone, Copy)]
#[allow(dead_code)]
pub enum LlmStage {
    Planning,
    Drafting,
    Review,
    Revision,
    PostFinalize,
}

/// 分工路由解析：优先取阶段绑定模型，未绑定时回退默认模型。
#[allow(dead_code)]
pub fn resolve_model_for_stage(
    routing: &ModelRouting,
    default_model_id: &str,
    stage: LlmStage,
    models: &[ModelConfig],
) -> Option<ModelConfig> {
    let preferred = match stage {
        LlmStage::Planning => routing.planning.as_deref(),
        LlmStage::Drafting => routing.drafting.as_deref(),
        LlmStage::Review => routing.review.as_deref(),
        LlmStage::Revision => routing.revision.as_deref(),
        LlmStage::PostFinalize => routing.post_finalize.as_deref(),
    };
    preferred
        .and_then(|id| models.iter().find(|m| m.id == id))
        .or_else(|| models.iter().find(|m| m.id == default_model_id))
        .or_else(|| models.first())
        .cloned()
}

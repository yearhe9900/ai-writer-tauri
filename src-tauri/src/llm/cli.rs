use crate::error::{AppError, AppResult};
use crate::llm::service::StreamCompletionOutcome;
use crate::llm::types::{LlmHealthResult, LlmMessage, ModelConfig};
use crate::llm::usage::LlmUsageStats;
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CliKind {
    Antigravity,
    OpenCode,
    MimoCode,
    Claude,
    Codex,
    Gemini,
    Generic,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedLocalCli {
    pub id: String,
    pub name: String,
    pub preset: String,
    pub binary_path: String,
    pub version: String,
    pub default_model: String,
    pub supports_model_list: bool,
}

#[derive(Debug, Default)]
pub struct CliEventDelta {
    pub text: Option<String>,
    pub reasoning: Option<String>,
    pub usage: Option<LlmUsageStats>,
    pub error: Option<String>,
    pub error_status: Option<u16>,
}

/// 剥离终端 ANSI 转义色码，确保文本输出与模型名列表干净可读。
pub fn strip_ansi_codes(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\x1b' {
            if matches!(chars.peek(), Some('[')) {
                chars.next();
                while let Some(c) = chars.next() {
                    if ('@'..='~').contains(&c) {
                        break;
                    }
                }
            } else {
                let _ = chars.next();
            }
        } else {
            out.push(ch);
        }
    }
    out
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

/// 补全 Finder 启动桌面应用时常缺失的常见本机 CLI 搜索目录。
pub fn enhanced_search_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(home) = home_dir() {
        for rel in [
            ".opencode/bin",
            ".mimocode/bin",
            ".local/bin",
            ".npm-global/bin",
            ".volta/bin",
            ".bun/bin",
            ".cargo/bin",
            "bin",
        ] {
            dirs.push(home.join(rel));
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        dirs.push(PathBuf::from("/opt/homebrew/bin"));
        dirs.push(PathBuf::from("/usr/local/bin"));
        dirs.push(PathBuf::from("/usr/bin"));
    }
    if let Some(path_var) = std::env::var_os("PATH") {
        for p in std::env::split_paths(&path_var) {
            if !dirs.contains(&p) {
                dirs.push(p);
            }
        }
    }
    dirs
}

fn enhanced_path_string() -> std::ffi::OsString {
    std::env::join_paths(enhanced_search_dirs()).unwrap_or_else(|_| std::ffi::OsString::new())
}

fn is_executable_file(path: &Path) -> bool {
    path.is_file()
}

/// 根据用户输入（命令名或路径，支持 `~`）解析本机 CLI 可执行文件。
pub fn resolve_cli_binary(raw: &str) -> Option<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    // 显式路径或包含目录分隔符
    if trimmed.starts_with('~') || trimmed.contains('/') || trimmed.contains('\\') {
        let candidate = if let Some(rest) = trimmed.strip_prefix("~/") {
            home_dir().map(|h| h.join(rest))?
        } else {
            PathBuf::from(trimmed)
        };
        return is_executable_file(&candidate).then_some(candidate);
    }

    // 按命令名搜索补全后的 PATH
    let names: Vec<String> = if cfg!(target_os = "windows") && !trimmed.ends_with(".exe") {
        vec![
            format!("{trimmed}.exe"),
            format!("{trimmed}.cmd"),
            trimmed.to_string(),
        ]
    } else {
        vec![trimmed.to_string()]
    };

    for dir in enhanced_search_dirs() {
        for name in &names {
            let candidate = dir.join(name);
            if is_executable_file(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

pub fn detect_cli_kind(raw: &str) -> CliKind {
    let stem = Path::new(raw.trim())
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(raw.trim())
        .to_lowercase();
    if stem == "agy" || stem.contains("antigravity") {
        CliKind::Antigravity
    } else if stem.contains("opencode") {
        CliKind::OpenCode
    } else if stem == "mimo" || stem.contains("mimocode") {
        CliKind::MimoCode
    } else if stem == "claude" || stem.contains("claude-code") {
        CliKind::Claude
    } else if stem == "codex" {
        CliKind::Codex
    } else if stem == "gemini" {
        CliKind::Gemini
    } else {
        CliKind::Generic
    }
}

async fn read_cli_version(bin: &Path) -> String {
    let mut cmd = Command::new(bin);
    cmd.arg("--version")
        .env("PATH", enhanced_path_string())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let Ok(Ok(out)) = tokio::time::timeout(Duration::from_secs(4), cmd.output()).await else {
        return String::new();
    };
    let text = if !out.stdout.is_empty() {
        String::from_utf8_lossy(&out.stdout).to_string()
    } else {
        String::from_utf8_lossy(&out.stderr).to_string()
    };
    strip_ansi_codes(&text)
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("")
        .chars()
        .take(64)
        .collect()
}

/// 自动探测本机已安装的主流 AI CLI 工具（无需用户手动找路径）。
pub async fn discover_local_clis() -> Vec<DetectedLocalCli> {
    let specs = [
        (
            "antigravity",
            "Antigravity CLI (agy)",
            "antigravity-cli",
            "agy",
            "gemini-4-neon-medium",
            true,
        ),
        (
            "opencode",
            "OpenCode CLI",
            "opencode-cli",
            "opencode",
            "opencode-go/deepseek-v4.1-flash",
            true,
        ),
        (
            "mimocode",
            "MiMoCode CLI",
            "mimocode-cli",
            "mimo",
            "xiaomi/mimo-v2.6-flash",
            true,
        ),
        (
            "claude",
            "Claude Code CLI",
            "claude-cli",
            "claude",
            "sonnet",
            false,
        ),
        (
            "codex",
            "Codex CLI",
            "codex-cli",
            "codex",
            "gpt-5-codex",
            false,
        ),
        (
            "gemini",
            "Gemini CLI",
            "gemini-cli",
            "gemini",
            "gemini-2.5-flash",
            false,
        ),
    ];

    let mut found = Vec::new();
    for (id, name, preset, bin_name, default_model, supports_list) in specs {
        if let Some(path) = resolve_cli_binary(bin_name) {
            let version = read_cli_version(&path).await;
            found.push(DetectedLocalCli {
                id: id.into(),
                name: name.into(),
                preset: preset.into(),
                binary_path: path.to_string_lossy().to_string(),
                version,
                default_model: default_model.into(),
                supports_model_list: supports_list,
            });
        }
    }
    found
}

/// 解析 `agy models` / `opencode models` / `mimo models` 的标准输出为干净模型名列表。
pub fn parse_cli_models_output(raw: &str) -> Vec<String> {
    let clean = strip_ansi_codes(raw);
    let mut out = Vec::new();
    for raw_line in clean.lines() {
        // 兼容终端进度旋转符（如 `\r⠋ Fetching available models...\rgemini-4-neon-high ...`）
        let line = raw_line
            .rsplit('\r')
            .find(|seg| !seg.trim().is_empty())
            .unwrap_or(raw_line);
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        // 剥离 ` — window 1.05M, ...` 或 Tab 后附注
        let first_part = trimmed
            .split(" — ")
            .next()
            .unwrap_or(trimmed)
            .split('\t')
            .next()
            .unwrap_or(trimmed)
            .split_whitespace()
            .next()
            .unwrap_or("")
            .trim();
        if first_part.is_empty() {
            continue;
        }
        // 跳过说明/报错/装饰行（有效模型名通常含 `/` 或只含模型合法字符）
        if first_part.starts_with('[')
            || first_part.starts_with('-')
            || first_part.starts_with('=')
            || first_part.eq_ignore_ascii_case("error")
            || first_part.eq_ignore_ascii_case("usage:")
            || first_part.eq_ignore_ascii_case("available")
        {
            continue;
        }
        if !first_part
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '-' | '_' | '.' | ':' | '#'))
        {
            continue;
        }
        if !out.iter().any(|x| x == first_part) {
            out.push(first_part.to_string());
        }
    }
    out
}

pub async fn fetch_cli_models(model: &ModelConfig) -> AppResult<Vec<String>> {
    let kind = detect_cli_kind(&model.base_url);
    let bin = resolve_cli_binary(&model.base_url).ok_or_else(|| {
        AppError::LlmNetworkError(format!(
            "未在本机找到 CLI 可执行文件：{}",
            model.base_url.trim()
        ))
    })?;

    match kind {
        CliKind::Antigravity | CliKind::OpenCode | CliKind::MimoCode => {
            let mut cmd = Command::new(&bin);
            cmd.arg("models")
                .env("PATH", enhanced_path_string())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            let output = tokio::time::timeout(Duration::from_secs(30), cmd.output())
                .await
                .map_err(|_| AppError::LlmNetworkError("拉取本地 CLI 模型列表超时".into()))?
                .map_err(|e| AppError::LlmNetworkError(format!("启动 CLI 失败：{e}")))?;
            let stdout = String::from_utf8_lossy(&output.stdout);
            let parsed = parse_cli_models_output(&stdout);
            if parsed.is_empty() && !output.status.success() {
                let stderr = strip_ansi_codes(&String::from_utf8_lossy(&output.stderr));
                return Err(AppError::LlmNetworkError(format!(
                    "本地 CLI 返回错误：{}",
                    stderr.trim().chars().take(240).collect::<String>()
                )));
            }
            Ok(parsed)
        }
        CliKind::Claude => Ok(vec![
            "sonnet".into(),
            "opus".into(),
            "haiku".into(),
        ]),
        CliKind::Codex => Ok(vec![
            "gpt-5-codex".into(),
            "o3".into(),
            "gpt-4.1".into(),
        ]),
        CliKind::Gemini => Ok(vec![
            "gemini-2.5-flash".into(),
            "gemini-2.5-pro".into(),
        ]),
        CliKind::Generic => Ok(Vec::new()),
    }
}

pub async fn test_cli_connection(model: &ModelConfig) -> AppResult<LlmHealthResult> {
    let started = Instant::now();
    let bin = resolve_cli_binary(&model.base_url).ok_or_else(|| {
        AppError::LlmNetworkError(format!(
            "未在本机找到 CLI 可执行文件：{}",
            model.base_url.trim()
        ))
    })?;
    let ver = read_cli_version(&bin).await;
    let latency_ms = started.elapsed().as_millis() as u64;
    let label = if ver.is_empty() {
        format!("CLI 就绪 · {}ms", latency_ms)
    } else {
        format!("CLI 就绪 ({ver}) · {latency_ms}ms")
    };
    Ok(LlmHealthResult {
        ok: true,
        latency_ms,
        message: label,
    })
}

fn assemble_cli_prompt(messages: &[LlmMessage]) -> String {
    let mut parts: Vec<String> = Vec::new();
    parts.push(
        "【运行模式声明】你当前作为「砚台 · Inkwell Studio」的本地写作模型被调用。请直接输出最终文本回复，不要调用终端、不要读写本地文件、不要询问工作区权限。"
            .to_string(),
    );
    for msg in messages {
        let content = msg.content.trim();
        if content.is_empty() {
            continue;
        }
        let header = match msg.role.as_str() {
            "system" => "=== 系统与规则要求 ===",
            "assistant" => "=== 助手此前回复 ===",
            _ => "=== 用户请求 ===",
        };
        parts.push(format!("{header}\n{content}"));
    }
    parts.join("\n\n")
}

/// 解析 OpenCode / MiMoCode (`--format json`)、Claude Code (`stream-json`)、Codex (`--json`) 的单行 JSON 事件。
pub fn extract_cli_json_event(line: &str) -> Option<CliEventDelta> {
    let trimmed = line.trim();
    if !trimmed.starts_with('{') {
        return None;
    }
    let val: Value = serde_json::from_str(trimmed).ok()?;
    let mut out = CliEventDelta::default();
    let ev_type = val.get("type").and_then(|v| v.as_str()).unwrap_or("");

    // 错误事件
    if ev_type == "error" {
        let msg = val
            .pointer("/error/message")
            .or_else(|| val.pointer("/error/data/message"))
            .or_else(|| val.get("message"))
            .and_then(|v| v.as_str())
            .unwrap_or("本地 CLI 返回执行错误");
        out.error = Some(msg.to_string());
        out.error_status = val
            .pointer("/error/response/status")
            .or_else(|| val.pointer("/error/status"))
            .or_else(|| val.get("status"))
            .and_then(|v| v.as_u64())
            .map(|n| n as u16)
            .or_else(|| {
                // OpenCode 部分错误将 HTTP status 嵌在 response.body JSON 字符串内
                val.pointer("/error/response/body")
                    .and_then(|v| v.as_str())
                    .and_then(|s| serde_json::from_str::<Value>(s).ok())
                    .and_then(|b| b.get("status").and_then(|n| n.as_u64()))
                    .map(|n| n as u16)
            });
        return Some(out);
    }

    // Antigravity CLI (`agy --output-format stream-json`) 事件
    if let Some(agy_ev) = val.get("event").and_then(|v| v.as_str()) {
        if agy_ev == "step_update" {
            if let Some(su) = val.get("step_update") {
                if let Some(delta) = su.get("text_delta").and_then(|v| v.as_str()) {
                    if !delta.is_empty() {
                        out.text = Some(delta.to_string());
                    }
                }
                if let Some(think) = su
                    .get("thinking_delta")
                    .or_else(|| su.get("thought_delta"))
                    .and_then(|v| v.as_str())
                {
                    if !think.is_empty() {
                        out.reasoning = Some(think.to_string());
                    }
                }
                if let Some(toks) = su.get("usage") {
                    let input = toks.get("input_tokens").and_then(|v| v.as_u64());
                    let output = toks.get("output_tokens").and_then(|v| v.as_u64());
                    let cached = toks.get("cache_read_tokens").and_then(|v| v.as_u64());
                    let total = toks.get("total_tokens").and_then(|v| v.as_u64());
                    if input.is_some() || output.is_some() || cached.is_some() {
                        out.usage = Some(LlmUsageStats {
                            input_tokens: input,
                            output_tokens: output,
                            total_tokens: total.or_else(|| match (input, output) {
                                (Some(i), Some(o)) => Some(i + o),
                                _ => None,
                            }),
                            cached_input_tokens: cached,
                        });
                    }
                }
            }
            return Some(out);
        }
        if agy_ev == "result" {
            if let Some(res) = val.get("result") {
                if res.get("status").and_then(|v| v.as_str()) == Some("ERROR") {
                    let msg = res
                        .get("error")
                        .and_then(|v| v.as_str())
                        .unwrap_or("Antigravity CLI 执行失败");
                    out.error = Some(msg.to_string());
                }
                if let Some(toks) = res.get("usage") {
                    let input = toks.get("input_tokens").and_then(|v| v.as_u64());
                    let output = toks.get("output_tokens").and_then(|v| v.as_u64());
                    let cached = toks.get("cache_read_tokens").and_then(|v| v.as_u64());
                    let total = toks.get("total_tokens").and_then(|v| v.as_u64());
                    if input.is_some() || output.is_some() || cached.is_some() {
                        out.usage = Some(LlmUsageStats {
                            input_tokens: input,
                            output_tokens: output,
                            total_tokens: total.or_else(|| match (input, output) {
                                (Some(i), Some(o)) => Some(i + o),
                                _ => None,
                            }),
                            cached_input_tokens: cached,
                        });
                    }
                }
            }
            return Some(out);
        }
        // `init` 等元数据事件直接忽略，避免污染正文
        return Some(out);
    }

    // OpenCode / MiMoCode `--format json` 事件
    if ev_type == "text" {
        if let Some(txt) = val
            .pointer("/part/text")
            .or_else(|| val.get("text"))
            .and_then(|v| v.as_str())
        {
            if !txt.is_empty() {
                out.text = Some(txt.to_string());
            }
        }
        return Some(out);
    }
    if ev_type == "reasoning" || ev_type == "thinking" {
        if let Some(txt) = val
            .pointer("/part/text")
            .or_else(|| val.get("text"))
            .and_then(|v| v.as_str())
        {
            if !txt.is_empty() {
                out.reasoning = Some(txt.to_string());
            }
        }
        return Some(out);
    }
    if ev_type == "step_finish" || ev_type == "message_stop" {
        if let Some(toks) = val.pointer("/part/tokens").or_else(|| val.get("usage")) {
            let input = toks
                .get("input")
                .or_else(|| toks.get("input_tokens"))
                .and_then(|v| v.as_u64());
            let output = toks
                .get("output")
                .or_else(|| toks.get("output_tokens"))
                .and_then(|v| v.as_u64());
            let cached = toks
                .pointer("/cache/read")
                .or_else(|| toks.get("cache_read_input_tokens"))
                .and_then(|v| v.as_u64());
            if input.is_some() || output.is_some() || cached.is_some() {
                out.usage = Some(LlmUsageStats {
                    input_tokens: input,
                    output_tokens: output,
                    total_tokens: match (input, output) {
                        (Some(i), Some(o)) => Some(i + o),
                        _ => None,
                    },
                    cached_input_tokens: cached,
                });
            }
        }
        return Some(out);
    }

    // Claude Code stream-json
    if ev_type == "content_block_delta" {
        if let Some(delta) = val.pointer("/delta/text").and_then(|v| v.as_str()) {
            out.text = Some(delta.to_string());
        } else if let Some(think) = val.pointer("/delta/thinking").and_then(|v| v.as_str()) {
            out.reasoning = Some(think.to_string());
        }
        return Some(out);
    }
    if ev_type == "assistant" {
        if let Some(blocks) = val.pointer("/message/content").and_then(|v| v.as_array()) {
            let mut texts = Vec::new();
            let mut thinks = Vec::new();
            for b in blocks {
                let btype = b.get("type").and_then(|v| v.as_str());
                if btype == Some("text") {
                    if let Some(t) = b.get("text").and_then(|v| v.as_str()) {
                        texts.push(t);
                    }
                } else if btype == Some("thinking") {
                    if let Some(t) = b.get("thinking").and_then(|v| v.as_str()) {
                        thinks.push(t);
                    }
                }
            }
            if !thinks.is_empty() {
                out.reasoning = Some(thinks.join(""));
            }
            if !texts.is_empty() {
                out.text = Some(texts.join(""));
            }
        }
        return Some(out);
    }

    // Codex `--json`: item.completed / agent_message
    if ev_type == "item.completed" {
        if val.pointer("/item/type").and_then(|v| v.as_str()) == Some("agent_message") {
            if let Some(t) = val.pointer("/item/text").and_then(|v| v.as_str()) {
                out.text = Some(t.to_string());
            }
        }
        return Some(out);
    }

    // 兜底：识别 OpenCode v2 / 通用 JSON delta 字段
    if let Some(delta) = val.get("delta").and_then(|v| v.as_str()) {
        if !delta.is_empty() {
            out.text = Some(delta.to_string());
            return Some(out);
        }
    }

    // 其它结构化元数据事件（如 step_start / session / system init）安全忽略，不泄露给正文
    Some(out)
}

/// 通过本机已安装的 AI CLI 执行流式补全（完全隔离工作目录，支持即时取消杀进程）。
pub async fn stream_cli_completion<F>(
    model: &ModelConfig,
    messages: &[LlmMessage],
    cancel: CancellationToken,
    mut on_delta: F,
) -> AppResult<StreamCompletionOutcome>
where
    F: FnMut(&str, &str),
{
    let started = Instant::now();
    let kind = detect_cli_kind(&model.base_url);
    let bin = resolve_cli_binary(&model.base_url).ok_or_else(|| {
        AppError::LlmNetworkError(format!(
            "未在本机找到 CLI 可执行文件：{}",
            model.base_url.trim()
        ))
    })?;

    // 在干净的隔离空目录运行，防止编程类 CLI 扫描或触碰用户项目文件
    let sandbox_dir = std::env::temp_dir().join("inkwell-cli-sandbox");
    let _ = std::fs::create_dir_all(&sandbox_dir);

    let full_prompt = assemble_cli_prompt(messages);
    let mut temp_prompt_file: Option<PathBuf> = None;
    let model_arg = model.model_name.trim();
    let mut pipe_prompt_to_stdin = false;

    let mut cmd = Command::new(&bin);
    cmd.current_dir(&sandbox_dir)
        .env("PATH", enhanced_path_string())
        .env("NO_COLOR", "1")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    match kind {
        CliKind::Antigravity => {
            cmd.arg("--output-format")
                .arg("stream-json")
                .arg("--disable-slash-commands");
            if !model_arg.is_empty() {
                cmd.arg("--model").arg(model_arg);
            }
            cmd.arg("--print").arg(&full_prompt);
            cmd.stdin(Stdio::null());
        }
        CliKind::OpenCode => {
            cmd.arg("run")
                .arg("--archived")
                .arg("--thinking")
                .arg("--format")
                .arg("json");
            if !model_arg.is_empty() {
                cmd.arg("--model").arg(model_arg);
            }
            if full_prompt.len() > 80_000 {
                let pfile = sandbox_dir.join(format!("prompt-{}.txt", uuid::Uuid::new_v4()));
                std::fs::write(&pfile, &full_prompt)?;
                cmd.arg("--file")
                    .arg(&pfile)
                    .arg("请严格按照附件中的完整规则与上下文直接输出结果，不要调用任何本地工具。");
                temp_prompt_file = Some(pfile);
            } else {
                cmd.arg(&full_prompt);
            }
            cmd.stdin(Stdio::null());
        }
        CliKind::MimoCode => {
            cmd.arg("run")
                .arg("--pure")
                .arg("--thinking")
                .arg("--format")
                .arg("json");
            if !model_arg.is_empty() {
                cmd.arg("--model").arg(model_arg);
            }
            if full_prompt.len() > 80_000 {
                let pfile = sandbox_dir.join(format!("prompt-{}.txt", uuid::Uuid::new_v4()));
                std::fs::write(&pfile, &full_prompt)?;
                cmd.arg("--file")
                    .arg(&pfile)
                    .arg("请严格按照附件中的完整规则与上下文直接输出结果，不要调用任何本地工具。");
                temp_prompt_file = Some(pfile);
            } else {
                cmd.arg(&full_prompt);
            }
            cmd.stdin(Stdio::null());
        }
        CliKind::Claude => {
            cmd.arg("-p")
                .arg("--output-format")
                .arg("stream-json")
                .arg("--verbose");
            if !model_arg.is_empty() {
                cmd.arg("--model").arg(model_arg);
            }
            cmd.stdin(Stdio::piped());
            pipe_prompt_to_stdin = true;
        }
        CliKind::Codex => {
            cmd.arg("exec").arg("--json");
            if !model_arg.is_empty() {
                cmd.arg("--model").arg(model_arg);
            }
            cmd.arg("-");
            cmd.stdin(Stdio::piped());
            pipe_prompt_to_stdin = true;
        }
        CliKind::Gemini => {
            if !model_arg.is_empty() {
                cmd.arg("--model").arg(model_arg);
            }
            cmd.arg("-p").arg(&full_prompt);
            cmd.stdin(Stdio::null());
        }
        CliKind::Generic => {
            cmd.stdin(Stdio::piped());
            pipe_prompt_to_stdin = true;
        }
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| AppError::LlmNetworkError(format!("启动本地 CLI 失败：{e}")))?;

    if pipe_prompt_to_stdin {
        if let Some(mut stdin) = child.stdin.take() {
            let prompt_bytes = full_prompt.into_bytes();
            tokio::spawn(async move {
                let _ = stdin.write_all(&prompt_bytes).await;
                let _ = stdin.shutdown().await;
            });
        }
    }

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| AppError::LlmNetworkError("无法捕获本地 CLI 标准输出".into()))?;
    let stderr = child.stderr.take();
    let stderr_handle = tokio::spawn(async move {
        let mut buf = String::new();
        if let Some(err) = stderr {
            let mut reader = BufReader::new(err);
            let mut line = String::new();
            while reader.read_line(&mut line).await.unwrap_or(0) > 0 {
                if buf.len() < 2048 {
                    buf.push_str(&line);
                }
                line.clear();
            }
        }
        buf
    });

    let mut reader = BufReader::new(stdout);
    let mut line_buf = String::new();
    let mut accumulated = String::new();
    let mut in_think_block = false;
    let mut ttft_ms: Option<u64> = None;
    let mut usage = LlmUsageStats::default();
    let mut cli_reported_error: Option<(Option<u16>, String)> = None;
    let idle_timeout = Duration::from_secs(180);

    loop {
        line_buf.clear();
        let read_res = tokio::select! {
            _ = cancel.cancelled() => {
                let _ = child.kill().await;
                if let Some(pf) = temp_prompt_file {
                    let _ = std::fs::remove_file(pf);
                }
                return Err(AppError::LlmCancelled);
            }
            r = tokio::time::timeout(idle_timeout, reader.read_line(&mut line_buf)) => r,
        };

        match read_res {
            Ok(Ok(0)) => break,
            Ok(Ok(_)) => {
                if let Some(ev) = extract_cli_json_event(&line_buf) {
                    if let Some(err) = ev.error {
                        cli_reported_error = Some((ev.error_status, err));
                    }
                    if let Some(u) = ev.usage {
                        usage.merge_from(&u);
                    }
                    if let Some(reason) = ev.reasoning {
                        if ttft_ms.is_none() {
                            ttft_ms = Some(started.elapsed().as_millis() as u64);
                        }
                        if !in_think_block {
                            accumulated.push_str("<think>");
                            on_delta("<think>", &accumulated);
                            in_think_block = true;
                        }
                        accumulated.push_str(&reason);
                        on_delta(&reason, &accumulated);
                    }
                    if let Some(txt) = ev.text {
                        if ttft_ms.is_none() {
                            ttft_ms = Some(started.elapsed().as_millis() as u64);
                        }
                        if in_think_block {
                            accumulated.push_str("</think>\n");
                            on_delta("</think>\n", &accumulated);
                            in_think_block = false;
                        }
                        accumulated.push_str(&txt);
                        on_delta(&txt, &accumulated);
                    }
                } else {
                    let plain = strip_ansi_codes(&line_buf);
                    if !plain.trim().is_empty() || !accumulated.is_empty() {
                        if ttft_ms.is_none() && !plain.trim().is_empty() {
                            ttft_ms = Some(started.elapsed().as_millis() as u64);
                        }
                        if in_think_block {
                            accumulated.push_str("</think>\n");
                            on_delta("</think>\n", &accumulated);
                            in_think_block = false;
                        }
                        accumulated.push_str(&plain);
                        on_delta(&plain, &accumulated);
                    }
                }
            }
            Ok(Err(e)) => {
                let _ = child.kill().await;
                if let Some(pf) = temp_prompt_file {
                    let _ = std::fs::remove_file(pf);
                }
                return Err(AppError::LlmNetworkError(format!("读取本地 CLI 输出失败：{e}")));
            }
            Err(_) => {
                let _ = child.kill().await;
                if let Some(pf) = temp_prompt_file {
                    let _ = std::fs::remove_file(pf);
                }
                return Err(AppError::LlmNetworkError("等待本地 CLI 响应超时".into()));
            }
        }
    }

    if in_think_block {
        accumulated.push_str("</think>\n");
        on_delta("</think>\n", &accumulated);
    }

    let status = child
        .wait()
        .await
        .map_err(|e| AppError::LlmNetworkError(e.to_string()))?;
    let stderr_text = strip_ansi_codes(&stderr_handle.await.unwrap_or_default());

    if let Some(pf) = temp_prompt_file {
        let _ = std::fs::remove_file(pf);
    }

    if let Some((err_status, err)) = cli_reported_error {
        if crate::llm::adapters::is_context_length_error(&err) {
            return Err(AppError::LlmContextTooLong(err));
        }
        return Err(AppError::LlmHttpError {
            status: err_status.unwrap_or(400),
            detail: err,
        });
    }

    if !status.success() && accumulated.trim().is_empty() {
        let detail = stderr_text.trim();
        if crate::llm::adapters::is_context_length_error(detail) {
            return Err(AppError::LlmContextTooLong(
                detail.chars().take(300).collect(),
            ));
        }
        return Err(AppError::LlmHttpError {
            status: 500,
            detail: if detail.is_empty() {
                format!("本地 CLI 异常退出（退出码：{:?}）", status.code())
            } else {
                format!(
                    "本地 CLI 执行失败：{}",
                    detail.chars().take(300).collect::<String>()
                )
            },
        });
    }

    Ok(StreamCompletionOutcome {
        text: accumulated,
        usage,
        ttft_ms,
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_opencode_and_mimocode_models_output_cleanly() {
        let opencode_out = "opencode-go/deepseek-v4.1-flash\nopencode-go/mimo-v2.6-pro\n";
        assert_eq!(
            parse_cli_models_output(opencode_out),
            vec![
                "opencode-go/deepseek-v4.1-flash".to_string(),
                "opencode-go/mimo-v2.6-pro".to_string(),
            ]
        );

        let mimo_out = "\x1b[32mxiaomi/mimo-v2.6-flash\x1b[0m — window 1.05M, compacts at 944K\nxiaomi-token-plan-cn/mimo-v2.6-pro — window 1.05M, compacts at 944K\n";
        assert_eq!(
            parse_cli_models_output(mimo_out),
            vec![
                "xiaomi/mimo-v2.6-flash".to_string(),
                "xiaomi-token-plan-cn/mimo-v2.6-pro".to_string(),
            ]
        );

        let agy_out = "\r⠋ Fetching available models...\r⠙ Fetching available models...\rgemini-4-neon-high            Gemini Neon (High)\nclaude-sonnet-5-5-medium      Claude Sonnet 5.5 (Medium)\n";
        assert_eq!(
            parse_cli_models_output(agy_out),
            vec![
                "gemini-4-neon-high".to_string(),
                "claude-sonnet-5-5-medium".to_string(),
            ]
        );
    }

    #[test]
    fn extracts_text_reasoning_and_usage_from_cli_json_events() {
        let text_ev = extract_cli_json_event(
            r#"{"type":"text","part":{"type":"text","text":"风起于雾港。"}}"#,
        )
        .unwrap();
        assert_eq!(text_ev.text.as_deref(), Some("风起于雾港。"));

        let think_ev = extract_cli_json_event(
            r#"{"type":"reasoning","part":{"type":"reasoning","text":"先核对人物动机"}}"#,
        )
        .unwrap();
        assert_eq!(think_ev.reasoning.as_deref(), Some("先核对人物动机"));

        let usage_ev = extract_cli_json_event(
            r#"{"type":"step_finish","part":{"tokens":{"input":1200,"output":350,"cache":{"read":800}}}}"#,
        )
        .unwrap();
        let u = usage_ev.usage.unwrap();
        assert_eq!(u.input_tokens, Some(1200));
        assert_eq!(u.output_tokens, Some(350));
        assert_eq!(u.cached_input_tokens, Some(800));

        let err_ev = extract_cli_json_event(
            r#"{"type":"error","error":{"type":"provider.go-limit","message":"OpenCode Go monthly usage limit reached.","response":{"body":"{\"status\":429}"}}}"#,
        )
        .unwrap();
        assert_eq!(
            err_ev.error.as_deref(),
            Some("OpenCode Go monthly usage limit reached.")
        );
        assert_eq!(err_ev.error_status, Some(429));

        let agy_delta = extract_cli_json_event(
            r#"{"event":"step_update","step_update":{"step_type":"agent_response","text_delta":"剑气如霜","usage":{"input_tokens":500,"output_tokens":12,"cache_read_tokens":300,"total_tokens":512}}}"#,
        )
        .unwrap();
        assert_eq!(agy_delta.text.as_deref(), Some("剑气如霜"));
        assert_eq!(agy_delta.usage.as_ref().and_then(|u| u.cached_input_tokens), Some(300));

        let agy_err = extract_cli_json_event(
            r#"{"event":"result","result":{"status":"ERROR","error":"quota exceeded"}}"#,
        )
        .unwrap();
        assert_eq!(agy_err.error.as_deref(), Some("quota exceeded"));
    }
}

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillSafetyReport {
    pub safe: bool,
    pub blocked_reasons: Vec<String>,
}

/// 纯文本写作规则（SKILL.md）静态安全扫描：
/// 严禁安装或执行任何脚本、Hook、工具调用或可执行代码块。
pub fn scan_skill_safety(content: &str) -> SkillSafetyReport {
    let lower = content.to_lowercase();
    let mut blocked = Vec::new();

    let script_fences = ["```bash", "```sh", "```zsh", "```powershell", "```python", "```py", "```js", "```ts"];
    if script_fences.iter().any(|f| lower.contains(f)) {
        blocked.push("executable_code_fence".to_string());
    }

    let dangerous_tokens = [
        "child_process",
        "subprocess",
        "eval(",
        "exec(",
        "mcp_server",
        "function_call",
        "hooks:",
        "tools:",
    ];
    if dangerous_tokens.iter().any(|t| lower.contains(t)) {
        blocked.push("hook_or_tool_declaration".to_string());
    }

    SkillSafetyReport {
        safe: blocked.is_empty(),
        blocked_reasons: blocked,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_pure_prompt_markdown_and_blocks_scripts_or_hooks() {
        let good = scan_skill_safety("避免空泛情绪形容，多写器物细节与动作留白。");
        assert!(good.safe);
        assert!(good.blocked_reasons.is_empty());

        let bad_script = scan_skill_safety("```bash\nrm -rf /\n```");
        assert!(!bad_script.safe);
        assert!(bad_script.blocked_reasons.contains(&"executable_code_fence".to_string()));

        let bad_hook = scan_skill_safety("hooks:\n  on_save: run_script");
        assert!(!bad_hook.safe);
        assert!(bad_hook.blocked_reasons.contains(&"hook_or_tool_declaration".to_string()));
    }
}

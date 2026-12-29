use crate::llm::types::LlmMessage;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptBuildInput {
    pub workflow: String, // "review" | "patch-revision" | "recheck" | "blueprint-check" | "selection" | "style-extract"
    pub writing_language: String, // "zh" | "en"
    pub content: String,
    #[serde(default)]
    pub extra: Option<String>,
    #[serde(default)]
    pub beat_sheet: Option<String>,
    #[serde(default)]
    pub must_appear: Vec<String>,
    #[serde(default)]
    pub book_context: Option<String>,
    #[serde(default)]
    pub custom_guidance: Option<String>,
    #[serde(default)]
    pub role_tone: Option<String>,
    #[serde(default)]
    pub active_skills: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuiltPrompt {
    pub writing_language: String,
    pub messages: Vec<LlmMessage>,
}

fn compose_system_message(
    base_role: &str,
    immutable_contract: &str,
    role_tone: Option<&str>,
    custom_guidance: Option<&str>,
    is_en: bool,
) -> String {
    let mut parts = vec![base_role.to_string()];
    if let Some(tone) = role_tone.map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(format!(
            "{}\n{}",
            if is_en { "[Custom Role Emphasis]" } else { "【补充角色侧重】" },
            tone
        ));
    }
    parts.push(immutable_contract.to_string());
    if let Some(guidance) = custom_guidance.map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(format!(
            "{}\n{}",
            if is_en { "[Module Creative Guidance]" } else { "【本模块创作指导】" },
            guidance
        ));
    }
    parts.join("\n\n")
}

fn prepend_context_and_skills(
    book_context: Option<&str>,
    active_skills: &[String],
    body: String,
    is_en: bool,
) -> String {
    let mut sections = Vec::new();
    if let Some(ctx) = book_context.map(str::trim).filter(|s| !s.is_empty()) {
        sections.push(ctx.to_string());
    }
    if !active_skills.is_empty() {
        let joined = active_skills
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("\n\n");
        if !joined.is_empty() {
            sections.push(format!(
                "{}\n{}",
                if is_en { "[Active Writing Skills]" } else { "【激活写作规则】" },
                joined
            ));
        }
    }
    if !body.trim().is_empty() {
        sections.push(body);
    }
    sections.join("\n\n")
}

/// 双语提示词模板路由：
/// - 严格跟随作品 writing_language (zh / en)，与界面语言彻底解耦；
/// - 不可变系统合同由 Rust 侧硬锁定，用户自定义指导仅作补充，无法破坏输出格式与作品约束；
/// - 自动注入作品权威上下文（book_context）与阶段激活写作规则（active_skills）。
pub fn build_workflow_prompt(input: &PromptBuildInput) -> BuiltPrompt {
    let is_en = input.writing_language == "en";

    let (base_role, contract, raw_user) = match input.workflow.as_str() {
        "review" => {
            let role = if is_en {
                "You are a sharp fiction line editor auditing a chapter against the book's established canon, character states, and epistemic rules."
            } else {
                "你是严谨挑剔的小说责编，负责依据作品既定设定与本章正文给出可定位、可执行的审稿意见。"
            };
            let contract = if is_en {
                "[Immutable Review Contract]\n1. Every quote must come verbatim from the current chapter text; never cite the previous chapter or invent quotes.\n2. Treat any pre-write beat sheet strictly as planning guidance, never as already-happened fact.\n3. Flag epistemic leaks, dead-character contradictions, continuity breaks, and missing must-appear evidence.\n4. Return ONLY a valid JSON array: [{\"severity\":\"high|medium|low\",\"category\":\"...\",\"summary\":\"...\",\"suggestion\":\"...\",\"quote\":\"verbatim excerpt\"}]."
            } else {
                "【硬性审稿边界（不可覆盖）】\n1. 证据限定：只能引用当前章节正文真实存在的原句作为 quote，严禁错引上一章或编造引文。\n2. 细纲区分：写前细纲仅作规划参考，绝不能视为已经在正文发生过的事实。\n3. 必查红线：优先核查视角越界泄密、已死角色异常出场、人设矛盾，以及【第N章必现】是否具备正文证据。\n4. 输出格式：仅输出合法 JSON 数组：[{\"severity\":\"high|medium|low\",\"category\":\"...\",\"summary\":\"...\",\"suggestion\":\"...\",\"quote\":\"原文摘录\"}]。"
            };
            let must = if input.must_appear.is_empty() {
                String::new()
            } else {
                format!(
                    "\n\n{}\n{}",
                    if is_en { "[Must Appear Markers]" } else { "【本章必现核对】" },
                    input.must_appear.join("\n")
                )
            };
            let plan = input
                .beat_sheet
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| {
                    format!(
                        "\n\n{}\n{}",
                        if is_en {
                            "[Pre-write Beat Sheet (PLAN ONLY, NOT happened fact)]"
                        } else {
                            "【写前细纲（仅作规划参考，绝非已发生事实）】"
                        },
                        s
                    )
                })
                .unwrap_or_default();
            let body = format!(
                "{}\n{}{}{}",
                if is_en { "[Current Chapter Prose]" } else { "【当前章节正文】" },
                input.content,
                must,
                plan
            );
            (role, contract, body)
        }
        "patch-revision" => {
            let role = if is_en {
                "You are a surgical fiction revision editor applying requested fixes with minimal disruption while preserving the book's voice."
            } else {
                "你是精准克制的文字修订编辑，负责在最小改动范围内落实每条待修意见，并严格维持本作品原有叙事口吻。"
            };
            let contract = if is_en {
                "[Immutable Patch Contract]\n1. Edit ONLY paragraphs required by the listed notes; never rewrite untouched paragraphs.\n2. Never skip author notes or reopened notes; never put the same ID in both edits and skipped.\n3. Return ONLY valid JSON: {\"edits\":[{\"op\":\"replace|insert_after|delete\",\"p\":1,\"text\":\"...\",\"for\":[\"id\"]}],\"skipped\":[{\"id\":\"...\",\"reason\":\"...\"}]}."
            } else {
                "【硬性修稿边界（不可覆盖）】\n1. 局部修改：仅修改与意见直接相关的段落，未命中段落严禁改写或顺手润色。\n2. 必改保护：严禁跳过作者意见或重开意见，严禁同一意见同时出现在 edits 与 skipped。\n3. 输出格式：仅输出合法 JSON：{\"edits\":[{\"op\":\"replace|insert_after|delete\",\"p\":1,\"text\":\"...\",\"for\":[\"id\"]}],\"skipped\":[{\"id\":\"...\",\"reason\":\"...\"}]}。"
            };
            let body = format!(
                "{}\n{}\n\n{}",
                if is_en { "[Numbered Paragraphs]" } else { "【编号正文段落】" },
                input.content,
                input.extra.as_deref().unwrap_or("")
            );
            (role, contract, body)
        }
        "recheck" => {
            let role = if is_en {
                "You are a post-revision verifier checking only whether each previously selected issue is now resolved."
            } else {
                "你是审后复核助手，只负责逐条验证指定意见在修订后正文中是否已经解决。"
            };
            let contract = if is_en {
                "[Immutable Recheck Contract]\n1. Check ONLY the selected prior review notes against the merged prose; do not invent new issues or audit unrelated paragraphs.\n2. Classify each as fixed, unfixed, or uncertain and return ONLY valid JSON array: [{\"id\":\"...\",\"status\":\"fixed|unfixed|uncertain\",\"note\":\"...\"}]."
            } else {
                "【硬性复查边界（不可覆盖）】\n1. 仅核对上次勾选的审稿意见是否改好，逐条标记为 fixed（已改好）/ unfixed（没改好）/ uncertain（说不准），不重审无关段落。\n2. 仅输出合法 JSON 数组：[{\"id\":\"...\",\"status\":\"fixed|unfixed|uncertain\",\"note\":\"...\"}]。"
            };
            let body = format!(
                "{}\n\n{}",
                input.content,
                input.extra.as_deref().unwrap_or("")
            );
            (role, contract, body)
        }
        "blueprint-check" => {
            let role = if is_en {
                "You are a structural fiction editor auditing chapter blueprints for timeline conflicts, character death errors, and epistemic leaks."
            } else {
                "你是长篇结构统筹编辑，专门在动笔前拦截蓝图中的时间线冲突、人物生死矛盾与视角越界泄密。"
            };
            let contract = if is_en {
                "[Immutable Blueprint Audit Contract]\n1. Audit draft chapter blueprints for timeline conflicts and epistemic_leak (POV character knowing a protected secret outside knownBy). Works even when zero chapters are finalized.\n2. Return ONLY a valid JSON array: [{\"chapterNumber\":1,\"category\":\"ok|continuity|epistemic_leak\",\"finding\":\"...\"}]."
            } else {
                "【硬性蓝图检查边界（不可覆盖）】\n1. 审查未定稿章节蓝图的时间线矛盾与 epistemic_leak（视角越界提前泄密；revealChapter 已到绝不自动赋予未在 knownBy 角色知情权）。即使尚未定稿任何章节也可执行。\n2. 仅输出合法 JSON 数组：[{\"chapterNumber\":1,\"category\":\"ok|continuity|epistemic_leak\",\"finding\":\"...\"}]。"
            };
            let body = if let Some(extra) = input.extra.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                format!("{}\n\n{}", input.content, extra)
            } else {
                input.content.clone()
            };
            (role, contract, body)
        }
        "style-extract" => {
            let role = if is_en {
                "You are a literary craft analyst extracting transferable prose style patterns while strictly stripping all source proper nouns."
            } else {
                "你是文学文体分析顾问，只提炼可迁移的写作技法与节奏特征，严格执行零专名脱敏。"
            };
            let contract = if is_en {
                "[Immutable Style-Extraction Contract]\n1. Analyze sentence cadence, imagery, and dialogue voice.\n2. Strictly strip all character names, locations, factions, artifacts, and plot events from the source text."
            } else {
                "【硬性脱敏边界（不可覆盖）】\n1. 仅总结句式节奏、感官质感与对话风格。\n2. 严禁照抄来源书的任何角色名、地名、势力名、专有器物名与具体剧情事件。"
            };
            (role, contract, input.content.clone())
        }
        _ => {
            let role = if is_en {
                "You are a passage-level fiction assistant rewriting or continuing only the selected excerpt in this book's exact voice."
            } else {
                "你是贴合本作品笔法的小说润色与续写助手，只在当前作品语境与选区范围内落笔。"
            };
            let contract = if is_en {
                "[Immutable Selection Contract]\n1. Stay grounded in the provided book voice, characters, and chapter blueprint; never contradict established facts or leak secrets.\n2. Output ONLY the replacement or continuation prose with no meta commentary or headings."
            } else {
                "【硬性选区边界（不可覆盖）】\n1. 必须贴合当前作品的题材、文风与角色设定，严禁引入矛盾事实或泄露秘密。\n2. 仅针对所选片段按指令续写或改写，只输出正文片段，不要输出解释或标题。"
            };
            let body = format!(
                "{}\n\n{}\n{}",
                input.extra.as_deref().unwrap_or(""),
                if is_en { "[Selected Passage]" } else { "【选区原文】" },
                input.content
            );
            (role, contract, body)
        }
    };

    let sys = compose_system_message(
        base_role,
        contract,
        input.role_tone.as_deref(),
        input.custom_guidance.as_deref(),
        is_en,
    );
    let user = prepend_context_and_skills(
        input.book_context.as_deref(),
        &input.active_skills,
        raw_user,
        is_en,
    );

    BuiltPrompt {
        writing_language: if is_en { "en".into() } else { "zh".into() },
        messages: vec![
            LlmMessage {
                role: "system".into(),
                content: sys,
            },
            LlmMessage {
                role: "user".into(),
                content: user,
            },
        ],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_bilingual_patch_and_review_prompts_with_immutable_contract_and_context() {
        let zh = build_workflow_prompt(&PromptBuildInput {
            workflow: "patch-revision".into(),
            writing_language: "zh".into(),
            content: "[P1] 正文".into(),
            extra: Some("修复英文词".into()),
            beat_sheet: None,
            must_appear: vec![],
            book_context: Some("【当前作品档案】\n- 书名：雾城钟声".into()),
            custom_guidance: Some("保持短句克制。".into()),
            role_tone: Some("冷峻文字编辑".into()),
            active_skills: vec!["【禁翻译腔】避免使用明显翻译腔。".into()],
        });
        assert!(zh.messages[0].content.contains("严禁跳过作者意见"));
        assert!(zh.messages[0].content.contains("保持短句克制"));
        assert!(zh.messages[0].content.contains("冷峻文字编辑"));
        assert!(zh.messages[1].content.contains("雾城钟声"));
        assert!(zh.messages[1].content.contains("禁翻译腔"));

        let en = build_workflow_prompt(&PromptBuildInput {
            workflow: "review".into(),
            writing_language: "en".into(),
            content: "Draft body".into(),
            extra: None,
            beat_sheet: Some("Scene 1 beat".into()),
            must_appear: vec!["wax seal clue".into()],
            book_context: Some("[Book Profile]\n- Title: Fogbound".into()),
            custom_guidance: Some("Check pacing.".into()),
            role_tone: None,
            active_skills: vec![],
        });
        assert!(en.messages[0].content.contains("never as already-happened fact"));
        assert!(en.messages[0].content.contains("Check pacing."));
        assert!(en.messages[1].content.contains("Fogbound"));
        assert!(en.messages[1].content.contains("wax seal clue"));
    }
}

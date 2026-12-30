use crate::domain::secrets::{
    extract_must_appear_markers, filter_threads_for_draft, partition_story_secrets,
    PlotThreadInput, StorySecret,
};
use crate::llm::types::LlmMessage;
use crate::retrieval::search::{search_knowledge_lanes, KnowledgeDocInput, LaneSearchResult};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashSet;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextDiagnosticItem {
    pub label: String,
    pub detail: String,
    pub tokens_estimate: usize,
    pub lane: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssembledContext {
    pub writing_language: String,
    pub messages: Vec<LlmMessage>,
    pub diagnostics: Vec<ContextDiagnosticItem>,
    pub knowledge_use_summary: String,
}

#[derive(Debug, Clone, Default)]
pub struct ChapterPromptOverrides<'a> {
    pub custom_guidance: Option<&'a str>,
    pub role_tone: Option<&'a str>,
    pub creative_strategy: Option<&'a str>,
}

fn estimate_tokens(text: &str) -> usize {
    if text.trim().is_empty() {
        return 0;
    }
    let chars = text.chars().filter(|c| !c.is_whitespace()).count();
    ((chars as f64) * 0.9).ceil() as usize + 12
}

fn take_chars_head(s: &str, max_chars: usize) -> String {
    let trimmed = s.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    let head: String = trimmed.chars().take(max_chars).collect();
    format!("{head}…")
}

fn take_chars_tail(s: &str, max_chars: usize) -> String {
    let trimmed = s.trim();
    let total = trimmed.chars().count();
    if total <= max_chars {
        return trimmed.to_string();
    }
    let tail: String = trimmed.chars().skip(total - max_chars).collect();
    format!("…{tail}")
}

fn str_field<'a>(obj: Option<&'a Value>, key: &str) -> &'a str {
    obj.and_then(|v| v.get(key))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("")
}

fn i64_field(obj: Option<&Value>, key: &str) -> Option<i64> {
    obj.and_then(|v| v.get(key)).and_then(|v| v.as_i64())
}

fn strategy_guidance(strategy: Option<&str>, is_en: bool) -> &'static str {
    match strategy.unwrap_or("") {
        "literary" => {
            if is_en {
                "Prioritize literary imagery, psychological subtlety, and restrained pacing."
            } else {
                "创作策略偏向文学质感：注重意象营造、心理幽微与克制留白。"
            }
        }
        "fast-paced" => {
            if is_en {
                "Prioritize brisk pacing, strong scene momentum, and crisp conflict escalation."
            } else {
                "创作策略偏向强节奏推进：减少拖沓铺垫，紧凑推进冲突与反转。"
            }
        }
        "suspense-tight" => {
            if is_en {
                "Maintain tight suspense: plant verifiable physical clues and withhold premature answers."
            } else {
                "创作策略偏向严密悬疑：用可验证的细节线索维持张力，严控信息释放节奏。"
            }
        }
        "balanced" => {
            if is_en {
                "Balance character depth, atmosphere, and plot propulsion."
            } else {
                "创作策略偏向均衡叙事：兼顾人物刻画、场景氛围与剧情推进。"
            }
        }
        _ => "",
    }
}

fn build_book_profile_section(book: &Value, is_en: bool) -> (String, bool) {
    let setup = book.get("setup");
    let title = str_field(Some(book), "title");
    let subtitle = str_field(Some(book), "subtitle");
    let genre = str_field(setup, "genre");
    let audience = str_field(setup, "audience");
    let logline = str_field(setup, "logline");
    let style_notes = str_field(setup, "styleNotes");
    let target_chapters = i64_field(setup, "targetChapters").unwrap_or(0);
    let words_per_chapter = i64_field(setup, "wordsPerChapter").unwrap_or(3000);

    let mut lines = vec![if is_en {
        "[Book Profile]".to_string()
    } else {
        "【当前作品档案】".to_string()
    }];

    if !title.is_empty() {
        let full_title = if subtitle.is_empty() {
            title.to_string()
        } else {
            format!("{title} — {subtitle}")
        };
        lines.push(format!(
            "- {}：{}",
            if is_en { "Title" } else { "书名" },
            full_title
        ));
    }
    if !genre.is_empty() {
        lines.push(format!(
            "- {}：{}",
            if is_en { "Genre" } else { "题材" },
            genre
        ));
    }
    if !audience.is_empty() {
        lines.push(format!(
            "- {}：{}",
            if is_en { "Target Audience" } else { "目标读者" },
            audience
        ));
    }
    if !logline.is_empty() {
        lines.push(format!(
            "- {}：{}",
            if is_en { "Logline" } else { "一句话梗概" },
            logline
        ));
    }
    if !style_notes.is_empty() {
        lines.push(format!(
            "- {}：{}",
            if is_en { "Style & Voice Rules" } else { "文风与叙事要求" },
            style_notes
        ));
    }
    if words_per_chapter > 0 {
        lines.push(format!(
            "- {}：{}{}",
            if is_en {
                "Target Chapter Length"
            } else {
                "单章目标篇幅"
            },
            if is_en {
                format!("~{words_per_chapter} words")
            } else {
                format!("约 {words_per_chapter} 字")
            },
            if target_chapters > 0 {
                if is_en {
                    format!(" (planned {target_chapters} chapters)")
                } else {
                    format!("（全书规划 {target_chapters} 章）")
                }
            } else {
                String::new()
            }
        ));
    }

    let has_core_premise = !logline.is_empty();
    if lines.len() <= 1 {
        (String::new(), has_core_premise)
    } else {
        (lines.join("\n"), has_core_premise)
    }
}

fn build_architecture_section(book: &Value, is_en: bool) -> (String, bool) {
    let arch = book.get("architecture");
    let premise = str_field(arch, "premise");
    let worldview = str_field(arch, "worldview");
    let outline = str_field(arch, "outline");

    let mut lines = vec![if is_en {
        "[Story Architecture]".to_string()
    } else {
        "【故事架构】".to_string()
    }];
    if !premise.is_empty() {
        lines.push(format!(
            "- {}：{}",
            if is_en { "Core Premise" } else { "故事前提" },
            take_chars_head(premise, 500)
        ));
    }
    if !worldview.is_empty() {
        lines.push(format!(
            "- {}：{}",
            if is_en { "Worldbuilding" } else { "世界观设定" },
            take_chars_head(worldview, 900)
        ));
    }
    if !outline.is_empty() {
        lines.push(format!(
            "- {}：{}",
            if is_en { "Story Outline" } else { "整体大纲" },
            take_chars_head(outline, 1000)
        ));
    }

    let has_arch = lines.len() > 1;
    if has_arch {
        (lines.join("\n"), true)
    } else {
        (String::new(), false)
    }
}

fn build_characters_section(
    book: &Value,
    bp: Option<&Value>,
    chapter_number: i64,
    is_en: bool,
) -> (String, usize) {
    let chars = match book.get("characters").and_then(|v| v.as_array()) {
        Some(arr) if !arr.is_empty() => arr,
        _ => return (String::new(), 0),
    };

    let mut featured_ids: HashSet<String> = HashSet::new();
    if let Some(pov) = bp.and_then(|b| b.get("povCharacterId")).and_then(|v| v.as_str()) {
        if !pov.trim().is_empty() {
            featured_ids.insert(pov.trim().to_string());
        }
    }
    if let Some(arr) = bp.and_then(|b| b.get("characterIds")).and_then(|v| v.as_array()) {
        for id in arr.iter().filter_map(|v| v.as_str()) {
            if !id.trim().is_empty() {
                featured_ids.insert(id.trim().to_string());
            }
        }
    }

    let mut indexed: Vec<(usize, &Value)> = chars.iter().enumerate().collect();
    indexed.sort_by_key(|(idx, c)| {
        let id = c.get("id").and_then(|v| v.as_str()).unwrap_or("");
        let is_featured = featured_ids.contains(id);
        let role = c.get("role").and_then(|v| v.as_str()).unwrap_or("");
        let role_rank = match role {
            "主角" => 0,
            "核心配角" | "反派" => 1,
            _ => 2,
        };
        (if is_featured { 0 } else { 1 }, role_rank, *idx)
    });

    let picked: Vec<&Value> = indexed.into_iter().take(12).map(|(_, c)| c).collect();
    let mut lines = vec![if is_en {
        "[Cast Profiles & Continuity States]".to_string()
    } else {
        "【角色档案与当前状态（严禁违背生死与人设）】".to_string()
    }];

    let pov_id = bp
        .and_then(|b| b.get("povCharacterId"))
        .and_then(|v| v.as_str())
        .unwrap_or("");

    for c in &picked {
        let id = str_field(Some(c), "id");
        let name = str_field(Some(c), "name");
        if name.is_empty() {
            continue;
        }
        let role = str_field(Some(c), "role");
        let alive = c.get("alive").and_then(|v| v.as_bool()).unwrap_or(true);
        let death_ch = i64_field(Some(c), "deathChapter");
        let death_reason = str_field(Some(c), "deathReason");
        let summary = str_field(Some(c), "summary");
        let traits = str_field(Some(c), "traits");
        let background = str_field(Some(c), "background");
        let aliases: Vec<&str> = c
            .get("aliases")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default();

        let status_label = if !alive {
            if is_en {
                format!(
                    "DEAD{}{}",
                    death_ch.map(|n| format!(" Ch{n}")).unwrap_or_default(),
                    if death_reason.is_empty() {
                        String::new()
                    } else {
                        format!(": {death_reason}")
                    }
                )
            } else {
                format!(
                    "已死亡{}{}",
                    death_ch.map(|n| format!("·第{n}章")).unwrap_or_default(),
                    if death_reason.is_empty() {
                        String::new()
                    } else {
                        format!("：{death_reason}")
                    }
                )
            }
        } else if is_en {
            "Alive".to_string()
        } else {
            "存活".to_string()
        };

        let mut parts = Vec::new();
        let pov_tag = if !pov_id.is_empty() && id == pov_id {
            if is_en { "[POV] " } else { "[本章POV] " }
        } else {
            ""
        };
        let alias_tag = if aliases.is_empty() {
            String::new()
        } else if is_en {
            format!(" aka {}", aliases.join("/"))
        } else {
            format!("（别名：{}）", aliases.join("/"))
        };
        parts.push(format!("{pov_tag}{name}{alias_tag}（{role}｜{status_label}）"));

        if !summary.is_empty() {
            parts.push(take_chars_head(summary, 140));
        }
        if !traits.is_empty() {
            parts.push(format!(
                "{}：{}",
                if is_en { "Traits" } else { "性格特质" },
                take_chars_head(traits, 100)
            ));
        }
        if !background.is_empty() {
            parts.push(format!(
                "{}：{}",
                if is_en { "Background" } else { "背景" },
                take_chars_head(background, 120)
            ));
        }

        // 截至本章的最新时间线状态
        if let Some(timeline) = c.get("timeline").and_then(|v| v.as_array()) {
            let latest = timeline
                .iter()
                .filter(|t| {
                    i64_field(Some(t), "effectiveChapter")
                        .map(|n| n <= chapter_number)
                        .unwrap_or(false)
                })
                .max_by_key(|t| i64_field(Some(t), "effectiveChapter").unwrap_or(0));
            if let Some(t) = latest {
                let loc = str_field(Some(t), "location");
                let phy = str_field(Some(t), "physicalState");
                let men = str_field(Some(t), "mentalState");
                let t_sum = str_field(Some(t), "summary");
                let ch = i64_field(Some(t), "effectiveChapter").unwrap_or(0);
                let mut state_bits = Vec::new();
                if !loc.is_empty() {
                    state_bits.push(format!("{}={}", if is_en { "loc" } else { "地点" }, loc));
                }
                if !phy.is_empty() {
                    state_bits.push(format!("{}={}", if is_en { "body" } else { "身体" }, phy));
                }
                if !men.is_empty() {
                    state_bits.push(format!("{}={}", if is_en { "mind" } else { "心理" }, men));
                }
                if !t_sum.is_empty() {
                    state_bits.push(take_chars_head(t_sum, 80));
                }
                if !state_bits.is_empty() {
                    parts.push(format!("Ch{ch}状态：{}", state_bits.join(" / ")));
                }
            }
        }

        lines.push(format!("- {}", parts.join("｜")));
    }

    let count = lines.len().saturating_sub(1);
    if count == 0 {
        (String::new(), 0)
    } else {
        (lines.join("\n"), count)
    }
}

fn build_blueprint_section(book: &Value, bp: Option<&Value>, chapter_number: i64, is_en: bool) -> String {
    let Some(b) = bp else {
        return String::new();
    };
    let title = str_field(Some(b), "title");
    let goal = str_field(Some(b), "goal");
    let conflict = str_field(Some(b), "conflict");
    let turning = str_field(Some(b), "turningPoint");
    let hook = str_field(Some(b), "hook");
    let start_state = str_field(Some(b), "startState");
    let end_state = str_field(Some(b), "endState");
    let inherited_hook = str_field(Some(b), "inheritedHook");
    let reader_payoff = str_field(Some(b), "readerPayoff");
    let must_avoid = str_field(Some(b), "mustAvoid");
    let notes = str_field(Some(b), "notes");
    let pov_id = str_field(Some(b), "povCharacterId");
    let pov_name = if !pov_id.is_empty() {
        book.get("characters")
            .and_then(|v| v.as_array())
            .and_then(|arr| {
                arr.iter().find(|c| str_field(Some(c), "id") == pov_id)
            })
            .map(|c| str_field(Some(c), "name"))
            .filter(|s| !s.is_empty())
            .unwrap_or(pov_id)
    } else {
        ""
    };

    let mut lines = vec![if is_en {
        format!("[Chapter {chapter_number} Blueprint]")
    } else {
        format!("【第 {chapter_number} 章蓝图（本章必须严格落实）】")
    }];
    if !title.is_empty() {
        lines.push(format!("- {}：{}", if is_en { "Title" } else { "章名" }, title));
    }
    if !pov_name.is_empty() {
        lines.push(format!("- {}：{}", if is_en { "POV Character" } else { "本章视角角色" }, pov_name));
    }
    if !goal.is_empty() {
        lines.push(format!("- {}：{}", if is_en { "Chapter Goal" } else { "本章目标" }, goal));
    }
    if !conflict.is_empty() {
        lines.push(format!("- {}：{}", if is_en { "Core Conflict" } else { "核心冲突" }, conflict));
    }
    if !turning.is_empty() {
        lines.push(format!("- {}：{}", if is_en { "Turning Point" } else { "关键转折" }, turning));
    }
    if !hook.is_empty() {
        lines.push(format!("- {}：{}", if is_en { "Ending Hook" } else { "章末钩子" }, hook));
    }
    if !inherited_hook.is_empty() {
        lines.push(format!(
            "- {}：{}",
            if is_en { "Inherited Hook To Address" } else { "承接上章钩子（优先兑现）" },
            inherited_hook
        ));
    }
    if !reader_payoff.is_empty() {
        lines.push(format!(
            "- {}：{}",
            if is_en { "Reader Payoff & Net Change" } else { "本章读者回报与实质净变化" },
            reader_payoff
        ));
    }
    if !start_state.is_empty() {
        lines.push(format!("- {}：{}", if is_en { "Opening State" } else { "起始状态" }, start_state));
    }
    if !end_state.is_empty() {
        lines.push(format!("- {}：{}", if is_en { "Ending State" } else { "结束状态" }, end_state));
    }
    if !must_avoid.is_empty() {
        lines.push(format!("- {}：{}", if is_en { "Must Avoid" } else { "本章禁区" }, must_avoid));
    }
    if !notes.is_empty() {
        lines.push(format!("- {}：{}", if is_en { "Author Blueprint Notes" } else { "蓝图备注" }, notes));
    }

    if lines.len() <= 1 {
        String::new()
    } else {
        lines.join("\n")
    }
}

fn build_continuity_sections(
    book: &Value,
    chapter_number: i64,
    is_en: bool,
) -> (String, String, String) {
    let chapters = match book.get("chapters").and_then(|v| v.as_array()) {
        Some(arr) => arr,
        None => return (String::new(), String::new(), String::new()),
    };

    // 1. 上一章（优先 chapter_number - 1，否则取小于当前章号的最近一章有内容的章节）
    let prev_ch = chapters
        .iter()
        .find(|c| i64_field(Some(c), "chapterNumber") == Some(chapter_number - 1))
        .or_else(|| {
            chapters
                .iter()
                .filter(|c| {
                    i64_field(Some(c), "chapterNumber")
                        .map(|n| n < chapter_number)
                        .unwrap_or(false)
                        && (!str_field(Some(c), "content").is_empty()
                            || !str_field(Some(c), "summary").is_empty())
                })
                .max_by_key(|c| i64_field(Some(c), "chapterNumber").unwrap_or(0))
        });

    let prev_section = if let Some(prev) = prev_ch {
        let prev_num = i64_field(Some(prev), "chapterNumber").unwrap_or(chapter_number - 1);
        let prev_title = str_field(Some(prev), "title");
        let prev_summary = str_field(Some(prev), "summary");
        let prev_content = str_field(Some(prev), "content");
        let mut lines = vec![if is_en {
            format!("[Previous Chapter Continuity (Ch {prev_num} {prev_title})]")
        } else {
            format!("【前章衔接（第 {prev_num} 章 {prev_title}）】")
        }];
        if !prev_summary.is_empty() {
            lines.push(format!(
                "- {}：{}",
                if is_en { "Summary" } else { "前章摘要" },
                take_chars_head(prev_summary, 350)
            ));
        }
        if !prev_content.is_empty() {
            lines.push(format!(
                "- {}：\n{}",
                if is_en {
                    "Ending Excerpt"
                } else {
                    "前章结尾片段（请自然承接）"
                },
                take_chars_tail(prev_content, 650)
            ));
        }
        if lines.len() > 1 {
            lines.join("\n")
        } else {
            String::new()
        }
    } else {
        String::new()
    };

    // 2. 当前章节的写前细纲 & 已有草稿末尾（续写模式）
    let curr_ch = chapters
        .iter()
        .find(|c| i64_field(Some(c), "chapterNumber") == Some(chapter_number));

    let beat_section = curr_ch
        .map(|c| str_field(Some(c), "beatSheet"))
        .filter(|s| !s.is_empty())
        .map(|bs| {
            format!(
                "{}\n{}",
                if is_en {
                    "[Pre-write Beat Sheet (Scene Plan)]"
                } else {
                    "【本章写前细纲（按此场景节拍展开）】"
                },
                bs
            )
        })
        .unwrap_or_default();

    let existing_draft_section = curr_ch
        .map(|c| str_field(Some(c), "content"))
        .filter(|s| !s.is_empty())
        .map(|content| {
            format!(
                "{}\n{}",
                if is_en {
                    "[Existing Draft Tail — Continue Seamlessly Without Repeating]"
                } else {
                    "【本章已有草稿末尾（请紧接此处继续写，严禁重复前文）】"
                },
                take_chars_tail(content, 800)
            )
        })
        .unwrap_or_default();

    (prev_section, beat_section, existing_draft_section)
}

fn anti_ai_rule_text(id: &str, is_en: bool) -> Option<&'static str> {
    match id {
        "no-empty-emotion" => Some(if is_en {
            "Externalize emotions through physical beats and sensory details instead of abstract emotional summaries."
        } else {
            "禁止空泛情绪直说，改用微动作、停顿与感官细节外显情绪。"
        }),
        "no-ending-summary" => Some(if is_en {
            "Do not end paragraphs or chapters with preachiness or thematic summary clichés."
        } else {
            "禁止段尾或章尾强行拔高升华、说教或做宿命总结。"
        }),
        "no-exposition-dialogue" => Some(if is_en {
            "Never use dialogue as an info-dump for lore both speakers already know."
        } else {
            "禁止台词替作者解释背景设定，人物只说当下立场该说的话。"
        }),
        "no-cliche-phrases" => Some(if is_en {
            "Suppress overused AI clichés and favor plain, exact verbs."
        } else {
            "刻意压制“空气仿佛凝固”“嘴角勾起弧度”“不禁”“一时间”等高频模板词。"
        }),
        "vary-sentence-rhythm" => Some(if is_en {
            "Vary sentence length and paragraph cadence; break mechanical triads."
        } else {
            "打破工整排比与均匀三段式，长短句随张力自然错落。"
        }),
        "show-subtext" => Some(if is_en {
            "Preserve subtext in tense exchanges; let characters withhold or deflect."
        } else {
            "重要对话保留潜台词与欲言又止，不把动机一次性说透。"
        }),
        "sensory-grounding" => Some(if is_en {
            "Ground scenes in concrete light, sound, temperature, and physical props."
        } else {
            "场景落回具象光线、声响、材质与器物，避免真空纯对话。"
        }),
        "preserve-period-voice" => Some(if is_en {
            "Maintain period- and genre-appropriate diction; avoid anachronistic slang or essay transitions."
        } else {
            "贴合时代与题材语感，避开违和的现代网感词或“与此同时/值得注意的是”等公文腔。"
        }),
        _ => None,
    }
}

fn build_anti_ai_section(book: &Value, is_en: bool) -> String {
    let setup = book.get("setup");
    let default_ids = [
        "no-empty-emotion",
        "no-ending-summary",
        "no-exposition-dialogue",
        "no-cliche-phrases",
    ];
    let ids: Vec<&str> = match setup.and_then(|s| s.get("antiAiRuleIds")).and_then(|v| v.as_array()) {
        Some(arr) => arr.iter().filter_map(|v| v.as_str()).collect(),
        None => default_ids.to_vec(),
    };
    let mut lines = Vec::new();
    for (idx, id) in ids.iter().enumerate() {
        if let Some(txt) = anti_ai_rule_text(id, is_en) {
            lines.push(format!("{}. {txt}", idx + 1));
        }
    }
    if lines.is_empty() {
        return String::new();
    }
    format!(
        "{}\n{}",
        if is_en {
            "[Expression & Anti-AI Voice Constraints]"
        } else {
            "【去 AI 味表达约束（仅作用于文字表达，不改变剧情结构）】"
        },
        lines.join("\n")
    )
}

fn build_steering_directives_section(book: &Value, is_en: bool) -> String {
    let Some(arr) = book
        .get("setup")
        .and_then(|s| s.get("steeringDirectives"))
        .and_then(|v| v.as_array())
    else {
        return String::new();
    };
    let active: Vec<String> = arr
        .iter()
        .filter(|item| item.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false))
        .filter_map(|item| item.get("text").and_then(|v| v.as_str()))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| format!("- {s}"))
        .collect();
    if active.is_empty() {
        return String::new();
    }
    format!(
        "{}\n{}",
        if is_en {
            "[Author Persistent Steering Directives — High Priority]"
        } else {
            "【作者长期写作叮嘱（高优先级，每章必须遵守）】"
        },
        active.join("\n")
    )
}

fn build_fact_ledger_section(book: &Value, chapter_number: i64, is_en: bool) -> String {
    let Some(arr) = book.get("factLedger").and_then(|v| v.as_array()) else {
        return String::new();
    };
    let mut lines = Vec::new();
    for item in arr {
        let confirmed = item.get("confirmed").and_then(|v| v.as_bool()).unwrap_or(false);
        let ch = item.get("chapterNumber").and_then(|v| v.as_i64()).unwrap_or(i64::MAX);
        if !confirmed || ch >= chapter_number {
            continue;
        }
        let cat = str_field(Some(item), "category");
        let text = str_field(Some(item), "text");
        if text.is_empty() {
            continue;
        }
        // state_changed 仅取最近 15 章，completed / revealed 全量保留
        if cat == "state_changed" && chapter_number - ch > 15 {
            continue;
        }
        lines.push(format!(
            "- {} {}",
            if is_en {
                format!("[Ch {ch}]")
            } else {
                format!("第 {ch} 章已确认：")
            },
            text
        ));
    }
    if lines.is_empty() {
        return String::new();
    }
    format!(
        "{}\n{}",
        if is_en {
            "[Confirmed Irreversible Facts — Do NOT Re-trigger or Contradict]"
        } else {
            "【已发生不可逆事实账本（严禁重复触发、重新追求或违背）】"
        },
        lines.join("\n")
    )
}

fn build_wiki_sections(
    book: &Value,
    chapter_number: i64,
    query_seed: &str,
    is_en: bool,
) -> (String, String, usize, usize) {
    let Some(entries) = book
        .get("wiki")
        .and_then(|w| w.get("entries"))
        .and_then(|v| v.as_array())
    else {
        return (String::new(), String::new(), 0, 0);
    };

    // 仅载入作者已确认且满足防剧透边界（asOfChapter <= chapter_number）的百科词条
    let visible: Vec<&Value> = entries
        .iter()
        .filter(|e| {
            let confirmed = e.get("confirmed").and_then(|v| v.as_bool()).unwrap_or(false);
            if !confirmed {
                return false;
            }
            if let Some(as_of) = e.get("asOfChapter").and_then(|v| v.as_i64()) {
                if as_of > chapter_number {
                    return false;
                }
            }
            !str_field(Some(e), "title").is_empty()
        })
        .collect();

    if visible.is_empty() {
        return (String::new(), String::new(), 0, 0);
    }

    let mut index_lines = vec![if is_en {
        format!("[Book Lore Wiki Index ({} entries)]", visible.len())
    } else {
        format!("【设定百科总目录（共 {} 条已确认词条）】", visible.len())
    }];
    for e in &visible {
        let title = str_field(Some(e), "title");
        let summary = str_field(Some(e), "summary");
        let cat = match str_field(Some(e), "category") {
            "location" => if is_en { "Location" } else { "地点" },
            "faction" => if is_en { "Faction" } else { "势力" },
            "rule" => if is_en { "Rule" } else { "规则" },
            "history" => if is_en { "History" } else { "历史" },
            "concept" => if is_en { "Concept" } else { "概念" },
            _ => if is_en { "Lore" } else { "设定" },
        };
        index_lines.push(format!("- [{cat}] {title}：{}", take_chars_head(summary, 70)));
    }
    let index_section = index_lines.join("\n");

    // 按当前章种子词挑选最相关的 ≤ 4 条百科正文展开
    let q_low = query_seed.to_lowercase();
    let q_chars: Vec<char> = q_low.chars().collect();
    let mut q_bigrams: Vec<String> = Vec::new();
    for w in q_chars.windows(2) {
        let bi: String = w.iter().collect();
        if !bi.trim().is_empty() && !q_bigrams.contains(&bi) {
            q_bigrams.push(bi);
        }
    }

    let mut scored: Vec<(usize, &Value)> = visible
        .iter()
        .map(|e| {
            let title_low = str_field(Some(e), "title").to_lowercase();
            let body_low = format!(
                "{}\n{}",
                str_field(Some(e), "summary").to_lowercase(),
                str_field(Some(e), "content").to_lowercase()
            );
            let mut score = 0usize;
            if title_low.chars().count() >= 2 && q_low.contains(&title_low) {
                score += 60;
            }
            if let Some(aliases) = e.get("aliases").and_then(|v| v.as_array()) {
                for al in aliases.iter().filter_map(|v| v.as_str()) {
                    let al_low = al.trim().to_lowercase();
                    if al_low.chars().count() >= 2 && q_low.contains(&al_low) {
                        score += 45;
                    }
                }
            }
            for bi in &q_bigrams {
                if title_low.contains(bi) {
                    score += 8;
                } else if body_low.contains(bi) {
                    score += 2;
                }
            }
            (score, *e)
        })
        .filter(|(sc, _)| *sc > 0)
        .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0));

    let picked: Vec<&Value> = scored.into_iter().take(4).map(|(_, e)| e).collect();
    let expanded_count = picked.len();
    let expanded_section = if picked.is_empty() {
        String::new()
    } else {
        let mut lines = vec![if is_en {
            "[Expanded Lore Wiki Pages For This Chapter]".to_string()
        } else {
            "【本章相关设定百科全文】".to_string()
        }];
        for e in &picked {
            let title = str_field(Some(e), "title");
            let content = take_chars_head(str_field(Some(e), "content"), 600);
            lines.push(format!("### {title}\n{content}"));
        }
        lines.join("\n\n")
    };

    (index_section, expanded_section, visible.len(), expanded_count)
}

fn build_key_items_section(
    book: &Value,
    chapter_number: i64,
    pov_char_id: Option<&str>,
    is_en: bool,
) -> String {
    let Some(arr) = book.get("keyItems").and_then(|v| v.as_array()) else {
        return String::new();
    };
    let mut lines = Vec::new();
    for item in arr {
        let intro = item
            .get("introducedChapter")
            .and_then(|v| v.as_i64())
            .unwrap_or(i64::MAX);
        if intro > chapter_number {
            continue;
        }
        let name = str_field(Some(item), "name");
        if name.is_empty() {
            continue;
        }
        let kind = str_field(Some(item), "kind");
        let status = str_field(Some(item), "status");
        let holder_id = str_field(Some(item), "holderCharacterId");
        let holder_name = str_field(Some(item), "holderName");
        let summary = str_field(Some(item), "summary");

        // 反派暗手/隐藏底牌遵循视角隔离：当前 POV 不持有且不在 knownBy 列表时标记为不可知
        let pov_knows = if kind != "secret_card" && status != "hidden" {
            true
        } else if let Some(pov) = pov_char_id {
            holder_id == pov
                || item
                    .get("knownByCharacterIds")
                    .and_then(|v| v.as_array())
                    .map(|a| a.iter().any(|x| x.as_str() == Some(pov)))
                    .unwrap_or(false)
        } else {
            false
        };

        if !pov_knows {
            continue;
        }
        let status_label = match status {
            "held" => if is_en { "held" } else { "持有中" },
            "hidden" => if is_en { "hidden" } else { "隐藏中" },
            "transferred" => if is_en { "transferred" } else { "已转交" },
            "lost" => if is_en { "lost" } else { "已遗失" },
            "consumed" => if is_en { "consumed" } else { "已消耗" },
            _ => status,
        };
        let holder_part = if holder_name.is_empty() {
            String::new()
        } else {
            format!("｜{}：{}", if is_en { "Holder" } else { "持有人" }, holder_name)
        };
        lines.push(format!(
            "- {name}（{status_label}{holder_part}）{}",
            if summary.is_empty() {
                String::new()
            } else {
                format!("：{}", take_chars_head(summary, 120))
            }
        ));
    }
    if lines.is_empty() {
        return String::new();
    }
    format!(
        "{}\n{}",
        if is_en {
            "[Key Items & Resources — Respect Possession & Consumption Boundaries]"
        } else {
            "【关键器物与资源状态（严禁凭空掏出或违背持有人与消耗状态）】"
        },
        lines.join("\n")
    )
}

/// 按章组装提示词与透明诊断：
/// - 提示词模板语言跟随作品 writingLanguage (zh / en)，与界面语言彻底解耦；
/// - 强制注入作品档案、故事架构、角色生死/时间线、本章蓝图、视角秘密边界、活跃伏笔与前章衔接；
/// - 创作资料道单独成段，置于定稿章节道之前；
/// - 严格执行 StorySecret 视角隔离与远期线索意图剥离；
/// - 不可变起草合同始终由系统锁定，自定义指导只能追加不能破坏作品绑定边界。
/// 构造当前章节的知识库检索种子词（供同步词法与异步混合语义 RAG 共用）。
pub fn build_knowledge_query_seed(book: &Value, chapter_number: i64) -> String {
    let setup = book.get("setup");
    let bp = book
        .get("blueprints")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .find(|b| b.get("chapterNumber").and_then(|n| n.as_i64()) == Some(chapter_number))
        });
    format!(
        "{} {} {} {} {} {}",
        str_field(Some(book), "title"),
        str_field(setup, "logline"),
        bp.and_then(|b| b.get("title")).and_then(|v| v.as_str()).unwrap_or(""),
        bp.and_then(|b| b.get("goal")).and_then(|v| v.as_str()).unwrap_or(""),
        bp.and_then(|b| b.get("conflict")).and_then(|v| v.as_str()).unwrap_or(""),
        bp.and_then(|b| b.get("turningPoint")).and_then(|v| v.as_str()).unwrap_or(""),
    )
    .trim()
    .to_string()
}

#[allow(dead_code)]
pub fn assemble_chapter_context_with_overrides(
    book: &Value,
    chapter_number: i64,
    author_note: &str,
    active_skills: &[String],
    overrides: &ChapterPromptOverrides<'_>,
) -> AssembledContext {
    assemble_chapter_context_with_hits(
        book,
        chapter_number,
        author_note,
        active_skills,
        overrides,
        None,
    )
}

pub fn assemble_chapter_context_with_hits(
    book: &Value,
    chapter_number: i64,
    author_note: &str,
    active_skills: &[String],
    overrides: &ChapterPromptOverrides<'_>,
    precomputed_hits: Option<LaneSearchResult>,
) -> AssembledContext {
    let setup = book.get("setup");
    let writing_lang = setup
        .and_then(|s| s.get("writingLanguage"))
        .and_then(|v| v.as_str())
        .unwrap_or("zh");
    let is_en = writing_lang == "en";

    let blueprints = book
        .get("blueprints")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let bp = blueprints
        .iter()
        .find(|b| b.get("chapterNumber").and_then(|v| v.as_i64()) == Some(chapter_number));
    let pov_char_id = bp
        .and_then(|b| b.get("povCharacterId"))
        .and_then(|v| v.as_str());

    // 1. 作品档案与架构
    let (profile_section, has_logline) = build_book_profile_section(book, is_en);
    let (arch_section, has_arch) = build_architecture_section(book, is_en);

    // 2. 角色档案与生死/时间线
    let (characters_section, char_count) = build_characters_section(book, bp, chapter_number, is_en);

    // 3. 故事秘密视角守卫
    let secrets: Vec<StorySecret> = book
        .get("storySecrets")
        .and_then(|v| serde_json::from_value(v.clone()).ok())
        .unwrap_or_default();
    let secret_part = partition_story_secrets(&secrets, chapter_number, pov_char_id);
    let secret_section = if !secret_part.known_facts.is_empty()
        || !secret_part.protected_secrets.is_empty()
    {
        let mut lines = vec![if is_en {
            "[Epistemic Secret Boundaries — Strictly Enforced]".to_string()
        } else {
            "【视角秘密守卫（严格遵守，绝不可越界泄密）】".to_string()
        }];
        for s in &secret_part.known_facts {
            lines.push(format!(
                "- {} {}：{}",
                if is_en { "[POV Knows]" } else { "[当前视角已知]" },
                s.title,
                s.fact
            ));
        }
        for s in &secret_part.protected_secrets {
            lines.push(format!(
                "- {} {}：{}",
                if is_en {
                    "[PROTECTED — DO NOT REVEAL OR HINT]"
                } else {
                    "[严禁泄露 — 未入知情名单角色绝不可知晓或说破]"
                },
                s.title,
                s.fact
            ));
        }
        lines.join("\n")
    } else {
        String::new()
    };

    // 4. 活跃伏笔与远期线索过滤
    let threads: Vec<PlotThreadInput> = book
        .get("threads")
        .and_then(|v| serde_json::from_value(v.clone()).ok())
        .unwrap_or_default();
    let thread_filter = filter_threads_for_draft(&threads, chapter_number);
    let active_threads_section = if !thread_filter.active.is_empty() {
        let mut lines = vec![if is_en {
            "[Active Plot Threads For This Arc]".to_string()
        } else {
            "【当前活跃伏笔与剧情线】".to_string()
        }];
        for t in &thread_filter.active {
            let desc = t.description.trim();
            lines.push(format!(
                "- {}（目标第 {} 章）{}",
                t.title,
                t.due_chapter,
                if desc.is_empty() {
                    String::new()
                } else {
                    format!("：{}", take_chars_head(desc, 160))
                }
            ));
        }
        lines.join("\n")
    } else {
        String::new()
    };

    // 5. 本章必现标记
    let must_appear_raw = setup
        .and_then(|s| s.get("mustAppearRules"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let must_appear = extract_must_appear_markers(must_appear_raw, chapter_number);

    // 6. 分道知识库检索（优先使用异步混合语义 RAG 预检结果，否则走本地词法检索）
    let hits = match precomputed_hits {
        Some(h) => h,
        None => {
            let docs: Vec<KnowledgeDocInput> = book
                .get("knowledge")
                .and_then(|v| serde_json::from_value(v.clone()).ok())
                .unwrap_or_default();
            let query_seed = build_knowledge_query_seed(book, chapter_number);
            search_knowledge_lanes(&docs, &query_seed, chapter_number, true)
        }
    };
    let retrieval_tag_zh = match hits.retrieval_mode.as_str() {
        "hybrid+rerank" => "混合语义+重排",
        "hybrid" => "混合语义检索",
        "lexical+rerank" => "全文+重排",
        _ => "本地全文检索",
    };
    let retrieval_tag_en = match hits.retrieval_mode.as_str() {
        "hybrid+rerank" => "Hybrid + Rerank",
        "hybrid" => "Hybrid RAG",
        "lexical+rerank" => "Lexical + Rerank",
        _ => "Local Lexical",
    };

    let author_section = if !hits.author_material.is_empty() {
        let heading = if is_en {
            "[Author Knowledge Materials]"
        } else {
            "【作者放进知识库的创作资料】"
        };
        let body = hits
            .author_material
            .iter()
            .map(|h| {
                format!(
                    "【{}｜{}】\n{}",
                    if is_en { "Material" } else { "知识库创作资料" },
                    h.doc_title,
                    h.snippet
                )
            })
            .collect::<Vec<_>>()
            .join("\n\n");
        format!("{heading}\n{body}")
    } else {
        String::new()
    };

    let finalized_section = if !hits.finalized_chapter.is_empty() {
        let heading = if is_en {
            "[Relevant Finalized Excerpts]"
        } else {
            "【前文定稿相关片段】"
        };
        let body = hits
            .finalized_chapter
            .iter()
            .map(|h| format!("(Ch {}) {}", h.source_chapter.unwrap_or(0), h.snippet))
            .collect::<Vec<_>>()
            .join("\n\n");
        format!("{heading}\n{body}")
    } else {
        String::new()
    };

    // 7. 表达约束、长期叮嘱、设定百科（LLM Wiki）、不可逆事实账本、关键器物、章节蓝图与前章衔接
    let query_seed_for_wiki = build_knowledge_query_seed(book, chapter_number);
    let (wiki_index_section, wiki_expanded_section, wiki_total_count, wiki_expanded_count) =
        build_wiki_sections(book, chapter_number, &query_seed_for_wiki, is_en);
    let anti_ai_section = build_anti_ai_section(book, is_en);
    let steering_section = build_steering_directives_section(book, is_en);
    let fact_ledger_section = build_fact_ledger_section(book, chapter_number, is_en);
    let key_items_section = build_key_items_section(book, chapter_number, pov_char_id, is_en);
    let blueprint_section = build_blueprint_section(book, bp, chapter_number, is_en);
    let (prev_section, beat_section, existing_draft_section) =
        build_continuity_sections(book, chapter_number, is_en);

    // 8. 构造不可变系统提示词（角色 + 可选角色语气 + 硬性起草合同 + 创作策略 + 自定义补充指导）
    let base_role = if is_en {
        "You are the dedicated long-form fiction drafting assistant for this specific book. Every scene must stay strictly grounded in its worldbuilding, cast states, voice, and chapter blueprint."
    } else {
        "你是服务于当前作品的长篇小说主笔助手，写作必须完全扎根于本作品的世界观、人物关系、叙事基调与本章蓝图。"
    };
    let immutable_contract = if is_en {
        "[Immutable Drafting Contract]\n1. Story Grounding: Build strictly from the provided book profile, architecture, character states, chapter blueprint, prior continuity, and knowledge lanes. Never invent an unrelated story, revive dead characters, or contradict established facts.\n2. Epistemic Isolation: Characters outside a protected secret's knownBy list must never know, infer, or hint at that secret. Future threads may only surface prior physical clues.\n3. Pure Prose Output: Output ONLY narrative prose paragraphs. Do not output chapter headings, preambles, outlines, word counts, or meta commentary.\n4. Pacing & Continuity: Aim near the book's target words per chapter and continue seamlessly from prior text without repeating it."
    } else {
        "【硬性创作边界（不可覆盖）】\n1. 事实锚定：只能基于提供的作品档案、故事架构、角色档案、本章蓝图、前文与知识库推进情节，严禁脱离当前作品随意另起无关故事，严禁复活已死亡角色或篡改既有设定。\n2. 视角隔离：受保护秘密名单中的真相绝不可被未入知情名单的角色知晓、说破或暗示；远期暗线仅允许保留表面线索。\n3. 输出格式：只输出纯净小说正文段落；不要输出章节标题、前言、大纲说明、字数统计或写作解释。\n4. 篇幅与衔接：围绕作品单章目标字数自然展开场景，紧接上一章或当前草稿末尾，不重复已写段落。"
    };

    let mut system_parts = vec![base_role.to_string()];
    if let Some(tone) = overrides.role_tone.map(str::trim).filter(|s| !s.is_empty()) {
        system_parts.push(format!(
            "{}\n{}",
            if is_en { "[Custom Role Emphasis]" } else { "【补充角色侧重】" },
            tone
        ));
    }
    system_parts.push(immutable_contract.to_string());
    let strat = strategy_guidance(overrides.creative_strategy, is_en);
    if !strat.is_empty() {
        system_parts.push(strat.to_string());
    }
    if let Some(guidance) = overrides
        .custom_guidance
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        system_parts.push(format!(
            "{}\n{}",
            if is_en { "[Module Creative Guidance]" } else { "【本模块创作指导】" },
            guidance
        ));
    }
    let system_prompt = system_parts.join("\n\n");

    // 9. 按 Prompt Cache 稳定前缀优先顺序拼装 User 上下文（稳定书级前缀在前，动态章节段在后）
    let mut user_parts = Vec::new();
    // ── 稳定书级前缀（跨章高复用，利于云端前缀缓存） ──
    if !profile_section.is_empty() {
        user_parts.push(profile_section.clone());
    }
    if !arch_section.is_empty() {
        user_parts.push(arch_section.clone());
    }
    if !anti_ai_section.is_empty() {
        user_parts.push(anti_ai_section.clone());
    }
    if !steering_section.is_empty() {
        user_parts.push(steering_section.clone());
    }
    if !wiki_index_section.is_empty() {
        user_parts.push(wiki_index_section.clone());
    }
    if !active_skills.is_empty() {
        user_parts.push(format!(
            "{}\n{}",
            if is_en { "[Active Writing Skills]" } else { "【激活写作规则】" },
            active_skills.join("\n\n")
        ));
    }
    // ── 动态章节与进度相关上下文 ──
    if !characters_section.is_empty() {
        user_parts.push(characters_section.clone());
    }
    if !secret_section.is_empty() {
        user_parts.push(secret_section.clone());
    }
    if !fact_ledger_section.is_empty() {
        user_parts.push(fact_ledger_section.clone());
    }
    if !key_items_section.is_empty() {
        user_parts.push(key_items_section.clone());
    }
    if !wiki_expanded_section.is_empty() {
        user_parts.push(wiki_expanded_section.clone());
    }
    if !author_section.is_empty() {
        user_parts.push(author_section.clone());
    }
    if !finalized_section.is_empty() {
        user_parts.push(finalized_section.clone());
    }
    if !active_threads_section.is_empty() {
        user_parts.push(active_threads_section.clone());
    }
    if !thread_filter.surface_only.is_empty() {
        user_parts.push(format!(
            "{}\n{}",
            if is_en { "[Prior Surface Clues Only]" } else { "【已发生的表面线索】" },
            thread_filter.surface_only.join("\n")
        ));
    }
    if !must_appear.is_empty() {
        user_parts.push(format!(
            "{}\n{}",
            if is_en { "[Must Appear This Chapter]" } else { "【本章必现】" },
            must_appear.join("\n")
        ));
    }
    if !prev_section.is_empty() {
        user_parts.push(prev_section.clone());
    }
    if !blueprint_section.is_empty() {
        user_parts.push(blueprint_section.clone());
    }
    if !beat_section.is_empty() {
        user_parts.push(beat_section.clone());
    }
    if !existing_draft_section.is_empty() {
        user_parts.push(existing_draft_section.clone());
    }
    if !author_note.trim().is_empty() {
        user_parts.push(format!(
            "{}\n{}",
            if is_en { "[Author Direction For This Draft]" } else { "【作者本次起草指导】" },
            author_note.trim()
        ));
    }

    let book_title = str_field(Some(book), "title");
    let task_directive = if is_en {
        format!(
            "[Task]\nDraft Chapter {chapter_number} of \"{book_title}\" strictly grounded in the book canon, cast states, epistemic boundaries, and chapter blueprint above. Output pure narrative prose only."
        )
    } else {
        format!(
            "【本次起草任务】\n请严格依据以上《{book_title}》的作品档案、故事架构、角色状态、视角秘密边界与第 {chapter_number} 章蓝图撰写本章正文；只输出小说正文段落。"
        )
    };
    user_parts.push(task_directive);

    let user_prompt = user_parts.join("\n\n");

    let canon_detail = if !has_logline && !has_arch && bp.is_none() {
        if is_en {
            "Title/genre bound (tip: add logline or blueprint for tighter grounding)".to_string()
        } else {
            "已绑定书名与题材（建议补充梗概或本章蓝图）".to_string()
        }
    } else {
        let mut tags = Vec::new();
        if !profile_section.is_empty() {
            tags.push(if is_en { "profile" } else { "档案" });
        }
        if has_arch {
            tags.push(if is_en { "architecture" } else { "架构" });
        }
        if bp.is_some() {
            tags.push(if is_en { "blueprint" } else { "蓝图" });
        }
        if !prev_section.is_empty() {
            tags.push(if is_en { "prev-ch" } else { "前章衔接" });
        }
        tags.join(" + ")
    };

    let mut diagnostics = vec![
        ContextDiagnosticItem {
            label: if is_en {
                "Book Canon & Blueprint".into()
            } else {
                "作品档案、架构与蓝图".into()
            },
            detail: canon_detail,
            tokens_estimate: estimate_tokens(&profile_section)
                + estimate_tokens(&arch_section)
                + estimate_tokens(&blueprint_section)
                + estimate_tokens(&prev_section),
            lane: "core",
        },
        ContextDiagnosticItem {
            label: if is_en {
                "Cast & Continuity".into()
            } else {
                "角色档案与生死时间线".into()
            },
            detail: if is_en {
                format!("{char_count} characters")
            } else {
                format!("已载入 {char_count} 位角色")
            },
            tokens_estimate: estimate_tokens(&characters_section),
            lane: "core",
        },
        ContextDiagnosticItem {
            label: if is_en {
                "Author Material Lane".into()
            } else {
                "创作资料道（单独成段）".into()
            },
            detail: if is_en {
                format!("{} chunks · {}", hits.author_material.len(), retrieval_tag_en)
            } else if hits.total_candidate_chunks > 0 {
                format!(
                    "命中 {} 段 · {}（缓存 {}/{}）",
                    hits.author_material.len(),
                    retrieval_tag_zh,
                    hits.cached_chunks + hits.newly_embedded_chunks,
                    hits.total_candidate_chunks
                )
            } else {
                format!("命中 {} 段 · {}", hits.author_material.len(), retrieval_tag_zh)
            },
            tokens_estimate: estimate_tokens(&author_section),
            lane: "author-material",
        },
        ContextDiagnosticItem {
            label: if is_en {
                "Story Secret Guard".into()
            } else {
                "故事秘密视角守卫".into()
            },
            detail: if is_en {
                format!(
                    "known {} / protected {}",
                    secret_part.known_facts.len(),
                    secret_part.protected_secrets.len()
                )
            } else {
                format!(
                    "视角已知 {} 条 · 严禁泄露 {} 条",
                    secret_part.known_facts.len(),
                    secret_part.protected_secrets.len()
                )
            },
            tokens_estimate: estimate_tokens(&secret_section),
            lane: "secret-guard",
        },
        ContextDiagnosticItem {
            label: if is_en {
                "Finalized Chapter Lane".into()
            } else {
                "定稿章节道（防剧透）".into()
            },
            detail: if is_en {
                format!("{} chunks (< Ch {})", hits.finalized_chapter.len(), chapter_number)
            } else {
                format!("命中 {} 段（仅第 {} 章之前）", hits.finalized_chapter.len(), chapter_number)
            },
            tokens_estimate: estimate_tokens(&finalized_section),
            lane: "finalized-chapter",
        },
        ContextDiagnosticItem {
            label: if is_en {
                "Threads & Must-Appear".into()
            } else {
                "伏笔线索与必现标记".into()
            },
            detail: if is_en {
                format!(
                    "active {} / surface {} / hidden {} / must {}",
                    thread_filter.active.len(),
                    thread_filter.surface_only.len(),
                    thread_filter.hidden_later_count,
                    must_appear.len()
                )
            } else {
                format!(
                    "活跃线索 {} · 表面线索 {} · 隐藏远期 {} · 必现 {}",
                    thread_filter.active.len(),
                    thread_filter.surface_only.len(),
                    thread_filter.hidden_later_count,
                    must_appear.len()
                )
            },
            tokens_estimate: estimate_tokens(&active_threads_section) + must_appear.len() * 30,
            lane: "core",
        },
    ];
    if wiki_total_count > 0 {
        diagnostics.push(ContextDiagnosticItem {
            label: if is_en {
                "Lore Wiki (LLM Wiki)".into()
            } else {
                "设定百科（LLM Wiki）".into()
            },
            detail: if is_en {
                format!("index {wiki_total_count} · expanded {wiki_expanded_count}")
            } else {
                format!("总目录 {wiki_total_count} 条 · 本章展开 {wiki_expanded_count} 条")
            },
            tokens_estimate: estimate_tokens(&wiki_index_section)
                + estimate_tokens(&wiki_expanded_section),
            lane: "author-material",
        });
    }

    let mut summary_parts: Vec<String> = Vec::new();
    if wiki_total_count > 0 {
        summary_parts.push(if is_en {
            format!("Lore Wiki ({wiki_total_count} indexed, {wiki_expanded_count} opened)")
        } else {
            format!("设定百科 {wiki_total_count} 条（展开 {wiki_expanded_count} 条）")
        });
    }
    if char_count > 0 {
        summary_parts.push(if is_en {
            format!("{char_count} characters")
        } else {
            format!("{char_count} 位角色")
        });
    }
    if !hits.author_material.is_empty() {
        summary_parts.push(if is_en {
            format!("{} material chunks ({})", hits.author_material.len(), retrieval_tag_en)
        } else {
            format!("{} 段创作资料（{}）", hits.author_material.len(), retrieval_tag_zh)
        });
    }
    if !hits.finalized_chapter.is_empty() {
        summary_parts.push(if is_en {
            format!("{} finalized excerpts", hits.finalized_chapter.len())
        } else {
            format!("{} 段前文定稿", hits.finalized_chapter.len())
        });
    }
    if !secret_part.protected_secrets.is_empty() {
        summary_parts.push(if is_en {
            format!("{} protected secrets", secret_part.protected_secrets.len())
        } else {
            format!("{} 条保密边界", secret_part.protected_secrets.len())
        });
    }
    if !thread_filter.active.is_empty() {
        summary_parts.push(if is_en {
            format!("{} active threads", thread_filter.active.len())
        } else {
            format!("{} 条活跃伏笔", thread_filter.active.len())
        });
    }
    let knowledge_use_summary = if summary_parts.is_empty() {
        if is_en {
            "Bound book profile & chapter blueprint".into()
        } else {
            "已绑定作品设定与本章蓝图".into()
        }
    } else if is_en {
        format!("Loaded {}", summary_parts.join(", "))
    } else {
        format!("已载入：{}", summary_parts.join("、"))
    };

    AssembledContext {
        writing_language: writing_lang.to_string(),
        messages: vec![
            LlmMessage {
                role: "system".into(),
                content: system_prompt,
            },
            LlmMessage {
                role: "user".into(),
                content: user_prompt,
            },
        ],
        diagnostics,
        knowledge_use_summary,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn places_author_material_before_finalized_and_injects_full_book_canon() {
        let book = json!({
            "title": "Fogbound Bell",
            "subtitle": "Chronicles of Old Harbor",
            "setup": {
                "genre": "Mystery",
                "audience": "Adult Fiction",
                "writingLanguage": "en",
                "wordsPerChapter": 2800,
                "targetChapters": 24,
                "logline": "A watchmaker uncovers a tide ledger predicting deaths seven days ahead.",
                "styleNotes": "Sparse, maritime noir.",
                "mustAppearRules": "【第3章必现】brass key wax"
            },
            "architecture": {
                "premise": "Time in the harbor drifts whenever the fog bell tolls thirteen times.",
                "worldview": "Victorian port city ruled by tide guilds.",
                "outline": "Act 1: Discovery of the ledger."
            },
            "characters": [
                {
                    "id": "shen",
                    "name": "Shen Yan",
                    "role": "主角",
                    "aliases": ["The Watchmaker"],
                    "summary": "Calm horologist",
                    "traits": "Observant",
                    "background": "Son of missing bellkeeper",
                    "alive": true,
                    "timeline": [
                        { "effectiveChapter": 2, "location": "Old Pier", "physicalState": "Sprained wrist", "mentalState": "Alert", "summary": "Found the key" }
                    ]
                },
                {
                    "id": "lin",
                    "name": "Old Lin",
                    "role": "核心配角",
                    "aliases": [],
                    "summary": "Retired keeper",
                    "traits": "Guarded",
                    "background": "",
                    "alive": false,
                    "deathChapter": 1,
                    "deathReason": "Fell from the bell tower",
                    "timeline": []
                }
            ],
            "storySecrets": [
                {
                    "id": "s1",
                    "title": "Hidden Truth",
                    "fact": "The harbor master forged the tide ledger.",
                    "visibility": "restricted",
                    "revealChapter": 1,
                    "knownBy": {}
                }
            ],
            "threads": [
                {
                    "id": "t1",
                    "title": "Tide Ledger Ink",
                    "kind": "foreshadow",
                    "description": "Saltwater reveals second handwriting",
                    "scheduleKind": "now",
                    "seededChapter": 1,
                    "dueChapter": 4,
                    "status": "active",
                    "evidence": []
                }
            ],
            "blueprints": [
                {
                    "chapterNumber": 3,
                    "title": "Lighthouse",
                    "goal": "Check lighthouse bell",
                    "conflict": "fog and guild patrol",
                    "turningPoint": "Bell rings without wind",
                    "hook": "A wet footprint on the upper stair",
                    "povCharacterId": "shen",
                    "characterIds": ["shen"]
                }
            ],
            "chapters": [
                {
                    "chapterNumber": 2,
                    "title": "The Pier",
                    "summary": "Shen retrieved the brass key.",
                    "content": "The fog thickened over the quay as Shen pocketed the brass key."
                },
                {
                    "chapterNumber": 3,
                    "title": "Lighthouse",
                    "beatSheet": "1. Climb the stone steps.\n2. Inspect the clapper.",
                    "content": ""
                }
            ],
            "knowledge": [
                { "id": "k1", "title": "lore.md", "materialRole": "author-material", "content": "lighthouse bell rule", "chunks": ["lighthouse bell rule"] },
                { "id": "k2", "title": "ch1", "materialRole": "finalized-chapter", "sourceChapter": 1, "content": "lighthouse fog", "chunks": ["lighthouse fog"] },
                { "id": "k3", "title": "ch4", "materialRole": "finalized-chapter", "sourceChapter": 4, "content": "lighthouse FUTURE_SPOILER", "chunks": ["lighthouse FUTURE_SPOILER"] },
                { "id": "k4", "title": "ref", "materialRole": "reference", "content": "lighthouse REF_NOISE", "chunks": ["lighthouse REF_NOISE"] }
            ]
        });

        let overrides = ChapterPromptOverrides {
            custom_guidance: Some("Keep dialogue sharp and understated."),
            role_tone: Some("Maritime noir craftsman"),
            creative_strategy: Some("suspense-tight"),
        };

        let assembled = assemble_chapter_context_with_overrides(
            &book,
            3,
            "Keep it terse",
            &["【No Cliché】Avoid melodrama.".into()],
            &overrides,
        );
        assert_eq!(assembled.writing_language, "en");
        let sys_text = &assembled.messages[0].content;
        assert!(sys_text.contains("[Immutable Drafting Contract]"));
        assert!(sys_text.contains("Keep dialogue sharp and understated."));
        assert!(sys_text.contains("Maritime noir craftsman"));

        let user_text = &assembled.messages[1].content;
        assert!(user_text.contains("Fogbound Bell"));
        assert!(user_text.contains("watchmaker uncovers a tide ledger"));
        assert!(user_text.contains("Victorian port city"));
        assert!(user_text.contains("Shen Yan"));
        assert!(user_text.contains("DEAD Ch1"));
        assert!(user_text.contains("PROTECTED — DO NOT REVEAL OR HINT"));
        assert!(user_text.contains("Tide Ledger Ink"));
        assert!(user_text.contains("Check lighthouse bell"));
        assert!(user_text.contains("Climb the stone steps."));
        assert!(user_text.contains("Shen pocketed the brass key."));
        assert!(user_text.contains("No Cliché"));

        let author_pos = user_text.find("[Author Knowledge Materials]").unwrap();
        let final_pos = user_text.find("[Relevant Finalized Excerpts]").unwrap();
        assert!(author_pos < final_pos);
        assert!(!user_text.contains("FUTURE_SPOILER"));
        assert!(!user_text.contains("REF_NOISE"));
        assert!(user_text.contains("brass key wax"));
    }

    #[test]
    fn wiki_index_and_expanded_pages_respect_confirmation_and_spoiler_guard() {
        let book = json!({
            "title": "雾城钟声",
            "setup": { "writingLanguage": "zh" },
            "architecture": {},
            "characters": [],
            "storySecrets": [],
            "threads": [],
            "blueprints": [
                {
                    "chapterNumber": 3,
                    "title": "钟楼密议",
                    "goal": "核查潮汐公会的旧钟律",
                    "conflict": "长老封锁塔门"
                }
            ],
            "chapters": [],
            "knowledge": [],
            "wiki": {
                "entries": [
                    {
                        "id": "w1",
                        "title": "潮汐公会",
                        "category": "faction",
                        "summary": "掌控港口钟楼与潮汐表的隐秘行会",
                        "content": "潮汐公会每逢大潮敲响十三声雾钟。",
                        "confirmed": true
                    },
                    {
                        "id": "w2",
                        "title": "未来真相词条",
                        "category": "history",
                        "summary": "第10章才揭晓的幕后黑手",
                        "content": "WIKI_FUTURE_SPOILER",
                        "asOfChapter": 10,
                        "confirmed": true
                    },
                    {
                        "id": "w3",
                        "title": "未确认草稿词条",
                        "category": "concept",
                        "summary": "AI刚提炼尚未确认",
                        "content": "WIKI_UNCONFIRMED_NOISE",
                        "confirmed": false
                    }
                ]
            }
        });

        let assembled = assemble_chapter_context_with_overrides(
            &book,
            3,
            "",
            &[],
            &ChapterPromptOverrides::default(),
        );
        let user_text = &assembled.messages[1].content;
        assert!(user_text.contains("设定百科总目录"));
        assert!(user_text.contains("潮汐公会"));
        assert!(user_text.contains("本章相关设定百科全文"));
        assert!(user_text.contains("每逢大潮敲响十三声雾钟"));
        assert!(!user_text.contains("WIKI_FUTURE_SPOILER"));
        assert!(!user_text.contains("WIKI_UNCONFIRMED_NOISE"));
    }
}

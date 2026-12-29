use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorySecret {
    pub id: String,
    pub title: String,
    pub fact: String,
    pub visibility: String, // "restricted" | "public"
    pub reveal_chapter: i64,
    pub reader_revealed_chapter: Option<i64>,
    pub publicly_known_from_chapter: Option<i64>,
    #[serde(default)]
    pub known_by: HashMap<String, i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PartitionedSecrets {
    pub known_facts: Vec<StorySecret>,
    pub protected_secrets: Vec<StorySecret>,
}

/// 视角信息差隔离纯函数：
/// 硬不变量：reveal_chapter <= chapter_number 或 reader_revealed_chapter <= chapter_number
/// 永不自动授予未在 known_by 名单内的角色知情权。
pub fn partition_story_secrets(
    secrets: &[StorySecret],
    chapter_number: i64,
    pov_character_id: Option<&str>,
) -> PartitionedSecrets {
    let mut known_facts = Vec::new();
    let mut protected_secrets = Vec::new();

    for sec in secrets {
        let publicly_revealed = sec.visibility == "public"
            || sec
                .publicly_known_from_chapter
                .is_some_and(|ch| ch <= chapter_number);
        let pov_knows = pov_character_id
            .and_then(|id| sec.known_by.get(id))
            .is_some_and(|ch| *ch <= chapter_number);

        if publicly_revealed || pov_knows {
            known_facts.push(sec.clone());
        } else {
            protected_secrets.push(sec.clone());
        }
    }

    PartitionedSecrets {
        known_facts,
        protected_secrets,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadEvidence {
    pub chapter_number: i64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlotThreadInput {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    pub author_intent: Option<String>,
    #[serde(default = "default_schedule_kind")]
    pub schedule_kind: String, // "now" | "later"
    #[serde(default)]
    pub status: String,
    pub due_chapter: i64,
    #[serde(default)]
    pub evidence: Vec<ThreadEvidence>,
}

fn default_schedule_kind() -> String {
    "now".into()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilteredThreads {
    pub active: Vec<PlotThreadInput>,
    pub surface_only: Vec<String>,
    pub hidden_later_count: usize,
}

/// 过滤远期暗线：未进入窗口且无前置定稿事件的 later 线索完全隐藏；
/// 有前置事件的 later 线索剥离 title 与 author_intent，仅暴露已发生表面线索。
pub fn filter_threads_for_draft(
    threads: &[PlotThreadInput],
    chapter_number: i64,
) -> FilteredThreads {
    let mut active = Vec::new();
    let mut surface_only = Vec::new();
    let mut hidden_later_count = 0usize;

    for t in threads {
        if t.status == "resolved" {
            continue;
        }
        if t.due_chapter <= chapter_number || t.schedule_kind == "now" {
            active.push(t.clone());
            continue;
        }
        let prior: Vec<String> = t
            .evidence
            .iter()
            .filter(|e| e.chapter_number < chapter_number)
            .map(|e| format!("Ch{}: {}", e.chapter_number, e.text))
            .collect();
        if !prior.is_empty() {
            surface_only.push(prior.join("; "));
        } else {
            hidden_later_count += 1;
        }
    }

    FilteredThreads {
        active,
        surface_only,
        hidden_later_count,
    }
}

/// 从设定/角色文本中提取独立行 `【第N章必现】正文要求`。
pub fn extract_must_appear_markers(text: &str, chapter_number: i64) -> Vec<String> {
    let mut out = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        let Some(rest) = trimmed.strip_prefix("【第") else {
            continue;
        };
        let Some(idx) = rest.find("章必现】") else {
            continue;
        };
        let num_str = rest[..idx].trim();
        if let Ok(ch) = num_str.parse::<i64>() {
            if ch == chapter_number {
                let req = rest[idx + "章必现】".len()..].trim();
                if !req.is_empty() {
                    out.push(req.to_string());
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn story_secret_does_not_leak_when_reveal_or_reader_chapter_reached() {
        let mut known_by = HashMap::new();
        known_by.insert("char-chen".into(), 1);
        let secret = StorySecret {
            id: "s1".into(),
            title: "Father tore the page".into(),
            fact: "Intentional edit".into(),
            visibility: "restricted".into(),
            reveal_chapter: 2,
            reader_revealed_chapter: Some(2),
            publicly_known_from_chapter: None,
            known_by,
        };

        // 即使揭晓章与读者章都已到第 2 章，不在名单内的沈青在第 5 章仍无权知情
        let p_shen = partition_story_secrets(&[secret.clone()], 5, Some("char-shen"));
        assert!(p_shen.known_facts.is_empty());
        assert_eq!(p_shen.protected_secrets.len(), 1);

        // 名单内的老陈在第 1 章起可知情
        let p_chen = partition_story_secrets(&[secret], 1, Some("char-chen"));
        assert_eq!(p_chen.known_facts.len(), 1);
        assert!(p_chen.protected_secrets.is_empty());
    }

    #[test]
    fn later_threads_strip_title_and_intent_for_draft_context() {
        let threads = vec![
            PlotThreadInput {
                id: "t-hidden".into(),
                title: "SECRET_TWIST".into(),
                description: "Hidden".into(),
                author_intent: Some("MEGA_SPOILER".into()),
                schedule_kind: "later".into(),
                status: "seeded".into(),
                due_chapter: 20,
                evidence: vec![],
            },
            PlotThreadInput {
                id: "t-surface".into(),
                title: "SECRET_LIGHT".into(),
                description: "Cold blue light".into(),
                author_intent: Some("SONAR_BUOY".into()),
                schedule_kind: "later".into(),
                status: "seeded".into(),
                due_chapter: 18,
                evidence: vec![ThreadEvidence {
                    chapter_number: 1,
                    text: "塔窗闪过冷青光".into(),
                }],
            },
        ];

        let filtered = filter_threads_for_draft(&threads, 4);
        assert_eq!(filtered.hidden_later_count, 1);
        assert!(filtered.active.is_empty());
        assert_eq!(filtered.surface_only.len(), 1);
        assert!(!filtered.surface_only[0].contains("SECRET_LIGHT"));
        assert!(!filtered.surface_only[0].contains("SONAR_BUOY"));
        assert!(filtered.surface_only[0].contains("冷青光"));
    }

    #[test]
    fn extracts_must_appear_markers_for_target_chapter_only() {
        let text = "【第3章必现】银壳怀表内刻坐标。\n【第4章必现】红蜡屑比对。\n普通备注";
        assert_eq!(
            extract_must_appear_markers(text, 3),
            vec!["银壳怀表内刻坐标。"]
        );
        assert_eq!(extract_must_appear_markers(text, 5), Vec::<String>::new());
    }
}

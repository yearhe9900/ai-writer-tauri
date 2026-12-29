use serde::{Deserialize, Serialize};

const QUANTILES: [f64; 5] = [0.10, 0.25, 0.45, 0.65, 0.85];

const NON_BODY_TITLES: &[&str] = &[
    "序章", "序言", "楔子", "引子", "前言", "后记", "尾声", "番外", "感言", "上架感言",
    "完本感言", "请假条", "请假", "作者的话", "通知",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StyleSampleChapter {
    pub title: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StyleSampleReport {
    pub selected: Vec<StyleSampleChapter>,
    pub skipped_short_count: usize,
    pub skipped_meta_count: usize,
    pub fallback_used: bool,
    pub estimated_tokens: usize,
}

fn strip_chapter_prefix(title: &str) -> &str {
    let trimmed = title.trim();
    if let Some(rest) = trimmed.strip_prefix('第') {
        if let Some(idx) = rest.find('章') {
            return rest[idx + '章'.len_utf8()..].trim();
        }
    }
    trimmed
}

/// 五分位文风采样：过滤短章与序章/感言/后记/请假条，再按 [0.10, 0.25, 0.45, 0.65, 0.85] 取最多 5 章。
pub fn select_style_samples(chapters: &[StyleSampleChapter], min_chars: usize) -> StyleSampleReport {
    let mut skipped_short_count = 0usize;
    let mut skipped_meta_count = 0usize;
    let mut eligible = Vec::new();

    for ch in chapters {
        let clean_title = strip_chapter_prefix(&ch.title);
        if NON_BODY_TITLES.contains(&clean_title) {
            skipped_meta_count += 1;
            continue;
        }
        let non_ws = ch.content.chars().filter(|c| !c.is_whitespace()).count();
        if non_ws < min_chars {
            skipped_short_count += 1;
            continue;
        }
        eligible.push(ch.clone());
    }

    let mut fallback_used = false;
    if eligible.is_empty() {
        eligible = chapters
            .iter()
            .filter(|c| !c.content.trim().is_empty())
            .cloned()
            .collect();
        fallback_used = true;
    }

    let selected = if eligible.len() <= 5 {
        eligible
    } else {
        let mut indices = Vec::new();
        for q in QUANTILES {
            let idx = ((eligible.len() as f64) * q).floor() as usize;
            let clamped = idx.min(eligible.len() - 1);
            if !indices.contains(&clamped) {
                indices.push(clamped);
            }
        }
        indices.sort_unstable();
        indices.into_iter().map(|i| eligible[i].clone()).collect()
    };

    let char_count: usize = selected
        .iter()
        .map(|s| s.title.chars().count() + s.content.chars().count())
        .sum();

    StyleSampleReport {
        selected,
        skipped_short_count,
        skipped_meta_count,
        fallback_used,
        estimated_tokens: ((char_count as f64) * 1.1).ceil() as usize + 260,
    }
}

/// 零模型调用的本地确定性专名防泄漏检测。
pub fn detect_style_leaks(style_summary: &str, forbidden_terms: &[String]) -> Vec<String> {
    let lower = style_summary.to_lowercase();
    let mut leaks = Vec::new();
    for term in forbidden_terms {
        let t = term.trim();
        if t.chars().count() < 2 {
            continue;
        }
        if lower.contains(&t.to_lowercase()) && !leaks.iter().any(|x: &String| x == t) {
            leaks.push(t.to_string());
        }
    }
    leaks
}

/// 保守死因/死亡状态判定：排除否定、假设、传闻与“险些/差点”语境，保护角色不被误判写死或覆写。
pub fn writes_death_state(value: &str) -> bool {
    let v = value.trim();
    if v.is_empty() {
        return false;
    }
    let non_factual = ["没死", "未死", "并未死亡", "没有死", "险些", "差点", "传闻", "据说", "假设", "若他死", "可能已死"];
    if non_factual.iter().any(|neg| v.contains(neg)) {
        return false;
    }
    let death_words = ["已死", "已故", "身亡", "阵亡", "死亡", "牺牲", "去世", " deceased", "dead"];
    let lower = v.to_lowercase();
    death_words.iter().any(|w| lower.contains(w))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skips_meta_and_short_chapters_and_samples_quantiles() {
        let mut chs = vec![
            StyleSampleChapter { title: "序章".into(), content: "很长的序言内容".repeat(30) },
            StyleSampleChapter { title: "第1章 短章".into(), content: "太短".into() },
        ];
        for i in 2..=11 {
            chs.push(StyleSampleChapter {
                title: format!("第{i}章 正文{i}"),
                content: "正文内容推进场景".repeat(20),
            });
        }
        let report = select_style_samples(&chs, 80);
        assert_eq!(report.skipped_meta_count, 1);
        assert_eq!(report.skipped_short_count, 1);
        assert_eq!(report.selected.len(), 5);
        assert!(!report.fallback_used);
    }

    #[test]
    fn detects_style_leaks_and_protects_negated_death_phrases() {
        let leaks = detect_style_leaks(
            "主角沈青语气冷静，善用短句。",
            &["沈青".into(), "老陈".into(), "a".into()],
        );
        assert_eq!(leaks, vec!["沈青"]);

        assert!(writes_death_state("在第 6 章已故"));
        assert!(writes_death_state("坠海身亡"));
        assert!(!writes_death_state("传闻已死，实则失踪"));
        assert!(!writes_death_state("险些身亡，幸而获救"));
        assert!(!writes_death_state("并未死亡"));
    }
}

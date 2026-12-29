/// 按段落边界切分文档，避免截断语义句子。
pub fn chunk_text(text: &str, max_len: usize) -> Vec<String> {
    let limit = max_len.max(64);
    let mut chunks = Vec::new();
    let mut buf = String::new();

    for raw in text.split("\n\n") {
        let para = raw.trim();
        if para.is_empty() {
            continue;
        }
        if buf.is_empty() {
            buf.push_str(para);
        } else if buf.chars().count() + para.chars().count() + 2 <= limit {
            buf.push_str("\n\n");
            buf.push_str(para);
        } else {
            chunks.push(std::mem::take(&mut buf));
            buf.push_str(para);
        }
    }

    if !buf.is_empty() {
        chunks.push(buf);
    }
    if chunks.is_empty() && !text.trim().is_empty() {
        chunks.push(text.trim().to_string());
    }
    chunks
}

/// 轻量化中英混合分词：英文/数字按词切片，中文按二元切片（bigram）。
pub fn tokenize_for_search(query: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let lower = query.to_lowercase();

    for raw in lower.split(|c: char| c.is_whitespace() || ",，。；;、:：!！?？()（）\"'“”".contains(c))
    {
        let part = raw.trim();
        if part.is_empty() {
            continue;
        }
        tokens.push(part.to_string());

        let chars: Vec<char> = part.chars().collect();
        if chars.len() >= 2 && chars.iter().any(|c| !c.is_ascii()) {
            for win in chars.windows(2) {
                let bi: String = win.iter().collect();
                if !tokens.contains(&bi) {
                    tokens.push(bi);
                }
            }
        }
    }

    tokens
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunks_by_paragraph_and_generates_cjk_bigrams() {
        let p1 = "第一段内容".repeat(10); // 50 chars
        let p2 = "第二段内容".repeat(10); // 50 chars
        let chunks = chunk_text(&format!("{p1}\n\n{p2}"), 64);
        assert_eq!(chunks.len(), 2);

        let toks = tokenize_for_search("潮汐表灯塔");
        assert!(toks.contains(&"潮汐".to_string()));
        assert!(toks.contains(&"汐表".to_string()));
        assert!(toks.contains(&"灯塔".to_string()));
    }
}

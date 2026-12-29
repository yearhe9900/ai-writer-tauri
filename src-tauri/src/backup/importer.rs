use crate::error::{AppError, AppResult};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Cursor, Read};
use zip::ZipArchive;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedChapter {
    pub title: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedImportedDocument {
    pub title: String,
    pub format: String, // "epub" | "md" | "txt"
    pub raw_text: String,
    pub chapters: Vec<ImportedChapter>,
}

fn strip_extension(file_name: &str) -> String {
    let base = file_name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(file_name)
        .trim();
    match base.rfind('.') {
        Some(pos) if pos > 0 => base[..pos].to_string(),
        _ => base.to_string(),
    }
}

fn decode_html_entities(input: &str) -> String {
    let mut out = input
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&#39;", "'")
        .replace("&#160;", " ")
        .replace("&#x3000;", "\u{3000}");

    // 解码常见十进制数字实体（如 &#8220;）
    while let Some(start) = out.find("&#") {
        let rest = &out[start + 2..];
        let Some(semi) = rest.find(';') else {
            break;
        };
        let code_str = &rest[..semi];
        let parsed = if let Some(hex) = code_str.strip_prefix('x').or_else(|| code_str.strip_prefix('X')) {
            u32::from_str_radix(hex, 16).ok().and_then(char::from_u32)
        } else {
            code_str.parse::<u32>().ok().and_then(char::from_u32)
        };
        if let Some(ch) = parsed {
            let mut buf = [0u8; 4];
            let s = ch.encode_utf8(&mut buf);
            out.replace_range(start..start + 2 + semi + 1, s);
        } else {
            break;
        }
    }
    out
}

fn strip_tag_block(html: &str, tag: &str) -> String {
    let mut result = html.to_string();
    let open_pat = format!("<{tag}");
    let close_pat = format!("</{tag}>");
    loop {
        let lower = result.to_lowercase();
        let Some(start) = lower.find(&open_pat) else {
            break;
        };
        if let Some(end_rel) = lower[start..].find(&close_pat) {
            result.replace_range(start..start + end_rel + close_pat.len(), "");
        } else {
            result.truncate(start);
            break;
        }
    }
    result
}

fn extract_tag_inner(html: &str, tag: &str) -> Option<String> {
    let lower = html.to_lowercase();
    let open_pat = format!("<{tag}");
    let close_pat = format!("</{tag}>");
    let start = lower.find(&open_pat)?;
    let gt = lower[start..].find('>')? + start + 1;
    let end = lower[gt..].find(&close_pat)? + gt;
    let cleaned = html_to_plain_text(&html[gt..end]).trim().to_string();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

fn html_to_plain_text(html: &str) -> String {
    let mut s = strip_tag_block(html, "head");
    s = strip_tag_block(&s, "script");
    s = strip_tag_block(&s, "style");

    let mut out = String::with_capacity(s.len());
    let mut in_tag = false;
    let mut tag_buf = String::new();

    for ch in s.chars() {
        if ch == '<' {
            in_tag = true;
            tag_buf.clear();
            continue;
        }
        if ch == '>' && in_tag {
            in_tag = false;
            let name = tag_buf
                .trim()
                .trim_start_matches('/')
                .split_whitespace()
                .next()
                .unwrap_or("")
                .to_lowercase();
            if matches!(
                name.as_str(),
                "p" | "div" | "br" | "h1" | "h2" | "h3" | "h4" | "li" | "blockquote" | "section"
            ) {
                if !out.ends_with("\n\n") {
                    out.push('\n');
                }
            }
            continue;
        }
        if in_tag {
            tag_buf.push(ch);
        } else {
            out.push(ch);
        }
    }

    let decoded = decode_html_entities(&out);
    let lines: Vec<String> = decoded
        .replace('\r', "")
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect();
    lines.join("\n\n")
}

fn extract_xml_attr(tag: &str, attr: &str) -> Option<String> {
    let patterns = [format!("{attr}=\""), format!("{attr}='")];
    for pat in patterns {
        if let Some(pos) = tag.find(&pat) {
            let quote = pat.chars().last().unwrap_or('"');
            let rest = &tag[pos + pat.len()..];
            if let Some(end) = rest.find(quote) {
                return Some(rest[..end].to_string());
            }
        }
    }
    None
}

fn resolve_zip_path(base_dir: &str, href: &str) -> String {
    let clean_href = href.split('#').next().unwrap_or(href).trim();
    if base_dir.is_empty() {
        clean_href.trim_start_matches('/').to_string()
    } else {
        format!("{base_dir}/{clean_href}")
    }
}

fn parse_epub_bytes(file_name: &str, bytes: &[u8]) -> AppResult<ParsedImportedDocument> {
    let mut archive = ZipArchive::new(Cursor::new(bytes))
        .map_err(|e| AppError::ArchiveInvalid(format!("invalid epub zip: {e}")))?;

    // 1. 尝试通过 META-INF/container.xml 找到 OPF 文件与 spine 顺序
    let mut opf_path: Option<String> = None;
    if let Ok(mut container) = archive.by_name("META-INF/container.xml") {
        let mut xml = String::new();
        let _ = container.read_to_string(&mut xml);
        opf_path = extract_xml_attr(&xml, "full-path");
    }

    let mut book_title = strip_extension(file_name);
    let mut ordered_paths: Vec<String> = Vec::new();

    if let Some(ref opf) = opf_path {
        let base_dir = opf.rsplit_once('/').map(|(d, _)| d).unwrap_or("");
        if let Ok(mut opf_file) = archive.by_name(opf) {
            let mut opf_xml = String::new();
            let _ = opf_file.read_to_string(&mut opf_xml);

            if let Some(t) = extract_tag_inner(&opf_xml, "dc:title") {
                book_title = t;
            }

            let mut manifest_hrefs: HashMap<String, String> = HashMap::new();
            for chunk in opf_xml.split('<') {
                let trimmed = chunk.trim();
                if trimmed.starts_with("item ") || trimmed.starts_with("item\n") {
                    if let (Some(id), Some(href)) =
                        (extract_xml_attr(trimmed, "id"), extract_xml_attr(trimmed, "href"))
                    {
                        manifest_hrefs.insert(id, resolve_zip_path(base_dir, &href));
                    }
                } else if trimmed.starts_with("itemref ") || trimmed.starts_with("itemref\n") {
                    if let Some(idref) = extract_xml_attr(trimmed, "idref") {
                        if let Some(path) = manifest_hrefs.get(&idref) {
                            ordered_paths.push(path.clone());
                        }
                    }
                }
            }
        }
    }

    // 回退：若 OPF 缺失或 spine 为空，则按文件名顺序读取所有 xhtml/html 文档
    if ordered_paths.is_empty() {
        for idx in 0..archive.len() {
            if let Ok(file) = archive.by_index(idx) {
                let name = file.name().to_string();
                let lower = name.to_lowercase();
                if (lower.ends_with(".xhtml") || lower.ends_with(".html") || lower.ends_with(".htm"))
                    && !lower.contains("nav.")
                    && !lower.contains("toc.")
                {
                    ordered_paths.push(name);
                }
            }
        }
        ordered_paths.sort();
    }

    let mut chapters = Vec::new();
    for path in ordered_paths {
        let Ok(mut entry) = archive.by_name(&path) else {
            continue;
        };
        let mut html = String::new();
        if entry.read_to_string(&mut html).is_err() {
            continue;
        }
        let heading = extract_tag_inner(&html, "h1")
            .or_else(|| extract_tag_inner(&html, "h2"))
            .or_else(|| extract_tag_inner(&html, "title"));
        let plain = html_to_plain_text(&html);
        if plain.trim().is_empty() {
            continue;
        }
        let chapter_title = heading.unwrap_or_else(|| format!("第 {} 章", chapters.len() + 1));
        chapters.push(ImportedChapter {
            title: chapter_title,
            content: plain,
        });
    }

    if chapters.is_empty() {
        return Err(AppError::ArchiveInvalid(
            "epub contains no readable text chapters".into(),
        ));
    }

    let raw_text = chapters
        .iter()
        .map(|c| {
            if c.content.starts_with(&c.title) {
                c.content.clone()
            } else {
                format!("{}\n\n{}", c.title, c.content)
            }
        })
        .collect::<Vec<_>>()
        .join("\n\n");

    Ok(ParsedImportedDocument {
        title: book_title,
        format: "epub".into(),
        raw_text,
        chapters,
    })
}

fn split_plain_chapters(raw: &str) -> Vec<ImportedChapter> {
    let cleaned = raw.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    let mut chapters: Vec<ImportedChapter> = Vec::new();
    let mut cur_title: Option<String> = None;
    let mut cur_lines: Vec<String> = Vec::new();

    let is_heading = |line: &str| -> bool {
        let t = line.trim();
        if t.is_empty() || t.len() > 96 {
            return false;
        }
        t.starts_with("# ")
            || t.starts_with("## ")
            || (t.starts_with('第') && t.contains('章') && t.chars().count() <= 36)
            || t.starts_with("序章")
            || t.starts_with("楔子")
            || t.to_lowercase().starts_with("chapter ")
    };

    for line in cleaned.lines() {
        if is_heading(line) {
            if !cur_lines.is_empty() {
                let body = cur_lines.join("\n").trim().to_string();
                if !body.is_empty() {
                    chapters.push(ImportedChapter {
                        title: cur_title
                            .take()
                            .unwrap_or_else(|| format!("第 {} 章", chapters.len() + 1)),
                        content: body,
                    });
                }
                cur_lines.clear();
            }
            cur_title = Some(line.trim().trim_start_matches('#').trim().to_string());
        } else {
            cur_lines.push(line.to_string());
        }
    }

    let tail = cur_lines.join("\n").trim().to_string();
    if !tail.is_empty() {
        chapters.push(ImportedChapter {
            title: cur_title.unwrap_or_else(|| format!("第 {} 章", chapters.len() + 1)),
            content: tail,
        });
    }

    chapters
}

pub fn parse_imported_document_bytes(
    file_name: &str,
    bytes: &[u8],
) -> AppResult<ParsedImportedDocument> {
    let lower = file_name.to_lowercase();
    let is_zip_magic = bytes.len() >= 4 && &bytes[..4] == b"PK\x03\x04";
    if lower.ends_with(".epub") || is_zip_magic {
        return parse_epub_bytes(file_name, bytes);
    }

    let format = if lower.ends_with(".md") || lower.ends_with(".markdown") {
        "md"
    } else {
        "txt"
    };
    let text = String::from_utf8_lossy(bytes)
        .trim_start_matches('\u{feff}')
        .replace("\r\n", "\n");
    let chapters = split_plain_chapters(&text);

    Ok(ParsedImportedDocument {
        title: strip_extension(file_name),
        format: format.into(),
        raw_text: text,
        chapters,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    #[test]
    fn parses_minimal_epub_in_spine_order() {
        let mut buf = Cursor::new(Vec::new());
        {
            let mut zip = ZipWriter::new(&mut buf);
            let opts = SimpleFileOptions::default();
            zip.start_file("META-INF/container.xml", opts).unwrap();
            zip.write_all(
                br#"<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>"#,
            )
            .unwrap();
            zip.start_file("OEBPS/content.opf", opts).unwrap();
            zip.write_all(
                r#"<package><metadata><dc:title>雾港旧钟</dc:title></metadata><manifest><item id="c1" href="ch1.xhtml"/><item id="c2" href="ch2.xhtml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>"#.as_bytes(),
            )
            .unwrap();
            zip.start_file("OEBPS/ch1.xhtml", opts).unwrap();
            zip.write_all(
                "<html><body><h1>第一章 雾声</h1><p>渡轮在雾墙里鸣了三声汽笛。</p></body></html>"
                    .as_bytes(),
            )
            .unwrap();
            zip.start_file("OEBPS/ch2.xhtml", opts).unwrap();
            zip.write_all(
                "<html><body><h1>第二章 怀表</h1><p>银壳怀表停在三点十七分。</p></body></html>"
                    .as_bytes(),
            )
            .unwrap();
            zip.finish().unwrap();
        }

        let parsed = parse_imported_document_bytes("sample.epub", &buf.into_inner()).unwrap();
        assert_eq!(parsed.title, "雾港旧钟");
        assert_eq!(parsed.format, "epub");
        assert_eq!(parsed.chapters.len(), 2);
        assert_eq!(parsed.chapters[0].title, "第一章 雾声");
        assert!(parsed.chapters[1].content.contains("三点十七分"));
    }

    #[test]
    fn parses_txt_chapters_cleanly() {
        let raw = "\u{feff}第一章 初遇\n\n雨落在石阶上。\n\n第二章 钥匙\n\n钥匙齿槽里有蜡屑。";
        let parsed = parse_imported_document_bytes("潮汐.txt", raw.as_bytes()).unwrap();
        assert_eq!(parsed.title, "潮汐");
        assert_eq!(parsed.chapters.len(), 2);
        assert_eq!(parsed.chapters[0].title, "第一章 初遇");
        assert_eq!(parsed.chapters[1].title, "第二章 钥匙");
    }
}

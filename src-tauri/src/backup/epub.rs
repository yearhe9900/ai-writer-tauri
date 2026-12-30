use crate::error::{AppError, AppResult};
use crate::storage::repository::LibraryStore;
use chrono::Utc;
use serde_json::Value;
use std::fs;
use std::io::{Cursor, Write};
use uuid::Uuid;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

fn xml_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 16);
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

fn sanitize_filename_segment(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        "untitled".into()
    } else {
        trimmed.chars().take(48).collect()
    }
}

fn render_paragraphs_xhtml(content: &str) -> String {
    let normalized = content.replace("\r\n", "\n");
    let mut html = String::new();
    for para in normalized.split('\n') {
        let trimmed = para.trim();
        if trimmed.is_empty() {
            continue;
        }
        // 分节线处理
        if trimmed.chars().all(|c| matches!(c, '-' | '*' | '—' | '·' | '~' | ' ')) && trimmed.len() >= 3 {
            html.push_str("<hr class=\"scene-break\" />\n");
            continue;
        }
        let body = trimmed.trim_start_matches(['\u{3000}', '\u{2003}', ' ', '\t']);
        html.push_str("<p>");
        html.push_str(&xml_escape(body));
        html.push_str("</p>\n");
    }
    if html.is_empty() {
        html.push_str("<p class=\"empty\">（本章暂无正文）</p>\n");
    }
    html
}

fn extract_chapters(book: &Value, only_finalized: bool) -> Vec<(i64, String, String)> {
    let mut rows: Vec<(i64, String, String)> = book
        .get("chapters")
        .and_then(|v| v.as_array())
        .into_iter()
        .flatten()
        .filter(|c| !only_finalized || c.get("status").and_then(|s| s.as_str()) == Some("finalized"))
        .map(|c| {
            let num = c.get("chapterNumber").and_then(|v| v.as_i64()).unwrap_or(0);
            let title = c
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("未命名章节")
                .to_string();
            let content = c
                .get("content")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            (num, title, content)
        })
        .collect();
    rows.sort_by_key(|(num, _, _)| *num);
    rows
}

fn find_cover_image(library: &LibraryStore, book_id: &str) -> Option<(String, String, Vec<u8>)> {
    let cover_dir = library.book_dir(book_id).ok()?.join("cover");
    if !cover_dir.is_dir() {
        return None;
    }
    for entry in fs::read_dir(&cover_dir).ok()? {
        let entry = entry.ok()?;
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let (media_type, name) = match ext.as_str() {
            "png" => ("image/png", "cover.png"),
            "jpg" | "jpeg" => ("image/jpeg", "cover.jpg"),
            "webp" => ("image/webp", "cover.webp"),
            _ => continue,
        };
        if let Ok(bytes) = fs::read(&path) {
            return Some((name.into(), media_type.into(), bytes));
        }
    }
    None
}

/// 生成标准 EPUB 3.0 电子书字节流（mimetype 无压缩置首、container.xml、OPF、NAV、NCX、可选封面与章节 XHTML）。
pub fn build_epub_bytes(
    library: &LibraryStore,
    book_id: &str,
    only_finalized: bool,
) -> AppResult<(String, Vec<u8>)> {
    let book = library.load_book_full(book_id)?;
    let cover = find_cover_image(library, book_id);
    build_epub_bytes_from_value(&book, cover, only_finalized)
}

pub fn build_epub_bytes_from_value(
    book: &Value,
    cover: Option<(String, String, Vec<u8>)>,
    only_finalized: bool,
) -> AppResult<(String, Vec<u8>)> {
    let title = book
        .get("title")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("未命名作品")
        .to_string();
    let subtitle = book
        .get("setup")
        .and_then(|s| s.get("logline"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| book.get("subtitle").and_then(|v| v.as_str()))
        .unwrap_or("");
    let lang = match book
        .get("setup")
        .and_then(|s| s.get("writingLanguage"))
        .and_then(|v| v.as_str())
    {
        Some("en") => "en",
        _ => "zh-CN",
    };

    let chapters = extract_chapters(book, only_finalized);
    let book_uuid = format!("urn:uuid:{}", Uuid::new_v4());
    let modified = Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();

    let mut buf = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut buf);
        // EPUB 规范要求 mimetype 必须作为第一个条目且 Stored（无压缩）
        let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        let deflated = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

        zip.start_file("mimetype", stored)
            .map_err(|e| AppError::ArchiveInvalid(e.to_string()))?;
        zip.write_all(b"application/epub+zip")?;

        zip.start_file("META-INF/container.xml", deflated)
            .map_err(|e| AppError::ArchiveInvalid(e.to_string()))?;
        zip.write_all(
            br#"<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
"#,
        )?;

        // CSS 排版样式
        let css = r#"body {
  font-family: "Songti SC", "Noto Serif SC", "Source Han Serif SC", Georgia, serif;
  line-height: 1.85;
  margin: 1.2em 1.1em;
  color: #1f1d1a;
}
h1.book-title {
  font-size: 1.8em;
  text-align: center;
  margin: 2em 0 0.6em;
  letter-spacing: 0.06em;
}
p.book-subtitle {
  text-align: center;
  color: #59534b;
  font-size: 0.95em;
  text-indent: 0;
  margin: 0 1.5em 2em;
}
h2.chapter-heading {
  font-size: 1.35em;
  margin: 1.2em 0 1.1em;
  padding-bottom: 0.4em;
  border-bottom: 1px solid #d9d3c7;
}
p {
  text-indent: 2em;
  margin: 0 0 0.85em;
}
p.empty {
  text-indent: 0;
  color: #847d73;
  text-align: center;
}
hr.scene-break {
  border: 0;
  border-top: 1px solid #cfc7b8;
  width: 36%;
  margin: 1.6em auto;
}
.cover-page {
  text-align: center;
  margin: 0;
}
.cover-page img {
  max-width: 100%;
  max-height: 92vh;
}
"#;
        zip.start_file("OEBPS/styles.css", deflated)
            .map_err(|e| AppError::ArchiveInvalid(e.to_string()))?;
        zip.write_all(css.as_bytes())?;

        // 扉页
        let title_xhtml = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="{lang}">
<head>
  <meta charset="UTF-8" />
  <title>{esc_title}</title>
  <link rel="stylesheet" type="text/css" href="styles.css" />
</head>
<body>
  <h1 class="book-title">{esc_title}</h1>
  {sub_html}
</body>
</html>
"#,
            esc_title = xml_escape(&title),
            sub_html = if subtitle.trim().is_empty() {
                String::new()
            } else {
                format!("<p class=\"book-subtitle\">{}</p>", xml_escape(subtitle))
            }
        );
        zip.start_file("OEBPS/title.xhtml", deflated)
            .map_err(|e| AppError::ArchiveInvalid(e.to_string()))?;
        zip.write_all(title_xhtml.as_bytes())?;

        // 可选封面图片与封面页
        let mut manifest_items = vec![
            r#"    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>"#.to_string(),
            r#"    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>"#.to_string(),
            r#"    <item id="css" href="styles.css" media-type="text/css"/>"#.to_string(),
            r#"    <item id="titlepage" href="title.xhtml" media-type="application/xhtml+xml"/>"#.to_string(),
        ];
        let mut spine_items = Vec::new();
        let mut nav_links = Vec::new();
        let mut ncx_points = Vec::new();
        let mut play_order = 1usize;

        if let Some((ref img_name, ref media_type, ref img_bytes)) = cover {
            zip.start_file(format!("OEBPS/images/{img_name}"), deflated)
                .map_err(|e| AppError::ArchiveInvalid(e.to_string()))?;
            zip.write_all(img_bytes)?;

            let cover_xhtml = format!(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="{lang}">
<head>
  <meta charset="UTF-8" />
  <title>封面</title>
  <link rel="stylesheet" type="text/css" href="styles.css" />
</head>
<body class="cover-page">
  <img src="images/{img_name}" alt="{esc_title}" />
</body>
</html>
"#,
                esc_title = xml_escape(&title)
            );
            zip.start_file("OEBPS/cover.xhtml", deflated)
                .map_err(|e| AppError::ArchiveInvalid(e.to_string()))?;
            zip.write_all(cover_xhtml.as_bytes())?;

            manifest_items.push(format!(
                r#"    <item id="cover-image" href="images/{img_name}" media-type="{media_type}" properties="cover-image"/>"#
            ));
            manifest_items.push(
                r#"    <item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>"#
                    .to_string(),
            );
            spine_items.push(r#"    <itemref idref="cover"/>"#.to_string());
        }

        spine_items.push(r#"    <itemref idref="titlepage"/>"#.to_string());
        nav_links.push(format!(
            r#"      <li><a href="title.xhtml">{}</a></li>"#,
            xml_escape(&title)
        ));
        ncx_points.push(format!(
            r#"    <navPoint id="navPoint-{play_order}" playOrder="{play_order}">
      <navLabel><text>{}</text></navLabel>
      <content src="title.xhtml"/>
    </navPoint>"#,
            xml_escape(&title)
        ));
        play_order += 1;

        for (idx, (ch_num, ch_title, content)) in chapters.iter().enumerate() {
            let item_id = format!("ch{:04}", idx + 1);
            let href = format!("{item_id}.xhtml");
            let full_heading = if lang == "en" {
                format!("Chapter {ch_num}: {ch_title}")
            } else {
                format!("第 {ch_num} 章 · {ch_title}")
            };
            let body_html = render_paragraphs_xhtml(content);
            let ch_xhtml = format!(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="{lang}">
<head>
  <meta charset="UTF-8" />
  <title>{esc_heading}</title>
  <link rel="stylesheet" type="text/css" href="styles.css" />
</head>
<body>
  <h2 class="chapter-heading">{esc_heading}</h2>
  {body_html}
</body>
</html>
"#,
                esc_heading = xml_escape(&full_heading)
            );
            zip.start_file(format!("OEBPS/{href}"), deflated)
                .map_err(|e| AppError::ArchiveInvalid(e.to_string()))?;
            zip.write_all(ch_xhtml.as_bytes())?;

            manifest_items.push(format!(
                r#"    <item id="{item_id}" href="{href}" media-type="application/xhtml+xml"/>"#
            ));
            spine_items.push(format!(r#"    <itemref idref="{item_id}"/>"#));
            nav_links.push(format!(
                r#"      <li><a href="{href}">{}</a></li>"#,
                xml_escape(&full_heading)
            ));
            ncx_points.push(format!(
                r#"    <navPoint id="navPoint-{play_order}" playOrder="{play_order}">
      <navLabel><text>{}</text></navLabel>
      <content src="{href}"/>
    </navPoint>"#,
                xml_escape(&full_heading)
            ));
            play_order += 1;
        }

        // EPUB 3 Navigation Document
        let nav_xhtml = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="{lang}">
<head>
  <meta charset="UTF-8" />
  <title>目录</title>
  <link rel="stylesheet" type="text/css" href="styles.css" />
</head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>目录</h1>
    <ol>
{links}
    </ol>
  </nav>
</body>
</html>
"#,
            links = nav_links.join("\n")
        );
        zip.start_file("OEBPS/nav.xhtml", deflated)
            .map_err(|e| AppError::ArchiveInvalid(e.to_string()))?;
        zip.write_all(nav_xhtml.as_bytes())?;

        // EPUB 2 兼容 NCX 目录
        let toc_ncx = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="{book_uuid}"/>
    <meta name="dtb:depth" content="1"/>
  </head>
  <docTitle><text>{esc_title}</text></docTitle>
  <navMap>
{points}
  </navMap>
</ncx>
"#,
            esc_title = xml_escape(&title),
            points = ncx_points.join("\n")
        );
        zip.start_file("OEBPS/toc.ncx", deflated)
            .map_err(|e| AppError::ArchiveInvalid(e.to_string()))?;
        zip.write_all(toc_ncx.as_bytes())?;

        // OPF Package Document
        let cover_meta = if cover.is_some() {
            r#"    <meta name="cover" content="cover-image"/>"#
        } else {
            ""
        };
        let content_opf = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="BookId">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="BookId">{book_uuid}</dc:identifier>
    <dc:title>{esc_title}</dc:title>
    <dc:language>{lang}</dc:language>
    <dc:creator>Inkwell Studio Author</dc:creator>
    <meta property="dcterms:modified">{modified}</meta>
{cover_meta}
  </metadata>
  <manifest>
{manifest}
  </manifest>
  <spine toc="ncx">
{spine}
  </spine>
</package>
"#,
            esc_title = xml_escape(&title),
            manifest = manifest_items.join("\n"),
            spine = spine_items.join("\n"),
        );
        zip.start_file("OEBPS/content.opf", deflated)
            .map_err(|e| AppError::ArchiveInvalid(e.to_string()))?;
        zip.write_all(content_opf.as_bytes())?;

        zip.finish()
            .map_err(|e| AppError::ArchiveInvalid(e.to_string()))?;
    }

    Ok((title, buf.into_inner()))
}

/// 生成分章 Markdown ZIP 打包（含 README 目录索引与逐章独立 .md 文件）。
pub fn build_split_chapters_zip_bytes(
    library: &LibraryStore,
    book_id: &str,
    only_finalized: bool,
) -> AppResult<(String, Vec<u8>)> {
    let book = library.load_book_full(book_id)?;
    build_split_chapters_zip_from_value(&book, only_finalized)
}

pub fn build_split_chapters_zip_from_value(
    book: &Value,
    only_finalized: bool,
) -> AppResult<(String, Vec<u8>)> {
    let title = book
        .get("title")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("未命名作品")
        .to_string();
    let chapters = extract_chapters(book, only_finalized);

    let mut buf = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut buf);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

        let mut readme = vec![format!("# {title}\n"), "## 目录".to_string()];
        for (ch_num, ch_title, content) in &chapters {
            let safe_ch = sanitize_filename_segment(ch_title);
            let file_name = format!("chapters/{ch_num:03}-{safe_ch}.md");
            readme.push(format!("- [第 {ch_num} 章 · {ch_title}](./{file_name})"));

            let md = format!("# 第 {ch_num} 章 · {ch_title}\n\n{content}\n");
            zip.start_file(&file_name, opts)
                .map_err(|e| AppError::ArchiveInvalid(e.to_string()))?;
            zip.write_all(md.as_bytes())?;
        }

        zip.start_file("README.md", opts)
            .map_err(|e| AppError::ArchiveInvalid(e.to_string()))?;
        zip.write_all(readme.join("\n").as_bytes())?;

        zip.finish()
            .map_err(|e| AppError::ArchiveInvalid(e.to_string()))?;
    }

    Ok((title, buf.into_inner()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backup::importer::parse_imported_document_bytes;
    use serde_json::json;

    #[test]
    fn builds_valid_epub_roundtrip_and_split_zip() {
        let book = json!({
            "id": "b1",
            "title": "雾城钟声",
            "subtitle": "潮汐悬疑长篇",
            "setup": { "writingLanguage": "zh", "logline": "一座大雾笼罩的港口老城" },
            "chapters": [
                { "chapterNumber": 1, "title": "初雾", "status": "finalized", "content": "　　夜雾漫过码头。\n\n---\n\n　　钟声响了。" },
                { "chapterNumber": 2, "title": "旧账", "status": "draft", "content": "　　抽屉里有半页账单。" }
            ]
        });

        let (title, epub_bytes) = build_epub_bytes_from_value(&book, None, false).unwrap();
        assert_eq!(title, "雾城钟声");
        assert!(epub_bytes.len() > 200);

        // 用已有 EPUB 导入器反向验证生成的 EPUB 结构可被标准解析
        let parsed = parse_imported_document_bytes("雾城钟声.epub", &epub_bytes).unwrap();
        assert!(parsed.raw_text.contains("夜雾漫过码头"));
        assert!(parsed.raw_text.contains("抽屉里有半页账单"));

        // 仅定稿过滤验证
        let (_, final_only_zip) = build_split_chapters_zip_from_value(&book, true).unwrap();
        let mut archive = zip::ZipArchive::new(Cursor::new(final_only_zip)).unwrap();
        assert_eq!(archive.len(), 2); // README.md + 001-初雾.md
        assert!(archive.by_name("README.md").is_ok());
    }
}

export interface TextMatchSpan {
  start: number;
  end: number;
}

export interface SearchableChapterLike {
  chapterNumber: number;
  title: string;
  status: 'planned' | 'draft' | 'reopened' | 'finalized';
  content: string;
}

export interface CrossChapterMatch {
  chapterNumber: number;
  chapterTitle: string;
  chapterStatus: SearchableChapterLike['status'];
  matchIndexInChapter: number;
  start: number;
  end: number;
  previewBefore: string;
  matchText: string;
  previewAfter: string;
}

export interface CrossChapterSearchResult {
  matches: CrossChapterMatch[];
  matchedChapters: number;
  editableMatchCount: number;
  editableChapterCount: number;
  finalizedMatchCount: number;
  finalizedChapterCount: number;
}

export interface CrossChapterReplaceResult {
  updatedChapters: Array<{ chapterNumber: number; content: string; count: number }>;
  totalReplaced: number;
  updatedChapterCount: number;
  skippedFinalizedChapters: number;
  skippedFinalizedMatches: number;
}

/**
 * 不重叠查找全部命中区间（与「全部替换」口径一致）。
 */
export function findNonOverlappingMatches(text: string, query: string): TextMatchSpan[] {
  if (!query || !text) return [];
  const spans: TextMatchSpan[] = [];
  let cursor = 0;
  while (cursor <= text.length - query.length) {
    const idx = text.indexOf(query, cursor);
    if (idx === -1) break;
    spans.push({ start: idx, end: idx + query.length });
    cursor = idx + query.length;
  }
  return spans;
}

function buildInlineContext(
  text: string,
  start: number,
  end: number,
  radius = 22,
): { before: string; after: string } {
  const rawBefore = text.slice(Math.max(0, start - radius), start).replace(/\s+/g, ' ');
  const rawAfter = text.slice(end, Math.min(text.length, end + radius)).replace(/\s+/g, ' ');
  return {
    before: start > radius ? `…${rawBefore}` : rawBefore,
    after: end + radius < text.length ? `${rawAfter}…` : rawAfter,
  };
}

/**
 * 全书跨章查找：按章号升序返回所有不重叠命中及单行上下文预览，并统计可编辑章与已定稿章命中数。
 */
export function findMatchesAcrossChapters(
  chapters: SearchableChapterLike[],
  query: string,
): CrossChapterSearchResult {
  if (!query) {
    return {
      matches: [],
      matchedChapters: 0,
      editableMatchCount: 0,
      editableChapterCount: 0,
      finalizedMatchCount: 0,
      finalizedChapterCount: 0,
    };
  }
  const sorted = [...chapters].sort((a, b) => a.chapterNumber - b.chapterNumber);
  const matches: CrossChapterMatch[] = [];
  let matchedChapters = 0;
  let editableMatchCount = 0;
  let editableChapterCount = 0;
  let finalizedMatchCount = 0;
  let finalizedChapterCount = 0;

  for (const ch of sorted) {
    const spans = findNonOverlappingMatches(ch.content, query);
    if (spans.length === 0) continue;
    matchedChapters += 1;
    if (ch.status === 'finalized') {
      finalizedChapterCount += 1;
      finalizedMatchCount += spans.length;
    } else {
      editableChapterCount += 1;
      editableMatchCount += spans.length;
    }
    spans.forEach((span, idx) => {
      const ctx = buildInlineContext(ch.content, span.start, span.end);
      matches.push({
        chapterNumber: ch.chapterNumber,
        chapterTitle: ch.title,
        chapterStatus: ch.status,
        matchIndexInChapter: idx,
        start: span.start,
        end: span.end,
        previewBefore: ctx.before,
        matchText: ch.content.slice(span.start, span.end),
        previewAfter: ctx.after,
      });
    });
  }

  return {
    matches,
    matchedChapters,
    editableMatchCount,
    editableChapterCount,
    finalizedMatchCount,
    finalizedChapterCount,
  };
}

/**
 * 全书跨章安全替换：仅替换未定稿章节，自动跳过已定稿不可变快照并统计跳过数量。
 */
export function replaceAcrossEditableChapters(
  chapters: SearchableChapterLike[],
  query: string,
  replacement: string,
): CrossChapterReplaceResult {
  if (!query) {
    return {
      updatedChapters: [],
      totalReplaced: 0,
      updatedChapterCount: 0,
      skippedFinalizedChapters: 0,
      skippedFinalizedMatches: 0,
    };
  }

  const updatedChapters: Array<{ chapterNumber: number; content: string; count: number }> = [];
  let totalReplaced = 0;
  let skippedFinalizedChapters = 0;
  let skippedFinalizedMatches = 0;

  for (const ch of chapters) {
    const spans = findNonOverlappingMatches(ch.content, query);
    if (spans.length === 0) continue;
    if (ch.status === 'finalized') {
      skippedFinalizedChapters += 1;
      skippedFinalizedMatches += spans.length;
      continue;
    }
    const nextContent = ch.content.split(query).join(replacement);
    updatedChapters.push({
      chapterNumber: ch.chapterNumber,
      content: nextContent,
      count: spans.length,
    });
    totalReplaced += spans.length;
  }

  return {
    updatedChapters,
    totalReplaced,
    updatedChapterCount: updatedChapters.length,
    skippedFinalizedChapters,
    skippedFinalizedMatches,
  };
}

/**
 * 判断某一行是否为分节线或 Markdown 标题行（不参与中文段首两字缩进）。
 */
const DIVIDER_RE = /^\s*([-*＊※◇◆—·~～=＝_＿]\s*){3,}$/;
const HEADING_LINE_RE = /^\s*#{1,6}\s+/;

export function isDividerOrHeadingLine(line: string): boolean {
  if (!line.trim()) return true;
  return DIVIDER_RE.test(line) || HEADING_LINE_RE.test(line);
}

/**
 * 整理正文中文首行缩进：仅为未缩进的自然段补齐两个全角空格（U+3000），
 * 跳过分节线、# 标题行和已有空白缩进的段落。
 */
export function normalizeChineseParagraphIndent(content: string): string {
  return content
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => {
      if (isDividerOrHeadingLine(line)) return line;
      if (/^[\u3000\u2003\t ]/.test(line)) return line;
      return `　　${line}`;
    })
    .join('\n');
}

/**
 * 提取选区后文的第一句作为「续写停止锚点」，防止模型把后文已写内容重复一遍。
 */
export function extractFollowingStopAnchor(content: string, selEnd: number): string | undefined {
  const after = content.slice(selEnd).trimStart();
  if (!after) return undefined;
  const firstLine = after.split('\n').find((l) => l.trim().length > 0)?.trim() ?? '';
  if (!firstLine) return undefined;
  const sentenceEnd = firstLine.search(/[。！？!?…]/);
  if (sentenceEnd !== -1 && sentenceEnd < 80) {
    return firstLine.slice(0, sentenceEnd + 1);
  }
  return firstLine.slice(0, 60);
}

/**
 * 智能拼接选区续写：保留用户选中的原文，将续写作为独立段落或自然衔接插入选区之后；
 * 若选区停在段中（后方紧跟同一段剩余文字），自动把后半段另起一段并补齐段首缩进。
 */
export function applyContinuationInsert(
  content: string,
  selStart: number,
  selEnd: number,
  generated: string,
): string {
  const cleanGen = generated.trim();
  if (!cleanGen) return content;

  // 推断附近段落使用的缩进与段间空行风格
  const before = content.slice(0, selEnd);
  const after = content.slice(selEnd);
  const usesDoubleNewline = /\n\n/.test(content);
  const paraSep = usesDoubleNewline ? '\n\n' : '\n';

  const currentLineStart = content.lastIndexOf('\n', Math.max(0, selStart - 1)) + 1;
  const currentLine = content.slice(currentLineStart, selEnd);
  const indentMatch = currentLine.match(/^([\u3000\u2003]+)/);
  const indent = indentMatch ? indentMatch[1] : '　　';

  const formattedGen = cleanGen
    .replace(/\r\n/g, '\n')
    .split(/\n+/)
    .map((p) => {
      const trimmed = p.trim();
      if (!trimmed) return '';
      if (isDividerOrHeadingLine(trimmed)) return trimmed;
      return `${indent}${trimmed.replace(/^[\u3000\u2003\s]+/, '')}`;
    })
    .filter(Boolean)
    .join(paraSep);

  // 如果选区在段中（after 以非换行文本开头），将剩余后半句另起一段并补齐缩进
  const midParagraph = after.length > 0 && !after.startsWith('\n');
  if (midParagraph) {
    const trimmedAfter = after.replace(/^[ \t\u3000\u2003]+/, '');
    const afterFirstLineEnd = trimmedAfter.indexOf('\n');
    const firstRest =
      afterFirstLineEnd === -1 ? trimmedAfter : trimmedAfter.slice(0, afterFirstLineEnd);
    const tailRest = afterFirstLineEnd === -1 ? '' : trimmedAfter.slice(afterFirstLineEnd);
    const nextAfter = isDividerOrHeadingLine(firstRest)
      ? `${firstRest}${tailRest}`
      : `${indent}${firstRest}${tailRest}`;
    return `${before.trimEnd()}${paraSep}${formattedGen}${paraSep}${nextAfter}`;
  }

  const leadingBefore = before.replace(/[ \t]+$/, '');
  const trimmedAfter = after.replace(/^\n+/, '');
  return trimmedAfter
    ? `${leadingBefore}${paraSep}${formattedGen}${paraSep}${trimmedAfter}`
    : `${leadingBefore}${paraSep}${formattedGen}`;
}

export interface TextMatchSpan {
  start: number;
  end: number;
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

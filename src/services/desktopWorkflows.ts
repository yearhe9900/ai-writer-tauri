import { DiffBlock, ReviewIssue } from '../types/novel';
import { uid } from '../utils/format';

/**
 * 将正文按双换行切成 [P1]..[Pn] 编号段落文本，供 Rust 段落补丁工作流使用。
 */
export function formatNumberedParagraphs(text: string): string {
  return text
    .split(/\n\n+/)
    .map((s) => s.replace(/\r/g, ''))
    .filter((s) => s.trim().length > 0)
    .map((p, idx) => `[P${idx + 1}] ${p}`)
    .join('\n\n');
}

/**
 * 从作品 mustAppearRules 文本中按目标章号提取【第N章必现】规则行。
 */
export function extractMustAppearForChapter(raw: string, chapterNumber: number): string[] {
  if (!raw.trim()) return [];
  const marker = new RegExp(`第\\s*${chapterNumber}\\s*章必现`);
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && marker.test(line));
}

/**
 * 从模型输出中稳健提取 JSON 对象或数组（兼容 ```json 代码块与前后说明文字）。
 */
export function extractJsonValue<T = unknown>(raw: string): T | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;

  try {
    return JSON.parse(candidate) as T;
  } catch {
    // try outermost object / array slice
  }

  const objStart = candidate.indexOf('{');
  const objEnd = candidate.lastIndexOf('}');
  if (objStart >= 0 && objEnd > objStart) {
    try {
      return JSON.parse(candidate.slice(objStart, objEnd + 1)) as T;
    } catch {
      // fall through
    }
  }

  const arrStart = candidate.indexOf('[');
  const arrEnd = candidate.lastIndexOf(']');
  if (arrStart >= 0 && arrEnd > arrStart) {
    try {
      return JSON.parse(candidate.slice(arrStart, arrEnd + 1)) as T;
    } catch {
      // fall through
    }
  }

  return null;
}

export function parseReviewIssuesFromText(raw: string): ReviewIssue[] {
  const parsed = extractJsonValue<
    | Array<{
        severity?: string;
        category?: string;
        summary?: string;
        suggestion?: string;
        quote?: string;
      }>
    | {
        issues?: Array<{
          severity?: string;
          category?: string;
          summary?: string;
          suggestion?: string;
          quote?: string;
        }>;
      }
  >(raw);

  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.issues)
      ? parsed.issues
      : null;

  if (list && list.length > 0) {
    return list
      .filter((item) => item && (item.summary || item.suggestion))
      .map((item) => ({
        id: uid('rev'),
        severity:
          item.severity === 'high' || item.severity === 'low' ? item.severity : 'medium',
        category: String(item.category || '连贯性与视角'),
        summary: String(item.summary || item.suggestion || '').trim(),
        suggestion: String(item.suggestion || '建议结合本章蓝图与前文复核调整。').trim(),
        quote: item.quote ? String(item.quote).trim() : undefined,
        selected: true,
        source: 'ai' as const,
      }));
  }

  // 非 JSON 纯文本兜底：按行拆为可勾选审稿意见，确保作者仍可进入补丁闭环
  const cleaned = raw.trim();
  if (!cleaned) return [];
  return [
    {
      id: uid('rev'),
      severity: 'medium',
      category: 'AI 审稿建议',
      summary: cleaned.length > 180 ? `${cleaned.slice(0, 180)}…` : cleaned,
      suggestion: cleaned,
      selected: true,
      source: 'ai',
    },
  ];
}

export interface ParsedPatchPayload {
  edits: Array<{
    op: 'replace' | 'insert_after' | 'delete';
    p: number;
    text?: string;
    for?: string[];
  }>;
  skipped: Array<{ id: string; reason: string }>;
}

export function parsePatchPayloadFromText(raw: string): ParsedPatchPayload | null {
  const parsed = extractJsonValue<{
    edits?: Array<{ op?: string; p?: number; text?: string; for?: string[] }>;
    skipped?: Array<{ id?: string; reason?: string }>;
  }>(raw);
  if (!parsed || !Array.isArray(parsed.edits)) return null;

  const edits: ParsedPatchPayload['edits'] = [];
  for (const e of parsed.edits) {
    if (
      (e.op === 'replace' || e.op === 'insert_after' || e.op === 'delete') &&
      typeof e.p === 'number' &&
      Number.isInteger(e.p) &&
      e.p >= 1
    ) {
      edits.push({
        op: e.op,
        p: e.p,
        text: typeof e.text === 'string' ? e.text : undefined,
        for: Array.isArray(e.for) ? e.for.map(String) : [],
      });
    }
  }
  const skipped: ParsedPatchPayload['skipped'] = Array.isArray(parsed.skipped)
    ? parsed.skipped
        .filter((s) => s && typeof s.id === 'string')
        .map((s) => ({
          id: String(s.id),
          reason: String(s.reason ?? ''),
        }))
    : [];

  return { edits, skipped };
}

export function mapRustPatchBlocksToDiffBlocks(
  blocks: Array<{
    kind: string;
    paragraphIndex: number;
    original: string;
    revised: string;
    forIds: string[];
  }>,
): DiffBlock[] {
  return blocks.map((b) => {
    const kind: DiffBlock['kind'] =
      b.kind === 'changed' || b.kind === 'added' || b.kind === 'removed' ? b.kind : 'same';
    return {
      id: uid('diff'),
      kind,
      paragraphIndex: b.paragraphIndex,
      original: b.original,
      revised: b.revised,
      choice: kind === 'removed' ? 'original' : 'revised',
      forIssueIds: b.forIds,
    };
  });
}

export interface ParsedRecheckResult {
  id: string;
  status: 'fixed' | 'unfixed' | 'uncertain';
  note: string;
}

export function parseRecheckResultsFromText(
  raw: string,
  expectedIssues: ReviewIssue[],
): ParsedRecheckResult[] {
  const parsed = extractJsonValue<
    | Array<{ id?: string; status?: string; note?: string }>
    | { results?: Array<{ id?: string; status?: string; note?: string }> }
  >(raw);
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.results)
      ? parsed.results
      : [];

  return expectedIssues.map((issue) => {
    const matched = list.find((item) => item.id === issue.id);
    if (
      matched &&
      (matched.status === 'fixed' ||
        matched.status === 'unfixed' ||
        matched.status === 'uncertain')
    ) {
      return {
        id: issue.id,
        status: matched.status,
        note: String(matched.note ?? ''),
      };
    }
    return {
      id: issue.id,
      status: 'uncertain' as const,
      note: '模型未明确返回逐条状态，请作者人工复核。',
    };
  });
}

export interface ParsedBlueprintCheckResult {
  chapterNumber: number;
  category: 'ok' | 'continuity' | 'epistemic_leak';
  finding: string;
}

export function parseBlueprintCheckFromText(
  raw: string,
  chapterNumbers: number[],
): ParsedBlueprintCheckResult[] {
  const parsed = extractJsonValue<
    | Array<{ chapterNumber?: number; category?: string; finding?: string }>
    | { results?: Array<{ chapterNumber?: number; category?: string; finding?: string }> }
  >(raw);
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.results)
      ? parsed.results
      : [];

  if (list.length > 0) {
    return list
      .filter((x) => typeof x.chapterNumber === 'number')
      .map((x) => ({
        chapterNumber: Number(x.chapterNumber),
        category:
          x.category === 'epistemic_leak' || x.category === 'continuity'
            ? x.category
            : 'ok',
        finding: String(x.finding ?? '').trim(),
      }));
  }

  const summary = raw.trim();
  if (!summary) return [];
  return chapterNumbers.map((num) => ({
    chapterNumber: num,
    category: 'ok' as const,
    finding: summary,
  }));
}

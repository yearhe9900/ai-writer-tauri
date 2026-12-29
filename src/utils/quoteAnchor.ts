import { ReviewIssue } from '../types/novel';

export interface QuoteAnchorMatch {
  start: number;
  end: number;
  exact: boolean;
}

function normalizeChar(ch: string): string {
  if (/\s/.test(ch)) return '';
  if (ch === '“' || ch === '”' || ch === '「' || ch === '」' || ch === '『' || ch === '』' || ch === '"') {
    return '"';
  }
  if (ch === '‘' || ch === '’' || ch === "'") {
    return "'";
  }
  return ch;
}

function buildNormalizedWithMap(text: string): { norm: string; indexMap: number[] } {
  let norm = '';
  const indexMap: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const n = normalizeChar(text[i]);
    if (n) {
      norm += n;
      indexMap.push(i);
    }
  }
  return { norm, indexMap };
}

/**
 * 宽松引文唯一锚定（ADR-0031 决定 9）：
 * 1. 先尝试精确匹配（要求在正文中唯一出现）；
 * 2. 精确未命中时，忽略引号样式（""/“”/「」等）与空白/换行后做字符严格比对，
 *    仅当归一化后在正文中唯一出现时返回对应的原文真实 [start, end] 区间。
 */
export function locateQuoteRelaxed(content: string, quote: string): QuoteAnchorMatch | null {
  const q = quote.trim();
  if (!q || !content) return null;

  const exactFirst = content.indexOf(q);
  if (exactFirst !== -1) {
    const exactLast = content.lastIndexOf(q);
    if (exactFirst === exactLast) {
      return { start: exactFirst, end: exactFirst + q.length, exact: true };
    }
    return null;
  }

  const normQ = buildNormalizedWithMap(q).norm;
  if (normQ.length < 2) return null;

  const { norm, indexMap } = buildNormalizedWithMap(content);
  const first = norm.indexOf(normQ);
  if (first === -1) return null;
  const last = norm.lastIndexOf(normQ);
  if (first !== last) return null;

  const start = indexMap[first];
  const end = indexMap[first + normQ.length - 1] + 1;
  return { start, end, exact: false };
}

/**
 * 审稿意见后处理：
 * - 若某条意见的引文在本章找不到，但能在上一章正文中定位到，则标记为「上一章错引」并默认取消勾选；
 * - 若在本章通过宽松比对锚定成功，把 quote 规范回本章原文，方便后续段落补丁定位。
 */
export function classifyReviewQuotes(
  issues: ReviewIssue[],
  currentContent: string,
  prevChapterContent?: string,
  prevChapterNumber?: number,
): ReviewIssue[] {
  return issues.map((issue) => {
    if (!issue.quote?.trim()) return issue;
    const hitCurrent = locateQuoteRelaxed(currentContent, issue.quote);
    if (hitCurrent) {
      const canonicalQuote = currentContent.slice(hitCurrent.start, hitCurrent.end);
      return { ...issue, quote: canonicalQuote };
    }
    if (prevChapterContent && locateQuoteRelaxed(prevChapterContent, issue.quote)) {
      return {
        ...issue,
        selected: false,
        previousChapterSource: prevChapterNumber,
      };
    }
    return issue;
  });
}

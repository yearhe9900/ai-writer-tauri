import { DiffBlock, ReviewIssue, SkippedReviewNote } from '../types/novel';
import { uid } from './format';

export interface IndexedParagraph {
  index: number; // 1-based P1..Pn
  text: string;
}

export interface ParagraphPatchEdit {
  op: 'replace' | 'insert_after' | 'delete';
  p: number;
  text?: string;
  forIds?: string[];
}

export function indexParagraphs(text: string): IndexedParagraph[] {
  return text
    .split(/\n{2,}/)
    .map((raw) => raw.replace(/\r/g, ''))
    .filter((p) => p.trim().length > 0)
    .map((p, i) => ({ index: i + 1, text: p }));
}

function preserveLeadingIndent(original: string, revised: string): string {
  const indentMatch = original.match(/^[ \t\u3000]+/);
  const cleaned = revised.replace(/^\s*\[P?\d+\]\s*/i, '');
  if (indentMatch && !/^[ \t\u3000]/.test(cleaned)) {
    return indentMatch[0] + cleaned;
  }
  return cleaned;
}

/**
 * 独立实现的段落级补丁应用器：
 * - 未命中段落字节级原样保留（含全角空格缩进）
 * - 作者意见与重开意见禁止进入 skipped
 */
export function applyParagraphPatch(
  originalText: string,
  edits: ParagraphPatchEdit[],
  skipped: SkippedReviewNote[],
  issues: ReviewIssue[],
): { blocks: DiffBlock[]; skippedNotes: SkippedReviewNote[]; error?: string } {
  const protectedIds = new Set(
    issues
      .filter((i) => i.source === 'author' || i.authorReopened)
      .map((i) => i.id),
  );
  const validSkipped = skipped.filter((s) => !protectedIds.has(s.id));

  const paras = indexParagraphs(originalText);
  const replaceMap = new Map<number, ParagraphPatchEdit>();
  const deleteMap = new Map<number, ParagraphPatchEdit>();
  const insertAfterMap = new Map<number, ParagraphPatchEdit[]>();

  for (const edit of edits) {
    if (edit.op === 'replace') replaceMap.set(edit.p, edit);
    else if (edit.op === 'delete') deleteMap.set(edit.p, edit);
    else if (edit.op === 'insert_after') {
      const list = insertAfterMap.get(edit.p) ?? [];
      list.push(edit);
      insertAfterMap.set(edit.p, list);
    }
  }

  const blocks: DiffBlock[] = [];
  const headInserts = insertAfterMap.get(0) ?? [];
  for (const ins of headInserts) {
    blocks.push({
      id: uid('diff'),
      kind: 'added',
      paragraphIndex: 0,
      forIssueIds: ins.forIds,
      original: '',
      revised: ins.text ?? '',
      choice: 'revised',
    });
  }

  for (const para of paras) {
    const del = deleteMap.get(para.index);
    const rep = replaceMap.get(para.index);
    if (del) {
      blocks.push({
        id: uid('diff'),
        kind: 'removed',
        paragraphIndex: para.index,
        forIssueIds: del.forIds,
        original: para.text,
        revised: '',
        choice: 'original',
      });
    } else if (rep) {
      const nextText = preserveLeadingIndent(para.text, rep.text ?? para.text);
      blocks.push({
        id: uid('diff'),
        kind: nextText === para.text ? 'same' : 'changed',
        paragraphIndex: para.index,
        forIssueIds: rep.forIds,
        original: para.text,
        revised: nextText,
        choice: 'revised',
      });
    } else {
      blocks.push({
        id: uid('diff'),
        kind: 'same',
        paragraphIndex: para.index,
        original: para.text,
        revised: para.text,
        choice: 'revised',
      });
    }

    const afters = insertAfterMap.get(para.index) ?? [];
    for (const ins of afters) {
      blocks.push({
        id: uid('diff'),
        kind: 'added',
        paragraphIndex: para.index,
        forIssueIds: ins.forIds,
        original: '',
        revised: ins.text ?? '',
        choice: 'revised',
      });
    }
  }

  return { blocks, skippedNotes: validSkipped };
}

/**
 * 审后正文漂移筛选：若 B !== A，仅保留在 B 中仍能唯一定位或无引文的意见
 */
export function filterSurvivingIssuesForDrift(
  issues: ReviewIssue[],
  currentContent: string,
): { surviving: ReviewIssue[]; droppedCount: number } {
  const surviving: ReviewIssue[] = [];
  let droppedCount = 0;

  for (const issue of issues) {
    if (!issue.selected) continue;
    if (!issue.quote) {
      surviving.push(issue);
      continue;
    }
    const first = currentContent.indexOf(issue.quote);
    const last = currentContent.lastIndexOf(issue.quote);
    if (first !== -1 && first === last) {
      surviving.push(issue);
    } else {
      droppedCount += 1;
    }
  }

  return { surviving, droppedCount };
}

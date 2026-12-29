import { DiffBlock } from '../types/novel';
import { uid } from './format';

function splitParagraphs(text: string): string[] {
  return text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
}

/**
 * 轻量段落级差异计算：用于修稿与批注统一修改的逐段审阅。
 * 纯前端独立实现，零第三方依赖。
 */
export function buildParagraphDiff(originalText: string, revisedText: string): DiffBlock[] {
  const orig = splitParagraphs(originalText);
  const rev = splitParagraphs(revisedText);
  const maxLen = Math.max(orig.length, rev.length);
  const blocks: DiffBlock[] = [];

  for (let i = 0; i < maxLen; i += 1) {
    const o = orig[i];
    const r = rev[i];
    if (o !== undefined && r !== undefined) {
      if (o === r) {
        blocks.push({
          id: uid('diff'),
          kind: 'same',
          original: o,
          revised: r,
          choice: 'revised',
        });
      } else {
        blocks.push({
          id: uid('diff'),
          kind: 'changed',
          original: o,
          revised: r,
          choice: 'revised',
        });
      }
    } else if (o === undefined && r !== undefined) {
      blocks.push({
        id: uid('diff'),
        kind: 'added',
        original: '',
        revised: r,
        choice: 'revised',
      });
    } else if (o !== undefined && r === undefined) {
      blocks.push({
        id: uid('diff'),
        kind: 'removed',
        original: o,
        revised: '',
        choice: 'original',
      });
    }
  }

  return blocks;
}

export function mergeDiffBlocks(blocks: DiffBlock[]): string {
  const out: string[] = [];
  for (const b of blocks) {
    const chosen = b.choice === 'revised' ? b.revised : b.original;
    if (chosen.trim()) {
      out.push(chosen.trim());
    }
  }
  return out.join('\n\n');
}

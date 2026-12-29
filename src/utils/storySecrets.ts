import { PlotThread, StorySecret } from '../types/novel';

export interface PartitionedSecrets {
  knownFacts: StorySecret[];
  protectedSecrets: StorySecret[];
}

/**
 * 视角信息差隔离纯函数：
 * 硬不变量：revealChapter <= chapterNumber 或 readerRevealedChapter <= chapterNumber
 * 永不自动授予未在知情名单内的角色知情权。
 */
export function partitionStorySecretsForChapter(
  secrets: StorySecret[],
  chapterNumber: number,
  povCharacterId?: string,
): PartitionedSecrets {
  const knownFacts: StorySecret[] = [];
  const protectedSecrets: StorySecret[] = [];

  for (const s of secrets) {
    const publiclyRevealed =
      s.visibility === 'public' ||
      (s.publiclyKnownFromChapter !== undefined &&
        s.publiclyKnownFromChapter <= chapterNumber);

    const povKnows =
      Boolean(povCharacterId) &&
      s.knownBy[povCharacterId!] !== undefined &&
      s.knownBy[povCharacterId!] <= chapterNumber;

    if (publiclyRevealed || povKnows) {
      knownFacts.push(s);
    } else {
      protectedSecrets.push(s);
    }
  }

  return { knownFacts, protectedSecrets };
}

/**
 * 过滤远期线索：未进入目标窗口且无前置定稿事件的 later 线索不进入普通写稿上下文；
 * 有前置事件的 later 线索也剥离 title 与 authorIntent，仅保留已发生表面事实。
 */
export function filterThreadsForDraftContext(
  threads: PlotThread[],
  chapterNumber: number,
): {
  active: PlotThread[];
  surfaceOnly: Array<{ id: string; evidenceText: string }>;
  hiddenLaterCount: number;
} {
  const active: PlotThread[] = [];
  const surfaceOnly: Array<{ id: string; evidenceText: string }> = [];
  let hiddenLaterCount = 0;

  for (const t of threads) {
    if (t.status === 'resolved') continue;
    const isDueOrWindow = t.dueChapter <= chapterNumber || t.scheduleKind === 'now';
    if (isDueOrWindow) {
      active.push(t);
      continue;
    }

    const priorEvidence = (t.evidence ?? []).filter((e) => e.chapterNumber < chapterNumber);
    if (priorEvidence.length > 0) {
      surfaceOnly.push({
        id: t.id,
        evidenceText: priorEvidence.map((e) => `第${e.chapterNumber}章：${e.text}`).join('；'),
      });
    } else {
      hiddenLaterCount += 1;
    }
  }

  return { active, surfaceOnly, hiddenLaterCount };
}

/**
 * 从角色/世界观文本中提取【第N章必现】标记
 */
export function extractMustAppearMarkers(text: string, chapterNumber: number): string[] {
  if (!text.trim()) return [];
  const regex = /【第\s*(\d+)\s*章必现】\s*(.+)/g;
  const out: string[] = [];
  let match: RegExpExecArray | null = regex.exec(text);
  while (match !== null) {
    if (Number(match[1]) === chapterNumber && match[2].trim()) {
      out.push(match[2].trim());
    }
    match = regex.exec(text);
  }
  return out;
}

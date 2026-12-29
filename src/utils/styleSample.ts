import { countChineseAndWords, estimateTokens } from './format';

const NON_BODY_TITLE_RE =
  /^(序章|序言|楔子|引子|前言|后记|尾声|番外|感言|上架感言|完本感言|请假条|请假|作者的话|通知)$/;

const QUANTILES = [0.1, 0.25, 0.45, 0.65, 0.85];

export interface SampleChapter {
  title: string;
  content: string;
}

export interface StyleSampleReport {
  selected: SampleChapter[];
  skippedShortCount: number;
  skippedMetaCount: number;
  fallbackUsed: boolean;
  estimatedTokens: number;
}

/**
 * 五分位文风采样：过滤短章与序章/感言/后记/请假等非正文，
 * 再按 [0.10, 0.25, 0.45, 0.65, 0.85] 均匀采样最多 5 章。
 */
export function selectStyleSamplesByQuantile(
  chapters: SampleChapter[],
  minWords = 80,
): StyleSampleReport {
  let skippedShortCount = 0;
  let skippedMetaCount = 0;
  const eligible: SampleChapter[] = [];

  for (const ch of chapters) {
    const cleanTitle = ch.title.replace(/^第[零一二三四五六七八九十百千万0-9]+章\s*/, '').trim();
    if (NON_BODY_TITLE_RE.test(cleanTitle)) {
      skippedMetaCount += 1;
      continue;
    }
    if (countChineseAndWords(ch.content) < minWords) {
      skippedShortCount += 1;
      continue;
    }
    eligible.push(ch);
  }

  let fallbackUsed = false;
  let pool = eligible;
  if (pool.length === 0) {
    pool = chapters.filter((c) => c.content.trim().length > 0);
    fallbackUsed = true;
  }

  const pickedIdx = new Set<number>();
  if (pool.length <= 5) {
    pool.forEach((_, idx) => pickedIdx.add(idx));
  } else {
    for (const q of QUANTILES) {
      pickedIdx.add(Math.min(pool.length - 1, Math.floor(pool.length * q)));
    }
  }

  const selected = Array.from(pickedIdx)
    .sort((a, b) => a - b)
    .map((idx) => pool[idx]);

  const totalText = selected.map((s) => `${s.title}\n${s.content}`).join('\n');
  return {
    selected,
    skippedShortCount,
    skippedMetaCount,
    fallbackUsed,
    estimatedTokens: estimateTokens(totalText) + 260,
  };
}

/**
 * 零模型调用的本地专有名词泄漏检测：检查文风总结是否混入来源书名/人名/高频专名
 */
export function detectStyleLeaks(
  styleSummary: string,
  forbiddenTerms: string[],
): string[] {
  const leaks: string[] = [];
  const lower = styleSummary.toLowerCase();
  for (const term of forbiddenTerms) {
    const t = term.trim();
    if (t.length < 2) continue;
    if (lower.includes(t.toLowerCase()) && !leaks.includes(t)) {
      leaks.push(t);
    }
  }
  return leaks;
}

/**
 * 检查纯文本 Skill 中是否包含疑似脚本/工具调用/hook 指令并标出拦截项
 */
export function scanSkillSafety(content: string): string[] {
  const patterns: Array<{ label: string; re: RegExp }> = [
    { label: '疑似命令/脚本执行片段', re: /\b(bash|sh|powershell|exec|child_process|subprocess|eval\()\b/i },
    { label: '疑似 Hook / 工具调用声明', re: /\b(hooks?:|tools?:|mcp_server|function_call)\b/i },
    { label: '疑似代码块脚本', re: /```(?:bash|sh|js|ts|python|py|zsh)/i },
  ];
  const blocked: string[] = [];
  for (const p of patterns) {
    if (p.re.test(content)) blocked.push(p.label);
  }
  return blocked;
}

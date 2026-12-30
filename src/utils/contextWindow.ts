import { ModelConfig } from '../types/novel';

export type ContextWindowSourceLabel =
  | 'manual'
  | 'learned'
  | 'measured'
  | 'provider'
  | 'builtin'
  | 'default';

export const CONTEXT_WINDOW_SOURCE_TEXT: Record<ContextWindowSourceLabel, string> = {
  manual: '自定义',
  learned: '自动校准',
  measured: '实测',
  provider: '服务商',
  builtin: '预设',
  default: '默认',
};

export interface ResolveContextWindowInput {
  manualWindow?: number;
  learnedWindow?: number;
  probedWindow?: number;
  probedSource?: 'measured' | 'provider';
  presetWindow?: number;
  isLocal?: boolean;
  baseUrl?: string;
}

function isLoopbackHost(rawUrl?: string): boolean {
  if (!rawUrl) return false;
  try {
    const u = new URL(rawUrl);
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '::1';
  } catch {
    return false;
  }
}

/**
 * 单一上下文窗口解析优先级（ADR-0027）：
 * 手填 > 报错自学习（仅收紧非手填） > 服务商/本机探测 > 预设 > 默认（本机 4,096 / 局域网及公网 32,768）。
 */
export function resolveContextWindow(input: ResolveContextWindowInput): {
  window: number;
  source: ContextWindowSourceLabel;
} {
  if (input.manualWindow && input.manualWindow >= 512) {
    return { window: Math.round(input.manualWindow), source: 'manual' };
  }

  let base: { window: number; source: ContextWindowSourceLabel };
  if (input.probedWindow && input.probedWindow >= 512) {
    base = {
      window: Math.round(input.probedWindow),
      source: input.probedSource ?? 'provider',
    };
  } else if (input.presetWindow && input.presetWindow >= 512) {
    base = { window: Math.round(input.presetWindow), source: 'builtin' };
  } else {
    const defaultWin = input.isLocal || isLoopbackHost(input.baseUrl) ? 4096 : 32768;
    base = { window: defaultWin, source: 'default' };
  }

  if (input.learnedWindow && input.learnedWindow >= 512) {
    if (base.source === 'default' || input.learnedWindow < base.window) {
      return { window: Math.round(input.learnedWindow), source: 'learned' };
    }
  }

  return base;
}

/**
 * 从服务商返回的超长 400 错误文案中提取真实上下文窗口上限。
 */
export function extractContextWindowFromError(detail: string): number | null {
  if (!detail) return null;
  const lower = detail.toLowerCase();
  const anchors = [
    'maximum context length is ',
    'context length is ',
    'max context length is ',
    'limit of ',
    'maximum is ',
    'context window of ',
    ' > ',
  ];
  for (const anchor of anchors) {
    const idx = lower.indexOf(anchor);
    if (idx === -1) continue;
    const rest = lower.slice(idx + anchor.length);
    const match = rest.match(/^\D*([\d,]+)/);
    if (match) {
      const n = Number(match[1].replace(/,/g, ''));
      if (Number.isFinite(n) && n >= 1024 && n <= 10_000_000) {
        return n;
      }
    }
  }
  return null;
}

export function formatTokenCountShort(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens >= 1_000_000) {
    const roundedM = Math.round(tokens / 1_000_000);
    if (Math.abs(tokens - roundedM * 1_000_000) <= 50_000) {
      return `${roundedM}M`;
    }
    return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (tokens >= 1000) {
    if (tokens % 1024 === 0) return `${tokens / 1024}K`;
    if (tokens % 1000 === 0) return `${tokens / 1000}K`;
    return `${Math.round(tokens / 1000)}K`;
  }
  return String(Math.round(tokens));
}

export function formatContextWindowBadge(model: ModelConfig): string {
  return `上下文 ${formatTokenCountShort(model.contextWindow)}`;
}

export function formatContextWindowTooltip(model: ModelConfig): string {
  const src = (model.contextWindowSource as ContextWindowSourceLabel) || 'default';
  const label = CONTEXT_WINDOW_SOURCE_TEXT[src] ?? '默认';
  return `上下文上限 ${model.contextWindow.toLocaleString()} tokens（${label}）`;
}

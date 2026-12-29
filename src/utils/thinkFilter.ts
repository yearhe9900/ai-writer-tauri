export interface ThinkSplitResult {
  thinking: string;
  visible: string;
  isThinkingNow: boolean;
}

const OPEN_TAG = '<think>';
const CLOSE_TAG = '</think>';

function trailingPartialTagLength(text: string, tag: string): number {
  const lower = text.toLowerCase();
  const maxCheck = Math.min(tag.length - 1, lower.length);
  for (let len = maxCheck; len >= 1; len -= 1) {
    if (lower.endsWith(tag.slice(0, len))) {
      return len;
    }
  }
  return 0;
}

/**
 * 将流式或完整输出拆分为「思考过程 (<think>...</think>)」与「正式可见内容」。
 * 流式输出期间会自动暂扣末尾可能构成标签前缀的残缺字符，防止 `<thi` 等半截标签闪现。
 */
export function splitThinkContent(raw: string, isStreaming = false): ThinkSplitResult {
  if (!raw) {
    return { thinking: '', visible: '', isThinkingNow: false };
  }

  const lower = raw.toLowerCase();
  const thinkParts: string[] = [];
  const visibleParts: string[] = [];
  let cursor = 0;
  let isThinkingNow = false;

  while (cursor < raw.length) {
    const openIdx = lower.indexOf(OPEN_TAG, cursor);
    if (openIdx === -1) {
      let rest = raw.slice(cursor);
      if (isStreaming) {
        const withhold = trailingPartialTagLength(rest, OPEN_TAG);
        if (withhold > 0) {
          rest = rest.slice(0, rest.length - withhold);
        }
      }
      visibleParts.push(rest);
      break;
    }

    if (openIdx > cursor) {
      visibleParts.push(raw.slice(cursor, openIdx));
    }

    const thinkStart = openIdx + OPEN_TAG.length;
    const closeIdx = lower.indexOf(CLOSE_TAG, thinkStart);
    if (closeIdx === -1) {
      let inner = raw.slice(thinkStart);
      if (isStreaming) {
        const withhold = trailingPartialTagLength(inner, CLOSE_TAG);
        if (withhold > 0) {
          inner = inner.slice(0, inner.length - withhold);
        }
      }
      thinkParts.push(inner);
      isThinkingNow = isStreaming;
      break;
    }

    thinkParts.push(raw.slice(thinkStart, closeIdx));
    cursor = closeIdx + CLOSE_TAG.length;
  }

  return {
    thinking: thinkParts.join('\n\n').trim(),
    visible: visibleParts.join('').replace(/^\s*\n+/, ''),
    isThinkingNow,
  };
}

export function stripThinkTags(raw: string, isStreaming = false): string {
  return splitThinkContent(raw, isStreaming).visible;
}

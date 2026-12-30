import { AssistantChoiceOption, AssistantChoicePrompt } from '../types/novel';
import { uid } from './format';

const CHOICE_BLOCK_CLOSED_RE = /```inkwell-choices\s*([\s\S]*?)```/gi;
const CHOICE_XML_CLOSED_RE =
  /(?:<tool_call>\s*)?<inkwell-choices(?:\s[^>]*)?>([\s\S]*?)<\/inkwell-choices>(?:\s*<\/tool_call>)?/gi;
const CHOICE_BLOCK_OPEN_RE =
  /(?:```inkwell-choices[\s\S]*$|(?:<tool_call>\s*)?<inkwell-choices[\s\S]*$)/i;

export interface ParsedAssistantChoices {
  displayText: string;
  pendingChoiceBlock: boolean;
  choicePrompt: AssistantChoicePrompt | null;
}

function asTrimmedString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function parseChoicePayload(rawJson: string): AssistantChoicePrompt | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson.trim());
  } catch {
    const firstObj = rawJson.indexOf('{');
    const lastObj = rawJson.lastIndexOf('}');
    if (firstObj !== -1 && lastObj > firstObj) {
      try {
        parsed = JSON.parse(rawJson.slice(firstObj, lastObj + 1));
      } catch {
        return null;
      }
    } else {
      return null;
    }
  }

  if (!parsed || typeof parsed !== 'object') return null;
  const obj = parsed as Record<string, unknown>;
  const rawOptions = Array.isArray(obj.options) ? obj.options : [];
  const options: AssistantChoiceOption[] = [];

  for (const item of rawOptions) {
    if (typeof item === 'string' && item.trim()) {
      options.push({ id: uid('opt'), label: item.trim() });
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const label = asTrimmedString(rec.label) || asTrimmedString(rec.title) || asTrimmedString(rec.text);
    if (!label) continue;
    const description = asTrimmedString(rec.description) || asTrimmedString(rec.desc) || undefined;
    const recommended = Boolean(rec.recommended);
    options.push({
      id: uid('opt'),
      label,
      description,
      recommended,
    });
  }

  if (options.length === 0) return null;

  const question =
    asTrimmedString(obj.question) ||
    asTrimmedString(obj.prompt) ||
    asTrimmedString(obj.title) ||
    '请选择下一步方向（或填写其它想法）：';

  return {
    id: uid('choice'),
    question,
    multiSelect: Boolean(obj.multiSelect),
    allowOther: obj.allowOther !== false,
    otherPlaceholder:
      asTrimmedString(obj.otherPlaceholder) || '输入其它答案、自定义方向或补充要求…',
    options: options.slice(0, 6),
  };
}

/**
 * 从 AI 回复中提取 `inkwell-choices` 交互式建议选项块，流式期间自动隐藏未闭合代码块。
 */
export function splitAssistantChoiceBlock(
  rawText: string,
  isStreaming = false,
): ParsedAssistantChoices {
  if (!rawText) {
    return { displayText: '', pendingChoiceBlock: false, choicePrompt: null };
  }

  let choicePrompt: AssistantChoicePrompt | null = null;
  const closedRe = new RegExp(CHOICE_BLOCK_CLOSED_RE.source, 'gi');
  let cleaned = rawText.replace(closedRe, (_, jsonBody: string) => {
    const parsed = parseChoicePayload(jsonBody);
    if (parsed) choicePrompt = parsed;
    return '';
  });

  const xmlClosedRe = new RegExp(CHOICE_XML_CLOSED_RE.source, 'gi');
  cleaned = cleaned.replace(xmlClosedRe, (_, jsonBody: string) => {
    const parsed = parseChoicePayload(jsonBody);
    if (parsed) choicePrompt = parsed;
    return '';
  });

  let pendingChoiceBlock = false;
  if (CHOICE_BLOCK_OPEN_RE.test(cleaned)) {
    pendingChoiceBlock = isStreaming;
    cleaned = cleaned.replace(CHOICE_BLOCK_OPEN_RE, '');
  }

  return {
    displayText: cleaned.trim(),
    pendingChoiceBlock,
    choicePrompt,
  };
}

/**
 * 将用户点选的建议选项与「其它答案」自定义文本格式化为自然清晰的后续指令。
 */
export function formatChoiceSubmission(
  choicePrompt: AssistantChoicePrompt,
  selectedIds: string[],
  otherText: string,
): {
  replyText: string;
  selectedLabels: string[];
  trimmedOther: string;
} {
  const selectedLabels = choicePrompt.options
    .filter((opt) => selectedIds.includes(opt.id))
    .map((opt) => opt.label);
  const trimmedOther = otherText.trim();

  const parts: string[] = [];
  if (selectedLabels.length > 0) {
    parts.push(`我选择：${selectedLabels.map((l) => `「${l}」`).join('、')}`);
  }
  if (trimmedOther) {
    parts.push(selectedLabels.length > 0 ? `其它补充：${trimmedOther}` : `其它答案：${trimmedOther}`);
  }

  return {
    replyText: parts.join('；'),
    selectedLabels,
    trimmedOther,
  };
}

export function buildChoiceProtocolPrompt(): string {
  return [
    '\n## 交互式建议选项协议（供作者一键点选或填写其它答案）',
    '当你给出多个创作方向/剧情分支、需要作者拍板偏好、或希望引导作者快速推进下一步时，可在回复末尾附加一个 `inkwell-choices` 代码块（纯 JSON，无注释）：',
    '```inkwell-choices',
    '{',
    '  "question": "你希望下一段重点往哪个方向推进？",',
    '  "multiSelect": false,',
    '  "allowOther": true,',
    '  "otherPlaceholder": "或输入你自己的剧情想法…",',
    '  "options": [',
    '    { "label": "强悬疑试探", "description": "通过器物细节与对话拉扯制造压迫感", "recommended": true },',
    '    { "label": "情绪留白", "description": "放慢节奏，侧重人物内心动摇与回忆对照" },',
    '    { "label": "直接落盘蓝图", "description": "按上述构思直接整理并写入本章蓝图" }',
    '  ]',
    '}',
    '```',
    '注意：',
    '- 选项保持 2–4 个，简短具体；界面会自动附带「其它答案」自定义输入框，因此无需在 `options` 中手写「其他」选项。',
    '- 若当前回复仅在执行确定操作且无需作者二选一，可省略 `inkwell-choices` 块。',
  ].join('\n');
}

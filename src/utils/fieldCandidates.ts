import { FieldCandidateItem } from '../types/novel';
import { uid } from './format';

const FIELD_BLOCK_CLOSED_RE = /```inkwell-field\s*([\s\S]*?)```/gi;
const FIELD_XML_CLOSED_RE =
  /(?:<tool_call>\s*)?<inkwell-field(?:\s[^>]*)?>([\s\S]*?)<\/inkwell-field>(?:\s*<\/tool_call>)?/gi;
const FIELD_BLOCK_OPEN_RE =
  /(?:```inkwell-field[\s\S]*$|(?:<tool_call>\s*)?<inkwell-field[\s\S]*$)/i;

export interface ParsedFieldReply {
  displayText: string;
  pendingCandidateBlock: boolean;
  candidates: FieldCandidateItem[];
}

function normalizeCandidateRecords(rawBody: string): FieldCandidateItem[] {
  const trimmed = rawBody.trim();
  if (!trimmed) return [];

  let parsed: unknown = null;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    const firstObj = trimmed.indexOf('{');
    const lastObj = trimmed.lastIndexOf('}');
    const firstArr = trimmed.indexOf('[');
    const lastArr = trimmed.lastIndexOf(']');
    if (firstArr !== -1 && lastArr > firstArr && (firstObj === -1 || firstArr < firstObj)) {
      try {
        parsed = JSON.parse(trimmed.slice(firstArr, lastArr + 1));
      } catch {
        parsed = null;
      }
    } else if (firstObj !== -1 && lastObj > firstObj) {
      try {
        parsed = JSON.parse(trimmed.slice(firstObj, lastObj + 1));
      } catch {
        parsed = null;
      }
    }
  }

  const out: FieldCandidateItem[] = [];
  const pushOne = (obj: Record<string, unknown>, idx: number) => {
    const text = typeof obj.text === 'string' ? obj.text.trim() : '';
    if (!text) return;
    const label =
      typeof obj.label === 'string' && obj.label.trim()
        ? obj.label.trim()
        : `候选稿 ${idx + 1}`;
    const autoApply = obj.apply === true || obj.autoApply === true;
    out.push({
      id: uid('fcand'),
      label,
      text,
      autoApply,
      applied: false,
    });
  };

  if (Array.isArray(parsed)) {
    parsed.forEach((item, idx) => {
      if (item && typeof item === 'object') {
        pushOne(item as Record<string, unknown>, idx);
      }
    });
  } else if (parsed && typeof parsed === 'object') {
    const rec = parsed as Record<string, unknown>;
    if (Array.isArray(rec.candidates)) {
      rec.candidates.forEach((item, idx) => {
        if (item && typeof item === 'object') {
          pushOne(item as Record<string, unknown>, idx);
        }
      });
    } else if (typeof rec.text === 'string') {
      pushOne(rec, 0);
    }
  } else {
    // 若模型直接把纯文本写在了 ```inkwell-field ... ``` 里，同样安全接住
    out.push({
      id: uid('fcand'),
      label: '候选成稿',
      text: trimmed,
      autoApply: false,
      applied: false,
    });
  }

  return out;
}

/**
 * 兜底：当弱模型未输出 ```inkwell-field``` 代码块，但按「方案一 / 方案二」分段给出候选时，
 * 自动拆出干净的方案文本并剔除「取舍说明 / 如需微调」等对话废话。
 */
function fallbackExtractNumberedOptions(text: string): FieldCandidateItem[] {
  const headingRe =
    /(?:^|\n)\s*(?:#{1,4}\s*|\*\*)?(方案[一二三四五1-5][^：\n*]*)(?:\*\*)?[：:]?\s*\n([\s\S]*?)(?=(?:\n\s*(?:#{1,4}\s*|\*\*)?(?:方案[一二三四五1-5]|取舍说明|说明|备注|建议|总结|对比))|$)/g;
  const out: FieldCandidateItem[] = [];
  let match: RegExpExecArray | null;
  while ((match = headingRe.exec(text)) !== null) {
    const label = match[1].replace(/\*\*/g, '').trim();
    const body = match[2]
      .replace(/^>\s?/gm, '')
      .trim();
    if (body.length >= 8) {
      out.push({
        id: uid('fcand'),
        label,
        text: body,
        autoApply: false,
        applied: false,
      });
    }
  }
  return out;
}

/**
 * 判断一条无结构化块的纯文本回复是否只是寒暄/确认废话（防止误把「已将方案一写入…」填入表单）。
 */
export function isConversationalMetaReply(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  if (t.length < 12) return true;
  return /^(已将|已经将|好的[，,。]|没问题|可以[，,。]|收到|请问|你希望|如需微调|已为你写入)/.test(t);
}

export function splitFieldCandidateBlocks(rawText: string, isStreaming = false): ParsedFieldReply {
  if (!rawText) {
    return { displayText: '', pendingCandidateBlock: false, candidates: [] };
  }

  const candidates: FieldCandidateItem[] = [];
  const closedRe = new RegExp(FIELD_BLOCK_CLOSED_RE.source, 'gi');
  let cleaned = rawText.replace(closedRe, (_, body: string) => {
    candidates.push(...normalizeCandidateRecords(body));
    return '';
  });

  const xmlClosedRe = new RegExp(FIELD_XML_CLOSED_RE.source, 'gi');
  cleaned = cleaned.replace(xmlClosedRe, (_, body: string) => {
    candidates.push(...normalizeCandidateRecords(body));
    return '';
  });

  let pendingCandidateBlock = false;
  if (FIELD_BLOCK_OPEN_RE.test(cleaned)) {
    pendingCandidateBlock = true;
    cleaned = cleaned.replace(FIELD_BLOCK_OPEN_RE, '');
  }

  const displayText = cleaned.replace(/\n{3,}/g, '\n\n').trim();

  if (!isStreaming && candidates.length === 0 && displayText) {
    const fallback = fallbackExtractNumberedOptions(displayText);
    if (fallback.length > 0) {
      candidates.push(...fallback);
    }
  }

  return {
    displayText,
    pendingCandidateBlock,
    candidates,
  };
}

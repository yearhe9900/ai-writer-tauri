export function countChineseAndWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const cjkChars = trimmed.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g)?.length ?? 0;
  const nonCjk = trimmed.replace(/[\u4e00-\u9fff\u3400-\u4dbf]/g, ' ');
  const latinWords = nonCjk.match(/[A-Za-z0-9]+(?:[-'][A-Za-z0-9]+)*/g)?.length ?? 0;
  return cjkChars + latinWords;
}

export function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hour = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${month}-${day} ${hour}:${min}`;
}

export function chunkTextByParagraph(text: string, maxChunkLen = 320): string[] {
  const paragraphs = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  const chunks: string[] = [];
  let buf = '';
  for (const para of paragraphs) {
    if (!buf) {
      buf = para;
    } else if (buf.length + para.length + 2 <= maxChunkLen) {
      buf += `\n\n${para}`;
    } else {
      chunks.push(buf);
      buf = para;
    }
  }
  if (buf) chunks.push(buf);
  return chunks.length ? chunks : text.trim() ? [text.trim()] : [];
}

export function estimateTokens(text: string): number {
  return Math.max(12, Math.round(countChineseAndWords(text) * 1.4));
}

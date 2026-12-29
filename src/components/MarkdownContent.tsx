import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';

interface MarkdownContentProps {
  content: string;
}

type Block =
  | { type: 'heading'; level: number; text: string }
  | { type: 'code'; lang: string; code: string }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'hr' }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: string[] }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'paragraph'; lines: string[] };

const TABLE_SEP_RE = /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/;
const UL_ITEM_RE = /^\s*[-*+]\s+(.*)$/;
const OL_ITEM_RE = /^\s*\d+\.\s+(.*)$/;
const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const HR_RE = /^\s*(?:---+|\*\*\*+|___+)\s*$/;
const FENCE_RE = /^\s*```([a-zA-Z0-9_+-]*)\s*$/;

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function parseBlocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Fenced code block (also gracefully handles unclosed fence while streaming)
    const fenceMatch = line.match(FENCE_RE);
    if (fenceMatch) {
      const lang = fenceMatch[1] || '';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length && /^\s*```\s*$/.test(lines[i])) {
        i += 1;
      }
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    // Heading
    const headingMatch = line.match(HEADING_RE);
    if (headingMatch) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1].length,
        text: headingMatch[2].trim(),
      });
      i += 1;
      continue;
    }

    // Horizontal rule
    if (HR_RE.test(line)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // GFM Table
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      TABLE_SEP_RE.test(lines[i + 1])
    ) {
      const headers = splitTableRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    // Unordered list
    if (UL_ITEM_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = lines[i].match(UL_ITEM_RE);
        if (m) {
          items.push(m[1]);
          i += 1;
        } else if (
          items.length > 0 &&
          /^\s{2,}\S/.test(lines[i]) &&
          !OL_ITEM_RE.test(lines[i])
        ) {
          items[items.length - 1] += `\n${lines[i].trim()}`;
          i += 1;
        } else {
          break;
        }
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    // Ordered list
    if (OL_ITEM_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = lines[i].match(OL_ITEM_RE);
        if (m) {
          items.push(m[1]);
          i += 1;
        } else if (
          items.length > 0 &&
          /^\s{2,}\S/.test(lines[i]) &&
          !UL_ITEM_RE.test(lines[i])
        ) {
          items[items.length - 1] += `\n${lines[i].trim()}`;
          i += 1;
        } else {
          break;
        }
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !FENCE_RE.test(lines[i]) &&
      !HEADING_RE.test(lines[i]) &&
      !HR_RE.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !UL_ITEM_RE.test(lines[i]) &&
      !OL_ITEM_RE.test(lines[i]) &&
      !(lines[i].includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1]))
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    if (paraLines.length) {
      blocks.push({ type: 'paragraph', lines: paraLines });
    } else {
      i += 1;
    }
  }

  return blocks;
}

function isSafeHref(url: string): boolean {
  const trimmed = url.trim().toLowerCase();
  return (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('mailto:')
  );
}

const INLINE_TOKEN_SOURCE =
  '`([^`\\n]+)`|\\[([^\\]]+)\\]\\(([^)\\s]+)\\)|\\*\\*\\*([^*\\n]+?)\\*\\*\\*|\\*\\*([^*\\n]+?)\\*\\*|__([^_\\n]+?)__|~~([^~\\n]+?)~~|\\*([^*\\n]+?)\\*';

function renderInline(text: string, keyPrefix: string, depth = 0): React.ReactNode[] {
  if (depth > 6) {
    return [text];
  }
  const nodes: React.ReactNode[] = [];
  const tokenRe = new RegExp(INLINE_TOKEN_SOURCE, 'g');
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let tokenIdx = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match[0].length === 0) {
      tokenRe.lastIndex += 1;
      continue;
    }
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const key = `${keyPrefix}-${tokenIdx++}`;
    if (match[1] !== undefined) {
      nodes.push(
        <code key={key} className="md-inline-code">
          {match[1]}
        </code>,
      );
    } else if (match[2] !== undefined && match[3] !== undefined) {
      if (isSafeHref(match[3])) {
        nodes.push(
          <a
            key={key}
            className="md-link"
            href={match[3]}
            target="_blank"
            rel="noopener noreferrer"
          >
            {renderInline(match[2], `${key}-a`, depth + 1)}
          </a>,
        );
      } else {
        nodes.push(match[0]);
      }
    } else if (match[4] !== undefined) {
      nodes.push(
        <strong key={key}>
          <em>{renderInline(match[4], `${key}-bi`, depth + 1)}</em>
        </strong>,
      );
    } else if (match[5] !== undefined || match[6] !== undefined) {
      const inner = match[5] ?? match[6] ?? '';
      nodes.push(<strong key={key}>{renderInline(inner, `${key}-b`, depth + 1)}</strong>);
    } else if (match[7] !== undefined) {
      nodes.push(<del key={key}>{renderInline(match[7], `${key}-s`, depth + 1)}</del>);
    } else if (match[8] !== undefined) {
      nodes.push(<em key={key}>{renderInline(match[8], `${key}-i`, depth + 1)}</em>);
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function renderMultilineInline(lines: string[], keyPrefix: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  lines.forEach((line, idx) => {
    if (idx > 0) out.push(<br key={`${keyPrefix}-br-${idx}`} />);
    out.push(
      <React.Fragment key={`${keyPrefix}-l-${idx}`}>
        {renderInline(line, `${keyPrefix}-l-${idx}`)}
      </React.Fragment>,
    );
  });
  return out;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className="md-code-block">
      <div className="md-code-header">
        <span>{lang || 'text'}</span>
        <button type="button" className="md-code-copy" onClick={handleCopy}>
          {copied ? <Check size={11} /> : <Copy size={11} />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre className="md-code-pre">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function MarkdownContentInner({ content }: MarkdownContentProps) {
  const blocks = parseBlocks(content);

  return (
    <div className="md-content">
      {blocks.map((block, idx) => {
        const k = `b-${idx}`;
        switch (block.type) {
          case 'heading': {
            const level = Math.min(4, Math.max(1, block.level));
            const cls = `md-h md-h${level}`;
            return (
              <div key={k} className={cls}>
                {renderInline(block.text, k)}
              </div>
            );
          }
          case 'code':
            return <CodeBlock key={k} lang={block.lang} code={block.code} />;
          case 'blockquote':
            return (
              <blockquote key={k} className="md-blockquote">
                {renderMultilineInline(block.lines, k)}
              </blockquote>
            );
          case 'hr':
            return <hr key={k} className="md-hr" />;
          case 'ul':
            return (
              <ul key={k} className="md-list md-ul">
                {block.items.map((item, ii) => (
                  <li key={`${k}-li-${ii}`}>
                    {renderMultilineInline(item.split('\n'), `${k}-li-${ii}`)}
                  </li>
                ))}
              </ul>
            );
          case 'ol':
            return (
              <ol key={k} className="md-list md-ol">
                {block.items.map((item, ii) => (
                  <li key={`${k}-li-${ii}`}>
                    {renderMultilineInline(item.split('\n'), `${k}-li-${ii}`)}
                  </li>
                ))}
              </ol>
            );
          case 'table':
            return (
              <div key={k} className="md-table-wrap">
                <table className="md-table">
                  <thead>
                    <tr>
                      {block.headers.map((h, hi) => (
                        <th key={`${k}-th-${hi}`}>{renderInline(h, `${k}-th-${hi}`)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, ri) => (
                      <tr key={`${k}-tr-${ri}`}>
                        {block.headers.map((_, ci) => (
                          <td key={`${k}-td-${ri}-${ci}`}>
                            {renderInline(row[ci] ?? '', `${k}-td-${ri}-${ci}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case 'paragraph':
            return (
              <p key={k} className="md-p">
                {renderMultilineInline(block.lines, k)}
              </p>
            );
        }
      })}
    </div>
  );
}

export const MarkdownContent = React.memo(MarkdownContentInner);

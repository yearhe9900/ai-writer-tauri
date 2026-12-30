import {
  AgentReadToolType,
  AssistantContextPin,
  AssistantToolTrace,
  BookProject,
} from '../types/novel';
import { uid } from '../utils/format';
import {
  filterThreadsForDraftContext,
  partitionStorySecretsForChapter,
} from '../utils/storySecrets';
import {
  selectRelevantWikiEntries,
  WIKI_CATEGORY_LABELS,
} from '../utils/wikiEngine';

const READ_BLOCK_CLOSED_RE = /```inkwell-read\s*([\s\S]*?)```/gi;
const READ_XML_CLOSED_RE =
  /(?:<tool_call>\s*)?<inkwell-read(?:\s[^>]*)?>([\s\S]*?)<\/inkwell-read>(?:\s*<\/tool_call>)?/gi;
const TOOL_CALL_JSON_CLOSED_RE = /<tool_call>\s*([\s\S]*?)<\/tool_call>/gi;
const READ_BLOCK_OPEN_RE =
  /(?:```inkwell-read[\s\S]*$|(?:<tool_call>\s*)?<inkwell-read[\s\S]*$|<tool_call>\s*\{[\s\S]*$|<tool_call>\s*$)/i;

const ALLOWED_READ_TOOLS = new Set<AgentReadToolType>([
  'read_chapter',
  'search_knowledge',
  'read_wiki_entry',
  'get_character_state',
  'list_threads',
  'inspect_blueprints',
]);

export interface AgentReadToolCall {
  tool: AgentReadToolType;
  params: Record<string, unknown>;
}

export interface ParsedAgentReadCalls {
  displayText: string;
  pendingReadBlock: boolean;
  calls: AgentReadToolCall[];
}

export interface KnowledgeSearchHitLike {
  docTitle: string;
  materialRole: 'author-material' | 'finalized-chapter';
  sourceChapter?: number;
  snippet: string;
}

export type KnowledgeLaneSearcher = (
  book: BookProject,
  query: string,
  scopeChapter: number,
) => Promise<KnowledgeSearchHitLike[]>;

function asString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function asPositiveInt(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  if (!Number.isFinite(n) || n < 1) return undefined;
  return Math.floor(n);
}

function normalizeReadCalls(rawJson: string): AgentReadToolCall[] {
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
        return [];
      }
    } else {
      return [];
    }
  }

  let rawList: unknown[] = [];
  if (Array.isArray(parsed)) {
    rawList = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.calls)) {
      rawList = obj.calls;
    } else if (typeof obj.tool === 'string') {
      rawList = [obj];
    }
  }

  const calls: AgentReadToolCall[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const tool = asString(rec.tool) as AgentReadToolType;
    if (!ALLOWED_READ_TOOLS.has(tool)) continue;
    const params: Record<string, unknown> = { ...rec };
    delete params.tool;
    calls.push({ tool, params });
  }
  return calls.slice(0, 4);
}

export function splitAssistantReadBlock(
  rawText: string,
  isStreaming = false,
): ParsedAgentReadCalls {
  if (!rawText) {
    return { displayText: '', pendingReadBlock: false, calls: [] };
  }

  const calls: AgentReadToolCall[] = [];
  const closedRe = new RegExp(READ_BLOCK_CLOSED_RE.source, 'gi');
  let cleaned = rawText.replace(closedRe, (_, jsonBody: string) => {
    calls.push(...normalizeReadCalls(jsonBody));
    return '';
  });

  // 兼容部分模型（如 MiMo / Qwen / DeepSeek）输出 XML 风格 <tool_call><inkwell-read>...</inkwell-read>
  const xmlClosedRe = new RegExp(READ_XML_CLOSED_RE.source, 'gi');
  cleaned = cleaned.replace(xmlClosedRe, (_, jsonBody: string) => {
    calls.push(...normalizeReadCalls(jsonBody));
    return '';
  });

  // 兼容模型直接把只读调用包在 <tool_call>{...}</tool_call> 内
  const toolCallRe = new RegExp(TOOL_CALL_JSON_CLOSED_RE.source, 'gi');
  cleaned = cleaned.replace(toolCallRe, (fullMatch: string, jsonBody: string) => {
    const parsed = normalizeReadCalls(jsonBody);
    if (parsed.length > 0) {
      calls.push(...parsed);
      return '';
    }
    return fullMatch;
  });

  // 清理残余的孤立 <tool_call> / </tool_call> 包装标签（当已解析出 calls 时）
  if (calls.length > 0) {
    cleaned = cleaned.replace(/<\/?tool_call>/gi, '');
  }

  let pendingReadBlock = false;
  if (READ_BLOCK_OPEN_RE.test(cleaned)) {
    pendingReadBlock = isStreaming;
    cleaned = cleaned.replace(READ_BLOCK_OPEN_RE, '');
  }

  return {
    displayText: cleaned.trim(),
    pendingReadBlock,
    calls,
  };
}

export function buildReadToolsProtocolPrompt(
  book: BookProject | undefined,
  activeChapterNumber: number,
): string {
  if (!book) return '';
  return [
    '\n## 只读全书检索工具协议（自动执行，严守防剧透边界）',
    `当前写作进度参考：第 ${activeChapterNumber} 章。当你在回答或规划前，需要核查某章具体正文、角色截至某章的状态与知情边界、逾期伏笔、指定区间蓝图或知识库资料时，可输出一个 \`inkwell-read\` 代码块（系统会自动执行并将结果回传给你继续回答）：`,
    '```inkwell-read',
    '{',
    '  "calls": [',
    '    { "tool": "search_knowledge", "query": "关键词" },',
    '    { "tool": "get_character_state", "name": "角色名", "asOfChapter": 3 }',
    '  ]',
    '}',
    '```',
    '支持的只读工具：',
    '1. `read_chapter`: `{ "chapterNumber": 正整数, "maxChars"?: 2400 }` — 读取指定章节摘要与正文片段（不可偷看大于当前写作章的未来定稿剧透）。',
    '2. `search_knowledge`: `{ "query": "检索词", "scopeChapter"?: 章号 }` — 分道检索创作资料与早于当前章的定稿（自动硬排除参考书 `reference`）。',
    '3. `read_wiki_entry`: `{ "title"?: "词条名", "query"?: "关键词" }` — 打开「设定百科（LLM Wiki）」中已确认的完整词条正文及关联词条（零向量依赖，自动遵守生效章防剧透边界）。',
    '4. `get_character_state`: `{ "name": "角色名或别名", "asOfChapter"?: 章号 }` — 获取角色截至指定章的物理/心理状态、人际关系与故事秘密知情边界。',
    '5. `list_threads`: `{ "filter"?: "all"|"open"|"overdue", "currentChapter"?: 章号 }` — 列出线索（远期暗线自动剥离标题与导演意图）。',
    '6. `inspect_blueprints`: `{ "startChapter": 1, "endChapter": 5 }` — 查看区间内章节蓝图、锁定状态与预警。',
    '注意：仅在上下文信息确实不足时再调用 `inkwell-read`；已有足够信息时请直接作答。请严格使用 Markdown 代码块（```inkwell-read），不要使用 `<tool_call>` 或 XML 标签。',
  ].join('\n');
}

function defaultLocalKnowledgeSearch(
  book: BookProject,
  query: string,
  scopeChapter: number,
): KnowledgeSearchHitLike[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const terms = q.split(/\s+/).filter(Boolean);
  const hits: Array<KnowledgeSearchHitLike & { score: number }> = [];

  for (const doc of book.knowledge) {
    if (doc.materialRole === 'reference') continue;
    if (
      doc.materialRole === 'finalized-chapter' &&
      (doc.sourceChapter ?? Number.MAX_SAFE_INTEGER) >= scopeChapter
    ) {
      continue;
    }
    const chunks = doc.chunks.length > 0 ? doc.chunks : [doc.content];
    for (const chunk of chunks) {
      const lower = chunk.toLowerCase();
      let score = 0;
      for (const term of terms) {
        if (lower.includes(term)) score += 10;
      }
      if (score > 0) {
        hits.push({
          docTitle: doc.title,
          materialRole: doc.materialRole,
          sourceChapter: doc.sourceChapter,
          snippet: chunk.trim().slice(0, 260),
          score,
        });
      }
    }
  }

  return hits
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map(({ score: _score, ...rest }) => rest);
}

/**
 * 执行 Agent 只读检索工具：严格遵循防剧透边界、参考书隔离与远期暗线脱敏。
 */
export async function executeAgentReadTools(
  calls: AgentReadToolCall[],
  book: BookProject,
  activeChapterNumber: number,
  knowledgeSearcher?: KnowledgeLaneSearcher,
): Promise<{
  traces: AssistantToolTrace[];
  observationText: string;
}> {
  const traces: AssistantToolTrace[] = [];
  const blocks: string[] = [];

  for (const call of calls) {
    const p = call.params;
    switch (call.tool) {
      case 'read_chapter': {
        const chNum = asPositiveInt(p.chapterNumber) ?? activeChapterNumber;
        const maxChars = Math.min(3600, Math.max(400, asPositiveInt(p.maxChars) ?? 2200));
        const ch = book.chapters.find((c) => c.chapterNumber === chNum);
        if (!ch) {
          const msg = `未找到第 ${chNum} 章。`;
          traces.push({
            id: uid('tr'),
            tool: 'read_chapter',
            label: `读取第 ${chNum} 章`,
            summary: '未找到该章节',
            outputPreview: msg,
          });
          blocks.push(`### [read_chapter] 第 ${chNum} 章\n${msg}`);
          break;
        }
        // 防剧透保护：严格拦截未来已定稿正文，避免偷看未来定稿剧透
        if (ch.status === 'finalized' && ch.chapterNumber > activeChapterNumber) {
          const msg = `第 ${chNum} 章为大于当前写作章（第 ${activeChapterNumber} 章）的已定稿章节，受防剧透边界保护，已拒绝读取正文。`;
          traces.push({
            id: uid('tr'),
            tool: 'read_chapter',
            label: `读取第 ${chNum} 章`,
            summary: '防剧透拦截',
            outputPreview: msg,
          });
          blocks.push(`### [read_chapter] 第 ${chNum} 章\n${msg}`);
          break;
        }
        const trimmed = ch.content.trim();
        const body =
          trimmed.length > maxChars
            ? `${trimmed.slice(0, maxChars)}\n…（已截断，总长 ${trimmed.length} 字）`
            : trimmed || '（当前正文为空）';
        const out = [
          `标题：第 ${ch.chapterNumber} 章 · ${ch.title}（状态：${ch.status}）`,
          ch.summary ? `摘要：${ch.summary}` : '',
          `正文：\n${body}`,
        ]
          .filter(Boolean)
          .join('\n');
        traces.push({
          id: uid('tr'),
          tool: 'read_chapter',
          label: `读取第 ${ch.chapterNumber} 章《${ch.title}》`,
          summary: `${trimmed.length} 字 · ${ch.status}`,
          outputPreview: body.slice(0, 180),
        });
        blocks.push(`### [read_chapter] 第 ${ch.chapterNumber} 章\n${out}`);
        break;
      }

      case 'search_knowledge': {
        const query = asString(p.query);
        const scopeChapter = Math.min(
          activeChapterNumber,
          asPositiveInt(p.scopeChapter) ?? activeChapterNumber,
        );
        const hits = query
          ? knowledgeSearcher
            ? await knowledgeSearcher(book, query, scopeChapter)
            : defaultLocalKnowledgeSearch(book, query, scopeChapter)
          : [];
        const out =
          hits.length > 0
            ? hits
                .map(
                  (h, i) =>
                    `${i + 1}. [${h.materialRole === 'author-material' ? '创作资料' : `第${h.sourceChapter ?? '?'}章定稿`}] 《${h.docTitle}》：${h.snippet}`,
                )
                .join('\n')
            : `未检索到与「${query}」相关的创作资料或前文定稿片段（拆书参考与 ≥ 第 ${scopeChapter} 章定稿已硬排除）。`;
        traces.push({
          id: uid('tr'),
          tool: 'search_knowledge',
          label: `分道检索「${query || '空'}」`,
          summary: `命中 ${hits.length} 条（截至第 ${scopeChapter} 章）`,
          outputPreview: out.slice(0, 200),
        });
        blocks.push(`### [search_knowledge] query="${query}"\n${out}`);
        break;
      }

      case 'get_character_state': {
        const name = asString(p.name);
        const asOf = Math.min(
          activeChapterNumber,
          asPositiveInt(p.asOfChapter) ?? activeChapterNumber,
        );
        const char = book.characters.find(
          (c) =>
            c.name === name ||
            c.aliases.includes(name) ||
            (name && c.name.includes(name)),
        );
        if (!char) {
          const msg = `未在角色列表中找到「${name}」。已有角色：${book.characters.map((c) => c.name).join('、') || '无'}`;
          traces.push({
            id: uid('tr'),
            tool: 'get_character_state',
            label: `查询角色「${name}」`,
            summary: '未找到角色',
            outputPreview: msg,
          });
          blocks.push(`### [get_character_state] ${name}\n${msg}`);
          break;
        }
        const latestState = [...char.timeline]
          .filter((t) => t.effectiveChapter <= asOf)
          .sort((a, b) => b.effectiveChapter - a.effectiveChapter)[0];
        const rels = char.relations.filter((r) => r.effectiveChapter <= asOf);
        const secPart = partitionStorySecretsForChapter(book.storySecrets, asOf, char.id);
        const lines = [
          `角色：${char.name}（${char.role}${!char.alive && (!char.deathChapter || char.deathChapter <= asOf) ? ` · 已故于第${char.deathChapter ?? '?'}章` : ''}）`,
          char.aliases.length ? `别名：${char.aliases.join('、')}` : '',
          char.summary ? `简介：${char.summary}` : '',
          char.traits ? `性格特征：${char.traits}` : '',
          latestState
            ? `截至第 ${asOf} 章状态（生效于第 ${latestState.effectiveChapter} 章）：位置=${latestState.location || '未知'}；身体=${latestState.physicalState || '平稳'}；心理=${latestState.mentalState || '无'}；摘要=${latestState.summary}`
            : `截至第 ${asOf} 章尚无显式时间线变化记录。`,
          rels.length
            ? `当前关系：${rels.map((r) => `与${r.targetName}「${r.label}」`).join('、')}`
            : '',
          secPart.knownFacts.length
            ? `已知秘密：${secPart.knownFacts.map((s) => s.title).join('、')}`
            : '已知秘密：无',
          secPart.protectedSecrets.length
            ? `未知秘密（严禁泄露给该角色）：${secPart.protectedSecrets.map((s) => s.title).join('、')}`
            : '',
        ].filter(Boolean);
        const out = lines.join('\n');
        traces.push({
          id: uid('tr'),
          tool: 'get_character_state',
          label: `核查「${char.name}」第 ${asOf} 章状态`,
          summary: `${secPart.knownFacts.length} 已知 / ${secPart.protectedSecrets.length} 盲区秘密`,
          outputPreview: out.slice(0, 200),
        });
        blocks.push(`### [get_character_state] ${char.name} (asOf=第${asOf}章)\n${out}`);
        break;
      }

      case 'list_threads': {
        const filter = asString(p.filter) || 'open';
        const ch = Math.min(
          activeChapterNumber,
          asPositiveInt(p.currentChapter) ?? activeChapterNumber,
        );
        const rawFiltered = book.threads.filter((t) => {
          if (filter === 'overdue') return t.status !== 'resolved' && t.dueChapter <= ch;
          if (filter === 'open') return t.status !== 'resolved';
          return true;
        });
        // 严格套用远期暗线防剧透剥离（绝不泄露 later 线索的 title 与 authorIntent）
        const safePack = filterThreadsForDraftContext(rawFiltered, ch);
        const lines: string[] = [
          ...safePack.active.map(
            (item) =>
              `- [${item.kind}] ${item.title}（第 ${item.seededChapter}→${item.dueChapter} 章）：${item.description}`,
          ),
          ...safePack.surfaceOnly.map(
            (item) => `- [远期暗线表面线索] ${item.evidenceText}`,
          ),
        ];
        const out =
          lines.length > 0
            ? lines.join('\n')
            : `筛选条件（${filter}，截至第 ${ch} 章）下暂无可见线索。`;
        traces.push({
          id: uid('tr'),
          tool: 'list_threads',
          label: `核查伏笔线索（${filter}）`,
          summary: `返回 ${lines.length} 条可见线索${safePack.hiddenLaterCount > 0 ? `（隐藏 ${safePack.hiddenLaterCount} 条远期暗线）` : ''}`,
          outputPreview: out.slice(0, 200),
        });
        blocks.push(`### [list_threads] filter=${filter}\n${out}`);
        break;
      }

      case 'read_wiki_entry': {
        const titleOrQuery = asString(p.title) || asString(p.query);
        const allEntries = book.wiki?.entries ?? [];
        const matched = selectRelevantWikiEntries(
          allEntries,
          titleOrQuery,
          activeChapterNumber,
          3,
          true,
        );
        const out =
          matched.length > 0
            ? matched
                .map((e) => {
                  const cat = WIKI_CATEGORY_LABELS[e.category] ?? '设定';
                  const rel =
                    e.relatedTitles.length > 0
                      ? `\n关联词条：${e.relatedTitles.join('、')}`
                      : '';
                  return `#### [${cat}] ${e.title}${e.aliases?.length ? `（别名：${e.aliases.join('、')}）` : ''}\n摘要：${e.summary}\n${e.content}${rel}`;
                })
                .join('\n\n')
            : allEntries.length === 0
              ? '当前作品尚未编译或创建设定百科词条。'
              : `未在截至第 ${activeChapterNumber} 章的已确认设定百科中找到与「${titleOrQuery}」匹配的词条。`;
        traces.push({
          id: uid('tr'),
          tool: 'read_wiki_entry',
          label: `查阅设定百科「${titleOrQuery || '总览'}」`,
          summary: `展开 ${matched.length} 条百科词条`,
          outputPreview: out.slice(0, 220),
        });
        blocks.push(`### [read_wiki_entry] ${titleOrQuery}\n${out}`);
        break;
      }

      case 'inspect_blueprints': {
        const start = asPositiveInt(p.startChapter) ?? Math.max(1, activeChapterNumber - 1);
        const end = Math.min(
          start + 8,
          asPositiveInt(p.endChapter) ?? activeChapterNumber + 2,
        );
        const bps = book.blueprints
          .filter((b) => b.chapterNumber >= start && b.chapterNumber <= end)
          .sort((a, b) => a.chapterNumber - b.chapterNumber);
        const out =
          bps.length > 0
            ? bps
                .map((b) => {
                  const activeWarns = b.warnings.filter((w) => !w.dismissed).length;
                  return `- 第 ${b.chapterNumber} 章《${b.title}》${b.locked ? '[已锁定]' : ''}${activeWarns ? `[${activeWarns}条预警]` : ''}：目标=${b.goal || '空'}；冲突=${b.conflict || '空'}；转折=${b.turningPoint || '空'}；钩子=${b.hook || '空'}`;
                })
                .join('\n')
            : `第 ${start}–${end} 章范围内尚无蓝图。`;
        traces.push({
          id: uid('tr'),
          tool: 'inspect_blueprints',
          label: `查看第 ${start}–${end} 章蓝图`,
          summary: `共 ${bps.length} 章蓝图`,
          outputPreview: out.slice(0, 200),
        });
        blocks.push(`### [inspect_blueprints] 第 ${start}–${end} 章\n${out}`);
        break;
      }
    }
  }

  return {
    traces,
    observationText: [
      '以下是你刚才调用 `inkwell-read` 只读工具获得的真实全书核查结果（已严格遵守防剧透与参考书隔离边界）。请直接基于这些事实回答作者，如无必要请勿重复调用相同工具：',
      '',
      ...blocks,
    ].join('\n'),
  };
}

/**
 * 将作者手动 `@引用` 固定到本轮对话的上下文条目拼装成高优先级注入片段（遵守防剧透与参考书隔离）。
 */
export function buildContextPinsSection(
  book: BookProject | undefined,
  pins: AssistantContextPin[],
  activeChapterNumber: number,
): string {
  if (!book || pins.length === 0) return '';
  const sections: string[] = ['\n## 作者本轮手动 @引用 的重点上下文'];

  for (const pin of pins) {
    if (pin.kind === 'chapter') {
      const chNum = Number(pin.refId);
      const ch = book.chapters.find((c) => c.chapterNumber === chNum);
      if (!ch) continue;
      if (ch.status === 'finalized' && ch.chapterNumber > activeChapterNumber) {
        sections.push(`- [@第${ch.chapterNumber}章] 已定稿未来章，受防剧透保护仅展示标题《${ch.title}》`);
        continue;
      }
      const snippet = ch.content.trim().slice(0, 1800);
      sections.push(
        `- [@第${ch.chapterNumber}章 · ${ch.title}（${ch.status}）]\n${snippet || '（空正文）'}`,
      );
    } else if (pin.kind === 'character') {
      const char = book.characters.find((c) => c.id === pin.refId);
      if (!char) continue;
      const latest = [...char.timeline]
        .filter((t) => t.effectiveChapter <= activeChapterNumber)
        .sort((a, b) => b.effectiveChapter - a.effectiveChapter)[0];
      const secPart = partitionStorySecretsForChapter(
        book.storySecrets,
        activeChapterNumber,
        char.id,
      );
      sections.push(
        [
          `- [@角色 · ${char.name}（${char.role}${!char.alive ? '·已故' : ''}）]`,
          char.summary ? `  简介：${char.summary}` : '',
          char.traits ? `  特征：${char.traits}` : '',
          latest
            ? `  第${latest.effectiveChapter}章状态：${latest.location} / ${latest.physicalState} / ${latest.summary}`
            : '',
          secPart.protectedSecrets.length
            ? `  盲区秘密（严禁泄露）：${secPart.protectedSecrets.map((s) => s.title).join('、')}`
            : '',
        ]
          .filter(Boolean)
          .join('\n'),
      );
    } else if (pin.kind === 'thread') {
      const th = book.threads.find((t) => t.id === pin.refId);
      if (!th) continue;
      const safePack = filterThreadsForDraftContext([th], activeChapterNumber);
      if (safePack.active.length > 0) {
        const safe = safePack.active[0];
        sections.push(
          `- [@伏笔 · ${safe.title}（第 ${safe.seededChapter}→${safe.dueChapter} 章）] ${safe.description}`,
        );
      } else if (safePack.surfaceOnly.length > 0) {
        sections.push(`- [@伏笔·远期表面线索] ${safePack.surfaceOnly[0].evidenceText}`);
      } else {
        sections.push(`- [@伏笔] 远期暗线无前置事件，受防剧透隔离不展开内部意图。`);
      }
    } else if (pin.kind === 'knowledge') {
      const doc = book.knowledge.find(
        (d) => d.id === pin.refId && d.materialRole === 'author-material',
      );
      if (!doc) continue;
      sections.push(`- [@资料 · ${doc.title}]\n${doc.content.trim().slice(0, 1400)}`);
    }
  }

  return sections.length > 1 ? sections.join('\n') : '';
}

/**
 * 估算助手本轮请求上下文 Token 预算与模型窗口占比。
 */
export function estimateTokensRough(text: string): number {
  if (!text.trim()) return 0;
  const nonSpace = text.replace(/\s+/g, '').length;
  return Math.ceil(nonSpace * 0.9) + 12;
}

export function estimateAssistantBudget(params: {
  book?: BookProject;
  includeContext: boolean;
  historyCount: number;
  historyChars: number;
  pinsText: string;
  inputText: string;
  modelWindow: number;
}): {
  estimatedTokens: number;
  modelWindow: number;
  ratioPct: number;
  level: 'ok' | 'warn' | 'danger';
} {
  let baseChars = 900; // 系统提示词 + 协议基础开销
  if (params.book && params.includeContext) {
    baseChars +=
      Math.min(600, params.book.architecture.premise.length) +
      Math.min(800, params.book.architecture.worldview.length) +
      Math.min(800, params.book.architecture.outline.length) +
      Math.min(12, params.book.characters.length) * 90 +
      Math.min(2400, params.book.chapters[0]?.content.length ?? 0) +
      Math.min(8, params.book.knowledge.filter((d) => d.materialRole === 'author-material').length) *
        240;
  }
  const totalChars =
    baseChars + params.historyChars + params.pinsText.length + params.inputText.length;
  const estimatedTokens = Math.ceil(totalChars * 0.9) + params.historyCount * 16 + 48;
  const modelWindow = Math.max(4096, params.modelWindow || 32768);
  const ratioPct = Math.min(100, Math.round((estimatedTokens / modelWindow) * 100));
  const level: 'ok' | 'warn' | 'danger' =
    ratioPct >= 85 ? 'danger' : ratioPct >= 65 ? 'warn' : 'ok';
  return { estimatedTokens, modelWindow, ratioPct, level };
}

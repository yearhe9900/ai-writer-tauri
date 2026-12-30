import {
  BookProject,
  BookWikiState,
  KnowledgeDoc,
  WikiCategory,
  WikiConflictNotice,
  WikiEntry,
} from '../types/novel';
import { uid } from './format';

export const WIKI_CATEGORY_LABELS: Record<WikiCategory, string> = {
  location: '地点场景',
  faction: '势力组织',
  rule: '规则体系',
  history: '历史事件',
  concept: '核心概念',
  other: '其它设定',
};

const VALID_CATEGORIES = new Set<WikiCategory>([
  'location',
  'faction',
  'rule',
  'history',
  'concept',
  'other',
]);

/** 轻量确定性文档内容指纹，用于判断哪些创作资料自上次百科编译后有新增或修改。 */
export function hashDocContent(title: string, content: string): string {
  const raw = `${title.trim()}\n::\n${content.trim()}`;
  let h1 = 0x811c9dc5;
  for (let i = 0; i < raw.length; i += 1) {
    h1 ^= raw.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193);
  }
  return `${raw.length}:${(h1 >>> 0).toString(16)}`;
}

/** 找出尚未编译或内容已变更的「创作资料」（硬排除拆书参考与定稿章节）。 */
export function computePendingWikiDocs(book: BookProject): {
  authorDocs: KnowledgeDoc[];
  pendingDocs: KnowledgeDoc[];
} {
  const authorDocs = book.knowledge.filter(
    (d) => d.materialRole === 'author-material' && d.content.trim().length > 0,
  );
  const compiled = book.wiki?.compiledDocHashes ?? {};
  const pendingDocs = authorDocs.filter(
    (d) => compiled[d.id] !== hashDocContent(d.title, d.content),
  );
  return { authorDocs, pendingDocs };
}

/** 按当前章号防剧透过滤百科词条：设置 asOfChapter 后仅在写作章 >= asOfChapter 时可见。 */
export function filterVisibleWikiEntries(
  entries: WikiEntry[],
  currentChapter: number,
  onlyConfirmed = false,
): WikiEntry[] {
  return entries.filter((e) => {
    if (onlyConfirmed && !e.confirmed) return false;
    if (e.asOfChapter !== undefined && e.asOfChapter > currentChapter) return false;
    return true;
  });
}

/**
 * 生成极精炼的「设定百科总目录（Index）」供通用大模型快速浏览并按需翻页。
 * 每条仅占一行，高度稳定，利于云端 Prompt Cache 命中。
 */
export function buildWikiIndexMarkdown(
  entries: WikiEntry[],
  currentChapter: number,
  opts?: { onlyConfirmed?: boolean; lang?: 'zh' | 'en' },
): string {
  const visible = filterVisibleWikiEntries(
    entries,
    currentChapter,
    opts?.onlyConfirmed ?? true,
  );
  if (visible.length === 0) return '';
  const isEn = opts?.lang === 'en';
  const lines = [
    isEn
      ? `[Book Lore Wiki Index (${visible.length} entries — call read_wiki_entry to open full pages)]`
      : `【设定百科总目录（共 ${visible.length} 条；需核查细节时可按词条名调用 read_wiki_entry 打开全文）】`,
  ];
  for (const e of visible) {
    const cat = WIKI_CATEGORY_LABELS[e.category] ?? '设定';
    const aliasText =
      e.aliases && e.aliases.length > 0 ? `（别名：${e.aliases.join('、')}）` : '';
    const relText =
      e.relatedTitles.length > 0 ? ` → 关联：${e.relatedTitles.slice(0, 4).join('、')}` : '';
    lines.push(`- [${cat}] **${e.title}**${aliasText}：${e.summary}${relText}`);
  }
  return lines.join('\n');
}

/** 解析正文中的 [[词条名]] 交叉链接（按出现顺序去重）。 */
export function extractWikiLinks(content: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const re = /\[\[([^\[\]\n]{1,40})\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const name = m[1].trim();
    if (name && !seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

/** 在目录与词条中按标题、别名或关键词精准查找相关词条（支持 1-hop 关联展开，严守防剧透）。 */
export function selectRelevantWikiEntries(
  entries: WikiEntry[],
  query: string,
  currentChapter: number,
  maxEntries = 4,
  onlyConfirmed = true,
): WikiEntry[] {
  const visible = filterVisibleWikiEntries(entries, currentChapter, onlyConfirmed);
  if (visible.length === 0) return [];
  const q = query.trim().toLowerCase();
  if (!q) return visible.slice(0, maxEntries);

  const terms = q
    .split(/[\s,，。；;、:：!！?？()（）"“”]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const bigrams: string[] = [];
  for (const t of terms) {
    if (t.length >= 2) {
      for (let i = 0; i < t.length - 1; i += 1) {
        bigrams.push(t.slice(i, i + 2));
      }
    }
  }

  const scored = visible
    .map((entry) => {
      const titleLow = entry.title.toLowerCase();
      const aliasLows = (entry.aliases ?? []).map((a) => a.toLowerCase());
      const bodyLow = `${entry.summary}\n${entry.content}`.toLowerCase();
      let score = 0;
      if (titleLow === q || aliasLows.includes(q)) score += 120;
      if (q.includes(titleLow) && titleLow.length >= 2) score += 60;
      for (const al of aliasLows) {
        if (al.length >= 2 && q.includes(al)) score += 45;
      }
      for (const term of terms) {
        if (titleLow.includes(term)) score += 28;
        if (aliasLows.some((a) => a.includes(term))) score += 20;
        if (bodyLow.includes(term)) score += 8;
      }
      for (const bi of bigrams) {
        if (titleLow.includes(bi)) score += 6;
        else if (bodyLow.includes(bi)) score += 2;
      }
      return { entry, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);

  const picked: WikiEntry[] = [];
  const pickedIds = new Set<string>();
  for (const item of scored) {
    if (picked.length >= maxEntries) break;
    picked.push(item.entry);
    pickedIds.add(item.entry.id);
  }

  // 若还有名额，顺带 1-hop 展开最高分命中词条的关联词条
  if (picked.length > 0 && picked.length < maxEntries) {
    const primary = picked[0];
    const linkNames = new Set([
      ...primary.relatedTitles,
      ...extractWikiLinks(primary.content),
    ]);
    for (const candidate of visible) {
      if (picked.length >= maxEntries) break;
      if (pickedIds.has(candidate.id)) continue;
      if (
        linkNames.has(candidate.title) ||
        (candidate.aliases ?? []).some((a) => linkNames.has(a))
      ) {
        picked.push(candidate);
        pickedIds.add(candidate.id);
      }
    }
  }

  return picked;
}

/** 构造通用大模型编译「设定百科（LLM Wiki）」的系统与用户消息（零 Embedding 依赖）。 */
export function buildWikiCompileMessages(
  book: BookProject,
  docsToCompile: KnowledgeDoc[],
  mode: 'incremental' | 'full',
): Array<{ role: 'system' | 'user'; content: string }> {
  const existingEntries = book.wiki?.entries ?? [];
  const existingIndex =
    existingEntries.length > 0
      ? existingEntries
          .map(
            (e) =>
              `- [${WIKI_CATEGORY_LABELS[e.category]}] ${e.title}${e.source === 'author' ? '（作者手写）' : ''}：${e.summary}`,
          )
          .join('\n')
      : '（暂无已有词条）';

  const docsBlock = docsToCompile
    .map(
      (d, idx) =>
        `### 资料 ${idx + 1}：${d.title}（id=${d.id}）\n${d.content.trim().slice(0, 6000)}`,
    )
    .join('\n\n');

  const system = [
    '你是专业长篇小说设定架构师，负责将作者的零散「创作资料」编译整理为结构化、相互关联的「设定百科（LLM Wiki）」。',
    '核心原则：',
    '1. 严守作者原意：只提炼、归纳、交叉关联资料中真实出现的地点、势力、规则体系、历史事件与核心概念，严禁凭空编造未出现设定。',
    '2. 交叉引用：在词条正文 content 中提及同书其他重要词条时，使用 [[词条名]] 语法建立双向链接，并在 relatedTitles 中列出关联词条名。',
    '3. 冲突审校：若多份资料对同一时间、数值、名称或规则存在前后矛盾，务必写入 conflicts 数组指出具体矛盾点与来源资料标题，切勿擅自抹平。',
    '4. 目录精炼：每条 summary 严格控制在 25~60 字，便于后续写稿时放入总目录快速检索。',
    '5. 严格只输出单个合法 JSON 对象（不要输出解释性前后缀），格式如下：',
    '{',
    '  "entries": [',
    '    {',
    '      "title": "词条名",',
    '      "category": "location | faction | rule | history | concept | other",',
    '      "aliases": ["别名1"],',
    '      "summary": "一句话高度凝练摘要（放入总目录）",',
    '      "content": "结构化完整说明，提及关联概念时用 [[词条名]]",',
    '      "relatedTitles": ["关联词条1"],',
    '      "sourceDocIds": ["资料id"]',
    '    }',
    '  ],',
    '  "conflicts": [',
    '    {',
    '      "topic": "矛盾主题",',
    '      "description": "具体矛盾说明（如资料A写1920年，资料B写1905年）",',
    '      "sourceDocTitles": ["资料A标题", "资料B标题"]',
    '    }',
    '  ]',
    '}',
  ].join('\n');

  const user = [
    `作品：《${book.title}》（题材：${book.setup.genre || '未设定'}）`,
    book.setup.logline ? `一句话梗概：${book.setup.logline}` : '',
    `本次编译模式：${mode === 'incremental' ? '增量整理（合并进已有词条目录，仅输出新增或需更新的词条）' : '全量重建整理（梳理全部创作资料生成完整设定百科）'}`,
    `\n【当前已有设定百科目录】\n${existingIndex}`,
    `\n【本次待整理的作者创作资料（共 ${docsToCompile.length} 篇）】\n${docsBlock}`,
    '\n请提炼 3~15 条高价值设定词条（按实际资料体量决定，宁缺毋滥），并列出跨资料设定冲突（如无则 conflicts 为空数组）。仅输出 JSON。',
  ]
    .filter(Boolean)
    .join('\n');

  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

function extractOuterJson(raw: string): unknown {
  const cleaned = raw.trim();
  if (!cleaned) return null;
  const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fence ? fence[1].trim() : cleaned;
  try {
    return JSON.parse(body);
  } catch {
    const start = body.indexOf('{');
    const end = body.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(body.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * 解析通用大模型返回的百科 JSON 并与既有 Wiki 安全合并：
 * - 绝不静默覆盖作者手写（source === 'author'）的词条（若撞名则追加「（AI 整理建议）」并标为待确认）；
 * - AI 编译产出的新词条默认 confirmed = false，交由作者核对确认。
 */
export function parseAndMergeWikiCompile(
  rawText: string,
  existingState: BookWikiState | undefined,
  compiledDocs: KnowledgeDoc[],
  mode: 'incremental' | 'full',
): {
  nextState: BookWikiState;
  addedCount: number;
  updatedCount: number;
  conflictCount: number;
  parseOk: boolean;
} {
  const parsed = extractOuterJson(rawText) as {
    entries?: Array<{
      title?: string;
      category?: string;
      aliases?: string[];
      summary?: string;
      content?: string;
      relatedTitles?: string[];
      sourceDocIds?: string[];
    }>;
    conflicts?: Array<{
      topic?: string;
      description?: string;
      sourceDocTitles?: string[];
    }>;
  } | null;

  const now = new Date().toISOString();
  const prevEntries = existingState?.entries ?? [];
  const prevConflicts = existingState?.conflicts ?? [];
  const prevHashes = { ...(existingState?.compiledDocHashes ?? {}) };
  for (const d of compiledDocs) {
    prevHashes[d.id] = hashDocContent(d.title, d.content);
  }

  if (!parsed || !Array.isArray(parsed.entries)) {
    return {
      nextState: {
        entries: prevEntries,
        conflicts: prevConflicts,
        lastCompiledAt: existingState?.lastCompiledAt,
        compiledDocHashes: existingState?.compiledDocHashes,
      },
      addedCount: 0,
      updatedCount: 0,
      conflictCount: 0,
      parseOk: false,
    };
  }

  const validDocIds = new Set(compiledDocs.map((d) => d.id));
  // 全量重建时保留作者手写词条，仅替换旧 AI 词条；增量时保留全部已有词条
  const baseEntries: WikiEntry[] =
    mode === 'full'
      ? prevEntries.filter((e) => e.source === 'author')
      : [...prevEntries];

  let addedCount = 0;
  let updatedCount = 0;

  for (const rawItem of parsed.entries) {
    const rawTitle = (rawItem.title ?? '').trim();
    const rawContent = (rawItem.content ?? '').trim();
    if (!rawTitle || !rawContent) continue;

    const cat = VALID_CATEGORIES.has(rawItem.category as WikiCategory)
      ? (rawItem.category as WikiCategory)
      : 'concept';
    const summary =
      (rawItem.summary ?? '').trim() || rawContent.replace(/\s+/g, ' ').slice(0, 60);
    const aliases = Array.isArray(rawItem.aliases)
      ? rawItem.aliases.map((a) => String(a).trim()).filter(Boolean)
      : [];
    const inlineLinks = extractWikiLinks(rawContent);
    const relSet = new Set<string>([
      ...(Array.isArray(rawItem.relatedTitles)
        ? rawItem.relatedTitles.map((t) => String(t).trim()).filter(Boolean)
        : []),
      ...inlineLinks,
    ]);
    relSet.delete(rawTitle);
    const sourceDocIds = Array.isArray(rawItem.sourceDocIds)
      ? rawItem.sourceDocIds
          .map((id) => String(id).trim())
          .filter((id) => validDocIds.has(id))
      : compiledDocs.slice(0, 1).map((d) => d.id);

    const existingIdx = baseEntries.findIndex(
      (e) => e.title.trim().toLowerCase() === rawTitle.toLowerCase(),
    );

    if (existingIdx >= 0) {
      const existing = baseEntries[existingIdx];
      if (existing.source === 'author') {
        // 严守作者主导：绝不静默覆盖作者手写词条，另存为 AI 建议词条供对比
        const suggestionTitle = `${rawTitle}（AI 整理建议）`;
        const dupSugIdx = baseEntries.findIndex((e) => e.title === suggestionTitle);
        const sugEntry: WikiEntry = {
          id: dupSugIdx >= 0 ? baseEntries[dupSugIdx].id : uid('wiki'),
          title: suggestionTitle,
          category: cat,
          aliases,
          summary,
          content: rawContent,
          relatedTitles: Array.from(relSet),
          sourceDocIds,
          source: 'ai',
          confirmed: false,
          updatedAt: now,
        };
        if (dupSugIdx >= 0) {
          baseEntries[dupSugIdx] = sugEntry;
          updatedCount += 1;
        } else {
          baseEntries.push(sugEntry);
          addedCount += 1;
        }
      } else {
        baseEntries[existingIdx] = {
          ...existing,
          category: cat,
          aliases: aliases.length > 0 ? aliases : existing.aliases,
          summary,
          content: rawContent,
          relatedTitles: Array.from(relSet),
          sourceDocIds: Array.from(new Set([...existing.sourceDocIds, ...sourceDocIds])),
          confirmed: false,
          updatedAt: now,
        };
        updatedCount += 1;
      }
    } else {
      baseEntries.push({
        id: uid('wiki'),
        title: rawTitle,
        category: cat,
        aliases,
        summary,
        content: rawContent,
        relatedTitles: Array.from(relSet),
        sourceDocIds,
        source: 'ai',
        confirmed: false,
        updatedAt: now,
      });
      addedCount += 1;
    }
  }

  const nextConflicts: WikiConflictNotice[] =
    mode === 'full' ? [] : prevConflicts.filter((c) => !c.resolved);
  let conflictCount = 0;
  for (const rawC of parsed.conflicts ?? []) {
    const topic = (rawC.topic ?? '').trim();
    const desc = (rawC.description ?? '').trim();
    if (!topic || !desc) continue;
    if (nextConflicts.some((c) => c.topic === topic && c.description === desc)) continue;
    nextConflicts.push({
      id: uid('wconf'),
      topic,
      description: desc,
      sourceDocTitles: Array.isArray(rawC.sourceDocTitles)
        ? rawC.sourceDocTitles.map((s) => String(s).trim()).filter(Boolean)
        : [],
      resolved: false,
    });
    conflictCount += 1;
  }

  return {
    nextState: {
      entries: baseEntries,
      conflicts: nextConflicts,
      lastCompiledAt: now,
      compiledDocHashes: prevHashes,
    },
    addedCount,
    updatedCount,
    conflictCount,
    parseOk: true,
  };
}

/** 浏览器预览模式（Mock）下的启发式本地百科编译兜底。 */
export function buildMockWikiCompileJson(docs: KnowledgeDoc[]): string {
  const entries = docs.slice(0, 8).map((doc, idx) => {
    const cleanTitle = doc.title.replace(/\.(md|txt|markdown)$/i, '').trim() || `设定词条 ${idx + 1}`;
    const firstPara =
      doc.content
        .split(/\n+/)
        .map((s) => s.trim())
        .find(Boolean) ?? doc.content.trim();
    const nextDocTitle = docs[(idx + 1) % docs.length]?.title.replace(/\.(md|txt|markdown)$/i, '');
    return {
      title: cleanTitle,
      category: idx % 3 === 0 ? 'rule' : idx % 3 === 1 ? 'location' : 'faction',
      aliases: [],
      summary: firstPara.slice(0, 52),
      content: `${doc.content.trim().slice(0, 420)}${nextDocTitle && nextDocTitle !== cleanTitle ? `\n\n关联参考：[[${nextDocTitle}]]。` : ''}`,
      relatedTitles: nextDocTitle && nextDocTitle !== cleanTitle ? [nextDocTitle] : [],
      sourceDocIds: [doc.id],
    };
  });
  return JSON.stringify({ entries, conflicts: [] }, null, 2);
}

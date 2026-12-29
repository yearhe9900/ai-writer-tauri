import {
  AssistantActionItem,
  AssistantActionType,
  BookProject,
  CharacterProfile,
  ThreadKind,
  WorkspaceStage,
} from '../types/novel';
import { uid } from '../utils/format';

const ALLOWED_TYPES = new Set<AssistantActionType>([
  'create_book',
  'update_setup',
  'update_architecture',
  'add_character',
  'add_thread',
  'add_story_secret',
  'upsert_blueprint',
  'add_knowledge',
  'open_book',
  'start_draft',
  'start_review',
]);

const ACTION_BLOCK_CLOSED_RE = /```inkwell-action\s*\n([\s\S]*?)```/gi;
const ACTION_BLOCK_OPEN_RE = /```inkwell-action[\s\S]*$/i;

export interface ParsedAssistantReply {
  displayText: string;
  pendingActionBlock: boolean;
  actions: AssistantActionItem[];
}

function asString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function asNumber(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() && Number.isFinite(Number(v))) return Number(v);
  return undefined;
}

function describeAction(type: AssistantActionType, params: Record<string, unknown>): string {
  switch (type) {
    case 'create_book': {
      const title = asString(params.title) || '未命名作品';
      const hasLogline = Boolean(asString(params.logline));
      return hasLogline ? `创建作品《${title}》并写入一句话梗概` : `创建作品《${title}》`;
    }
    case 'update_setup': {
      const parts: string[] = [];
      if (asString(params.logline)) parts.push('一句话梗概');
      if (asString(params.genre)) parts.push('题材');
      if (asString(params.styleNotes)) parts.push('文风约束');
      if (asString(params.audience)) parts.push('目标读者');
      if (asNumber(params.targetChapters)) parts.push('目标章数');
      if (asNumber(params.wordsPerChapter)) parts.push('每章字数');
      return `更新作品设定${parts.length ? `（${parts.join('、')}）` : ''}`;
    }
    case 'update_architecture': {
      const parts: string[] = [];
      if (asString(params.premise)) parts.push('故事前提');
      if (asString(params.worldview)) parts.push('世界观');
      if (asString(params.outline)) parts.push('故事大纲');
      return `更新故事架构${parts.length ? `（${parts.join('、')}）` : ''}`;
    }
    case 'add_character': {
      const name = asString(params.name) || '新角色';
      const role = asString(params.role);
      return `新增角色「${name}」${role ? `（${role}）` : ''}`;
    }
    case 'add_thread': {
      const title = asString(params.title) || '新线索';
      return `新增伏笔线索「${title}」`;
    }
    case 'add_story_secret': {
      const title = asString(params.title) || '新故事秘密';
      return `新增故事秘密「${title}」`;
    }
    case 'upsert_blueprint': {
      const ch = asNumber(params.chapterNumber) ?? 1;
      const title = asString(params.title);
      return `更新第 ${ch} 章蓝图${title ? `《${title}》` : ''}`;
    }
    case 'add_knowledge': {
      const title = asString(params.title) || '新建创作资料.md';
      return `写入知识库创作资料「${title}」`;
    }
    case 'open_book': {
      const title = asString(params.bookTitle);
      return title ? `打开作品《${title}》` : '切换工作区视图';
    }
    case 'start_draft': {
      const ch = asNumber(params.chapterNumber) ?? 1;
      return `启动第 ${ch} 章正式起草工作流`;
    }
    case 'start_review': {
      const ch = asNumber(params.chapterNumber) ?? 1;
      return `启动第 ${ch} 章正式 AI 审稿`;
    }
  }
}

function normalizeActionList(rawJson: string): AssistantActionItem[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson.trim());
  } catch {
    // 尝试提取最外层 JSON 对象或数组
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

  let rawItems: unknown[] = [];
  if (Array.isArray(parsed)) {
    rawItems = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.actions)) {
      rawItems = obj.actions;
    } else if (typeof obj.type === 'string') {
      rawItems = [obj];
    }
  }

  const actions: AssistantActionItem[] = [];
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const rawType = asString(record.type) as AssistantActionType;
    if (!ALLOWED_TYPES.has(rawType)) continue;
    const params: Record<string, unknown> = { ...record };
    delete params.type;
    actions.push({
      id: uid('act'),
      type: rawType,
      label: describeAction(rawType, params),
      params,
      status: 'pending',
    });
  }
  return actions;
}

export function splitAssistantActionBlock(rawText: string): ParsedAssistantReply {
  if (!rawText) {
    return { displayText: '', pendingActionBlock: false, actions: [] };
  }

  const actions: AssistantActionItem[] = [];
  const closedRe = new RegExp(ACTION_BLOCK_CLOSED_RE.source, 'gi');
  let cleaned = rawText.replace(closedRe, (_, jsonBody: string) => {
    actions.push(...normalizeActionList(jsonBody));
    return '';
  });

  let pendingActionBlock = false;
  if (ACTION_BLOCK_OPEN_RE.test(cleaned)) {
    pendingActionBlock = true;
    cleaned = cleaned.replace(ACTION_BLOCK_OPEN_RE, '');
  }

  return {
    displayText: cleaned.trim(),
    pendingActionBlock,
    actions,
  };
}

export function buildActionProtocolPrompt(books: BookProject[]): string {
  const bookListText =
    books.length > 0
      ? books.map((b) => `《${b.title}》(id=${b.id})`).join('、')
      : '当前书房为空（尚无作品）';

  return [
    '\n## 可执行工作台操作协议',
    `当前已有作品：${bookListText}`,
    '当且仅当用户明确要求你**执行创建、填写、修改、添加或打开操作**（例如创建图书、填写/修改一句话梗概、更新设定/架构、添加角色/伏笔/故事秘密、新增或修改章节蓝图、打开某部作品）时，请在回复正文末尾附加一个 `inkwell-action` 代码块（纯 JSON，无注释）：',
    '```inkwell-action',
    '{',
    '  "actions": [',
    '    {',
    '      "type": "create_book",',
    '      "title": "书名",',
    '      "subtitle": "可选副标题",',
    '      "genre": "题材，如 悬疑/科幻/奇幻",',
    '      "logline": "一句话梗概",',
    '      "styleNotes": "可选文风约束",',
    '      "targetChapters": 20,',
    '      "wordsPerChapter": 3000,',
    '      "writingLanguage": "zh",',
    '      "coverTone": "slate"',
    '    }',
    '  ]',
    '}',
    '```',
    '支持的 action `type` 与字段：',
    '1. `create_book`: `title`(必填), `subtitle`, `genre`, `logline`(一句话梗概), `audience`, `styleNotes`, `targetChapters`, `wordsPerChapter`, `writingLanguage`("zh"|"en"), `coverTone`("slate"|"terracotta"|"forest"|"ochre")。创建后同一批后续动作会自动作用到该新书。',
    '2. `update_setup`: `bookTitle`(可选，默认当前作品), `logline`, `genre`, `audience`, `styleNotes`, `mustAppearRules`, `targetChapters`, `wordsPerChapter`, `writingLanguage`。',
    '3. `update_architecture`: `bookTitle`(可选), `premise`(故事前提), `worldview`(世界观), `outline`(故事大纲)。',
    '4. `add_character`: `bookTitle`(可选), `name`(必填), `role`("主角"|"核心配角"|"反派"|"功能角色"), `summary`, `traits`, `background`, `aliases`(字符串数组)。',
    '5. `add_thread`: `bookTitle`(可选), `title`(必填), `kind`("main"|"subplot"|"foreshadow"), `description`, `authorIntent`, `scheduleKind`("now"|"later"), `seededChapter`, `dueChapter`。',
    '6. `add_story_secret`: `bookTitle`(可选), `title`(必填), `fact`(必填), `visibility`("restricted"|"public"), `revealChapter`。',
    '7. `upsert_blueprint`: `bookTitle`(可选), `chapterNumber`(必填，正整数), `title`, `goal`, `conflict`, `turningPoint`, `hook`, `notes`, `mustAvoid`。不可覆写已定稿或已锁定章节。',
    '8. `add_knowledge`: `bookTitle`(可选), `title`(必填，如 "剑修境界设定.md"), `content`(必填，纯文本或 Markdown 资料内容)。写入当前作品的「创作资料道」，供后续写作/审稿/修稿自动检索。',
    '9. `open_book`: `bookTitle` 或 `bookId`, `stage`("setup"|"architecture"|"characters"|"threads"|"blueprints"|"plot-tree"|"chapters"|"knowledge")。',
    '10. `start_draft`: `bookTitle`(可选), `chapterNumber`(必填，正整数), `authorNote`(可选写作要求)。通过正式工作流流式起草，不直接把长正文塞进聊天气泡。',
    '11. `start_review`: `bookTitle`(可选), `chapterNumber`(必填，正整数)。对指定章节发起正式 AI 审稿与必现核对。',
    '注意：',
    '- 若用户只是普通咨询、头脑风暴或聊天，**不要**输出 `inkwell-action` 代码块。',
    '- 严禁编造不存在的 action 类型；严禁删除作品或覆盖已定稿正文。',
  ].join('\n');
}

export interface ActionExecutorBridge {
  getBooks: () => BookProject[];
  getActiveBookId: () => string | null;
  openBook: (bookId: string, stage?: WorkspaceStage) => void;
  createBook: (input: {
    title: string;
    subtitle: string;
    genre: string;
    targetChapters: number;
    wordsPerChapter: number;
    coverTone: BookProject['coverTone'];
  }) => string;
  updateSetup: (
    bookId: string,
    patch: Partial<BookProject['setup']>,
  ) => void;
  updateArchitecture: (
    bookId: string,
    patch: Partial<BookProject['architecture']>,
  ) => void;
  addCharacter: (bookId: string, name: string, role: CharacterProfile['role']) => string;
  updateCharacter: (bookId: string, charId: string, patch: Partial<CharacterProfile>) => void;
  addThread: (bookId: string, thread: Omit<BookProject['threads'][number], 'id'>) => void;
  upsertStorySecret: (bookId: string, secret: BookProject['storySecrets'][number]) => void;
  addBlueprint: (bookId: string) => number;
  updateBlueprint: (
    bookId: string,
    chapterNumber: number,
    patch: Partial<BookProject['blueprints'][number]>,
  ) => void;
  addKnowledgeDoc?: (
    bookId: string,
    title: string,
    content: string,
    materialRole?: BookProject['knowledge'][number]['materialRole'],
  ) => void;
  startDraftGeneration: (
    bookId: string,
    chapterNumber: number,
    modelId?: string,
    authorNote?: string,
  ) => Promise<void>;
  startReviewGeneration: (bookId: string, chapterNumber: number) => Promise<void>;
}

const VALID_TONES = new Set<BookProject['coverTone']>(['slate', 'terracotta', 'forest', 'ochre']);
const VALID_ROLES = new Set<CharacterProfile['role']>(['主角', '核心配角', '反派', '功能角色']);
const VALID_THREAD_KINDS = new Set<ThreadKind>(['main', 'subplot', 'foreshadow']);
const VALID_STAGES = new Set<WorkspaceStage>([
  'setup',
  'architecture',
  'characters',
  'threads',
  'blueprints',
  'plot-tree',
  'chapters',
  'knowledge',
]);

function resolveTargetBook(
  bridge: ActionExecutorBridge,
  params: Record<string, unknown>,
  createdBookId: string | null,
): BookProject | null {
  const books = bridge.getBooks();
  const explicitId = asString(params.bookId);
  if (explicitId) {
    const found = books.find((b) => b.id === explicitId);
    if (found) return found;
  }
  const explicitTitle = asString(params.bookTitle);
  if (explicitTitle) {
    const found =
      books.find((b) => b.title === explicitTitle) ??
      books.find((b) => b.title.includes(explicitTitle));
    if (found) return found;
  }
  const fallbackId = createdBookId ?? bridge.getActiveBookId();
  if (fallbackId) {
    return books.find((b) => b.id === fallbackId) ?? null;
  }
  return null;
}

export function runAssistantActions(
  actions: AssistantActionItem[],
  bridge: ActionExecutorBridge,
): {
  updated: AssistantActionItem[];
  createdBookId: string | null;
  openedStage: WorkspaceStage | null;
} {
  let createdBookId: string | null = null;
  let openedStage: WorkspaceStage | null = null;
  const updated: AssistantActionItem[] = [];

  for (const act of actions) {
    if (act.status === 'done') {
      updated.push(act);
      continue;
    }

    const p = act.params;
    try {
      switch (act.type) {
        case 'create_book': {
          const title = asString(p.title);
          if (!title) {
            updated.push({ ...act, status: 'error', resultMessage: '缺少书名（title）' });
            break;
          }
          const rawTone = asString(p.coverTone) as BookProject['coverTone'];
          const coverTone: BookProject['coverTone'] = VALID_TONES.has(rawTone) ? rawTone : 'slate';
          const newId = bridge.createBook({
            title,
            subtitle: asString(p.subtitle),
            genre: asString(p.genre) || '悬疑',
            targetChapters: Math.max(1, Math.round(asNumber(p.targetChapters) ?? 20)),
            wordsPerChapter: Math.max(500, Math.round(asNumber(p.wordsPerChapter) ?? 3000)),
            coverTone,
          });
          createdBookId = newId;

          const setupPatch: Partial<BookProject['setup']> = {};
          const logline = asString(p.logline);
          if (logline) setupPatch.logline = logline;
          const styleNotes = asString(p.styleNotes);
          if (styleNotes) setupPatch.styleNotes = styleNotes;
          const audience = asString(p.audience);
          if (audience) setupPatch.audience = audience;
          const lang = asString(p.writingLanguage);
          if (lang === 'en' || lang === 'zh') setupPatch.writingLanguage = lang;
          if (Object.keys(setupPatch).length > 0) {
            bridge.updateSetup(newId, setupPatch);
          }

          bridge.openBook(newId, 'setup');
          openedStage = 'setup';
          updated.push({
            ...act,
            status: 'done',
            targetBookId: newId,
            targetStage: 'setup',
            resultMessage: logline ? `已创建《${title}》并写入梗概` : `已创建《${title}》`,
          });
          break;
        }

        case 'update_setup': {
          const book = resolveTargetBook(bridge, p, createdBookId);
          if (!book) {
            updated.push({ ...act, status: 'error', resultMessage: '未找到目标作品，请先打开或创建一部作品' });
            break;
          }
          const patch: Partial<BookProject['setup']> = {};
          if (asString(p.logline)) patch.logline = asString(p.logline);
          if (asString(p.genre)) patch.genre = asString(p.genre);
          if (asString(p.audience)) patch.audience = asString(p.audience);
          if (asString(p.styleNotes)) patch.styleNotes = asString(p.styleNotes);
          if (asString(p.mustAppearRules)) patch.mustAppearRules = asString(p.mustAppearRules);
          const tc = asNumber(p.targetChapters);
          if (tc && tc >= 1) patch.targetChapters = Math.round(tc);
          const wpc = asNumber(p.wordsPerChapter);
          if (wpc && wpc >= 500) patch.wordsPerChapter = Math.round(wpc);
          const lang = asString(p.writingLanguage);
          if (lang === 'en' || lang === 'zh') patch.writingLanguage = lang;

          if (Object.keys(patch).length === 0) {
            updated.push({ ...act, status: 'error', resultMessage: '未提供可更新的设定字段' });
            break;
          }
          bridge.updateSetup(book.id, patch);
          updated.push({
            ...act,
            status: 'done',
            targetBookId: book.id,
            targetStage: 'setup',
            resultMessage: `已更新《${book.title}》作品设定`,
          });
          break;
        }

        case 'update_architecture': {
          const book = resolveTargetBook(bridge, p, createdBookId);
          if (!book) {
            updated.push({ ...act, status: 'error', resultMessage: '未找到目标作品' });
            break;
          }
          const patch: Partial<BookProject['architecture']> = {};
          if (asString(p.premise)) patch.premise = asString(p.premise);
          if (asString(p.worldview)) patch.worldview = asString(p.worldview);
          if (asString(p.outline)) patch.outline = asString(p.outline);
          if (Object.keys(patch).length === 0) {
            updated.push({ ...act, status: 'error', resultMessage: '未提供可更新的架构字段' });
            break;
          }
          bridge.updateArchitecture(book.id, patch);
          updated.push({
            ...act,
            status: 'done',
            targetBookId: book.id,
            targetStage: 'architecture',
            resultMessage: `已更新《${book.title}》故事架构`,
          });
          break;
        }

        case 'add_character': {
          const book = resolveTargetBook(bridge, p, createdBookId);
          if (!book) {
            updated.push({ ...act, status: 'error', resultMessage: '未找到目标作品' });
            break;
          }
          const name = asString(p.name);
          if (!name) {
            updated.push({ ...act, status: 'error', resultMessage: '缺少角色名称（name）' });
            break;
          }
          const rawRole = asString(p.role) as CharacterProfile['role'];
          const role: CharacterProfile['role'] = VALID_ROLES.has(rawRole) ? rawRole : '核心配角';
          const charId = bridge.addCharacter(book.id, name, role);
          const charPatch: Partial<CharacterProfile> = {};
          if (asString(p.summary)) charPatch.summary = asString(p.summary);
          if (asString(p.traits)) charPatch.traits = asString(p.traits);
          if (asString(p.background)) charPatch.background = asString(p.background);
          if (Array.isArray(p.aliases)) {
            charPatch.aliases = p.aliases
              .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
              .map((x) => x.trim());
          }
          if (Object.keys(charPatch).length > 0) {
            bridge.updateCharacter(book.id, charId, charPatch);
          }
          updated.push({
            ...act,
            status: 'done',
            targetBookId: book.id,
            targetStage: 'characters',
            resultMessage: `已添加角色「${name}」（${role}）`,
          });
          break;
        }

        case 'add_thread': {
          const book = resolveTargetBook(bridge, p, createdBookId);
          if (!book) {
            updated.push({ ...act, status: 'error', resultMessage: '未找到目标作品' });
            break;
          }
          const title = asString(p.title);
          if (!title) {
            updated.push({ ...act, status: 'error', resultMessage: '缺少线索标题（title）' });
            break;
          }
          const rawKind = asString(p.kind) as ThreadKind;
          const kind: ThreadKind = VALID_THREAD_KINDS.has(rawKind) ? rawKind : 'foreshadow';
          const seeded = Math.max(1, Math.round(asNumber(p.seededChapter) ?? 1));
          const due = Math.max(seeded, Math.round(asNumber(p.dueChapter) ?? seeded + 3));
          const scheduleKind = asString(p.scheduleKind) === 'later' ? 'later' : 'now';
          bridge.addThread(book.id, {
            title,
            kind,
            description: asString(p.description),
            authorIntent: asString(p.authorIntent) || undefined,
            scheduleKind,
            seededChapter: seeded,
            dueChapter: due,
            status: 'seeded',
          });
          updated.push({
            ...act,
            status: 'done',
            targetBookId: book.id,
            targetStage: 'threads',
            resultMessage: `已添加线索「${title}」（第 ${seeded}→${due} 章）`,
          });
          break;
        }

        case 'add_story_secret': {
          const book = resolveTargetBook(bridge, p, createdBookId);
          if (!book) {
            updated.push({ ...act, status: 'error', resultMessage: '未找到目标作品' });
            break;
          }
          const title = asString(p.title);
          const fact = asString(p.fact);
          if (!title || !fact) {
            updated.push({ ...act, status: 'error', resultMessage: '缺少秘密标题或事实内容' });
            break;
          }
          const revealChapter = Math.max(1, Math.round(asNumber(p.revealChapter) ?? 5));
          const visibility = asString(p.visibility) === 'public' ? 'public' : 'restricted';
          bridge.upsertStorySecret(book.id, {
            id: uid('sec'),
            title,
            fact,
            visibility,
            revealChapter,
            knownBy: {},
          });
          updated.push({
            ...act,
            status: 'done',
            targetBookId: book.id,
            targetStage: 'setup',
            resultMessage: `已添加故事秘密「${title}」（计划第 ${revealChapter} 章揭晓）`,
          });
          break;
        }

        case 'upsert_blueprint': {
          const book = resolveTargetBook(bridge, p, createdBookId);
          if (!book) {
            updated.push({ ...act, status: 'error', resultMessage: '未找到目标作品' });
            break;
          }
          const chNum = Math.max(1, Math.round(asNumber(p.chapterNumber) ?? 1));
          const existingCh = book.chapters.find((c) => c.chapterNumber === chNum);
          const existingBp = book.blueprints.find((b) => b.chapterNumber === chNum);
          if (existingCh?.status === 'finalized' || existingBp?.locked) {
            updated.push({
              ...act,
              status: 'error',
              resultMessage: `第 ${chNum} 章已定稿或蓝图已锁定，已拒绝覆盖`,
            });
            break;
          }
          let latestBook = book;
          while (!latestBook.blueprints.some((b) => b.chapterNumber === chNum)) {
            const added = bridge.addBlueprint(book.id);
            latestBook = bridge.getBooks().find((b) => b.id === book.id) ?? latestBook;
            if (added >= chNum || latestBook.blueprints.length > 200) break;
          }
          const bpPatch: Partial<BookProject['blueprints'][number]> = {};
          if (asString(p.title)) bpPatch.title = asString(p.title);
          if (asString(p.goal)) bpPatch.goal = asString(p.goal);
          if (asString(p.conflict)) bpPatch.conflict = asString(p.conflict);
          if (asString(p.turningPoint)) bpPatch.turningPoint = asString(p.turningPoint);
          if (asString(p.hook)) bpPatch.hook = asString(p.hook);
          if (asString(p.notes)) bpPatch.notes = asString(p.notes);
          if (asString(p.mustAvoid)) bpPatch.mustAvoid = asString(p.mustAvoid);
          bridge.updateBlueprint(book.id, chNum, bpPatch);
          updated.push({
            ...act,
            status: 'done',
            targetBookId: book.id,
            targetStage: 'blueprints',
            resultMessage: `已更新第 ${chNum} 章蓝图`,
          });
          break;
        }

        case 'open_book': {
          const book = resolveTargetBook(bridge, p, createdBookId);
          if (!book) {
            updated.push({ ...act, status: 'error', resultMessage: '未找到要打开的作品' });
            break;
          }
          const rawStage = asString(p.stage) as WorkspaceStage;
          const stage: WorkspaceStage = VALID_STAGES.has(rawStage) ? rawStage : 'setup';
          bridge.openBook(book.id, stage);
          openedStage = stage;
          updated.push({
            ...act,
            status: 'done',
            targetBookId: book.id,
            targetStage: stage,
            resultMessage: `已打开《${book.title}》`,
          });
          break;
        }

        case 'add_knowledge': {
          const book = resolveTargetBook(bridge, p, createdBookId);
          if (!book) {
            updated.push({ ...act, status: 'error', resultMessage: '未找到目标作品' });
            break;
          }
          const title = asString(p.title);
          const content = asString(p.content);
          if (!title || !content) {
            updated.push({ ...act, status: 'error', resultMessage: '缺少资料标题或正文内容' });
            break;
          }
          if (!bridge.addKnowledgeDoc) {
            updated.push({ ...act, status: 'error', resultMessage: '当前上下文不支持写入知识库' });
            break;
          }
          bridge.addKnowledgeDoc(book.id, title, content, 'author-material');
          updated.push({
            ...act,
            status: 'done',
            targetBookId: book.id,
            targetStage: 'knowledge',
            resultMessage: `已写入创作资料道「${title}」（已切块供 AI 检索）`,
          });
          break;
        }

        case 'start_draft': {
          const book = resolveTargetBook(bridge, p, createdBookId);
          if (!book) {
            updated.push({ ...act, status: 'error', resultMessage: '未找到目标作品' });
            break;
          }
          const chNum = Math.max(1, Math.round(asNumber(p.chapterNumber) ?? 1));
          const existingCh = book.chapters.find((c) => c.chapterNumber === chNum);
          if (existingCh?.status === 'finalized') {
            updated.push({
              ...act,
              status: 'error',
              resultMessage: `第 ${chNum} 章已定稿只读，不能直接覆盖起草`,
            });
            break;
          }
          const authorNote = asString(p.authorNote) || undefined;
          bridge.openBook(book.id, 'chapters');
          void bridge.startDraftGeneration(book.id, chNum, undefined, authorNote);
          openedStage = 'chapters';
          updated.push({
            ...act,
            status: 'done',
            targetBookId: book.id,
            targetStage: 'chapters',
            resultMessage: `已触发《${book.title}》第 ${chNum} 章起草工作流`,
          });
          break;
        }

        case 'start_review': {
          const book = resolveTargetBook(bridge, p, createdBookId);
          if (!book) {
            updated.push({ ...act, status: 'error', resultMessage: '未找到目标作品' });
            break;
          }
          const chNum = Math.max(1, Math.round(asNumber(p.chapterNumber) ?? 1));
          const existingCh = book.chapters.find((c) => c.chapterNumber === chNum);
          if (!existingCh || !existingCh.content.trim()) {
            updated.push({
              ...act,
              status: 'error',
              resultMessage: `第 ${chNum} 章暂无正文可供审稿`,
            });
            break;
          }
          bridge.openBook(book.id, 'chapters');
          void bridge.startReviewGeneration(book.id, chNum);
          openedStage = 'chapters';
          updated.push({
            ...act,
            status: 'done',
            targetBookId: book.id,
            targetStage: 'chapters',
            resultMessage: `已触发《${book.title}》第 ${chNum} 章 AI 审稿`,
          });
          break;
        }
      }
    } catch (err) {
      updated.push({
        ...act,
        status: 'error',
        resultMessage: err instanceof Error ? err.message : '执行失败',
      });
    }
  }

  return { updated, createdBookId, openedStage };
}

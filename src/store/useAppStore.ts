import { create } from 'zustand';
import {
  AnnotationItem,
  AppLockSettings,
  AppSettings,
  ArchitectureSuggestion,
  AssistantActionItem,
  AssistantContextPin,
  AssistantMessage,
  AssistantToolTrace,
  BookArchitecture,
  BookCoverConfig,
  BookProject,
  BookSetup,
  BookVolume,
  BlueprintSuggestion,
  ChapterBlueprint,
  ChapterRecord,
  CharacterProfile,
  CharacterProposal,
  CharacterRelation,
  FactLedgerEntry,
  FieldCandidateItem,
  GenerationRun,
  KeyItemEntry,
  KnowledgeDoc,
  MaterialRole,
  ModelConfig,
  PendingDiffSession,
  PendingRippleDraft,
  PlotThread,
  PostFinalizeStep,
  PromptModuleKey,
  PromptTemplateOverride,
  ReferenceArchive,
  ReviewIssue,
  SkippedReviewNote,
  StorySecret,
  TimelineEntry,
  WebDavConfig,
  WikiEntry,
  WorkspaceStage,
  WritingSkill,
} from '../types/novel';
import { INITIAL_BOOKS, INITIAL_RUNS, INITIAL_SETTINGS } from '../data/mockSeed';
import { chunkTextByParagraph, countChineseAndWords, uid } from '../utils/format';
import { mergeDiffBlocks } from '../utils/diff';
import { replaceAcrossEditableChapters } from '../utils/editorHelpers';
import { filterSurvivingIssuesForDrift } from '../utils/paragraphPatch';
import { detectStyleLeaks, selectStyleSamplesByQuantile } from '../utils/styleSample';
import {
  buildChapterDiagnostics,
  mockAutoRecheck,
  mockBlueprintRipplePatch,
  mockCheckBlueprints,
  mockGenerateReview,
  mockParagraphPatchRevise,
  mockSelectionTransform,
  mockStreamAnnotateBatch,
  mockStreamDraft,
} from '../services/mockApi';
import {
  backendClient,
  extractBackendError,
  isTauriRuntime,
  NativeAppInfo,
} from '../services/client';
import {
  extractMustAppearForChapter,
  formatNumberedParagraphs,
  mapRustPatchBlocksToDiffBlocks,
  parseBlueprintCheckFromText,
  parsePatchPayloadFromText,
  parseRecheckResultsFromText,
  parseReviewIssuesFromText,
} from '../services/desktopWorkflows';
import {
  buildActionProtocolPrompt,
  runAssistantActions,
  splitAssistantActionBlock,
} from '../services/assistantActions';
import {
  buildContextPinsSection,
  buildReadToolsProtocolPrompt,
  executeAgentReadTools,
  KnowledgeLaneSearcher,
  splitAssistantReadBlock,
} from '../services/agentReadTools';
import {
  buildChoiceProtocolPrompt,
  formatChoiceSubmission,
  splitAssistantChoiceBlock,
} from '../utils/agentChoices';
import { splitThinkContent, stripThinkTags } from '../utils/thinkFilter';
import { extractContextWindowFromError, resolveContextWindow } from '../utils/contextWindow';
import { classifyReviewQuotes } from '../utils/quoteAnchor';
import { extractAndNormalizeCast, renameCharacterPreservingAliases } from '../utils/castNormalizer';
import {
  buildModuleBookContext,
  formatActiveSkillsForStage,
  promptTemplateKey,
  resolvePromptTemplate,
  WritingLang,
} from '../utils/promptTemplates';
import { splitFieldCandidateBlocks } from '../utils/fieldCandidates';
import {
  formatAntiAiRulesForPrompt,
  resolveEffectiveAntiAiRuleIds,
} from '../utils/antiAiRules';
import {
  buildMockWikiCompileJson,
  buildWikiCompileMessages,
  buildWikiIndexMarkdown,
  computePendingWikiDocs,
  parseAndMergeWikiCompile,
} from '../utils/wikiEngine';
import { partitionStorySecretsForChapter } from '../utils/storySecrets';
import { translateErrorCode } from '../i18n';

const STORAGE_KEY = 'inkwell-studio-state-v3';
const LEGACY_STORAGE_KEYS = ['inkwell-studio-state-v2'];

interface PersistedSlice {
  books: BookProject[];
  settings: AppSettings;
  runs: GenerationRun[];
  assistantThreads?: Record<string, AssistantMessage[]>;
}

function sanitizeRestoredThreads(
  raw: unknown,
): Record<string, AssistantMessage[]> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, AssistantMessage[]> = {};
  for (const [k, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    out[k] = list.map((item) => {
      const msg = item as AssistantMessage;
      if (msg && msg.status === 'streaming') {
        return {
          ...msg,
          status: 'cancelled' as const,
          content: msg.content || '（上次会话已中断）',
        };
      }
      return msg;
    });
  }
  return out;
}

function sanitizeRestoredRuns(runs: GenerationRun[]): GenerationRun[] {
  return runs.map((r) =>
    r.status === 'running'
      ? { ...r, status: 'cancelled' as const, finishedAt: r.finishedAt ?? new Date().toISOString() }
      : r,
  );
}

function computeRunStreamUpdate(accumulated: string, targetChars = 2200) {
  const split = splitThinkContent(accumulated, true);
  const thinkingOutput = split.thinking;
  const visible = split.visible;
  let phase: GenerationRun['phase'] = 'connecting';
  let progress = 8;
  if (visible.trim().length > 0) {
    phase = 'writing';
    const ratio = Math.min(1, visible.length / Math.max(400, targetChars));
    progress = Math.min(96, Math.max(36, Math.round(35 + ratio * 61)));
  } else if (thinkingOutput.length > 0 || split.isThinkingNow) {
    phase = 'thinking';
    const thinkRatio = Math.min(1, thinkingOutput.length / 1200);
    progress = Math.min(35, Math.max(10, Math.round(10 + thinkRatio * 25)));
  }
  return {
    phase,
    thinkingOutput: thinkingOutput || undefined,
    streamOutput: visible,
    progress,
  };
}

function loadPersisted(): PersistedSlice {
  try {
    for (const legacyKey of LEGACY_STORAGE_KEYS) {
      window.localStorage.removeItem(legacyKey);
    }
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedSlice>;
      if (Array.isArray(parsed.books) && parsed.settings && Array.isArray(parsed.runs)) {
        return {
          books: parsed.books,
          settings: {
            ...INITIAL_SETTINGS,
            ...parsed.settings,
            appLock: parsed.settings.appLock ?? INITIAL_SETTINGS.appLock,
            webdav: parsed.settings.webdav ?? INITIAL_SETTINGS.webdav,
            promptTemplates: parsed.settings.promptTemplates ?? {},
          },
          runs: sanitizeRestoredRuns(parsed.runs),
          assistantThreads: sanitizeRestoredThreads(parsed.assistantThreads),
        };
      }
    }
  } catch {
    // ignore storage errors
  }
  return {
    books: structuredClone(INITIAL_BOOKS),
    settings: structuredClone(INITIAL_SETTINGS),
    runs: structuredClone(INITIAL_RUNS),
    assistantThreads: {},
  };
}

function savePersisted(slice: PersistedSlice) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(slice));
  } catch {
    // ignore quota errors
  }
}

export interface ToastMessage {
  id: string;
  text: string;
  tone: 'info' | 'success' | 'warn';
  createdAt: number;
}

export interface ConfirmDialogRequest {
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  onConfirm: () => void | Promise<void>;
}

interface AssistantUndoEntry {
  prevBooks: BookProject[];
  prevActiveBookId: string | null;
  prevActiveStage: WorkspaceStage;
  createdBookId: string | null;
}

const activeControllers = new Map<string, AbortController>();
const nativeRunIdMap = new Map<string, string>();
const assistantUndoSnapshots = new Map<string, AssistantUndoEntry>();
const unsavedMirrorTimers = new Map<string, number>();
const unsavedBaseSnapshots = new Map<string, string>();
let assistantAbortController: AbortController | null = null;
let assistantNativeRunId: string | null = null;
let assistantSessionSeq = 0;
let assistantActiveSessionId: number | null = null;
const assistantCancelledSessions = new Set<number>();
let assistantDeltaFlushRaf: number | null = null;
const lastSavedBookUpdatedAt = new Map<string, string>();

function scheduleUnsavedMirror(
  bookId: string,
  chapterNumber: number,
  content: string,
  openAnnotations: AnnotationItem[],
) {
  if (!isTauriRuntime()) return;
  const existing = unsavedMirrorTimers.get(bookId);
  if (existing !== undefined) {
    window.clearTimeout(existing);
  }
  const baseKey = `${bookId}:${chapterNumber}`;
  const baseContent = unsavedBaseSnapshots.get(baseKey);
  const timer = window.setTimeout(() => {
    unsavedMirrorTimers.delete(bookId);
    void backendClient
      .saveUnsavedCopy(bookId, {
        version: 1,
        chapterNumber,
        content,
        baseContent,
        openAnnotations,
        savedAt: new Date().toISOString(),
      })
      .catch(() => {});
  }, 3000);
  unsavedMirrorTimers.set(bookId, timer);
}

function clearUnsavedMirrorTimer(bookId: string) {
  const existing = unsavedMirrorTimers.get(bookId);
  if (existing !== undefined) {
    window.clearTimeout(existing);
    unsavedMirrorTimers.delete(bookId);
  }
}

function toDesktopModelPayload(m: ModelConfig | null | undefined) {
  if (!m) return null;
  return {
    id: m.id,
    name: m.name,
    protocol: m.protocol,
    baseUrl: m.baseUrl,
    modelName: m.modelName,
    contextWindow: m.contextWindow,
    isLocal: m.isLocal,
  };
}

function resolveRetrievalModelsPayload(settings: AppSettings) {
  const emb = settings.routing.embedding
    ? settings.models.find((m) => m.id === settings.routing.embedding) ?? null
    : null;
  const rr = settings.routing.rerank
    ? settings.models.find((m) => m.id === settings.routing.rerank) ?? null
    : null;
  return {
    embeddingModel: toDesktopModelPayload(emb),
    rerankModel: toDesktopModelPayload(rr),
    proxy: settings.proxy,
  };
}

function buildAssistantSystemPrompt(
  books: BookProject[],
  book: BookProject | undefined,
  activeStage: WorkspaceStage,
  activeChapterNumber: number,
  includeContext: boolean,
  globalTemplates?: AppSettings['promptTemplates'],
  contextPins: AssistantContextPin[] = [],
): string {
  const actionSpec = buildActionProtocolPrompt(books);
  const choiceSpec = buildChoiceProtocolPrompt();
  const readToolsSpec = buildReadToolsProtocolPrompt(book, activeChapterNumber);
  const pinsSection = buildContextPinsSection(book, contextPins, activeChapterNumber);
  const lang: WritingLang = book?.setup.writingLanguage === 'en' ? 'en' : 'zh';
  const resolved = resolvePromptTemplate(
    'assistant',
    lang,
    globalTemplates,
    book?.promptTemplates,
  );

  if (!book || !includeContext) {
    return [
      resolved.effectiveSystemPrompt,
      '严格遵循作者主导原则：绝不删除作品或覆盖已定稿正文。',
      pinsSection,
      readToolsSpec,
      actionSpec,
      choiceSpec,
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  const isEn = lang === 'en';
  const lines: string[] = [
    resolved.effectiveSystemPrompt,
    isEn
      ? 'Strict spoiler & epistemic guard: never assume characters know restricted secrets outside their knownBy list, and never spoil events after the current chapter.'
      : '严格遵守视角信息差与防剧透边界：未在 knownBy 名单内的角色绝不可知晓受限故事秘密，不提前剧透当前章之后的事件。',
  ];

  lines.push(`\n## 当前作品上下文`);
  lines.push(`- 书名：《${book.title}》${book.subtitle ? `（${book.subtitle}）` : ''}`);
  lines.push(`- 题材：${book.setup.genre || '未设定'} | 目标：${book.setup.targetChapters} 章 × ${book.setup.wordsPerChapter} 字`);
  if (book.setup.logline) lines.push(`- 梗概：${book.setup.logline}`);
  if (book.setup.styleNotes) lines.push(`- 文风约束：${book.setup.styleNotes}`);
  const activeDirectives = (book.setup.steeringDirectives ?? [])
    .filter((d) => d.enabled && d.text.trim())
    .map((d) => `  - ${d.text.trim()}`);
  if (activeDirectives.length > 0) {
    lines.push(`- 作者长期写作叮嘱（高优先级遵守）：\n${activeDirectives.join('\n')}`);
  }
  const antiAiText = formatAntiAiRulesForPrompt(book.setup.antiAiRuleIds, lang);
  if (antiAiText) {
    lines.push(antiAiText);
  }
  const wikiIndexText = buildWikiIndexMarkdown(
    book.wiki?.entries ?? [],
    activeChapterNumber,
    { onlyConfirmed: true, lang },
  );
  if (wikiIndexText) {
    lines.push(wikiIndexText);
  }
  if (book.architecture.premise) {
    lines.push(`- 故事前提：${book.architecture.premise.slice(0, 600)}`);
  }
  if (book.architecture.worldview) {
    lines.push(`- 世界观摘要：${book.architecture.worldview.slice(0, 800)}`);
  }
  if (book.architecture.outline) {
    lines.push(`- 大纲摘要：${book.architecture.outline.slice(0, 800)}`);
  }

  if (book.characters.length > 0) {
    const charLines = book.characters.slice(0, 12).map((c) => {
      const latest = [...c.timeline]
        .filter((t) => t.effectiveChapter <= activeChapterNumber)
        .sort((a, b) => b.effectiveChapter - a.effectiveChapter)[0];
      const stateStr = latest
        ? `第${latest.effectiveChapter}章状态：${latest.location || ''} ${latest.physicalState || ''} ${latest.summary || ''}`.trim()
        : (c.summary || c.traits || '').slice(0, 80);
      const deathTag =
        !c.alive && (!c.deathChapter || c.deathChapter <= activeChapterNumber) ? '（已死亡）' : '';
      return `  - ${c.name}（${c.role}${deathTag}）：${stateStr}`;
    });
    lines.push(`- 角色状态（截至第 ${activeChapterNumber} 章）：\n${charLines.join('\n')}`);
  }

  if (book.storySecrets.length > 0) {
    const secLines = book.storySecrets.slice(0, 10).map((sec) => {
      const knownNames = Object.entries(sec.knownBy)
        .filter(([, ch]) => ch <= activeChapterNumber)
        .map(([cid]) => book.characters.find((c) => c.id === cid)?.name ?? cid);
      return `  - [${sec.visibility}] ${sec.title}：当前知情角色=${knownNames.length ? knownNames.join('、') : '无'}`;
    });
    lines.push(`- 故事秘密与视角边界：\n${secLines.join('\n')}`);
  }

  const visibleThreads = book.threads
    .filter((t) => t.status !== 'resolved')
    .flatMap((t) => {
      if (t.scheduleKind === 'later') {
        const priorEvidence = (t.evidence ?? []).filter(
          (ev) => ev.chapterNumber <= activeChapterNumber,
        );
        if (priorEvidence.length === 0) return [];
        const cues = priorEvidence.map((ev) => `第${ev.chapterNumber}章：${ev.text}`).join('；');
        return [`  - [远期暗线表面线索] ${cues}`];
      }
      return [
        `  - [${t.kind}] ${t.title}（埋设第 ${t.seededChapter} 章 → 目标第 ${t.dueChapter} 章）：${t.description.slice(0, 120)}`,
      ];
    })
    .slice(0, 10);
  if (visibleThreads.length > 0) {
    lines.push(`- 进行中伏笔线索：\n${visibleThreads.join('\n')}`);
  }

  lines.push(`- 当前工作区：${activeStage} | 当前章节：第 ${activeChapterNumber} 章`);
  const bp = book.blueprints.find((b) => b.chapterNumber === activeChapterNumber);
  if (bp) {
    lines.push(
      `- 第 ${activeChapterNumber} 章蓝图：《${bp.title}》 目标=${bp.goal}；冲突=${bp.conflict}；转折=${bp.turningPoint}；章末钩子=${bp.hook}`,
    );
  }
  const ch = book.chapters.find((c) => c.chapterNumber === activeChapterNumber);
  if (ch && ch.content.trim()) {
    const snippet = ch.content.trim();
    const trimmed = snippet.length > 2400 ? `${snippet.slice(0, 2400)}\n…（后续已省略）` : snippet;
    lines.push(`- 第 ${activeChapterNumber} 章当前正文（${ch.status}）：\n${trimmed}`);
  }

  // 注入知识库创作资料道（硬排除拆书参考 reference 与 >= 当前章的定稿章节）
  const kbAuthorDocs = book.knowledge.filter(
    (d) => d.materialRole === 'author-material' && d.content.trim().length > 0,
  );
  if (kbAuthorDocs.length > 0) {
    const kbLines = kbAuthorDocs.slice(0, 8).map((d) => {
      const body = d.content.trim();
      const preview = body.length > 320 ? `${body.slice(0, 320)}…` : body;
      return `  - 【${d.title}】${preview}`;
    });
    lines.push(`- 知识库创作资料道（共 ${kbAuthorDocs.length} 篇，拆书参考已硬隔离）：\n${kbLines.join('\n')}`);
  }

  if (pinsSection) {
    lines.push(pinsSection);
  }
  if (readToolsSpec) {
    lines.push(readToolsSpec);
  }
  lines.push(actionSpec);
  lines.push(choiceSpec);
  return lines.join('\n');
}
function buildFieldAssistantSystemPrompt(
  book: BookProject | undefined,
  target: Pick<AssistantFieldTarget, 'fieldLabel' | 'currentText'>,
  activeChapterNumber: number,
  globalTemplates?: AppSettings['promptTemplates'],
): string {
  const lang: WritingLang = book?.setup.writingLanguage === 'en' ? 'en' : 'zh';
  const resolved = resolvePromptTemplate(
    'assistant',
    lang,
    globalTemplates,
    book?.promptTemplates,
  );
  const bookContext = book
    ? buildModuleBookContext(book, 'review', activeChapterNumber)
    : '';
  const archExtra: string[] = [];
  if (book?.architecture.outline.trim()) {
    archExtra.push(
      `${lang === 'en' ? '- Outline' : '- 主线大纲'}：${book.architecture.outline.trim().slice(0, 700)}`,
    );
  }
  const currentSnippet = target.currentText.trim()
    ? target.currentText.trim()
    : lang === 'en'
      ? '(Currently empty)'
      : '（当前为空）';

  const fieldProtocol =
    lang === 'en'
      ? [
          `[Isolated Field Refinement Session]`,
          `- Target Field: "${target.fieldLabel}"`,
          `- Strict Boundary: Focus ONLY on drafting or polishing "${target.fieldLabel}". Do NOT emit \`\`\`inkwell-action\`\`\` blocks.`,
          `- REQUIRED Candidate Format: Whenever you propose text to fill into "${target.fieldLabel}", wrap EACH clean, ready-to-paste candidate in a \`\`\`inkwell-field\`\`\` JSON block (keep any brief commentary outside the block):`,
          '```inkwell-field',
          '{"label":"Option 1","text":"Clean final text ready to paste into the field with zero meta commentary"}',
          '```',
          `- Auto-Apply Rule: You CANNOT directly edit the UI by saying "Done/Applied". When the author explicitly tells you to use/apply an option (e.g. "use option 1", "apply this"), you MUST output an \`\`\`inkwell-field\`\`\` block containing the COMPLETE final text and \`"apply": true\`. NEVER put chat confirmation text inside \`"text"\`.`,
          `- Current Field Text:\n${currentSnippet}`,
        ].join('\n')
      : [
          `【独立字段微调会话（不与主 AI 助手混用上下文）】`,
          `- 目标栏位：「${target.fieldLabel}」`,
          `- 职责边界：仅围绕「${target.fieldLabel}」补全或润色，严禁输出 \`\`\`inkwell-action\`\`\` 动作块。`,
          `- 候选成稿协议（必须严格遵守）：每次给出可填入「${target.fieldLabel}」的文本时，**必须**把每一版纯净成稿放入独立的 \`\`\`inkwell-field\`\`\` JSON 代码块中，解释或取舍说明写在代码块外面，严禁把解释废话写进 \`text\`：`,
          '```inkwell-field',
          '{"label":"方案一（简练版）","text":"可直接填入栏位的纯净正文，不含标题、说明或客套话"}',
          '```',
          `- 自动写入协议（极其重要）：你无法仅靠口头回复“已写入”就改掉表单！当作者明确要求采用某版方案（例如说“使用方案一”“写入这版”“就按这个填”）时，你**必须**输出一个带 \`"apply": true\` 且 \`text\` 为**完整最终成稿正文**的 \`\`\`inkwell-field\`\`\` 代码块，系统会自动把 \`text\` 精准填入「${target.fieldLabel}」；严禁把“已将方案一写入……”这类提示语写进 \`text\`！`,
          `- 该栏位当前原文：\n${currentSnippet}`,
        ].join('\n');

  return [
    resolved.effectiveSystemPrompt,
    fieldProtocol,
    bookContext,
    archExtra.length ? archExtra.join('\n') : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function buildBlueprintCheckAssistantSystemPrompt(
  book: BookProject,
  focusChapterNumber: number | undefined,
  settings: AppSettings,
): string {
  const lang: WritingLang = book.setup.writingLanguage === 'en' ? 'en' : 'zh';
  const resolved = resolvePromptTemplate(
    'blueprint-check',
    lang,
    settings.promptTemplates,
    book.promptTemplates,
  );
  const bookContext = buildModuleBookContext(book, 'blueprint-check', focusChapterNumber);
  const planningSkills = formatActiveSkillsForStage(settings.skills, 'planning');

  const secretsSummary = book.storySecrets.length
    ? book.storySecrets
        .map((sec) => {
          const knownList = Object.entries(sec.knownBy)
            .map(([cid, ch]) => {
              const name = book.characters.find((c) => c.id === cid)?.name ?? cid;
              return `${name}(第${ch}章起)`;
            })
            .join('、');
          return `- [${sec.visibility}] ${sec.title}（计划揭晓第${sec.revealChapter}章${sec.readerRevealedChapter ? `，读者第${sec.readerRevealedChapter}章已知` : ''}；已知角色：${knownList || '无'}）：${sec.fact}`;
        })
        .join('\n')
    : '（暂无故事秘密）';

  const blueprintsSummary = book.blueprints
    .map((bp) => {
      const povName = bp.povCharacterId
        ? book.characters.find((c) => c.id === bp.povCharacterId)?.name ?? bp.povCharacterId
        : '未指定';
      const chapter = book.chapters.find((c) => c.chapterNumber === bp.chapterNumber);
      return [
        `### 第 ${bp.chapterNumber} 章《${bp.title}》（${chapter?.status === 'finalized' ? '已定稿·只读' : bp.locked ? '已锁定' : '未定稿'}｜POV：${povName}）`,
        `- 主角小目标：${bp.goal || '（空）'}`,
        `- 核心冲突：${bp.conflict || '（空）'}`,
        `- 关键转折：${bp.turningPoint || '（空）'}`,
        `- 章末钩子：${bp.hook || '（空）'}`,
        bp.startState ? `- 起始状态：${bp.startState}` : '',
        bp.endState ? `- 结束状态：${bp.endState}` : '',
        bp.mustAvoid ? `- 本章禁区：${bp.mustAvoid}` : '',
        bp.notes ? `- 备注：${bp.notes}` : '',
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n\n');

  const actionRule = [
    '【蓝图检查与协作协议】',
    '1. 当作者发起「检查」时，请用清晰的 Markdown 结构输出审查报告（不要输出 JSON 数组，也不要擅自输出动作块），按章节逐项列出：① 视角越界（epistemic_leak，牢记 revealChapter 已到绝不自动授予未在 knownBy 角色知情权）② 时间线与角色生死矛盾 ③ 缺失的可写要素（如目标/冲突/转折/钩子为空）④ 具体可执行改进建议。',
    '2. 只有当作者在后续对话中明确要求「帮我补全/修改/写入第 N 章蓝图」时，才在回复末尾附上 ```inkwell-action``` JSON 代码块，仅允许使用 `upsert_blueprint` 动作（绝不修改已定稿章节）：',
    '```inkwell-action',
    '{"actions":[{"type":"upsert_blueprint","chapterNumber":1,"title":"章名","goal":"主角小目标","conflict":"核心冲突","turningPoint":"关键转折","hook":"章末钩子","notes":"备注"}]}',
    '```',
  ].join('\n');

  return [
    resolved.effectiveSystemPrompt.replace(
      /仅输出合法 JSON 数组[\s\S]*$/m,
      '在当前对话栏审查模式中，请直接输出清晰结构化的 Markdown 审查报告与可执行建议（不要输出原始 JSON 数组）。',
    ),
    actionRule,
    bookContext,
    `【故事秘密与知情边界】\n${secretsSummary}`,
    `【全部章节蓝图（共 ${book.blueprints.length} 章${focusChapterNumber ? `，当前正在查看第 ${focusChapterNumber} 章` : ''}）】\n${blueprintsSummary}`,
    planningSkills.length ? `【激活规划写作规则】\n${planningSkills.join('\n\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function buildCharacterChatSystemPrompt(
  book: BookProject,
  characterId: string,
  asOfChapter: number,
): string {
  const char = book.characters.find((c) => c.id === characterId);
  if (!char) {
    return '你正在以小说角色口吻与作者对话，请保持人物自然语气。';
  }
  const latest = [...char.timeline]
    .filter((t) => t.effectiveChapter <= asOfChapter)
    .sort((a, b) => b.effectiveChapter - a.effectiveChapter)[0];
  const rels = char.relations.filter((r) => r.effectiveChapter <= asOfChapter);
  const secPart = partitionStorySecretsForChapter(book.storySecrets, asOfChapter, char.id);
  const antiAiText = formatAntiAiRulesForPrompt(
    book.setup.antiAiRuleIds,
    book.setup.writingLanguage === 'en' ? 'en' : 'zh',
  );

  return [
    `你现在完全进入《${book.title}》中的角色「${char.name}」（${char.role}），正以第 ${asOfChapter} 章的时间点直接与作者对话。`,
    '【扮演原则】',
    '1. 始终以第一人称和符合人物身份、时代与性格的真实口吻回应，禁止跳戏成 AI 助手或分析报告。',
    '2. 严格遵守下方的视角已知边界：对于「未知秘密」中的任何真相，你一无所知，绝不可说破、猜中或暗示。',
    '3. 回应保持简洁有画面感（100–300 字为宜），自然流露你的执念、防备、潜台词或当下处境。',
    `\n【你的档案】\n- 姓名：${char.name}${char.aliases.length ? `（别名：${char.aliases.join('、')}）` : ''}\n- 简介：${char.summary || '暂无'}\n- 性格特征：${char.traits || '暂无'}\n- 背景：${char.background || '暂无'}`,
    latest
      ? `【截至第 ${asOfChapter} 章你的处境】位置=${latest.location || '未知'}；身体=${latest.physicalState || '平稳'}；心理=${latest.mentalState || '—'}；近况=${latest.summary}`
      : `【截至第 ${asOfChapter} 章】按初始设定状态出场。`,
    rels.length > 0
      ? `【你当下的人际关系】${rels.map((r) => `对${r.targetName}：${r.label}`).join('；')}`
      : '',
    secPart.knownFacts.length > 0
      ? `【你已知的真相】${secPart.knownFacts.map((s) => `${s.title}（${s.fact}）`).join('；')}`
      : '',
    secPart.protectedSecrets.length > 0
      ? `【你绝对不知道的秘密（严禁透露或暗示）】${secPart.protectedSecrets.map((s) => s.title).join('、')}`
      : '',
    book.setup.styleNotes ? `【全书语感基调】${book.setup.styleNotes}` : '',
    antiAiText,
  ]
    .filter(Boolean)
    .join('\n\n');
}

function buildKnowledgeQaAssistantSystemPrompt(
  book: BookProject,
  scopeChapter: number,
  settings: AppSettings,
): string {
  const lang: WritingLang = book.setup.writingLanguage === 'en' ? 'en' : 'zh';
  const resolved = resolvePromptTemplate(
    'assistant',
    lang,
    settings.promptTemplates,
    book.promptTemplates,
  );

  const authorDocs = book.knowledge.filter(
    (d) => d.materialRole === 'author-material' && d.content.trim().length > 0,
  );
  const finalizedDocs = book.knowledge.filter(
    (d) =>
      d.materialRole === 'finalized-chapter' &&
      (d.sourceChapter ?? 0) > 0 &&
      (d.sourceChapter ?? 0) < scopeChapter,
  );

  const authorSection = authorDocs.length
    ? authorDocs
        .slice(0, 16)
        .map((d) => {
          const text = d.content.trim();
          const clipped = text.length > 1600 ? `${text.slice(0, 1600)}\n…（已截断）` : text;
          return `### 【创作资料】${d.title}\n${clipped}`;
        })
        .join('\n\n')
    : '（当前创作资料书架为空）';

  const finalizedSection = finalizedDocs.length
    ? finalizedDocs
        .slice(-6)
        .map((d) => {
          const text = d.content.trim();
          const clipped = text.length > 600 ? `${text.slice(0, 600)}…` : text;
          return `### 【定稿第 ${d.sourceChapter} 章】${d.title}\n${clipped}`;
        })
        .join('\n\n')
    : `（第 ${scopeChapter} 章之前暂无已定稿章节）`;

  const bookBrief = [
    `【当前作品档案】`,
    `- 书名：《${book.title}》${book.subtitle ? `（${book.subtitle}）` : ''}`,
    `- 题材：${book.setup.genre || '未设定'}`,
    book.setup.logline ? `- 梗概：${book.setup.logline}` : '',
    book.setup.styleNotes ? `- 文风约束：${book.setup.styleNotes}` : '',
    book.architecture.worldview
      ? `- 世界观：${book.architecture.worldview.trim().slice(0, 600)}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  const protocol = [
    '【知识库 AI 助手专属规则（独立上下文）】',
    '1. 严格以本作品的「创作资料道」与第 ' +
      scopeChapter +
      ' 章之前的「定稿章节道」为唯一事实来源回答问题；引用时注明来源资料名或章节号，未记录的设定须明确告知作者尚未入库，绝不凭空编造既成事实。',
    '2. 严守防剧透与书架隔离红线：拆书参考档案已硬隔离，不引用未来章节内容。',
    '3. 当作者明确要求「把某份设定整理/补充并写入知识库」时，在回复末尾附上 ```inkwell-action``` 代码块，仅允许使用 `add_knowledge` 动作：',
    '```inkwell-action',
    '{"actions":[{"type":"add_knowledge","title":"资料标题.md","content":"完整结构化资料正文"}]}',
    '```',
  ].join('\n');

  return [
    resolved.effectiveSystemPrompt,
    protocol,
    bookBrief,
    `【创作资料道（共 ${authorDocs.length} 篇）】\n${authorSection}`,
    `【前文定稿章节道（< 第 ${scopeChapter} 章，共 ${finalizedDocs.length} 篇）】\n${finalizedSection}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

const pendingBookSaveTimers = new Map<string, number>();
const initial = loadPersisted();

function scheduleBookSave(book: BookProject) {
  const existing = pendingBookSaveTimers.get(book.id);
  if (existing !== undefined) {
    window.clearTimeout(existing);
  }
  const timer = window.setTimeout(() => {
    pendingBookSaveTimers.delete(book.id);
    void backendClient
      .saveBook(book)
      .then(() => {
        lastSavedBookUpdatedAt.set(book.id, book.updatedAt);
      })
      .catch((err) => {
        console.error('[inkwell] failed to save book to SQLite:', err);
      });
  }, 220);
  pendingBookSaveTimers.set(book.id, timer);
}

async function flushBookSave(book: BookProject): Promise<void> {
  const existing = pendingBookSaveTimers.get(book.id);
  if (existing !== undefined) {
    window.clearTimeout(existing);
    pendingBookSaveTimers.delete(book.id);
  }
  await backendClient.saveBook(book);
  lastSavedBookUpdatedAt.set(book.id, book.updatedAt);
}

function resolveModelForStage(
  settings: AppSettings,
  stageKey?: keyof AppSettings['routing'],
  overrideId?: string,
): ModelConfig | undefined {
  const enabledModels = settings.models.filter((m) => m.enabled !== false);
  const targetId =
    overrideId || (stageKey ? settings.routing[stageKey] : undefined) || settings.defaultModelId;
  return (
    enabledModels.find((m) => m.id === targetId) ??
    enabledModels.find((m) => m.id === settings.defaultModelId) ??
    enabledModels.find((m) => m.isDefault) ??
    enabledModels[0]
  );
}

function resolveModelName(
  settings: AppSettings,
  stageKey?: keyof AppSettings['routing'],
  overrideId?: string,
): string {
  return resolveModelForStage(settings, stageKey, overrideId)?.name ?? '默认模型';
}

async function ensureModelReadyInDesktop(
  model: ModelConfig | undefined,
  pushToast: (text: string, tone?: ToastMessage['tone']) => void,
  openSettings: () => void,
): Promise<ModelConfig | null> {
  if (!model) {
    pushToast('请先在「设置 → AI 模型」添加可用模型', 'warn');
    openSettings();
    return null;
  }
  if (model.isLocal || model.protocol === 'local-cli') return model;
  const hasKey = await backendClient.hasSecret(`llm:${model.id}`).catch(() => false);
  if (!hasKey) {
    pushToast(
      `请先在「设置 → AI 模型」为「${model.name}」配置 API Key，或切换至本地 Ollama 模型`,
      'warn',
    );
    openSettings();
    return null;
  }
  return model;
}

async function invokeDesktopLlmStream(params: {
  localRunId?: string;
  bookId: string;
  chapterNumber?: number;
  title: string;
  model: ModelConfig;
  proxy: AppSettings['proxy'];
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  onDelta?: (delta: string, accumulated: string, timestamp?: string) => void;
}): Promise<{
  status: 'completed' | 'cancelled' | 'failed';
  text: string;
  errorCode?: string;
  errorDetail?: string;
  recoveryCandidate?: string;
}> {
  let accumulated = '';
  let outcome: {
    status: 'completed' | 'cancelled' | 'failed';
    text: string;
    errorCode?: string;
    errorDetail?: string;
    recoveryCandidate?: string;
  } = { status: 'completed', text: '' };

  try {
    const nativeRunId = await backendClient.startLlmStreamRun({
      bookId: params.bookId,
      chapterNumber: params.chapterNumber,
      title: params.title,
      model: {
        id: params.model.id,
        name: params.model.name,
        protocol: params.model.protocol,
        baseUrl: params.model.baseUrl,
        modelName: params.model.modelName,
        contextWindow: params.model.contextWindow,
        isLocal: params.model.isLocal,
      },
      proxy: params.proxy,
      messages: params.messages,
      onEvent: (event) => {
        if (event.kind === 'started' && params.localRunId) {
          nativeRunIdMap.set(params.localRunId, event.run_id);
          return;
        }
        if (event.kind === 'delta' && event.delta) {
          accumulated += event.delta;
          params.onDelta?.(event.delta, accumulated, event.timestamp);
          return;
        }
        if (event.kind === 'completed') {
          outcome = { status: 'completed', text: event.text ?? accumulated };
          return;
        }
        if (event.kind === 'cancelled') {
          outcome = {
            status: 'cancelled',
            text: accumulated,
            recoveryCandidate: event.recovery_candidate ?? (accumulated || undefined),
          };
          return;
        }
        if (event.kind === 'failed') {
          outcome = {
            status: 'failed',
            text: accumulated,
            errorCode: event.error_code ?? 'LLM_NETWORK_ERROR',
            recoveryCandidate: event.recovery_candidate ?? (accumulated || undefined),
          };
        }
      },
    });
    if (nativeRunId && params.localRunId) {
      nativeRunIdMap.set(params.localRunId, nativeRunId);
    }
    if (outcome.status === 'completed' && !outcome.text && accumulated) {
      outcome.text = accumulated;
    }
    return outcome;
  } catch (err) {
    const { code, detail } = extractBackendError(err);
    return {
      status: 'failed',
      text: accumulated,
      errorCode: code,
      errorDetail: detail,
      recoveryCandidate: accumulated || undefined,
    };
  } finally {
    if (params.localRunId) {
      nativeRunIdMap.delete(params.localRunId);
    }
  }
}

export interface AssistantFieldTarget {
  threadKey: string;
  mode: 'field' | 'blueprint-check' | 'knowledge-qa' | 'run-monitor' | 'character-chat';
  fieldLabel: string;
  currentText: string;
  draftPrompt: string;
  onApply?: (nextText: string) => void;
  allowActions?: boolean;
  focusChapterNumber?: number;
  characterId?: string;
  runId?: string;
  nonce: number;
}

interface AppState {
  nativeAppInfo: NativeAppInfo | null;
  desktopBootstrapped: boolean;
  activeLeaseId: string | null;
  isLocked: boolean;
  books: BookProject[];
  settings: AppSettings;
  runs: GenerationRun[];

  activeBookId: string | null;
  activeStage: WorkspaceStage;
  activeChapterNumber: number;
  focusMode: boolean;
  runDrawerOpen: boolean;
  runDrawerTab: 'active' | 'history' | 'diagnostics' | 'usage';
  assistantOpen: boolean;
  assistantThreads: Record<string, AssistantMessage[]>;
  assistantFieldThreads: Record<string, AssistantMessage[]>;
  assistantStreamingThreadKey: string | null;
  assistantIncludeContext: boolean;
  assistantAutoExecute: boolean;
  assistantModelId: string;
  assistantFieldTarget: AssistantFieldTarget | null;
  assistantContextPins: AssistantContextPin[];
  settingsOpen: boolean;
  settingsTab: 'backup' | 'models' | 'routing' | 'prompts' | 'skills' | 'proxy' | 'appearance' | 'about';
  commandOpen: boolean;
  trashDrawerOpen: boolean;
  exportModalOpen: boolean;
  batchModalOpen: boolean;
  coverModalBookId: string | null;
  rippleModalOpen: boolean;
  rippleDraft: PendingRippleDraft | null;
  pendingDiff: PendingDiffSession | null;
  allSkippedNotice: { bookId: string; chapterNumber: number; notes: SkippedReviewNote[] } | null;
  confirmDialog: ConfirmDialogRequest | null;
  toasts: ToastMessage[];

  // Desktop bootstrap & Local App Lock (no account system)
  bootstrapDesktop: () => Promise<void>;
  unlockApp: (passcode: string) => Promise<{ ok: boolean; error?: string }>;
  lockApp: () => void;
  updateAppLock: (patch: Partial<AppLockSettings>) => void;

  // UI Navigation
  openBook: (bookId: string, stage?: WorkspaceStage) => void;
  closeBook: () => void;
  setStage: (stage: WorkspaceStage) => void;
  setActiveChapterNumber: (n: number) => void;
  setFocusMode: (open: boolean) => void;
  toggleFocusMode: () => void;
  setRunDrawerOpen: (
    open: boolean,
    tab?: 'active' | 'history' | 'diagnostics' | 'usage',
  ) => void;
  setAssistantOpen: (open: boolean) => void;
  toggleAssistant: () => void;
  openAssistantForField: (
    target: Omit<AssistantFieldTarget, 'threadKey' | 'mode' | 'draftPrompt' | 'nonce'> & {
      fieldKey?: string;
      draftPrompt?: string;
    },
  ) => void;
  openAssistantForBlueprintCheck: (
    bookId: string,
    focusChapterNumber?: number,
    autoSend?: boolean,
    customPrompt?: string,
  ) => void;
  openAssistantForKnowledgeQa: (
    bookId: string,
    scopeChapter?: number,
    autoSend?: boolean,
    customPrompt?: string,
  ) => void;
  openAssistantForCharacterChat: (
    bookId: string,
    characterId: string,
    asOfChapter: number,
  ) => void;
  openAssistantForRun: (runId: string) => void;
  clearAssistantFieldTarget: () => void;
  setAssistantIncludeContext: (include: boolean) => void;
  setAssistantAutoExecute: (auto: boolean) => void;
  setAssistantModelId: (modelId: string) => void;
  clearAssistantThread: (threadKey?: string) => void;
  sendAssistantMessage: (prompt: string) => Promise<void>;
  submitAssistantChoice: (
    threadKey: string,
    messageId: string,
    selectedOptionIds: string[],
    otherText: string,
  ) => Promise<void>;
  addAssistantContextPin: (pin: Omit<AssistantContextPin, 'id'>) => void;
  removeAssistantContextPin: (pinId: string) => void;
  clearAssistantContextPins: () => void;
  executeAssistantMessageActions: (threadKey: string, messageId: string) => void;
  undoAssistantMessageActions: (threadKey: string, messageId: string) => Promise<void>;
  dismissAssistantMessageActions: (threadKey: string, messageId: string) => void;
  applyFieldCandidate: (threadKey: string, messageId: string, candidateId: string) => void;
  undoFieldCandidate: (threadKey: string, messageId: string, candidateId: string) => void;
  stopAssistantStream: () => void;
  setSettingsOpen: (
    open: boolean,
    tab?: 'backup' | 'models' | 'routing' | 'prompts' | 'skills' | 'proxy' | 'appearance' | 'about',
  ) => void;
  setCommandOpen: (open: boolean) => void;
  setTrashDrawerOpen: (open: boolean) => void;
  setExportModalOpen: (open: boolean) => void;
  setBatchModalOpen: (open: boolean) => void;
  setCoverModalBookId: (bookId: string | null) => void;
  setRippleModalOpen: (open: boolean) => void;
  pushToast: (text: string, tone?: ToastMessage['tone']) => void;
  dismissToast: (id: string) => void;
  clearToasts: () => void;
  openConfirm: (req: ConfirmDialogRequest) => void;
  closeConfirm: () => void;

  // Library CRUD
  createBook: (input: {
    title: string;
    subtitle: string;
    genre: string;
    targetChapters: number;
    wordsPerChapter: number;
    coverTone: BookProject['coverTone'];
  }) => string;
  importNovelWithIntent: (input: {
    title: string;
    rawText: string;
    intent: 'style-only' | 'breakdown' | 'manuscript';
    targetBookId?: string;
    options?: {
      includeKnowledge?: boolean;
      includeStyle?: boolean;
      includeGlobal?: boolean;
      includeBlueprints?: boolean;
    };
  }) => string;
  updateBookCover: (bookId: string, cover: BookCoverConfig) => void;
  deleteBook: (bookId: string) => void;

  // Setup & Secrets & Architecture & Ledgers
  updateSetup: (bookId: string, patch: Partial<BookSetup>) => void;
  toggleAntiAiRule: (bookId: string, ruleId: string) => void;
  addSteeringDirective: (bookId: string, text: string) => void;
  toggleSteeringDirective: (bookId: string, directiveId: string) => void;
  deleteSteeringDirective: (bookId: string, directiveId: string) => void;
  upsertFactEntry: (bookId: string, entry: FactLedgerEntry) => void;
  confirmFactEntry: (bookId: string, factId: string, confirmed: boolean) => void;
  deleteFactEntry: (bookId: string, factId: string) => void;
  upsertKeyItem: (bookId: string, item: KeyItemEntry) => void;
  deleteKeyItem: (bookId: string, itemId: string) => void;
  upsertWikiEntry: (bookId: string, entry: WikiEntry) => void;
  confirmWikiEntry: (bookId: string, entryId: string, confirmed: boolean) => void;
  confirmAllWikiEntries: (bookId: string) => void;
  deleteWikiEntry: (bookId: string, entryId: string) => void;
  resolveWikiConflict: (bookId: string, conflictId: string, resolved: boolean) => void;
  compileKnowledgeWiki: (bookId: string, mode?: 'incremental' | 'full') => Promise<void>;
  upsertStorySecret: (bookId: string, secret: StorySecret) => void;
  deleteStorySecret: (bookId: string, secretId: string) => void;
  updateArchitecture: (bookId: string, patch: Partial<BookArchitecture>) => void;
  resolveSuggestion: (
    bookId: string,
    suggestionId: string,
    status: ArchitectureSuggestion['status'],
  ) => void;
  applyReferenceArchiveToBook: (bookId: string, archiveId: string, mode: 'replace' | 'append') => void;
  deleteReferenceArchive: (bookId: string, archiveId: string) => void;

  // Characters & Proposals
  addCharacter: (bookId: string, name: string, role: CharacterProfile['role']) => string;
  updateCharacter: (bookId: string, charId: string, patch: Partial<CharacterProfile>) => void;
  addTimelineEntry: (
    bookId: string,
    charId: string,
    entry: Omit<TimelineEntry, 'id'>,
  ) => void;
  addRelation: (
    bookId: string,
    charId: string,
    rel: Omit<CharacterRelation, 'id'>,
  ) => void;
  resolveCharacterProposal: (
    bookId: string,
    proposalId: string,
    status: CharacterProposal['status'],
  ) => void;

  // Threads
  addThread: (bookId: string, thread: Omit<PlotThread, 'id'>) => void;
  updateThread: (bookId: string, threadId: string, patch: Partial<PlotThread>) => void;
  deferThread: (bookId: string, threadId: string, delta: number) => void;
  deleteThread: (bookId: string, threadId: string) => void;

  // Blueprints & Ripple Patch & Volumes
  upsertVolume: (bookId: string, volume: BookVolume) => void;
  deleteVolume: (bookId: string, volumeId: string) => void;
  addBlueprint: (bookId: string) => number;
  updateBlueprint: (
    bookId: string,
    chapterNumber: number,
    patch: Partial<ChapterBlueprint>,
  ) => void;
  dismissBlueprintWarning: (
    bookId: string,
    chapterNumber: number,
    warningId: string,
    scope: 'chapter' | 'book',
  ) => void;
  resolveBlueprintSuggestion: (
    bookId: string,
    suggestionId: string,
    status: BlueprintSuggestion['status'],
  ) => void;
  runBlueprintAiCheck: (bookId: string) => Promise<void>;
  generateRippleDraft: (
    bookId: string,
    startChapter: number,
    endChapter: number,
    targetField: NonNullable<PendingRippleDraft['targetField']>,
    instruction: string,
  ) => Promise<void>;
  toggleRippleField: (chapterNumber: number, field: string) => void;
  toggleRippleChapter: (chapterNumber: number, checked: boolean) => void;
  applyRippleDraft: () => void;
  discardRippleDraft: () => void;

  // Chapters & Post-Finalize Pipeline
  ensureChapter: (bookId: string, chapterNumber: number) => ChapterRecord;
  updateChapterContent: (bookId: string, chapterNumber: number, content: string) => void;
  replaceAcrossChapters: (
    bookId: string,
    query: string,
    replacement: string,
  ) => {
    totalReplaced: number;
    updatedChapterCount: number;
    skippedFinalizedChapters: number;
    skippedFinalizedMatches: number;
  };
  updateChapterTitle: (bookId: string, chapterNumber: number, title: string) => void;
  updateChapterBeatSheet: (bookId: string, chapterNumber: number, beatSheet: string) => void;
  finalizeChapter: (bookId: string, chapterNumber: number, simulateFailStep?: boolean) => void;
  retryPostFinalizeStep: (
    bookId: string,
    chapterNumber: number,
    stepKey: PostFinalizeStep['key'],
  ) => void;
  reopenChapter: (bookId: string, chapterNumber: number) => void;
  trashChapter: (bookId: string, chapterNumber: number) => void;
  restoreTrashItem: (bookId: string, trashId: string) => void;
  deleteTrashItemForever: (bookId: string, trashId: string) => void;
  restoreVersionAsDraft: (bookId: string, chapterNumber: number, versionId: string) => void;
  flushExplicitSave: (bookId: string) => Promise<void>;
  applyUnsavedCopy: (bookId: string) => void;
  dismissUnsavedCopy: (bookId: string) => void;

  // Reviews & Annotations
  toggleReviewSelected: (bookId: string, chapterNumber: number, reviewId: string) => void;
  addAuthorReview: (
    bookId: string,
    chapterNumber: number,
    summary: string,
    quote?: string,
  ) => void;
  reopenReviewIssue: (bookId: string, chapterNumber: number, reviewId: string) => void;
  deleteReview: (bookId: string, chapterNumber: number, reviewId: string) => void;
  addAnnotation: (bookId: string, chapterNumber: number, quote: string, comment: string) => void;
  updateAnnotation: (
    bookId: string,
    chapterNumber: number,
    annotationId: string,
    patch: Partial<AnnotationItem>,
  ) => void;
  regenerateAnnotationProposal: (bookId: string, chapterNumber: number, annotationId: string) => Promise<void>;
  deleteAnnotation: (bookId: string, chapterNumber: number, annotationId: string) => void;

  // Diff Session
  setPendingDiffChoice: (blockId: string, choice: 'original' | 'revised') => void;
  setAllPendingDiffChoices: (choice: 'original' | 'revised') => void;
  acceptPendingDiff: () => Promise<void>;
  cancelPendingDiff: () => void;
  dismissAllSkippedNotice: () => void;
  learnModelContextWindow: (modelId: string, errorDetail?: string) => void;

  // AI Workflows (mocked streaming)
  startDraftGeneration: (
    bookId: string,
    chapterNumber: number,
    modelId: string,
    authorNote: string,
    simulateFail?: boolean,
  ) => Promise<void>;
  startBatchDraft: (bookId: string, startChapter: number, count: number) => Promise<void>;
  startReviewGeneration: (
    bookId: string,
    chapterNumber: number,
    overrideModelId?: string,
  ) => Promise<void>;
  startReviseGeneration: (
    bookId: string,
    chapterNumber: number,
    customInstruction: string,
  ) => Promise<void>;
  startAnnotateBatch: (bookId: string, chapterNumber: number) => Promise<void>;
  runSelectionTool: (
    bookId: string,
    chapterNumber: number,
    action: 'continue' | 'polish' | 'expand' | 'dialogue' | 'custom',
    selectedText: string,
    customInstruction?: string,
    followingStopAnchor?: string,
  ) => Promise<string | null>;
  cancelRun: (runId: string) => void;
  retryRun: (runId: string, overrideModelId?: string) => Promise<void>;
  continueRun: (runId: string) => Promise<void>;
  applyRecoveryCandidate: (runId: string) => void;
  discardRecoveryCandidate: (runId: string) => void;
  setRunArchived: (runId: string, archived: boolean) => void;
  archiveAllHistoryRuns: () => void;
  deleteRun: (runId: string) => void;
  clearHistoryRuns: (archivedOnly: boolean) => void;

  // Knowledge Base
  addKnowledgeDoc: (
    bookId: string,
    title: string,
    content: string,
    materialRole?: MaterialRole,
    replaceDocId?: string,
    silent?: boolean,
  ) => string;
  updateKnowledgeDoc: (
    bookId: string,
    docId: string,
    content: string,
    title?: string,
    silent?: boolean,
  ) => void;
  deleteKnowledgeDoc: (bookId: string, docId: string) => void;

  // Settings, Backup & WebDAV
  updateSettings: (patch: Partial<AppSettings>) => void;
  updateWebDav: (patch: Partial<WebDavConfig>) => void;
  testWebDavConnection: () => Promise<{ ok: boolean; message: string }>;
  backupToWebDav: () => Promise<{ ok: boolean; message: string }>;
  buildLocalArchiveJson: () => string;
  importLocalArchiveJson: (rawJson: string) => { ok: boolean; message: string };
  restorePortableArchiveZip: (bytes: number[]) => Promise<{ ok: boolean; message: string }>;
  toggleTheme: () => void;
  upsertModel: (model: ModelConfig) => void;
  deleteModel: (modelId: string) => void;
  setDefaultModel: (modelId: string) => void;
  upsertSkill: (skill: WritingSkill) => void;
  deleteSkill: (skillId: string) => void;
  upsertGlobalPromptTemplate: (
    moduleKey: PromptModuleKey,
    writingLanguage: WritingLang,
    override: Omit<PromptTemplateOverride, 'updatedAt'>,
  ) => void;
  resetGlobalPromptTemplate: (moduleKey: PromptModuleKey, writingLanguage: WritingLang) => void;
  upsertBookPromptTemplate: (
    bookId: string,
    moduleKey: PromptModuleKey,
    writingLanguage: WritingLang,
    override: Omit<PromptTemplateOverride, 'updatedAt'>,
  ) => void;
  resetBookPromptTemplate: (
    bookId: string,
    moduleKey: PromptModuleKey,
    writingLanguage: WritingLang,
  ) => void;
  resetDemoData: () => Promise<void>;
}

function persistState(get: () => AppState) {
  const s = get();
  savePersisted({
    books: s.books,
    settings: s.settings,
    runs: s.runs,
    assistantThreads: s.assistantThreads,
  });
  if (isTauriRuntime() && s.desktopBootstrapped) {
    for (const book of s.books) {
      if (lastSavedBookUpdatedAt.get(book.id) !== book.updatedAt) {
        scheduleBookSave(book);
      }
    }
  }
}

function mutateBook(
  books: BookProject[],
  bookId: string,
  updater: (b: BookProject) => BookProject,
): BookProject[] {
  return books.map((b) =>
    b.id === bookId ? { ...updater(b), updatedAt: new Date().toISOString() } : b,
  );
}

function closeRunMonitorIfWatching(
  get: () => AppState,
  set: (partial: Partial<AppState>) => void,
  runId: string,
) {
  const s = get();
  if (
    s.assistantOpen &&
    s.assistantFieldTarget?.mode === 'run-monitor' &&
    s.assistantFieldTarget.runId === runId
  ) {
    set({ assistantOpen: false, assistantFieldTarget: null });
  }
}

export const useAppStore = create<AppState>((set, get) => ({
  nativeAppInfo: null,
  desktopBootstrapped: false,
  activeLeaseId: null,
  isLocked: isTauriRuntime() ? false : initial.settings.appLock.enabled,
  books: initial.books,
  settings: initial.settings,
  runs: initial.runs,

  activeBookId: null,
  activeStage: 'chapters',
  activeChapterNumber: 3,
  focusMode: false,
  runDrawerOpen: false,
  runDrawerTab: 'active',
  assistantOpen: false,
  assistantThreads: initial.assistantThreads ?? {},
  assistantFieldThreads: {},
  assistantStreamingThreadKey: null,
  assistantIncludeContext: true,
  assistantAutoExecute: true,
  assistantModelId: '',
  assistantFieldTarget: null,
  assistantContextPins: [],
  settingsOpen: false,
  settingsTab: 'models',
  commandOpen: false,
  trashDrawerOpen: false,
  exportModalOpen: false,
  batchModalOpen: false,
  coverModalBookId: null,
  rippleModalOpen: false,
  rippleDraft: null,
  pendingDiff: null,
  allSkippedNotice: null,
  confirmDialog: null,
  toasts: [],

  bootstrapDesktop: async () => {
    if (!isTauriRuntime() || get().desktopBootstrapped) return;
    try {
      const [info, lockStatus, summaries] = await Promise.all([
        backendClient.getAppInfo(),
        backendClient.getLockStatus(),
        backendClient.listBooksSummary(),
      ]);

      let loadedBooks: BookProject[] = [];
      if (summaries && summaries.length > 0) {
        const results = await Promise.all(
          summaries.map((sum) => backendClient.getBook<BookProject>(sum.id)),
        );
        loadedBooks = results.filter((b): b is BookProject => Boolean(b));
      }

      lastSavedBookUpdatedAt.clear();
      const damagedTitles: string[] = [];
      const reconciledBooks: BookProject[] = [];
      for (const b of loadedBooks) {
        lastSavedBookUpdatedAt.set(b.id, b.updatedAt);
        if (b.unsavedCopyDamaged) {
          damagedTitles.push(b.title);
        }
        if (b.unsavedCopy) {
          const targetCh = b.chapters.find(
            (c) => c.chapterNumber === b.unsavedCopy?.chapterNumber,
          );
          const sameContent = targetCh && targetCh.content === b.unsavedCopy.content;
          const extraAnns = (b.unsavedCopy.openAnnotations ?? []).filter(
            (ua) => !targetCh?.annotations.some((ca) => ca.id === ua.id),
          );
          // 态 1：留存内容与已保存正文完全一致且无额外未执行批注 -> 静默清理
          if (sameContent && extraAnns.length === 0) {
            void backendClient.clearUnsavedCopy(b.id).catch(() => {});
            reconciledBooks.push({ ...b, unsavedCopy: undefined, unsavedCopyDamaged: undefined });
            continue;
          }
        }
        reconciledBooks.push({ ...b, unsavedCopyDamaged: undefined });
      }
      loadedBooks = reconciledBooks;

      if (damagedTitles.length > 0) {
        get().pushToast(
          `《${damagedTitles.join('》《')}》的未保存留存文件已损坏，已改名 .bad 保留在作品目录中`,
          'warn',
        );
      }

      set((s) => ({
        nativeAppInfo: info,
        desktopBootstrapped: true,
        books: loadedBooks,
        isLocked: Boolean(lockStatus?.enabled && lockStatus?.hasPasscode),
        settings: {
          ...s.settings,
          appLock: {
            enabled: Boolean(lockStatus?.enabled),
            passcode: '',
            hint: lockStatus?.hint ?? '',
          },
          webdav: {
            ...s.settings.webdav,
            // 桌面端密码仅存本地加密保险箱，不在前端状态中保留明文
            passwordMasked: '',
          },
        },
      }));
    } catch (err) {
      const { code, detail } = extractBackendError(err);
      const msg = translateErrorCode(get().settings.locale, code);
      get().pushToast(detail ? `${msg}：${detail}` : msg, 'warn');
      set({ desktopBootstrapped: true });
    }
  },

  unlockApp: async (passcode) => {
    if (isTauriRuntime()) {
      try {
        const ok = await backendClient.verifyLock(passcode);
        if (!ok) {
          return {
            ok: false,
            error: translateErrorCode(get().settings.locale, 'LOCK_INVALID_PASSCODE'),
          };
        }
        set({ isLocked: false });
        get().pushToast('已解锁', 'success');
        return { ok: true };
      } catch (err) {
        const { code } = extractBackendError(err);
        return { ok: false, error: translateErrorCode(get().settings.locale, code) };
      }
    }
    const { appLock } = get().settings;
    if (!appLock.enabled || !appLock.passcode) {
      set({ isLocked: false });
      return { ok: true };
    }
    if (passcode !== appLock.passcode) {
      return { ok: false, error: '锁定密码不正确' };
    }
    set({ isLocked: false });
    get().pushToast('已解锁', 'success');
    return { ok: true };
  },

  lockApp: () => {
    if (!get().settings.appLock.enabled) {
      get().pushToast('请先在设置 → 安全与备份中启用锁定密码', 'warn');
      set({ settingsOpen: true, settingsTab: 'backup' });
      return;
    }
    set({
      isLocked: true,
      settingsOpen: false,
      commandOpen: false,
      runDrawerOpen: false,
      trashDrawerOpen: false,
    });
  },

  updateAppLock: (patch) => {
    set((s) => ({
      settings: {
        ...s.settings,
        appLock: { ...s.settings.appLock, ...patch },
      },
    }));
    persistState(get);
  },

  openBook: (bookId, stage) => {
    const prevBookId = get().activeBookId;
    const prevLeaseId = get().activeLeaseId;
    const book = get().books.find((b) => b.id === bookId);
    if (!book) return;
    const defaultChapter =
      book.chapters.find((c) => c.status === 'draft' || c.status === 'reopened')?.chapterNumber ??
      book.chapters[book.chapters.length - 1]?.chapterNumber ??
      1;
    set((s) => ({
      activeBookId: bookId,
      activeStage: stage ?? (book.chapters.length > 0 ? 'chapters' : 'setup'),
      activeChapterNumber: defaultChapter,
      settingsOpen: false,
      pendingDiff: null,
      assistantFieldTarget: prevBookId === bookId ? s.assistantFieldTarget : null,
      // 跨作品切换自动清空未接受的蓝图联动提案，绝不跨书串味
      rippleDraft: s.rippleDraft?.bookId === bookId ? s.rippleDraft : null,
    }));

    if (isTauriRuntime()) {
      if (prevBookId && prevLeaseId && prevBookId !== bookId) {
        void backendClient.releaseLease(prevBookId, prevLeaseId).catch(() => {});
      }
      if (prevBookId !== bookId || !prevLeaseId) {
        void backendClient
          .acquireLease(bookId, 'main')
          .then((lease) => {
            if (lease && get().activeBookId === bookId) {
              set({ activeLeaseId: lease.leaseId });
            }
          })
          .catch((err) => {
            const { code } = extractBackendError(err);
            get().pushToast(translateErrorCode(get().settings.locale, code), 'warn');
            if (code === 'LEASE_CONFLICT') {
              set({ activeBookId: null, activeLeaseId: null });
            }
          });
      }
    }
  },

  closeBook: () => {
    const { activeBookId, activeLeaseId } = get();
    if (isTauriRuntime() && activeBookId && activeLeaseId) {
      void backendClient.releaseLease(activeBookId, activeLeaseId).catch(() => {});
    }
    set({
      activeBookId: null,
      activeLeaseId: null,
      focusMode: false,
      settingsOpen: false,
      pendingDiff: null,
      assistantFieldTarget: null,
      assistantContextPins: [],
      trashDrawerOpen: false,
      rippleDraft: null,
    });
  },
  setStage: (stage) => set({ activeStage: stage, settingsOpen: false, pendingDiff: null }),
  setActiveChapterNumber: (n) => set({ activeChapterNumber: n, settingsOpen: false, pendingDiff: null }),
  setFocusMode: (open) =>
    set((s) => ({
      focusMode: open,
      assistantOpen: open ? false : s.assistantOpen,
    })),
  toggleFocusMode: () =>
    set((s) => {
      if (!s.activeBookId) return s;
      const next = !s.focusMode;
      return {
        focusMode: next,
        assistantOpen: next ? false : s.assistantOpen,
      };
    }),
  setRunDrawerOpen: (open, tab) =>
    set((s) => ({ runDrawerOpen: open, runDrawerTab: tab ?? s.runDrawerTab })),
  setSettingsOpen: (open, tab) =>
    set((s) => ({ settingsOpen: open, settingsTab: tab ?? s.settingsTab })),
  setCommandOpen: (open) => set({ commandOpen: open }),
  setTrashDrawerOpen: (open) => set({ trashDrawerOpen: open }),
  setExportModalOpen: (open) => set({ exportModalOpen: open }),
  setBatchModalOpen: (open) => set({ batchModalOpen: open }),
  setCoverModalBookId: (bookId) => set({ coverModalBookId: bookId }),
  setRippleModalOpen: (open) => set({ rippleModalOpen: open }),

  pushToast: (text, tone = 'info') => {
    const id = uid('toast');
    const createdAt = Date.now();
    set((s) => ({ toasts: [...s.toasts.slice(-4), { id, text, tone, createdAt }] }));
  },

  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  clearToasts: () => set({ toasts: [] }),
  openConfirm: (req) => set({ confirmDialog: req }),
  closeConfirm: () => set({ confirmDialog: null }),

  createBook: (input) => {
    const id = uid('book');
    const now = new Date().toISOString();
    const book: BookProject = {
      id,
      title: input.title.trim() || '未命名作品',
      subtitle: input.subtitle.trim() || '新建本地作品',
      coverTone: input.coverTone,
      coverConfig: {
        kind: 'paper-ink',
        palette: input.coverTone,
        layout: 'thread-label',
        badgeText: input.genre.slice(0, 4) || '新作',
        bandText: input.subtitle || '',
        overlayTitle: true,
      },
      createdAt: now,
      updatedAt: now,
      setup: {
        genre: input.genre.trim() || '未分类',
        audience: '通用读者',
        writingLanguage: 'zh',
        targetChapters: input.targetChapters || 20,
        wordsPerChapter: input.wordsPerChapter || 3000,
        logline: '',
        styleNotes: '',
        mustAppearRules: '',
      },
      storySecrets: [],
      architecture: {
        premise: '',
        premiseConfirmed: false,
        worldview: '',
        worldviewConfirmed: false,
        outline: '',
        outlineConfirmed: false,
        suggestions: [],
      },
      characters: [],
      characterProposals: [],
      threads: [],
      blueprints: [
        {
          chapterNumber: 1,
          title: '开篇',
          goal: '',
          conflict: '',
          turningPoint: '',
          hook: '',
          characterIds: [],
          notes: '',
          warnings: [],
        },
      ],
      blueprintSuggestions: [],
      chapters: [
        {
          id: uid('ch'),
          chapterNumber: 1,
          title: '开篇',
          status: 'planned',
          content: '',
          summary: '',
          updatedAt: now,
          reviews: [],
          annotations: [],
          versions: [],
        },
      ],
      trash: [],
      knowledge: [],
      referenceArchives: [],
    };
    set((s) => ({
      books: [book, ...s.books],
      activeBookId: id,
      activeStage: 'setup',
      activeChapterNumber: 1,
    }));
    persistState(get);
    get().pushToast(`已创建《${book.title}》`, 'success');
    return id;
  },

  importNovelWithIntent: ({ title, rawText, intent, targetBookId, options }) => {
    const now = new Date().toISOString();
    const segments = rawText
      .split(/\n(?=第[零一二三四五六七八九十百千万0-9]+章)/)
      .map((s) => s.trim())
      .filter(Boolean);
    const parsedChapters = (segments.length ? segments : [rawText.trim()].filter(Boolean)).map(
      (seg, idx) => {
        const lines = seg.split('\n');
        const heading = lines[0]?.length <= 36 ? lines[0].trim() : `第 ${idx + 1} 章`;
        const body = lines[0]?.length <= 36 ? lines.slice(1).join('\n').trim() : seg;
        return { title: heading, content: body || seg };
      },
    );

    if (intent === 'style-only' || intent === 'breakdown') {
      const sampleReport = selectStyleSamplesByQuantile(parsedChapters, 30);
      const styleSummary = `经五分位采样（${sampleReport.selected.length} 章，跳过 ${sampleReport.skippedMetaCount} 篇非正文 / ${sampleReport.skippedShortCount} 章短章）：叙述偏克制冷静，多用短句与环境物象推进，避免空泛情绪形容。`;
      const leakedTerms = detectStyleLeaks(styleSummary, [title]);

      const archive: ReferenceArchive = {
        id: uid('ref-arch'),
        sourceTitle: title.trim() || '未命名参考书',
        intent,
        createdAt: now,
        sampledChapters: sampleReport.selected.map((s) => s.title),
        styleSummary,
        leakedTerms,
        inferredGenre: intent === 'breakdown' ? '悬疑 / 氛围叙事（隔离拆解）' : undefined,
        inferredWorldview:
          intent === 'breakdown'
            ? '以封闭空间或阶段性异常事件作为推进器，每章围绕一件物理载体推进信息差。'
            : undefined,
        inferredCast:
          intent === 'breakdown'
            ? [{ name: '观察者主角（示例）', role: '主角', note: '已脱敏，未写入本书角色表' }]
            : undefined,
        inferredBeats:
          intent === 'breakdown'
            ? parsedChapters.slice(0, 6).map((c, i) => ({
                chapterNumber: i + 1,
                title: c.title,
                summary: c.content.slice(0, 56).replace(/\s+/g, ' '),
              }))
            : undefined,
      };

      const targetId = targetBookId ?? get().activeBookId ?? get().books[0]?.id;
      if (targetId) {
        set((s) => ({
          books: mutateBook(s.books, targetId, (b) => ({
            ...b,
            referenceArchives: [archive, ...b.referenceArchives],
            knowledge:
              intent === 'breakdown' && options?.includeKnowledge !== false
                ? [
                    {
                      id: uid('kb'),
                      title: `${title || '参考书'}（参考隔离）.txt`,
                      sourceType: 'reference',
                      materialRole: 'reference',
                      content: rawText,
                      chunks: chunkTextByParagraph(rawText),
                      updatedAt: now,
                    },
                    ...b.knowledge,
                  ]
                : b.knowledge,
          })),
          activeBookId: targetId,
          activeStage: 'knowledge',
        }));
        persistState(get);
        if (isTauriRuntime()) {
          void (async () => {
            try {
              const rustSample = await backendClient.selectStyleSamples(parsedChapters, 30);
              const sampledTitles = rustSample?.selected.map((x) => x.title) ?? archive.sampledChapters;
              let summary = rustSample
                ? `经 Rust 五分位采样（${rustSample.selected.length} 章，跳过 ${rustSample.skippedMetaCount} 篇非正文 / ${rustSample.skippedShortCount} 章短章，约 ${rustSample.estimatedTokens} tokens）：叙述偏克制冷静，多用短句与环境物象推进，避免空泛情绪形容。`
                : archive.styleSummary;

              // 若桌面端已配置可用模型，则进一步调用真实 LLM 执行脱敏文风提取
              const model = resolveModelForStage(get().settings, 'planning');
              const hasKey = model?.isLocal
                ? true
                : model
                  ? await backendClient.hasSecret(`llm:${model.id}`).catch(() => false)
                  : false;
              if (model && hasKey && rustSample && rustSample.selected.length > 0) {
                const sampleText = rustSample.selected
                  .map((x) => `### ${x.title}\n${x.content.slice(0, 1200)}`)
                  .join('\n\n');
                const targetBookForStyle = get().books.find((b) => b.id === targetId);
                const styleLang: WritingLang =
                  targetBookForStyle?.setup.writingLanguage === 'en' ? 'en' : 'zh';
                const styleTpl = resolvePromptTemplate(
                  'style-extract',
                  styleLang,
                  get().settings.promptTemplates,
                  targetBookForStyle?.promptTemplates,
                );
                const built = await backendClient.buildWorkflowPrompt({
                  workflow: 'style-extract',
                  writingLanguage: styleLang,
                  content: sampleText,
                  customGuidance: styleTpl.customGuidance,
                  roleTone: styleTpl.roleTone || undefined,
                  activeSkills: formatActiveSkillsForStage(get().settings.skills, 'planning'),
                });
                const llmRes = await invokeDesktopLlmStream({
                  bookId: targetId,
                  title: `文风提取 · ${title || '参考书'}`,
                  model,
                  proxy: get().settings.proxy,
                  messages: built?.messages ?? [
                    { role: 'system', content: styleTpl.effectiveSystemPrompt },
                    { role: 'user', content: sampleText },
                  ],
                });
                if (llmRes.status === 'completed' && llmRes.text.trim()) {
                  summary = llmRes.text.trim();
                }
              }

              const leaks =
                (await backendClient.detectStyleLeaks(summary, [title].filter(Boolean)).catch(() => null)) ??
                detectStyleLeaks(summary, [title]);

              set((s) => ({
                books: mutateBook(s.books, targetId, (b) => ({
                  ...b,
                  referenceArchives: b.referenceArchives.map((a) =>
                    a.id === archive.id
                      ? { ...a, sampledChapters: sampledTitles, styleSummary: summary, leakedTerms: leaks }
                      : a,
                  ),
                })),
              }));
              persistState(get);
            } catch {
              // keep initial sample summary
            }
          })();
        }
        get().pushToast(
          intent === 'style-only'
            ? '已完成五分位文风提取（隔离存档，未修改本书设定）'
            : '参考书已隔离拆解，不会污染本书设定与蓝图',
          'success',
        );
        return targetId;
      }
    }

    // 导入原稿续写（阶段顺序：style -> blueprints -> global）
    const id = uid('book');
    const chapters: ChapterRecord[] = parsedChapters.map((pc, idx) => ({
      id: uid('ch'),
      chapterNumber: idx + 1,
      title: pc.title,
      status: 'finalized',
      content: pc.content,
      summary: `${pc.title}（导入原稿）`,
      updatedAt: now,
      finalizedAt: now,
      reviews: [],
      annotations: [],
      versions: [
        {
          id: uid('ver'),
          label: '导入定稿',
          kind: 'finalized',
          content: pc.content,
          wordCount: countChineseAndWords(pc.content),
          createdAt: now,
        },
      ],
    }));

    const blueprints: ChapterBlueprint[] = parsedChapters.map((pc, idx) => ({
      chapterNumber: idx + 1,
      title: pc.title,
      goal: '从导入原稿反推本章目标',
      conflict: '待完善',
      turningPoint: '待完善',
      hook: '待完善',
      characterIds: [],
      notes: '',
      warnings: [],
    }));

    const knowledge: KnowledgeDoc[] = parsedChapters.map((pc, idx) => ({
      id: uid('kb'),
      title: `第 ${idx + 1} 章定稿 · ${pc.title}`,
      sourceType: 'chapter-final',
      materialRole: 'finalized-chapter',
      sourceChapter: idx + 1,
      content: pc.content,
      chunks: chunkTextByParagraph(pc.content),
      updatedAt: now,
    }));

    // 阶段 3（blueprints -> global）：基于全书全部章节提取角色并归并同姓衍生称呼为次要别名
    const castReport = extractAndNormalizeCast(
      chapters.map((c) => ({
        chapterNumber: c.chapterNumber,
        title: c.title,
        content: c.content,
      })),
    );

    const book: BookProject = {
      id,
      title: title.trim() || '导入作品',
      subtitle: `已导入 ${chapters.length} 章原稿（按 蓝图→全书角色归并 顺序索引）`,
      coverTone: 'forest',
      coverConfig: {
        kind: 'paper-ink',
        palette: 'forest',
        layout: 'thread-label',
        badgeText: '续写',
        bandText: `自第 ${chapters.length + 1} 章接续`,
        overlayTitle: true,
      },
      createdAt: now,
      updatedAt: now,
      setup: {
        genre: '导入续写',
        audience: '通用读者',
        writingLanguage: 'zh',
        targetChapters: Math.max(12, chapters.length + 5),
        wordsPerChapter: 3000,
        logline: '从已有原稿继续写作。',
        styleNotes: '',
        mustAppearRules: '',
      },
      storySecrets: [],
      architecture: {
        premise: '',
        premiseConfirmed: false,
        worldview: '',
        worldviewConfirmed: false,
        outline: '',
        outlineConfirmed: false,
        suggestions: [],
      },
      characters: castReport.characters,
      characterProposals: [],
      threads: [],
      blueprints,
      blueprintSuggestions: [],
      chapters,
      trash: [],
      knowledge,
      referenceArchives: [],
    };

    set((s) => ({
      books: [book, ...s.books],
      activeBookId: id,
      activeStage: 'chapters',
      activeChapterNumber: chapters[0]?.chapterNumber ?? 1,
    }));
    persistState(get);
    get().pushToast(
      castReport.characters.length > 0
        ? `已导入 ${chapters.length} 章原稿，全书归并 ${castReport.characters.length} 名角色（合并 ${castReport.mergedAliasCount} 个别名）`
        : `已将 ${chapters.length} 章原稿导入为定稿`,
      'success',
    );
    return id;
  },

  updateBookCover: (bookId, cover) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        coverConfig: cover,
        coverTone:
          cover.palette === 'ink'
            ? 'slate'
            : cover.palette,
      })),
    }));
    persistState(get);
    get().pushToast('封面装帧已保存', 'success');
  },

  deleteBook: (bookId) => {
    const timer = pendingBookSaveTimers.get(bookId);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      pendingBookSaveTimers.delete(bookId);
    }
    lastSavedBookUpdatedAt.delete(bookId);
    if (isTauriRuntime()) {
      void backendClient.deleteBook(bookId).catch((err) => {
        const { code } = extractBackendError(err);
        get().pushToast(translateErrorCode(get().settings.locale, code), 'warn');
      });
    }
    set((s) => {
      const nextThreads = { ...s.assistantThreads };
      delete nextThreads[bookId];
      return {
        books: s.books.filter((b) => b.id !== bookId),
        assistantThreads: nextThreads,
        activeBookId: s.activeBookId === bookId ? null : s.activeBookId,
        activeLeaseId: s.activeBookId === bookId ? null : s.activeLeaseId,
      };
    });
    persistState(get);
    get().pushToast('已删除作品', 'info');
  },

  updateSetup: (bookId, patch) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        setup: { ...b.setup, ...patch },
      })),
    }));
    persistState(get);
  },

  toggleAntiAiRule: (bookId, ruleId) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => {
        const current = resolveEffectiveAntiAiRuleIds(b.setup.antiAiRuleIds);
        const next = current.includes(ruleId)
          ? current.filter((id) => id !== ruleId)
          : [...current, ruleId];
        return {
          ...b,
          setup: { ...b.setup, antiAiRuleIds: next },
        };
      }),
    }));
    persistState(get);
  },

  addSteeringDirective: (bookId, rawText) => {
    const text = rawText.trim();
    if (!text) return;
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => {
        const existing = b.setup.steeringDirectives ?? [];
        if (existing.some((d) => d.text.trim() === text)) return b;
        return {
          ...b,
          setup: {
            ...b.setup,
            steeringDirectives: [
              { id: uid('dir'), text, enabled: true, createdAt: new Date().toISOString() },
              ...existing,
            ],
          },
        };
      }),
    }));
    persistState(get);
    get().pushToast('已保存长期写作叮嘱，后续章节自动生效', 'success');
  },

  toggleSteeringDirective: (bookId, directiveId) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        setup: {
          ...b.setup,
          steeringDirectives: (b.setup.steeringDirectives ?? []).map((d) =>
            d.id === directiveId ? { ...d, enabled: !d.enabled } : d,
          ),
        },
      })),
    }));
    persistState(get);
  },

  deleteSteeringDirective: (bookId, directiveId) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        setup: {
          ...b.setup,
          steeringDirectives: (b.setup.steeringDirectives ?? []).filter(
            (d) => d.id !== directiveId,
          ),
        },
      })),
    }));
    persistState(get);
  },

  upsertFactEntry: (bookId, entry) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => {
        const list = b.factLedger ?? [];
        const exists = list.some((f) => f.id === entry.id);
        const next = exists ? list.map((f) => (f.id === entry.id ? entry : f)) : [entry, ...list];
        return { ...b, factLedger: next };
      }),
    }));
    persistState(get);
    get().pushToast(entry.confirmed ? '已记录不可逆硬事实' : '已添加待确认事实', 'success');
  },

  confirmFactEntry: (bookId, factId, confirmed) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        factLedger: (b.factLedger ?? []).map((f) =>
          f.id === factId ? { ...f, confirmed } : f,
        ),
      })),
    }));
    persistState(get);
    get().pushToast(confirmed ? '已确认写入不可逆事实账本' : '已退回待确认状态', 'info');
  },

  deleteFactEntry: (bookId, factId) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        factLedger: (b.factLedger ?? []).filter((f) => f.id !== factId),
      })),
    }));
    persistState(get);
  },

  upsertKeyItem: (bookId, item) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => {
        const list = b.keyItems ?? [];
        const exists = list.some((k) => k.id === item.id);
        const next = exists ? list.map((k) => (k.id === item.id ? item : k)) : [item, ...list];
        return { ...b, keyItems: next };
      }),
    }));
    persistState(get);
    get().pushToast(`已保存关键器物「${item.name}」`, 'success');
  },

  deleteKeyItem: (bookId, itemId) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        keyItems: (b.keyItems ?? []).filter((k) => k.id !== itemId),
      })),
    }));
    persistState(get);
    get().pushToast('已移除器物记录', 'info');
  },

  upsertWikiEntry: (bookId, entry) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => {
        const prevWiki = b.wiki ?? { entries: [], conflicts: [] };
        const exists = prevWiki.entries.some((e) => e.id === entry.id);
        return {
          ...b,
          wiki: {
            ...prevWiki,
            entries: exists
              ? prevWiki.entries.map((e) => (e.id === entry.id ? entry : e))
              : [entry, ...prevWiki.entries],
          },
        };
      }),
    }));
    persistState(get);
  },

  confirmWikiEntry: (bookId, entryId, confirmed) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => {
        const prevWiki = b.wiki ?? { entries: [], conflicts: [] };
        return {
          ...b,
          wiki: {
            ...prevWiki,
            entries: prevWiki.entries.map((e) =>
              e.id === entryId ? { ...e, confirmed, updatedAt: new Date().toISOString() } : e,
            ),
          },
        };
      }),
    }));
    persistState(get);
  },

  confirmAllWikiEntries: (bookId) => {
    const now = new Date().toISOString();
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => {
        const prevWiki = b.wiki ?? { entries: [], conflicts: [] };
        return {
          ...b,
          wiki: {
            ...prevWiki,
            entries: prevWiki.entries.map((e) =>
              e.confirmed ? e : { ...e, confirmed: true, updatedAt: now },
            ),
          },
        };
      }),
    }));
    persistState(get);
    get().pushToast('已确认全部待审设定百科词条，将自动参与起草与 AI 助手查阅', 'success');
  },

  deleteWikiEntry: (bookId, entryId) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => {
        const prevWiki = b.wiki ?? { entries: [], conflicts: [] };
        return {
          ...b,
          wiki: {
            ...prevWiki,
            entries: prevWiki.entries.filter((e) => e.id !== entryId),
          },
        };
      }),
    }));
    persistState(get);
  },

  resolveWikiConflict: (bookId, conflictId, resolved) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => {
        const prevWiki = b.wiki ?? { entries: [], conflicts: [] };
        return {
          ...b,
          wiki: {
            ...prevWiki,
            conflicts: prevWiki.conflicts.map((c) =>
              c.id === conflictId ? { ...c, resolved } : c,
            ),
          },
        };
      }),
    }));
    persistState(get);
  },

  compileKnowledgeWiki: async (bookId, mode = 'incremental') => {
    const book = get().books.find((b) => b.id === bookId);
    if (!book) return;
    const { authorDocs, pendingDocs } = computePendingWikiDocs(book);
    if (authorDocs.length === 0) {
      get().pushToast('创作资料书架暂无可整理的资料，请先导入或新建设定文档', 'warn');
      return;
    }
    const targetDocs = mode === 'full' ? authorDocs : pendingDocs;
    if (targetDocs.length === 0) {
      get().pushToast('所有创作资料均已整理完毕，如需重新梳理可选择「全量重建」', 'info');
      return;
    }

    const runId = uid('run');
    const modelName = resolveModelName(get().settings, 'planning');
    set((s) => ({
      runs: [
        {
          id: runId,
          bookId,
          taskType: 'wiki-compile',
          title:
            mode === 'full'
              ? `全量整理设定百科（${targetDocs.length} 篇资料）`
              : `增量整理设定百科（${targetDocs.length} 篇新资料）`,
          modelName,
          status: 'running',
          phase: 'connecting',
          progress: 12,
          streamOutput: '',
          startedAt: new Date().toISOString(),
          lastProgressAt: new Date().toISOString(),
          diagnostics: [
            {
              label: 'LLM Wiki 设定编译',
              detail: `${mode === 'full' ? '全量梳理' : '增量合并'} ${targetDocs.length} 篇创作资料（自动隔离拆书参考）`,
              tokensEstimate: targetDocs.reduce((acc, d) => acc + Math.min(6000, d.content.length), 0),
              lane: 'author-material',
            },
          ],
          knowledgeUseSummary: `使用通用大模型整理 ${targetDocs.length} 篇创作资料为结构化百科词条与目录。`,
        },
        ...s.runs,
      ],
    }));

    let rawOutput = '';
    if (isTauriRuntime()) {
      const model = await ensureModelReadyInDesktop(
        resolveModelForStage(get().settings, 'planning'),
        get().pushToast,
        () => set({ settingsOpen: true, settingsTab: 'models' }),
      );
      if (!model) {
        set((s) => ({
          runs: s.runs.map((r) =>
            r.id === runId
              ? { ...r, status: 'cancelled', finishedAt: new Date().toISOString(), errorMessage: '未配置可用模型密钥' }
              : r,
          ),
        }));
        return;
      }
      const messages = buildWikiCompileMessages(book, targetDocs, mode);
      const res = await invokeDesktopLlmStream({
        localRunId: runId,
        bookId,
        title: '设定百科编译',
        model,
        proxy: get().settings.proxy,
        messages,
        onDelta: (_d, acc) => {
          const upd = computeRunStreamUpdate(acc, 2400);
          set((s) => ({
            runs: s.runs.map((r) =>
              r.id === runId
                ? {
                    ...r,
                    phase: upd.phase,
                    thinkingOutput: upd.thinkingOutput,
                    progress: Math.min(92, Math.max(18, upd.progress)),
                    lastProgressAt: new Date().toISOString(),
                    streamOutput: upd.streamOutput,
                  }
                : r,
            ),
          }));
        },
      });
      if (res.status !== 'completed') {
        const errMsg = res.errorCode
          ? res.errorDetail
            ? `${translateErrorCode(get().settings.locale, res.errorCode)}：${res.errorDetail}`
            : translateErrorCode(get().settings.locale, res.errorCode)
          : res.errorDetail;
        set((s) => ({
          runs: s.runs.map((r) =>
            r.id === runId
              ? {
                  ...r,
                  status: res.status === 'cancelled' ? 'cancelled' : 'failed',
                  finishedAt: new Date().toISOString(),
                  errorMessage: errMsg,
                }
              : r,
          ),
        }));
        if (errMsg) {
          get().pushToast(`设定百科整理未完成：${errMsg}`, 'warn');
        }
        return;
      }
      rawOutput = res.text;
    } else {
      rawOutput = buildMockWikiCompileJson(targetDocs);
    }

    const latestBook = get().books.find((b) => b.id === bookId);
    if (!latestBook) return;
    const merged = parseAndMergeWikiCompile(rawOutput, latestBook.wiki, targetDocs, mode);
    if (!merged.parseOk) {
      set((s) => ({
        runs: s.runs.map((r) =>
          r.id === runId
            ? {
                ...r,
                status: 'failed',
                finishedAt: new Date().toISOString(),
                errorMessage: '模型返回内容未能解析为结构化百科 JSON，请重试或更换推理能力更强的模型。',
              }
            : r,
        ),
      }));
      get().pushToast('设定百科解析失败，原始资料未受任何影响', 'warn');
      return;
    }

    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        wiki: merged.nextState,
      })),
      runs: s.runs.map((r) =>
        r.id === runId
          ? {
              ...r,
              status: 'completed',
              progress: 100,
              finishedAt: new Date().toISOString(),
              streamOutput: `已整理完成：新增 ${merged.addedCount} 条词条、更新 ${merged.updatedCount} 条词条${merged.conflictCount > 0 ? `，发现 ${merged.conflictCount} 处跨资料矛盾` : ''}。`,
            }
          : r,
      ),
    }));
    persistState(get);
    get().pushToast(
      `设定百科已整理：新增 ${merged.addedCount} 条、更新 ${merged.updatedCount} 条${merged.conflictCount > 0 ? `，发现 ${merged.conflictCount} 处设定冲突` : ''}（请核对确认）`,
      merged.conflictCount > 0 ? 'warn' : 'success',
    );
  },

  upsertStorySecret: (bookId, secret) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => {
        const exists = b.storySecrets.some((x) => x.id === secret.id);
        return {
          ...b,
          storySecrets: exists
            ? b.storySecrets.map((x) => (x.id === secret.id ? secret : x))
            : [...b.storySecrets, secret],
        };
      }),
    }));
    persistState(get);
    get().pushToast('故事秘密边界已更新', 'success');
  },

  deleteStorySecret: (bookId, secretId) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        storySecrets: b.storySecrets.filter((x) => x.id !== secretId),
      })),
    }));
    persistState(get);
  },

  updateArchitecture: (bookId, patch) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        architecture: { ...b.architecture, ...patch },
      })),
    }));
    persistState(get);
  },

  resolveSuggestion: (bookId, suggestionId, status) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => {
        const sug = b.architecture.suggestions.find((x) => x.id === suggestionId);
        let nextWorld = b.architecture.worldview;
        let nextPremise = b.architecture.premise;
        let nextOutline = b.architecture.outline;
        if (sug && status === 'accepted') {
          if (sug.section === 'worldview') {
            nextWorld = nextWorld ? `${nextWorld}\n\n${sug.proposedText}` : sug.proposedText;
          } else if (sug.section === 'premise') {
            nextPremise = nextPremise ? `${nextPremise}\n\n${sug.proposedText}` : sug.proposedText;
          } else if (sug.section === 'outline') {
            nextOutline = nextOutline ? `${nextOutline}\n${sug.proposedText}` : sug.proposedText;
          }
        }
        return {
          ...b,
          architecture: {
            ...b.architecture,
            worldview: nextWorld,
            premise: nextPremise,
            outline: nextOutline,
            suggestions: b.architecture.suggestions.map((x) =>
              x.id === suggestionId ? { ...x, status } : x,
            ),
          },
        };
      }),
    }));
    persistState(get);
    get().pushToast(status === 'accepted' ? '已采纳建议并写入设定' : '已忽略该建议', 'info');
  },

  applyReferenceArchiveToBook: (bookId, archiveId, mode) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => {
        const arch = b.referenceArchives.find((a) => a.id === archiveId);
        if (!arch) return b;
        const nextStyle =
          mode === 'replace' || !b.setup.styleNotes.trim()
            ? arch.styleSummary
            : `${b.setup.styleNotes.trim()}\n\n${arch.styleSummary}`;
        return {
          ...b,
          setup: { ...b.setup, styleNotes: nextStyle },
          referenceArchives: b.referenceArchives.map((a) =>
            a.id === archiveId ? { ...a, appliedToBookAt: new Date().toISOString() } : a,
          ),
        };
      }),
    }));
    persistState(get);
    get().pushToast(
      mode === 'replace' ? '已用参考文风替换本书文风（CAS 校验通过）' : '已追加参考文风至本书设定',
      'success',
    );
  },

  deleteReferenceArchive: (bookId, archiveId) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        referenceArchives: b.referenceArchives.filter((a) => a.id !== archiveId),
      })),
    }));
    persistState(get);
  },

  addCharacter: (bookId, name, role) => {
    const id = uid('char');
    const profile: CharacterProfile = {
      id,
      name: name.trim() || '新角色',
      role,
      aliases: [],
      summary: '',
      traits: '',
      background: '',
      alive: true,
      timeline: [],
      relations: [],
    };
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        characters: [...b.characters, profile],
      })),
    }));
    persistState(get);
    return id;
  },

  updateCharacter: (bookId, charId, patch) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        characters: b.characters.map((c) => {
          if (c.id !== charId) return c;
          if (patch.name !== undefined && patch.aliases === undefined) {
            const renamed = renameCharacterPreservingAliases(c, patch.name);
            return { ...renamed, ...patch, name: renamed.name, aliases: renamed.aliases };
          }
          return { ...c, ...patch };
        }),
      })),
    }));
    persistState(get);
  },

  addTimelineEntry: (bookId, charId, entry) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        characters: b.characters.map((c) =>
          c.id === charId
            ? {
                ...c,
                timeline: [...c.timeline, { ...entry, id: uid('tl') }].sort(
                  (a, b2) => a.effectiveChapter - b2.effectiveChapter,
                ),
              }
            : c,
        ),
      })),
    }));
    persistState(get);
    get().pushToast('已添加时间线节点', 'success');
  },

  addRelation: (bookId, charId, rel) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        characters: b.characters.map((c) =>
          c.id === charId
            ? { ...c, relations: [...c.relations, { ...rel, id: uid('rel') }] }
            : c,
        ),
      })),
    }));
    persistState(get);
    get().pushToast('已记录人物关系', 'success');
  },

  resolveCharacterProposal: (bookId, proposalId, status) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => {
        const prop = b.characterProposals.find((p) => p.id === proposalId);
        let nextChars = b.characters;
        if (prop && status === 'accepted') {
          nextChars = b.characters.map((c) => {
            if (c.id !== prop.characterId) return c;
            return {
              ...c,
              alive: prop.isDeathConflict ? true : c.alive,
              timeline: [
                ...c.timeline,
                {
                  id: uid('tl'),
                  effectiveChapter: prop.sourceChapter,
                  location: prop.field === 'location' ? prop.proposedValue : '',
                  physicalState: prop.field === 'physicalState' ? prop.proposedValue : '',
                  mentalState: prop.field === 'mentalState' ? prop.proposedValue : '',
                  summary: `采纳定稿派生建议：${prop.proposedValue}`,
                  source: 'derived' as const,
                },
              ].sort((a, b2) => a.effectiveChapter - b2.effectiveChapter),
            };
          });
        }
        return {
          ...b,
          characters: nextChars,
          characterProposals: b.characterProposals.map((p) =>
            p.id === proposalId ? { ...p, status } : p,
          ),
        };
      }),
    }));
    persistState(get);
    get().pushToast(
      status === 'accepted' ? '已采纳状态建议并写入时间线' : '已保留原设定',
      'info',
    );
  },

  addThread: (bookId, thread) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        threads: [...b.threads, { ...thread, id: uid('th') }],
      })),
    }));
    persistState(get);
    get().pushToast('已新增伏笔线索', 'success');
  },

  updateThread: (bookId, threadId, patch) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        threads: b.threads.map((t) => (t.id === threadId ? { ...t, ...patch } : t)),
      })),
    }));
    persistState(get);
  },

  deferThread: (bookId, threadId, delta) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        threads: b.threads.map((t) =>
          t.id === threadId
            ? { ...t, dueChapter: Math.max(t.seededChapter, t.dueChapter + delta) }
            : t,
        ),
      })),
    }));
    persistState(get);
    get().pushToast(`已延后 ${delta} 章`, 'info');
  },

  deleteThread: (bookId, threadId) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        threads: b.threads.filter((t) => t.id !== threadId),
      })),
    }));
    persistState(get);
  },

  upsertVolume: (bookId, volume) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => {
        const current = b.volumes ?? [];
        const exists = current.some((v) => v.id === volume.id);
        const next = exists
          ? current.map((v) => (v.id === volume.id ? volume : v))
          : [...current, volume];
        return {
          ...b,
          volumes: next.sort((a, b2) => a.startChapter - b2.startChapter),
        };
      }),
    }));
    persistState(get);
    get().pushToast(`已保存分卷「${volume.title}」`, 'success');
  },

  deleteVolume: (bookId, volumeId) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        volumes: (b.volumes ?? []).filter((v) => v.id !== volumeId),
      })),
    }));
    persistState(get);
    get().pushToast('已删除分卷分组（章节正文不受影响）', 'info');
  },

  addBlueprint: (bookId) => {
    const book = get().books.find((b) => b.id === bookId);
    const maxNum = book
      ? Math.max(0, ...book.blueprints.map((bp) => bp.chapterNumber))
      : 0;
    const nextNum = maxNum + 1;
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        blueprints: [
          ...b.blueprints,
          {
            chapterNumber: nextNum,
            title: `第 ${nextNum} 章`,
            goal: '',
            conflict: '',
            turningPoint: '',
            hook: '',
            characterIds: [],
            notes: '',
            warnings: [],
          },
        ],
      })),
    }));
    persistState(get);
    return nextNum;
  },

  updateBlueprint: (bookId, chapterNumber, patch) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        blueprints: b.blueprints.map((bp) =>
          bp.chapterNumber === chapterNumber ? { ...bp, ...patch } : bp,
        ),
      })),
    }));
    persistState(get);
  },

  dismissBlueprintWarning: (bookId, chapterNumber, warningId, scope) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        blueprints: b.blueprints.map((bp) =>
          bp.chapterNumber === chapterNumber
            ? {
                ...bp,
                warnings: bp.warnings.map((w) =>
                  w.id === warningId ? { ...w, dismissed: scope } : w,
                ),
              }
            : bp,
        ),
      })),
    }));
    persistState(get);
    get().pushToast(scope === 'book' ? '已在全书忽略该提示' : '已标记为本章有意安排', 'info');
  },

  resolveBlueprintSuggestion: (bookId, suggestionId, status) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => {
        const sug = b.blueprintSuggestions.find((x) => x.id === suggestionId);
        const nextBps =
          sug && status === 'accepted'
            ? b.blueprints.map((bp) =>
                bp.chapterNumber === sug.chapterNumber
                  ? {
                      ...bp,
                      notes: sug.field === 'notes' ? sug.newText : bp.notes,
                      conflict: sug.field === 'conflict' ? sug.newText : bp.conflict,
                      turningPoint: sug.field === 'turningPoint' ? sug.newText : bp.turningPoint,
                      hook: sug.field === 'hook' ? sug.newText : bp.hook,
                    }
                  : bp,
              )
            : b.blueprints;
        return {
          ...b,
          blueprints: nextBps,
          blueprintSuggestions: b.blueprintSuggestions.map((x) =>
            x.id === suggestionId ? { ...x, status } : x,
          ),
        };
      }),
    }));
    persistState(get);
    get().pushToast(status === 'accepted' ? '已更新后续章节蓝图' : '已忽略蓝图建议', 'info');
  },

  runBlueprintAiCheck: async (bookId) => {
    const book = get().books.find((b) => b.id === bookId);
    if (!book) return;
    const runId = uid('run');
    const controller = new AbortController();
    activeControllers.set(runId, controller);

    const run: GenerationRun = {
      id: runId,
      bookId,
      taskType: 'blueprint-check',
      title: '蓝图一致性与视角越界检查',
      modelName: resolveModelName(get().settings, 'planning'),
      status: 'running',
      progress: 40,
      streamOutput: '正在对照故事秘密、远期线索与角色时间线检查（支持零定稿作品）……',
      startedAt: new Date().toISOString(),
      lastProgressAt: new Date().toISOString(),
      diagnostics: [
        { label: '故事秘密边界', detail: `${book.storySecrets.length} 条受保护秘密`, tokensEstimate: 140, lane: 'secret-guard' },
        { label: '待检蓝图', detail: `${book.blueprints.length} 章`, tokensEstimate: 420, lane: 'core' },
      ],
    };

    set((s) => ({ runs: [run, ...s.runs] }));
    if (isTauriRuntime()) {
      const model = await ensureModelReadyInDesktop(
        resolveModelForStage(get().settings, 'planning'),
        get().pushToast,
        () => set({ settingsOpen: true, settingsTab: 'models' }),
      );
      if (!model) {
        set((s) => ({
          runs: s.runs.map((r) =>
            r.id === runId
              ? { ...r, status: 'cancelled', finishedAt: new Date().toISOString(), errorMessage: '未配置可用模型密钥' }
              : r,
          ),
        }));
        return;
      }
      const bpPayload = JSON.stringify(
        {
          storySecrets: book.storySecrets.map((sec) => ({
            id: sec.id,
            title: sec.title,
            visibility: sec.visibility,
            revealChapter: sec.revealChapter,
          })),
          blueprints: book.blueprints.map((bp) => ({
            chapterNumber: bp.chapterNumber,
            title: bp.title,
            goal: bp.goal,
            conflict: bp.conflict,
            turningPoint: bp.turningPoint,
            hook: bp.hook,
            povCharacterId: bp.povCharacterId,
          })),
        },
        null,
        2,
      );
      const bpLang: WritingLang = book.setup.writingLanguage === 'en' ? 'en' : 'zh';
      const bpTpl = resolvePromptTemplate(
        'blueprint-check',
        bpLang,
        get().settings.promptTemplates,
        book.promptTemplates,
      );
      const bpBookContext = buildModuleBookContext(book, 'blueprint-check');
      const built = await backendClient.buildWorkflowPrompt({
        workflow: 'blueprint-check',
        writingLanguage: bpLang,
        content: bpPayload,
        bookContext: bpBookContext,
        customGuidance: bpTpl.customGuidance,
        roleTone: bpTpl.roleTone || undefined,
        activeSkills: formatActiveSkillsForStage(get().settings.skills, 'planning'),
      });
      const res = await invokeDesktopLlmStream({
        localRunId: runId,
        bookId,
        title: run.title,
        model,
        proxy: get().settings.proxy,
        messages: built?.messages ?? [
          { role: 'system', content: bpTpl.effectiveSystemPrompt },
          { role: 'user', content: `${bpBookContext}\n\n${bpPayload}` },
        ],
        onDelta: (_d, acc) => {
          set((s) => ({
            runs: s.runs.map((r) =>
              r.id === runId
                ? { ...r, streamOutput: acc, progress: Math.min(92, Math.max(20, Math.round(acc.length / 8))) }
                : r,
            ),
          }));
        },
      });
      if (res.status === 'completed') {
        const parsed = parseBlueprintCheckFromText(
          res.text,
          book.blueprints.map((b) => b.chapterNumber),
        );
        set((s) => ({
          books: mutateBook(s.books, bookId, (b) => ({
            ...b,
            blueprints: b.blueprints.map((bp) => {
              const found = parsed.find((r) => r.chapterNumber === bp.chapterNumber);
              return found
                ? { ...bp, aiCheckResult: found.finding, aiCheckCategory: found.category }
                : bp;
            }),
          })),
          runs: s.runs.map((r) =>
            r.id === runId
              ? {
                  ...r,
                  status: 'completed',
                  progress: 100,
                  finishedAt: new Date().toISOString(),
                  streamOutput: parsed.length
                    ? parsed.map((x) => `第 ${x.chapterNumber} 章 [${x.category}]：${x.finding}`).join('\n\n')
                    : res.text,
                }
              : r,
          ),
        }));
        persistState(get);
        get().pushToast('蓝图一致性与视角检查完成', 'success');
      } else {
        const msg = res.errorCode
          ? translateErrorCode(get().settings.locale, res.errorCode)
          : undefined;
        set((s) => ({
          runs: s.runs.map((r) =>
            r.id === runId
              ? {
                  ...r,
                  status: res.status,
                  finishedAt: new Date().toISOString(),
                  errorMessage: msg && res.errorDetail ? `${msg}（${res.errorDetail}）` : msg,
                }
              : r,
          ),
        }));
        if (msg) get().pushToast(msg, 'warn');
      }
      return;
    }

    try {
      const results = await mockCheckBlueprints(book, book.blueprints, controller.signal);
      set((s) => ({
        books: mutateBook(s.books, bookId, (b) => ({
          ...b,
          blueprints: b.blueprints.map((bp) => {
            const found = results.find((r) => r.chapterNumber === bp.chapterNumber);
            return found
              ? { ...bp, aiCheckResult: found.finding, aiCheckCategory: found.category }
              : bp;
          }),
        })),
        runs: s.runs.map((r) =>
          r.id === runId
            ? {
                ...r,
                status: 'completed',
                progress: 100,
                finishedAt: new Date().toISOString(),
                streamOutput: results
                  .map((x) => `第 ${x.chapterNumber} 章 [${x.category}]：${x.finding}`)
                  .join('\n\n'),
              }
            : r,
        ),
      }));
      persistState(get);
      get().pushToast('蓝图一致性与视角检查完成', 'success');
    } catch {
      set((s) => ({
        runs: s.runs.map((r) =>
          r.id === runId ? { ...r, status: 'cancelled', finishedAt: new Date().toISOString() } : r,
        ),
      }));
    } finally {
      activeControllers.delete(runId);
    }
  },

  generateRippleDraft: async (bookId, startChapter, endChapter, targetField, instruction) => {
    const book = get().books.find((b) => b.id === bookId);
    if (!book) return;
    const clampedEnd = Math.min(startChapter + 7, Math.max(startChapter, endChapter));
    const res = await mockBlueprintRipplePatch(book, startChapter, clampedEnd, targetField, instruction);
    set({
      rippleDraft: {
        bookId,
        startChapter,
        endChapter: clampedEnd,
        targetField,
        instruction,
        downstreamWarning: res.downstreamWarning,
        proposals: res.proposals,
      },
    });
  },

  toggleRippleField: (chapterNumber, field) => {
    set((s) => {
      if (!s.rippleDraft) return s;
      return {
        rippleDraft: {
          ...s.rippleDraft,
          proposals: s.rippleDraft.proposals.map((p) =>
            p.chapterNumber === chapterNumber
              ? {
                  ...p,
                  fields: p.fields.map((f) =>
                    f.field === field ? { ...f, accepted: !f.accepted } : f,
                  ),
                }
              : p,
          ),
        },
      };
    });
  },

  toggleRippleChapter: (chapterNumber, checked) => {
    set((s) => {
      if (!s.rippleDraft) return s;
      return {
        rippleDraft: {
          ...s.rippleDraft,
          proposals: s.rippleDraft.proposals.map((p) =>
            p.chapterNumber === chapterNumber
              ? { ...p, fields: p.fields.map((f) => ({ ...f, accepted: checked })) }
              : p,
          ),
        },
      };
    });
  },

  applyRippleDraft: () => {
    const draft = get().rippleDraft;
    if (!draft) return;
    let appliedCount = 0;
    set((s) => ({
      books: mutateBook(s.books, draft.bookId, (b) => ({
        ...b,
        blueprints: b.blueprints.map((bp) => {
          const prop = draft.proposals.find((p) => p.chapterNumber === bp.chapterNumber);
          if (!prop) return bp;
          const next = { ...bp };
          prop.fields.forEach((f) => {
            if (!f.accepted) return;
            appliedCount += 1;
            if (f.field === 'goal') next.goal = f.newText;
            if (f.field === 'conflict') next.conflict = f.newText;
            if (f.field === 'turningPoint') next.turningPoint = f.newText;
            if (f.field === 'hook') next.hook = f.newText;
            if (f.field === 'notes') next.notes = f.newText;
            if (f.field === 'title') next.title = f.newText;
          });
          return next;
        }),
      })),
      rippleDraft: null,
      rippleModalOpen: false,
    }));
    persistState(get);
    get().pushToast(`已按 CAS 校验应用 ${appliedCount} 处蓝图字段改动`, 'success');
  },

  discardRippleDraft: () => set({ rippleDraft: null }),

  ensureChapter: (bookId, chapterNumber) => {
    const book = get().books.find((b) => b.id === bookId);
    const existing = book?.chapters.find((c) => c.chapterNumber === chapterNumber);
    if (existing) return existing;

    const bp = book?.blueprints.find((b) => b.chapterNumber === chapterNumber);
    const created: ChapterRecord = {
      id: uid('ch'),
      chapterNumber,
      title: bp?.title ?? `第 ${chapterNumber} 章`,
      status: 'planned',
      content: '',
      summary: '',
      updatedAt: new Date().toISOString(),
      reviews: [],
      annotations: [],
      versions: [],
    };
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        chapters: [...b.chapters, created].sort((a, b2) => a.chapterNumber - b2.chapterNumber),
      })),
    }));
    persistState(get);
    return created;
  },

  updateChapterContent: (bookId, chapterNumber, content) => {
    const baseKey = `${bookId}:${chapterNumber}`;
    if (!unsavedBaseSnapshots.has(baseKey)) {
      const prevBook = get().books.find((b) => b.id === bookId);
      const prevCh = prevBook?.chapters.find((c) => c.chapterNumber === chapterNumber);
      if (prevCh) {
        unsavedBaseSnapshots.set(baseKey, prevCh.content);
      }
    }
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        chapters: b.chapters.map((c) =>
          c.chapterNumber === chapterNumber
            ? {
                ...c,
                content,
                status: c.status === 'planned' && content.trim() ? 'draft' : c.status,
                updatedAt: new Date().toISOString(),
              }
            : c,
        ),
      })),
    }));
    const freshBook = get().books.find((b) => b.id === bookId);
    const freshCh = freshBook?.chapters.find((c) => c.chapterNumber === chapterNumber);
    if (freshCh && freshCh.status !== 'finalized') {
      scheduleUnsavedMirror(
        bookId,
        chapterNumber,
        content,
        freshCh.annotations.filter((a) => a.status === 'open'),
      );
    }
    persistState(get);
  },

  replaceAcrossChapters: (bookId, query, replacement) => {
    const book = get().books.find((b) => b.id === bookId);
    if (!book || !query) {
      return {
        totalReplaced: 0,
        updatedChapterCount: 0,
        skippedFinalizedChapters: 0,
        skippedFinalizedMatches: 0,
      };
    }
    const res = replaceAcrossEditableChapters(book.chapters, query, replacement);
    if (res.updatedChapters.length > 0) {
      const patchMap = new Map(res.updatedChapters.map((u) => [u.chapterNumber, u.content]));
      const now = new Date().toISOString();
      set((s) => ({
        books: mutateBook(s.books, bookId, (b) => ({
          ...b,
          chapters: b.chapters.map((c) => {
            const nextContent = patchMap.get(c.chapterNumber);
            if (nextContent === undefined) return c;
            return {
              ...c,
              content: nextContent,
              status: c.status === 'planned' && nextContent.trim() ? 'draft' : c.status,
              updatedAt: now,
            };
          }),
        })),
      }));
      persistState(get);
    }
    return {
      totalReplaced: res.totalReplaced,
      updatedChapterCount: res.updatedChapterCount,
      skippedFinalizedChapters: res.skippedFinalizedChapters,
      skippedFinalizedMatches: res.skippedFinalizedMatches,
    };
  },

  updateChapterTitle: (bookId, chapterNumber, title) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        chapters: b.chapters.map((c) =>
          c.chapterNumber === chapterNumber
            ? { ...c, title, updatedAt: new Date().toISOString() }
            : c,
        ),
      })),
    }));
    persistState(get);
  },

  updateChapterBeatSheet: (bookId, chapterNumber, beatSheet) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        chapters: b.chapters.map((c) =>
          c.chapterNumber === chapterNumber
            ? { ...c, beatSheet, updatedAt: new Date().toISOString() }
            : c,
        ),
      })),
    }));
    persistState(get);
  },

  finalizeChapter: (bookId, chapterNumber, simulateFailStep) => {
    const now = new Date().toISOString();
    const stateCheckEnabled = get().settings.blueprintStateCheckAfterFinalize;

    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => {
        const ch = b.chapters.find((c) => c.chapterNumber === chapterNumber);
        if (!ch) return b;
        const replacing = ch.status === 'reopened';
        const nextVersions = ch.versions.map((v) =>
          replacing && v.kind === 'finalized'
            ? { ...v, kind: 'replaced-final' as const, label: `${v.label}（已被替换）` }
            : v,
        );
        nextVersions.unshift({
          id: uid('ver'),
          label: replacing ? '新定稿' : `定稿 v${nextVersions.length + 1}`,
          kind: 'finalized',
          content: ch.content,
          wordCount: countChineseAndWords(ch.content),
          createdAt: now,
        });

        const nextKnowledge = [
          ...b.knowledge.filter(
            (k) => !(k.materialRole === 'finalized-chapter' && k.sourceChapter === chapterNumber),
          ),
          {
            id: uid('kb'),
            title: `第 ${chapterNumber} 章定稿 · ${ch.title}`,
            sourceType: 'chapter-final' as const,
            materialRole: 'finalized-chapter' as const,
            sourceChapter: chapterNumber,
            content: ch.content,
            chunks: chunkTextByParagraph(ch.content),
            updatedAt: now,
          },
        ];

        const steps: PostFinalizeStep[] = [
          { key: 'knowledge', label: '同步定稿至知识库', status: 'done', detail: '已切块并标记为定稿章节道' },
          { key: 'summary', label: '生成章节摘要', status: 'done', detail: '已生成快照摘要' },
          {
            key: 'character_states',
            label: '更新角色状态时间线',
            status: simulateFailStep ? 'failed' : 'done',
            detail: simulateFailStep ? '模拟超时：正文已安全保存，可单独重试' : '已生成状态更新建议',
          },
          {
            key: 'state_check',
            label: '检查后续蓝图一致性',
            status: stateCheckEnabled ? 'done' : 'pending',
            detail: stateCheckEnabled ? '已触发单次幂等 state-check' : '设置中已关闭自动检查',
          },
        ];

        const nextBpSuggestions = replacing
          ? [
              {
                id: uid('bps'),
                chapterNumber: chapterNumber + 1,
                sourceFinalChapter: chapterNumber,
                field: 'notes' as const,
                oldText:
                  b.blueprints.find((bp) => bp.chapterNumber === chapterNumber + 1)?.notes ?? '',
                newText: `已根据第 ${chapterNumber} 章替换定稿核对衔接细节，建议微调开场承接。`,
                reason: `第 ${chapterNumber} 章定稿被重开替换，自动生成的后续蓝图检查建议。`,
                status: 'pending' as const,
              },
              ...b.blueprintSuggestions,
            ]
          : b.blueprintSuggestions;

        const derivedFactText =
          ch.summary?.trim() ||
          `第 ${chapterNumber} 章《${ch.title}》已完成定稿：${ch.content.replace(/\s+/g, ' ').trim().slice(0, 64)}……`;
        const existingFacts = b.factLedger ?? [];
        const hasDerivedForChapter = existingFacts.some(
          (f) => f.chapterNumber === chapterNumber && f.source === 'derived',
        );
        const nextFactLedger = hasDerivedForChapter
          ? existingFacts
          : [
              {
                id: uid('fact'),
                chapterNumber,
                category: 'completed' as const,
                text: derivedFactText,
                source: 'derived' as const,
                confirmed: false,
                createdAt: now,
              },
              ...existingFacts,
            ];

        return {
          ...b,
          factLedger: nextFactLedger,
          blueprintSuggestions: nextBpSuggestions,
          chapters: b.chapters.map((c) =>
            c.chapterNumber === chapterNumber
              ? {
                  ...c,
                  status: 'finalized',
                  finalizedAt: now,
                  updatedAt: now,
                  postFinalizeSteps: steps,
                  versions: nextVersions,
                  summary:
                    c.summary ||
                    ch.content.replace(/\s+/g, ' ').trim().slice(0, 72) + '……',
                }
              : c,
          ),
          knowledge: nextKnowledge,
        };
      }),
    }));
    persistState(get);
    get().pushToast(
      simulateFailStep
        ? `第 ${chapterNumber} 章定稿已保存，后处理第 3 步失败可重试`
        : `第 ${chapterNumber} 章已定稿并完成全部后处理`,
      simulateFailStep ? 'warn' : 'success',
    );

    // 若已配置向量模型，定稿保存后在后台静默增量补全本章知识库向量缓存
    if (isTauriRuntime()) {
      const retrievalCfg = resolveRetrievalModelsPayload(get().settings);
      if (retrievalCfg.embeddingModel) {
        const updatedBook = get().books.find((b) => b.id === bookId);
        if (updatedBook) {
          void flushBookSave(updatedBook)
            .then(() =>
              backendClient.syncKnowledgeEmbeddings(
                bookId,
                retrievalCfg.embeddingModel!,
                retrievalCfg.proxy,
              ),
            )
            .catch(() => {});
        }
      }
    }
  },

  retryPostFinalizeStep: (bookId, chapterNumber, stepKey) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        chapters: b.chapters.map((c) =>
          c.chapterNumber === chapterNumber
            ? {
                ...c,
                postFinalizeSteps: (c.postFinalizeSteps ?? []).map((st) =>
                  st.key === stepKey
                    ? { ...st, status: 'done', detail: '重试成功，状态已同步' }
                    : st,
                ),
              }
            : c,
        ),
      })),
    }));
    persistState(get);
    get().pushToast('后处理步骤已重试完成', 'success');
  },

  reopenChapter: (bookId, chapterNumber) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        chapters: b.chapters.map((c) =>
          c.chapterNumber === chapterNumber
            ? {
                ...c,
                status: 'reopened',
                reopenedFromVersionId: c.versions.find((v) => v.kind === 'finalized')?.id,
                updatedAt: new Date().toISOString(),
              }
            : c,
        ),
      })),
    }));
    persistState(get);
    get().pushToast('已创建重开稿，原定稿在版本历史中只读保留', 'info');
  },

  trashChapter: (bookId, chapterNumber) => {
    const now = new Date().toISOString();
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => {
        const target = b.chapters.find((c) => c.chapterNumber === chapterNumber);
        if (!target) return b;
        return {
          ...b,
          chapters: b.chapters.filter((c) => c.chapterNumber !== chapterNumber),
          trash: [
            {
              id: uid('trash'),
              chapterNumber: target.chapterNumber,
              title: target.title,
              wordCount: countChineseAndWords(target.content),
              versionCount: target.versions.length,
              deletedAt: now,
              snapshot: target,
            },
            ...b.trash,
          ],
          knowledge: b.knowledge.filter(
            (k) => !(k.materialRole === 'finalized-chapter' && k.sourceChapter === chapterNumber),
          ),
        };
      }),
    }));
    persistState(get);
    get().pushToast(`第 ${chapterNumber} 章已移入回收站`, 'warn');
  },

  restoreTrashItem: (bookId, trashId) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => {
        const item = b.trash.find((t) => t.id === trashId);
        if (!item) return b;
        const restored: ChapterRecord = {
          ...item.snapshot,
          id: uid('ch'),
          status: item.snapshot.status === 'finalized' ? 'draft' : item.snapshot.status,
          updatedAt: new Date().toISOString(),
        };
        if (b.chapters.some((c) => c.chapterNumber === restored.chapterNumber)) {
          restored.chapterNumber = Math.max(0, ...b.chapters.map((c) => c.chapterNumber)) + 1;
        }
        return {
          ...b,
          trash: b.trash.filter((t) => t.id !== trashId),
          chapters: [...b.chapters, restored].sort((a, b2) => a.chapterNumber - b2.chapterNumber),
        };
      }),
    }));
    persistState(get);
    get().pushToast('已从回收站恢复为草稿', 'success');
  },

  deleteTrashItemForever: (bookId, trashId) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        trash: b.trash.filter((t) => t.id !== trashId),
      })),
    }));
    persistState(get);
  },

  restoreVersionAsDraft: (bookId, chapterNumber, versionId) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        chapters: b.chapters.map((c) => {
          if (c.chapterNumber !== chapterNumber) return c;
          const ver = c.versions.find((v) => v.id === versionId);
          if (!ver) return c;
          return {
            ...c,
            content: ver.content,
            status: c.status === 'finalized' ? 'reopened' : 'draft',
            updatedAt: new Date().toISOString(),
          };
        }),
      })),
    }));
    persistState(get);
    get().pushToast('已回退该版本内容为当前草稿', 'success');
  },

  flushExplicitSave: async (bookId) => {
    const book = get().books.find((b) => b.id === bookId);
    if (!book) return;
    clearUnsavedMirrorTimer(bookId);
    for (const ch of book.chapters) {
      unsavedBaseSnapshots.set(`${bookId}:${ch.chapterNumber}`, ch.content);
    }
    if (isTauriRuntime()) {
      await flushBookSave(book).catch(() => {});
      await backendClient.clearUnsavedCopy(bookId).catch(() => {});
    }
    if (book.unsavedCopy) {
      set((s) => ({
        books: mutateBook(s.books, bookId, (b) => ({ ...b, unsavedCopy: undefined })),
      }));
      persistState(get);
    }
    get().pushToast('已保存当前改动到本地库', 'success');
  },

  applyUnsavedCopy: (bookId) => {
    const book = get().books.find((b) => b.id === bookId);
    const copy = book?.unsavedCopy;
    if (!book || !copy) return;
    const targetCh = book.chapters.find((c) => c.chapterNumber === copy.chapterNumber);
    if (!targetCh || targetCh.status === 'finalized') {
      get().pushToast('目标章节已定稿或不存在，无法直接接回，请从只读副本复制', 'warn');
      return;
    }
    const now = new Date().toISOString();
    const mergedAnnotations = [...targetCh.annotations];
    for (const ann of copy.openAnnotations ?? []) {
      if (mergedAnnotations.some((a) => a.id === ann.id)) continue;
      // 仅当选段在恢复后的正文中唯一出现时重锚回填
      const firstIdx = copy.content.indexOf(ann.quote);
      const lastIdx = copy.content.lastIndexOf(ann.quote);
      if (ann.quote && firstIdx !== -1 && firstIdx === lastIdx) {
        mergedAnnotations.unshift({ ...ann, status: 'open' });
      }
    }
    clearUnsavedMirrorTimer(bookId);
    if (isTauriRuntime()) {
      void backendClient.clearUnsavedCopy(bookId).catch(() => {});
    }
    unsavedBaseSnapshots.set(`${bookId}:${copy.chapterNumber}`, copy.content);
    set((s) => ({
      activeChapterNumber: copy.chapterNumber,
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        unsavedCopy: undefined,
        chapters: b.chapters.map((c) =>
          c.chapterNumber === copy.chapterNumber
            ? {
                ...c,
                content: copy.content,
                annotations: mergedAnnotations,
                status: c.status === 'planned' && copy.content.trim() ? 'draft' : c.status,
                updatedAt: now,
              }
            : c,
        ),
      })),
    }));
    persistState(get);
    get().pushToast(`已接回第 ${copy.chapterNumber} 章的未保存留存`, 'success');
  },

  dismissUnsavedCopy: (bookId) => {
    clearUnsavedMirrorTimer(bookId);
    if (isTauriRuntime()) {
      void backendClient.clearUnsavedCopy(bookId).catch(() => {});
    }
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({ ...b, unsavedCopy: undefined })),
    }));
    persistState(get);
  },

  toggleReviewSelected: (bookId, chapterNumber, reviewId) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        chapters: b.chapters.map((c) =>
          c.chapterNumber === chapterNumber
            ? {
                ...c,
                reviews: c.reviews.map((r) =>
                  r.id === reviewId ? { ...r, selected: !r.selected } : r,
                ),
              }
            : c,
        ),
      })),
    }));
    persistState(get);
  },

  addAuthorReview: (bookId, chapterNumber, summary, quote) => {
    const issue: ReviewIssue = {
      id: uid('rev'),
      severity: 'medium',
      category: '作者意见',
      summary: summary.trim(),
      suggestion: '作者意见不可被模型跳过',
      quote: quote?.trim() || undefined,
      selected: true,
      source: 'author',
    };
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        chapters: b.chapters.map((c) =>
          c.chapterNumber === chapterNumber ? { ...c, reviews: [issue, ...c.reviews] } : c,
        ),
      })),
    }));
    persistState(get);
  },

  reopenReviewIssue: (bookId, chapterNumber, reviewId) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        chapters: b.chapters.map((c) =>
          c.chapterNumber === chapterNumber
            ? {
                ...c,
                reviews: c.reviews.map((r) =>
                  r.id === reviewId
                    ? { ...r, resolved: false, selected: true, authorReopened: true, recheckStatus: undefined }
                    : r,
                ),
              }
            : c,
        ),
      })),
    }));
    persistState(get);
    get().pushToast('已重开意见，本轮补丁禁止静默跳过', 'info');
  },

  deleteReview: (bookId, chapterNumber, reviewId) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        chapters: b.chapters.map((c) =>
          c.chapterNumber === chapterNumber
            ? { ...c, reviews: c.reviews.filter((r) => r.id !== reviewId) }
            : c,
        ),
      })),
    }));
    persistState(get);
  },

  addAnnotation: (bookId, chapterNumber, quote, comment) => {
    const item: AnnotationItem = {
      id: uid('ann'),
      quote: quote.trim(),
      comment: comment.trim(),
      createdAt: new Date().toISOString(),
      status: 'open',
    };
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        chapters: b.chapters.map((c) =>
          c.chapterNumber === chapterNumber
            ? { ...c, annotations: [item, ...c.annotations] }
            : c,
        ),
      })),
    }));
    const freshBook = get().books.find((b) => b.id === bookId);
    const freshCh = freshBook?.chapters.find((c) => c.chapterNumber === chapterNumber);
    if (freshCh && freshCh.status !== 'finalized') {
      scheduleUnsavedMirror(
        bookId,
        chapterNumber,
        freshCh.content,
        freshCh.annotations.filter((a) => a.status === 'open'),
      );
    }
    persistState(get);
    get().pushToast('已添加正文批注', 'success');
  },

  updateAnnotation: (bookId, chapterNumber, annotationId, patch) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        chapters: b.chapters.map((c) =>
          c.chapterNumber === chapterNumber
            ? {
                ...c,
                annotations: c.annotations.map((a) =>
                  a.id === annotationId ? { ...a, ...patch } : a,
                ),
              }
            : c,
        ),
      })),
    }));
    persistState(get);
  },

  regenerateAnnotationProposal: async (bookId, chapterNumber, annotationId) => {
    const book = get().books.find((b) => b.id === bookId);
    const ann = book?.chapters
      .find((c) => c.chapterNumber === chapterNumber)
      ?.annotations.find((a) => a.id === annotationId);
    if (!book || !ann) return;
    if (isTauriRuntime()) {
      const model = await ensureModelReadyInDesktop(
        resolveModelForStage(get().settings, 'revision'),
        get().pushToast,
        () => set({ settingsOpen: true, settingsTab: 'models' }),
      );
      if (!model) return;
      const selLang: WritingLang = book.setup.writingLanguage === 'en' ? 'en' : 'zh';
      const selTpl = resolvePromptTemplate(
        'selection',
        selLang,
        get().settings.promptTemplates,
        book.promptTemplates,
      );
      const selBookContext = buildModuleBookContext(book, 'selection', chapterNumber);
      const built = await backendClient.buildWorkflowPrompt({
        workflow: 'selection',
        writingLanguage: selLang,
        content: ann.quote,
        extra: `仅返回修订后的片段正文，不要解释。批注要求：${ann.comment}`,
        bookContext: selBookContext,
        customGuidance: selTpl.customGuidance,
        roleTone: selTpl.roleTone || undefined,
        activeSkills: formatActiveSkillsForStage(get().settings.skills, 'revision'),
      });
      const res = await invokeDesktopLlmStream({
        bookId,
        chapterNumber,
        title: `重生成批注建议 · 第 ${chapterNumber} 章`,
        model,
        proxy: get().settings.proxy,
        messages: built?.messages ?? [
          { role: 'system', content: selTpl.effectiveSystemPrompt },
          { role: 'user', content: `${selBookContext}\n\n${ann.comment}\n\n${ann.quote}` },
        ],
      });
      if (res.status === 'completed' && res.text.trim()) {
        get().updateAnnotation(bookId, chapterNumber, annotationId, {
          proposedText: res.text.trim(),
        });
        get().pushToast('已重新生成该处批注建议', 'success');
      } else if (res.errorCode) {
        get().pushToast(translateErrorCode(get().settings.locale, res.errorCode), 'warn');
      }
      return;
    }
    get().updateAnnotation(bookId, chapterNumber, annotationId, {
      proposedText: `${ann.quote}（重生成建议：${ann.comment}）`,
    });
    get().pushToast('已重新生成该处批注建议', 'success');
  },

  deleteAnnotation: (bookId, chapterNumber, annotationId) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        chapters: b.chapters.map((c) =>
          c.chapterNumber === chapterNumber
            ? { ...c, annotations: c.annotations.filter((a) => a.id !== annotationId) }
            : c,
        ),
      })),
    }));
    persistState(get);
  },

  setPendingDiffChoice: (blockId, choice) =>
    set((s) => {
      if (!s.pendingDiff) return s;
      return {
        pendingDiff: {
          ...s.pendingDiff,
          blocks: s.pendingDiff.blocks.map((b) => (b.id === blockId ? { ...b, choice } : b)),
        },
      };
    }),

  setAllPendingDiffChoices: (choice) =>
    set((s) => {
      if (!s.pendingDiff) return s;
      return {
        pendingDiff: {
          ...s.pendingDiff,
          blocks: s.pendingDiff.blocks.map((b) => (b.kind === 'same' ? b : { ...b, choice })),
        },
      };
    }),

  acceptPendingDiff: async () => {
    const { pendingDiff, activeBookId, books } = get();
    if (!pendingDiff || !activeBookId) return;
    const merged = mergeDiffBlocks(pendingDiff.blocks);
    const now = new Date().toISOString();
    const targetChapter = books
      .find((b) => b.id === activeBookId)
      ?.chapters.find((c) => c.chapterNumber === pendingDiff.chapterNumber);
    const issuesToRecheck =
      pendingDiff.source === 'revise' && targetChapter
        ? targetChapter.reviews.filter((r) => r.selected)
        : [];

    set((s) => ({
      pendingDiff: null,
      books: mutateBook(s.books, activeBookId, (b) => ({
        ...b,
        chapters: b.chapters.map((c) => {
          if (c.chapterNumber !== pendingDiff.chapterNumber) return c;
          return {
            ...c,
            content: merged,
            status: c.status === 'finalized' ? 'reopened' : 'draft',
            updatedAt: now,
            reviewedContentSnapshot: merged,
            annotations:
              pendingDiff.source === 'annotation-batch'
                ? c.annotations.map((a) => ({ ...a, status: 'applied' }))
                : c.annotations,
            versions: [
              {
                id: uid('ver'),
                label: pendingDiff.source === 'revise' ? '段落补丁合并' : '批注统一修改',
                kind: pendingDiff.source === 'revise' ? 'revision' : 'annotation-batch',
                content: merged,
                wordCount: countChineseAndWords(merged),
                createdAt: now,
              },
              ...c.versions,
            ],
          };
        }),
      })),
    }));
    persistState(get);

    if (issuesToRecheck.length > 0) {
      let rechecked: Array<{ id: string; status: 'fixed' | 'unfixed' | 'uncertain'; note: string }> = [];
      const currentBook = get().books.find((b) => b.id === activeBookId);
      if (isTauriRuntime() && currentBook) {
        const model = resolveModelForStage(get().settings, 'review');
        const ready = model?.isLocal
          ? model
          : model
            ? (await backendClient.hasSecret(`llm:${model.id}`).catch(() => false))
              ? model
              : null
            : null;
        if (ready) {
          const recheckLang: WritingLang =
            currentBook.setup.writingLanguage === 'en' ? 'en' : 'zh';
          const recheckTpl = resolvePromptTemplate(
            'recheck',
            recheckLang,
            get().settings.promptTemplates,
            currentBook.promptTemplates,
          );
          const built = await backendClient.buildWorkflowPrompt({
            workflow: 'recheck',
            writingLanguage: recheckLang,
            content: merged,
            extra:
              '待核对意见：\n' +
              JSON.stringify(
                issuesToRecheck.map((r) => ({ id: r.id, summary: r.summary, quote: r.quote })),
                null,
                2,
              ),
            customGuidance: recheckTpl.customGuidance,
            roleTone: recheckTpl.roleTone || undefined,
          });
          const res = await invokeDesktopLlmStream({
            bookId: activeBookId,
            chapterNumber: pendingDiff.chapterNumber,
            title: `自动复查 · 第 ${pendingDiff.chapterNumber} 章`,
            model: ready,
            proxy: get().settings.proxy,
            messages: built?.messages ?? [
              { role: 'system', content: recheckTpl.effectiveSystemPrompt },
              { role: 'user', content: merged },
            ],
          });
          if (res.status === 'completed') {
            rechecked = parseRecheckResultsFromText(res.text, issuesToRecheck);
          }
        }
      }
      if (!rechecked.length) {
        rechecked = await mockAutoRecheck(issuesToRecheck, merged);
      }
      set((s) => ({
        books: mutateBook(s.books, activeBookId, (b) => ({
          ...b,
          chapters: b.chapters.map((c) =>
            c.chapterNumber === pendingDiff.chapterNumber
              ? {
                  ...c,
                  reviews: c.reviews.map((r) => {
                    const found = rechecked.find((x) => x.id === r.id);
                    if (!found) return r;
                    return {
                      ...r,
                      resolved: found.status === 'fixed',
                      selected: found.status !== 'fixed',
                      recheckStatus: found.status,
                      recheckNote: found.note,
                    };
                  }),
                }
              : c,
          ),
        })),
      }));
      persistState(get);
      const fixedCount = rechecked.filter((x) => x.status === 'fixed').length;
      get().pushToast(
        `已应用合并并自动复查：${fixedCount}/${rechecked.length} 条意见已改好`,
        'success',
      );
    } else {
      get().pushToast('已应用所选修改并保存版本快照', 'success');
    }
  },

  cancelPendingDiff: () => set({ pendingDiff: null }),
  dismissAllSkippedNotice: () => set({ allSkippedNotice: null }),

  learnModelContextWindow: (modelId, errorDetail) => {
    if (!errorDetail) return;
    const learned = extractContextWindowFromError(errorDetail);
    if (!learned) return;
    const target = get().settings.models.find((m) => m.id === modelId);
    if (!target || target.contextWindowSource === 'manual') return;
    const resolved = resolveContextWindow({
      learnedWindow: learned,
      probedWindow:
        target.contextWindowSource === 'measured' || target.contextWindowSource === 'provider'
          ? target.contextWindow
          : undefined,
      probedSource: target.contextWindowSource === 'measured' ? 'measured' : 'provider',
      presetWindow: target.contextWindowSource === 'builtin' ? target.contextWindow : undefined,
      isLocal: target.isLocal,
      baseUrl: target.baseUrl,
    });
    if (resolved.window !== target.contextWindow || target.learnedContextWindow !== learned) {
      get().upsertModel({
        ...target,
        contextWindow: resolved.window,
        contextWindowSource: resolved.source,
        learnedContextWindow: learned,
      });
      get().pushToast(
        `已从服务商报错自动记录「${target.name}」真实窗口：${learned.toLocaleString()} tokens`,
        'info',
      );
    }
  },

  startDraftGeneration: async (bookId, chapterNumber, modelId, authorNote, simulateFail) => {
    const book = get().books.find((b) => b.id === bookId);
    if (!book) return;
    get().ensureChapter(bookId, chapterNumber);
    set({ activeStage: 'chapters', activeChapterNumber: chapterNumber });

    const activeSkillNames = get()
      .settings.skills.filter((sk) => sk.enabled && sk.stages.includes('drafting'))
      .map((sk) => sk.name);
    const activeSkillsPayload = formatActiveSkillsForStage(get().settings.skills, 'drafting');
    const draftLang: WritingLang = book.setup.writingLanguage === 'en' ? 'en' : 'zh';
    const draftTpl = resolvePromptTemplate(
      'draft',
      draftLang,
      get().settings.promptTemplates,
      book.promptTemplates,
    );

    const runId = uid('run');
    const selectedModel =
      get().settings.models.find((m) => m.id === modelId) ??
      get().settings.models.find((m) => m.id === get().settings.defaultModelId) ??
      get().settings.models[0];

    // 桌面端真实流式起草路径：优先走 Rust ContextAssembler + llm_stream_run
    if (isTauriRuntime() && !simulateFail) {
      const readyModel = await ensureModelReadyInDesktop(
        selectedModel,
        get().pushToast,
        () => set({ settingsOpen: true, settingsTab: 'models' }),
      );
      if (!readyModel) return;

      const freshBook = get().books.find((b) => b.id === bookId);
      if (freshBook) {
        await flushBookSave(freshBook).catch(() => {});
      }

      let assembled: Awaited<ReturnType<typeof backendClient.assembleChapterContext>> = null;
      const retrievalCfg = resolveRetrievalModelsPayload(get().settings);
      try {
        assembled = await backendClient.assembleChapterContext(
          bookId,
          chapterNumber,
          authorNote,
          activeSkillsPayload,
          {
            customGuidance: draftTpl.customGuidance,
            roleTone: draftTpl.roleTone || undefined,
            creativeStrategy: get().settings.creativeStrategy,
            embeddingModel: retrievalCfg.embeddingModel,
            rerankModel: retrievalCfg.rerankModel,
            proxy: retrievalCfg.proxy,
          },
        );
      } catch (err) {
        const { code } = extractBackendError(err);
        get().pushToast(translateErrorCode(get().settings.locale, code), 'warn');
      }

      const diag = assembled
        ? {
            diagnostics: assembled.diagnostics.map((d) => ({
              label: d.label,
              detail: d.detail,
              tokensEstimate: d.tokensEstimate,
              lane: d.lane as GenerationRun['diagnostics'][number]['lane'],
            })),
            knowledgeUseSummary: assembled.knowledgeUseSummary,
          }
        : buildChapterDiagnostics(book, chapterNumber, activeSkillNames);

      const fallbackContext = buildModuleBookContext(
        freshBook ?? book,
        'review',
        chapterNumber,
      );
      const messages = assembled?.messages ?? [
        { role: 'system' as const, content: draftTpl.effectiveSystemPrompt },
        {
          role: 'user' as const,
          content: `${fallbackContext}\n\n请严格依据以上作品档案、角色状态与本章蓝图起草《${book.title}》第 ${chapterNumber} 章正文。${authorNote ? `\n作者要求：${authorNote}` : ''}`,
        },
      ];

      const run: GenerationRun = {
        id: runId,
        bookId,
        chapterNumber,
        taskType: 'draft',
        title: `起草第 ${chapterNumber} 章`,
        modelName: readyModel.name,
        status: 'running',
        phase: 'connecting',
        progress: 5,
        streamOutput: '',
        thinkingOutput: undefined,
        startedAt: new Date().toISOString(),
        lastProgressAt: new Date().toISOString(),
        diagnostics: diag.diagnostics,
        knowledgeUseSummary: diag.knowledgeUseSummary,
        resumable: true,
        retryPayload: {
          modelId: readyModel.id,
          authorNote,
        },
      };
      set((s) => ({ runs: [run, ...s.runs], runDrawerOpen: false }));
      get().openAssistantForRun(runId);

      const targetChars = Math.max(1200, book.setup.wordsPerChapter || 2400);
      let accumulated = '';
      try {
        const nativeRunId = await backendClient.startLlmStreamRun({
          bookId,
          chapterNumber,
          title: run.title,
          model: {
            id: readyModel.id,
            name: readyModel.name,
            protocol: readyModel.protocol,
            baseUrl: readyModel.baseUrl,
            modelName: readyModel.modelName,
            contextWindow: readyModel.contextWindow,
            isLocal: readyModel.isLocal,
          },
          proxy: get().settings.proxy,
          messages,
          onEvent: (event) => {
            if (event.kind === 'started') {
              nativeRunIdMap.set(runId, event.run_id);
              return;
            }
            if (event.kind === 'delta' && event.delta) {
              accumulated += event.delta;
              const upd = computeRunStreamUpdate(accumulated, targetChars);
              set((s) => ({
                runs: s.runs.map((r) =>
                  r.id === runId
                    ? {
                        ...r,
                        ...upd,
                        lastProgressAt: event.timestamp ?? new Date().toISOString(),
                      }
                    : r,
                ),
              }));
              return;
            }
            if (event.kind === 'completed') {
              const rawFinal = event.text ?? accumulated;
              const finalSplit = splitThinkContent(rawFinal, false);
              const fullText = finalSplit.visible;
              const now = new Date().toISOString();
              set((s) => ({
                runs: s.runs.map((r) =>
                  r.id === runId
                    ? {
                        ...r,
                        status: 'completed',
                        phase: 'finalizing',
                        progress: 100,
                        finishedAt: now,
                        streamOutput: fullText,
                        thinkingOutput: finalSplit.thinking || r.thinkingOutput,
                      }
                    : r,
                ),
                books: mutateBook(s.books, bookId, (b) => ({
                  ...b,
                  chapters: b.chapters.map((c) => {
                    if (c.chapterNumber !== chapterNumber) return c;
                    const nextContent = c.content.trim()
                      ? `${c.content.trim()}\n\n${fullText}`
                      : fullText;
                    return {
                      ...c,
                      content: nextContent,
                      status: c.status === 'planned' ? 'draft' : c.status,
                      updatedAt: now,
                      versions: [
                        {
                          id: uid('ver'),
                          label: 'AI 起草',
                          kind: 'draft',
                          content: nextContent,
                          wordCount: countChineseAndWords(nextContent),
                          createdAt: now,
                        },
                        ...c.versions,
                      ],
                    };
                  }),
                })),
              }));
              persistState(get);
              closeRunMonitorIfWatching(get, set, runId);
              get().pushToast(`第 ${chapterNumber} 章起草完成`, 'success');
              return;
            }
            if (event.kind === 'cancelled') {
              const rawCand = event.recovery_candidate ?? accumulated;
              const cleanCand = rawCand ? stripThinkTags(rawCand, false) : '';
              const thinkSnap = rawCand ? splitThinkContent(rawCand, false).thinking : '';
              set((s) => ({
                runs: s.runs.map((r) =>
                  r.id === runId
                    ? {
                        ...r,
                        status: 'cancelled',
                        finishedAt: new Date().toISOString(),
                        thinkingOutput: thinkSnap || r.thinkingOutput,
                        recoveryCandidate: cleanCand || undefined,
                      }
                    : r,
                ),
              }));
              return;
            }
            if (event.kind === 'failed') {
              const msg = translateErrorCode(
                get().settings.locale,
                event.error_code ?? 'LLM_NETWORK_ERROR',
              );
              const rawCand = event.recovery_candidate ?? accumulated;
              const cleanCand = rawCand ? stripThinkTags(rawCand, false) : '';
              const thinkSnap = rawCand ? splitThinkContent(rawCand, false).thinking : '';
              set((s) => ({
                runs: s.runs.map((r) =>
                  r.id === runId
                    ? {
                        ...r,
                        status: 'failed',
                        finishedAt: new Date().toISOString(),
                        errorMessage: msg,
                        thinkingOutput: thinkSnap || r.thinkingOutput,
                        recoveryCandidate: cleanCand || undefined,
                      }
                    : r,
                ),
              }));
            }
          },
        });
        if (nativeRunId) {
          nativeRunIdMap.set(runId, nativeRunId);
        }
      } catch (err) {
        const { code, detail } = extractBackendError(err);
        const msg = translateErrorCode(get().settings.locale, code);
        set((s) => ({
          runs: s.runs.map((r) =>
            r.id === runId && r.status === 'running'
              ? {
                  ...r,
                  status: 'failed',
                  finishedAt: new Date().toISOString(),
                  errorMessage: detail ? `${msg}（${detail}）` : msg,
                  recoveryCandidate: accumulated || undefined,
                }
              : r,
          ),
        }));
        get().pushToast(detail ? `${msg}：${detail}` : msg, 'warn');
      } finally {
        nativeRunIdMap.delete(runId);
      }
      return;
    }

    const controller = new AbortController();
    activeControllers.set(runId, controller);
    const diag = buildChapterDiagnostics(book, chapterNumber, activeSkillNames);

    const run: GenerationRun = {
      id: runId,
      bookId,
      chapterNumber,
      taskType: 'draft',
      title: `起草第 ${chapterNumber} 章`,
      modelName: resolveModelName(get().settings, 'drafting', modelId),
      status: 'running',
      phase: 'writing',
      progress: 0,
      streamOutput: '',
      startedAt: new Date().toISOString(),
      lastProgressAt: new Date().toISOString(),
      diagnostics: diag.diagnostics,
      knowledgeUseSummary: diag.knowledgeUseSummary,
      resumable: true,
      retryPayload: { modelId, authorNote },
    };

    set((s) => ({ runs: [run, ...s.runs], runDrawerOpen: false }));
    get().openAssistantForRun(runId);

    try {
      const fullText = await mockStreamDraft(book, chapterNumber, authorNote, {
        signal: controller.signal,
        onChunk: (partial, progress) => {
          if (simulateFail && progress >= 45) {
            set((s) => ({
              runs: s.runs.map((r) =>
                r.id === runId
                  ? {
                      ...r,
                      status: 'failed',
                      finishedAt: new Date().toISOString(),
                      errorMessage: '模拟网络中断：已保留生成片段作为恢复候选。',
                      recoveryCandidate: partial,
                      streamOutput: partial,
                    }
                  : r,
              ),
            }));
            controller.abort();
            return;
          }
          set((s) => ({
            runs: s.runs.map((r) =>
              r.id === runId
                ? { ...r, streamOutput: partial, progress, lastProgressAt: new Date().toISOString() }
                : r,
            ),
          }));
        },
      });

      const now = new Date().toISOString();
      set((s) => ({
        runs: s.runs.map((r) =>
          r.id === runId
            ? { ...r, status: 'completed', progress: 100, finishedAt: now, streamOutput: fullText }
            : r,
        ),
        books: mutateBook(s.books, bookId, (b) => ({
          ...b,
          chapters: b.chapters.map((c) => {
            if (c.chapterNumber !== chapterNumber) return c;
            const nextContent = c.content.trim()
              ? `${c.content.trim()}\n\n${fullText}`
              : fullText;
            return {
              ...c,
              content: nextContent,
              status: c.status === 'planned' ? 'draft' : c.status,
              updatedAt: now,
              versions: [
                {
                  id: uid('ver'),
                  label: 'AI 起草',
                  kind: 'draft',
                  content: nextContent,
                  wordCount: countChineseAndWords(nextContent),
                  createdAt: now,
                },
                ...c.versions,
              ],
            };
          }),
        })),
      }));
      persistState(get);
      closeRunMonitorIfWatching(get, set, runId);
      get().pushToast(`第 ${chapterNumber} 章起草完成`, 'success');
    } catch {
      set((s) => ({
        runs: s.runs.map((r) =>
          r.id === runId && r.status === 'running'
            ? {
                ...r,
                status: 'cancelled',
                finishedAt: new Date().toISOString(),
                recoveryCandidate: r.streamOutput || undefined,
              }
            : r,
        ),
      }));
    } finally {
      activeControllers.delete(runId);
    }
  },

  startBatchDraft: async (bookId, startChapter, count) => {
    const safeCount = Math.min(10, Math.max(1, count));
    const runId = uid('run');
    const controller = new AbortController();
    activeControllers.set(runId, controller);

    const run: GenerationRun = {
      id: runId,
      bookId,
      chapterNumber: startChapter,
      taskType: 'batch-draft',
      title: `批量创作 · 第 ${startChapter}–${startChapter + safeCount - 1} 章`,
      modelName: resolveModelName(get().settings, 'drafting'),
      status: 'running',
      phase: 'connecting',
      progress: 0,
      streamOutput: '',
      startedAt: new Date().toISOString(),
      lastProgressAt: new Date().toISOString(),
      diagnostics: [
        { label: '批量范围', detail: `共 ${safeCount} 章（上限 10 章/批）`, tokensEstimate: safeCount * 800, lane: 'core' },
        { label: '收尾动作', detail: '退出时仅触发 1 次蓝图 state-check', tokensEstimate: 120, lane: 'core' },
      ],
      resumable: true,
      retryPayload: { batchCount: safeCount },
    };

    set((s) => ({ runs: [run, ...s.runs], runDrawerOpen: false, batchModalOpen: false }));
    get().openAssistantForRun(runId);

    if (isTauriRuntime()) {
      const model = await ensureModelReadyInDesktop(
        resolveModelForStage(get().settings, 'drafting'),
        get().pushToast,
        () => set({ settingsOpen: true, settingsTab: 'models' }),
      );
      if (!model) {
        set((s) => ({
          runs: s.runs.map((r) =>
            r.id === runId
              ? { ...r, status: 'cancelled', finishedAt: new Date().toISOString(), errorMessage: '未配置可用模型密钥' }
              : r,
          ),
        }));
        return;
      }

      const activeSkillsPayload = formatActiveSkillsForStage(get().settings.skills, 'drafting');
      let doneCount = 0;
      let stoppedStatus: 'completed' | 'cancelled' | 'failed' = 'completed';
      let lastErr: string | undefined;

      for (let i = 0; i < safeCount; i += 1) {
        const chNum = startChapter + i;
        get().ensureChapter(bookId, chNum);
        const book = get().books.find((b) => b.id === bookId);
        if (!book) break;
        await flushBookSave(book).catch(() => {});
        const draftLang: WritingLang = book.setup.writingLanguage === 'en' ? 'en' : 'zh';
        const draftTpl = resolvePromptTemplate(
          'draft',
          draftLang,
          get().settings.promptTemplates,
          book.promptTemplates,
        );
        const retrievalCfg = resolveRetrievalModelsPayload(get().settings);
        const assembled = await backendClient
          .assembleChapterContext(
            bookId,
            chNum,
            `批量创作第 ${i + 1}/${safeCount} 章`,
            activeSkillsPayload,
            {
              customGuidance: draftTpl.customGuidance,
              roleTone: draftTpl.roleTone || undefined,
              creativeStrategy: get().settings.creativeStrategy,
              embeddingModel: retrievalCfg.embeddingModel,
              rerankModel: retrievalCfg.rerankModel,
              proxy: retrievalCfg.proxy,
            },
          )
          .catch(() => null);
        const fallbackCtx = buildModuleBookContext(book, 'review', chNum);
        const res = await invokeDesktopLlmStream({
          localRunId: runId,
          bookId,
          chapterNumber: chNum,
          title: `批量起草 · 第 ${chNum} 章`,
          model,
          proxy: get().settings.proxy,
          messages: assembled?.messages ?? [
            { role: 'system', content: draftTpl.effectiveSystemPrompt },
            { role: 'user', content: `${fallbackCtx}\n\n请起草《${book.title}》第 ${chNum} 章正文。` },
          ],
          onDelta: (_d, acc) => {
            const upd = computeRunStreamUpdate(acc, book.setup.wordsPerChapter || 2200);
            const pct = Math.min(95, Math.round(((i + upd.progress / 100) / safeCount) * 100));
            set((s) => ({
              runs: s.runs.map((r) =>
                r.id === runId
                  ? {
                      ...r,
                      phase: upd.phase,
                      thinkingOutput: upd.thinkingOutput,
                      progress: pct,
                      lastProgressAt: new Date().toISOString(),
                      streamOutput: upd.streamOutput
                        ? `【第 ${chNum} 章】\n${upd.streamOutput.slice(-280)}`
                        : '',
                    }
                  : r,
              ),
            }));
          },
        });
        if (res.status !== 'completed') {
          stoppedStatus = res.status;
          lastErr = res.errorCode
            ? translateErrorCode(get().settings.locale, res.errorCode)
            : undefined;
          break;
        }
        get().updateChapterContent(bookId, chNum, res.text);
        doneCount += 1;
      }

      set((s) => ({
        runs: s.runs.map((r) =>
          r.id === runId
            ? {
                ...r,
                status: stoppedStatus,
                progress: stoppedStatus === 'completed' ? 100 : r.progress,
                finishedAt: new Date().toISOString(),
                errorMessage: lastErr,
                streamOutput:
                  stoppedStatus === 'completed'
                    ? `批量完成：共起草 ${doneCount} 章。`
                    : `已中断批量任务，已完成 ${doneCount} 章保留为草稿。`,
              }
            : r,
        ),
      }));
      persistState(get);
      if (stoppedStatus === 'completed') {
        closeRunMonitorIfWatching(get, set, runId);
      }
      get().pushToast(
        stoppedStatus === 'completed' ? `批量创作完成（${doneCount} 章）` : lastErr ?? `已停止批量创作（已完成 ${doneCount} 章）`,
        stoppedStatus === 'completed' ? 'success' : 'warn',
      );
      return;
    }

    let doneCount = 0;
    try {
      for (let i = 0; i < safeCount; i += 1) {
        if (controller.signal.aborted) break;
        const chNum = startChapter + i;
        get().ensureChapter(bookId, chNum);
        const book = get().books.find((b) => b.id === bookId);
        if (!book) break;
        const txt = await mockStreamDraft(book, chNum, `批量创作第 ${i + 1}/${safeCount} 章`, {
          signal: controller.signal,
          onChunk: (partial, pct) => {
            const totalPct = Math.round(((i + pct / 100) / safeCount) * 100);
            set((s) => ({
              runs: s.runs.map((r) =>
                r.id === runId
                  ? {
                      ...r,
                      progress: totalPct,
                      lastProgressAt: new Date().toISOString(),
                      streamOutput: `【第 ${chNum} 章 · ${pct}%】\n${partial.slice(-180)}`,
                    }
                  : r,
              ),
            }));
          },
        });
        get().updateChapterContent(bookId, chNum, txt);
        doneCount += 1;
      }
      set((s) => ({
        runs: s.runs.map((r) =>
          r.id === runId
            ? {
                ...r,
                status: 'completed',
                progress: 100,
                finishedAt: new Date().toISOString(),
                streamOutput: `批量完成：共起草 ${doneCount} 章，已在收尾时触发单次后续蓝图状态检查。`,
              }
            : r,
        ),
      }));
      persistState(get);
      closeRunMonitorIfWatching(get, set, runId);
      get().pushToast(`批量创作完成（${doneCount} 章）`, 'success');
    } catch {
      set((s) => ({
        runs: s.runs.map((r) =>
          r.id === runId
            ? {
                ...r,
                status: 'cancelled',
                finishedAt: new Date().toISOString(),
                streamOutput: `已取消批量任务，已完成 ${doneCount} 章保留为草稿。`,
              }
            : r,
        ),
      }));
    } finally {
      activeControllers.delete(runId);
    }
  },

  startReviewGeneration: async (bookId, chapterNumber, overrideModelId) => {
    const book = get().books.find((b) => b.id === bookId);
    const ch = book?.chapters.find((c) => c.chapterNumber === chapterNumber);
    if (!book || !ch || !ch.content.trim()) {
      get().pushToast('请先撰写本章正文后再发起 AI 审稿', 'warn');
      return;
    }
    const runId = uid('run');
    const controller = new AbortController();
    activeControllers.set(runId, controller);
    const activeSkills = get()
      .settings.skills.filter((sk) => sk.enabled && sk.stages.includes('review'))
      .map((sk) => sk.name);
    const diag = buildChapterDiagnostics(book, chapterNumber, activeSkills);
    const targetReviewModel =
      (overrideModelId
        ? get().settings.models.find((m) => m.id === overrideModelId)
        : undefined) ?? resolveModelForStage(get().settings, 'review');

    set((s) => ({
      runs: [
        {
          id: runId,
          bookId,
          chapterNumber,
          taskType: 'review',
          title: `审稿第 ${chapterNumber} 章（含必现与秘密守卫）`,
          modelName: targetReviewModel?.name ?? resolveModelName(get().settings, 'review'),
          status: 'running',
          phase: 'connecting',
          progress: 12,
          streamOutput: '',
          startedAt: new Date().toISOString(),
          lastProgressAt: new Date().toISOString(),
          diagnostics: diag.diagnostics,
          knowledgeUseSummary: '审稿仅查创作资料道，写前细纲不视为已发生事实。',
          retryPayload: {
            modelId: targetReviewModel?.id,
          },
        },
        ...s.runs,
      ],
    }));
    get().openAssistantForRun(runId);

    if (isTauriRuntime()) {
      const model = await ensureModelReadyInDesktop(
        targetReviewModel,
        get().pushToast,
        () => set({ settingsOpen: true, settingsTab: 'models' }),
      );
      if (!model) {
        set((s) => ({
          runs: s.runs.map((r) =>
            r.id === runId
              ? { ...r, status: 'cancelled', finishedAt: new Date().toISOString(), errorMessage: '未配置可用模型密钥' }
              : r,
          ),
        }));
        return;
      }
      const mustAppear = extractMustAppearForChapter(book.setup.mustAppearRules, chapterNumber);
      const revLang: WritingLang = book.setup.writingLanguage === 'en' ? 'en' : 'zh';
      const revTpl = resolvePromptTemplate(
        'review',
        revLang,
        get().settings.promptTemplates,
        book.promptTemplates,
      );
      let revBookContext = buildModuleBookContext(book, 'review', chapterNumber);
      const retrievalCfg = resolveRetrievalModelsPayload(get().settings);
      if (retrievalCfg.embeddingModel || retrievalCfg.rerankModel) {
        try {
          await flushBookSave(book).catch(() => {});
          const revBp = book.blueprints.find((b) => b.chapterNumber === chapterNumber);
          const revQuery = [
            ch.title,
            revBp?.goal ?? '',
            revBp?.conflict ?? '',
            ch.content.slice(0, 260),
          ]
            .filter(Boolean)
            .join(' ');
          // 审稿严格只查创作资料道（includeFinalizedLane = false），并硬排除拆书参考
          const semRes = await backendClient.searchKnowledgeHybrid({
            bookId: book.id,
            query: revQuery,
            currentChapter: chapterNumber,
            includeFinalizedLane: false,
            embeddingModel: retrievalCfg.embeddingModel,
            rerankModel: retrievalCfg.rerankModel,
            proxy: retrievalCfg.proxy,
          });
          if (semRes && semRes.authorMaterial.length > 0) {
            const extraMaterials = semRes.authorMaterial
              .slice(0, 8)
              .map((h) => `- 【${h.docTitle}】${h.snippet}`)
              .join('\n');
            revBookContext = `${revBookContext}\n\n【混合语义检索命中的创作资料核验】\n${extraMaterials}`;
            const modeLabel =
              semRes.retrievalMode === 'hybrid+rerank'
                ? '混合语义+重排'
                : semRes.retrievalMode === 'hybrid'
                  ? '混合语义检索'
                  : '本地全文检索';
            set((s) => ({
              runs: s.runs.map((r) =>
                r.id === runId
                  ? {
                      ...r,
                      knowledgeUseSummary: `审稿仅查创作资料道（${modeLabel}，命中 ${semRes.authorMaterial.length} 段），写前细纲不视为已发生事实。`,
                    }
                  : r,
              ),
            }));
          }
        } catch {
          // 语义召回失败时静默沿用基础审稿上下文
        }
      }
      const built = await backendClient.buildWorkflowPrompt({
        workflow: 'review',
        writingLanguage: revLang,
        content: ch.content,
        beatSheet: ch.beatSheet,
        mustAppear,
        bookContext: revBookContext,
        customGuidance: revTpl.customGuidance,
        roleTone: revTpl.roleTone || undefined,
        activeSkills: formatActiveSkillsForStage(get().settings.skills, 'review'),
      });
      const res = await invokeDesktopLlmStream({
        localRunId: runId,
        bookId,
        chapterNumber,
        title: `审稿第 ${chapterNumber} 章`,
        model,
        proxy: get().settings.proxy,
        messages: built?.messages ?? [
          { role: 'system', content: revTpl.effectiveSystemPrompt },
          { role: 'user', content: `${revBookContext}\n\n${ch.content}` },
        ],
        onDelta: (_d, acc) => {
          const upd = computeRunStreamUpdate(acc, 900);
          set((s) => ({
            runs: s.runs.map((r) =>
              r.id === runId
                ? {
                    ...r,
                    phase: upd.phase,
                    thinkingOutput: upd.thinkingOutput,
                    streamOutput: upd.streamOutput,
                    progress: Math.max(20, upd.progress),
                  }
                : r,
            ),
          }));
        },
      });
      if (res.status === 'completed') {
        const prevCh = book.chapters.find((c) => c.chapterNumber === chapterNumber - 1);
        const issues = classifyReviewQuotes(
          parseReviewIssuesFromText(stripThinkTags(res.text, false)),
          ch.content,
          prevCh?.content,
          prevCh?.chapterNumber,
        );
        const prevCount = issues.filter((i) => i.previousChapterSource !== undefined).length;
        set((s) => ({
          books: mutateBook(s.books, bookId, (b) => ({
            ...b,
            chapters: b.chapters.map((c) =>
              c.chapterNumber === chapterNumber
                ? {
                    ...c,
                    reviewedContentSnapshot: ch.content,
                    reviews: [...issues, ...c.reviews],
                  }
                : c,
            ),
          })),
          runs: s.runs.map((r) =>
            r.id === runId
              ? {
                  ...r,
                  status: 'completed',
                  progress: 100,
                  finishedAt: new Date().toISOString(),
                  streamOutput:
                    prevCount > 0
                      ? `新增 ${issues.length} 条审稿建议（其中 ${prevCount} 条引自上一章，已自动折叠）。`
                      : `新增 ${issues.length} 条审稿建议。`,
                }
              : r,
          ),
        }));
        persistState(get);
        closeRunMonitorIfWatching(get, set, runId);
        get().pushToast(
          prevCount > 0
            ? `新增 ${issues.length - prevCount} 条本章意见，${prevCount} 条上一章错引已折叠`
            : `新增 ${issues.length} 条审稿意见`,
          'success',
        );
      } else {
        if (res.errorCode === 'LLM_CONTEXT_TOO_LONG') {
          get().learnModelContextWindow(model.id, res.errorDetail);
        }
        const msg = res.errorCode
          ? translateErrorCode(get().settings.locale, res.errorCode)
          : undefined;
        set((s) => ({
          runs: s.runs.map((r) =>
            r.id === runId
              ? {
                  ...r,
                  status: res.status,
                  finishedAt: new Date().toISOString(),
                  errorMessage: msg && res.errorDetail ? `${msg}（${res.errorDetail}）` : msg,
                }
              : r,
          ),
        }));
        if (msg) get().pushToast(msg, 'warn');
      }
      return;
    }

    try {
      const issues = await mockGenerateReview(book, chapterNumber, ch.content, controller.signal);
      set((s) => ({
        books: mutateBook(s.books, bookId, (b) => ({
          ...b,
          chapters: b.chapters.map((c) =>
            c.chapterNumber === chapterNumber
              ? {
                  ...c,
                  reviewedContentSnapshot: ch.content,
                  reviews: [...issues, ...c.reviews],
                }
              : c,
          ),
        })),
        runs: s.runs.map((r) =>
          r.id === runId
            ? {
                ...r,
                status: 'completed',
                progress: 100,
                finishedAt: new Date().toISOString(),
                streamOutput: `新增 ${issues.length} 条审稿建议。`,
              }
            : r,
        ),
      }));
      persistState(get);
      closeRunMonitorIfWatching(get, set, runId);
      get().pushToast(`新增 ${issues.length} 条审稿意见`, 'success');
    } catch {
      set((s) => ({
        runs: s.runs.map((r) =>
          r.id === runId ? { ...r, status: 'cancelled', finishedAt: new Date().toISOString() } : r,
        ),
      }));
    } finally {
      activeControllers.delete(runId);
    }
  },

  startReviseGeneration: async (bookId, chapterNumber, customInstruction) => {
    const book = get().books.find((b) => b.id === bookId);
    const ch = book?.chapters.find((c) => c.chapterNumber === chapterNumber);
    if (!book || !ch) return;

    const drifted =
      Boolean(ch.reviewedContentSnapshot) && ch.reviewedContentSnapshot !== ch.content;
    let surviving: ReviewIssue[];
    let droppedCount = 0;

    if (isTauriRuntime() && drifted) {
      const driftRes = await backendClient
        .filterReviewDrift(
          ch.reviews.filter((r) => r.selected).map((r) => ({ id: r.id, quote: r.quote })),
          ch.content,
        )
        .catch(() => null);
      if (driftRes) {
        const survivingSet = new Set(driftRes.survivingIds);
        surviving = ch.reviews.filter((r) => r.selected && survivingSet.has(r.id));
        droppedCount = driftRes.droppedIds.length;
      } else {
        const fallback = filterSurvivingIssuesForDrift(ch.reviews, ch.content);
        surviving = fallback.surviving;
        droppedCount = fallback.droppedCount;
      }
    } else if (drifted) {
      const fallback = filterSurvivingIssuesForDrift(ch.reviews, ch.content);
      surviving = fallback.surviving;
      droppedCount = fallback.droppedCount;
    } else {
      surviving = ch.reviews.filter((r) => r.selected);
    }

    if (!surviving.length && !customInstruction.trim()) {
      get().pushToast('请先勾选至少一条有效审稿意见，或输入修改方向', 'warn');
      return;
    }

    const runId = uid('run');
    const controller = new AbortController();
    activeControllers.set(runId, controller);

    set((s) => ({
      runs: [
        {
          id: runId,
          bookId,
          chapterNumber,
          taskType: 'revise',
          title: `段落补丁修稿 · 第 ${chapterNumber} 章`,
          modelName: resolveModelName(get().settings, 'revision'),
          status: 'running',
          phase: 'connecting',
          progress: 10,
          streamOutput: '',
          startedAt: new Date().toISOString(),
          lastProgressAt: new Date().toISOString(),
          diagnostics: buildChapterDiagnostics(book, chapterNumber, []).diagnostics,
          retryPayload: { customInstruction },
        },
        ...s.runs,
      ],
    }));
    get().openAssistantForRun(runId);

    if (isTauriRuntime()) {
      const model = await ensureModelReadyInDesktop(
        resolveModelForStage(get().settings, 'revision'),
        get().pushToast,
        () => set({ settingsOpen: true, settingsTab: 'models' }),
      );
      if (!model) {
        set((s) => ({
          runs: s.runs.map((r) =>
            r.id === runId
              ? { ...r, status: 'cancelled', finishedAt: new Date().toISOString(), errorMessage: '未配置可用模型密钥' }
              : r,
          ),
        }));
        return;
      }
      const protectedIds = surviving
        .filter((r) => r.source === 'author' || r.authorReopened)
        .map((r) => r.id);
      const issueSummary = surviving
        .map((r) => `- [${r.id}]${r.source === 'author' || r.authorReopened ? '(必改禁止跳过)' : ''} ${r.summary}（建议：${r.suggestion}）`)
        .join('\n');
      const patchLang: WritingLang = book.setup.writingLanguage === 'en' ? 'en' : 'zh';
      const patchTpl = resolvePromptTemplate(
        'patch-revision',
        patchLang,
        get().settings.promptTemplates,
        book.promptTemplates,
      );
      const patchBookContext = buildModuleBookContext(book, 'patch-revision', chapterNumber);
      const built = await backendClient.buildWorkflowPrompt({
        workflow: 'patch-revision',
        writingLanguage: patchLang,
        content: formatNumberedParagraphs(ch.content),
        extra: `${issueSummary}${customInstruction.trim() ? `\n作者额外要求：${customInstruction.trim()}` : ''}`,
        bookContext: patchBookContext,
        customGuidance: patchTpl.customGuidance,
        roleTone: patchTpl.roleTone || undefined,
        activeSkills: formatActiveSkillsForStage(get().settings.skills, 'revision'),
      });
      const res = await invokeDesktopLlmStream({
        localRunId: runId,
        bookId,
        chapterNumber,
        title: `段落补丁修稿 · 第 ${chapterNumber} 章`,
        model,
        proxy: get().settings.proxy,
        messages: built?.messages ?? [
          { role: 'system', content: patchTpl.effectiveSystemPrompt },
          { role: 'user', content: `${patchBookContext}\n\n${ch.content}` },
        ],
        onDelta: (_d, acc) => {
          const upd = computeRunStreamUpdate(acc, 900);
          set((s) => ({
            runs: s.runs.map((r) =>
              r.id === runId
                ? {
                    ...r,
                    phase: upd.phase,
                    thinkingOutput: upd.thinkingOutput,
                    streamOutput: upd.streamOutput,
                    progress: Math.max(15, upd.progress),
                  }
                : r,
            ),
          }));
        },
      });
      if (res.status !== 'completed') {
        if (res.errorCode === 'LLM_CONTEXT_TOO_LONG') {
          get().learnModelContextWindow(model.id, res.errorDetail);
        }
        const msg = res.errorCode ? translateErrorCode(get().settings.locale, res.errorCode) : undefined;
        set((s) => ({
          runs: s.runs.map((r) =>
            r.id === runId
              ? {
                  ...r,
                  status: res.status,
                  finishedAt: new Date().toISOString(),
                  errorMessage: msg && res.errorDetail ? `${msg}（${res.errorDetail}）` : msg,
                }
              : r,
          ),
        }));
        if (msg) get().pushToast(msg, 'warn');
        return;
      }

      const patchPayload = parsePatchPayloadFromText(res.text);
      if (!patchPayload) {
        set((s) => ({
          runs: s.runs.map((r) =>
            r.id === runId
              ? { ...r, status: 'failed', finishedAt: new Date().toISOString(), errorMessage: '模型未返回合法段落补丁 JSON' }
              : r,
          ),
        }));
        get().pushToast('模型未返回合法段落补丁 JSON，请重试或换用指令遵从度更高的模型', 'warn');
        return;
      }

      try {
        const applied = await backendClient.applyParagraphPatch({
          originalText: ch.content,
          edits: patchPayload.edits,
          skipped: patchPayload.skipped,
          protectedIssueIds: protectedIds,
        });
        if (applied) {
          const skippedNotes = applied.skipped.map((sk) => {
            const found = surviving.find((i) => i.id === sk.id);
            return {
              id: sk.id,
              category: found?.category ?? '审稿意见',
              summary: found?.summary ?? sk.id,
              reason: sk.reason,
            };
          });
          if (applied.appliedEditCount === 0 && skippedNotes.length > 0) {
            set((s) => ({
              runs: s.runs.map((r) =>
                r.id === runId
                  ? {
                      ...r,
                      status: 'completed',
                      progress: 100,
                      finishedAt: new Date().toISOString(),
                      streamOutput: `核对设定与原文后未做改动（共 ${skippedNotes.length} 条理由）。`,
                    }
                  : r,
              ),
              allSkippedNotice: { bookId, chapterNumber, notes: skippedNotes },
            }));
            closeRunMonitorIfWatching(get, set, runId);
            get().pushToast(`模型核对后未修改正文，已展示 ${skippedNotes.length} 条未改理由`, 'info');
            return;
          }
          set((s) => ({
            allSkippedNotice: null,
            runs: s.runs.map((r) =>
              r.id === runId ? { ...r, status: 'completed', progress: 100, finishedAt: new Date().toISOString() } : r,
            ),
            pendingDiff: {
              chapterNumber,
              title: `第 ${chapterNumber} 章段落补丁对比`,
              source: 'revise',
              blocks: mapRustPatchBlocksToDiffBlocks(applied.blocks),
              skippedNotes,
              driftFilteredCount: droppedCount,
              summary: `Rust 补丁引擎已应用 ${applied.appliedEditCount} 处局部修改，未命中段落字节级保留。`,
            },
          }));
          closeRunMonitorIfWatching(get, set, runId);
          get().pushToast(
            droppedCount > 0
              ? `检测到审后正文改动，已保留 ${surviving.length} 条存活意见`
              : '段落补丁已生成，请逐段确认',
            'success',
          );
        }
      } catch (err) {
        const { code, detail } = extractBackendError(err);
        const msg = translateErrorCode(get().settings.locale, code);
        set((s) => ({
          runs: s.runs.map((r) =>
            r.id === runId
              ? {
                  ...r,
                  status: 'failed',
                  finishedAt: new Date().toISOString(),
                  errorMessage: detail ? `${msg}（${detail}）` : msg,
                }
              : r,
          ),
        }));
        get().pushToast(detail ? `${msg}：${detail}` : msg, 'warn');
      }
      return;
    }

    try {
      const res = await mockParagraphPatchRevise(ch.content, surviving, customInstruction, {
        signal: controller.signal,
        onChunk: (partial, progress) => {
          set((s) => ({
            runs: s.runs.map((r) =>
              r.id === runId
                ? { ...r, streamOutput: partial, progress, lastProgressAt: new Date().toISOString() }
                : r,
            ),
          }));
        },
      });
      set((s) => ({
        runs: s.runs.map((r) =>
          r.id === runId
            ? { ...r, status: 'completed', progress: 100, finishedAt: new Date().toISOString() }
            : r,
        ),
        pendingDiff: {
          chapterNumber,
          title: `第 ${chapterNumber} 章段落补丁对比`,
          source: 'revise',
          blocks: res.blocks,
          skippedNotes: res.skippedNotes,
          driftFilteredCount: droppedCount,
          summary: `依据 ${surviving.length} 条意见生成 P1..Pn 局部补丁，未命中段落字节级保留。`,
        },
      }));
      closeRunMonitorIfWatching(get, set, runId);
      get().pushToast(
        droppedCount > 0
          ? `检测到审后正文改动，已保留 ${surviving.length} 条存活意见`
          : '段落补丁已生成，请逐段确认',
        'success',
      );
    } catch {
      set((s) => ({
        runs: s.runs.map((r) =>
          r.id === runId ? { ...r, status: 'cancelled', finishedAt: new Date().toISOString() } : r,
        ),
      }));
    } finally {
      activeControllers.delete(runId);
    }
  },

  startAnnotateBatch: async (bookId, chapterNumber) => {
    const book = get().books.find((b) => b.id === bookId);
    const ch = book?.chapters.find((c) => c.chapterNumber === chapterNumber);
    if (!book || !ch) return;
    const openAnn = ch.annotations.filter((a) => a.status === 'open');
    if (!openAnn.length) {
      get().pushToast('当前章节没有待处理的批注', 'warn');
      return;
    }

    const runId = uid('run');
    const controller = new AbortController();
    activeControllers.set(runId, controller);

    set((s) => ({
      runs: [
        {
          id: runId,
          bookId,
          chapterNumber,
          taskType: 'annotate-batch',
          title: `批注统一修改 · 第 ${chapterNumber} 章`,
          modelName: resolveModelName(get().settings, 'revision'),
          status: 'running',
          phase: 'connecting',
          progress: 10,
          streamOutput: '',
          startedAt: new Date().toISOString(),
          lastProgressAt: new Date().toISOString(),
          diagnostics: buildChapterDiagnostics(book, chapterNumber, []).diagnostics,
        },
        ...s.runs,
      ],
    }));
    get().openAssistantForRun(runId);

    if (isTauriRuntime()) {
      const model = await ensureModelReadyInDesktop(
        resolveModelForStage(get().settings, 'revision'),
        get().pushToast,
        () => set({ settingsOpen: true, settingsTab: 'models' }),
      );
      if (!model) {
        set((s) => ({
          runs: s.runs.map((r) =>
            r.id === runId
              ? { ...r, status: 'cancelled', finishedAt: new Date().toISOString(), errorMessage: '未配置可用模型密钥' }
              : r,
          ),
        }));
        return;
      }
      const annSummary = openAnn
        .map((a) => `- [${a.id}] 原文：「${a.quote}」 批注要求：${a.comment}`)
        .join('\n');
      const annLang: WritingLang = book.setup.writingLanguage === 'en' ? 'en' : 'zh';
      const annTpl = resolvePromptTemplate(
        'patch-revision',
        annLang,
        get().settings.promptTemplates,
        book.promptTemplates,
      );
      const annBookContext = buildModuleBookContext(book, 'patch-revision', chapterNumber);
      const built = await backendClient.buildWorkflowPrompt({
        workflow: 'patch-revision',
        writingLanguage: annLang,
        content: formatNumberedParagraphs(ch.content),
        extra: `请按以下批注生成局部段落补丁（不要跳过任何批注）：\n${annSummary}`,
        bookContext: annBookContext,
        customGuidance: annTpl.customGuidance,
        roleTone: annTpl.roleTone || undefined,
        activeSkills: formatActiveSkillsForStage(get().settings.skills, 'revision'),
      });
      const res = await invokeDesktopLlmStream({
        localRunId: runId,
        bookId,
        chapterNumber,
        title: `批注统一修改 · 第 ${chapterNumber} 章`,
        model,
        proxy: get().settings.proxy,
        messages: built?.messages ?? [
          { role: 'system', content: annTpl.effectiveSystemPrompt },
          { role: 'user', content: `${annBookContext}\n\n${ch.content}` },
        ],
        onDelta: (_d, acc) => {
          const upd = computeRunStreamUpdate(acc, 900);
          set((s) => ({
            runs: s.runs.map((r) =>
              r.id === runId
                ? {
                    ...r,
                    phase: upd.phase,
                    thinkingOutput: upd.thinkingOutput,
                    streamOutput: upd.streamOutput,
                    progress: Math.max(15, upd.progress),
                  }
                : r,
            ),
          }));
        },
      });
      const patchPayload = res.status === 'completed' ? parsePatchPayloadFromText(res.text) : null;
      if (patchPayload) {
        try {
          const applied = await backendClient.applyParagraphPatch({
            originalText: ch.content,
            edits: patchPayload.edits,
            skipped: patchPayload.skipped,
            protectedIssueIds: openAnn.map((a) => a.id),
          });
          if (applied) {
            set((s) => ({
              runs: s.runs.map((r) =>
                r.id === runId ? { ...r, status: 'completed', progress: 100, finishedAt: new Date().toISOString() } : r,
              ),
              pendingDiff: {
                chapterNumber,
                title: `批注统一修改 · 第 ${chapterNumber} 章`,
                source: 'annotation-batch',
                blocks: mapRustPatchBlocksToDiffBlocks(applied.blocks),
                summary: `Rust 补丁引擎已处理 ${openAnn.length} 处批注，请逐段确认。`,
              },
            }));
            closeRunMonitorIfWatching(get, set, runId);
            return;
          }
        } catch (err) {
          const { code, detail } = extractBackendError(err);
          const msg = translateErrorCode(get().settings.locale, code);
          get().pushToast(detail ? `${msg}：${detail}` : msg, 'warn');
        }
      }
      const msg = res.errorCode
        ? translateErrorCode(get().settings.locale, res.errorCode)
        : '批注统一修改未生成有效补丁';
      set((s) => ({
        runs: s.runs.map((r) =>
          r.id === runId
            ? { ...r, status: res.status === 'cancelled' ? 'cancelled' : 'failed', finishedAt: new Date().toISOString(), errorMessage: msg }
            : r,
        ),
      }));
      if (res.status !== 'cancelled') get().pushToast(msg, 'warn');
      return;
    }

    try {
      const res = await mockStreamAnnotateBatch(
        ch.content,
        openAnn.map((a) => a.quote),
        {
          signal: controller.signal,
          onChunk: (partial, progress) => {
            set((s) => ({
              runs: s.runs.map((r) =>
                r.id === runId ? { ...r, streamOutput: partial, progress } : r,
              ),
            }));
          },
        },
      );
      set((s) => ({
        runs: s.runs.map((r) =>
          r.id === runId
            ? { ...r, status: 'completed', progress: 100, finishedAt: new Date().toISOString() }
            : r,
        ),
        pendingDiff: {
          chapterNumber,
          title: `批注统一修改 · 第 ${chapterNumber} 章`,
          source: 'annotation-batch',
          blocks: res.blocks,
          summary: `共处理 ${openAnn.length} 处批注，请逐段确认。`,
        },
      }));
      closeRunMonitorIfWatching(get, set, runId);
    } catch {
      set((s) => ({
        runs: s.runs.map((r) =>
          r.id === runId ? { ...r, status: 'cancelled', finishedAt: new Date().toISOString() } : r,
        ),
      }));
    } finally {
      activeControllers.delete(runId);
    }
  },

  runSelectionTool: async (
    bookId,
    chapterNumber,
    action,
    selectedText,
    customInstruction,
    followingStopAnchor,
  ) => {
    if (isTauriRuntime()) {
      const book = get().books.find((b) => b.id === bookId);
      const model = await ensureModelReadyInDesktop(
        resolveModelForStage(get().settings, 'revision'),
        get().pushToast,
        () => set({ settingsOpen: true, settingsTab: 'models' }),
      );
      if (!model) return null;
      const stopHint =
        action === 'continue' && followingStopAnchor
          ? `注意：后文紧接着已写有「${followingStopAnchor}」，请在该句之前自然收束并衔接，严禁重复后文已写内容。`
          : '';
      const actionMap: Record<typeof action, string> = {
        continue: `紧接原文续写一段，保持语气与节奏一致，只输出续写的新增正文（不要重复原选区）。${stopHint}`,
        polish: '润色文字，提升画面感与节奏，不改变事实与人物知情范围，只输出正文。',
        expand: '扩写细节与感官描写，不新增矛盾设定，只输出正文。',
        dialogue: '强化对话张力与潜台词，减少直白情绪词，只输出正文。',
        custom: customInstruction?.trim() || '按作者要求改写，只输出正文。',
      };
      const selLang: WritingLang = book?.setup.writingLanguage === 'en' ? 'en' : 'zh';
      const selTpl = resolvePromptTemplate(
        'selection',
        selLang,
        get().settings.promptTemplates,
        book?.promptTemplates,
      );
      const selBookContext = book ? buildModuleBookContext(book, 'selection', chapterNumber) : undefined;
      const built = await backendClient.buildWorkflowPrompt({
        workflow: 'selection',
        writingLanguage: selLang,
        content: selectedText,
        extra: actionMap[action],
        bookContext: selBookContext,
        customGuidance: selTpl.customGuidance,
        roleTone: selTpl.roleTone || undefined,
        activeSkills: formatActiveSkillsForStage(get().settings.skills, 'revision'),
      });
      const res = await invokeDesktopLlmStream({
        bookId,
        chapterNumber,
        title: `选区工具（${action}）`,
        model,
        proxy: get().settings.proxy,
        messages: built?.messages ?? [
          { role: 'system', content: selTpl.effectiveSystemPrompt },
          {
            role: 'user',
            content: `${selBookContext ? `${selBookContext}\n\n` : ''}${actionMap[action]}\n\n${selectedText}`,
          },
        ],
      });
      if (res.status === 'completed' && res.text.trim()) {
        return stripThinkTags(res.text, false).trim();
      }
      if (res.errorCode) {
        get().pushToast(translateErrorCode(get().settings.locale, res.errorCode), 'warn');
      }
      return null;
    }
    const controller = new AbortController();
    try {
      return await mockSelectionTransform(action, selectedText, controller.signal, customInstruction);
    } catch {
      return null;
    }
  },

  cancelRun: (runId) => {
    const nativeId = nativeRunIdMap.get(runId);
    if (isTauriRuntime() && nativeId) {
      void backendClient.cancelRun(nativeId).catch(() => {});
      return;
    }
    const ctrl = activeControllers.get(runId);
    if (ctrl) ctrl.abort();
  },

  retryRun: async (runId, overrideModelId) => {
    const run = get().runs.find((r) => r.id === runId);
    if (!run) return;
    if (run.status === 'running') {
      get().openAssistantForRun(run.id);
      return;
    }
    const book = get().books.find((b) => b.id === run.bookId);
    if (!book) {
      get().pushToast('原任务所属作品已不存在，无法重试', 'warn');
      return;
    }
    set({ runDrawerOpen: false });
    const chNum = run.chapterNumber ?? 1;
    const payload = run.retryPayload;

    switch (run.taskType) {
      case 'draft':
        await get().startDraftGeneration(
          run.bookId,
          chNum,
          overrideModelId ||
            payload?.modelId ||
            get().settings.routing.drafting ||
            get().settings.defaultModelId,
          payload?.authorNote ?? '',
        );
        break;
      case 'batch-draft':
        await get().startBatchDraft(run.bookId, chNum, payload?.batchCount ?? 3);
        break;
      case 'review':
        await get().startReviewGeneration(
          run.bookId,
          chNum,
          overrideModelId || payload?.modelId || undefined,
        );
        break;
      case 'revise':
        await get().startReviseGeneration(run.bookId, chNum, payload?.customInstruction ?? '');
        break;
      case 'annotate-batch':
        await get().startAnnotateBatch(run.bookId, chNum);
        break;
      case 'blueprint-check':
        get().openAssistantForBlueprintCheck(run.bookId, chNum, true);
        break;
      default:
        get().pushToast('该类型任务不支持一键重试', 'info');
    }
  },

  continueRun: async (runId) => {
    const run = get().runs.find((r) => r.id === runId);
    if (!run) return;
    if (run.status === 'running') {
      get().openAssistantForRun(run.id);
      return;
    }
    const book = get().books.find((b) => b.id === run.bookId);
    if (!book) {
      get().pushToast('原任务所属作品已不存在，无法继续', 'warn');
      return;
    }
    set({ runDrawerOpen: false });
    const chNum = run.chapterNumber ?? 1;
    const payload = run.retryPayload;

    if (run.taskType === 'draft') {
      if (run.recoveryCandidate?.trim()) {
        // 先将上次中断前已生成的正文接续写入章节，再无缝继续写完剩余部分
        const existing = book.chapters.find((c) => c.chapterNumber === chNum)?.content.trim() ?? '';
        const partial = run.recoveryCandidate.trim();
        const merged = existing && !existing.endsWith(partial)
          ? `${existing}\n\n${partial}`
          : existing || partial;
        get().updateChapterContent(run.bookId, chNum, merged);
        set((s) => ({
          runs: s.runs.map((r) => (r.id === runId ? { ...r, recoveryCandidate: undefined } : r)),
        }));
        const baseNote = payload?.authorNote?.trim();
        const continueNote = baseNote
          ? `${baseNote}\n（请紧接当前草稿末尾继续写完本章，不要重复前文已写内容）`
          : '请紧接当前草稿末尾继续写完本章剩余情节，不要重复前文已写内容。';
        await get().startDraftGeneration(
          run.bookId,
          chNum,
          payload?.modelId || get().settings.routing.drafting || get().settings.defaultModelId,
          continueNote,
        );
        return;
      }
      await get().retryRun(runId);
      return;
    }

    if (run.taskType === 'batch-draft') {
      const totalCount = payload?.batchCount ?? 3;
      const endCh = chNum + totalCount - 1;
      let nextStart = chNum;
      while (nextStart <= endCh) {
        const c = book.chapters.find((x) => x.chapterNumber === nextStart);
        if (!c || !c.content.trim()) break;
        nextStart += 1;
      }
      if (nextStart > endCh) {
        get().pushToast('该批次章节均已有草稿内容，无需继续', 'info');
        return;
      }
      await get().startBatchDraft(run.bookId, nextStart, endCh - nextStart + 1);
      return;
    }

    await get().retryRun(runId);
  },

  applyRecoveryCandidate: (runId) => {
    const run = get().runs.find((r) => r.id === runId);
    if (!run || !run.recoveryCandidate || !run.chapterNumber) return;
    get().updateChapterContent(run.bookId, run.chapterNumber, run.recoveryCandidate);
    set((s) => ({
      runs: s.runs.map((r) => (r.id === runId ? { ...r, recoveryCandidate: undefined } : r)),
    }));
    persistState(get);
    get().pushToast(`已将恢复片段写入第 ${run.chapterNumber} 章`, 'success');
  },

  discardRecoveryCandidate: (runId) => {
    const nativeId = nativeRunIdMap.get(runId);
    if (isTauriRuntime() && nativeId) {
      void backendClient.discardRecovery(nativeId).catch(() => {});
    }
    set((s) => ({
      runs: s.runs.map((r) => (r.id === runId ? { ...r, recoveryCandidate: undefined } : r)),
    }));
    persistState(get);
  },

  setRunArchived: (runId, archived) => {
    set((s) => ({
      runs: s.runs.map((r) => (r.id === runId ? { ...r, archived } : r)),
    }));
    persistState(get);
    get().pushToast(archived ? '已归档该条运行记录' : '已取消归档', 'info');
  },

  archiveAllHistoryRuns: () => {
    let count = 0;
    set((s) => ({
      runs: s.runs.map((r) => {
        if (r.status !== 'running' && !r.archived) {
          count += 1;
          return { ...r, archived: true };
        }
        return r;
      }),
    }));
    if (count > 0) {
      persistState(get);
      get().pushToast(`已归档 ${count} 条历史记录`, 'info');
    }
  },

  deleteRun: (runId) => {
    set((s) => ({
      runs: s.runs.filter((r) => r.id !== runId),
    }));
    persistState(get);
    get().pushToast('已删除该条运行记录', 'info');
  },

  clearHistoryRuns: (archivedOnly) => {
    set((s) => ({
      runs: s.runs.filter((r) => {
        if (r.status === 'running') return true;
        return archivedOnly ? !r.archived : Boolean(r.archived);
      }),
    }));
    persistState(get);
    get().pushToast(archivedOnly ? '已清空已归档记录' : '已清空最近历史记录', 'info');
  },

  addKnowledgeDoc: (
    bookId,
    title,
    content,
    materialRole = 'author-material',
    replaceDocId,
    silent = false,
  ) => {
    const now = new Date().toISOString();
    const newDocId = uid('kb');
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => {
        let baseList = replaceDocId
          ? b.knowledge.filter((d) => d.id !== replaceDocId)
          : b.knowledge;
        let finalTitle = title.trim() || '未命名资料';
        if (!replaceDocId && baseList.some((d) => d.title === finalTitle)) {
          let seq = 2;
          const dot = finalTitle.lastIndexOf('.');
          const stem = dot > 0 ? finalTitle.slice(0, dot) : finalTitle;
          const ext = dot > 0 ? finalTitle.slice(dot) : '';
          while (baseList.some((d) => d.title === `${stem} (${seq})${ext}`)) {
            seq += 1;
          }
          finalTitle = `${stem} (${seq})${ext}`;
        }
        const doc: KnowledgeDoc = {
          id: newDocId,
          title: finalTitle,
          sourceType: materialRole === 'finalized-chapter' ? 'chapter-final' : 'reference',
          materialRole,
          content,
          chunks: chunkTextByParagraph(content),
          updatedAt: now,
        };
        return { ...b, knowledge: [doc, ...baseList] };
      }),
    }));
    persistState(get);
    if (!silent) {
      get().pushToast(
        replaceDocId
          ? '已替换旧版本资料'
          : `已添加《${title.trim() || '未命名资料'}》`,
        'success',
      );
    }
    return newDocId;
  },

  updateKnowledgeDoc: (bookId, docId, content, title, silent = false) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        knowledge: b.knowledge.map((d) =>
          d.id === docId
            ? {
                ...d,
                title: title?.trim() ? title.trim() : d.title,
                content,
                chunks: chunkTextByParagraph(content),
                updatedAt: new Date().toISOString(),
              }
            : d,
        ),
      })),
    }));
    persistState(get);
    if (!silent) {
      get().pushToast('资料已保存', 'success');
    }
  },

  deleteKnowledgeDoc: (bookId, docId) => {
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        knowledge: b.knowledge.filter((k) => k.id !== docId),
      })),
    }));
    persistState(get);
  },

  updateSettings: (patch) => {
    set((s) => ({ settings: { ...s.settings, ...patch } }));
    persistState(get);
  },

  updateWebDav: (patch) => {
    set((s) => ({
      settings: {
        ...s.settings,
        webdav: { ...s.settings.webdav, ...patch },
      },
    }));
    persistState(get);
  },

  testWebDavConnection: async () => {
    const wd = get().settings.webdav;
    if (!wd.url.trim() || !/^https?:\/\//i.test(wd.url.trim())) {
      const msg = '请输入以 http:// 或 https:// 开头的 WebDAV 地址';
      get().updateWebDav({ lastStatus: 'error', lastMessage: msg });
      return { ok: false, message: msg };
    }
    if (isTauriRuntime()) {
      try {
        const res = await backendClient.testWebDav(
          { url: wd.url.trim(), username: wd.username.trim(), remoteDir: wd.remoteDir.trim() },
          get().settings.proxy,
        );
        const msg = res?.ok
          ? `WebDAV 连通成功（${res.message}）`
          : 'WebDAV 检测未通过';
        get().updateWebDav({ lastStatus: res?.ok ? 'ok' : 'error', lastMessage: msg });
        return { ok: Boolean(res?.ok), message: msg };
      } catch (err) {
        const { code, detail } = extractBackendError(err);
        const base = translateErrorCode(get().settings.locale, code);
        const msg = detail ? `${base}：${detail}` : base;
        get().updateWebDav({ lastStatus: 'error', lastMessage: msg });
        return { ok: false, message: msg };
      }
    }
    await new Promise((r) => window.setTimeout(r, 360));
    const msg = `WebDAV 连通成功（PROPFIND · 目录 ${wd.remoteDir || '/'}）`;
    get().updateWebDav({ lastStatus: 'ok', lastMessage: msg });
    return { ok: true, message: msg };
  },

  backupToWebDav: async () => {
    const wd = get().settings.webdav;
    if (!wd.url.trim() || !/^https?:\/\//i.test(wd.url.trim())) {
      const msg = '请先填写有效的 WebDAV 服务器地址';
      get().updateWebDav({ lastStatus: 'error', lastMessage: msg });
      return { ok: false, message: msg };
    }
    if (isTauriRuntime()) {
      const targetBook =
        get().books.find((b) => b.id === get().activeBookId) ?? get().books[0];
      if (!targetBook) {
        return { ok: false, message: '书房暂无可备份的作品' };
      }
      try {
        await flushBookSave(targetBook);
        const res = await backendClient.uploadBookToWebDav(
          targetBook.id,
          { url: wd.url.trim(), username: wd.username.trim(), remoteDir: wd.remoteDir.trim() },
          get().settings.proxy,
        );
        const now = new Date().toISOString();
        const msg = res?.ok
          ? `已上传《${targetBook.title}》便携归档（${res.message}）`
          : 'WebDAV 上传未成功';
        get().updateWebDav({
          lastBackupAt: res?.ok ? now : wd.lastBackupAt,
          lastStatus: res?.ok ? 'ok' : 'error',
          lastMessage: msg,
        });
        if (res?.ok) get().pushToast('WebDAV 归档备份完成', 'success');
        return { ok: Boolean(res?.ok), message: msg };
      } catch (err) {
        const { code, detail } = extractBackendError(err);
        const base = translateErrorCode(get().settings.locale, code);
        const msg = detail ? `${base}：${detail}` : base;
        get().updateWebDav({ lastStatus: 'error', lastMessage: msg });
        return { ok: false, message: msg };
      }
    }
    await new Promise((r) => window.setTimeout(r, 520));
    const now = new Date().toISOString();
    const count = get().books.length;
    const msg = `已上传归档包至 ${wd.remoteDir || '/'}（共 ${count} 部作品 · 本地原数据不变）`;
    get().updateWebDav({ lastBackupAt: now, lastStatus: 'ok', lastMessage: msg });
    get().pushToast('WebDAV 备份完成（Mock）', 'success');
    return { ok: true, message: msg };
  },

  buildLocalArchiveJson: () => {
    const { books } = get();
    return JSON.stringify(
      {
        format: 'inkwell-library-portable-v1',
        exportedAt: new Date().toISOString(),
        bookCount: books.length,
        books,
      },
      null,
      2,
    );
  },

  importLocalArchiveJson: (rawJson) => {
    try {
      const parsed = JSON.parse(rawJson) as { books?: BookProject[]; book?: BookProject };
      const incoming = Array.isArray(parsed.books)
        ? parsed.books
        : parsed.book
          ? [parsed.book]
          : [];
      if (!incoming.length) {
        return { ok: false, message: '归档文件中未检测到有效作品数据' };
      }
      const cloned: BookProject[] = incoming.map((b) => ({
        ...b,
        id: uid('book'),
        title: `${b.title}（导入副本）`,
        updatedAt: new Date().toISOString(),
      }));
      set((s) => ({ books: [...cloned, ...s.books] }));
      persistState(get);
      get().pushToast(`已从归档恢复 ${cloned.length} 部作品为本地新副本`, 'success');
      return { ok: true, message: `已导入 ${cloned.length} 部作品（另存副本）` };
    } catch {
      return { ok: false, message: 'JSON 格式解析失败，请确认文件为 .ainovel.json' };
    }
  },

  restorePortableArchiveZip: async (bytes) => {
    if (!isTauriRuntime()) {
      return { ok: false, message: '仅桌面端支持 .ainovel ZIP 校验恢复，浏览器预览请导入 .ainovel.json' };
    }
    try {
      const restored = await backendClient.restoreArchiveBytes<BookProject>(bytes);
      if (!restored || !restored.id) {
        return { ok: false, message: '归档恢复失败：未返回有效作品数据' };
      }
      lastSavedBookUpdatedAt.set(restored.id, restored.updatedAt);
      set((s) => ({ books: [restored, ...s.books] }));
      persistState(get);
      get().pushToast(`已通过 SHA-256 校验恢复《${restored.title}》（新副本）`, 'success');
      return { ok: true, message: `已恢复《${restored.title}》` };
    } catch (err) {
      const { code, detail } = extractBackendError(err);
      const base = translateErrorCode(get().settings.locale, code);
      const msg = detail ? `${base}：${detail}` : base;
      get().pushToast(msg, 'warn');
      return { ok: false, message: msg };
    }
  },

  toggleTheme: () => {
    set((s) => ({
      settings: {
        ...s.settings,
        theme: s.settings.theme === 'light' ? 'dark' : 'light',
      },
    }));
    persistState(get);
  },

  upsertModel: (model) => {
    set((s) => {
      const exists = s.settings.models.some((m) => m.id === model.id);
      const isEnabled = model.enabled !== false;
      let nextModels = exists
        ? s.settings.models.map((m) => (m.id === model.id ? model : m))
        : [...s.settings.models, model];
      const enabledModels = nextModels.filter((m) => m.enabled !== false);
      let nextDefaultId = s.settings.defaultModelId;

      if (!isEnabled && nextDefaultId === model.id) {
        // 禁用当前默认模型时，自动切到下一个已启用模型
        nextDefaultId = enabledModels[0]?.id ?? '';
      } else if (isEnabled && (!nextDefaultId || !enabledModels.some((m) => m.id === nextDefaultId))) {
        nextDefaultId = model.id;
      }

      nextModels = nextModels.map((m) => ({
        ...m,
        isDefault: Boolean(nextDefaultId && m.id === nextDefaultId),
      }));

      return {
        settings: {
          ...s.settings,
          defaultModelId: nextDefaultId,
          models: nextModels,
        },
      };
    });
    persistState(get);
  },

  deleteModel: (modelId) => {
    set((s) => {
      const remaining = s.settings.models.filter((m) => m.id !== modelId);
      const defaultModelId =
        s.settings.defaultModelId === modelId
          ? remaining[0]?.id ?? ''
          : s.settings.defaultModelId;
      return { settings: { ...s.settings, models: remaining, defaultModelId } };
    });
    persistState(get);
  },

  setDefaultModel: (modelId) => {
    set((s) => ({
      settings: {
        ...s.settings,
        defaultModelId: modelId,
        models: s.settings.models.map((m) => ({ ...m, isDefault: m.id === modelId })),
      },
    }));
    persistState(get);
  },

  upsertSkill: (skill) => {
    set((s) => {
      const exists = s.settings.skills.some((sk) => sk.id === skill.id);
      const nextSkills = exists
        ? s.settings.skills.map((sk) => (sk.id === skill.id ? skill : sk))
        : [...s.settings.skills, skill];
      return { settings: { ...s.settings, skills: nextSkills } };
    });
    persistState(get);
  },

  deleteSkill: (skillId) => {
    set((s) => ({
      settings: {
        ...s.settings,
        skills: s.settings.skills.filter((sk) => sk.id !== skillId),
      },
    }));
    persistState(get);
  },

  upsertGlobalPromptTemplate: (moduleKey, writingLanguage, override) => {
    const key = promptTemplateKey(moduleKey, writingLanguage);
    set((s) => ({
      settings: {
        ...s.settings,
        promptTemplates: {
          ...(s.settings.promptTemplates ?? {}),
          [key]: {
            customGuidance: override.customGuidance,
            roleTone: override.roleTone?.trim() || undefined,
            updatedAt: new Date().toISOString(),
          },
        },
      },
    }));
    persistState(get);
    get().pushToast('已保存全局提示词模板', 'success');
  },

  resetGlobalPromptTemplate: (moduleKey, writingLanguage) => {
    const key = promptTemplateKey(moduleKey, writingLanguage);
    set((s) => {
      const next = { ...(s.settings.promptTemplates ?? {}) };
      delete next[key];
      return {
        settings: {
          ...s.settings,
          promptTemplates: next,
        },
      };
    });
    persistState(get);
    get().pushToast('已恢复该模块全局内置模板', 'info');
  },

  upsertBookPromptTemplate: (bookId, moduleKey, writingLanguage, override) => {
    const key = promptTemplateKey(moduleKey, writingLanguage);
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => ({
        ...b,
        promptTemplates: {
          ...(b.promptTemplates ?? {}),
          [key]: {
            customGuidance: override.customGuidance,
            roleTone: override.roleTone?.trim() || undefined,
            updatedAt: new Date().toISOString(),
          },
        },
      })),
    }));
    persistState(get);
    get().pushToast('已保存当前作品专属提示词模板', 'success');
  },

  resetBookPromptTemplate: (bookId, moduleKey, writingLanguage) => {
    const key = promptTemplateKey(moduleKey, writingLanguage);
    set((s) => ({
      books: mutateBook(s.books, bookId, (b) => {
        const next = { ...(b.promptTemplates ?? {}) };
        delete next[key];
        return { ...b, promptTemplates: next };
      }),
    }));
    persistState(get);
    get().pushToast('已清除当前作品覆盖，回退到全局/内置模板', 'info');
  },

  resetDemoData: async () => {
    get().stopAssistantStream();
    const existingBooks = get().books;
    window.localStorage.removeItem(STORAGE_KEY);
    for (const legacyKey of LEGACY_STORAGE_KEYS) {
      window.localStorage.removeItem(legacyKey);
    }
    if (isTauriRuntime()) {
      await Promise.all(
        existingBooks.map((b) => backendClient.deleteBook(b.id).catch(() => {})),
      );
      lastSavedBookUpdatedAt.clear();
    }
    set({
      books: [],
      settings: structuredClone(INITIAL_SETTINGS),
      runs: [],
      assistantThreads: {},
      assistantFieldThreads: {},
      assistantFieldTarget: null,
      assistantStreamingThreadKey: null,
      activeBookId: null,
      pendingDiff: null,
      rippleDraft: null,
    });
    get().pushToast('已清空全部本地数据', 'info');
  },

  setAssistantOpen: (open) =>
    set((s) => ({
      assistantOpen: open,
      assistantFieldTarget: open ? s.assistantFieldTarget : null,
    })),
  toggleAssistant: () =>
    set((s) =>
      s.assistantOpen && s.assistantFieldTarget
        ? { assistantOpen: true, assistantFieldTarget: null }
        : { assistantOpen: !s.assistantOpen, assistantFieldTarget: null },
    ),
  openAssistantForField: ({ fieldKey, fieldLabel, currentText, onApply, draftPrompt }) => {
    const bookScope = get().activeBookId ?? '__global__';
    const normalizedKey = (fieldKey?.trim() || fieldLabel.trim()).replace(/\s+/g, '_');
    const threadKey = `field:${bookScope}:${normalizedKey}`;
    set((s) => ({
      assistantOpen: true,
      assistantIncludeContext: true,
      assistantFieldTarget: {
        threadKey,
        mode: 'field',
        fieldLabel,
        currentText,
        draftPrompt: draftPrompt?.trim() || '',
        onApply,
        allowActions: false,
        nonce: (s.assistantFieldTarget?.nonce ?? 0) + 1,
      },
    }));
  },
  openAssistantForBlueprintCheck: (bookId, focusChapterNumber, autoSend = true, customPrompt) => {
    const book = get().books.find((b) => b.id === bookId);
    if (!book) return;
    const threadKey = `field:${bookId}:blueprint_check`;
    const defaultPrompt =
      customPrompt?.trim() ||
      (focusChapterNumber
        ? `请对《${book.title}》全部章节蓝图执行一致性与视角越界检查（重点关注第 ${focusChapterNumber} 章），指出时间线矛盾、视角泄密风险以及缺失的可写要素，并给出具体改进建议。`
        : `请对《${book.title}》全部章节蓝图执行一致性与视角越界检查，指出时间线矛盾、视角泄密风险与改进建议。`);
    set((s) => ({
      assistantOpen: true,
      assistantIncludeContext: true,
      assistantFieldTarget: {
        threadKey,
        mode: 'blueprint-check',
        fieldLabel: '章节蓝图 AI 检查',
        currentText: '',
        draftPrompt: autoSend ? '' : defaultPrompt,
        allowActions: true,
        focusChapterNumber,
        nonce: (s.assistantFieldTarget?.nonce ?? 0) + 1,
      },
    }));
    if (autoSend) {
      void get().sendAssistantMessage(defaultPrompt);
    }
  },
  openAssistantForKnowledgeQa: (bookId, scopeChapter, autoSend = false, customPrompt) => {
    const book = get().books.find((b) => b.id === bookId);
    if (!book) return;
    const effectiveChapter = Math.max(1, scopeChapter ?? get().activeChapterNumber ?? 1);
    const threadKey = `field:${bookId}:knowledge_qa`;
    const promptText = customPrompt?.trim() || '';
    set((s) => ({
      assistantOpen: true,
      assistantIncludeContext: true,
      assistantFieldTarget: {
        threadKey,
        mode: 'knowledge-qa',
        fieldLabel: '知识库 AI 问答与梳理',
        currentText: '',
        draftPrompt: autoSend ? '' : promptText,
        allowActions: true,
        focusChapterNumber: effectiveChapter,
        nonce: (s.assistantFieldTarget?.nonce ?? 0) + 1,
      },
    }));
    if (autoSend && promptText) {
      void get().sendAssistantMessage(promptText);
    }
  },
  openAssistantForCharacterChat: (bookId, characterId, asOfChapter) => {
    const book = get().books.find((b) => b.id === bookId);
    const char = book?.characters.find((c) => c.id === characterId);
    if (!book || !char) return;
    const ch = Math.max(1, asOfChapter);
    const threadKey = `field:${bookId}:char_chat_${characterId}`;
    set((s) => ({
      assistantOpen: true,
      assistantIncludeContext: true,
      assistantFieldTarget: {
        threadKey,
        mode: 'character-chat',
        fieldLabel: `和 ${char.name} 聊聊（第 ${ch} 章）`,
        currentText: '',
        draftPrompt: '',
        allowActions: false,
        focusChapterNumber: ch,
        characterId,
        nonce: (s.assistantFieldTarget?.nonce ?? 0) + 1,
      },
    }));
  },
  openAssistantForRun: (runId) => {
    const run = get().runs.find((r) => r.id === runId);
    if (!run) return;
    set((s) => ({
      assistantOpen: true,
      runDrawerOpen: false,
      assistantFieldTarget: {
        threadKey: `run:${runId}`,
        mode: 'run-monitor',
        fieldLabel: run.title,
        currentText: '',
        draftPrompt: '',
        allowActions: false,
        runId,
        nonce: (s.assistantFieldTarget?.nonce ?? 0) + 1,
      },
    }));
  },
  clearAssistantFieldTarget: () => set({ assistantFieldTarget: null }),
  setAssistantIncludeContext: (include) => set({ assistantIncludeContext: include }),
  setAssistantAutoExecute: (auto) => set({ assistantAutoExecute: auto }),
  setAssistantModelId: (modelId) => set({ assistantModelId: modelId }),

  executeAssistantMessageActions: (threadKey, messageId) => {
    const stateBefore = get();
    const isFieldThread = threadKey.startsWith('field:');
    const thread = isFieldThread
      ? (stateBefore.assistantFieldThreads[threadKey] ?? [])
      : (stateBefore.assistantThreads[threadKey] ?? []);
    const targetMsg = thread.find((m) => m.id === messageId);
    if (!targetMsg?.actions?.length) return;

    const snapshotBefore: AssistantUndoEntry = {
      prevBooks: structuredClone(stateBefore.books),
      prevActiveBookId: stateBefore.activeBookId,
      prevActiveStage: stateBefore.activeStage,
      createdBookId: null,
    };

    const { updated, createdBookId } = runAssistantActions(targetMsg.actions, {
      getBooks: () => get().books,
      getActiveBookId: () => get().activeBookId,
      openBook: (bid, st) => get().openBook(bid, st),
      createBook: (input) => get().createBook(input),
      updateSetup: (bid, patch) => get().updateSetup(bid, patch),
      updateArchitecture: (bid, patch) => get().updateArchitecture(bid, patch),
      addCharacter: (bid, name, role) => get().addCharacter(bid, name, role),
      updateCharacter: (bid, cid, patch) => get().updateCharacter(bid, cid, patch),
      addThread: (bid, th) => get().addThread(bid, th),
      updateThread: (bid, tid, patch) => get().updateThread(bid, tid, patch),
      upsertStorySecret: (bid, sec) => get().upsertStorySecret(bid, sec),
      addBlueprint: (bid) => get().addBlueprint(bid),
      updateBlueprint: (bid, ch, patch) => get().updateBlueprint(bid, ch, patch),
      addKnowledgeDoc: (bid, title, content, role) =>
        get().addKnowledgeDoc(bid, title, content, role),
      addSteeringDirective: (bid, text) => get().addSteeringDirective(bid, text),
      startDraftGeneration: (bid, ch, modelId, note) =>
        get().startDraftGeneration(bid, ch, modelId ?? get().settings.defaultModelId, note ?? ''),
      startReviewGeneration: (bid, ch) => get().startReviewGeneration(bid, ch),
    });

    const hasUndoableMutation = updated.some(
      (a) =>
        a.status === 'done' &&
        a.type !== 'open_book' &&
        a.type !== 'start_draft' &&
        a.type !== 'start_review',
    );
    if (hasUndoableMutation) {
      snapshotBefore.createdBookId = createdBookId;
      assistantUndoSnapshots.set(messageId, snapshotBefore);
    }

    const doneCount = updated.filter((a) => a.status === 'done').length;
    const errCount = updated.filter((a) => a.status === 'error').length;

    set((s) => {
      if (isFieldThread) {
        const updatedThread = (s.assistantFieldThreads[threadKey] ?? []).map((m) =>
          m.id === messageId
            ? { ...m, actions: updated, canUndo: hasUndoableMutation }
            : m,
        );
        return {
          assistantFieldThreads: {
            ...s.assistantFieldThreads,
            [threadKey]: updatedThread,
          },
        };
      }
      const updatedThread = (s.assistantThreads[threadKey] ?? []).map((m) =>
        m.id === messageId
          ? { ...m, actions: updated, canUndo: hasUndoableMutation }
          : m,
      );
      const nextThreads: Record<string, AssistantMessage[]> = {
        ...s.assistantThreads,
        [threadKey]: updatedThread,
      };
      if (createdBookId && threadKey === '__global__' && !nextThreads[createdBookId]?.length) {
        const msgIdx = updatedThread.findIndex((m) => m.id === messageId);
        const turnSlice =
          msgIdx > 0 && updatedThread[msgIdx - 1]?.role === 'user'
            ? [updatedThread[msgIdx - 1], updatedThread[msgIdx]]
            : [updatedThread[msgIdx]];
        nextThreads[createdBookId] = turnSlice;
      }
      return { assistantThreads: nextThreads };
    });
    persistState(get);

    if (doneCount > 0 && errCount === 0) {
      get().pushToast(`AI 助手已自动执行 ${doneCount} 项操作`, 'success');
    } else if (doneCount > 0 && errCount > 0) {
      get().pushToast(`已执行 ${doneCount} 项，${errCount} 项未执行`, 'warn');
    } else if (errCount > 0) {
      get().pushToast(`操作未能执行，请查看对话卡片详情`, 'warn');
    }
  },

  undoAssistantMessageActions: async (threadKey, messageId) => {
    const snap = assistantUndoSnapshots.get(messageId);
    if (!snap) {
      get().pushToast('当前会话已刷新，无法撤销该历史操作', 'warn');
      return;
    }
    assistantUndoSnapshots.delete(messageId);

    if (isTauriRuntime()) {
      if (snap.createdBookId) {
        await backendClient.deleteBook(snap.createdBookId).catch(() => {});
        lastSavedBookUpdatedAt.delete(snap.createdBookId);
      }
      await Promise.all(
        snap.prevBooks.map((b) => backendClient.saveBook(b).catch(() => {})),
      );
      for (const b of snap.prevBooks) {
        lastSavedBookUpdatedAt.set(b.id, b.updatedAt);
      }
    }

    set((s) => {
      const mapRevert = (list: AssistantMessage[]) =>
        list.map((m) =>
          m.id === messageId
            ? {
                ...m,
                canUndo: false,
                actions: m.actions?.map((a) =>
                  a.status === 'done'
                    ? { ...a, status: 'reverted' as const, resultMessage: '已撤销' }
                    : a,
                ),
              }
            : m,
        );

      const nextThreads: Record<string, AssistantMessage[]> = {};
      for (const [k, list] of Object.entries(s.assistantThreads)) {
        if (snap.createdBookId && k === snap.createdBookId) continue;
        nextThreads[k] = mapRevert(list);
      }
      const nextFieldThreads: Record<string, AssistantMessage[]> = {};
      for (const [k, list] of Object.entries(s.assistantFieldThreads)) {
        nextFieldThreads[k] = mapRevert(list);
      }
      if (!threadKey.startsWith('field:') && !nextThreads[threadKey] && s.assistantThreads[threadKey]) {
        nextThreads[threadKey] = s.assistantThreads[threadKey];
      }
      return {
        books: snap.prevBooks,
        activeBookId: snap.prevActiveBookId,
        activeStage: snap.prevActiveStage,
        assistantThreads: nextThreads,
        assistantFieldThreads: nextFieldThreads,
      };
    });
    persistState(get);
    get().pushToast('已撤销 AI 助手刚刚执行的操作', 'info');
  },

  dismissAssistantMessageActions: (threadKey, messageId) => {
    const isFieldThread = threadKey.startsWith('field:');
    const patchList = (list: AssistantMessage[]) =>
      list.map((m) =>
        m.id === messageId && m.actions
          ? {
              ...m,
              actions: m.actions.map((a) =>
                a.status === 'pending' ? { ...a, status: 'skipped' as const } : a,
              ),
            }
          : m,
      );
    set((s) =>
      isFieldThread
        ? {
            assistantFieldThreads: {
              ...s.assistantFieldThreads,
              [threadKey]: patchList(s.assistantFieldThreads[threadKey] ?? []),
            },
          }
        : {
            assistantThreads: {
              ...s.assistantThreads,
              [threadKey]: patchList(s.assistantThreads[threadKey] ?? []),
            },
          },
    );
    if (!isFieldThread) persistState(get);
  },

  applyFieldCandidate: (threadKey, messageId, candidateId) => {
    const target = get().assistantFieldTarget;
    if (!target || !target.onApply || target.threadKey !== threadKey) {
      get().pushToast('请先打开对应栏位的微调面板再填入', 'warn');
      return;
    }
    const list = get().assistantFieldThreads[threadKey] ?? [];
    const msg = list.find((m) => m.id === messageId);
    const cand = msg?.fieldCandidates?.find((c) => c.id === candidateId);
    if (!cand || !cand.text.trim()) return;

    const prevText = target.currentText;
    target.onApply(cand.text);
    set((s) => ({
      assistantFieldTarget: s.assistantFieldTarget
        ? { ...s.assistantFieldTarget, currentText: cand.text }
        : null,
      assistantFieldThreads: {
        ...s.assistantFieldThreads,
        [threadKey]: (s.assistantFieldThreads[threadKey] ?? []).map((m) =>
          m.id === messageId && m.fieldCandidates
            ? {
                ...m,
                fieldCandidates: m.fieldCandidates.map((c) =>
                  c.id === candidateId
                    ? { ...c, applied: true, previousText: c.previousText ?? prevText }
                    : { ...c, applied: false },
                ),
              }
            : m,
        ),
      },
    }));
    get().pushToast(`已将「${cand.label}」填入「${target.fieldLabel}」`, 'success');
  },

  undoFieldCandidate: (threadKey, messageId, candidateId) => {
    const target = get().assistantFieldTarget;
    if (!target || !target.onApply || target.threadKey !== threadKey) return;
    const list = get().assistantFieldThreads[threadKey] ?? [];
    const msg = list.find((m) => m.id === messageId);
    const cand = msg?.fieldCandidates?.find((c) => c.id === candidateId);
    if (!cand || cand.previousText === undefined) return;

    const restored = cand.previousText;
    target.onApply(restored);
    set((s) => ({
      assistantFieldTarget: s.assistantFieldTarget
        ? { ...s.assistantFieldTarget, currentText: restored }
        : null,
      assistantFieldThreads: {
        ...s.assistantFieldThreads,
        [threadKey]: (s.assistantFieldThreads[threadKey] ?? []).map((m) =>
          m.id === messageId && m.fieldCandidates
            ? {
                ...m,
                fieldCandidates: m.fieldCandidates.map((c) =>
                  c.id === candidateId ? { ...c, applied: false } : c,
                ),
              }
            : m,
        ),
      },
    }));
    get().pushToast(`已撤销「${target.fieldLabel}」的填入`, 'info');
  },

  clearAssistantThread: (threadKey) => {
    const key = threadKey ?? get().assistantFieldTarget?.threadKey ?? get().activeBookId ?? '__global__';
    if (get().assistantStreamingThreadKey === key) {
      get().stopAssistantStream();
    }
    if (key.startsWith('field:')) {
      set((s) => {
        const next = { ...s.assistantFieldThreads };
        delete next[key];
        return { assistantFieldThreads: next };
      });
      return;
    }
    set((s) => {
      const next = { ...s.assistantThreads };
      delete next[key];
      return { assistantThreads: next };
    });
    persistState(get);
  },

  stopAssistantStream: () => {
    if (assistantActiveSessionId !== null) {
      assistantCancelledSessions.add(assistantActiveSessionId);
      assistantActiveSessionId = null;
    }
    if (assistantDeltaFlushRaf !== null) {
      window.cancelAnimationFrame(assistantDeltaFlushRaf);
      assistantDeltaFlushRaf = null;
    }
    if (assistantNativeRunId && isTauriRuntime()) {
      const runToCancel = assistantNativeRunId;
      assistantNativeRunId = null;
      void backendClient.cancelRun(runToCancel).catch(() => {});
    }
    if (assistantAbortController) {
      assistantAbortController.abort();
      assistantAbortController = null;
    }
    const finalizeStreaming = (map: Record<string, AssistantMessage[]>) => {
      let changed = false;
      const next: Record<string, AssistantMessage[]> = {};
      for (const [k, list] of Object.entries(map)) {
        const hasStreaming = list.some((m) => m.status === 'streaming');
        if (hasStreaming) {
          changed = true;
          next[k] = list.map((msg) =>
            msg.status === 'streaming'
              ? { ...msg, status: 'cancelled' as const, content: msg.content || '（已停止生成）' }
              : msg,
          );
        } else {
          next[k] = list;
        }
      }
      return { next, changed };
    };
    const mainRes = finalizeStreaming(get().assistantThreads);
    const fieldRes = finalizeStreaming(get().assistantFieldThreads);
    set({
      assistantStreamingThreadKey: null,
      assistantThreads: mainRes.changed ? mainRes.next : get().assistantThreads,
      assistantFieldThreads: fieldRes.changed ? fieldRes.next : get().assistantFieldThreads,
    });
    if (mainRes.changed) persistState(get);
  },

  addAssistantContextPin: (pin) =>
    set((s) => {
      const exists = s.assistantContextPins.some(
        (p) => p.kind === pin.kind && p.refId === pin.refId,
      );
      if (exists) return s;
      return {
        assistantContextPins: [...s.assistantContextPins.slice(-5), { ...pin, id: uid('pin') }],
      };
    }),

  removeAssistantContextPin: (pinId) =>
    set((s) => ({
      assistantContextPins: s.assistantContextPins.filter((p) => p.id !== pinId),
    })),

  clearAssistantContextPins: () => set({ assistantContextPins: [] }),

  submitAssistantChoice: async (threadKey, messageId, selectedOptionIds, otherText) => {
    const state = get();
    if (state.assistantStreamingThreadKey) {
      state.pushToast('AI 助手正在回复中，请先等待完成或点击「停止」', 'info');
      return;
    }
    const isFieldThread = threadKey.startsWith('field:');
    const thread = isFieldThread
      ? (state.assistantFieldThreads[threadKey] ?? [])
      : (state.assistantThreads[threadKey] ?? []);
    const targetMsg = thread.find((m) => m.id === messageId);
    if (!targetMsg?.choices) return;

    const { replyText, selectedLabels, trimmedOther } = formatChoiceSubmission(
      targetMsg.choices,
      selectedOptionIds,
      otherText,
    );
    if (!replyText) return;

    const submittedAt = new Date().toISOString();
    const patchMsg = (list: AssistantMessage[]) =>
      list.map((m) =>
        m.id === messageId && m.choices
          ? {
              ...m,
              choices: {
                ...m.choices,
                submittedLabels: selectedLabels,
                submittedOtherText: trimmedOther || undefined,
                submittedAt,
              },
            }
          : m,
      );

    if (isFieldThread) {
      set((s) => ({
        assistantFieldThreads: {
          ...s.assistantFieldThreads,
          [threadKey]: patchMsg(s.assistantFieldThreads[threadKey] ?? []),
        },
      }));
    } else {
      set((s) => ({
        assistantThreads: {
          ...s.assistantThreads,
          [threadKey]: patchMsg(s.assistantThreads[threadKey] ?? []),
        },
      }));
      persistState(get);
    }

    await get().sendAssistantMessage(replyText);
  },

  sendAssistantMessage: async (rawPrompt) => {
    const prompt = rawPrompt.trim();
    if (!prompt) return;
    if (get().assistantStreamingThreadKey) {
      get().pushToast('AI 助手正在回复中，请先等待完成或点击「停止」中断', 'info');
      return;
    }

    const state = get();
    const fieldTarget = state.assistantFieldTarget;
    const isFieldMode = Boolean(fieldTarget);
    const threadKey = fieldTarget ? fieldTarget.threadKey : (state.activeBookId ?? '__global__');
    const activeBook = state.books.find((b) => b.id === state.activeBookId);
    const pinnedForTurn = !isFieldMode && activeBook ? [...state.assistantContextPins] : [];
    const chosenModel = resolveModelForStage(
      state.settings,
      undefined,
      state.assistantModelId || undefined,
    );

    const mySessionId = ++assistantSessionSeq;
    assistantActiveSessionId = mySessionId;
    assistantCancelledSessions.delete(mySessionId);

    const now = new Date().toISOString();
    const userMsg: AssistantMessage = {
      id: uid('amsg'),
      role: 'user',
      content: prompt,
      createdAt: now,
      status: 'done',
      contextPins: pinnedForTurn.length > 0 ? pinnedForTurn : undefined,
    };
    const assistantMsgId = uid('amsg');
    const placeholderMsg: AssistantMessage = {
      id: assistantMsgId,
      role: 'assistant',
      content: '',
      createdAt: now,
      modelName: chosenModel?.name ?? 'Mock 助手',
      status: 'streaming',
    };

    const prevThread = isFieldMode
      ? (state.assistantFieldThreads[threadKey] ?? [])
      : (state.assistantThreads[threadKey] ?? []);
    const historyForLlm = prevThread
      .filter((m) => m.status !== 'error' && m.status !== 'streaming' && m.content.trim())
      .slice(-12)
      .map((m) => {
        const raw = m.role === 'assistant' ? stripThinkTags(m.content, false) : m.content;
        const clipped = raw.length > 2600 ? `${raw.slice(0, 2600)}…` : raw;
        return {
          role: m.role as 'user' | 'assistant',
          content: clipped,
        };
      })
      .filter((m) => m.content.trim().length > 0);

    // 立即进入流式状态，确保「停止」按钮零延迟出现
    if (isFieldMode) {
      set((s) => ({
        assistantOpen: true,
        assistantStreamingThreadKey: threadKey,
        assistantFieldThreads: {
          ...s.assistantFieldThreads,
          [threadKey]: [...(s.assistantFieldThreads[threadKey] ?? []), userMsg, placeholderMsg],
        },
      }));
    } else {
      set((s) => ({
        assistantOpen: true,
        assistantStreamingThreadKey: threadKey,
        assistantContextPins: [],
        assistantThreads: {
          ...s.assistantThreads,
          [threadKey]: [...(s.assistantThreads[threadKey] ?? []), userMsg, placeholderMsg],
        },
      }));
    }

    const updateAssistantMsg = (patch: Partial<AssistantMessage>) => {
      if (isFieldMode) {
        set((s) => ({
          assistantFieldThreads: {
            ...s.assistantFieldThreads,
            [threadKey]: (s.assistantFieldThreads[threadKey] ?? []).map((m) =>
              m.id === assistantMsgId ? { ...m, ...patch } : m,
            ),
          },
        }));
      } else {
        set((s) => ({
          assistantThreads: {
            ...s.assistantThreads,
            [threadKey]: (s.assistantThreads[threadKey] ?? []).map((m) =>
              m.id === assistantMsgId ? { ...m, ...patch } : m,
            ),
          },
        }));
      }
    };

    const releaseSessionLock = () => {
      if (assistantActiveSessionId === mySessionId) {
        assistantActiveSessionId = null;
        assistantNativeRunId = null;
        if (get().assistantStreamingThreadKey === threadKey) {
          set({ assistantStreamingThreadKey: null });
        }
      }
    };

    let desktopModel: ModelConfig | null = null;
    if (isTauriRuntime()) {
      desktopModel = await ensureModelReadyInDesktop(
        chosenModel,
        get().pushToast,
        () => set({ settingsOpen: true, settingsTab: 'models' }),
      );
      if (!desktopModel || assistantCancelledSessions.has(mySessionId)) {
        updateAssistantMsg({
          status: 'cancelled',
          content: assistantCancelledSessions.has(mySessionId)
            ? '（已停止生成）'
            : '（未配置可用模型密钥，请先在设置中配置模型）',
        });
        releaseSessionLock();
        return;
      }
      updateAssistantMsg({ modelName: desktopModel.name });
    }

    const systemPrompt =
      fieldTarget && fieldTarget.mode === 'character-chat' && activeBook && fieldTarget.characterId
        ? buildCharacterChatSystemPrompt(
            activeBook,
            fieldTarget.characterId,
            fieldTarget.focusChapterNumber ?? state.activeChapterNumber,
          )
        : fieldTarget && fieldTarget.mode === 'blueprint-check' && activeBook
        ? buildBlueprintCheckAssistantSystemPrompt(
            activeBook,
            fieldTarget.focusChapterNumber ?? state.activeChapterNumber,
            state.settings,
          )
        : fieldTarget && fieldTarget.mode === 'knowledge-qa' && activeBook
          ? buildKnowledgeQaAssistantSystemPrompt(
              activeBook,
              fieldTarget.focusChapterNumber ?? state.activeChapterNumber,
              state.settings,
            )
          : fieldTarget
            ? buildFieldAssistantSystemPrompt(
                activeBook,
                fieldTarget,
                state.activeChapterNumber,
                state.settings.promptTemplates,
              )
            : buildAssistantSystemPrompt(
                state.books,
                activeBook,
                state.activeStage,
                state.activeChapterNumber,
                state.assistantIncludeContext,
                state.settings.promptTemplates,
                pinnedForTurn,
              );

    const actionsEnabledForTurn = !isFieldMode || Boolean(fieldTarget?.allowActions);
    const isPureFieldMode = Boolean(fieldTarget && fieldTarget.mode === 'field');

    if (isTauriRuntime() && desktopModel) {
      let accumulated = '';
      let finishedStatus: AssistantMessage['status'] = 'done';
      let errorMessage: string | undefined;
      let myNativeRunId: string | null = null;
      const collectedTraces: AssistantToolTrace[] = [];

      const turnMessages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
        { role: 'system', content: systemPrompt },
        ...historyForLlm,
        { role: 'user', content: prompt },
      ];

      const desktopKnowledgeSearcher: KnowledgeLaneSearcher = async (bookArg, q, scopeCh) => {
        try {
          const retrievalCfg = resolveRetrievalModelsPayload(get().settings);
          const res =
            retrievalCfg.embeddingModel || retrievalCfg.rerankModel
              ? await backendClient.searchKnowledgeHybrid({
                  bookId: bookArg.id,
                  query: q,
                  currentChapter: scopeCh,
                  includeFinalizedLane: true,
                  embeddingModel: retrievalCfg.embeddingModel,
                  rerankModel: retrievalCfg.rerankModel,
                  proxy: retrievalCfg.proxy,
                })
              : await backendClient.searchKnowledgeLanes(bookArg.id, q, scopeCh, true);
          if (res) {
            return [
              ...res.authorMaterial.map((h) => ({
                docTitle: h.docTitle,
                materialRole: 'author-material' as const,
                snippet: h.snippet,
              })),
              ...res.finalizedChapter.map((h) => ({
                docTitle: h.docTitle,
                materialRole: 'finalized-chapter' as const,
                sourceChapter: h.sourceChapter,
                snippet: h.snippet,
              })),
            ];
          }
        } catch {
          // fallback to local search inside executeAgentReadTools if needed
        }
        return [];
      };

      const scheduleDeltaFlush = () => {
        if (assistantDeltaFlushRaf !== null) return;
        assistantDeltaFlushRaf = window.requestAnimationFrame(() => {
          assistantDeltaFlushRaf = null;
          if (assistantCancelledSessions.has(mySessionId)) return;
          updateAssistantMsg({
            content: accumulated,
            status: 'streaming',
            toolTraces: collectedTraces.length > 0 ? [...collectedTraces] : undefined,
          });
        });
      };

      const cancelDeltaFlush = () => {
        if (assistantDeltaFlushRaf !== null) {
          window.cancelAnimationFrame(assistantDeltaFlushRaf);
          assistantDeltaFlushRaf = null;
        }
      };

      const maxReadRounds = !isPureFieldMode && activeBook ? 2 : 0;

      for (let round = 0; round <= maxReadRounds; round += 1) {
        accumulated = '';
        finishedStatus = 'done';
        errorMessage = undefined;
        myNativeRunId = null;

        try {
          await backendClient.startLlmStreamRun({
            bookId: state.activeBookId ?? '__assistant__',
            chapterNumber: activeBook ? state.activeChapterNumber : undefined,
            title: fieldTarget ? `字段微调 · ${fieldTarget.fieldLabel}` : 'AI 助手对话',
            model: {
              id: desktopModel.id,
              name: desktopModel.name,
              protocol: desktopModel.protocol,
              baseUrl: desktopModel.baseUrl,
              modelName: desktopModel.modelName,
              contextWindow: desktopModel.contextWindow,
              isLocal: desktopModel.isLocal,
            },
            proxy: state.settings.proxy,
            messages: turnMessages,
            onEvent: (event) => {
              if (event.kind === 'started') {
                myNativeRunId = event.run_id;
                if (assistantCancelledSessions.has(mySessionId)) {
                  void backendClient.cancelRun(event.run_id).catch(() => {});
                  return;
                }
                if (assistantActiveSessionId === mySessionId) {
                  assistantNativeRunId = event.run_id;
                }
                return;
              }
              if (assistantCancelledSessions.has(mySessionId)) {
                return;
              }
              if (event.kind === 'delta' && event.delta) {
                accumulated += event.delta;
                scheduleDeltaFlush();
                return;
              }
              if (event.kind === 'completed') {
                cancelDeltaFlush();
                accumulated = event.text ?? accumulated;
                finishedStatus = 'done';
                return;
              }
              if (event.kind === 'cancelled') {
                cancelDeltaFlush();
                accumulated = event.recovery_candidate ?? accumulated;
                finishedStatus = 'cancelled';
                return;
              }
              if (event.kind === 'failed') {
                cancelDeltaFlush();
                accumulated = event.recovery_candidate ?? accumulated;
                finishedStatus = 'error';
                errorMessage = translateErrorCode(
                  get().settings.locale,
                  event.error_code ?? 'INTERNAL_ERROR',
                );
              }
            },
          });
        } catch (err) {
          cancelDeltaFlush();
          const { code, detail } = extractBackendError(err);
          if (code === 'LLM_CANCELLED' || assistantCancelledSessions.has(mySessionId)) {
            finishedStatus = 'cancelled';
          } else {
            if (code === 'LLM_CONTEXT_TOO_LONG' && desktopModel) {
              get().learnModelContextWindow(desktopModel.id, detail);
            }
            finishedStatus = 'error';
            const baseMsg = translateErrorCode(get().settings.locale, code);
            errorMessage = detail ? `${baseMsg}：${detail}` : baseMsg;
          }
        } finally {
          cancelDeltaFlush();
          if (myNativeRunId && assistantNativeRunId === myNativeRunId) {
            assistantNativeRunId = null;
          }
        }

        if (assistantCancelledSessions.has(mySessionId)) {
          assistantCancelledSessions.delete(mySessionId);
          releaseSessionLock();
          return;
        }

        if (finishedStatus !== 'done' || round >= maxReadRounds || !activeBook) {
          break;
        }

        const visibleStep = stripThinkTags(accumulated, false);
        const parsedRead = splitAssistantReadBlock(visibleStep, false);
        if (parsedRead.calls.length === 0) {
          break;
        }

        const freshBook = get().books.find((b) => b.id === activeBook.id) ?? activeBook;
        const { traces, observationText } = await executeAgentReadTools(
          parsedRead.calls,
          freshBook,
          get().activeChapterNumber,
          desktopKnowledgeSearcher,
        );
        collectedTraces.push(...traces);
        updateAssistantMsg({
          content: '',
          status: 'streaming',
          toolTraces: [...collectedTraces],
        });
        turnMessages.push(
          { role: 'assistant', content: visibleStep },
          { role: 'user', content: observationText },
        );
      }

      const visibleOnly = stripThinkTags(accumulated, false);
      const readStrippedVisible = splitAssistantReadBlock(visibleOnly, false).displayText;
      const actionParsedVisible = actionsEnabledForTurn
        ? splitAssistantActionBlock(readStrippedVisible)
        : { displayText: readStrippedVisible, actions: [] as AssistantActionItem[], pendingActionBlock: false };
      const parsedActions = actionParsedVisible.actions;
      const choiceParsedVisible = !isPureFieldMode
        ? splitAssistantChoiceBlock(actionParsedVisible.displayText, false)
        : { displayText: actionParsedVisible.displayText, choicePrompt: null, pendingChoiceBlock: false };
      const parsedField = isPureFieldMode
        ? splitFieldCandidateBlocks(readStrippedVisible, false)
        : null;

      let strippedRaw = splitAssistantReadBlock(accumulated, false).displayText;
      if (actionsEnabledForTurn) {
        strippedRaw = splitAssistantActionBlock(strippedRaw).displayText;
      }
      if (!isPureFieldMode) {
        strippedRaw = splitAssistantChoiceBlock(strippedRaw, false).displayText;
      } else {
        strippedRaw = splitFieldCandidateBlocks(strippedRaw, false).displayText;
      }

      let finalCandidates: FieldCandidateItem[] | undefined =
        parsedField && parsedField.candidates.length > 0 ? parsedField.candidates : undefined;

      // 若作者明确要求采用某版且模型返回 apply: true，直接精准写入栏位并保留撤销快照
      let autoAppliedLabel: string | null = null;
      if (
        isPureFieldMode &&
        finishedStatus === 'done' &&
        finalCandidates &&
        fieldTarget?.onApply
      ) {
        const autoCand = finalCandidates.find((c) => c.autoApply);
        if (autoCand) {
          const prevText = get().assistantFieldTarget?.currentText ?? fieldTarget.currentText;
          fieldTarget.onApply(autoCand.text);
          autoAppliedLabel = autoCand.label;
          finalCandidates = finalCandidates.map((c) =>
            c.id === autoCand.id ? { ...c, applied: true, previousText: prevText } : c,
          );
          if (get().assistantFieldTarget?.threadKey === threadKey) {
            set((s) => ({
              assistantFieldTarget: s.assistantFieldTarget
                ? { ...s.assistantFieldTarget, currentText: autoCand.text }
                : null,
            }));
          }
        }
      }

      const finalContent =
        strippedRaw ||
        (finalCandidates && finalCandidates.length > 0
          ? autoAppliedLabel
            ? `已为你将「${autoAppliedLabel}」自动填入「${fieldTarget?.fieldLabel}」：`
            : `已为你准备好 ${finalCandidates.length} 版可直接填入「${fieldTarget?.fieldLabel}」的候选成稿：`
          : parsedActions.length > 0
            ? '已为你整理好以下工作台操作：'
            : choiceParsedVisible.choicePrompt
              ? '请从下方建议选项中拍板，或填写你的其它想法：'
              : finishedStatus === 'cancelled'
                ? '（已停止生成）'
                : '');

      updateAssistantMsg({
        content: finalContent,
        status: finishedStatus,
        errorMessage,
        actions: parsedActions.length > 0 ? parsedActions : undefined,
        fieldCandidates: finalCandidates,
        choices: choiceParsedVisible.choicePrompt ?? undefined,
        toolTraces: collectedTraces.length > 0 ? collectedTraces : undefined,
      });
      releaseSessionLock();
      if (!isFieldMode) persistState(get);

      if (autoAppliedLabel && fieldTarget) {
        get().pushToast(
          `已自动将「${autoAppliedLabel}」填入「${fieldTarget.fieldLabel}」（支持一键撤销）`,
          'success',
        );
      }

      if (
        actionsEnabledForTurn &&
        finishedStatus === 'done' &&
        parsedActions.length > 0 &&
        get().assistantAutoExecute
      ) {
        get().executeAssistantMessageActions(threadKey, assistantMsgId);
      }
      return;
    }

    // 纯浏览器预览模式回退：模拟流式回复（字段模式与蓝图检查模式均保持独立上下文）
    const controller = new AbortController();
    assistantAbortController = controller;
    const contextHint = activeBook && state.assistantIncludeContext
      ? `（已参考《${activeBook.title}》第 ${state.activeChapterNumber} 章上下文，遵守防剧透边界）`
      : '（通用创作顾问模式）';
    const wantsCreate = !isFieldMode && /创建|新建/.test(prompt) && /书|小说|作品/.test(prompt);
    const titleMatch = prompt.match(/《([^》]+)》/);
    const reply =
      fieldTarget?.mode === 'character-chat' && activeBook && fieldTarget.characterId
        ? (() => {
            const c = activeBook.characters.find((x) => x.id === fieldTarget.characterId);
            const ch = fieldTarget.focusChapterNumber ?? state.activeChapterNumber;
            return `（以「${c?.name ?? '角色'}」第 ${ch} 章视角回复）\n\n“你问我怎么看「${prompt.slice(0, 36)}」？眼下我能确认的只有自己亲眼见过的那些事。至于背后还有谁在布局——我不会凭空乱猜，先把眼前这关过了再说。”\n\n*如需让后续章节保持这种说话口吻，可点击下方按钮沉淀为长期写作叮嘱。*`;
          })()
        : fieldTarget?.mode === 'blueprint-check'
        ? [
            `### 《${activeBook?.title ?? '当前作品'}》蓝图一致性与视角检查报告`,
            '',
            `1. **视角越界检查（epistemic_leak）**：当前未检测到未在 \`knownBy\` 名单内的角色提前知晓受保护秘密。`,
            `2. **可写性核查**：若当前章的「主角小目标」「核心冲突」「关键转折」或「章末悬念钩子」仍为空，建议在起草前先补全，避免 AI 起草缺少明确抓手。`,
            `3. **下一步建议**：你可以直接回复「按本书设定帮我补全并写入第 ${fieldTarget.focusChapterNumber ?? 1} 章蓝图」，我会在此独立会话中为你生成并一键写入蓝图。`,
          ].join('\n')
        : fieldTarget?.mode === 'knowledge-qa'
          ? [
              `### 《${activeBook?.title ?? '当前作品'}》知识库分析（独立上下文）`,
              '',
              `当前创作资料道共 **${activeBook?.knowledge.filter((d) => d.materialRole === 'author-material').length ?? 0}** 篇（拆书参考已硬隔离）。`,
              '你可以直接让我核查设定冲突、定位某项器物/势力规则，或者让我整理一份新设定并一键写入知识库。',
            ].join('\n')
          : fieldTarget
          ? [
              `已结合《${activeBook?.title ?? '当前作品'}》的题材与基调，为「${fieldTarget.fieldLabel}」拟定 2 版候选成稿，点击下方卡片按钮即可直接填入：`,
              '```inkwell-field',
              JSON.stringify(
                {
                  label: '方案一（完整递进版）',
                  text: '在旧秩序崩塌的前夜，他独自守着最后一柄古剑，在人情与古道之间做出不可逆的抉择，逐步揭开被刻意掩埋的宗门旧案。',
                },
                null,
                2,
              ),
              '```',
              '```inkwell-field',
              JSON.stringify(
                {
                  label: '方案二（凝练短版）',
                  text: '以孤剑对抗时代洪流，宁负千钧代价也不让古道绝响。',
                },
                null,
                2,
              ),
              '```',
            ].join('\n')
          : wantsCreate
        ? [
            `好的，我来为你创建新作品并写好一句话梗概${contextHint}。`,
            '```inkwell-action',
            JSON.stringify(
              {
                actions: [
                  {
                    type: 'create_book',
                    title: titleMatch?.[1] || '雾城钟声',
                    genre: '悬疑',
                    logline: '一座每逢大雾就会多出一声钟响的港口老城里，修表匠在失踪父亲的遗物中发现一张提前七天记录潮汐的航海图。',
                    targetChapters: 20,
                    wordsPerChapter: 3000,
                  },
                ],
              },
              null,
              2,
            ),
            '```',
          ].join('\n')
        : [
            `收到你的问题：「${prompt}」${contextHint}\n`,
            '这里提供 3 个可直接推进的思路：',
            '1. **冲突聚焦**：明确本章场景里主角想要什么、眼前最大的阻力是什么，把抽象矛盾落到具体物件或对话试探上。',
            '2. **信息差控制**：先核对在场角色各自的已知情报，确保未入知情名单的角色不会提前说破伏笔。',
            '3. **章末留钩**：结尾留一个可验证的异常细节或未完成选择，自然牵引下一章。',
            '\n*当前为浏览器 Mock 预览；在桌面端配置模型后将实时流式调用真实 AI 模型。*',
            '```inkwell-choices',
            JSON.stringify(
              {
                question: '你想优先往哪个方向继续推进？',
                multiSelect: false,
                allowOther: true,
                otherPlaceholder: '或直接输入你自己的剧情构思/具体要求…',
                options: [
                  {
                    label: '细化本章冲突与转折',
                    description: '把核心阻碍落到具体物件与对话试探上',
                    recommended: true,
                  },
                  {
                    label: '核查角色知情边界与伏笔',
                    description: '检查在场角色谁知情、谁盲区，防止提前剧透',
                  },
                  {
                    label: '设计 3 个章末悬念钩子',
                    description: '给出强反转、心理暗涌、器物异象三版结尾',
                  },
                ],
              },
              null,
              2,
            ),
            '```',
          ].join('\n');

    let acc = '';
    try {
      for (const ch of reply) {
        if (controller.signal.aborted) {
          const partial = isFieldMode
            ? { displayText: acc }
            : splitAssistantChoiceBlock(splitAssistantActionBlock(acc).displayText, false);
          updateAssistantMsg({ content: partial.displayText || '（已停止生成）', status: 'cancelled' });
          set({ assistantStreamingThreadKey: null });
          if (!isFieldMode) persistState(get);
          return;
        }
        acc += ch;
        updateAssistantMsg({ content: acc, status: 'streaming' });
        await new Promise((r) => setTimeout(r, 10));
      }
      const parsedActionsObj = actionsEnabledForTurn
        ? splitAssistantActionBlock(acc)
        : { displayText: acc, actions: [] as AssistantActionItem[] };
      const parsedChoicesObj = !isPureFieldMode
        ? splitAssistantChoiceBlock(parsedActionsObj.displayText, false)
        : { displayText: parsedActionsObj.displayText, choicePrompt: null };
      const parsedField = isPureFieldMode ? splitFieldCandidateBlocks(acc, false) : null;
      const finalDisplay = isPureFieldMode
        ? parsedField?.displayText || `已为你生成候选成稿：`
        : parsedChoicesObj.displayText || '已整理可执行操作：';
      updateAssistantMsg({
        content: finalDisplay,
        status: 'done',
        actions: parsedActionsObj.actions.length > 0 ? parsedActionsObj.actions : undefined,
        choices: parsedChoicesObj.choicePrompt ?? undefined,
        fieldCandidates:
          parsedField && parsedField.candidates.length > 0 ? parsedField.candidates : undefined,
      });
      set({ assistantStreamingThreadKey: null });
      if (!isFieldMode) persistState(get);
      if (actionsEnabledForTurn && parsedActionsObj.actions.length > 0 && get().assistantAutoExecute) {
        get().executeAssistantMessageActions(threadKey, assistantMsgId);
      }
    } finally {
      assistantAbortController = null;
      releaseSessionLock();
    }
  },
}));

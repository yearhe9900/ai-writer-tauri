export type ThemeMode = 'light' | 'dark';
export type UiLocale = 'zh-CN' | 'en-US' | 'ja-JP';
export type EditorWidthMode = 'narrow' | 'standard' | 'wide';

export interface AppLockSettings {
  enabled: boolean;
  passcode: string; // Mock 阶段明文演示，接入 Rust 后改存 Argon2id 哈希
  hint: string;
}

export interface WebDavConfig {
  enabled: boolean;
  url: string;
  username: string;
  passwordMasked: string;
  remoteDir: string;
  lastBackupAt?: string;
  lastStatus?: 'ok' | 'error';
  lastMessage?: string;
}

export type WorkspaceStage =
  | 'setup'
  | 'architecture'
  | 'characters'
  | 'threads'
  | 'blueprints'
  | 'plot-tree'
  | 'chapters'
  | 'knowledge';

export type ChapterStatus = 'planned' | 'draft' | 'reopened' | 'finalized';

export type ThreadKind = 'main' | 'subplot' | 'foreshadow';
export type ThreadStatus = 'seeded' | 'active' | 'resolved';
export type ThreadScheduleKind = 'now' | 'later';

export type SuggestionStatus = 'pending' | 'accepted' | 'dismissed';

export type LlmProtocol =
  | 'openai-compatible'
  | 'openai-responses'
  | 'anthropic'
  | 'gemini'
  | 'ollama'
  | 'local-cli';

export interface DetectedLocalCli {
  id: string;
  name: string;
  preset: ModelConfig['providerPreset'];
  binaryPath: string;
  version: string;
  defaultModel: string;
  supportsModelList: boolean;
}

export type MaterialRole = 'author-material' | 'finalized-chapter' | 'reference';

export type CoverKind = 'default' | 'paper-ink' | 'image';
export type CoverLayout = 'thread-label' | 'belly-band' | 'framed-emblem';

export interface BookCoverConfig {
  kind: CoverKind;
  palette: 'slate' | 'terracotta' | 'forest' | 'ochre' | 'ink';
  layout: CoverLayout;
  badgeText: string;
  bandText: string;
  imageDataUrl?: string;
  overlayTitle?: boolean;
}

export interface SteeringDirective {
  id: string;
  text: string;
  enabled: boolean;
  createdAt: string;
}

export interface BookSetup {
  genre: string;
  audience: string;
  writingLanguage: 'zh' | 'en';
  targetChapters: number;
  wordsPerChapter: number;
  logline: string;
  styleNotes: string;
  mustAppearRules: string; // 支持 【第N章必现】要求
  antiAiRuleIds?: string[]; // 启用的去 AI 味表达规则 ID
  steeringDirectives?: SteeringDirective[]; // 持久化长期写作叮嘱
}

export interface FactLedgerEntry {
  id: string;
  chapterNumber: number;
  category: 'completed' | 'revealed' | 'state_changed';
  text: string;
  source: 'author' | 'derived';
  confirmed: boolean;
  createdAt: string;
}

export interface KeyItemEntry {
  id: string;
  name: string;
  kind: 'item' | 'clue' | 'credential' | 'secret_card';
  holderCharacterId?: string;
  holderName?: string;
  status: 'held' | 'hidden' | 'transferred' | 'lost' | 'consumed';
  summary: string;
  introducedChapter: number;
  lastUpdatedChapter: number;
  knownByCharacterIds?: string[];
}

export interface LlmUsageRecord {
  id: string;
  bookId: string;
  chapterNumber?: number;
  stage: string;
  modelName: string;
  protocol: string;
  inputTokens?: number | null;
  outputTokens?: number | null;
  totalTokens?: number | null;
  cachedInputTokens?: number | null;
  ttftMs?: number | null;
  durationMs: number;
  status: string;
  createdAt: string;
}

export interface LlmUsageSummary {
  totalCalls: number;
  successCalls: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCachedTokens: number;
  reportedUsageCalls: number;
  reportedCacheCalls: number;
  avgTtftMs: number | null;
  records: LlmUsageRecord[];
}

export interface StorySecret {
  id: string;
  title: string;
  fact: string;
  visibility: 'restricted' | 'public';
  revealChapter: number; // 计划揭晓章（规划提醒，不自动授予角色知情权）
  readerRevealedChapter?: number; // 读者已知章（不自动授予角色知情权）
  publiclyKnownFromChapter?: number; // 全员公开生效章
  knownBy: Record<string, number>; // characterId -> 起始知情章号
}

export interface ArchitectureSuggestion {
  id: string;
  section: 'premise' | 'worldview' | 'outline' | 'character';
  title: string;
  reason: string;
  proposedText: string;
  sourceChapter?: number;
  status: SuggestionStatus;
}

export interface BookArchitecture {
  premise: string;
  premiseConfirmed: boolean;
  worldview: string;
  worldviewConfirmed: boolean;
  outline: string;
  outlineConfirmed: boolean;
  suggestions: ArchitectureSuggestion[];
}

export interface TimelineEntry {
  id: string;
  effectiveChapter: number;
  location: string;
  physicalState: string;
  mentalState: string;
  summary: string;
  source: 'author' | 'derived';
  sourceQuote?: string;
}

export interface CharacterRelation {
  id: string;
  targetId: string;
  targetName: string;
  label: string;
  effectiveChapter: number;
  source: 'author' | 'derived';
  note?: string;
}

export interface CharacterProposal {
  id: string;
  characterId: string;
  characterName: string;
  sourceChapter: number;
  field: 'physicalState' | 'mentalState' | 'location' | 'relation';
  currentValue: string;
  proposedValue: string;
  reason: string;
  isDeathConflict?: boolean;
  status: 'pending' | 'accepted' | 'kept' | 'deferred';
}

export interface CharacterProfile {
  id: string;
  name: string;
  role: '主角' | '核心配角' | '反派' | '功能角色';
  aliases: string[];
  summary: string;
  traits: string;
  background: string;
  alive: boolean;
  deathChapter?: number;
  deathReason?: string;
  timeline: TimelineEntry[];
  relations: CharacterRelation[];
}

export interface PlotThread {
  id: string;
  title: string;
  kind: ThreadKind;
  description: string;
  authorIntent?: string; // 导演视角意图，远期线索写稿时剥离
  scheduleKind: ThreadScheduleKind;
  seededChapter: number;
  dueChapter: number;
  status: ThreadStatus;
  resolvedChapter?: number;
  pendingConfirmChapter?: number;
  evidence?: Array<{ chapterNumber: number; text: string }>;
  notes?: string;
}

export interface BlueprintWarning {
  id: string;
  category?: 'continuity' | 'death' | 'relation' | 'epistemic_leak';
  message: string;
  basis: string;
  dismissed?: 'chapter' | 'book';
}

export interface BlueprintSuggestion {
  id: string;
  chapterNumber: number;
  sourceFinalChapter: number;
  field: 'purpose' | 'conflict' | 'turningPoint' | 'hook' | 'notes';
  oldText: string;
  newText: string;
  reason: string;
  status: 'pending' | 'accepted' | 'dismissed';
}

export interface ChapterBlueprint {
  chapterNumber: number;
  title: string;
  goal: string;
  conflict: string;
  turningPoint: string;
  hook: string;
  startState?: string;
  endState?: string;
  inheritedHook?: string; // 承接上章遗留钩子
  readerPayoff?: string; // 本章给读者的可见回报（情绪/信息/爽点）
  mustAvoid?: string;
  povCharacterId?: string;
  characterIds: string[];
  notes: string;
  locked?: boolean;
  warnings: BlueprintWarning[];
  aiCheckResult?: string;
  aiCheckCategory?: 'ok' | 'continuity' | 'epistemic_leak';
}

export interface ReviewIssue {
  id: string;
  severity: 'high' | 'medium' | 'low';
  category: string;
  summary: string;
  suggestion: string;
  quote?: string;
  selected: boolean;
  source: 'ai' | 'author';
  authorReopened?: boolean;
  resolved?: boolean;
  recheckStatus?: 'fixed' | 'unfixed' | 'uncertain';
  recheckNote?: string;
  previousChapterSource?: number;
}

export interface AnnotationItem {
  id: string;
  quote: string;
  comment: string;
  proposedText?: string;
  createdAt: string;
  status: 'open' | 'applied';
}

export interface ChapterVersion {
  id: string;
  label: string;
  kind: 'draft' | 'finalized' | 'replaced-final' | 'revision' | 'annotation-batch';
  content: string;
  wordCount: number;
  createdAt: string;
}

export interface PostFinalizeStep {
  key: 'knowledge' | 'summary' | 'character_states' | 'state_check';
  label: string;
  status: 'pending' | 'running' | 'done' | 'failed';
  detail?: string;
}

export interface ChapterRecord {
  id: string;
  chapterNumber: number;
  title: string;
  status: ChapterStatus;
  content: string;
  summary: string;
  beatSheet?: string; // 写前细纲（审稿时不视为已发生事实）
  updatedAt: string;
  finalizedAt?: string;
  reopenedFromVersionId?: string;
  reviewedContentSnapshot?: string; // 用于检测审后正文漂移 (B !== A)
  postFinalizeSteps?: PostFinalizeStep[];
  reviews: ReviewIssue[];
  annotations: AnnotationItem[];
  versions: ChapterVersion[];
}

export interface TrashChapterItem {
  id: string;
  chapterNumber: number;
  title: string;
  wordCount: number;
  versionCount: number;
  deletedAt: string;
  snapshot: ChapterRecord;
}

export interface KnowledgeDoc {
  id: string;
  title: string;
  sourceType: 'reference' | 'chapter-final';
  materialRole: MaterialRole;
  sourceChapter?: number;
  content: string;
  chunks: string[];
  updatedAt: string;
}

export interface ReferenceArchive {
  id: string;
  sourceTitle: string;
  intent: 'style-only' | 'breakdown';
  createdAt: string;
  sampledChapters: string[];
  styleSummary: string;
  leakedTerms: string[];
  inferredGenre?: string;
  inferredWorldview?: string;
  inferredCast?: Array<{ name: string; role: string; note: string }>;
  inferredBeats?: Array<{ chapterNumber: number; title: string; summary: string }>;
  appliedToBookAt?: string;
}

export type PromptModuleKey =
  | 'draft'
  | 'review'
  | 'patch-revision'
  | 'recheck'
  | 'blueprint-check'
  | 'selection'
  | 'style-extract'
  | 'assistant';

export interface PromptTemplateOverride {
  customGuidance: string;
  roleTone?: string;
  updatedAt: string;
}

export type PromptTemplateMap = Partial<Record<string, PromptTemplateOverride>>;

export interface BookVolume {
  id: string;
  title: string;
  summary?: string;
  startChapter: number;
  endChapter: number;
}

export type WikiCategory = 'location' | 'faction' | 'rule' | 'history' | 'concept' | 'other';

export interface WikiEntry {
  id: string;
  title: string;
  category: WikiCategory;
  aliases?: string[];
  summary: string;
  content: string;
  relatedTitles: string[];
  sourceDocIds: string[];
  asOfChapter?: number;
  source: 'author' | 'ai';
  confirmed: boolean;
  updatedAt: string;
}

export interface WikiConflictNotice {
  id: string;
  topic: string;
  description: string;
  sourceDocTitles: string[];
  resolved?: boolean;
}

export interface BookWikiState {
  entries: WikiEntry[];
  conflicts: WikiConflictNotice[];
  lastCompiledAt?: string;
  compiledDocHashes?: Record<string, string>;
}

export interface BookProject {
  id: string;
  title: string;
  subtitle: string;
  coverTone: 'slate' | 'terracotta' | 'forest' | 'ochre';
  coverConfig?: BookCoverConfig;
  createdAt: string;
  updatedAt: string;
  setup: BookSetup;
  volumes?: BookVolume[];
  factLedger?: FactLedgerEntry[];
  keyItems?: KeyItemEntry[];
  wiki?: BookWikiState;
  storySecrets: StorySecret[];
  architecture: BookArchitecture;
  characters: CharacterProfile[];
  characterProposals: CharacterProposal[];
  threads: PlotThread[];
  blueprints: ChapterBlueprint[];
  blueprintSuggestions: BlueprintSuggestion[];
  chapters: ChapterRecord[];
  trash: TrashChapterItem[];
  knowledge: KnowledgeDoc[];
  referenceArchives: ReferenceArchive[];
  promptTemplates?: PromptTemplateMap;
  unsavedCopy?: {
    version?: number;
    chapterNumber: number;
    content: string;
    baseContent?: string;
    openAnnotations?: AnnotationItem[];
    savedAt: string;
  };
  unsavedCopyDamaged?: boolean;
}

export interface ModelConfig {
  id: string;
  name: string;
  providerPreset:
    | 'deepseek'
    | 'mimo'
    | 'siliconflow'
    | 'bigmodel'
    | 'openai'
    | 'xai'
    | 'gemini'
    | 'opencode-go'
    | 'ollama'
    | 'lmstudio'
    | 'antigravity-cli'
    | 'opencode-cli'
    | 'mimocode-cli'
    | 'claude-cli'
    | 'codex-cli'
    | 'gemini-cli'
    | 'custom-cli'
    | 'custom';
  protocol: LlmProtocol;
  baseUrl: string;
  modelName: string;
  apiKeyMasked: string;
  contextWindow: number;
  contextWindowSource: 'provider' | 'builtin' | 'manual' | 'measured' | 'learned' | 'default';
  learnedContextWindow?: number;
  isDefault: boolean;
  isLocal: boolean;
  enabled?: boolean;
  supportsEmbedding?: boolean;
  lastCheckStatus?: 'ok' | 'error';
  lastCheckMessage?: string;
}

export type SkillStage = 'planning' | 'drafting' | 'review' | 'revision';

export interface WritingSkill {
  id: string;
  name: string;
  description: string;
  content: string;
  stages: SkillStage[];
  enabled: boolean;
  source: string;
  blockedElements?: string[];
}

export interface ModelRouting {
  planning?: string;
  drafting?: string;
  review?: string;
  revision?: string;
  postFinalize?: string;
  embedding?: string;
  rerank?: string;
}

export interface ProxySettings {
  enabled: boolean;
  type: 'http' | 'socks5';
  host: string;
  port: number;
}

export interface RunDiagnosticItem {
  label: string;
  detail: string;
  tokensEstimate: number;
  lane?: 'author-material' | 'finalized-chapter' | 'secret-guard' | 'core';
}

export type RunStatus = 'running' | 'paused' | 'completed' | 'cancelled' | 'failed';

export interface GenerationRun {
  id: string;
  bookId: string;
  chapterNumber?: number;
  importArchiveId?: string;
  taskType:
    | 'draft'
    | 'batch-draft'
    | 'review'
    | 'recheck'
    | 'revise'
    | 'blueprint-check'
    | 'state-check'
    | 'annotate-batch'
    | 'selection'
    | 'import'
    | 'wiki-compile';
  title: string;
  modelName: string;
  status: RunStatus;
  phase?: 'connecting' | 'thinking' | 'writing' | 'finalizing';
  progress: number;
  streamOutput: string;
  thinkingOutput?: string;
  archived?: boolean;
  startedAt: string;
  lastProgressAt?: string;
  finishedAt?: string;
  errorMessage?: string;
  diagnostics: RunDiagnosticItem[];
  recoveryCandidate?: string;
  knowledgeUseSummary?: string;
  resumable?: boolean;
  retryPayload?: {
    modelId?: string;
    authorNote?: string;
    customInstruction?: string;
    batchCount?: number;
  };
}

export interface DiffBlock {
  id: string;
  kind: 'same' | 'changed' | 'added' | 'removed';
  paragraphIndex?: number;
  forIssueIds?: string[];
  original: string;
  revised: string;
  choice: 'original' | 'revised';
}

export interface SkippedReviewNote {
  id: string;
  category: string;
  summary: string;
  reason: string;
}

export interface PendingDiffSession {
  chapterNumber: number;
  title: string;
  source: 'revise' | 'annotation-batch';
  blocks: DiffBlock[];
  skippedNotes?: SkippedReviewNote[];
  driftFilteredCount?: number;
  summary: string;
}

export interface RippleFieldProposal {
  field: 'title' | 'goal' | 'conflict' | 'turningPoint' | 'hook' | 'notes';
  label: string;
  oldText: string;
  newText: string;
  accepted: boolean;
}

export interface RippleChapterProposal {
  chapterNumber: number;
  title: string;
  reason: string;
  fields: RippleFieldProposal[];
}

export interface PendingRippleDraft {
  bookId: string;
  startChapter: number;
  endChapter: number;
  targetField?: 'all' | 'goal' | 'conflict' | 'turningPoint' | 'hook' | 'notes';
  instruction: string;
  downstreamWarning?: string;
  proposals: RippleChapterProposal[];
}

export interface AppSettings {
  theme: ThemeMode;
  locale: UiLocale;
  fontSize: number;
  editorWidth?: EditorWidthMode;
  notifyWhenBackground: boolean;
  blueprintStateCheckAfterFinalize: boolean;
  creativeStrategy: 'balanced' | 'literary' | 'fast-paced' | 'suspense-tight';
  reasoningEffort: 'auto' | 'low' | 'medium' | 'high';
  appLock: AppLockSettings;
  webdav: WebDavConfig;
  defaultModelId: string;
  routing: ModelRouting;
  proxy: ProxySettings;
  models: ModelConfig[];
  skills: WritingSkill[];
  promptTemplates?: PromptTemplateMap;
}

export type AssistantActionType =
  | 'create_book'
  | 'update_setup'
  | 'update_architecture'
  | 'add_character'
  | 'update_character'
  | 'add_thread'
  | 'update_thread'
  | 'add_story_secret'
  | 'update_story_secret'
  | 'upsert_blueprint'
  | 'add_knowledge'
  | 'add_steering_directive'
  | 'open_book'
  | 'start_draft'
  | 'start_review';

export type AgentReadToolType =
  | 'read_chapter'
  | 'search_knowledge'
  | 'read_wiki_entry'
  | 'get_character_state'
  | 'list_threads'
  | 'inspect_blueprints';

export interface AssistantToolTrace {
  id: string;
  tool: AgentReadToolType;
  label: string;
  summary: string;
  outputPreview: string;
}

export interface AssistantChoiceOption {
  id: string;
  label: string;
  description?: string;
  recommended?: boolean;
}

export interface AssistantChoicePrompt {
  id: string;
  question: string;
  multiSelect?: boolean;
  allowOther?: boolean;
  otherPlaceholder?: string;
  options: AssistantChoiceOption[];
  submittedLabels?: string[];
  submittedOtherText?: string;
  submittedAt?: string;
}

export interface AssistantContextPin {
  id: string;
  kind: 'chapter' | 'character' | 'thread' | 'knowledge';
  refId: string;
  label: string;
}

export interface AssistantActionItem {
  id: string;
  type: AssistantActionType;
  label: string;
  params: Record<string, unknown>;
  status: 'pending' | 'done' | 'skipped' | 'reverted' | 'error';
  resultMessage?: string;
  targetBookId?: string;
  targetStage?: WorkspaceStage;
}

export interface FieldCandidateItem {
  id: string;
  label: string;
  text: string;
  autoApply?: boolean;
  applied?: boolean;
  previousText?: string;
}

export interface AssistantMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  modelName?: string;
  status?: 'streaming' | 'done' | 'cancelled' | 'error';
  errorMessage?: string;
  actions?: AssistantActionItem[];
  fieldCandidates?: FieldCandidateItem[];
  choices?: AssistantChoicePrompt;
  toolTraces?: AssistantToolTrace[];
  contextPins?: AssistantContextPin[];
  canUndo?: boolean;
}

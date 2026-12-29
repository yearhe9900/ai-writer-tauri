import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  ListChecks,
  Play,
  RotateCcw,
  RotateCw,
  Send,
  Settings,
  Sparkles,
  Square,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { AssistantMessage, WorkspaceStage } from '../types/novel';
import { splitAssistantActionBlock } from '../services/assistantActions';
import { isConversationalMetaReply, splitFieldCandidateBlocks } from '../utils/fieldCandidates';
import { splitThinkContent } from '../utils/thinkFilter';
import { countChineseAndWords } from '../utils/format';
import { CustomSelect } from './CustomSelect';
import { MarkdownContent } from './MarkdownContent';
import { useT } from '../i18n';

const BOOK_PROMPTS = [
  '帮我优化本书的一句话梗概并直接写入作品设定',
  '帮我新增一个有反差感的核心配角到角色列表',
  '帮我设计下一章蓝图并自动写入章节蓝图',
  '梳理当前章的核心冲突与节奏，给出改进建议',
];

const GLOBAL_PROMPTS = [
  '帮我创建一本悬疑长篇《雾城钟声》，目标 30 章，并写好一句话梗概',
  '帮我构思一部长篇小说的核心立意与三幕大纲',
  '如何合理埋设跨卷伏笔而不显得生硬？',
];

function ThinkCollapse({
  thinking,
  isThinkingNow,
}: {
  thinking: string;
  isThinkingNow: boolean;
}) {
  const [open, setOpen] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const expanded = isThinkingNow || open;

  useEffect(() => {
    if (isThinkingNow && bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [isThinkingNow, thinking.length]);

  return (
    <div className={`assistant-think-box ${isThinkingNow ? 'is-active' : ''}`}>
      <button
        type="button"
        className="assistant-think-toggle"
        onClick={() => setOpen((v) => !v)}
      >
        {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <Brain size={12} />
        <span>
          {isThinkingNow
            ? `正在深度思考…（${thinking.length} 字）`
            : `思考过程（${thinking.length} 字）· ${expanded ? '收起' : '展开'}`}
        </span>
      </button>
      {expanded && (
        <div ref={bodyRef} className="assistant-think-body">
          {thinking}
        </div>
      )}
    </div>
  );
}

interface MessageRowProps {
  msg: AssistantMessage;
  threadKey: string;
  isPureFieldMode: boolean;
  copiedId: string | null;
  fieldApplyLabel?: string;
  onApplyField?: (text: string) => void;
  onApplyCandidate: (threadKey: string, messageId: string, candidateId: string) => void;
  onUndoCandidate: (threadKey: string, messageId: string, candidateId: string) => void;
  onCopy: (id: string, text: string) => void;
  onStop: () => void;
  onExecuteActions: (threadKey: string, messageId: string) => void;
  onDismissActions: (threadKey: string, messageId: string) => void;
  onUndoActions: (threadKey: string, messageId: string) => void;
  onOpenBook: (bookId: string, stage: WorkspaceStage) => void;
}

const AssistantMessageRow = React.memo(function AssistantMessageRow({
  msg,
  threadKey,
  isPureFieldMode,
  copiedId,
  fieldApplyLabel,
  onApplyField,
  onApplyCandidate,
  onUndoCandidate,
  onCopy,
  onStop,
  onExecuteActions,
  onDismissActions,
  onUndoActions,
  onOpenBook,
}: MessageRowProps) {
  const isAi = msg.role === 'assistant';
  const msgStreaming = msg.status === 'streaming';
  const thinkSplit = isAi ? splitThinkContent(msg.content, msgStreaming) : null;
  const actionSplit = isAi ? splitAssistantActionBlock(thinkSplit?.visible ?? '') : null;
  const fieldSplit =
    isAi && isPureFieldMode
      ? splitFieldCandidateBlocks(actionSplit?.displayText ?? '', msgStreaming)
      : null;
  const visibleContent = isAi
    ? (fieldSplit ? fieldSplit.displayText : (actionSplit?.displayText ?? ''))
    : msg.content;
  const hasPendingActions = Boolean(msg.actions?.some((a) => a.status === 'pending'));
  const candidates = msg.fieldCandidates ?? [];
  const allowFallbackApply =
    isPureFieldMode &&
    Boolean(fieldApplyLabel && onApplyField) &&
    candidates.length === 0 &&
    Boolean(visibleContent) &&
    !isConversationalMetaReply(visibleContent);

  return (
    <div
      className={`assistant-msg ${msg.role === 'user' ? 'assistant-msg-user' : 'assistant-msg-ai'}`}
    >
      <div className="assistant-bubble">
        {thinkSplit && (thinkSplit.thinking || thinkSplit.isThinkingNow) && (
          <ThinkCollapse
            thinking={thinkSplit.thinking}
            isThinkingNow={thinkSplit.isThinkingNow}
          />
        )}

        {visibleContent ? (
          isAi ? (
            <MarkdownContent content={visibleContent} />
          ) : (
            <div className="assistant-msg-text">{visibleContent}</div>
          )
        ) : msgStreaming && !thinkSplit?.isThinkingNow ? (
          <div className="assistant-thinking">正在思考并生成回复…</div>
        ) : null}

        {actionSplit?.pendingActionBlock && (
          <div className="assistant-action-preparing">
            <Zap size={12} />
            <span>正在整理可执行的工作台操作…</span>
          </div>
        )}

        {fieldSplit?.pendingCandidateBlock && (
          <div className="assistant-action-preparing">
            <Sparkles size={12} />
            <span>正在整理可直接填入的候选成稿…</span>
          </div>
        )}

        {isAi && msgStreaming && (
          <div className="assistant-streaming-bar">
            <span className="row" style={{ gap: 6 }}>
              <span className="assistant-live-dot" />
              <span>{thinkSplit?.isThinkingNow ? '深度思考中…' : '流式生成中…'}</span>
            </span>
            <button
              type="button"
              className="assistant-inline-stop-btn"
              onClick={onStop}
            >
              <Square size={10} />
              中断停止
            </button>
          </div>
        )}

        {msg.errorMessage && <div className="assistant-msg-error">{msg.errorMessage}</div>}
      </div>

      {msg.actions && msg.actions.length > 0 && (
        <div className="assistant-actions-card">
          <div className="assistant-actions-header">
            <span className="row" style={{ gap: 5 }}>
              <Zap size={12} style={{ color: 'var(--accent)' }} />
              <strong>工作台操作（{msg.actions.length}）</strong>
            </span>
            <div className="row" style={{ gap: 6 }}>
              {hasPendingActions && (
                <>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                    onClick={() => onExecuteActions(threadKey, msg.id)}
                  >
                    <Play size={10} />
                    执行
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ height: 24, padding: '0 6px', fontSize: 11 }}
                    onClick={() => onDismissActions(threadKey, msg.id)}
                  >
                    忽略
                  </button>
                </>
              )}
              {msg.canUndo && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ height: 24, padding: '0 7px', fontSize: 11 }}
                  onClick={() => onUndoActions(threadKey, msg.id)}
                  title="撤销此消息执行的全部作品修改"
                >
                  <RotateCcw size={10} />
                  撤销
                </button>
              )}
            </div>
          </div>
          <div className="assistant-actions-list">
            {msg.actions.map((act) => (
              <div key={act.id} className="assistant-action-row">
                <div className="assistant-action-main">
                  {act.status === 'done' && (
                    <CheckCircle2 size={13} style={{ color: 'var(--sage)', flexShrink: 0 }} />
                  )}
                  {act.status === 'error' && (
                    <AlertCircle size={13} style={{ color: 'var(--vermilion)', flexShrink: 0 }} />
                  )}
                  {act.status === 'reverted' && (
                    <RotateCcw size={12} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                  )}
                  {(act.status === 'pending' || act.status === 'skipped') && (
                    <Zap size={12} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                  )}
                  <div style={{ minWidth: 0 }}>
                    <div
                      className={`assistant-action-label ${act.status === 'reverted' ? 'is-reverted' : ''}`}
                    >
                      {act.label}
                    </div>
                    {act.resultMessage && (
                      <div
                        className={`assistant-action-detail ${act.status === 'error' ? 'is-error' : ''}`}
                      >
                        {act.resultMessage}
                      </div>
                    )}
                    {act.status === 'skipped' && (
                      <div className="assistant-action-detail">已忽略</div>
                    )}
                  </div>
                </div>
                {act.status === 'done' && act.targetBookId && (
                  <button
                    type="button"
                    className="assistant-action-jump"
                    onClick={() => onOpenBook(act.targetBookId!, act.targetStage ?? 'setup')}
                  >
                    <span>查看</span>
                    <ArrowUpRight size={11} />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {candidates.length > 0 && (
        <div className="assistant-cand-list">
          {candidates.map((cand) => (
            <div
              key={cand.id}
              className={`assistant-cand-card ${cand.applied ? 'is-applied' : ''}`}
            >
              <div className="assistant-cand-header">
                <div className="row" style={{ gap: 6, minWidth: 0 }}>
                  <strong className="assistant-cand-label">{cand.label}</strong>
                  <span className="assistant-cand-count">
                    {countChineseAndWords(cand.text)} 字
                  </span>
                </div>
                <div className="row" style={{ gap: 5, flexShrink: 0 }}>
                  {cand.applied ? (
                    <>
                      <span className="badge badge-sage" style={{ fontSize: 10 }}>
                        <Check size={10} />
                        已填入
                      </span>
                      {cand.previousText !== undefined && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ height: 22, padding: '0 6px', fontSize: 11 }}
                          onClick={() => onUndoCandidate(threadKey, msg.id, cand.id)}
                        >
                          <RotateCcw size={10} />
                          撤销
                        </button>
                      )}
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      style={{ height: 24, padding: '0 9px', fontSize: 11, whiteSpace: 'nowrap' }}
                      onClick={() => onApplyCandidate(threadKey, msg.id, cand.id)}
                    >
                      <Check size={11} />
                      填入{fieldApplyLabel ? `「${fieldApplyLabel}」` : ''}
                    </button>
                  )}
                </div>
              </div>
              <div className="assistant-cand-body">{cand.text}</div>
            </div>
          ))}
        </div>
      )}

      {isAi && !msgStreaming && (
        <div className="assistant-msg-meta">
          <span>
            {msg.modelName || 'AI'}
            {msg.status === 'cancelled' ? ' · 已停止' : ''}
          </span>
          <div className="row" style={{ gap: 6 }}>
            {allowFallbackApply && fieldApplyLabel && onApplyField && (
              <button
                type="button"
                className="assistant-apply-btn"
                onClick={() => {
                  const cleaned = visibleContent.trim();
                  if (!cleaned) return;
                  onApplyField(cleaned);
                }}
              >
                <Check size={11} />
                <span>按此正文填入</span>
              </button>
            )}
            {visibleContent && (
              <button
                type="button"
                className="assistant-copy-btn"
                onClick={() => onCopy(msg.id, visibleContent)}
              >
                {copiedId === msg.id ? <Check size={11} /> : <Copy size={11} />}
                <span>{copiedId === msg.id ? '已复制' : '复制'}</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
});

export function AssistantSidebar() {
  const {
    books,
    runs,
    activeBookId,
    activeChapterNumber,
    settings,
    assistantOpen,
    assistantThreads,
    assistantFieldThreads,
    assistantStreamingThreadKey,
    assistantIncludeContext,
    assistantAutoExecute,
    assistantModelId,
    assistantFieldTarget,
    setAssistantOpen,
    setRunDrawerOpen,
    clearAssistantFieldTarget,
    setAssistantIncludeContext,
    setAssistantAutoExecute,
    setAssistantModelId,
    clearAssistantThread,
    sendAssistantMessage,
    executeAssistantMessageActions,
    undoAssistantMessageActions,
    dismissAssistantMessageActions,
    applyFieldCandidate,
    undoFieldCandidate,
    stopAssistantStream,
    cancelRun,
    retryRun,
    continueRun,
    applyRecoveryCandidate,
    discardRecoveryCandidate,
    openBook,
    setSettingsOpen,
    pushToast,
  } = useAppStore();
  const { t } = useT();

  const [input, setInput] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const activeBook = useMemo(
    () => books.find((b) => b.id === activeBookId) ?? null,
    [books, activeBookId],
  );
  const isRunMonitorMode = assistantFieldTarget?.mode === 'run-monitor';
  const monitoredRun = isRunMonitorMode
    ? runs.find((r) => r.id === assistantFieldTarget?.runId) ?? null
    : null;
  const isFieldMode = Boolean(assistantFieldTarget);
  const threadKey = assistantFieldTarget
    ? assistantFieldTarget.threadKey
    : (activeBookId ?? '__global__');
  const messages = assistantFieldTarget
    ? (assistantFieldThreads[threadKey] ?? [])
    : (assistantThreads[threadKey] ?? []);
  const hasStreamingMsg = messages.some((m) => m.status === 'streaming');
  const isStreaming = assistantStreamingThreadKey !== null || hasStreamingMsg;
  const isStreamingHere = assistantStreamingThreadKey === threadKey || hasStreamingMsg;

  const lastMsgLen = messages[messages.length - 1]?.content.length ?? 0;

  useEffect(() => {
    if (!assistantOpen) return;
    const el = listRef.current;
    if (el) {
      // 仅在接近底部时自动跟随滚动，避免用户向上回看历史时被强行拉回
      const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 140;
      if (nearBottom || messages.length <= 2) {
        el.scrollTop = el.scrollHeight;
      }
    }
  }, [assistantOpen, messages.length, lastMsgLen]);

  useEffect(() => {
    if (assistantOpen) {
      inputRef.current?.focus();
    }
  }, [assistantOpen]);

  useEffect(() => {
    if (!assistantFieldTarget) return;
    setInput(assistantFieldTarget.draftPrompt);
    window.requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el) {
        el.focus();
        const len = el.value.length;
        el.setSelectionRange(len, len);
      }
    });
  }, [assistantFieldTarget?.nonce]);

  const handleCopy = useCallback(
    (id: string, text: string) => {
      if (!text) return;
      void navigator.clipboard?.writeText(text);
      setCopiedId(id);
      pushToast('已复制回复内容', 'info');
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === id ? null : prev));
      }, 1500);
    },
    [pushToast],
  );

  const handleApplyField = useCallback(
    (cleaned: string) => {
      if (!assistantFieldTarget?.onApply) return;
      assistantFieldTarget.onApply(cleaned);
      pushToast(`已写入「${assistantFieldTarget.fieldLabel}」`, 'success');
    },
    [assistantFieldTarget, pushToast],
  );

  const handleUndo = useCallback(
    (tk: string, mid: string) => {
      void undoAssistantMessageActions(tk, mid);
    },
    [undoAssistantMessageActions],
  );

  if (!assistantOpen) return null;

  const modelOptions = [
    {
      value: '',
      label: settings.models.length
        ? `跟随默认（${settings.models.find((m) => m.id === settings.defaultModelId)?.name ?? settings.models[0].name}）`
        : '暂未配置模型',
    },
    ...settings.models.map((m) => ({
      value: m.id,
      label: `${m.name}（${m.modelName}）`,
    })),
  ];

  const handleSend = () => {
    const trimmed = input.trim();
    if (!trimmed || isStreaming) return;
    setInput('');
    void sendAssistantMessage(trimmed);
  };

  const quickPrompts =
    assistantFieldTarget?.mode === 'blueprint-check'
      ? [
          `重新全面检查所有章节蓝图的时间线与视角越界`,
          `按刚才的审查建议，帮我补全并写入第 ${assistantFieldTarget.focusChapterNumber ?? activeChapterNumber} 章蓝图`,
          `核查伏笔与角色动机是否存在断层，并给出调整方案`,
        ]
      : assistantFieldTarget?.mode === 'knowledge-qa'
        ? [
            `核查当前知识库创作资料之间是否存在设定冲突或遗漏`,
            `结合本书题材与设定，帮我梳理一份核心世界观/器物规则并写入知识库`,
            `汇总知识库中可供第 ${assistantFieldTarget.focusChapterNumber ?? activeChapterNumber} 章直接使用的关键设定要点`,
          ]
        : assistantFieldTarget
          ? assistantFieldTarget.currentText.trim()
            ? [
                `基于当前内容精炼润色「${assistantFieldTarget.fieldLabel}」，给出 2 版候选成稿`,
                `保留核心信息，把「${assistantFieldTarget.fieldLabel}」改得更有画面感与张力`,
                `把「${assistantFieldTarget.fieldLabel}」压缩成更简短有力的版本`,
              ]
            : [
                `结合本书已有设定，为「${assistantFieldTarget.fieldLabel}」生成 2 版候选成稿`,
                `结合本书设定，写一版简练克制的「${assistantFieldTarget.fieldLabel}」`,
                `结合本书设定，写一版偏悬疑留白的「${assistantFieldTarget.fieldLabel}」`,
              ]
          : activeBook
            ? BOOK_PROMPTS
            : GLOBAL_PROMPTS;

  return (
    <aside className="assistant-sidebar" aria-label={t('assistantTitle')}>
      <div className="assistant-header">
        <div className="row" style={{ gap: 8, minWidth: 0 }}>
          <span className="assistant-icon-badge">
            <Sparkles size={14} />
          </span>
          <div style={{ minWidth: 0 }}>
            <div className="assistant-title">
              {isRunMonitorMode
                ? monitoredRun?.title ?? assistantFieldTarget?.fieldLabel ?? '运行任务详情'
                : assistantFieldTarget?.mode === 'blueprint-check'
                  ? '蓝图 AI 检查'
                  : assistantFieldTarget?.mode === 'knowledge-qa'
                    ? '知识库 AI 助手'
                    : assistantFieldTarget
                      ? `字段微调 · ${assistantFieldTarget.fieldLabel}`
                      : t('assistantTitle')}
            </div>
            <div className="assistant-subtitle">
              {isRunMonitorMode
                ? '独立任务监视 · 不污染主 AI 助手'
                : assistantFieldTarget
                  ? '独立上下文 · 不污染主 AI 助手'
                  : activeBook
                    ? `《${activeBook.title}》· 第 ${activeChapterNumber} 章`
                    : '可创建作品与构思顾问'}
            </div>
          </div>
        </div>
        <div className="row" style={{ gap: 4, flexShrink: 0 }}>
          {isRunMonitorMode && monitoredRun?.status === 'running' && (
            <button
              type="button"
              className="btn btn-danger btn-sm"
              style={{ height: 24, padding: '0 8px', fontSize: 11, whiteSpace: 'nowrap' }}
              onClick={() => cancelRun(monitoredRun.id)}
              title="立即中断当前运行任务"
            >
              <Square size={10} />
              停止
            </button>
          )}
          {!isRunMonitorMode && isStreaming && (
            <button
              type="button"
              className="btn btn-danger btn-sm"
              style={{ height: 24, padding: '0 8px', fontSize: 11, whiteSpace: 'nowrap' }}
              onClick={stopAssistantStream}
              title="立即中断当前 AI 生成"
            >
              <Square size={10} />
              停止
            </button>
          )}
          {!isRunMonitorMode && messages.length > 0 && (
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-sm"
              onClick={() => clearAssistantThread(threadKey)}
              title={t('assistantClear')}
            >
              <Trash2 size={14} />
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-sm"
            onClick={() => setAssistantOpen(false)}
            title={t('assistantClose')}
          >
            <X size={15} />
          </button>
        </div>
      </div>

      {!isRunMonitorMode && (
        <div className="assistant-toolbar">
          <div className="row" style={{ gap: 6, width: '100%' }}>
            <CustomSelect
              style={{ flex: 1, minWidth: 0 }}
              value={assistantModelId}
              onChange={setAssistantModelId}
              options={modelOptions}
              ariaLabel="AI 助手模型选择"
            />
            {settings.models.length === 0 && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setSettingsOpen(true, 'models')}
                title="配置 AI 模型"
              >
                <Settings size={13} />
                配置
              </button>
            )}
          </div>

          {!isFieldMode && (
            <div className="assistant-toolbar-flags">
              <label
                className="assistant-context-toggle"
                title="开启后，AI 返回创建作品、更新梗概、添加角色/蓝图或触发工作流等指令时自动执行；关闭后需点击确认再执行"
              >
                <input
                  type="checkbox"
                  checked={assistantAutoExecute}
                  onChange={(e) => setAssistantAutoExecute(e.target.checked)}
                />
                <Zap size={12} />
                <span>自动执行操作</span>
              </label>

              {activeBook && (
                <label className="assistant-context-toggle">
                  <input
                    type="checkbox"
                    checked={assistantIncludeContext}
                    onChange={(e) => setAssistantIncludeContext(e.target.checked)}
                  />
                  <BookOpen size={12} />
                  <span>附带第 {activeChapterNumber} 章上下文</span>
                </label>
              )}
            </div>
          )}
        </div>
      )}

      {assistantFieldTarget && (
        <div className="assistant-field-banner">
          <div className="row" style={{ gap: 6, minWidth: 0 }}>
            <Sparkles size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
            <span className="assistant-field-banner-text">
              {isRunMonitorMode ? (
                <>
                  运行任务：<strong>{monitoredRun?.title ?? assistantFieldTarget.fieldLabel}</strong>
                </>
              ) : (
                <>
                  独立上下文：<strong>{assistantFieldTarget.fieldLabel}</strong>
                </>
              )}
            </span>
          </div>
          <div className="row" style={{ gap: 4, flexShrink: 0 }}>
            {isRunMonitorMode && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                style={{ height: 22, padding: '0 6px', fontSize: 11, whiteSpace: 'nowrap' }}
                onClick={() => setRunDrawerOpen(true, monitoredRun?.status === 'running' ? 'active' : 'history')}
              >
                <ListChecks size={11} />
                任务目录
              </button>
            )}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ height: 22, padding: '0 6px', fontSize: 11, whiteSpace: 'nowrap' }}
              title="返回主 AI 助手对话"
              onClick={() => {
                clearAssistantFieldTarget();
                setInput('');
              }}
            >
              <ArrowLeft size={11} />
              返回主助手
            </button>
          </div>
        </div>
      )}

      {isRunMonitorMode ? (
        monitoredRun ? (
          <div className="assistant-run-monitor">
            <div className="card stack" style={{ padding: 12, gap: 8 }}>
              <div className="row-between" style={{ gap: 8 }}>
                <span className="row" style={{ gap: 6, fontSize: 12, color: 'var(--text-secondary)' }}>
                  {monitoredRun.status === 'running' && <span className="assistant-live-dot" />}
                  {monitoredRun.status === 'completed' && (
                    <CheckCircle2 size={13} style={{ color: 'var(--sage)' }} />
                  )}
                  {(monitoredRun.status === 'failed' || monitoredRun.status === 'cancelled') && (
                    <AlertCircle size={13} style={{ color: 'var(--vermilion)' }} />
                  )}
                  <strong>
                    {monitoredRun.status === 'running'
                      ? monitoredRun.phase === 'thinking'
                        ? `深度思考中（已思考 ${monitoredRun.thinkingOutput?.length ?? 0} 字）`
                        : monitoredRun.phase === 'writing' || monitoredRun.streamOutput.trim()
                          ? `正在生成正文（已写 ${countChineseAndWords(monitoredRun.streamOutput)} 字）`
                          : '正在连接模型并准备上下文…'
                      : monitoredRun.status === 'completed'
                        ? `已完成（${countChineseAndWords(monitoredRun.streamOutput).toLocaleString()} 字）`
                        : monitoredRun.status === 'failed'
                          ? '任务中断'
                          : '任务已取消'}
                  </strong>
                </span>
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
                  {monitoredRun.modelName} · {monitoredRun.progress}%
                </span>
              </div>

              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${monitoredRun.progress}%` }} />
              </div>

              {monitoredRun.errorMessage && (
                <div className="run-dir-error">{monitoredRun.errorMessage}</div>
              )}

              {(monitoredRun.status === 'failed' || monitoredRun.status === 'cancelled') && (
                <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 2 }}>
                  {(monitoredRun.taskType === 'draft' ||
                    monitoredRun.taskType === 'batch-draft' ||
                    Boolean(monitoredRun.recoveryCandidate?.trim())) && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => void continueRun(monitoredRun.id)}
                    >
                      <Play size={12} />
                      {monitoredRun.recoveryCandidate ? '续写未完部分' : '继续任务'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void retryRun(monitoredRun.id)}
                  >
                    <RotateCw size={12} />
                    重新尝试
                  </button>
                </div>
              )}
            </div>

            {monitoredRun.thinkingOutput && (
              <ThinkCollapse
                thinking={monitoredRun.thinkingOutput}
                isThinkingNow={
                  monitoredRun.status === 'running' &&
                  monitoredRun.phase === 'thinking' &&
                  !monitoredRun.streamOutput.trim()
                }
              />
            )}

            {monitoredRun.recoveryCandidate && (
              <div
                className="card stack"
                style={{
                  padding: 12,
                  gap: 8,
                  borderColor: 'rgba(168, 107, 36, 0.4)',
                  background: 'var(--ochre-soft)',
                }}
              >
                <strong style={{ fontSize: 12, color: 'var(--ochre)' }}>
                  中断前已保留的恢复片段（未正式写入正文）
                </strong>
                <div
                  style={{
                    fontSize: 12.5,
                    fontFamily: 'var(--font-serif)',
                    maxHeight: 160,
                    overflowY: 'auto',
                    whiteSpace: 'pre-wrap',
                    lineHeight: 1.7,
                  }}
                >
                  {monitoredRun.recoveryCandidate}
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => applyRecoveryCandidate(monitoredRun.id)}
                  >
                    采用至正文
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      void navigator.clipboard?.writeText(monitoredRun.recoveryCandidate ?? '');
                      pushToast('已复制恢复片段', 'info');
                    }}
                  >
                    <Copy size={11} />
                    复制
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => discardRecoveryCandidate(monitoredRun.id)}
                  >
                    丢弃
                  </button>
                </div>
              </div>
            )}

            <div className="assistant-run-prose">
              {monitoredRun.streamOutput
                ? monitoredRun.streamOutput
                : monitoredRun.status === 'running'
                  ? monitoredRun.phase === 'thinking'
                    ? '模型正在深度构思情节与细节，思考完成后将在此实时流式展示正文……'
                    : '正在准备上下文并等待模型响应……'
                  : '（本次运行未产出正文内容）'}
            </div>
          </div>
        ) : (
          <div className="assistant-run-monitor">
            <div className="empty-state">该运行记录已被删除</div>
          </div>
        )
      ) : (
        <>
          <div className="assistant-messages" ref={listRef}>
        {messages.length === 0 ? (
          <div className="assistant-empty">
            <div className="assistant-empty-lead">
              {assistantFieldTarget?.mode === 'blueprint-check' ? (
                <>
                  本对话为<strong>章节蓝图检查</strong>专属独立上下文，自动绑定全书设定、故事秘密知情边界与所有章节蓝图，<strong>不会污染主 AI 助手</strong>；审查后可直接追问并让 AI 自动补全或改写蓝图（支持一键撤销）。
                </>
              ) : assistantFieldTarget?.mode === 'knowledge-qa' ? (
                <>
                  本对话为<strong>知识库问答与梳理</strong>专属独立上下文，已接入本作品全部「创作资料道」与防剧透前文定稿（拆书参考已硬隔离），<strong>不会污染主 AI 助手</strong>；可直接提问核查冲突或让 AI 整理新资料一键入库。
                </>
              ) : assistantFieldTarget ? (
                <>
                  本对话为「<strong>{assistantFieldTarget.fieldLabel}</strong>」专属独立上下文，自动绑定当前作品设定，<strong>不会污染主 AI 助手对话记录</strong>；满意后点击回复底部按钮即可一键写入栏位。
                </>
              ) : (
                <>
                  可直接让助手帮你<strong>创建作品、写入一句话梗概、更新故事架构、添加角色/伏笔/蓝图，或触发起草与审稿</strong>；所有修改均支持一键撤销，绝不删除作品或覆盖定稿。
                </>
              )}
            </div>
            <div className="assistant-chips">
              {quickPrompts.map((q) => (
                <button
                  key={q}
                  type="button"
                  className="assistant-chip"
                  disabled={isStreaming}
                  onClick={() => void sendAssistantMessage(q)}
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <AssistantMessageRow
              key={msg.id}
              msg={msg}
              threadKey={threadKey}
              isPureFieldMode={assistantFieldTarget?.mode === 'field'}
              copiedId={copiedId}
              fieldApplyLabel={assistantFieldTarget?.onApply ? assistantFieldTarget.fieldLabel : undefined}
              onApplyField={assistantFieldTarget?.onApply ? handleApplyField : undefined}
              onApplyCandidate={applyFieldCandidate}
              onUndoCandidate={undoFieldCandidate}
              onCopy={handleCopy}
              onStop={stopAssistantStream}
              onExecuteActions={executeAssistantMessageActions}
              onDismissActions={dismissAssistantMessageActions}
              onUndoActions={handleUndo}
              onOpenBook={openBook}
            />
          ))
        )}
      </div>

      <div className="assistant-composer">
        <textarea
          ref={inputRef}
          className="assistant-input"
          rows={3}
          placeholder={
            assistantFieldTarget?.mode === 'field'
              ? `输入对「${assistantFieldTarget.fieldLabel}」的要求（如：写 2 版备选、更简短、直接用方案一）…`
              : assistantFieldTarget?.mode === 'blueprint-check'
                ? '继续追问蓝图问题，或让 AI 补全并写入指定章节蓝图…'
                : assistantFieldTarget?.mode === 'knowledge-qa'
                  ? '提问知识库设定、核查冲突，或让 AI 整理新资料写入知识库…'
                  : t('assistantPlaceholder')
          }
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              handleSend();
            }
          }}
        />
        <div className="assistant-composer-bar">
          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            {isStreamingHere ? '正在流式回复…' : '⌘⇧L 收起/展开'}
          </span>
          {isStreaming ? (
            <button
              type="button"
              className="btn btn-danger btn-sm"
              onClick={stopAssistantStream}
            >
              <Square size={12} />
              {t('assistantStop')}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!input.trim()}
              onClick={handleSend}
            >
              <Send size={12} />
              {t('assistantSend')}
            </button>
          )}
        </div>
      </div>
        </>
      )}
    </aside>
  );
}

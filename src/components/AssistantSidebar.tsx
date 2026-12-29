import { useEffect, useMemo, useRef, useState } from 'react';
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
  Play,
  RotateCcw,
  Send,
  Settings,
  Sparkles,
  Square,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { splitAssistantActionBlock } from '../services/assistantActions';
import { splitThinkContent } from '../utils/thinkFilter';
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
  const expanded = isThinkingNow || open;

  return (
    <div className="assistant-think-box">
      <button
        type="button"
        className="assistant-think-toggle"
        onClick={() => setOpen((v) => !v)}
      >
        {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <Brain size={12} />
        <span>
          {isThinkingNow
            ? '正在深度思考…'
            : `已思考（${thinking.length} 字）`}
        </span>
      </button>
      {expanded && <div className="assistant-think-body">{thinking}</div>}
    </div>
  );
}

export function AssistantSidebar() {
  const {
    books,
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
    clearAssistantFieldTarget,
    setAssistantIncludeContext,
    setAssistantAutoExecute,
    setAssistantModelId,
    clearAssistantThread,
    sendAssistantMessage,
    executeAssistantMessageActions,
    undoAssistantMessageActions,
    dismissAssistantMessageActions,
    stopAssistantStream,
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
  const isFieldMode = Boolean(assistantFieldTarget);
  const threadKey = assistantFieldTarget
    ? assistantFieldTarget.threadKey
    : (activeBookId ?? '__global__');
  const messages = assistantFieldTarget
    ? (assistantFieldThreads[threadKey] ?? [])
    : (assistantThreads[threadKey] ?? []);
  const isStreaming = assistantStreamingThreadKey !== null;
  const isStreamingHere = assistantStreamingThreadKey === threadKey;

  useEffect(() => {
    if (!assistantOpen) return;
    const el = listRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [assistantOpen, messages.length, messages[messages.length - 1]?.content]);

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

  const handleCopy = (id: string, text: string) => {
    if (!text) return;
    void navigator.clipboard?.writeText(text);
    setCopiedId(id);
    pushToast('已复制回复内容', 'info');
    window.setTimeout(() => {
      setCopiedId((prev) => (prev === id ? null : prev));
    }, 1500);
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
          ? [
              `结合本书设定，帮我重写一版更有张力的「${assistantFieldTarget.fieldLabel}」`,
              `精简「${assistantFieldTarget.fieldLabel}」的冗余表述，语言更克制有画面感`,
              `提供 3 个不同侧重的「${assistantFieldTarget.fieldLabel}」备选方案`,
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
              {assistantFieldTarget?.mode === 'blueprint-check'
                ? '蓝图 AI 检查'
                : assistantFieldTarget?.mode === 'knowledge-qa'
                  ? '知识库 AI 助手'
                  : assistantFieldTarget
                    ? `字段微调 · ${assistantFieldTarget.fieldLabel}`
                    : t('assistantTitle')}
            </div>
            <div className="assistant-subtitle">
              {assistantFieldTarget
                ? '独立上下文 · 不污染主 AI 助手'
                : activeBook
                  ? `《${activeBook.title}》· 第 ${activeChapterNumber} 章`
                  : '可创建作品与构思顾问'}
            </div>
          </div>
        </div>
        <div className="row" style={{ gap: 4 }}>
          {messages.length > 0 && (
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
              onClick={() => setSettingsOpen(true)}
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

      {assistantFieldTarget && (
        <div className="assistant-field-banner">
          <div className="row" style={{ gap: 6, minWidth: 0 }}>
            <Sparkles size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
            <span className="assistant-field-banner-text">
              独立上下文：<strong>{assistantFieldTarget.fieldLabel}</strong>
            </span>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ height: 22, padding: '0 6px', fontSize: 11, whiteSpace: 'nowrap', flexShrink: 0 }}
            title="退出独立字段微调，返回主 AI 助手对话"
            onClick={() => {
              clearAssistantFieldTarget();
              setInput('');
            }}
          >
            <ArrowLeft size={11} />
            返回主助手
          </button>
        </div>
      )}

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
          messages.map((msg) => {
            const isAi = msg.role === 'assistant';
            const msgStreaming = msg.status === 'streaming';
            const thinkSplit = isAi
              ? splitThinkContent(msg.content, msgStreaming)
              : null;
            const actionSplit = isAi
              ? splitAssistantActionBlock(thinkSplit?.visible ?? '')
              : null;
            const visibleContent = isAi ? (actionSplit?.displayText ?? '') : msg.content;
            const hasPendingActions = Boolean(
              msg.actions?.some((a) => a.status === 'pending'),
            );

            return (
              <div
                key={msg.id}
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

                  {msg.errorMessage && (
                    <div className="assistant-msg-error">{msg.errorMessage}</div>
                  )}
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
                              onClick={() => executeAssistantMessageActions(threadKey, msg.id)}
                            >
                              <Play size={10} />
                              执行
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              style={{ height: 24, padding: '0 6px', fontSize: 11 }}
                              onClick={() => dismissAssistantMessageActions(threadKey, msg.id)}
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
                            onClick={() => void undoAssistantMessageActions(threadKey, msg.id)}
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
                              onClick={() => openBook(act.targetBookId!, act.targetStage ?? 'setup')}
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

                {isAi && !msgStreaming && (
                  <div className="assistant-msg-meta">
                    <span>
                      {msg.modelName || 'AI'}
                      {msg.status === 'cancelled' ? ' · 已停止' : ''}
                    </span>
                    <div className="row" style={{ gap: 6 }}>
                      {assistantFieldTarget?.onApply && visibleContent && (
                        <button
                          type="button"
                          className="assistant-apply-btn"
                          onClick={() => {
                            const cleaned = visibleContent.trim();
                            if (!cleaned) return;
                            assistantFieldTarget.onApply?.(cleaned);
                            pushToast(`已写入「${assistantFieldTarget.fieldLabel}」`, 'success');
                          }}
                        >
                          <Check size={11} />
                          <span>写入「{assistantFieldTarget.fieldLabel}」</span>
                        </button>
                      )}
                      {visibleContent && (
                        <button
                          type="button"
                          className="assistant-copy-btn"
                          onClick={() => handleCopy(msg.id, visibleContent)}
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
          })
        )}
      </div>

      <div className="assistant-composer">
        <textarea
          ref={inputRef}
          className="assistant-input"
          rows={3}
          placeholder={t('assistantPlaceholder')}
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
    </aside>
  );
}

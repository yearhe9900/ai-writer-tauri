import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  BookMarked,
  BookOpen,
  Check,
  ChevronDown,
  FileText,
  GitBranch,
  Play,
  Plus,
  RotateCw,
  Settings,
  Shield,
  Sparkles,
  Square,
  Users,
  X,
  Zap,
} from 'lucide-react';
import { AssistantContextPin, ModelConfig } from '../types/novel';

export interface MentionCandidate extends Omit<AssistantContextPin, 'id'> {
  sub: string;
}

export interface ContextBudgetSnapshot {
  estimatedTokens: number;
  modelWindow: number;
  ratioPct: number;
  level: 'ok' | 'warn' | 'danger';
}

interface Props {
  // 输入状态
  input: string;
  placeholder: string;
  onInputChange: (val: string) => void;
  onSubmit: () => void;

  // 运行 / 流式状态
  isStreaming: boolean;
  onStop: () => void;

  // 模型切换（全站统一模型胶囊）
  models: ModelConfig[];
  selectedModelId: string;
  defaultModelName: string;
  activeModel: ModelConfig | null;
  onSelectModel: (modelId: string) => void;
  onOpenModelSettings: () => void;

  // 主助手模式增强（@引用、协作模式、上下文开关、Token 预算）
  showMainControls?: boolean;
  hasActiveBook?: boolean;
  activeChapterNumber?: number;
  contextPins?: AssistantContextPin[];
  onRemoveContextPin?: (id: string) => void;
  mentionCandidates?: MentionCandidate[];
  atPickerOpen?: boolean;
  onToggleAtPicker?: (open: boolean) => void;
  onPickMention?: (item: Omit<AssistantContextPin, 'id'>) => void;
  autoExecute?: boolean;
  onChangeAutoExecute?: (auto: boolean) => void;
  includeContext?: boolean;
  onChangeIncludeContext?: (include: boolean) => void;
  contextBudget?: ContextBudgetSnapshot;

  // 任务监视模式增强（底栏直接换模型重试 / 继续 / 追问）
  runMode?: {
    canRetry: boolean;
    canContinue: boolean;
    continueLabel: string;
    retryLabel: string;
    onRetry: () => void;
    onContinue: () => void;
  };

  sendTitle?: string;
  stopTitle?: string;
  autoFocusKey?: string | number | boolean;
}

/**
 * 全站唯一统一的 Antigravity 风格一体化圆角悬浮问答卡片：
 * 覆盖主 AI 助手、知识库问答、蓝图检查、角色试戏、字段微调以及起草/审稿任务监视。
 */
export function AssistantComposer({
  input,
  placeholder,
  onInputChange,
  onSubmit,
  isStreaming,
  onStop,
  models,
  selectedModelId,
  defaultModelName,
  activeModel,
  onSelectModel,
  onOpenModelSettings,
  showMainControls = false,
  hasActiveBook = false,
  activeChapterNumber = 1,
  contextPins = [],
  onRemoveContextPin,
  mentionCandidates = [],
  atPickerOpen = false,
  onToggleAtPicker,
  onPickMention,
  autoExecute = true,
  onChangeAutoExecute,
  includeContext = true,
  onChangeIncludeContext,
  contextBudget,
  runMode,
  sendTitle = '发送 (Enter)',
  stopTitle = '停止生成',
  autoFocusKey,
}: Props) {
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const composerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!modelMenuOpen && !modeMenuOpen && !atPickerOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (composerRef.current && !composerRef.current.contains(e.target as Node)) {
        setModelMenuOpen(false);
        setModeMenuOpen(false);
        onToggleAtPicker?.(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setModelMenuOpen(false);
        setModeMenuOpen(false);
        onToggleAtPicker?.(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [modelMenuOpen, modeMenuOpen, atPickerOpen, onToggleAtPicker]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(168, Math.max(44, el.scrollHeight))}px`;
  }, [input, autoFocusKey]);

  useEffect(() => {
    if (!autoFocusKey) return;
    window.requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el) {
        el.focus();
        const len = el.value.length;
        el.setSelectionRange(len, len);
      }
    });
  }, [autoFocusKey]);

  const activeModelShortLabel = selectedModelId
    ? activeModel?.name ?? '未配置模型'
    : defaultModelName || '配置模型';

  const closeAllMenus = () => {
    setModelMenuOpen(false);
    setModeMenuOpen(false);
    onToggleAtPicker?.(false);
  };

  const handleTriggerSubmit = () => {
    if (!input.trim() || isStreaming) return;
    closeAllMenus();
    onSubmit();
  };

  return (
    <div className="assistant-composer" ref={composerRef}>
      {/* 向上弹出的 @引用 选择器 */}
      {atPickerOpen && showMainControls && hasActiveBook && (
        <div className="assistant-at-popover" role="listbox" aria-label="引用全书上下文">
          <div className="assistant-at-head">
            <span>@ 引用全书上下文（自动排除拆书参考与未来定稿）</span>
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-sm"
              style={{ width: 20, height: 20 }}
              onClick={() => onToggleAtPicker?.(false)}
            >
              <X size={11} />
            </button>
          </div>
          <div className="assistant-at-list">
            {mentionCandidates.length > 0 ? (
              mentionCandidates.map((item) => (
                <button
                  key={`${item.kind}-${item.refId}`}
                  type="button"
                  className="assistant-at-item"
                  onClick={() => {
                    onPickMention?.(item);
                    inputRef.current?.focus();
                  }}
                >
                  <span className="row" style={{ gap: 6, minWidth: 0 }}>
                    {item.kind === 'chapter' && <FileText size={12} />}
                    {item.kind === 'character' && <Users size={12} />}
                    {item.kind === 'thread' && <GitBranch size={12} />}
                    {item.kind === 'knowledge' && <BookMarked size={12} />}
                    <span className="assistant-at-label">{item.label}</span>
                  </span>
                  <span className="assistant-at-sub">{item.sub}</span>
                </button>
              ))
            ) : (
              <div className="assistant-at-empty">暂无可引用的匹配条目</div>
            )}
          </div>
        </div>
      )}

      {/* 向上弹出的统一模型选择器 */}
      {modelMenuOpen && (
        <div
          className="assistant-up-popover assistant-up-popover-left"
          role="menu"
          aria-label="选择 AI 模型"
        >
          <div className="assistant-at-head">
            <span>{runMode ? '选择本次任务模型' : '选择对话模型'}</span>
          </div>
          <div className="assistant-at-list">
            <button
              type="button"
              className={`assistant-up-item ${selectedModelId === '' ? 'is-selected' : ''}`}
              onClick={() => {
                onSelectModel('');
                setModelMenuOpen(false);
              }}
            >
              <span className="assistant-up-item-main">
                <span className="assistant-up-item-title">跟随默认</span>
                <span className="assistant-up-item-sub">
                  {defaultModelName || '暂未配置默认模型'}
                </span>
              </span>
              {selectedModelId === '' && <Check size={13} className="assistant-up-check" />}
            </button>
            {models.map((m) => (
              <button
                key={m.id}
                type="button"
                className={`assistant-up-item ${selectedModelId === m.id ? 'is-selected' : ''}`}
                onClick={() => {
                  onSelectModel(m.id);
                  setModelMenuOpen(false);
                }}
              >
                <span className="assistant-up-item-main">
                  <span className="assistant-up-item-title">{m.name}</span>
                  <span className="assistant-up-item-sub">
                    {m.modelName || (m.protocol === 'local-cli' ? '本地 CLI 默认模型' : m.baseUrl)}
                  </span>
                </span>
                {selectedModelId === m.id && <Check size={13} className="assistant-up-check" />}
              </button>
            ))}
          </div>
          <div className="assistant-up-footer">
            <button
              type="button"
              className="assistant-up-footer-btn"
              onClick={() => {
                setModelMenuOpen(false);
                onOpenModelSettings();
              }}
            >
              <Settings size={12} />
              <span>管理模型与本地 CLI…</span>
            </button>
          </div>
        </div>
      )}

      {/* 向上弹出的协作模式与上下文偏好菜单 */}
      {modeMenuOpen && showMainControls && (
        <div
          className="assistant-up-popover assistant-up-popover-right"
          role="menu"
          aria-label="执行与上下文选项"
        >
          <div className="assistant-at-head">
            <span>协作模式与上下文</span>
          </div>
          <div className="assistant-mode-menu-body">
            <button
              type="button"
              className={`assistant-up-item ${autoExecute ? 'is-selected' : ''}`}
              onClick={() => onChangeAutoExecute?.(true)}
            >
              <span className="assistant-up-item-main">
                <span className="row" style={{ gap: 5 }}>
                  <Zap size={12} />
                  <span className="assistant-up-item-title">自动执行</span>
                </span>
                <span className="assistant-up-item-sub">AI 返回作品修改指令时立即执行（可撤销）</span>
              </span>
              {autoExecute && <Check size={13} className="assistant-up-check" />}
            </button>
            <button
              type="button"
              className={`assistant-up-item ${!autoExecute ? 'is-selected' : ''}`}
              onClick={() => onChangeAutoExecute?.(false)}
            >
              <span className="assistant-up-item-main">
                <span className="row" style={{ gap: 5 }}>
                  <Shield size={12} />
                  <span className="assistant-up-item-title">需我确认</span>
                </span>
                <span className="assistant-up-item-sub">展示变更对比，点击确认后再写入作品</span>
              </span>
              {!autoExecute && <Check size={13} className="assistant-up-check" />}
            </button>

            {hasActiveBook && <div className="assistant-mode-divider" />}

            {hasActiveBook && (
              <label className="assistant-mode-check-row">
                <input
                  type="checkbox"
                  checked={includeContext}
                  onChange={(e) => onChangeIncludeContext?.(e.target.checked)}
                />
                <BookOpen size={12} />
                <span>附带第 {activeChapterNumber} 章上下文</span>
              </label>
            )}

            {hasActiveBook && contextBudget && (
              <div
                className="assistant-mode-budget-row"
                title={`本轮估算上下文约 ${contextBudget.estimatedTokens.toLocaleString()} tokens / 模型窗口 ${contextBudget.modelWindow.toLocaleString()} tokens`}
              >
                <span>上下文占用</span>
                <div className={`assistant-budget-pill is-${contextBudget.level}`}>
                  <span>
                    ~{(contextBudget.estimatedTokens / 1000).toFixed(1)}k /{' '}
                    {Math.round(contextBudget.modelWindow / 1000)}k
                  </span>
                  <span className="assistant-budget-track">
                    <span
                      className="assistant-budget-fill"
                      style={{ width: `${Math.max(4, contextBudget.ratioPct)}%` }}
                    />
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 一体化圆角悬浮问答卡片 */}
      <div className="assistant-composer-card">
        {showMainControls && hasActiveBook && contextPins.length > 0 && (
          <div className="assistant-composer-pins">
            {contextPins.map((pin) => (
              <span key={pin.id} className="assistant-pin-pill">
                <span>@{pin.label}</span>
                <button
                  type="button"
                  className="assistant-pin-remove"
                  aria-label={`移除引用 ${pin.label}`}
                  onClick={() => onRemoveContextPin?.(pin.id)}
                >
                  <X size={10} />
                </button>
              </span>
            ))}
          </div>
        )}

        <textarea
          ref={inputRef}
          className="assistant-input-clean"
          rows={1}
          placeholder={placeholder}
          value={input}
          onChange={(e) => onInputChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && (atPickerOpen || modelMenuOpen || modeMenuOpen)) {
              e.preventDefault();
              closeAllMenus();
              return;
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              handleTriggerSubmit();
            }
          }}
        />

        <div className="assistant-composer-controls">
          <div className="assistant-composer-left">
            {showMainControls && hasActiveBook && (
              <button
                type="button"
                className={`assistant-ctrl-icon-btn ${atPickerOpen ? 'is-active' : ''}`}
                onClick={() => {
                  onToggleAtPicker?.(!atPickerOpen);
                  setModelMenuOpen(false);
                  setModeMenuOpen(false);
                }}
                title="引用章节、角色、伏笔或资料（输入 @ 亦可触发）"
                aria-label="添加上下文引用"
              >
                <Plus size={15} />
              </button>
            )}

            <button
              type="button"
              className={`assistant-ctrl-pill ${modelMenuOpen ? 'is-active' : ''}`}
              onClick={() => {
                if (models.length === 0) {
                  onOpenModelSettings();
                  return;
                }
                setModelMenuOpen((v) => !v);
                setModeMenuOpen(false);
                onToggleAtPicker?.(false);
              }}
              title={
                activeModel
                  ? `当前模型：${activeModel.name}${activeModel.modelName ? `（${activeModel.modelName}）` : ''}`
                  : '点击配置 AI 模型'
              }
            >
              <Sparkles size={13} className="assistant-ctrl-sparkle" />
              <span className="assistant-ctrl-pill-label">{activeModelShortLabel}</span>
              <ChevronDown size={12} className="assistant-ctrl-chevron" />
            </button>
          </div>

          <div className="assistant-composer-right">
            {showMainControls && (
              <button
                type="button"
                className={`assistant-ctrl-pill ${modeMenuOpen ? 'is-active' : ''}`}
                onClick={() => {
                  setModeMenuOpen((v) => !v);
                  setModelMenuOpen(false);
                  onToggleAtPicker?.(false);
                }}
                title={
                  autoExecute
                    ? '自动执行模式（点击切换协作模式与上下文设置）'
                    : '操作前确认模式（点击切换协作模式与上下文设置）'
                }
              >
                {autoExecute ? (
                  <Zap size={12} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                ) : (
                  <Shield size={12} style={{ flexShrink: 0 }} />
                )}
                <span className="assistant-ctrl-pill-label">{autoExecute ? '自动' : '确认'}</span>
                <ChevronDown size={12} className="assistant-ctrl-chevron" />
              </button>
            )}

            {runMode && !isStreaming && runMode.canContinue && !input.trim() && (
              <button
                type="button"
                className="assistant-ctrl-pill"
                style={{ color: 'var(--accent)' }}
                onClick={runMode.onContinue}
                title={runMode.continueLabel}
              >
                <Play size={11} />
                <span className="assistant-ctrl-pill-label">{runMode.continueLabel}</span>
              </button>
            )}

            {runMode && !isStreaming && runMode.canRetry && !input.trim() && (
              <button
                type="button"
                className="assistant-ctrl-pill"
                style={{
                  color: 'var(--accent)',
                  background: 'var(--accent-soft)',
                }}
                onClick={runMode.onRetry}
                title={runMode.retryLabel}
              >
                <RotateCw size={11} />
                <span className="assistant-ctrl-pill-label">{runMode.retryLabel}</span>
              </button>
            )}

            {isStreaming ? (
              <button
                type="button"
                className="assistant-send-circle is-stop"
                onClick={onStop}
                title={stopTitle}
                aria-label={stopTitle}
              >
                <Square size={11} fill="currentColor" />
              </button>
            ) : (
              <button
                type="button"
                className="assistant-send-circle"
                disabled={!input.trim()}
                onClick={handleTriggerSubmit}
                title={sendTitle}
                aria-label={sendTitle}
              >
                <ArrowRight size={15} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

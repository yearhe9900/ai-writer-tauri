import { useEffect, useState } from 'react';
import { Check, Eye, Lock, RotateCcw, ShieldCheck } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { PromptModuleKey } from '../types/novel';
import {
  PROMPT_MODULE_SPEC_MAP,
  PROMPT_MODULE_SPECS,
  promptTemplateKey,
  resolvePromptTemplate,
  WritingLang,
} from '../utils/promptTemplates';
import { formatShortDate } from '../utils/format';

export function PromptTemplatesPanel() {
  const {
    books,
    activeBookId,
    settings,
    upsertGlobalPromptTemplate,
    resetGlobalPromptTemplate,
    upsertBookPromptTemplate,
    resetBookPromptTemplate,
  } = useAppStore();

  const activeBook = books.find((b) => b.id === activeBookId);
  const [scope, setScope] = useState<'global' | 'book'>(activeBook ? 'book' : 'global');
  const [lang, setLang] = useState<WritingLang>(
    activeBook?.setup.writingLanguage === 'en' ? 'en' : 'zh',
  );
  const [selectedKey, setSelectedKey] = useState<PromptModuleKey>('draft');
  const [showContract, setShowContract] = useState(false);
  const [showPreview, setShowPreview] = useState(false);

  const effectiveScope: 'global' | 'book' = scope === 'book' && activeBook ? 'book' : 'global';
  const mapKey = promptTemplateKey(selectedKey, lang);
  const globalOverride = settings.promptTemplates?.[mapKey];
  const bookOverride = activeBook?.promptTemplates?.[mapKey];

  const resolved = resolvePromptTemplate(
    selectedKey,
    lang,
    settings.promptTemplates,
    effectiveScope === 'book' ? activeBook?.promptTemplates : undefined,
  );
  const spec = PROMPT_MODULE_SPEC_MAP[selectedKey];

  const [roleToneDraft, setRoleToneDraft] = useState(resolved.roleTone);
  const [guidanceDraft, setGuidanceDraft] = useState(resolved.customGuidance);

  useEffect(() => {
    const targetOverride = effectiveScope === 'book' ? bookOverride : globalOverride;
    if (targetOverride) {
      setRoleToneDraft(targetOverride.roleTone ?? '');
      setGuidanceDraft(targetOverride.customGuidance);
    } else if (effectiveScope === 'book' && globalOverride) {
      setRoleToneDraft(globalOverride.roleTone ?? '');
      setGuidanceDraft(globalOverride.customGuidance);
    } else {
      setRoleToneDraft('');
      setGuidanceDraft(spec.defaultGuidance[lang]);
    }
  }, [selectedKey, lang, effectiveScope, bookOverride, globalOverride, spec]);

  const hasCurrentScopeOverride = Boolean(
    effectiveScope === 'book' ? bookOverride : globalOverride,
  );

  const previewResolved = resolvePromptTemplate(
    selectedKey,
    lang,
    effectiveScope === 'global'
      ? {
          ...(settings.promptTemplates ?? {}),
          [mapKey]: {
            customGuidance: guidanceDraft,
            roleTone: roleToneDraft,
            updatedAt: new Date().toISOString(),
          },
        }
      : settings.promptTemplates,
    effectiveScope === 'book'
      ? {
          ...(activeBook?.promptTemplates ?? {}),
          [mapKey]: {
            customGuidance: guidanceDraft,
            roleTone: roleToneDraft,
            updatedAt: new Date().toISOString(),
          },
        }
      : undefined,
  );

  const handleSave = () => {
    if (effectiveScope === 'book' && activeBook) {
      upsertBookPromptTemplate(activeBook.id, selectedKey, lang, {
        customGuidance: guidanceDraft.trim(),
        roleTone: roleToneDraft.trim() || undefined,
      });
    } else {
      upsertGlobalPromptTemplate(selectedKey, lang, {
        customGuidance: guidanceDraft.trim(),
        roleTone: roleToneDraft.trim() || undefined,
      });
    }
  };

  const handleReset = () => {
    if (effectiveScope === 'book' && activeBook) {
      resetBookPromptTemplate(activeBook.id, selectedKey, lang);
    } else {
      resetGlobalPromptTemplate(selectedKey, lang);
    }
  };

  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="row-between" style={{ flexWrap: 'wrap', gap: 8 }}>
        <div className="row" style={{ gap: 6 }}>
          <button
            type="button"
            className={`btn btn-sm ${effectiveScope === 'global' ? 'btn-primary' : ''}`}
            onClick={() => setScope('global')}
          >
            全局默认
          </button>
          <button
            type="button"
            className={`btn btn-sm ${effectiveScope === 'book' ? 'btn-primary' : ''}`}
            disabled={!activeBook}
            title={activeBook ? `仅作用于《${activeBook.title}》` : '请先在书房打开一部作品'}
            onClick={() => setScope('book')}
          >
            当前作品{activeBook ? `《${activeBook.title}》` : '（未打开）'}
          </button>
        </div>

        <div className="row" style={{ gap: 6 }}>
          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>模板写作语言：</span>
          <button
            type="button"
            className={`btn btn-sm ${lang === 'zh' ? 'btn-primary' : ''}`}
            onClick={() => setLang('zh')}
          >
            中文 (zh)
          </button>
          <button
            type="button"
            className={`btn btn-sm ${lang === 'en' ? 'btn-primary' : ''}`}
            onClick={() => setLang('en')}
          >
            English (en)
          </button>
        </div>
      </div>

      <div
        style={{
          fontSize: 12,
          color: 'var(--text-secondary)',
          background: 'var(--bg-elevated)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 8,
          padding: '8px 12px',
          lineHeight: 1.55,
        }}
      >
        优先级：<strong>当前作品覆盖 &gt; 全局覆盖 &gt; 内置默认</strong>。每个 AI 模块均锁定了
        <strong>作品信息强绑定</strong>与<strong>不可变硬性边界</strong>，你只能调整补充创作指导与角色侧重，不会破坏作品设定锚定、防剧透隔离或 JSON 输出格式。
      </div>

      <div className="prompt-tpl-layout">
        <div className="prompt-tpl-sidebar">
          {PROMPT_MODULE_SPECS.map((item) => {
            const k = promptTemplateKey(item.key, lang);
            const hasBook = Boolean(activeBook?.promptTemplates?.[k]);
            const hasGlobal = Boolean(settings.promptTemplates?.[k]);
            const active = item.key === selectedKey;
            return (
              <button
                key={item.key}
                type="button"
                className={`prompt-tpl-nav-item ${active ? 'active' : ''}`}
                onClick={() => {
                  setSelectedKey(item.key);
                  setShowContract(false);
                  setShowPreview(false);
                }}
              >
                <div className="row-between" style={{ gap: 4 }}>
                  <span className="prompt-tpl-nav-title">{item.label}</span>
                  {hasBook ? (
                    <span className="badge badge-accent" style={{ fontSize: 10 }}>
                      作品
                    </span>
                  ) : hasGlobal ? (
                    <span className="badge badge-ok" style={{ fontSize: 10 }}>
                      全局
                    </span>
                  ) : null}
                </div>
                <span className="prompt-tpl-nav-stage">{item.stageBadge}</span>
              </button>
            );
          })}
        </div>

        <div className="prompt-tpl-detail stack" style={{ gap: 12 }}>
          <div className="card stack" style={{ padding: 12, gap: 6 }}>
            <div className="row-between" style={{ gap: 8 }}>
              <strong style={{ fontSize: 14 }}>{spec.label}</strong>
              <span
                className={`badge ${
                  resolved.source === 'book'
                    ? 'badge-accent'
                    : resolved.source === 'global'
                      ? 'badge-ok'
                      : ''
                }`}
              >
                当前生效：
                {resolved.source === 'book'
                  ? '作品覆盖'
                  : resolved.source === 'global'
                    ? '全局覆盖'
                    : '内置默认'}
              </span>
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
              {spec.summary}
            </div>
            {resolved.updatedAt && (
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                最近修改：{formatShortDate(resolved.updatedAt)}
              </div>
            )}
          </div>

          <div className="card stack" style={{ padding: 12, gap: 8 }}>
            <div className="row-between">
              <div className="row" style={{ gap: 6 }}>
                <Lock size={13} style={{ color: 'var(--accent)' }} />
                <strong style={{ fontSize: 12 }}>强制绑定的当前作品信息（自动注入）</strong>
              </div>
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                {spec.requiredContexts.length} 项权威上下文
              </span>
            </div>
            <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
              {spec.requiredContexts.map((ctx) => (
                <span key={ctx} className="prompt-ctx-chip">
                  {ctx}
                </span>
              ))}
            </div>
          </div>

          <div className="card stack" style={{ padding: 12, gap: 8 }}>
            <div className="row-between">
              <div className="row" style={{ gap: 6 }}>
                <ShieldCheck size={14} style={{ color: 'var(--forest)' }} />
                <strong style={{ fontSize: 12 }}>不可变硬性边界（系统锁定，无法删除）</strong>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setShowContract((v) => !v)}
              >
                {showContract ? '收起边界' : '查看锁定规则'}
              </button>
            </div>
            {showContract && (
              <pre className="prompt-readonly-pre">{spec.immutableContract[lang]}</pre>
            )}
          </div>

          <div className="card stack" style={{ padding: 12, gap: 10 }}>
            <div>
              <label className="field-label">
                补充角色侧重（可选 · 追加在内置角色之后，不覆盖硬性约束）
              </label>
              <input
                className="input"
                placeholder={
                  lang === 'en'
                    ? 'e.g. Literary maritime noir voice, restrained dialogue'
                    : '例如：冷峻克制的古风悬疑笔法，注重环境细节与潜台词'
                }
                value={roleToneDraft}
                onChange={(e) => setRoleToneDraft(e.target.value)}
              />
            </div>

            <div>
              <label className="field-label">
                本模块创作指导（可编辑 · 保存至
                {effectiveScope === 'book' && activeBook
                  ? `《${activeBook.title}》`
                  : '全局默认'}
                ）
              </label>
              <textarea
                className="textarea"
                rows={4}
                value={guidanceDraft}
                onChange={(e) => setGuidanceDraft(e.target.value)}
                placeholder="输入该模块的补充写作/审稿/修稿指导…"
              />
            </div>

            <div className="row-between" style={{ flexWrap: 'wrap', gap: 8 }}>
              <div className="row" style={{ gap: 6 }}>
                <button type="button" className="btn btn-primary btn-sm" onClick={handleSave}>
                  <Check size={13} />
                  保存至{effectiveScope === 'book' ? '当前作品' : '全局默认'}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={!hasCurrentScopeOverride}
                  onClick={handleReset}
                >
                  <RotateCcw size={13} />
                  {effectiveScope === 'book' ? '清除作品覆盖' : '恢复内置默认'}
                </button>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setShowPreview((v) => !v)}
              >
                <Eye size={13} />
                {showPreview ? '隐藏合成预览' : '预览最终系统提示词'}
              </button>
            </div>

            {showPreview && (
              <div className="stack" style={{ gap: 4 }}>
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  实际发送给模型的 System Prompt（不含运行时动态注入的作品上下文与正文本身）：
                </span>
                <pre className="prompt-readonly-pre">{previewResolved.effectiveSystemPrompt}</pre>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

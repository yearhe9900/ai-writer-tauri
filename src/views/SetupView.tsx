import { useState } from 'react';
import { ChevronDown, ChevronRight, Lock, Plus, Sparkles, Trash2, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { BookProject, StorySecret } from '../types/novel';
import { SingleFieldPatchPopover } from '../components/SingleFieldPatchPopover';
import { AutoTextarea } from '../components/AutoTextarea';
import { FieldDiff } from '../components/FieldDiff';
import { detectStyleLeaks } from '../utils/styleSample';
import {
  BUILTIN_ANTI_AI_RULES,
  resolveEffectiveAntiAiRuleIds,
} from '../utils/antiAiRules';
import { uid } from '../utils/format';
import { CustomSelect } from '../components/CustomSelect';
import { GenreSelect } from '../components/GenreSelect';

interface Props {
  book: BookProject;
}

export function SetupView({ book }: Props) {
  const {
    updateSetup,
    toggleAntiAiRule,
    addSteeringDirective,
    toggleSteeringDirective,
    deleteSteeringDirective,
    upsertStorySecret,
    deleteStorySecret,
    pushToast,
    setStage,
  } = useAppStore();
  const s = book.setup;
  const activeAntiAiIds = resolveEffectiveAntiAiRuleIds(s.antiAiRuleIds);
  const directives = s.steeringDirectives ?? [];
  const [newDirective, setNewDirective] = useState('');

  const [secretsExpanded, setSecretsExpanded] = useState(book.storySecrets.length > 0);
  const [secTitle, setSecTitle] = useState('');
  const [secFact, setSecFact] = useState('');
  const [secReveal, setSecReveal] = useState(12);
  const [secKnownIds, setSecKnownIds] = useState<string[]>([]);

  const [styleModalOpen, setStyleModalOpen] = useState(false);
  const [sampleText, setSampleText] = useState('');
  const [stylePreview, setStylePreview] = useState<{ text: string; leaks: string[] } | null>(null);

  return (
    <div className="page-scroll">
      <div className="page-inner stack" style={{ gap: 18 }}>
        <div className="page-header" style={{ marginBottom: 4 }}>
          <div>
            <h1 className="page-title">作品设定</h1>
            <p className="page-desc">
              确立作品题材、文风基调与故事秘密边界，为全书定下创作基准。
            </p>
          </div>
          <button
            className="btn btn-primary"
            onClick={() => {
              pushToast('设定已实时保存至本地', 'success');
              setStage('architecture');
            }}
          >
            保存并前往架构
          </button>
        </div>

        <div className="card stack" style={{ padding: 22, gap: 16 }}>
          <div className="grid-2">
            <div>
              <label className="field-label">题材标签</label>
              <GenreSelect
                value={s.genre}
                onChange={(v) => updateSetup(book.id, { genre: v })}
              />
            </div>
            <div>
              <label className="field-label">写作语言（独立于界面语言）</label>
              <CustomSelect
                value={s.writingLanguage}
                onChange={(v) =>
                  updateSetup(book.id, {
                    writingLanguage: v as 'zh' | 'en',
                  })
                }
                options={[
                  { value: 'zh', label: '中文（简体）' },
                  { value: 'en', label: 'English' },
                ]}
              />
            </div>
          </div>

          <div className="grid-2">
            <div>
              <label className="field-label">计划总章数</label>
              <input
                className="input"
                type="number"
                min={1}
                value={s.targetChapters}
                onChange={(e) =>
                  updateSetup(book.id, {
                    targetChapters: Math.max(1, Number(e.target.value) || 1),
                  })
                }
              />
            </div>
            <div>
              <label className="field-label">每章目标字数</label>
              <input
                className="input"
                type="number"
                min={300}
                step={200}
                value={s.wordsPerChapter}
                onChange={(e) =>
                  updateSetup(book.id, {
                    wordsPerChapter: Math.max(300, Number(e.target.value) || 300),
                  })
                }
              />
            </div>
          </div>

          <div>
            <div className="row-between">
              <label className="field-label" style={{ marginBottom: 0 }}>
                一句话梗概（Logline）
              </label>
              <SingleFieldPatchPopover
                fieldLabel="一句话梗概"
                currentText={s.logline}
                onApply={(next) => updateSetup(book.id, { logline: next })}
              />
            </div>
            <AutoTextarea
              minHeight={96}
              maxHeight={260}
              value={s.logline}
              onChange={(e) => updateSetup(book.id, { logline: e.target.value })}
            />
          </div>

          <div>
            <div className="row-between" style={{ flexWrap: 'wrap', gap: 6 }}>
              <label className="field-label" style={{ marginBottom: 0 }}>
                叙述视角与文风约束
              </label>
              <div className="row">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ fontSize: 12, height: 24, padding: '0 8px', whiteSpace: 'nowrap', flexShrink: 0 }}
                  onClick={() => {
                    setStylePreview(null);
                    setStyleModalOpen(true);
                  }}
                >
                  <Sparkles size={12} />
                  从样章提取文风
                </button>
                <SingleFieldPatchPopover
                  fieldLabel="文风约束"
                  currentText={s.styleNotes}
                  onApply={(next) => updateSetup(book.id, { styleNotes: next })}
                />
              </div>
            </div>
            <AutoTextarea
              minHeight={96}
              maxHeight={280}
              value={s.styleNotes}
              onChange={(e) => updateSetup(book.id, { styleNotes: e.target.value })}
            />
          </div>

          <div>
            <label className="field-label">
              本章必现标记（使用独立行 <code>【第N章必现】要求内容</code>）
            </label>
            <AutoTextarea
              minHeight={88}
              maxHeight={240}
              style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}
              placeholder="例如：【第4章必现】红蜡屑与南墙封条的直接比对。"
              value={s.mustAppearRules}
              onChange={(e) => updateSetup(book.id, { mustAppearRules: e.target.value })}
            />
            <div className="field-hint">
              审稿时自动提取对应章号的必现项，并要求在正文中定位证据。
            </div>
          </div>
        </div>

        {/* 去 AI 味表达约束与长期写作叮嘱 */}
        <div className="card stack" style={{ padding: 18, gap: 16 }}>
          <div className="stack" style={{ gap: 8 }}>
            <div className="row-between" style={{ flexWrap: 'wrap', gap: 6 }}>
              <strong style={{ fontSize: 14 }}>去 AI 味表达约束（已选 {activeAntiAiIds.length} 项）</strong>
              <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                仅作用于文字表达与润色，不改变剧情结构与设定事实
              </span>
            </div>
            <div className="anti-ai-grid">
              {BUILTIN_ANTI_AI_RULES.map((rule) => {
                const enabled = activeAntiAiIds.includes(rule.id);
                return (
                  <button
                    key={rule.id}
                    type="button"
                    className={`anti-ai-chip ${enabled ? 'is-enabled' : ''}`}
                    onClick={() => toggleAntiAiRule(book.id, rule.id)}
                  >
                    <div className="anti-ai-chip-title">{rule.label}</div>
                    <div className="anti-ai-chip-desc">{rule.shortDesc}</div>
                  </button>
                );
              })}
            </div>
          </div>

          <div
            className="stack"
            style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 14, gap: 8 }}
          >
            <div className="row-between" style={{ flexWrap: 'wrap', gap: 6 }}>
              <strong style={{ fontSize: 14 }}>
                长期写作叮嘱（{directives.filter((d) => d.enabled).length} / {directives.length} 条生效中）
              </strong>
              <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                以最高优先级注入后续每章起草、审稿与蓝图规划，随时可开关
              </span>
            </div>

            {directives.length > 0 && (
              <div className="stack" style={{ gap: 6 }}>
                {directives.map((d) => (
                  <div
                    key={d.id}
                    className="row-between"
                    style={{
                      padding: '8px 10px',
                      borderRadius: 7,
                      background: 'var(--bg-elevated)',
                      gap: 8,
                    }}
                  >
                    <label
                      className="row"
                      style={{
                        gap: 8,
                        cursor: 'pointer',
                        fontSize: 12.5,
                        color: d.enabled ? 'var(--text-primary)' : 'var(--text-muted)',
                        textDecoration: d.enabled ? 'none' : 'line-through',
                        flex: 1,
                        minWidth: 0,
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={d.enabled}
                        onChange={() => toggleSteeringDirective(book.id, d.id)}
                      />
                      <span>{d.text}</span>
                    </label>
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon btn-sm"
                      style={{ width: 24, height: 24 }}
                      onClick={() => deleteSteeringDirective(book.id, d.id)}
                      aria-label="删除叮嘱"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="row" style={{ gap: 8 }}>
              <input
                className="input"
                placeholder="例如：主角对白保持冷淡克制，不解释动机；章末避免用突然响起的敲门声收尾…"
                value={newDirective}
                onChange={(e) => setNewDirective(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newDirective.trim()) {
                    e.preventDefault();
                    addSteeringDirective(book.id, newDirective);
                    setNewDirective('');
                  }
                }}
              />
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!newDirective.trim()}
                onClick={() => {
                  addSteeringDirective(book.id, newDirective);
                  setNewDirective('');
                }}
              >
                <Plus size={13} />
                添加叮嘱
              </button>
            </div>
          </div>
        </div>

        {/* 故事秘密与视角信息差隔离（默认无数据时折叠） */}
        <div className="card" style={{ padding: 18 }}>
          <button
            type="button"
            className="btn btn-ghost"
            style={{ width: '100%', justifyContent: 'space-between', padding: 0, height: 'auto' }}
            onClick={() => setSecretsExpanded((v) => !v)}
          >
            <span className="row">
              {secretsExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              <Lock size={14} style={{ color: 'var(--accent)' }} />
              <strong style={{ fontSize: 14 }}>
                故事秘密与视角信息差隔离
                {book.storySecrets.length > 0 ? `（${book.storySecrets.length} 条）` : ''}
              </strong>
            </span>
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              计划揭晓 ≠ 角色知情 · 防剧透守卫
            </span>
          </button>

          {secretsExpanded && (
            <div className="stack" style={{ marginTop: 14, gap: 12 }}>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                保护规则：即使已到「计划揭晓章」或「读者已知章」，只要当前视角角色不在知情名单内，写稿与蓝图检查都会严格守住视角边界。
              </div>

              {book.storySecrets.map((sec) => (
                <div
                  key={sec.id}
                  style={{
                    border: '1px solid var(--border-subtle)',
                    borderRadius: 8,
                    padding: 12,
                    background: 'var(--bg-elevated)',
                  }}
                >
                  <div className="row-between">
                    <div className="row" style={{ flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: 13 }}>{sec.title}</strong>
                      <span className="badge badge-ochre">计划第 {sec.revealChapter} 章揭晓</span>
                      {sec.readerRevealedChapter && (
                        <span className="badge badge-neutral">
                          读者第 {sec.readerRevealedChapter} 章已知
                        </span>
                      )}
                    </div>
                    <button
                      className="btn btn-ghost btn-icon btn-sm"
                      onClick={() => deleteStorySecret(book.id, sec.id)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', margin: '6px 0' }}>
                    {sec.fact}
                  </div>
                  <div className="row" style={{ flexWrap: 'wrap', fontSize: 11 }}>
                    <span style={{ color: 'var(--text-muted)' }}>知情角色：</span>
                    {Object.entries(sec.knownBy).length ? (
                      Object.entries(sec.knownBy).map(([cid, chNum]) => {
                        const c = book.characters.find((x) => x.id === cid);
                        return (
                          <span key={cid} className="badge badge-accent">
                            {c?.name ?? cid}（第 {chNum} 章起）
                          </span>
                        );
                      })
                    ) : (
                      <span className="badge badge-vermilion">暂无角色知情</span>
                    )}
                  </div>
                </div>
              ))}

              <div
                className="stack"
                style={{
                  borderTop: '1px solid var(--border-subtle)',
                  paddingTop: 12,
                  gap: 8,
                }}
              >
                <div className="grid-2">
                  <input
                    className="input"
                    placeholder="秘密标题（例如：怀表坐标指向旧浮标）"
                    value={secTitle}
                    onChange={(e) => setSecTitle(e.target.value)}
                  />
                  <div className="row">
                    <span style={{ fontSize: 12, whiteSpace: 'nowrap' }}>计划揭晓章：</span>
                    <input
                      className="input"
                      type="number"
                      min={1}
                      value={secReveal}
                      onChange={(e) => setSecReveal(Number(e.target.value) || 1)}
                    />
                  </div>
                </div>
                <textarea
                  className="textarea"
                  rows={2}
                  placeholder="真相事实描述（未授权角色视角绝不注入）"
                  value={secFact}
                  onChange={(e) => setSecFact(e.target.value)}
                />
                <div className="row" style={{ flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>初始知情角色：</span>
                  {book.characters.map((c) => {
                    const active = secKnownIds.includes(c.id);
                    return (
                      <button
                        key={c.id}
                        type="button"
                        className={`btn btn-sm ${active ? 'btn-primary' : ''}`}
                        onClick={() =>
                          setSecKnownIds((prev) =>
                            active ? prev.filter((id) => id !== c.id) : [...prev, c.id],
                          )
                        }
                      >
                        {c.name}
                      </button>
                    );
                  })}
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  style={{ alignSelf: 'flex-start' }}
                  disabled={!secTitle.trim() || !secFact.trim()}
                  onClick={() => {
                    const knownBy: Record<string, number> = {};
                    secKnownIds.forEach((cid) => {
                      knownBy[cid] = 1;
                    });
                    const secret: StorySecret = {
                      id: uid('sec'),
                      title: secTitle.trim(),
                      fact: secFact.trim(),
                      visibility: 'restricted',
                      revealChapter: secReveal,
                      knownBy,
                    };
                    upsertStorySecret(book.id, secret);
                    setSecTitle('');
                    setSecFact('');
                    setSecKnownIds([]);
                  }}
                >
                  <Plus size={13} />
                  添加受保护秘密
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {styleModalOpen && (
        <div className="overlay-backdrop" onClick={() => setStyleModalOpen(false)}>
          <div className="modal-panel" style={{ width: 620 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">从样章提取文风（带专名防泄漏检测）</h3>
              <button
                className="btn btn-ghost btn-icon btn-sm"
                onClick={() => setStyleModalOpen(false)}
              >
                <X size={16} />
              </button>
            </div>
            <div className="modal-body stack">
              <textarea
                className="textarea"
                rows={6}
                placeholder="粘贴一段参考样章文本（若摘要误混入书中角色名，将触发本地确定性提示）…"
                value={sampleText}
                onChange={(e) => setSampleText(e.target.value)}
              />
              <button
                className="btn btn-primary btn-sm"
                style={{ alignSelf: 'flex-start' }}
                disabled={!sampleText.trim()}
                onClick={() => {
                  const summary =
                    '叙事节拍偏紧，多以感官细节和器物动作承接情绪转折；对话简短克制，避免直接点破角色沈青或林砚的内心活动。';
                  const leaks = detectStyleLeaks(
                    summary,
                    book.characters.map((c) => c.name).concat([book.title, '林砚']),
                  );
                  setStylePreview({ text: summary, leaks });
                }}
              >
                分析样章文风（Mock）
              </button>

              {stylePreview && (
                <div className="stack" style={{ gap: 8 }}>
                  {stylePreview.leaks.length > 0 && (
                    <div
                      style={{
                        fontSize: 12,
                        color: 'var(--vermilion)',
                        background: 'var(--vermilion-soft)',
                        padding: '8px 10px',
                        borderRadius: 6,
                      }}
                    >
                      专名泄漏提示：检测到疑似专有名词 <strong>{stylePreview.leaks.join('、')}</strong>，建议手工剥离后再应用。
                    </div>
                  )}
                  <FieldDiff oldText={s.styleNotes} newText={stylePreview.text} label="文风对比预览" />
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button className="btn" onClick={() => setStyleModalOpen(false)}>
                关闭
              </button>
              <button
                className="btn btn-primary"
                disabled={!stylePreview}
                onClick={() => {
                  if (!stylePreview) return;
                  updateSetup(book.id, { styleNotes: stylePreview.text });
                  setStyleModalOpen(false);
                  pushToast('已应用提取文风到本书设定', 'success');
                }}
              >
                应用到文风
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

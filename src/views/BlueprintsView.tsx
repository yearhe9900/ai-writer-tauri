import { useState } from 'react';
import {
  AlertTriangle,
  Layers,
  Lock,
  PenLine,
  Plus,
  ShieldCheck,
  Sparkles,
  Unlock,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { BookProject } from '../types/novel';
import { FieldDiff } from '../components/FieldDiff';
import { SingleFieldPatchPopover } from '../components/SingleFieldPatchPopover';
import { AutoTextarea } from '../components/AutoTextarea';
import { CustomSelect } from '../components/CustomSelect';

interface Props {
  book: BookProject;
}

export function BlueprintsView({ book }: Props) {
  const {
    settings,
    rippleDraft,
    setRippleModalOpen,
    setBatchModalOpen,
    addBlueprint,
    updateBlueprint,
    dismissBlueprintWarning,
    resolveBlueprintSuggestion,
    openAssistantForBlueprintCheck,
    startDraftGeneration,
    deferThread,
    updateThread,
    setStage,
    setActiveChapterNumber,
    ensureChapter,
  } = useAppStore();

  const [selectedNum, setSelectedNum] = useState<number>(
    book.blueprints[2]?.chapterNumber ?? book.blueprints[0]?.chapterNumber ?? 1,
  );
  const [writePopoverOpen, setWritePopoverOpen] = useState(false);
  const [modelId, setModelId] = useState(settings.routing.drafting || settings.defaultModelId);
  const [authorNote, setAuthorNote] = useState('');
  const [simulateFail, setSimulateFail] = useState(false);

  const selectedBp =
    book.blueprints.find((b) => b.chapterNumber === selectedNum) ?? book.blueprints[0] ?? null;

  const dueThreads = selectedBp
    ? book.threads.filter((t) => t.status !== 'resolved' && t.dueChapter <= selectedBp.chapterNumber)
    : [];

  const pendingBpSuggestions = book.blueprintSuggestions.filter((s) => s.status === 'pending');

  return (
    <div className="split-list-detail">
      <div className="list-pane">
        <div className="list-pane-header">
          <strong style={{ fontSize: 13 }}>
            章节蓝图{book.blueprints.length > 0 ? ` (${book.blueprints.length})` : ''}
          </strong>
          <button
            className="btn btn-sm btn-primary"
            onClick={() => {
              const next = addBlueprint(book.id);
              setSelectedNum(next);
            }}
          >
            <Plus size={13} />
            新增
          </button>
        </div>

        <div className="list-pane-scroll">
          {book.blueprints.map((bp) => {
            const chapter = book.chapters.find((c) => c.chapterNumber === bp.chapterNumber);
            const activeWarnings = bp.warnings.filter((w) => !w.dismissed).length;
            return (
              <button
                key={bp.chapterNumber}
                className={`list-row ${selectedBp?.chapterNumber === bp.chapterNumber ? 'active' : ''}`}
                onClick={() => {
                  setSelectedNum(bp.chapterNumber);
                  setWritePopoverOpen(false);
                }}
              >
                <div className="list-row-title">
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {bp.locked && <Lock size={11} style={{ marginRight: 4, color: 'var(--ochre)' }} />}
                    第 {bp.chapterNumber} 章 · {bp.title}
                  </span>
                  {activeWarnings > 0 && (
                    <AlertTriangle size={13} style={{ color: 'var(--ochre)', flexShrink: 0 }} />
                  )}
                </div>
                <div className="list-row-meta">
                  {(() => {
                    const statusLabel =
                      chapter?.status === 'finalized'
                        ? '已定稿'
                        : chapter?.status === 'reopened'
                          ? '重开稿'
                          : chapter?.status === 'draft'
                            ? '草稿中'
                            : '待起草';
                    const summaryLine = bp.goal.trim() || bp.conflict.trim();
                    return summaryLine ? (
                      <>
                        <span
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            minWidth: 0,
                          }}
                        >
                          {summaryLine}
                        </span>
                        <span style={{ flexShrink: 0 }}>{statusLabel}</span>
                      </>
                    ) : (
                      <span>{statusLabel}</span>
                    );
                  })()}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <div className="page-scroll">
        {selectedBp ? (
          <div className="page-inner stack" style={{ gap: 16 }}>
            <div className="row-between" style={{ flexWrap: 'wrap', gap: 10 }}>
              <div>
                <div className="row">
                  <h1 className="page-title">第 {selectedBp.chapterNumber} 章蓝图</h1>
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() =>
                      updateBlueprint(book.id, selectedBp.chapterNumber, {
                        locked: !selectedBp.locked,
                      })
                    }
                    title="锁定后区间联动微调将自动跳过本章"
                  >
                    {selectedBp.locked ? <Lock size={13} /> : <Unlock size={13} />}
                    {selectedBp.locked ? '已锁定' : '未锁定'}
                  </button>
                </div>
                <p className="page-desc">
                  规划每章的目标、冲突、转折与章末钩子，支持多章联动微调与视角一致性检查。
                </p>
              </div>
              <div className="row" style={{ flexWrap: 'wrap' }}>
                <button className="btn btn-sm" onClick={() => setRippleModalOpen(true)}>
                  <Layers size={13} />
                  区间联动微调
                  {rippleDraft && (
                    <span className="badge badge-ochre" style={{ padding: '0 5px' }}>
                      待确认
                    </span>
                  )}
                </button>
                <button
                  className="btn btn-sm"
                  onClick={() => openAssistantForBlueprintCheck(book.id, selectedBp.chapterNumber, true)}
                >
                  <ShieldCheck size={14} />
                  AI 检查
                </button>
                <button className="btn btn-sm" onClick={() => setBatchModalOpen(true)}>
                  批量创作
                </button>
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    ensureChapter(book.id, selectedBp.chapterNumber);
                    setActiveChapterNumber(selectedBp.chapterNumber);
                    setStage('chapters');
                  }}
                >
                  <PenLine size={14} />
                  正文
                </button>
                <button
                  className="btn btn-primary btn-sm"
                  onClick={() => setWritePopoverOpen((v) => !v)}
                >
                  <Sparkles size={14} />
                  写第 {selectedBp.chapterNumber} 章
                </button>
              </div>
            </div>

            {pendingBpSuggestions.length > 0 && (
              <div
                className="card stack"
                style={{
                  padding: 14,
                  borderColor: 'var(--accent)',
                  background: 'var(--bg-elevated)',
                  gap: 10,
                }}
              >
                <strong style={{ fontSize: 13 }}>
                  替换定稿 / state-check 后的后续蓝图建议（{pendingBpSuggestions.length} 条）
                </strong>
                {pendingBpSuggestions.map((sug) => (
                  <div key={sug.id} className="stack" style={{ gap: 6 }}>
                    <div style={{ fontSize: 12 }}>
                      <strong>第 {sug.chapterNumber} 章</strong> · 依据第 {sug.sourceFinalChapter} 章定稿：{sug.reason}
                    </div>
                    <FieldDiff oldText={sug.oldText} newText={sug.newText} />
                    <div className="row">
                      <button
                        className="btn btn-primary btn-sm"
                        onClick={() => resolveBlueprintSuggestion(book.id, sug.id, 'accepted')}
                      >
                        接受蓝图修改
                      </button>
                      <button
                        className="btn btn-sm"
                        onClick={() => resolveBlueprintSuggestion(book.id, sug.id, 'dismissed')}
                      >
                        不用
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {writePopoverOpen && (
              <div className="card stack" style={{ padding: 16, borderColor: 'var(--accent)', background: 'var(--bg-elevated)' }}>
                <div className="row-between">
                  <strong style={{ fontSize: 13 }}>写作选项（第 {selectedBp.chapterNumber} 章）</strong>
                  <span className="badge badge-accent">本章需处理 {dueThreads.length} 条线索</span>
                </div>

                {dueThreads.length > 0 && (
                  <div className="stack" style={{ gap: 6 }}>
                    {dueThreads.map((t) => (
                      <div
                        key={t.id}
                        className="row-between"
                        style={{
                          padding: '6px 10px',
                          borderRadius: 6,
                          background: 'var(--bg-surface)',
                          border: '1px solid var(--border-subtle)',
                          fontSize: 12,
                        }}
                      >
                        <span>
                          <strong>{t.title}</strong>（目标第 {t.dueChapter} 章）
                        </span>
                        <div className="row">
                          <button className="btn btn-sm" style={{ height: 22 }} onClick={() => deferThread(book.id, t.id, 1)}>
                            延后1章
                          </button>
                          <button className="btn btn-sm" style={{ height: 22 }} onClick={() => deferThread(book.id, t.id, 3)}>
                            延后3章
                          </button>
                          <button
                            className="btn btn-sm"
                            style={{ height: 22 }}
                            onClick={() =>
                              updateThread(book.id, t.id, {
                                status: 'resolved',
                                resolvedChapter: selectedBp.chapterNumber,
                              })
                            }
                          >
                            已回收
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="grid-2">
                  <div>
                    <label className="field-label">本次使用模型</label>
                    <CustomSelect
                      value={modelId}
                      onChange={setModelId}
                      placeholder="请先在设置中启用模型"
                      options={settings.models
                        .filter((m) => m.enabled !== false)
                        .map((m) => ({
                          value: m.id,
                          label: `${m.name}（窗口 ${m.contextWindow.toLocaleString()}）`,
                        }))}
                    />
                  </div>
                  <div style={{ display: 'flex', alignItems: 'flex-end', paddingBottom: 6 }}>
                    <label className="row" style={{ fontSize: 12, cursor: 'pointer' }}>
                      <input type="checkbox" checked={simulateFail} onChange={(e) => setSimulateFail(e.target.checked)} />
                      模拟中途中断（演示恢复候选卡片）
                    </label>
                  </div>
                </div>
                <input
                  className="input"
                  placeholder="作者临时指导（可选）"
                  value={authorNote}
                  onChange={(e) => setAuthorNote(e.target.value)}
                />
                <div className="row">
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={() => {
                      setWritePopoverOpen(false);
                      startDraftGeneration(book.id, selectedBp.chapterNumber, modelId, authorNote, simulateFail);
                    }}
                  >
                    开始流式起草
                  </button>
                  <button className="btn btn-sm" onClick={() => setWritePopoverOpen(false)}>
                    取消
                  </button>
                </div>
              </div>
            )}

            {selectedBp.warnings
              .filter((w) => !w.dismissed)
              .map((w) => (
                <div
                  key={w.id}
                  style={{
                    border: '1px solid rgba(168, 107, 36, 0.35)',
                    background: 'var(--ochre-soft)',
                    borderRadius: 8,
                    padding: '12px 14px',
                  }}
                >
                  <div className="row-between" style={{ flexWrap: 'wrap', gap: 8 }}>
                    <div className="row" style={{ color: 'var(--ochre)' }}>
                      <AlertTriangle size={15} />
                      <strong style={{ fontSize: 13 }}>{w.message}</strong>
                    </div>
                    <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>依据：{w.basis}</span>
                  </div>
                  <div className="row" style={{ marginTop: 8 }}>
                    <button className="btn btn-sm" onClick={() => dismissBlueprintWarning(book.id, selectedBp.chapterNumber, w.id, 'chapter')}>
                      这是有意安排
                    </button>
                    <button className="btn btn-sm btn-ghost" onClick={() => dismissBlueprintWarning(book.id, selectedBp.chapterNumber, w.id, 'book')}>
                      全书都不再提示
                    </button>
                    <button
                      className="btn btn-sm"
                      onClick={() =>
                        openAssistantForBlueprintCheck(
                          book.id,
                          selectedBp.chapterNumber,
                          false,
                          `针对第 ${selectedBp.chapterNumber} 章的警告「${w.message}」（依据：${w.basis}），请帮我分析原因并给出修改该章蓝图的方案。`,
                        )
                      }
                    >
                      带入 AI 微调
                    </button>
                  </div>
                </div>
              ))}

            {selectedBp.aiCheckResult && (
              <div
                className="card row-between"
                style={{
                  padding: 14,
                  borderLeft: `3px solid ${selectedBp.aiCheckCategory === 'epistemic_leak' ? 'var(--vermilion)' : 'var(--accent)'}`,
                  background: 'var(--bg-elevated)',
                  flexWrap: 'wrap',
                  gap: 10,
                }}
              >
                <div style={{ flex: 1 }}>
                  <div className="row">
                    <span
                      className={`badge ${selectedBp.aiCheckCategory === 'epistemic_leak' ? 'badge-vermilion' : 'badge-accent'}`}
                    >
                      {selectedBp.aiCheckCategory === 'epistemic_leak' ? '视角越界 epistemic_leak' : 'AI 一致性检查'}
                    </span>
                  </div>
                  <div style={{ fontSize: 13, marginTop: 4 }}>{selectedBp.aiCheckResult}</div>
                </div>
                <button
                  className="btn btn-sm"
                  onClick={() =>
                    openAssistantForBlueprintCheck(
                      book.id,
                      selectedBp.chapterNumber,
                      false,
                      `基于第 ${selectedBp.chapterNumber} 章的检查结果：「${selectedBp.aiCheckResult}」，请帮我优化并补全本章蓝图。`,
                    )
                  }
                >
                  带入 AI 微调
                </button>
              </div>
            )}

            <div className="card stack" style={{ padding: 20, gap: 14 }}>
              <div className="grid-2">
                <div>
                  <label className="field-label">章节标题</label>
                  <input
                    className="input"
                    value={selectedBp.title}
                    onChange={(e) => updateBlueprint(book.id, selectedBp.chapterNumber, { title: e.target.value })}
                  />
                </div>
                <div>
                  <label className="field-label">主视角角色（用于故事秘密知情隔离）</label>
                  <CustomSelect
                    value={selectedBp.povCharacterId ?? ''}
                    onChange={(v) => updateBlueprint(book.id, selectedBp.chapterNumber, { povCharacterId: v || undefined })}
                    options={[
                      { value: '', label: '未指定（全员未知保密）' },
                      ...book.characters.map((c) => ({ value: c.id, label: c.name })),
                    ]}
                  />
                </div>
              </div>

              <div className="grid-2">
                <div>
                  <div className="row-between">
                    <label className="field-label" style={{ marginBottom: 0 }}>主角小目标</label>
                    <SingleFieldPatchPopover
                      fieldLabel={`第 ${selectedBp.chapterNumber} 章 · 主角小目标`}
                      currentText={selectedBp.goal}
                      onApply={(next) => updateBlueprint(book.id, selectedBp.chapterNumber, { goal: next })}
                    />
                  </div>
                  <AutoTextarea
                    minHeight={96}
                    maxHeight={260}
                    value={selectedBp.goal}
                    onChange={(e) => updateBlueprint(book.id, selectedBp.chapterNumber, { goal: e.target.value })}
                  />
                </div>
                <div>
                  <div className="row-between">
                    <label className="field-label" style={{ marginBottom: 0 }}>核心冲突</label>
                    <SingleFieldPatchPopover
                      fieldLabel={`第 ${selectedBp.chapterNumber} 章 · 核心冲突`}
                      currentText={selectedBp.conflict}
                      onApply={(next) => updateBlueprint(book.id, selectedBp.chapterNumber, { conflict: next })}
                    />
                  </div>
                  <AutoTextarea
                    minHeight={96}
                    maxHeight={260}
                    value={selectedBp.conflict}
                    onChange={(e) => updateBlueprint(book.id, selectedBp.chapterNumber, { conflict: e.target.value })}
                  />
                </div>
              </div>

              <div className="grid-2">
                <div>
                  <div className="row-between">
                    <label className="field-label" style={{ marginBottom: 0 }}>关键转折</label>
                    <SingleFieldPatchPopover
                      fieldLabel={`第 ${selectedBp.chapterNumber} 章 · 关键转折`}
                      currentText={selectedBp.turningPoint}
                      onApply={(next) => updateBlueprint(book.id, selectedBp.chapterNumber, { turningPoint: next })}
                    />
                  </div>
                  <AutoTextarea
                    minHeight={96}
                    maxHeight={260}
                    value={selectedBp.turningPoint}
                    onChange={(e) => updateBlueprint(book.id, selectedBp.chapterNumber, { turningPoint: e.target.value })}
                  />
                </div>
                <div>
                  <div className="row-between">
                    <label className="field-label" style={{ marginBottom: 0 }}>章末悬念钩子</label>
                    <SingleFieldPatchPopover
                      fieldLabel={`第 ${selectedBp.chapterNumber} 章 · 章末悬念钩子`}
                      currentText={selectedBp.hook}
                      onApply={(next) => updateBlueprint(book.id, selectedBp.chapterNumber, { hook: next })}
                    />
                  </div>
                  <AutoTextarea
                    minHeight={96}
                    maxHeight={260}
                    value={selectedBp.hook}
                    onChange={(e) => updateBlueprint(book.id, selectedBp.chapterNumber, { hook: e.target.value })}
                  />
                </div>
              </div>

              <div className="grid-2">
                <div>
                  <label className="field-label">承接上章钩子（优先兑现旧悬念）</label>
                  <input
                    className="input"
                    placeholder="例如：交代上章结尾失踪怀表的去向或给出实质线索"
                    value={selectedBp.inheritedHook ?? ''}
                    onChange={(e) =>
                      updateBlueprint(book.id, selectedBp.chapterNumber, {
                        inheritedHook: e.target.value,
                      })
                    }
                  />
                </div>
                <div>
                  <label className="field-label">本章读者回报（情绪 / 信息 / 净变化）</label>
                  <input
                    className="input"
                    placeholder="例如：主角识破伪造账页，与反派首次正面交锋占得先机"
                    value={selectedBp.readerPayoff ?? ''}
                    onChange={(e) =>
                      updateBlueprint(book.id, selectedBp.chapterNumber, {
                        readerPayoff: e.target.value,
                      })
                    }
                  />
                </div>
              </div>

              <div>
                <label className="field-label">禁止提前揭示（mustAvoid）</label>
                <input
                  className="input"
                  placeholder="例如：本章视角人物不得提前得知声纳浮标真相"
                  value={selectedBp.mustAvoid ?? ''}
                  onChange={(e) => updateBlueprint(book.id, selectedBp.chapterNumber, { mustAvoid: e.target.value })}
                />
              </div>

              <div>
                <label className="field-label">出场人物</label>
                <div className="row" style={{ flexWrap: 'wrap' }}>
                  {book.characters.map((ch) => {
                    const active = selectedBp.characterIds.includes(ch.id);
                    return (
                      <button
                        key={ch.id}
                        type="button"
                        className={`btn btn-sm ${active ? 'btn-primary' : ''}`}
                        onClick={() => {
                          const nextIds = active
                            ? selectedBp.characterIds.filter((id) => id !== ch.id)
                            : [...selectedBp.characterIds, ch.id];
                          updateBlueprint(book.id, selectedBp.chapterNumber, { characterIds: nextIds });
                        }}
                      >
                        {ch.name}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="field-label">补充备注</label>
                <AutoTextarea
                  minHeight={88}
                  maxHeight={240}
                  value={selectedBp.notes}
                  onChange={(e) => updateBlueprint(book.id, selectedBp.chapterNumber, { notes: e.target.value })}
                />
              </div>
            </div>
          </div>
        ) : (
          <div className="empty-state">暂无章节蓝图</div>
        )}
      </div>
    </div>
  );
}

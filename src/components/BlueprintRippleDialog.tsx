import { useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { BookProject, PendingRippleDraft } from '../types/novel';
import { FieldDiff } from './FieldDiff';
import { CustomSelect } from './CustomSelect';

interface Props {
  book: BookProject;
}

export function BlueprintRippleDialog({ book }: Props) {
  const {
    rippleModalOpen,
    setRippleModalOpen,
    rippleDraft,
    generateRippleDraft,
    toggleRippleField,
    toggleRippleChapter,
    applyRippleDraft,
    discardRippleDraft,
  } = useAppStore();

  const [startChapter, setStartChapter] = useState(
    rippleDraft?.startChapter ?? Math.min(3, book.blueprints[0]?.chapterNumber ?? 1),
  );
  const [endChapter, setEndChapter] = useState(
    rippleDraft?.endChapter ?? Math.min(5, book.blueprints[book.blueprints.length - 1]?.chapterNumber ?? 3),
  );
  const [targetField, setTargetField] = useState<NonNullable<PendingRippleDraft['targetField']>>(
    rippleDraft?.targetField ?? 'all',
  );
  const [instruction, setInstruction] = useState(
    rippleDraft?.instruction ?? '把关键揭秘节奏后移一章，并加强前后章器物呼应',
  );
  const [busy, setBusy] = useState(false);

  if (!rippleModalOpen) return null;

  const seamPrev = book.blueprints.find((b) => b.chapterNumber === startChapter - 1);
  const seamNext = book.blueprints.find((b) => b.chapterNumber === endChapter + 1);

  return (
    <div className="overlay-backdrop" onClick={() => setRippleModalOpen(false)}>
      <div
        className="modal-panel"
        style={{ width: 760, maxHeight: '88vh' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div>
            <h3 className="modal-title">多章蓝图区间联动微调（每批 ≤ 8 章）</h3>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              自动带入前后只读接缝锚点；未接受提案在关闭弹窗后仍会保留，切换作品时自动清空
            </div>
          </div>
          <button
            className="btn btn-ghost btn-icon btn-sm"
            onClick={() => setRippleModalOpen(false)}
          >
            <X size={16} />
          </button>
        </div>

        <div className="modal-body stack" style={{ gap: 14 }}>
          <div className="grid-2">
            <div className="row">
              <div style={{ flex: 1 }}>
                <label className="field-label">起始章</label>
                <input
                  className="input"
                  type="number"
                  min={1}
                  value={startChapter}
                  onChange={(e) => {
                    const v = Math.max(1, Number(e.target.value) || 1);
                    setStartChapter(v);
                    if (endChapter < v) setEndChapter(v);
                  }}
                />
              </div>
              <div style={{ flex: 1 }}>
                <label className="field-label">结束章</label>
                <input
                  className="input"
                  type="number"
                  min={startChapter}
                  max={startChapter + 7}
                  value={endChapter}
                  onChange={(e) => setEndChapter(Math.min(startChapter + 7, Math.max(startChapter, Number(e.target.value) || startChapter)))}
                />
              </div>
            </div>

            <div>
              <label className="field-label">目标字段（锁定其余栏）</label>
              <CustomSelect
                value={targetField}
                onChange={(v) => setTargetField(v as NonNullable<PendingRippleDraft['targetField']>)}
                options={[
                  { value: 'all', label: '全部可编辑叙事栏' },
                  { value: 'conflict', label: '仅：核心冲突' },
                  { value: 'notes', label: '仅：补充备注' },
                  { value: 'goal', label: '仅：主角小目标' },
                  { value: 'turningPoint', label: '仅：关键转折' },
                  { value: 'hook', label: '仅：悬念钩子' },
                ]}
              />
            </div>
          </div>

          <div className="row" style={{ fontSize: 11, color: 'var(--text-muted)', flexWrap: 'wrap' }}>
            <span className="badge badge-neutral">
              前接缝锚点：{seamPrev ? `第 ${seamPrev.chapterNumber} 章 · ${seamPrev.title}` : '无'}
            </span>
            <span className="badge badge-neutral">
              后接缝锚点：{seamNext ? `第 ${seamNext.chapterNumber} 章 · ${seamNext.title}` : '无'}
            </span>
            <span className="badge badge-sage">已定稿 / 锁定章硬跳过</span>
          </div>

          <div>
            <label className="field-label">联动微调指令</label>
            <textarea
              className="textarea"
              rows={2}
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
            />
          </div>

          <div className="row">
            <button
              className="btn btn-primary btn-sm"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                await generateRippleDraft(book.id, startChapter, endChapter, targetField, instruction);
                setBusy(false);
              }}
            >
              <Sparkles size={13} />
              {busy ? '正在生成区间提案…' : '生成联动微调提案'}
            </button>
            {rippleDraft && (
              <button className="btn btn-ghost btn-sm" onClick={discardRippleDraft}>
                放弃当前提案
              </button>
            )}
          </div>

          {rippleDraft && (
            <div className="stack" style={{ gap: 10 }}>
              {rippleDraft.downstreamWarning && (
                <div
                  style={{
                    fontSize: 12,
                    color: 'var(--ochre)',
                    background: 'var(--ochre-soft)',
                    padding: '8px 12px',
                    borderRadius: 6,
                  }}
                >
                  {rippleDraft.downstreamWarning}
                </div>
              )}

              {rippleDraft.proposals.length ? (
                rippleDraft.proposals.map((prop) => {
                  const allChecked = prop.fields.every((f) => f.accepted);
                  const someChecked = prop.fields.some((f) => f.accepted);
                  return (
                    <div key={prop.chapterNumber} className="card stack" style={{ padding: 14, gap: 10 }}>
                      <div className="row-between">
                        <label className="row" style={{ cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={allChecked}
                            ref={(el) => {
                              if (el) el.indeterminate = !allChecked && someChecked;
                            }}
                            onChange={(e) => toggleRippleChapter(prop.chapterNumber, e.target.checked)}
                          />
                          <strong style={{ fontSize: 13 }}>
                            第 {prop.chapterNumber} 章 · {prop.title}
                          </strong>
                        </label>
                        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{prop.reason}</span>
                      </div>

                      {prop.fields.map((f) => (
                        <div key={f.field} style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                          <input
                            type="checkbox"
                            style={{ marginTop: 18 }}
                            checked={f.accepted}
                            onChange={() => toggleRippleField(prop.chapterNumber, f.field)}
                          />
                          <div style={{ flex: 1 }}>
                            <FieldDiff label={f.label} oldText={f.oldText} newText={f.newText} />
                          </div>
                        </div>
                      ))}
                    </div>
                  );
                })
              ) : (
                <div className="empty-state card">所选区间内没有可编辑的未定稿蓝图。</div>
              )}
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button className="btn" onClick={() => setRippleModalOpen(false)}>
            稍后确认（保留提案）
          </button>
          <button
            className="btn btn-primary"
            disabled={!rippleDraft || !rippleDraft.proposals.some((p) => p.fields.some((f) => f.accepted))}
            onClick={applyRippleDraft}
          >
            应用已勾选字段
          </button>
        </div>
      </div>
    </div>
  );
}

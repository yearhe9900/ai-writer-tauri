import { Check, CheckCircle2, Sparkles, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { BookProject } from '../types/novel';
import { SingleFieldPatchPopover } from '../components/SingleFieldPatchPopover';
import { AutoTextarea } from '../components/AutoTextarea';

interface Props {
  book: BookProject;
}

export function ArchitectureView({ book }: Props) {
  const { updateArchitecture, resolveSuggestion, setStage } = useAppStore();
  const a = book.architecture;
  const pendingSuggestions = a.suggestions.filter((s) => s.status === 'pending');

  const sections = [
    {
      key: 'premise' as const,
      confirmKey: 'premiseConfirmed' as const,
      title: '故事前提',
      desc: '核心冲突、悬念引擎与情感驱动力。',
      rows: 5,
    },
    {
      key: 'worldview' as const,
      confirmKey: 'worldviewConfirmed' as const,
      title: '世界观设定',
      desc: '地理环境、时代规则、关键器物与不可违背的现实约束。',
      rows: 6,
    },
    {
      key: 'outline' as const,
      confirmKey: 'outlineConfirmed' as const,
      title: '主线大纲',
      desc: '按卷或幕划分的整体走向。',
      rows: 6,
    },
  ];

  const confirmedCount =
    Number(a.premiseConfirmed) + Number(a.worldviewConfirmed) + Number(a.outlineConfirmed);

  return (
    <div className="page-scroll">
      <div className="page-inner stack" style={{ gap: 18 }}>
        <div className="page-header" style={{ marginBottom: 4 }}>
          <div>
            <h1 className="page-title">故事架构</h1>
            <p className="page-desc">
              梳理故事前提、世界观与主线大纲；确认后的内容将作为全书一致的创作依据。
            </p>
          </div>
          <div className="row">
            <span className="badge badge-accent">已确认 {confirmedCount} / 3 节</span>
            <button className="btn btn-primary" onClick={() => setStage('characters')}>
              前往角色与时间线
            </button>
          </div>
        </div>

        {pendingSuggestions.length > 0 && (
          <div
            className="card stack"
            style={{
              padding: 16,
              background: 'var(--bg-elevated)',
              borderColor: 'rgba(168, 107, 36, 0.35)',
            }}
          >
            <div className="row">
              <Sparkles size={15} style={{ color: 'var(--ochre)' }} />
              <strong style={{ fontSize: 13 }}>
                待确认建议（{pendingSuggestions.length} 条）
              </strong>
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                来自定稿与草稿比对，需作者主动采用
              </span>
            </div>

            {pendingSuggestions.map((sug) => (
              <div
                key={sug.id}
                style={{
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 8,
                  padding: 12,
                  background: 'var(--bg-surface)',
                }}
              >
                <div className="row-between">
                  <div className="row">
                    <span className="badge badge-ochre">
                      {sug.section === 'worldview'
                        ? '世界观'
                        : sug.section === 'character'
                          ? '角色'
                          : sug.section === 'premise'
                            ? '前提'
                            : '大纲'}
                    </span>
                    <strong style={{ fontSize: 13 }}>{sug.title}</strong>
                  </div>
                  {sug.sourceChapter && (
                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      来源：第 {sug.sourceChapter} 章
                    </span>
                  )}
                </div>
                <p style={{ margin: '6px 0', fontSize: 12, color: 'var(--text-secondary)' }}>
                  {sug.reason}
                </p>
                <div
                  style={{
                    fontSize: 12,
                    fontFamily: 'var(--font-serif)',
                    background: 'var(--bg-subtle)',
                    padding: '6px 10px',
                    borderRadius: 6,
                    marginBottom: 8,
                  }}
                >
                  {sug.proposedText}
                </div>
                <div className="row">
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={() => resolveSuggestion(book.id, sug.id, 'accepted')}
                  >
                    <Check size={13} />
                    采纳并写入
                  </button>
                  <button
                    className="btn btn-sm"
                    onClick={() => resolveSuggestion(book.id, sug.id, 'dismissed')}
                  >
                    <X size={13} />
                    忽略
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {sections.map((sec) => {
          const confirmed = a[sec.confirmKey];
          return (
            <div key={sec.key} className="card" style={{ padding: 20 }}>
              <div className="row-between" style={{ marginBottom: 10 }}>
                <div>
                  <div className="row">
                    <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>{sec.title}</h2>
                    {confirmed ? (
                      <span className="badge badge-sage">
                        <CheckCircle2 size={12} />
                        已确认
                      </span>
                    ) : (
                      <span className="badge badge-neutral">待确认</span>
                    )}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                    {sec.desc}
                  </div>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <SingleFieldPatchPopover
                    fieldLabel={sec.title}
                    currentText={a[sec.key]}
                    onApply={(next) => updateArchitecture(book.id, { [sec.key]: next })}
                  />
                  <button
                    className={`btn btn-sm ${confirmed ? '' : 'btn-primary'}`}
                    onClick={() =>
                      updateArchitecture(book.id, {
                        [sec.confirmKey]: !confirmed,
                      })
                    }
                  >
                    {confirmed ? '取消确认' : '确认本节'}
                  </button>
                </div>
              </div>
              <AutoTextarea
                minHeight={sec.key === 'premise' ? 132 : 152}
                maxHeight={420}
                style={{ fontFamily: 'var(--font-serif)', fontSize: 14, lineHeight: 1.85 }}
                value={a[sec.key]}
                onChange={(e) => updateArchitecture(book.id, { [sec.key]: e.target.value })}
                placeholder={`在此撰写${sec.title}……`}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

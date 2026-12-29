import { useState } from 'react';
import { CalendarClock, CheckCircle2, EyeOff, Plus, Trash2 } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { BookProject, ThreadKind, ThreadScheduleKind } from '../types/novel';
import { CustomSelect } from '../components/CustomSelect';

interface Props {
  book: BookProject;
}

const KIND_LABELS: Record<ThreadKind, string> = {
  main: '主线',
  subplot: '支线',
  foreshadow: '伏笔',
};

export function ThreadsView({ book }: Props) {
  const { addThread, updateThread, deferThread, deleteThread } = useAppStore();
  const [filter, setFilter] = useState<'all' | 'open' | 'overdue' | 'resolved'>('all');
  const [creating, setCreating] = useState(false);

  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<ThreadKind>('foreshadow');
  const [scheduleKind, setScheduleKind] = useState<ThreadScheduleKind>('now');
  const [authorIntent, setAuthorIntent] = useState('');
  const [seededChapter, setSeededChapter] = useState(1);
  const [dueChapter, setDueChapter] = useState(6);
  const [description, setDescription] = useState('');

  const currentWriteChapter =
    book.chapters.find((c) => c.status === 'draft' || c.status === 'reopened')
      ?.chapterNumber ??
    book.chapters.length;

  const list = book.threads.filter((t) => {
    if (filter === 'open') return t.status !== 'resolved';
    if (filter === 'overdue') return t.status !== 'resolved' && t.dueChapter <= currentWriteChapter;
    if (filter === 'resolved') return t.status === 'resolved';
    return true;
  });

  return (
    <div className="page-scroll">
      <div className="page-inner stack" style={{ gap: 16 }}>
        <div className="page-header" style={{ marginBottom: 4 }}>
          <div>
            <h1 className="page-title">剧情与伏笔线索</h1>
            <p className="page-desc">
              按到期章节管理线索；当前进度参考第 {currentWriteChapter} 章，到期或逾期线索将优先提示。
            </p>
          </div>
          <button
            className="btn btn-primary"
            onClick={() => setCreating((v) => !v)}
          >
            <Plus size={15} />
            新建线索
          </button>
        </div>

        <div className="row" style={{ flexWrap: 'wrap' }}>
          {(
            [
              ['all', `全部 (${book.threads.length})`],
              ['open', `未回收 (${book.threads.filter((t) => t.status !== 'resolved').length})`],
              [
                'overdue',
                `到期/逾期 (${
                  book.threads.filter(
                    (t) => t.status !== 'resolved' && t.dueChapter <= currentWriteChapter,
                  ).length
                })`,
              ],
              ['resolved', `已回收 (${book.threads.filter((t) => t.status === 'resolved').length})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              className={`btn btn-sm ${filter === key ? 'btn-primary' : ''}`}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>

        {creating && (
          <div className="card stack" style={{ padding: 18 }}>
            <strong style={{ fontSize: 13 }}>新增线索</strong>
            <div className="grid-2">
              <div>
                <label className="field-label">线索名称</label>
                <input
                  className="input"
                  placeholder="例如：旧灯塔顶层的铜铃编号"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">类型</label>
                <CustomSelect
                  value={kind}
                  onChange={(v) => setKind(v as ThreadKind)}
                  options={[
                    { value: 'foreshadow', label: '伏笔' },
                    { value: 'main', label: '主线' },
                    { value: 'subplot', label: '支线' },
                  ]}
                />
              </div>
            </div>
            <div className="grid-2">
              <div>
                <label className="field-label">埋设章节</label>
                <input
                  className="input"
                  type="number"
                  min={1}
                  value={seededChapter}
                  onChange={(e) => setSeededChapter(Number(e.target.value) || 1)}
                />
              </div>
              <div>
                <label className="field-label">计划回收章节</label>
                <input
                  className="input"
                  type="number"
                  min={1}
                  value={dueChapter}
                  onChange={(e) => setDueChapter(Number(e.target.value) || 1)}
                />
              </div>
            </div>
            <div>
              <label className="field-label">说明（表面线索）</label>
              <textarea
                className="textarea"
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>
            <div className="grid-2">
              <div>
                <label className="field-label">调度阶段（防剧透隔离）</label>
                <CustomSelect
                  value={scheduleKind}
                  onChange={(v) => setScheduleKind(v as ThreadScheduleKind)}
                  options={[
                    { value: 'now', label: '当前推进窗口（now）' },
                    { value: 'later', label: '远期暗线（later · 写稿剥离标题与意图）' },
                  ]}
                />
              </div>
              <div>
                <label className="field-label">导演视角意图（可选，隔离保护）</label>
                <input
                  className="input"
                  placeholder="仅蓝图规划/检查可见，不注入未到章正文"
                  value={authorIntent}
                  onChange={(e) => setAuthorIntent(e.target.value)}
                />
              </div>
            </div>
            <div className="row">
              <button
                className="btn btn-primary btn-sm"
                disabled={!title.trim()}
                onClick={() => {
                  addThread(book.id, {
                    title,
                    kind,
                    scheduleKind,
                    authorIntent: authorIntent.trim() || undefined,
                    seededChapter,
                    dueChapter: Math.max(seededChapter, dueChapter),
                    description,
                    status: 'seeded',
                  });
                  setTitle('');
                  setDescription('');
                  setAuthorIntent('');
                  setScheduleKind('now');
                  setCreating(false);
                }}
              >
                保存线索
              </button>
              <button className="btn btn-sm" onClick={() => setCreating(false)}>
                取消
              </button>
            </div>
          </div>
        )}

        <div className="stack" style={{ gap: 10 }}>
          {list.length ? (
            list.map((t) => {
              const isOverdue =
                t.status !== 'resolved' && t.dueChapter <= currentWriteChapter;
              const beyondTarget = t.dueChapter > book.setup.targetChapters;
              return (
                <div key={t.id} className="card" style={{ padding: 16 }}>
                  <div className="row-between" style={{ flexWrap: 'wrap', gap: 10 }}>
                    <div className="row" style={{ flexWrap: 'wrap' }}>
                      <span
                        className={`badge ${
                          t.kind === 'main'
                            ? 'badge-accent'
                            : t.kind === 'foreshadow'
                              ? 'badge-ochre'
                              : 'badge-neutral'
                        }`}
                      >
                        {KIND_LABELS[t.kind]}
                      </span>
                      <strong style={{ fontSize: 14 }}>{t.title}</strong>
                      {t.status === 'resolved' ? (
                        <span className="badge badge-sage">
                          <CheckCircle2 size={12} />
                          已于第 {t.resolvedChapter ?? t.dueChapter} 章回收
                        </span>
                      ) : isOverdue ? (
                        <span className="badge badge-vermilion">到期 / 待处理</span>
                      ) : (
                        <span className="badge badge-neutral">推进中</span>
                      )}
                      {beyondTarget && (
                        <span className="badge badge-vermilion">超出计划总章数</span>
                      )}
                      {t.scheduleKind === 'later' && (
                        <span className="badge badge-neutral" title="写稿期自动剥离标题与导演意图，防剧透">
                          <EyeOff size={11} />
                          远期暗线
                        </span>
                      )}
                    </div>

                    <div className="row" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      <CalendarClock size={13} />
                      <span>
                        埋设：第 {t.seededChapter} 章 → 目标回收：第 {t.dueChapter} 章
                      </span>
                    </div>
                  </div>

                  <p style={{ margin: '8px 0 10px', fontSize: 13, color: 'var(--text-secondary)' }}>
                    {t.description || '暂无说明'}
                  </p>

                  {t.notes && (
                    <div
                      style={{
                        fontSize: 12,
                        color: 'var(--ochre)',
                        background: 'var(--ochre-soft)',
                        padding: '6px 10px',
                        borderRadius: 6,
                        marginBottom: 10,
                      }}
                    >
                      {t.notes}
                    </div>
                  )}

                  <div className="row-between" style={{ flexWrap: 'wrap' }}>
                    <div className="row" style={{ flexWrap: 'wrap' }}>
                      {t.status !== 'resolved' ? (
                        <>
                          <button
                            className="btn btn-sm"
                            onClick={() => deferThread(book.id, t.id, 1)}
                          >
                            延后 1 章
                          </button>
                          <button
                            className="btn btn-sm"
                            onClick={() => deferThread(book.id, t.id, 3)}
                          >
                            延后 3 章
                          </button>
                          <button
                            className="btn btn-sm btn-primary"
                            onClick={() =>
                              updateThread(book.id, t.id, {
                                status: 'resolved',
                                resolvedChapter: currentWriteChapter,
                              })
                            }
                          >
                            确认已回收
                          </button>
                        </>
                      ) : (
                        <button
                          className="btn btn-sm"
                          onClick={() =>
                            updateThread(book.id, t.id, {
                              status: 'active',
                              resolvedChapter: undefined,
                            })
                          }
                        >
                          重新激活
                        </button>
                      )}
                    </div>

                    <button
                      className="btn btn-ghost btn-icon btn-sm"
                      onClick={() => deleteThread(book.id, t.id)}
                      title="删除线索"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              );
            })
          ) : (
            <div className="empty-state card">当前筛选条件下暂无线索</div>
          )}
        </div>
      </div>
    </div>
  );
}

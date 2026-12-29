import { useState } from 'react';
import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  ArrowUpRight,
  CheckCircle2,
  Play,
  RotateCw,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { GenerationRun } from '../types/novel';
import { countChineseAndWords, formatShortDate } from '../utils/format';

function compactStageText(r: GenerationRun): string {
  if (r.phase === 'thinking') {
    return `深度思考中 · ${r.thinkingOutput?.length ?? 0} 字`;
  }
  if (r.phase === 'writing' || r.streamOutput.trim()) {
    return `生成正文中 · ${countChineseAndWords(r.streamOutput)} 字`;
  }
  return '准备上下文并等待响应…';
}

function canRetryTask(r: GenerationRun): boolean {
  return (
    r.status !== 'running' &&
    ['draft', 'batch-draft', 'review', 'revise', 'annotate-batch', 'blueprint-check'].includes(
      r.taskType,
    )
  );
}

function canContinueTask(r: GenerationRun): boolean {
  if (r.status === 'running' || r.status === 'completed') return false;
  return (
    r.taskType === 'draft' ||
    r.taskType === 'batch-draft' ||
    Boolean(r.recoveryCandidate?.trim())
  );
}

export function RunDrawer() {
  const {
    runs,
    runDrawerOpen,
    runDrawerTab,
    setRunDrawerOpen,
    openAssistantForRun,
    cancelRun,
    retryRun,
    continueRun,
    setRunArchived,
    archiveAllHistoryRuns,
    deleteRun,
    clearHistoryRuns,
    openConfirm,
  } = useAppStore();

  const [historyFilter, setHistoryFilter] = useState<'recent' | 'archived'>('recent');

  if (!runDrawerOpen) return null;

  const activeRuns = runs.filter((r) => r.status === 'running');
  const recentHistory = runs.filter((r) => r.status !== 'running' && !r.archived);
  const archivedHistory = runs.filter((r) => r.status !== 'running' && Boolean(r.archived));
  const visibleHistory = historyFilter === 'recent' ? recentHistory : archivedHistory;
  const latestRun = runs[0] ?? null;

  return (
    <div className="drawer-backdrop" onClick={() => setRunDrawerOpen(false)}>
      <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 className="modal-title">运行目录</h3>
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-sm"
            onClick={() => setRunDrawerOpen(false)}
          >
            <X size={16} />
          </button>
        </div>

        <div className="tabs">
          <button
            type="button"
            className={`tab-btn ${runDrawerTab === 'active' ? 'active' : ''}`}
            onClick={() => setRunDrawerOpen(true, 'active')}
          >
            进行中 ({activeRuns.length})
          </button>
          <button
            type="button"
            className={`tab-btn ${runDrawerTab === 'history' ? 'active' : ''}`}
            onClick={() => setRunDrawerOpen(true, 'history')}
          >
            历史 ({recentHistory.length}
            {archivedHistory.length > 0 ? ` + ${archivedHistory.length}归档` : ''})
          </button>
          <button
            type="button"
            className={`tab-btn ${runDrawerTab === 'diagnostics' ? 'active' : ''}`}
            onClick={() => setRunDrawerOpen(true, 'diagnostics')}
          >
            上下文诊断
          </button>
        </div>

        <div className="modal-body stack" style={{ gap: 10 }}>
          {/* 进行中：轻量化任务目录与快捷入口，点击在右侧 AI 助手窗体查看实时思考与正文 */}
          {runDrawerTab === 'active' &&
            (activeRuns.length ? (
              activeRuns.map((r) => (
                <div key={r.id} className="card run-dir-item">
                  <div className="row-between" style={{ gap: 8 }}>
                    <div className="row" style={{ gap: 6, minWidth: 0 }}>
                      <span className="assistant-live-dot" />
                      <strong className="run-dir-title">{r.title}</strong>
                    </div>
                    <span className="run-dir-pct">{r.progress}%</span>
                  </div>

                  <div className="run-dir-meta">
                    <span>{compactStageText(r)}</span>
                    <span>{r.modelName}</span>
                  </div>

                  <div className="progress-track" style={{ height: 4 }}>
                    <div className="progress-fill" style={{ width: `${r.progress}%` }} />
                  </div>

                  <div className="row-between" style={{ marginTop: 2 }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => openAssistantForRun(r.id)}
                    >
                      在 AI 助手窗体查看
                      <ArrowUpRight size={12} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => cancelRun(r.id)}
                    >
                      <Square size={10} />
                      停止
                    </button>
                  </div>
                </div>
              ))
            ) : (
              <div className="empty-state">当前没有运行中的任务</div>
            ))}

          {/* 历史目录：支持归档、删除、查看详情，失败/中断任务直接支持「继续」与「重试」 */}
          {runDrawerTab === 'history' && (
            <>
              <div className="row-between" style={{ flexWrap: 'wrap', gap: 8 }}>
                <div className="row" style={{ gap: 4 }}>
                  <button
                    type="button"
                    className={`btn btn-sm ${historyFilter === 'recent' ? 'btn-primary' : ''}`}
                    onClick={() => setHistoryFilter('recent')}
                  >
                    最近 ({recentHistory.length})
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${historyFilter === 'archived' ? 'btn-primary' : ''}`}
                    onClick={() => setHistoryFilter('archived')}
                  >
                    已归档 ({archivedHistory.length})
                  </button>
                </div>

                <div className="row" style={{ gap: 4 }}>
                  {historyFilter === 'recent' && recentHistory.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={archiveAllHistoryRuns}
                      title="将全部最近历史移入已归档"
                    >
                      <Archive size={12} />
                      全部归档
                    </button>
                  )}
                  {visibleHistory.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{ color: 'var(--vermilion)' }}
                      onClick={() =>
                        openConfirm({
                          title: historyFilter === 'recent' ? '清空最近历史' : '清空已归档记录',
                          message:
                            historyFilter === 'recent'
                              ? `确定清空全部 ${recentHistory.length} 条最近运行历史吗？已归档记录会保留，作品正文不受影响。`
                              : `确定永久删除全部 ${archivedHistory.length} 条已归档记录吗？作品正文不受影响。`,
                          confirmText: '确认清空',
                          danger: true,
                          onConfirm: () => clearHistoryRuns(historyFilter === 'archived'),
                        })
                      }
                    >
                      <Trash2 size={12} />
                      清空
                    </button>
                  )}
                </div>
              </div>

              {visibleHistory.length ? (
                visibleHistory.map((r) => {
                  const isFailedOrCancelled = r.status === 'failed' || r.status === 'cancelled';
                  return (
                    <div key={r.id} className="card run-dir-item">
                      <div className="row-between" style={{ gap: 6 }}>
                        <div className="row" style={{ gap: 6, minWidth: 0 }}>
                          <strong className="run-dir-title">{r.title}</strong>
                          <span
                            className={`badge ${
                              r.status === 'completed'
                                ? 'badge-sage'
                                : r.status === 'failed'
                                  ? 'badge-vermilion'
                                  : 'badge-neutral'
                            }`}
                            style={{ flexShrink: 0 }}
                          >
                            {r.status === 'completed' && <CheckCircle2 size={11} />}
                            {r.status === 'failed' && <AlertCircle size={11} />}
                            {r.status === 'completed'
                              ? '已完成'
                              : r.status === 'failed'
                                ? '中断'
                                : '已取消'}
                          </span>
                        </div>

                        <div className="row" style={{ gap: 2, flexShrink: 0 }}>
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon btn-sm"
                            style={{ width: 26, height: 26 }}
                            title={r.archived ? '移回最近历史' : '归档此记录'}
                            onClick={() => setRunArchived(r.id, !r.archived)}
                          >
                            {r.archived ? <ArchiveRestore size={13} /> : <Archive size={13} />}
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon btn-sm"
                            style={{ width: 26, height: 26, color: 'var(--vermilion)' }}
                            title="删除此记录"
                            onClick={() => deleteRun(r.id)}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>

                      <div className="run-dir-meta">
                        <span>
                          {r.modelName} · {formatShortDate(r.startedAt)}
                        </span>
                        <span>
                          {r.streamOutput.trim()
                            ? `正文 ${countChineseAndWords(r.streamOutput).toLocaleString()} 字`
                            : r.thinkingOutput
                              ? `思考 ${r.thinkingOutput.length.toLocaleString()} 字`
                              : ''}
                        </span>
                      </div>

                      {r.errorMessage && (
                        <div className="run-dir-error">{r.errorMessage}</div>
                      )}

                      <div className="row-between" style={{ flexWrap: 'wrap', gap: 6, marginTop: 2 }}>
                        <div className="row" style={{ gap: 6 }}>
                          {isFailedOrCancelled && canContinueTask(r) && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => void continueRun(r.id)}
                            >
                              <Play size={11} />
                              {r.recoveryCandidate ? '续写未完部分' : '继续任务'}
                            </button>
                          )}
                          {isFailedOrCancelled && canRetryTask(r) && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => void retryRun(r.id)}
                            >
                              <RotateCw size={11} />
                              重试
                            </button>
                          )}
                        </div>

                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ fontSize: 11.5 }}
                          onClick={() => openAssistantForRun(r.id)}
                        >
                          查看详情
                          <ArrowUpRight size={12} />
                        </button>
                      </div>
                    </div>
                  );
                })
              ) : (
                <div className="empty-state">
                  {historyFilter === 'recent' ? '暂无最近历史任务' : '暂无已归档记录'}
                </div>
              )}
            </>
          )}

          {runDrawerTab === 'diagnostics' &&
            (latestRun ? (
              <div className="stack" style={{ gap: 10 }}>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  最近任务：<strong>{latestRun.title}</strong>（{latestRun.modelName}）
                </div>
                {latestRun.knowledgeUseSummary &&
                  !/^canon:\s*\d+/i.test(latestRun.knowledgeUseSummary) && (
                    <div
                      style={{
                        fontSize: 12,
                        background: 'var(--accent-soft)',
                        color: 'var(--accent)',
                        padding: '7px 10px',
                        borderRadius: 6,
                      }}
                    >
                      {latestRun.knowledgeUseSummary}
                    </div>
                  )}
                {latestRun.diagnostics.map((d, idx) => (
                  <div key={idx} className="card" style={{ padding: '10px 12px' }}>
                    <div className="row-between">
                      <span className="row" style={{ gap: 6 }}>
                        <strong style={{ fontSize: 13 }}>{d.label}</strong>
                        {d.lane === 'author-material' && (
                          <span className="badge badge-accent">创作资料道</span>
                        )}
                        {d.lane === 'secret-guard' && (
                          <span className="badge badge-sage">防剧透守卫</span>
                        )}
                        {d.lane === 'finalized-chapter' && (
                          <span className="badge badge-neutral">定稿道</span>
                        )}
                      </span>
                      <span className="badge badge-neutral">≈ {d.tokensEstimate} tokens</span>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 3 }}>
                      {d.detail}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="empty-state">发起一次生成或审稿后可查看上下文诊断</div>
            ))}
        </div>
      </div>
    </div>
  );
}

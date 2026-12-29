import { AlertCircle, CheckCircle2, Square, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { isTauriRuntime } from '../services/client';
import { formatShortDate } from '../utils/format';

export function RunDrawer() {
  const {
    runs,
    runDrawerOpen,
    runDrawerTab,
    setRunDrawerOpen,
    cancelRun,
    applyRecoveryCandidate,
    discardRecoveryCandidate,
    pushToast,
  } = useAppStore();

  if (!runDrawerOpen) return null;

  const activeRuns = runs.filter((r) => r.status === 'running');
  const historyRuns = runs.filter((r) => r.status !== 'running');
  const latestRun = runs[0] ?? null;

  return (
    <div className="drawer-backdrop" onClick={() => setRunDrawerOpen(false)}>
      <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 className="modal-title">运行侧页</h3>
          <button className="btn btn-ghost btn-icon btn-sm" onClick={() => setRunDrawerOpen(false)}>
            <X size={16} />
          </button>
        </div>

        <div className="tabs">
          <button className={`tab-btn ${runDrawerTab === 'active' ? 'active' : ''}`} onClick={() => setRunDrawerOpen(true, 'active')}>
            进行中 ({activeRuns.length})
          </button>
          <button className={`tab-btn ${runDrawerTab === 'history' ? 'active' : ''}`} onClick={() => setRunDrawerOpen(true, 'history')}>
            历史 ({historyRuns.length})
          </button>
          <button className={`tab-btn ${runDrawerTab === 'diagnostics' ? 'active' : ''}`} onClick={() => setRunDrawerOpen(true, 'diagnostics')}>
            上下文诊断
          </button>
        </div>

        <div className="modal-body stack">
          {runDrawerTab === 'active' &&
            (activeRuns.length ? (
              activeRuns.map((r) => (
                <div key={r.id} className="card stack" style={{ padding: 14, gap: 10 }}>
                  <div className="row-between">
                    <strong style={{ fontSize: 13 }}>{r.title}</strong>
                    <button className="btn btn-danger btn-sm" onClick={() => cancelRun(r.id)}>
                      <Square size={11} />
                      取消
                    </button>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {r.modelName} · 进度 {r.progress}%
                  </div>
                  {r.knowledgeUseSummary && (
                    <div style={{ fontSize: 11, color: 'var(--accent)' }}>{r.knowledgeUseSummary}</div>
                  )}
                  <div className="progress-track">
                    <div className="progress-fill" style={{ width: `${r.progress}%` }} />
                  </div>
                  <div className="stream-box">
                    {r.streamOutput || (isTauriRuntime() ? '正在等待模型流式响应……' : '正在连接模拟流式输出……')}
                  </div>
                </div>
              ))
            ) : (
              <div className="empty-state">当前没有运行中的任务</div>
            ))}

          {runDrawerTab === 'history' &&
            (historyRuns.length ? (
              historyRuns.map((r) => (
                <div key={r.id} className="card stack" style={{ padding: 14, gap: 8 }}>
                  <div className="row-between">
                    <strong style={{ fontSize: 13 }}>{r.title}</strong>
                    <span className={`badge ${r.status === 'completed' ? 'badge-sage' : r.status === 'failed' ? 'badge-vermilion' : 'badge-neutral'}`}>
                      {r.status === 'completed' && <CheckCircle2 size={11} />}
                      {r.status === 'failed' && <AlertCircle size={11} />}
                      {r.status === 'completed' ? '已完成' : r.status === 'failed' ? '中断' : '已取消'}
                    </span>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {r.modelName} · {formatShortDate(r.startedAt)}
                  </div>
                  {r.knowledgeUseSummary && (
                    <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{r.knowledgeUseSummary}</div>
                  )}
                  {r.errorMessage && <div style={{ fontSize: 12, color: 'var(--vermilion)' }}>{r.errorMessage}</div>}
                  {r.recoveryCandidate && (
                    <div className="stack" style={{ border: '1px solid rgba(168, 107, 36, 0.35)', background: 'var(--ochre-soft)', borderRadius: 6, padding: 10, gap: 8 }}>
                      <strong style={{ fontSize: 12, color: 'var(--ochre)' }}>恢复候选（未正式保存）</strong>
                      <div style={{ fontSize: 12, fontFamily: 'var(--font-serif)', maxHeight: 120, overflowY: 'auto', whiteSpace: 'pre-wrap' }}>
                        {r.recoveryCandidate}
                      </div>
                      <div className="row">
                        <button className="btn btn-primary btn-sm" onClick={() => applyRecoveryCandidate(r.id)}>采用至正文</button>
                        <button className="btn btn-sm" onClick={() => { navigator.clipboard?.writeText(r.recoveryCandidate ?? ''); pushToast('已复制恢复片段', 'info'); }}>复制</button>
                        <button className="btn btn-ghost btn-sm" onClick={() => discardRecoveryCandidate(r.id)}>丢弃</button>
                      </div>
                    </div>
                  )}
                </div>
              ))
            ) : (
              <div className="empty-state">暂无历史任务</div>
            ))}

          {runDrawerTab === 'diagnostics' &&
            (latestRun ? (
              <div className="stack">
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  最近任务：<strong>{latestRun.title}</strong>（{latestRun.modelName}）
                </div>
                {latestRun.knowledgeUseSummary && (
                  <div style={{ fontSize: 12, background: 'var(--accent-soft)', color: 'var(--accent)', padding: '6px 10px', borderRadius: 6 }}>
                    {latestRun.knowledgeUseSummary}
                  </div>
                )}
                {latestRun.diagnostics.map((d, idx) => (
                  <div key={idx} className="card" style={{ padding: '10px 12px' }}>
                    <div className="row-between">
                      <span className="row" style={{ gap: 6 }}>
                        <strong style={{ fontSize: 13 }}>{d.label}</strong>
                        {d.lane === 'author-material' && <span className="badge badge-accent">创作资料道</span>}
                        {d.lane === 'secret-guard' && <span className="badge badge-sage">防剧透守卫</span>}
                        {d.lane === 'finalized-chapter' && <span className="badge badge-neutral">定稿道</span>}
                      </span>
                      <span className="badge badge-neutral">≈ {d.tokensEstimate} tokens</span>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 3 }}>{d.detail}</div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="empty-state">发起一次生成或审稿后可查看诊断详情</div>
            ))}
        </div>
      </div>
    </div>
  );
}

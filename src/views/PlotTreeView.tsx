import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  BookOpen,
  Check,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  FolderPlus,
  GitBranch,
  Inbox,
  KeyRound,
  Layers,
  Lock,
  Plus,
  ScrollText,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { BookProject, BookVolume, FactLedgerEntry, KeyItemEntry } from '../types/novel';
import { CustomSelect } from '../components/CustomSelect';
import { FieldDiff } from '../components/FieldDiff';
import {
  buildBatchHealthTodoPrompt,
  groupItemsByVolume,
  runBookHealthAudit,
} from '../utils/bookInsights';
import { countChineseAndWords, uid } from '../utils/format';

interface Props {
  book: BookProject;
}

type PanopticTab = 'swimlane' | 'epistemic' | 'ledgers' | 'health';

export function PlotTreeView({ book }: Props) {
  const {
    activeChapterNumber,
    setStage,
    setActiveChapterNumber,
    upsertVolume,
    deleteVolume,
    upsertStorySecret,
    upsertFactEntry,
    confirmFactEntry,
    deleteFactEntry,
    upsertKeyItem,
    deleteKeyItem,
    resolveSuggestion,
    resolveCharacterProposal,
    resolveBlueprintSuggestion,
    clearAssistantFieldTarget,
    setAssistantOpen,
    sendAssistantMessage,
    openConfirm,
    pushToast,
  } = useAppStore();

  const [tab, setTab] = useState<PanopticTab>('swimlane');
  const [asOfChapter, setAsOfChapter] = useState<number>(Math.max(1, activeChapterNumber || 1));
  const [selectedFindingIds, setSelectedFindingIds] = useState<string[]>([]);

  // 分卷新增/编辑表单
  const [volFormOpen, setVolFormOpen] = useState(false);
  const [volTitle, setVolTitle] = useState('');
  const [volSummary, setVolSummary] = useState('');
  const [volStart, setVolStart] = useState(1);
  const [volEnd, setVolEnd] = useState(10);

  // S8 不可逆事实 & 关键器物表单
  const [factCh, setFactCh] = useState(Math.max(1, activeChapterNumber || 1));
  const [factCat, setFactCat] = useState<FactLedgerEntry['category']>('completed');
  const [factText, setFactText] = useState('');
  const [itemName, setItemName] = useState('');
  const [itemKind, setItemKind] = useState<KeyItemEntry['kind']>('item');
  const [itemHolderId, setItemHolderId] = useState('');
  const [itemStatus, setItemStatus] = useState<KeyItemEntry['status']>('held');
  const [itemSummary, setItemSummary] = useState('');

  const maxChapter = useMemo(() => {
    return Math.max(
      6,
      book.setup.targetChapters || 0,
      ...book.chapters.map((c) => c.chapterNumber),
      ...book.blueprints.map((b) => b.chapterNumber),
      ...book.threads.map((t) => t.dueChapter),
      ...book.storySecrets.map((s) => s.revealChapter),
      ...(book.volumes ?? []).map((v) => v.endChapter),
    );
  }, [book]);

  const clampedAsOf = Math.min(Math.max(1, asOfChapter), maxChapter);

  const currentWriteChapter = useMemo(() => {
    return Math.max(
      1,
      book.chapters.find((c) => c.status === 'draft' || c.status === 'reopened')?.chapterNumber ??
        Math.max(0, ...book.chapters.map((c) => c.chapterNumber)),
    );
  }, [book.chapters]);

  const swimlaneMaxChapter = useMemo(() => {
    const highestRelevant = Math.max(
      6,
      ...book.chapters.map((c) => c.chapterNumber),
      ...book.blueprints.map((b) => b.chapterNumber),
      ...book.threads.map((t) => Math.min(t.dueChapter, Math.max(book.setup.targetChapters, 30))),
    );
    return Math.min(Math.max(highestRelevant, 8), 48);
  }, [book]);

  const chapterColumns = useMemo(
    () => Array.from({ length: swimlaneMaxChapter }, (_, i) => i + 1),
    [swimlaneMaxChapter],
  );

  const healthFindings = useMemo(() => runBookHealthAudit(book), [book]);

  const pendingArchSuggestions = book.architecture.suggestions.filter(
    (s) => s.status === 'pending',
  );
  const pendingCharProposals = book.characterProposals.filter((p) => p.status === 'pending');
  const pendingBpSuggestions = book.blueprintSuggestions.filter((s) => s.status === 'pending');
  const totalPendingInbox =
    pendingArchSuggestions.length + pendingCharProposals.length + pendingBpSuggestions.length;

  const volumeGroupedBlueprints = useMemo(
    () => groupItemsByVolume(book.blueprints, book.volumes),
    [book.blueprints, book.volumes],
  );

  const handleSaveVolume = () => {
    const title = volTitle.trim();
    if (!title) return;
    const start = Math.max(1, Math.floor(volStart));
    const end = Math.max(start, Math.floor(volEnd));
    const vol: BookVolume = {
      id: uid('vol'),
      title,
      summary: volSummary.trim() || undefined,
      startChapter: start,
      endChapter: end,
    };
    upsertVolume(book.id, vol);
    setVolTitle('');
    setVolSummary('');
    setVolStart(end + 1);
    setVolEnd(end + 10);
    setVolFormOpen(false);
  };

  const toggleSecretCharacterKnowledge = (secretId: string, charId: string, charName: string) => {
    const sec = book.storySecrets.find((s) => s.id === secretId);
    if (!sec) return;
    if (
      sec.visibility === 'public' ||
      (sec.publiclyKnownFromChapter !== undefined && sec.publiclyKnownFromChapter <= clampedAsOf)
    ) {
      pushToast(`「${sec.title}」当前已为全员公开，无需单独设置角色知情`, 'info');
      return;
    }
    const existingStart = sec.knownBy[charId];
    const nextKnownBy = { ...sec.knownBy };
    if (existingStart !== undefined && existingStart <= clampedAsOf) {
      delete nextKnownBy[charId];
      upsertStorySecret(book.id, { ...sec, knownBy: nextKnownBy });
      pushToast(`已将「${charName}」从「${sec.title}」知情名单移出（隔离保护）`, 'info');
    } else {
      nextKnownBy[charId] = clampedAsOf;
      upsertStorySecret(book.id, { ...sec, knownBy: nextKnownBy });
      pushToast(`已登记「${charName}」自第 ${clampedAsOf} 章起知晓「${sec.title}」`, 'success');
    }
  };

  return (
    <div className="page-scroll">
      <div className="page-inner stack" style={{ gap: 18, maxWidth: 1120 }}>
        <div className="page-header" style={{ marginBottom: 0 }}>
          <div>
            <h1 className="page-title">全景剧情编排</h1>
            <p className="page-desc">
              一屏俯瞰分卷结构、伏笔跨章脉络、角色知情矩阵与全书一致性体检。
            </p>
          </div>
          <div className="segmented-pill" role="tablist" aria-label="全景编排视角">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'swimlane'}
              className={`segmented-pill-btn ${tab === 'swimlane' ? 'active' : ''}`}
              onClick={() => setTab('swimlane')}
            >
              <GitBranch size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
              泳道与分卷
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'epistemic'}
              className={`segmented-pill-btn ${tab === 'epistemic' ? 'active' : ''}`}
              onClick={() => setTab('epistemic')}
            >
              <Lock size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
              信息差矩阵{book.storySecrets.length > 0 ? ` (${book.storySecrets.length})` : ''}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'ledgers'}
              className={`segmented-pill-btn ${tab === 'ledgers' ? 'active' : ''}`}
              onClick={() => setTab('ledgers')}
            >
              <ScrollText size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
              事实与器物
              {(book.factLedger?.length ?? 0) + (book.keyItems?.length ?? 0) > 0
                ? ` (${(book.factLedger?.length ?? 0) + (book.keyItems?.length ?? 0)})`
                : ''}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'health'}
              className={`segmented-pill-btn ${tab === 'health' ? 'active' : ''}`}
              onClick={() => setTab('health')}
            >
              <ShieldAlert size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
              全书体检与待办
              {healthFindings.length + totalPendingInbox > 0
                ? ` (${healthFindings.length + totalPendingInbox})`
                : ''}
            </button>
          </div>
        </div>

        {/* TAB 1: 剧情与伏笔泳道 + 分卷管理 */}
        {tab === 'swimlane' && (
          <div className="stack" style={{ gap: 16 }}>
            {/* 分卷管理 */}
            <div className="card stack" style={{ padding: 16, gap: 12 }}>
              <div className="row-between" style={{ flexWrap: 'wrap', gap: 8 }}>
                <div className="row" style={{ gap: 7 }}>
                  <Layers size={15} style={{ color: 'var(--accent)' }} />
                  <strong style={{ fontSize: 13.5 }}>
                    分卷规划{(book.volumes?.length ?? 0) > 0 ? `（${book.volumes?.length} 卷）` : ''}
                  </strong>
                  <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    设置分卷后，正文写作左侧章节目录将自动按卷折叠分组
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => {
                    const lastEnd = Math.max(0, ...(book.volumes ?? []).map((v) => v.endChapter));
                    setVolStart(lastEnd + 1);
                    setVolEnd(lastEnd + 10);
                    setVolFormOpen((v) => !v);
                  }}
                >
                  <FolderPlus size={13} />
                  新增分卷
                </button>
              </div>

              {volFormOpen && (
                <div
                  className="stack"
                  style={{
                    padding: 12,
                    borderRadius: 8,
                    background: 'var(--bg-elevated)',
                    border: '1px solid var(--border-subtle)',
                    gap: 10,
                  }}
                >
                  <div className="grid-2">
                    <div>
                      <label className="field-label">分卷标题</label>
                      <input
                        className="input"
                        placeholder="例如：第一卷 · 雾起潮汐"
                        value={volTitle}
                        onChange={(e) => setVolTitle(e.target.value)}
                      />
                    </div>
                    <div className="grid-2">
                      <div>
                        <label className="field-label">起始章</label>
                        <input
                          className="input"
                          type="number"
                          min={1}
                          value={volStart}
                          onChange={(e) => setVolStart(Math.max(1, Number(e.target.value) || 1))}
                        />
                      </div>
                      <div>
                        <label className="field-label">结束章</label>
                        <input
                          className="input"
                          type="number"
                          min={volStart}
                          value={volEnd}
                          onChange={(e) =>
                            setVolEnd(Math.max(volStart, Number(e.target.value) || volStart))
                          }
                        />
                      </div>
                    </div>
                  </div>
                  <div>
                    <label className="field-label">本卷核心主线（可选）</label>
                    <input
                      className="input"
                      placeholder="概括本卷要完成的阶段性目标与高潮…"
                      value={volSummary}
                      onChange={(e) => setVolSummary(e.target.value)}
                    />
                  </div>
                  <div className="row">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={!volTitle.trim()}
                      onClick={handleSaveVolume}
                    >
                      保存分卷
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setVolFormOpen(false)}
                    >
                      取消
                    </button>
                  </div>
                </div>
              )}

              {book.volumes && book.volumes.length > 0 ? (
                <div className="volume-card-grid">
                  {[...book.volumes]
                    .sort((a, b) => a.startChapter - b.startChapter)
                    .map((v) => {
                      const chs = book.chapters.filter(
                        (c) => c.chapterNumber >= v.startChapter && c.chapterNumber <= v.endChapter,
                      );
                      const words = chs.reduce((s, c) => s + countChineseAndWords(c.content), 0);
                      const finals = chs.filter((c) => c.status === 'finalized').length;
                      return (
                        <div key={v.id} className="volume-card">
                          <div className="row-between" style={{ gap: 6 }}>
                            <strong style={{ fontSize: 13 }}>{v.title}</strong>
                            <button
                              type="button"
                              className="btn btn-ghost btn-icon btn-sm"
                              style={{ width: 22, height: 22 }}
                              title="删除分卷分组"
                              onClick={() =>
                                openConfirm({
                                  title: `删除分卷「${v.title}」`,
                                  message: '仅删除分卷分组标签，所有章节正文与蓝图均完整保留。',
                                  confirmText: '删除分卷',
                                  danger: true,
                                  onConfirm: () => deleteVolume(book.id, v.id),
                                })
                              }
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                          <div className="row" style={{ gap: 6, fontSize: 11.5, color: 'var(--text-muted)' }}>
                            <span className="badge badge-accent">
                              第 {v.startChapter}–{v.endChapter} 章
                            </span>
                            <span>
                              已建 {chs.length} 章 · 定稿 {finals} 章 · {words.toLocaleString()} 字
                            </span>
                          </div>
                          {v.summary && (
                            <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                              {v.summary}
                            </div>
                          )}
                        </div>
                      );
                    })}
                </div>
              ) : (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  尚未划分分卷。中短篇可直接保持扁平章节列表，长篇建议按卷/幕分组以降低目录负担。
                </div>
              )}
            </div>

            {/* 伏笔与主线泳道图 */}
            <div className="card stack" style={{ padding: 16, gap: 12 }}>
              <div className="row-between" style={{ flexWrap: 'wrap', gap: 8 }}>
                <div className="row" style={{ gap: 7 }}>
                  <GitBranch size={15} style={{ color: 'var(--accent)' }} />
                  <strong style={{ fontSize: 13.5 }}>
                    剧情与伏笔泳道图（第 1–{swimlaneMaxChapter} 章）
                  </strong>
                </div>
                <div className="row" style={{ gap: 8, fontSize: 11, color: 'var(--text-muted)' }}>
                  <span className="swim-legend-item"><span className="swim-dot is-active" />推进中</span>
                  <span className="swim-legend-item"><span className="swim-dot is-overdue" />到期/逾期</span>
                  <span className="swim-legend-item"><span className="swim-dot is-resolved" />已回收</span>
                  <span className="swim-legend-item"><span className="swim-dot is-later" />远期暗线</span>
                </div>
              </div>

              <div className="swimlane-scroll">
                <div
                  className="swimlane-grid"
                  style={{
                    gridTemplateColumns: `176px repeat(${chapterColumns.length}, minmax(52px, 1fr))`,
                  }}
                >
                  <div className="swimlane-corner">线索 / 章节</div>
                  {chapterColumns.map((chNum) => {
                    const ch = book.chapters.find((c) => c.chapterNumber === chNum);
                    return (
                      <button
                        key={`col-${chNum}`}
                        type="button"
                        className={`swimlane-col-head ${ch?.status === 'finalized' ? 'is-final' : ch?.status === 'draft' || ch?.status === 'reopened' ? 'is-draft' : ''}`}
                        title={
                          ch
                            ? `第 ${chNum} 章 · ${ch.title}（${countChineseAndWords(ch.content)} 字）`
                            : `第 ${chNum} 章（规划中）`
                        }
                        onClick={() => {
                          if (ch) {
                            setActiveChapterNumber(ch.chapterNumber);
                            setStage('chapters');
                          } else {
                            setStage('blueprints');
                          }
                        }}
                      >
                        <span>第{chNum}章</span>
                        <span className="swimlane-col-dot" />
                      </button>
                    );
                  })}

                  {book.threads.length > 0 ? (
                    book.threads.map((th) => {
                      const startCol = Math.min(swimlaneMaxChapter, Math.max(1, th.seededChapter));
                      const endTarget =
                        th.status === 'resolved' ? (th.resolvedChapter ?? th.dueChapter) : th.dueChapter;
                      const endCol = Math.min(swimlaneMaxChapter, Math.max(startCol, endTarget));
                      const isOverdue =
                        th.status !== 'resolved' && th.dueChapter <= currentWriteChapter;
                      const tone =
                        th.status === 'resolved'
                          ? 'is-resolved'
                          : isOverdue
                            ? 'is-overdue'
                            : th.scheduleKind === 'later'
                              ? 'is-later'
                              : 'is-active';
                      return (
                        <div key={th.id} className="swimlane-row-contents">
                          <button
                            type="button"
                            className="swimlane-row-label"
                            onClick={() => setStage('threads')}
                            title={`${th.title}（第 ${th.seededChapter}→${th.dueChapter} 章）`}
                          >
                            <span className="swimlane-row-title">{th.title}</span>
                            <span className="swimlane-row-meta">
                              {th.kind === 'main' ? '主线' : th.kind === 'subplot' ? '支线' : '伏笔'} ·{' '}
                              {th.seededChapter}→{th.dueChapter}
                            </span>
                          </button>
                          <div
                            className="swimlane-track-area"
                            style={{
                              gridColumn: `2 / span ${chapterColumns.length}`,
                              gridTemplateColumns: `repeat(${chapterColumns.length}, minmax(52px, 1fr))`,
                            }}
                          >
                            <button
                              type="button"
                              className={`swimlane-bar ${tone}`}
                              style={{
                                gridColumn: `${startCol} / ${endCol + 1}`,
                              }}
                              onClick={() => setStage('threads')}
                              title={`${th.title}：${th.description || '点击前往线索页编辑'}`}
                            >
                              <span className="swimlane-bar-text">
                                {th.scheduleKind === 'later' && <EyeOff size={10} />}
                                {th.title}
                              </span>
                            </button>
                          </div>
                        </div>
                      );
                    })
                  ) : (
                    <div
                      style={{
                        gridColumn: `1 / span ${chapterColumns.length + 1}`,
                        padding: '18px 12px',
                        textAlign: 'center',
                        fontSize: 12,
                        color: 'var(--text-muted)',
                      }}
                    >
                      暂无主线/伏笔线索，前往「伏笔线索」添加后即可在此以泳道呈现。
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* 主线骨架与按卷章节节点 */}
            <div className="card stack" style={{ padding: 16 }}>
              <strong style={{ fontSize: 13 }}>主线骨架</strong>
              <div
                style={{
                  fontSize: 13,
                  fontFamily: 'var(--font-serif)',
                  whiteSpace: 'pre-line',
                  lineHeight: 1.85,
                  color: 'var(--text-secondary)',
                }}
              >
                {book.architecture.outline || '暂未填写主线大纲'}
              </div>
            </div>

            <div className="stack" style={{ gap: 10 }}>
              <strong style={{ fontSize: 13 }}>章节节点（{book.blueprints.length}）</strong>
              {volumeGroupedBlueprints
                ? volumeGroupedBlueprints.map((bucket) => (
                    <div key={bucket.volume?.id ?? '__unassigned__'} className="stack" style={{ gap: 8 }}>
                      <div className="row" style={{ gap: 8, marginTop: 4 }}>
                        <span className="badge badge-accent">
                          {bucket.volume
                            ? `${bucket.volume.title}（第 ${bucket.volume.startChapter}–${bucket.volume.endChapter} 章）`
                            : '未分卷章节'}
                        </span>
                        <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                          {bucket.items.length} 章
                        </span>
                      </div>
                      {bucket.items.map((bp) => {
                        const ch = book.chapters.find((c) => c.chapterNumber === bp.chapterNumber);
                        const threadsHere = book.threads.filter(
                          (t) =>
                            t.seededChapter === bp.chapterNumber ||
                            t.dueChapter === bp.chapterNumber,
                        );
                        return (
                          <div
                            key={bp.chapterNumber}
                            className="card"
                            style={{
                              padding: 13,
                              borderLeft: `3px solid ${ch?.status === 'finalized' ? 'var(--sage)' : ch?.status === 'draft' ? 'var(--accent)' : 'var(--border-strong)'}`,
                            }}
                          >
                            <div className="row-between">
                              <div className="row">
                                <strong style={{ fontSize: 13 }}>
                                  第 {bp.chapterNumber} 章 · {bp.title}
                                </strong>
                                <span
                                  className={`badge ${ch?.status === 'finalized' ? 'badge-sage' : ch?.status === 'draft' ? 'badge-accent' : 'badge-neutral'}`}
                                >
                                  {ch?.status === 'finalized'
                                    ? '已定稿'
                                    : ch?.status === 'draft'
                                      ? '草稿中'
                                      : '规划中'}
                                </span>
                              </div>
                              <button
                                className="btn btn-ghost btn-sm"
                                onClick={() => {
                                  if (ch) {
                                    setActiveChapterNumber(ch.chapterNumber);
                                    setStage('chapters');
                                  } else {
                                    setStage('blueprints');
                                  }
                                }}
                              >
                                打开来源
                                <ArrowUpRight size={13} />
                              </button>
                            </div>
                            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 6 }}>
                              {ch?.summary || bp.goal || '待补充目标'}
                            </div>
                            {threadsHere.length > 0 && (
                              <div className="row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
                                {threadsHere.map((t) => (
                                  <span key={t.id} className="badge badge-ochre">
                                    <GitBranch size={11} />
                                    {t.seededChapter === bp.chapterNumber ? '埋设' : '到期'}：{t.title}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ))
                : book.blueprints.map((bp) => {
                    const ch = book.chapters.find((c) => c.chapterNumber === bp.chapterNumber);
                    const threadsHere = book.threads.filter(
                      (t) =>
                        t.seededChapter === bp.chapterNumber || t.dueChapter === bp.chapterNumber,
                    );
                    return (
                      <div
                        key={bp.chapterNumber}
                        className="card"
                        style={{
                          padding: 14,
                          borderLeft: `3px solid ${ch?.status === 'finalized' ? 'var(--sage)' : ch?.status === 'draft' ? 'var(--accent)' : 'var(--border-strong)'}`,
                        }}
                      >
                        <div className="row-between">
                          <div className="row">
                            <strong style={{ fontSize: 13 }}>
                              第 {bp.chapterNumber} 章 · {bp.title}
                            </strong>
                            <span
                              className={`badge ${ch?.status === 'finalized' ? 'badge-sage' : ch?.status === 'draft' ? 'badge-accent' : 'badge-neutral'}`}
                            >
                              {ch?.status === 'finalized'
                                ? '已定稿'
                                : ch?.status === 'draft'
                                  ? '草稿中'
                                  : '规划中'}
                            </span>
                          </div>
                          <button
                            className="btn btn-ghost btn-sm"
                            onClick={() => {
                              if (ch) {
                                setActiveChapterNumber(ch.chapterNumber);
                                setStage('chapters');
                              } else {
                                setStage('blueprints');
                              }
                            }}
                          >
                            打开来源
                            <ArrowUpRight size={13} />
                          </button>
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 6 }}>
                          {ch?.summary || bp.goal || '待补充目标'}
                        </div>
                        {threadsHere.length > 0 && (
                          <div className="row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
                            {threadsHere.map((t) => (
                              <span key={t.id} className="badge badge-ochre">
                                <GitBranch size={11} />
                                {t.seededChapter === bp.chapterNumber ? '埋设' : '到期'}：{t.title}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
            </div>
          </div>
        )}

        {/* TAB 2: 信息差矩阵（StorySecret × Character） */}
        {tab === 'epistemic' && (
          <div className="stack" style={{ gap: 16 }}>
            <div className="card row-between" style={{ padding: '12px 16px', flexWrap: 'wrap', gap: 12 }}>
              <div>
                <strong style={{ fontSize: 13.5 }}>角色知情边界矩阵（防剧透铁律）</strong>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                  计划揭晓章或读者已知章已到，绝不自动赋予未在名单内的角色知情权。点击任意格子即可在当前章登记或移出知情名单。
                </div>
              </div>
              <div className="row" style={{ gap: 8 }}>
                <Clock size={14} style={{ color: 'var(--accent)' }} />
                <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>查看截至第</span>
                <input
                  type="range"
                  min={1}
                  max={maxChapter}
                  value={clampedAsOf}
                  onChange={(e) => setAsOfChapter(Number(e.target.value))}
                  style={{ width: 108 }}
                />
                <input
                  type="number"
                  className="input"
                  min={1}
                  max={maxChapter}
                  value={clampedAsOf}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    if (Number.isFinite(n)) {
                      setAsOfChapter(Math.min(maxChapter, Math.max(1, Math.floor(n))));
                    }
                  }}
                  style={{ width: 58, padding: '3px 6px', textAlign: 'center', fontWeight: 600 }}
                />
                <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>/ {maxChapter} 章</span>
              </div>
            </div>

            {book.storySecrets.length === 0 || book.characters.length === 0 ? (
              <div className="card empty-state" style={{ padding: 36 }}>
                <p style={{ margin: '0 0 10px' }}>
                  {book.storySecrets.length === 0
                    ? '当前作品尚未登记「故事秘密」，前往「作品设定」添加后即可在此俯瞰视角信息差。'
                    : '当前作品尚未添加角色，前往「角色时间线」添加角色即可构建信息差矩阵。'}
                </p>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => setStage(book.storySecrets.length === 0 ? 'setup' : 'characters')}
                >
                  {book.storySecrets.length === 0 ? '前往作品设定' : '前往角色时间线'}
                </button>
              </div>
            ) : (
              <div className="card epistemic-matrix-wrap">
                <table className="epistemic-table">
                  <thead>
                    <tr>
                      <th className="epistemic-sticky-col">故事秘密 / 揭晓节点</th>
                      {book.characters.map((c) => (
                        <th key={c.id}>
                          <div className="epistemic-char-head">
                            <span>{c.name}</span>
                            <span style={{ fontSize: 10, color: 'var(--text-muted)', fontWeight: 400 }}>
                              {c.role}
                              {!c.alive && (!c.deathChapter || c.deathChapter <= clampedAsOf)
                                ? ' · 已故'
                                : ''}
                            </span>
                          </div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {book.storySecrets.map((sec) => {
                      const isPublicNow =
                        sec.visibility === 'public' ||
                        (sec.publiclyKnownFromChapter !== undefined &&
                          sec.publiclyKnownFromChapter <= clampedAsOf);
                      const readerKnowsNow =
                        sec.readerRevealedChapter !== undefined &&
                        sec.readerRevealedChapter <= clampedAsOf;
                      const revealReached = sec.revealChapter <= clampedAsOf;

                      return (
                        <tr key={sec.id}>
                          <td className="epistemic-sticky-col">
                            <div className="stack" style={{ gap: 4 }}>
                              <strong style={{ fontSize: 12.5 }}>{sec.title}</strong>
                              <div className="row" style={{ flexWrap: 'wrap', gap: 4 }}>
                                <span className={`badge ${isPublicNow ? 'badge-accent' : 'badge-neutral'}`}>
                                  {isPublicNow ? '全员公开' : '受限隔离'}
                                </span>
                                <span className="badge badge-neutral">
                                  计划第 {sec.revealChapter} 章
                                </span>
                                {readerKnowsNow && !isPublicNow && (
                                  <span className="badge badge-ochre">读者已知</span>
                                )}
                              </div>
                              <div
                                style={{
                                  fontSize: 11.5,
                                  color: 'var(--text-secondary)',
                                  lineHeight: 1.45,
                                }}
                              >
                                {sec.fact}
                              </div>
                            </div>
                          </td>
                          {book.characters.map((c) => {
                            const charKnownAt = sec.knownBy[c.id];
                            const knowsNow =
                              isPublicNow ||
                              (charKnownAt !== undefined && charKnownAt <= clampedAsOf);
                            const futureKnown =
                              !knowsNow && charKnownAt !== undefined && charKnownAt > clampedAsOf;
                            const dramaticIrony = !knowsNow && (readerKnowsNow || revealReached);

                            return (
                              <td key={c.id} style={{ textAlign: 'center' }}>
                                <button
                                  type="button"
                                  className={`epistemic-cell-btn ${
                                    isPublicNow
                                      ? 'is-public'
                                      : knowsNow
                                        ? 'is-known'
                                        : dramaticIrony
                                          ? 'is-irony'
                                          : 'is-blind'
                                  }`}
                                  onClick={() =>
                                    toggleSecretCharacterKnowledge(sec.id, c.id, c.name)
                                  }
                                  title={
                                    isPublicNow
                                      ? '当前已全员公开'
                                      : knowsNow
                                        ? `点击移出知情名单（原第 ${charKnownAt} 章起知晓）`
                                        : `点击登记「${c.name}」自第 ${clampedAsOf} 章起知晓`
                                  }
                                >
                                  {knowsNow ? (
                                    <>
                                      <Eye size={13} />
                                      <span>{isPublicNow ? '公开' : `第${charKnownAt}章起`}</span>
                                    </>
                                  ) : (
                                    <>
                                      <Lock size={12} />
                                      <span>
                                        {dramaticIrony
                                          ? '盲区（反差）'
                                          : futureKnown
                                            ? `第${charKnownAt}章知`
                                            : '未知隔离'}
                                      </span>
                                    </>
                                  )}
                                </button>
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* TAB 3: 不可逆事实账本与关键器物 */}
        {tab === 'ledgers' && (
          <div className="stack" style={{ gap: 16 }}>
            <div className="card stack" style={{ padding: 16, gap: 12 }}>
              <div className="row-between" style={{ flexWrap: 'wrap', gap: 8 }}>
                <div className="row" style={{ gap: 7 }}>
                  <ScrollText size={15} style={{ color: 'var(--accent)' }} />
                  <strong style={{ fontSize: 13.5 }}>
                    已发生不可逆事实账本（已确认 {(book.factLedger ?? []).filter((f) => f.confirmed).length} 条）
                  </strong>
                </div>
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  仅记录正文已确认发生的硬事实，写后续章节时自动提示切勿重复触发
                </span>
              </div>

              {(book.factLedger ?? []).length > 0 ? (
                <div className="stack" style={{ gap: 8 }}>
                  {[...(book.factLedger ?? [])]
                    .sort((a, b) => Number(a.confirmed) - Number(b.confirmed) || a.chapterNumber - b.chapterNumber)
                    .map((f) => (
                      <div key={f.id} className="health-card">
                        <div className="row-between" style={{ gap: 8 }}>
                          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                            <span className={`badge ${f.confirmed ? 'badge-sage' : 'badge-ochre'}`}>
                              {f.confirmed ? '已入账' : '定稿候选 · 待确认'}
                            </span>
                            <span className="badge badge-neutral">第 {f.chapterNumber} 章</span>
                            <span className="badge badge-neutral">
                              {f.category === 'completed'
                                ? '目标已完成'
                                : f.category === 'revealed'
                                  ? '真相已揭示'
                                  : '状态不可逆变化'}
                            </span>
                          </div>
                          <div className="row" style={{ gap: 6 }}>
                            {!f.confirmed && (
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                onClick={() => confirmFactEntry(book.id, f.id, true)}
                              >
                                <Check size={12} />
                                确认入账
                              </button>
                            )}
                            <button
                              type="button"
                              className="btn btn-ghost btn-icon btn-sm"
                              style={{ width: 24, height: 24 }}
                              onClick={() => deleteFactEntry(book.id, f.id)}
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        </div>
                        <div style={{ fontSize: 12.5, color: 'var(--text-primary)', lineHeight: 1.55 }}>
                          {f.text}
                        </div>
                      </div>
                    ))}
                </div>
              ) : (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  暂无事实记录。章节定稿时会自动生成候选事实，也可以在下方手动登记。
                </div>
              )}

              <div
                className="stack"
                style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 12, gap: 8 }}
              >
                <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
                  <input
                    className="input"
                    type="number"
                    min={1}
                    style={{ width: 88 }}
                    value={factCh}
                    onChange={(e) => setFactCh(Math.max(1, Number(e.target.value) || 1))}
                    title="发生章号"
                  />
                  <CustomSelect
                    style={{ width: 150 }}
                    value={factCat}
                    onChange={(v) => setFactCat(v as FactLedgerEntry['category'])}
                    options={[
                      { value: 'completed', label: '目标已完成' },
                      { value: 'revealed', label: '真相已揭示' },
                      { value: 'state_changed', label: '不可逆状态变化' },
                    ]}
                  />
                  <input
                    className="input"
                    style={{ flex: 1, minWidth: 220 }}
                    placeholder="例如：林砚已从钟表铺暗格取走1932年潮汐账簿原件…"
                    value={factText}
                    onChange={(e) => setFactText(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={!factText.trim()}
                    onClick={() => {
                      upsertFactEntry(book.id, {
                        id: uid('fact'),
                        chapterNumber: factCh,
                        category: factCat,
                        text: factText.trim(),
                        source: 'author',
                        confirmed: true,
                        createdAt: new Date().toISOString(),
                      });
                      setFactText('');
                    }}
                  >
                    <Plus size={13} />
                    登记事实
                  </button>
                </div>
              </div>
            </div>

            <div className="card stack" style={{ padding: 16, gap: 12 }}>
              <div className="row-between" style={{ flexWrap: 'wrap', gap: 8 }}>
                <div className="row" style={{ gap: 7 }}>
                  <KeyRound size={15} style={{ color: 'var(--accent)' }} />
                  <strong style={{ fontSize: 13.5 }}>
                    关键器物与底牌流向（{book.keyItems?.length ?? 0} 项）
                  </strong>
                </div>
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  追踪影响行动边界的信物、线索、凭证与暗手，防止凭空掏出或违背消耗状态
                </span>
              </div>

              {(book.keyItems ?? []).length > 0 ? (
                <div className="volume-card-grid">
                  {(book.keyItems ?? []).map((item) => (
                    <div key={item.id} className="volume-card">
                      <div className="row-between" style={{ gap: 6 }}>
                        <strong style={{ fontSize: 13 }}>{item.name}</strong>
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon btn-sm"
                          style={{ width: 22, height: 22 }}
                          onClick={() => deleteKeyItem(book.id, item.id)}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                      <div className="row" style={{ flexWrap: 'wrap', gap: 5 }}>
                        <span className="badge badge-neutral">
                          {item.kind === 'clue'
                            ? '线索证据'
                            : item.kind === 'credential'
                              ? '身份凭证'
                              : item.kind === 'secret_card'
                                ? '暗手底牌'
                                : '关键器物'}
                        </span>
                        {item.holderName && (
                          <span className="badge badge-accent">持有：{item.holderName}</span>
                        )}
                        <CustomSelect
                          style={{ width: 96 }}
                          value={item.status}
                          onChange={(v) =>
                            upsertKeyItem(book.id, {
                              ...item,
                              status: v as KeyItemEntry['status'],
                              lastUpdatedChapter: currentWriteChapter,
                            })
                          }
                          options={[
                            { value: 'held', label: '持有中' },
                            { value: 'hidden', label: '隐藏中' },
                            { value: 'transferred', label: '已转交' },
                            { value: 'lost', label: '已遗失' },
                            { value: 'consumed', label: '已消耗' },
                          ]}
                        />
                      </div>
                      {item.summary && (
                        <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                          {item.summary}
                        </div>
                      )}
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        始见第 {item.introducedChapter} 章 · 更新于第 {item.lastUpdatedChapter} 章
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  尚未登记关键器物。仅需记录影响剧情推进的钥匙、证据、凭证或反派暗手，无需登记日常杂物。
                </div>
              )}

              <div
                className="stack"
                style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 12, gap: 8 }}
              >
                <div className="grid-2">
                  <input
                    className="input"
                    placeholder="器物或底牌名称（如：刻号铜怀表）"
                    value={itemName}
                    onChange={(e) => setItemName(e.target.value)}
                  />
                  <div className="row" style={{ gap: 6 }}>
                    <CustomSelect
                      style={{ flex: 1 }}
                      value={itemKind}
                      onChange={(v) => setItemKind(v as KeyItemEntry['kind'])}
                      options={[
                        { value: 'item', label: '关键器物' },
                        { value: 'clue', label: '线索证据' },
                        { value: 'credential', label: '身份凭证' },
                        { value: 'secret_card', label: '暗手底牌（视角隔离）' },
                      ]}
                    />
                    <CustomSelect
                      style={{ flex: 1 }}
                      value={itemHolderId}
                      onChange={setItemHolderId}
                      options={[
                        { value: '', label: '未指定持有人' },
                        ...book.characters.map((c) => ({ value: c.id, label: c.name })),
                      ]}
                    />
                  </div>
                </div>
                <div className="row" style={{ gap: 8 }}>
                  <CustomSelect
                    style={{ width: 112 }}
                    value={itemStatus}
                    onChange={(v) => setItemStatus(v as KeyItemEntry['status'])}
                    options={[
                      { value: 'held', label: '持有中' },
                      { value: 'hidden', label: '隐藏中' },
                      { value: 'transferred', label: '已转交' },
                      { value: 'lost', label: '已遗失' },
                      { value: 'consumed', label: '已消耗' },
                    ]}
                  />
                  <input
                    className="input"
                    style={{ flex: 1 }}
                    placeholder="用途与叙事作用（例如：表盖内刻着旧浮标坐标，可开启灯塔暗门）"
                    value={itemSummary}
                    onChange={(e) => setItemSummary(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={!itemName.trim()}
                    onClick={() => {
                      const holder = book.characters.find((c) => c.id === itemHolderId);
                      upsertKeyItem(book.id, {
                        id: uid('item'),
                        name: itemName.trim(),
                        kind: itemKind,
                        holderCharacterId: holder?.id,
                        holderName: holder?.name,
                        status: itemStatus,
                        summary: itemSummary.trim(),
                        introducedChapter: currentWriteChapter,
                        lastUpdatedChapter: currentWriteChapter,
                        knownByCharacterIds: holder ? [holder.id] : [],
                      });
                      setItemName('');
                      setItemSummary('');
                    }}
                  >
                    <Plus size={13} />
                    登记器物
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 4: 全书体检与待办收件箱 */}
        {tab === 'health' && (
          <div className="stack" style={{ gap: 16 }}>
            {/* 统一待拍板建议收件箱 */}
            <div className="card stack" style={{ padding: 16, gap: 12 }}>
              <div className="row-between">
                <div className="row" style={{ gap: 7 }}>
                  <Inbox size={15} style={{ color: 'var(--accent)' }} />
                  <strong style={{ fontSize: 13.5 }}>
                    待拍板 AI 建议收件箱{totalPendingInbox > 0 ? `（${totalPendingInbox}）` : ''}
                  </strong>
                </div>
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  聚合架构反推、角色状态派生与定稿后蓝图联动建议，作者统一拍板
                </span>
              </div>

              {totalPendingInbox === 0 ? (
                <div className="row" style={{ fontSize: 12.5, color: 'var(--sage)', padding: '6px 0' }}>
                  <CheckCircle2 size={14} />
                  <span>所有 AI 派生建议均已处理完毕。</span>
                </div>
              ) : (
                <div className="stack" style={{ gap: 10 }}>
                  {pendingArchSuggestions.map((sug) => (
                    <div key={sug.id} className="health-card">
                      <div className="row-between">
                        <div className="row" style={{ gap: 6 }}>
                          <span className="badge badge-ochre">架构建议 · {sug.section}</span>
                          <strong style={{ fontSize: 13 }}>{sug.title}</strong>
                        </div>
                        <div className="row" style={{ gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => resolveSuggestion(book.id, sug.id, 'accepted')}
                          >
                            <Check size={12} />
                            采纳
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => resolveSuggestion(book.id, sug.id, 'dismissed')}
                          >
                            <X size={12} />
                            忽略
                          </button>
                        </div>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{sug.reason}</div>
                      <div className="diff-add" style={{ fontSize: 12 }}>
                        {sug.proposedText}
                      </div>
                    </div>
                  ))}

                  {pendingCharProposals.map((p) => (
                    <div key={p.id} className="health-card">
                      <div className="row-between">
                        <div className="row" style={{ gap: 6 }}>
                          <span className="badge badge-ochre">角色派生 · 第 {p.sourceChapter} 章</span>
                          <strong style={{ fontSize: 13 }}>
                            {p.characterName} → {p.proposedValue}
                          </strong>
                        </div>
                        <div className="row" style={{ gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => resolveCharacterProposal(book.id, p.id, 'accepted')}
                          >
                            采用
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => resolveCharacterProposal(book.id, p.id, 'kept')}
                          >
                            保留原设定
                          </button>
                        </div>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                        依据：{p.reason}
                      </div>
                    </div>
                  ))}

                  {pendingBpSuggestions.map((sug) => (
                    <div key={sug.id} className="health-card">
                      <div className="row-between">
                        <div className="row" style={{ gap: 6 }}>
                          <span className="badge badge-accent">蓝图联动 · 第 {sug.chapterNumber} 章</span>
                          <strong style={{ fontSize: 13 }}>
                            依据第 {sug.sourceFinalChapter} 章定稿：{sug.reason}
                          </strong>
                        </div>
                        <div className="row" style={{ gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => resolveBlueprintSuggestion(book.id, sug.id, 'accepted')}
                          >
                            接受
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => resolveBlueprintSuggestion(book.id, sug.id, 'dismissed')}
                          >
                            不用
                          </button>
                        </div>
                      </div>
                      <FieldDiff oldText={sug.oldText} newText={sug.newText} />
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 全书静态一致性体检 */}
            {(() => {
              const validIdSet = new Set(healthFindings.map((f) => f.id));
              const activeSelectedIds = selectedFindingIds.filter((id) => validIdSet.has(id));
              const selectedFindings = healthFindings.filter((f) =>
                activeSelectedIds.includes(f.id),
              );
              const allSelected =
                healthFindings.length > 0 && activeSelectedIds.length === healthFindings.length;

              const toggleSelectAll = () => {
                if (allSelected) {
                  setSelectedFindingIds([]);
                } else {
                  setSelectedFindingIds(healthFindings.map((f) => f.id));
                }
              };

              const toggleOneFinding = (id: string) => {
                setSelectedFindingIds((prev) => {
                  const cleaned = prev.filter((x) => validIdSet.has(x));
                  return cleaned.includes(id)
                    ? cleaned.filter((x) => x !== id)
                    : [...cleaned, id];
                });
              };

              const handleDispatchToAi = () => {
                if (selectedFindings.length === 0) return;
                const prompt = buildBatchHealthTodoPrompt(book, selectedFindings);
                clearAssistantFieldTarget();
                setAssistantOpen(true);
                void sendAssistantMessage(prompt);
                pushToast(
                  `已将 ${selectedFindings.length} 项待办合并提交给 AI 助手办理`,
                  'info',
                );
              };

              return (
                <div className="card stack" style={{ padding: 16, gap: 12 }}>
                  <div className="row-between" style={{ flexWrap: 'wrap', gap: 10 }}>
                    <div className="row" style={{ gap: 7 }}>
                      <Sparkles size={15} style={{ color: 'var(--accent)' }} />
                      <strong style={{ fontSize: 13.5 }}>
                        全书一致性静态体检（{healthFindings.length} 项发现）
                      </strong>
                    </div>

                    {healthFindings.length > 0 ? (
                      <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                        <label
                          className="row"
                          style={{
                            gap: 6,
                            fontSize: 12,
                            color: 'var(--text-secondary)',
                            cursor: 'pointer',
                            userSelect: 'none',
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={allSelected}
                            onChange={toggleSelectAll}
                          />
                          <span>
                            {allSelected ? '取消全选' : '全选'}
                            {activeSelectedIds.length > 0
                              ? `（已选 ${activeSelectedIds.length}/${healthFindings.length}）`
                              : ''}
                          </span>
                        </label>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={selectedFindings.length === 0}
                          onClick={handleDispatchToAi}
                        >
                          <Sparkles size={13} />
                          交给 AI 办理{selectedFindings.length > 0 ? ` (${selectedFindings.length})` : ''}
                        </button>
                      </div>
                    ) : (
                      <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                        实时核查角色死亡、伏笔逾期、秘密揭晓与蓝图缺口
                      </span>
                    )}
                  </div>

                  {healthFindings.length === 0 ? (
                    <div className="row" style={{ fontSize: 12.5, color: 'var(--sage)', padding: '6px 0' }}>
                      <CheckCircle2 size={14} />
                      <span>未发现明显结构或一致性冲突，全书状态健康！</span>
                    </div>
                  ) : (
                    <div className="stack" style={{ gap: 8 }}>
                      {healthFindings.map((f) => {
                        const checked = activeSelectedIds.includes(f.id);
                        return (
                          <div
                            key={f.id}
                            className={`health-card ${checked ? 'is-selected' : ''}`}
                          >
                            <div className="row-between" style={{ gap: 8 }}>
                              <label
                                className="row"
                                style={{ gap: 8, minWidth: 0, cursor: 'pointer', flex: 1 }}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleOneFinding(f.id)}
                                />
                                {f.severity === 'high' ? (
                                  <AlertTriangle size={14} style={{ color: 'var(--vermilion)', flexShrink: 0 }} />
                                ) : f.severity === 'medium' ? (
                                  <AlertTriangle size={14} style={{ color: 'var(--ochre)', flexShrink: 0 }} />
                                ) : (
                                  <BookOpen size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                                )}
                                <span
                                  className={`badge ${
                                    f.severity === 'high'
                                      ? 'badge-vermilion'
                                      : f.severity === 'medium'
                                        ? 'badge-ochre'
                                        : 'badge-neutral'
                                  }`}
                                >
                                  {f.severity === 'high' ? '高优先' : f.severity === 'medium' ? '提醒' : '建议'}
                                </span>
                                <strong style={{ fontSize: 13 }}>{f.title}</strong>
                              </label>
                              <button
                                type="button"
                                className="btn btn-sm"
                                style={{ flexShrink: 0 }}
                                onClick={() => {
                                  if (f.chapterNumber && f.targetStage === 'chapters') {
                                    setActiveChapterNumber(f.chapterNumber);
                                  }
                                  setStage(f.targetStage);
                                }}
                              >
                                前往处理
                                <ArrowUpRight size={12} />
                              </button>
                            </div>
                            <div
                              style={{
                                fontSize: 12,
                                color: 'var(--text-secondary)',
                                lineHeight: 1.55,
                                paddingLeft: 22,
                              }}
                            >
                              {f.detail}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        )}
      </div>
    </div>
  );
}

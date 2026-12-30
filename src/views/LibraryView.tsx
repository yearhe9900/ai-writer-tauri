import { useMemo, useRef, useState } from 'react';
import {
  ArchiveRestore,
  ArrowRight,
  BookMarked,
  BookPlus,
  Cpu,
  Download,
  FileUp,
  FolderOpen,
  GitBranch,
  HardDrive,
  Lock,
  Network,
  Palette,
  Search,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { openContextMenu } from '../components/ContextMenu';
import { backendClient, extractBackendError, isTauriRuntime } from '../services/client';
import { BookProject } from '../types/novel';
import { countChineseAndWords, formatShortDate } from '../utils/format';
import { selectStyleSamplesByQuantile } from '../utils/styleSample';
import { BookCoverArt } from '../components/BookCoverArt';
import { GenreSelect } from '../components/GenreSelect';
import { TrialSceneModal } from '../components/TrialSceneModal';
import { useT } from '../i18n';

const COVER_TONES: Array<{ key: BookProject['coverTone']; label: string }> = [
  { key: 'slate', label: '靛青' },
  { key: 'terracotta', label: '朱陶' },
  { key: 'forest', label: '松墨' },
  { key: 'ochre', label: '赭石' },
];

export function LibraryView() {
  const {
    books,
    settings,
    openBook,
    createBook,
    updateSetup,
    importNovelWithIntent,
    setCoverModalBookId,
    setExportModalOpen,
    deleteBook,
    openConfirm,
    setSettingsOpen,
    setAssistantOpen,
    clearAssistantFieldTarget,
    pushToast,
  } = useAppStore();
  const { t, tErr } = useT();
  const importFileInputRef = useRef<HTMLInputElement>(null);
  const [importFileLoading, setImportFileLoading] = useState(false);

  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string>(books[0]?.id ?? '');
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [trialOpen, setTrialOpen] = useState(false);
  const [pendingTrialStyle, setPendingTrialStyle] = useState('');
  const [pendingTrialIdea, setPendingTrialIdea] = useState('');

  const [newTitle, setNewTitle] = useState('');
  const [newSub, setNewSub] = useState('');
  const [newGenre, setNewGenre] = useState('悬疑');
  const [newTarget, setNewTarget] = useState(20);
  const [newWords, setNewWords] = useState(3000);
  const [newTone, setNewTone] = useState<BookProject['coverTone']>('slate');

  const [impTitle, setImpTitle] = useState('');
  const [impIntent, setImpIntent] = useState<'style-only' | 'breakdown' | 'manuscript'>('style-only');
  const [impIncludeKb, setImpIncludeKb] = useState(true);
  const [impIncludeStyle, setImpIncludeStyle] = useState(true);
  const [impIncludeBlueprints, setImpIncludeBlueprints] = useState(false);
  const [impText, setImpText] = useState('');

  const samplePreview = useMemo(() => {
    const segs = impText
      .split(/\n(?=第[零一二三四五六七八九十百千万0-9]+章|序章|后记)/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((seg, idx) => {
        const lines = seg.split('\n');
        const heading = lines[0]?.length <= 36 ? lines[0].trim() : `第 ${idx + 1} 章`;
        const body = lines[0]?.length <= 36 ? lines.slice(1).join('\n').trim() : seg;
        return { title: heading, content: body || seg };
      });
    return selectStyleSamplesByQuantile(segs, 25);
  }, [impText]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return books;
    return books.filter(
      (b) =>
        b.title.toLowerCase().includes(q) ||
        b.subtitle.toLowerCase().includes(q) ||
        b.setup.genre.toLowerCase().includes(q),
    );
  }, [books, query]);

  const selectedBook = books.find((b) => b.id === selectedId) ?? filtered[0] ?? null;

  const stats = useMemo(() => {
    if (!selectedBook) return null;
    const totalWords = selectedBook.chapters.reduce(
      (sum, c) => sum + countChineseAndWords(c.content),
      0,
    );
    const finalizedCount = selectedBook.chapters.filter((c) => c.status === 'finalized').length;
    const openThreads = selectedBook.threads.filter((t) => t.status !== 'resolved').length;
    const progress = Math.min(
      100,
      Math.round((finalizedCount / Math.max(1, selectedBook.setup.targetChapters)) * 100),
    );
    return { totalWords, finalizedCount, openThreads, progress };
  }, [selectedBook]);

  const enabledModels = settings.models.filter((m) => m.enabled !== false);
  const defaultModel =
    enabledModels.find((m) => m.id === settings.defaultModelId) ?? enabledModels[0] ?? null;

  return (
    <div className={books.length === 0 ? 'library-empty-layout' : 'library-layout'}>
      {books.length === 0 ? (
        <main className="library-empty-stage">
          <div className="library-empty-ambient" aria-hidden="true" />
          <div className="library-empty-inner">
            <div className="library-empty-hero">
              <div className="library-empty-seal" aria-hidden="true">
                <span className="library-empty-seal-char">砚</span>
                <span className="library-empty-seal-stamp">墨</span>
              </div>
              <div className="library-empty-eyebrow">
                INKWELL STUDIO · 本地优先长篇写作工作台
              </div>
              <h1 className="library-empty-headline">
                {t('lockHeadline1')}
                <span>{t('lockHeadline2')}</span>
              </h1>
              <p className="library-empty-lead">
                书案尚空，静待开卷。所有作品、设定与知识库均保存在本机，AI 仅在你的架构、视角边界与段落确认之内协助落笔。
              </p>
            </div>

            <div className="library-empty-cards">
              <button
                type="button"
                className="library-start-card primary"
                onClick={() => setCreateOpen(true)}
              >
                <div className="library-start-icon primary">
                  <BookPlus size={20} />
                </div>
                <div className="library-start-title">新建一部作品</div>
                <div className="library-start-desc">
                  设定书名、题材与目标章数，从作品设定、蓝图到正文循序展开。
                </div>
                <div className="library-start-cta">
                  立即开书
                  <ArrowRight size={13} />
                </div>
              </button>

              <button
                type="button"
                className="library-start-card"
                onClick={() => {
                  clearAssistantFieldTarget();
                  setAssistantOpen(true);
                }}
              >
                <div className="library-start-icon">
                  <Sparkles size={20} />
                </div>
                <div className="library-start-title">让 AI 助手帮我开书</div>
                <div className="library-start-desc">
                  在右侧对话栏聊聊灵感，直接生成书名、一句话梗概与角色草图并自动入库。
                </div>
                <div className="library-start-cta">
                  唤醒 AI 助手
                  <ArrowRight size={13} />
                </div>
              </button>

              <button
                type="button"
                className="library-start-card"
                onClick={() => setImportOpen(true)}
              >
                <div className="library-start-icon">
                  <FileUp size={20} />
                </div>
                <div className="library-start-title">导入原稿 / 拆书学习</div>
                <div className="library-start-desc">
                  支持 .txt / .md / .epub 导入续写，或独立拆解参考书的叙事与文风特点。
                </div>
                <div className="library-start-cta">
                  选择文档导入
                  <ArrowRight size={13} />
                </div>
              </button>
            </div>

            <div className="library-empty-footer">
              <div className="library-empty-pillars">
                <span className="library-pillar-item">
                  <HardDrive size={13} />
                  本机离线私密存储
                </span>
                <span className="library-pillar-item">
                  <Lock size={13} />
                  严守角色视角边界
                </span>
                <span className="library-pillar-item">
                  <GitBranch size={13} />
                  逐段对比安心精修
                </span>
              </div>

              <div className="library-empty-utils">
                <button
                  type="button"
                  className="library-util-link"
                  onClick={() => setTrialOpen(true)}
                >
                  <Sparkles size={13} />
                  立项前试写一段
                </button>
                <button
                  type="button"
                  className={`library-status-pill ${defaultModel ? 'ready' : 'pending'}`}
                  onClick={() => setSettingsOpen(true, 'models')}
                >
                  <Cpu size={13} />
                  <span>
                    {defaultModel
                      ? `模型就绪：${defaultModel.name}`
                      : '尚未配置 AI 模型 · 前往设置'}
                  </span>
                </button>
                <button
                  type="button"
                  className="library-util-link"
                  onClick={() => setSettingsOpen(true, 'backup')}
                >
                  <ArchiveRestore size={13} />
                  从 .ainovel 归档恢复
                </button>
              </div>
            </div>
          </div>
        </main>
      ) : (
        <>
          <main className="library-main">
            <div className="library-header">
              <div>
                <h1 className="library-title">{t('libraryTitle')}</h1>
                <p className="library-sub">{t('librarySub')}</p>
              </div>
              <div className="row">
                <button className="btn" onClick={() => setTrialOpen(true)}>
                  <Sparkles size={15} />
                  立项前试写
                </button>
                <button className="btn" onClick={() => setImportOpen(true)}>
                  <FileUp size={15} />
                  {t('importBtn')}
                </button>
                <button className="btn btn-primary" onClick={() => setCreateOpen(true)}>
                  <BookPlus size={15} />
                  {t('newBookBtn')}
                </button>
              </div>
            </div>

            <div className="library-toolbar">
              <div className="search-box">
                <Search size={15} />
                <input
                  className="input"
                  placeholder={t('searchBooks')}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                共 {filtered.length} 部作品
              </span>
            </div>

            {filtered.length ? (
              <div className="book-grid">
                {filtered.map((book) => {
                  const words = book.chapters.reduce(
                    (acc, c) => acc + countChineseAndWords(c.content),
                    0,
                  );
                  const finalized = book.chapters.filter((c) => c.status === 'finalized').length;
                  return (
                    <button
                      key={book.id}
                      type="button"
                      className={`book-card ${selectedBook?.id === book.id ? 'selected' : ''}`}
                      title={`点击快速进入《${book.title}》正文写作（右键更多操作）`}
                      onMouseEnter={() => setSelectedId(book.id)}
                      onFocus={() => setSelectedId(book.id)}
                      onClick={() => openBook(book.id, 'chapters')}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setSelectedId(book.id);
                        openContextMenu({
                          x: e.clientX,
                          y: e.clientY,
                          title: `《${book.title}》`,
                          items: [
                            {
                              id: 'bk-write',
                              label: t('enterWriting'),
                              icon: <ArrowRight size={14} />,
                              accent: true,
                              onSelect: () => openBook(book.id, 'chapters'),
                            },
                            { type: 'separator' },
                            {
                              id: 'bk-blueprints',
                              label: '打开章节蓝图',
                              icon: <Sparkles size={14} />,
                              onSelect: () => openBook(book.id, 'blueprints'),
                            },
                            {
                              id: 'bk-characters',
                              label: '打开角色时间线',
                              icon: <Users size={14} />,
                              onSelect: () => openBook(book.id, 'characters'),
                            },
                            {
                              id: 'bk-tree',
                              label: t('readOnlyTree'),
                              icon: <Network size={14} />,
                              onSelect: () => openBook(book.id, 'plot-tree'),
                            },
                            {
                              id: 'bk-kb',
                              label: '打开知识库',
                              icon: <BookMarked size={14} />,
                              onSelect: () => openBook(book.id, 'knowledge'),
                            },
                            { type: 'separator' },
                            {
                              id: 'bk-cover',
                              label: t('coverDesign'),
                              icon: <Palette size={14} />,
                              onSelect: () => setCoverModalBookId(book.id),
                            },
                            {
                              id: 'bk-export',
                              label: '导出 / 便携归档',
                              icon: <Download size={14} />,
                              onSelect: () => {
                                openBook(book.id, 'chapters');
                                setExportModalOpen(true);
                              },
                            },
                            { type: 'separator' },
                            {
                              id: 'bk-delete',
                              label: '永久删除作品',
                              icon: <Trash2 size={14} />,
                              danger: true,
                              onSelect: () => {
                                openConfirm({
                                  title: '删除作品',
                                  message: `确定从本地书房永久删除《${book.title}》吗？该作品的正文、设定与本地数据库将被移除，且无法撤销。`,
                                  confirmText: '确认删除',
                                  danger: true,
                                  onConfirm: () => deleteBook(book.id),
                                });
                              },
                            },
                          ],
                        });
                      }}
                    >
                      <div className="book-card-cover-wrap">
                        <BookCoverArt book={book} height={132} />
                        <span className="book-card-enter-pill">
                          进入写作
                          <ArrowRight size={12} />
                        </span>
                      </div>
                      <div className="book-card-body">
                        {(book.subtitle || book.setup.logline || book.setup.genre) && (
                          <div className="book-card-sub">
                            {book.subtitle || book.setup.logline || book.setup.genre}
                          </div>
                        )}
                        <div className="book-card-meta">
                          <span>{words.toLocaleString()} 字</span>
                          <span>
                            定稿 {finalized}/{book.setup.targetChapters} 章
                          </span>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="empty-state card">
                没有找到匹配的作品。试试清空搜索词，或点击右上角「新建作品」。
              </div>
            )}
          </main>

          <aside className="library-preview">
        {selectedBook && stats ? (
          <>
            <BookCoverArt book={selectedBook} height={140} rounded />

            <div>
              <div className="row-between">
                <h2 style={{ margin: 0, fontFamily: 'var(--font-serif)', fontSize: 19 }}>
                  {selectedBook.title}
                </h2>
                <span className="badge badge-neutral">
                  {formatShortDate(selectedBook.updatedAt)}
                </span>
              </div>
              <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
                {selectedBook.setup.logline || selectedBook.subtitle || '暂未填写一句话梗概。'}
              </p>
            </div>

            <div>
              <div className="row-between" style={{ fontSize: 12, marginBottom: 6 }}>
                <span style={{ color: 'var(--text-secondary)' }}>完稿进度</span>
                <span style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                  {stats.progress}%
                </span>
              </div>
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${stats.progress}%` }} />
              </div>
            </div>

            <div className="preview-stats">
              <div className="stat-tile">
                <div className="stat-num">{stats.totalWords.toLocaleString()}</div>
                <div className="stat-label">累计正文字数</div>
              </div>
              <div className="stat-tile">
                <div className="stat-num">{stats.finalizedCount}</div>
                <div className="stat-label">已定稿章节</div>
              </div>
              <div className="stat-tile">
                <div className="stat-num">{selectedBook.storySecrets.length}</div>
                <div className="stat-label">故事秘密边界</div>
              </div>
              <div className="stat-tile">
                <div className="stat-num">{stats.openThreads}</div>
                <div className="stat-label">未回收伏笔</div>
              </div>
            </div>

            <div className="stack" style={{ gap: 8 }}>
              <button
                className="btn btn-primary"
                onClick={() => openBook(selectedBook.id, 'chapters')}
              >
                {t('enterWriting')}
                <ArrowRight size={15} />
              </button>
              <div className="grid-2" style={{ gap: 8 }}>
                <button
                  className="btn btn-sm"
                  onClick={() => setCoverModalBookId(selectedBook.id)}
                >
                  <Palette size={13} />
                  {t('coverDesign')}
                </button>
                <button
                  className="btn btn-sm"
                  onClick={() => openBook(selectedBook.id, 'plot-tree')}
                >
                  {t('readOnlyTree')}
                </button>
              </div>
              <div className="grid-2" style={{ gap: 8 }}>
                <button
                  className="btn btn-sm"
                  onClick={() => openBook(selectedBook.id, 'blueprints')}
                >
                  章节蓝图
                </button>
                <button
                  className="btn btn-sm"
                  onClick={() => openBook(selectedBook.id, 'characters')}
                >
                  角色时间线
                </button>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                style={{ color: 'var(--vermilion)', alignSelf: 'flex-start', marginTop: 4 }}
                onClick={() => {
                  openConfirm({
                    title: '删除作品',
                    message: `确定从本地书房永久删除《${selectedBook.title}》吗？该作品的正文、设定与本地数据库将被移除，且无法撤销。`,
                    confirmText: '确认删除',
                    danger: true,
                    onConfirm: () => deleteBook(selectedBook.id),
                  });
                }}
              >
                <Trash2 size={13} />
                删除作品
              </button>
            </div>
          </>
            ) : (
              <div className="empty-state">选择左侧作品以预览概览与进度</div>
            )}
          </aside>
        </>
      )}

      {createOpen && (
        <div className="overlay-backdrop" onClick={() => setCreateOpen(false)}>
          <div className="modal-panel" style={{ width: 480 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">新建作品</h3>
              <button className="btn btn-ghost btn-icon btn-sm" onClick={() => setCreateOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <div className="modal-body stack">
              {(pendingTrialStyle || pendingTrialIdea) && (
                <div
                  className="row-between"
                  style={{
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: 'var(--accent-soft)',
                    color: 'var(--accent)',
                    fontSize: 12,
                    gap: 8,
                  }}
                >
                  <span>已带入试写手感与构思，建书后将自动填入梗概与文风约束。</span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ height: 22, padding: '0 6px', fontSize: 11 }}
                    onClick={() => {
                      setPendingTrialStyle('');
                      setPendingTrialIdea('');
                    }}
                  >
                    清除
                  </button>
                </div>
              )}
              <div>
                <label className="field-label">书名</label>
                <input
                  className="input"
                  placeholder="例如：北纬三十度的钟楼"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  autoFocus
                />
              </div>
              <div>
                <label className="field-label">副标题 / 备注</label>
                <input
                  className="input"
                  placeholder="可选"
                  value={newSub}
                  onChange={(e) => setNewSub(e.target.value)}
                />
              </div>
              <div className="grid-2">
                <div>
                  <label className="field-label">题材</label>
                  <GenreSelect value={newGenre} onChange={setNewGenre} />
                </div>
                <div>
                  <label className="field-label">封面色调</label>
                  <div className="row" style={{ flexWrap: 'wrap' }}>
                    {COVER_TONES.map((t) => (
                      <button
                        key={t.key}
                        type="button"
                        className={`btn btn-sm ${newTone === t.key ? 'btn-primary' : ''}`}
                        onClick={() => setNewTone(t.key)}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <div className="grid-2">
                <div>
                  <label className="field-label">目标总章数</label>
                  <input
                    className="input"
                    type="number"
                    min={1}
                    value={newTarget}
                    onChange={(e) => setNewTarget(Number(e.target.value) || 20)}
                  />
                </div>
                <div>
                  <label className="field-label">单章目标字数</label>
                  <input
                    className="input"
                    type="number"
                    min={300}
                    step={200}
                    value={newWords}
                    onChange={(e) => setNewWords(Number(e.target.value) || 3000)}
                  />
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn" onClick={() => setCreateOpen(false)}>
                取消
              </button>
              <button
                className="btn btn-primary"
                disabled={!newTitle.trim()}
                onClick={() => {
                  const createdId = createBook({
                    title: newTitle,
                    subtitle: newSub,
                    genre: newGenre,
                    targetChapters: newTarget,
                    wordsPerChapter: newWords,
                    coverTone: newTone,
                  });
                  if (pendingTrialIdea || pendingTrialStyle) {
                    updateSetup(createdId, {
                      ...(pendingTrialIdea ? { logline: pendingTrialIdea } : {}),
                      ...(pendingTrialStyle ? { styleNotes: pendingTrialStyle } : {}),
                    });
                    setPendingTrialIdea('');
                    setPendingTrialStyle('');
                  }
                  setCreateOpen(false);
                }}
              >
                创建并进入设定
              </button>
            </div>
          </div>
        </div>
      )}

      {importOpen && (
        <div className="overlay-backdrop" onClick={() => setImportOpen(false)}>
          <div className="modal-panel" style={{ width: 680 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h3 className="modal-title">导入与拆书学习（三意图隔离）</h3>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  参考书绝不自动污染本书设定、角色与蓝图；原稿按 蓝图 → 角色 顺序归一化
                </div>
              </div>
              <button className="btn btn-ghost btn-icon btn-sm" onClick={() => setImportOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <div className="modal-body stack">
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
                {(
                  [
                    ['style-only', '只学文风（推荐）', '五分位采样，隔离存为档案'],
                    ['breakdown', '拆解参考书', '隔离档案，不改本书设定'],
                    ['manuscript', '导入我的原稿', '按章导入定稿并接续写作'],
                  ] as const
                ).map(([key, label, desc]) => (
                  <button
                    key={key}
                    type="button"
                    className="card"
                    style={{
                      padding: 12,
                      textAlign: 'left',
                      borderColor: impIntent === key ? 'var(--accent)' : 'var(--border-subtle)',
                      background: impIntent === key ? 'var(--accent-soft)' : 'var(--bg-surface)',
                    }}
                    onClick={() => setImpIntent(key)}
                  >
                    <div style={{ fontSize: 13, fontWeight: 600 }}>{label}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 4 }}>
                      {desc}
                    </div>
                  </button>
                ))}
              </div>

              {impIntent === 'breakdown' && (
                <div className="row" style={{ flexWrap: 'wrap', fontSize: 12 }}>
                  <label className="row" style={{ cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={impIncludeKb}
                      onChange={(e) => setImpIncludeKb(e.target.checked)}
                    />
                    写入参考隔离书架
                  </label>
                  <label className="row" style={{ cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={impIncludeStyle}
                      onChange={(e) => setImpIncludeStyle(e.target.checked)}
                    />
                    五分位提取文风
                  </label>
                  <label className="row" style={{ cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={impIncludeBlueprints}
                      onChange={(e) => setImpIncludeBlueprints(e.target.checked)}
                    />
                    拆解章纲样本
                  </label>
                </div>
              )}

              <div>
                <label className="field-label">作品 / 来源书名</label>
                <input
                  className="input"
                  placeholder="输入作品或参考书名称"
                  value={impTitle}
                  onChange={(e) => setImpTitle(e.target.value)}
                />
              </div>

              <div>
                <div className="row-between" style={{ marginBottom: 4 }}>
                  <label className="field-label" style={{ marginBottom: 0 }}>
                    粘贴文本或选择本地文件（.txt / .md / .epub）
                  </label>
                  <input
                    ref={importFileInputRef}
                    type="file"
                    accept=".txt,.md,.markdown,.epub"
                    style={{ display: 'none' }}
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      setImportFileLoading(true);
                      try {
                        if (isTauriRuntime()) {
                          const buf = new Uint8Array(await file.arrayBuffer());
                          const parsed = await backendClient.parseImportedDocumentBytes(
                            file.name,
                            Array.from(buf),
                          );
                          if (parsed) {
                            if (!impTitle.trim() || impTitle === '雾港手记') {
                              setImpTitle(parsed.title);
                            }
                            setImpText(parsed.rawText);
                            pushToast(
                              `已解析 ${file.name}（${parsed.format.toUpperCase()} · ${parsed.chapters.length} 章）`,
                              'success',
                            );
                          }
                        } else if (file.name.toLowerCase().endsWith('.epub')) {
                          pushToast('EPUB 解析需要在桌面端运行，浏览器预览支持 .txt / .md', 'warn');
                        } else {
                          const text = await file.text();
                          if (!impTitle.trim()) {
                            setImpTitle(file.name.replace(/\.[^.]+$/, ''));
                          }
                          setImpText(text);
                          pushToast(`已载入本地文件 ${file.name}`, 'success');
                        }
                      } catch (err) {
                        const { code, detail } = extractBackendError(err);
                        pushToast(detail ? `${tErr(code)}：${detail}` : tErr(code), 'warn');
                      } finally {
                        setImportFileLoading(false);
                        e.target.value = '';
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={importFileLoading}
                    onClick={() => importFileInputRef.current?.click()}
                  >
                    <FolderOpen size={12} />
                    {importFileLoading ? '解析中…' : '选择本地文件'}
                  </button>
                </div>
                <textarea
                  className="textarea"
                  rows={7}
                  placeholder="粘贴章节文本，或点击右上角「选择本地文件」导入 .txt / .md / .epub"
                  value={impText}
                  onChange={(e) => setImpText(e.target.value)}
                />
                <div className="field-hint">
                  有效采样 {samplePreview.selected.length} 章 · 已跳过非正文 {samplePreview.skippedMetaCount} 篇 / 短章 {samplePreview.skippedShortCount} 章 · 预估文风分析 ≈ {samplePreview.estimatedTokens} tokens
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn" onClick={() => setImportOpen(false)}>
                取消
              </button>
              <button
                className="btn btn-primary"
                disabled={!impText.trim()}
                onClick={() => {
                  importNovelWithIntent({
                    title: impTitle,
                    rawText: impText,
                    intent: impIntent,
                    targetBookId: selectedBook?.id,
                    options: {
                      includeKnowledge: impIncludeKb,
                      includeStyle: impIncludeStyle,
                      includeBlueprints: impIncludeBlueprints,
                    },
                  });
                  setImportOpen(false);
                }}
              >
                开始导入
              </button>
            </div>
          </div>
        </div>
      )}

      <TrialSceneModal
        open={trialOpen}
        onClose={() => setTrialOpen(false)}
        onAdoptAndCreate={(preset) => {
          setPendingTrialIdea(preset.idea);
          setPendingTrialStyle(preset.styleNotes);
          setTrialOpen(false);
          setCreateOpen(true);
        }}
      />
    </div>
  );
}

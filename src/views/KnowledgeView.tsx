import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookMarked,
  Copy,
  FilePlus2,
  FileText,
  Lock,
  Save,
  Search,
  Shield,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import {
  ContextMenuItem,
  copyToClipboard,
  openContextMenu,
} from '../components/ContextMenu';
import { BookProject, MaterialRole } from '../types/novel';
import { searchKnowledgeLocal } from '../services/mockApi';
import { backendClient, extractBackendError, isTauriRuntime } from '../services/client';
import { SingleFieldPatchPopover } from '../components/SingleFieldPatchPopover';
import { countChineseAndWords, formatShortDate } from '../utils/format';
import { useT } from '../i18n';

interface Props {
  book: BookProject;
}

interface DisplayHit {
  docId: string;
  docTitle: string;
  materialRole: 'author-material' | 'finalized-chapter';
  sourceChapter?: number;
  snippet: string;
  score: number;
}

type RightPaneMode = 'doc' | 'archive' | 'create' | 'search';

export function KnowledgeView({ book }: Props) {
  const {
    settings,
    activeChapterNumber,
    addKnowledgeDoc,
    updateKnowledgeDoc,
    deleteKnowledgeDoc,
    applyReferenceArchiveToBook,
    deleteReferenceArchive,
    openAssistantForKnowledgeQa,
    openAssistantForField,
    openConfirm,
    setActiveChapterNumber,
    setStage,
    pushToast,
  } = useAppStore();
  const { tErr } = useT();

  const [shelf, setShelf] = useState<'author-material' | 'finalized-chapter' | 'reference'>(
    'author-material',
  );
  const [rightMode, setRightMode] = useState<RightPaneMode>('doc');
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [selectedArchiveId, setSelectedArchiveId] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [scopeChapter, setScopeChapter] = useState<number>(Math.max(1, activeChapterNumber || 1));
  const [rustHits, setRustHits] = useState<DisplayHit[] | null>(null);

  // 新建表单
  const [newTitle, setNewTitle] = useState('');
  const [newContent, setNewContent] = useState('');

  // 当前选中创作资料的原地编辑缓冲
  const [editTitle, setEditTitle] = useState('');
  const [editContent, setEditContent] = useState('');

  const [conflict, setConflict] = useState<{
    title: string;
    content: string;
    existingId: string;
  } | null>(null);

  const fileRef = useRef<HTMLInputElement>(null);

  const authorDocs = useMemo(
    () => book.knowledge.filter((d) => d.materialRole === 'author-material'),
    [book.knowledge],
  );
  const finalDocs = useMemo(
    () =>
      book.knowledge
        .filter((d) => d.materialRole === 'finalized-chapter')
        .sort((a, b) => (a.sourceChapter ?? 0) - (b.sourceChapter ?? 0)),
    [book.knowledge],
  );
  const refDocs = useMemo(
    () => book.knowledge.filter((d) => d.materialRole === 'reference'),
    [book.knowledge],
  );

  const shelfDocs =
    shelf === 'author-material' ? authorDocs : shelf === 'finalized-chapter' ? finalDocs : refDocs;

  // 左栏快速过滤
  const filteredShelfDocs = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return shelfDocs;
    return shelfDocs.filter(
      (d) => d.title.toLowerCase().includes(q) || d.content.toLowerCase().includes(q),
    );
  }, [shelfDocs, query]);

  const filteredArchives = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return book.referenceArchives;
    return book.referenceArchives.filter(
      (a) =>
        a.sourceTitle.toLowerCase().includes(q) || a.styleSummary.toLowerCase().includes(q),
    );
  }, [book.referenceArchives, query]);

  // 自动选中第一条有效记录
  const activeDoc =
    book.knowledge.find((d) => d.id === selectedDocId && d.materialRole === shelf) ??
    filteredShelfDocs[0] ??
    shelfDocs[0] ??
    null;

  const activeArchive =
    book.referenceArchives.find((a) => a.id === selectedArchiveId) ??
    filteredArchives[0] ??
    book.referenceArchives[0] ??
    null;

  // 当选中创作资料变化时同步编辑器内容
  useEffect(() => {
    if (activeDoc && activeDoc.materialRole === 'author-material') {
      setEditTitle(activeDoc.title);
      setEditContent(activeDoc.content);
    }
  }, [activeDoc?.id, activeDoc?.updatedAt]);

  // 分道检索（桌面端优先走 Rust）
  const localHits = useMemo<DisplayHit[]>(
    () =>
      searchKnowledgeLocal(book, query, scopeChapter).map((h) => ({
        docId: h.docId,
        docTitle: h.docTitle,
        materialRole:
          h.materialRole === 'finalized-chapter' ? 'finalized-chapter' : 'author-material',
        sourceChapter: h.sourceChapter,
        snippet: h.snippet,
        score: h.score,
      })),
    [book, query, scopeChapter],
  );

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed || !isTauriRuntime()) {
      setRustHits(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const embModel = settings.routing.embedding
          ? settings.models.find((m) => m.id === settings.routing.embedding) ?? null
          : null;
        const rrModel = settings.routing.rerank
          ? settings.models.find((m) => m.id === settings.routing.rerank) ?? null
          : null;
        const res =
          embModel || rrModel
            ? await backendClient.searchKnowledgeHybrid({
                bookId: book.id,
                query: trimmed,
                currentChapter: scopeChapter,
                includeFinalizedLane: true,
                embeddingModel: embModel
                  ? {
                      id: embModel.id,
                      name: embModel.name,
                      protocol: embModel.protocol,
                      baseUrl: embModel.baseUrl,
                      modelName: embModel.modelName,
                      contextWindow: embModel.contextWindow,
                      isLocal: embModel.isLocal,
                    }
                  : null,
                rerankModel: rrModel
                  ? {
                      id: rrModel.id,
                      name: rrModel.name,
                      protocol: rrModel.protocol,
                      baseUrl: rrModel.baseUrl,
                      modelName: rrModel.modelName,
                      contextWindow: rrModel.contextWindow,
                      isLocal: rrModel.isLocal,
                    }
                  : null,
                proxy: settings.proxy,
              })
            : await backendClient.searchKnowledgeLanes(book.id, trimmed, scopeChapter, true);
        if (cancelled || !res) return;
        const merged: DisplayHit[] = [
          ...res.authorMaterial.map((h) => ({
            docId: h.docId,
            docTitle: h.docTitle,
            materialRole: 'author-material' as const,
            snippet: h.snippet,
            score: h.score,
          })),
          ...res.finalizedChapter.map((h) => ({
            docId: h.docId,
            docTitle: h.docTitle,
            materialRole: 'finalized-chapter' as const,
            sourceChapter: h.sourceChapter,
            snippet: h.snippet,
            score: h.score,
          })),
        ];
        setRustHits(merged);
      } catch {
        if (!cancelled) setRustHits(null);
      }
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [book.id, book.updatedAt, query, scopeChapter]);

  const hits = rustHits ?? localHits;

  const isDirty =
    Boolean(activeDoc && activeDoc.materialRole === 'author-material') &&
    (editTitle.trim() !== activeDoc!.title || editContent !== activeDoc!.content);

  const handleSaveActiveDoc = () => {
    if (!activeDoc || activeDoc.materialRole !== 'author-material') return;
    if (!editContent.trim()) {
      pushToast('资料内容不能为空', 'warn');
      return;
    }
    updateKnowledgeDoc(book.id, activeDoc.id, editContent, editTitle.trim() || activeDoc.title);
  };

  // 支持 ⌘S / Ctrl+S 保存当前创作资料
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (useAppStore.getState().settingsOpen) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        if (rightMode === 'doc' && activeDoc?.materialRole === 'author-material' && isDirty) {
          e.preventDefault();
          handleSaveActiveDoc();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [rightMode, activeDoc?.id, isDirty, editTitle, editContent]);

  const tryImportDoc = (title: string, content: string, role: MaterialRole = 'author-material') => {
    const same = book.knowledge.find((d) => d.title === title && d.materialRole === role);
    if (same) {
      if (same.content.trim() === content.trim()) {
        pushToast('已存在完全相同的资料，已跳过重复导入', 'info');
        return;
      }
      setConflict({ title, content, existingId: same.id });
      return;
    }
    addKnowledgeDoc(book.id, title, content, role);
    setShelf(role);
    setRightMode('doc');
  };

  const handleFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      let text = '';
      if (isTauriRuntime() && file.name.toLowerCase().endsWith('.epub')) {
        const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
        const parsed = await backendClient.parseImportedDocumentBytes(file.name, bytes);
        if (!parsed || !parsed.rawText.trim()) {
          pushToast('未能从 EPUB 中提取到正文内容', 'warn');
          return;
        }
        text = parsed.rawText;
      } else {
        text = await file.text();
      }
      tryImportDoc(file.name, text, shelf === 'reference' ? 'reference' : 'author-material');
    } catch (err) {
      const { code, detail } = extractBackendError(err);
      pushToast(detail ? `${tErr(code)}：${detail}` : tErr(code), 'warn');
    } finally {
      e.target.value = '';
    }
  };

  const effectiveMode: RightPaneMode =
    rightMode === 'create'
      ? 'create'
      : rightMode === 'search'
        ? 'search'
        : shelf === 'reference' && !activeDoc && activeArchive
          ? 'archive'
          : rightMode === 'archive' && shelf === 'reference' && activeArchive
            ? 'archive'
            : 'doc';

  const openHitDoc = (docId: string, role: MaterialRole) => {
    setShelf(role);
    setSelectedDocId(docId);
    setRightMode('doc');
  };

  return (
    <div className="split-list-detail">
      {/* 左栏：三书架目录 + 即时检索 + 快捷入库 */}
      <div className="list-pane">
        <div className="list-pane-header">
          <strong style={{ fontSize: 13 }}>知识库 ({book.knowledge.length})</strong>
          <div className="row" style={{ gap: 4 }}>
            <input
              ref={fileRef}
              type="file"
              accept=".txt,.md,.epub"
              style={{ display: 'none' }}
              onChange={handleFilePick}
            />
            <button
              type="button"
              className="btn btn-sm"
              style={{ padding: '0 8px' }}
              title="导入 .txt / .md / .epub 文档"
              onClick={() => fileRef.current?.click()}
            >
              <Upload size={13} />
              导入
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              style={{ padding: '0 8px' }}
              onClick={() => {
                setShelf('author-material');
                setRightMode('create');
              }}
            >
              <FilePlus2 size={13} />
              新建
            </button>
          </div>
        </div>

        <div className="kb-pane-controls">
          <div className="kb-shelf-tabs">
            <button
              type="button"
              className={`kb-shelf-tab ${shelf === 'author-material' ? 'active' : ''}`}
              onClick={() => {
                setShelf('author-material');
                if (rightMode === 'archive') setRightMode('doc');
              }}
            >
              创作 ({authorDocs.length})
            </button>
            <button
              type="button"
              className={`kb-shelf-tab ${shelf === 'finalized-chapter' ? 'active' : ''}`}
              onClick={() => {
                setShelf('finalized-chapter');
                if (rightMode === 'archive' || rightMode === 'create') setRightMode('doc');
              }}
            >
              定稿 ({finalDocs.length})
            </button>
            <button
              type="button"
              className={`kb-shelf-tab ${shelf === 'reference' ? 'active' : ''}`}
              onClick={() => {
                setShelf('reference');
                if (rightMode === 'create') {
                  setRightMode(book.referenceArchives.length > 0 ? 'archive' : 'doc');
                }
              }}
            >
              参考 ({refDocs.length + book.referenceArchives.length})
            </button>
          </div>

          <div className="kb-search-row">
            <div className="search-box" style={{ flex: 1, maxWidth: '100%' }}>
              <Search size={13} />
              <input
                className="input"
                style={{ padding: '5px 8px 5px 28px', fontSize: 12 }}
                placeholder="检索或过滤资料…"
                value={query}
                onChange={(e) => {
                  const val = e.target.value;
                  setQuery(val);
                  if (val.trim()) {
                    setRightMode('search');
                  } else if (rightMode === 'search') {
                    setRightMode('doc');
                  }
                }}
              />
            </div>
            {query.trim() && (
              <button
                type="button"
                className="btn btn-ghost btn-icon btn-sm"
                style={{ width: 26, height: 26 }}
                title="清空检索"
                onClick={() => {
                  setQuery('');
                  if (rightMode === 'search') setRightMode('doc');
                }}
              >
                <X size={13} />
              </button>
            )}
          </div>

          <div className="kb-quick-actions">
            <button
              type="button"
              className={`kb-quick-btn ${effectiveMode === 'search' ? 'active' : ''}`}
              onClick={() => setRightMode(effectiveMode === 'search' ? 'doc' : 'search')}
            >
              <Shield size={12} />
              <span>分道检索</span>
            </button>
            <button
              type="button"
              className="kb-quick-btn accent"
              onClick={() => openAssistantForKnowledgeQa(book.id, scopeChapter, false)}
            >
              <Sparkles size={12} />
              <span>AI 问答</span>
            </button>
          </div>
        </div>

        <div className="list-pane-scroll">
          {shelf === 'reference' && filteredArchives.length > 0 && (
            <>
              <div className="kb-list-section-label">拆书分析档案</div>
              {filteredArchives.map((arch) => (
                <button
                  key={arch.id}
                  type="button"
                  className={`list-row ${effectiveMode === 'archive' && activeArchive?.id === arch.id ? 'active' : ''}`}
                  onClick={() => {
                    setSelectedArchiveId(arch.id);
                    setRightMode('archive');
                  }}
                >
                  <div className="list-row-title">
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {arch.sourceTitle}
                    </span>
                    <span className="badge badge-ochre" style={{ fontSize: 10 }}>
                      {arch.intent === 'style-only' ? '文风' : '拆解'}
                    </span>
                  </div>
                  <div className="list-row-meta">
                    <span>采样 {arch.sampledChapters.length} 章</span>
                    <span>{arch.appliedToBookAt ? '已应用' : '已隔离'}</span>
                  </div>
                </button>
              ))}
            </>
          )}

          {filteredShelfDocs.length > 0 ? (
            <>
              {shelf === 'reference' && filteredArchives.length > 0 && (
                <div className="kb-list-section-label" style={{ marginTop: 6 }}>
                  参考书原文
                </div>
              )}
              {filteredShelfDocs.map((doc) => {
                const selected = effectiveMode === 'doc' && activeDoc?.id === doc.id;
                return (
                  <button
                    key={doc.id}
                    type="button"
                    className={`list-row ${selected ? 'active' : ''}`}
                    onClick={() => {
                      setSelectedDocId(doc.id);
                      setRightMode('doc');
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setSelectedDocId(doc.id);
                      setRightMode('doc');
                      const items: ContextMenuItem[] = [
                        {
                          id: 'kb-open',
                          label: doc.materialRole === 'author-material' ? '打开编辑' : '打开查看',
                          icon: <FileText size={14} />,
                          onSelect: () => {
                            setSelectedDocId(doc.id);
                            setRightMode('doc');
                          },
                        },
                        {
                          id: 'kb-ai',
                          label: 'AI 整理与提问',
                          icon: <Sparkles size={14} />,
                          accent: true,
                          onSelect: () => {
                            openAssistantForKnowledgeQa(
                              book.id,
                              scopeChapter,
                              true,
                              `请帮我梳理知识库文档《${doc.title}》的核心设定要点，并指出与当前作品可能需要注意的衔接细节。`,
                            );
                          },
                        },
                        {
                          id: 'kb-copy',
                          label: '复制资料全文',
                          icon: <Copy size={14} />,
                          disabled: !doc.content.trim(),
                          onSelect: async () => {
                            await copyToClipboard(doc.content, `《${doc.title}》`);
                          },
                        },
                      ];
                      if (doc.materialRole === 'author-material') {
                        items.push(
                          { type: 'separator' },
                          {
                            id: 'kb-delete',
                            label: '删除资料',
                            icon: <Trash2 size={14} />,
                            danger: true,
                            onSelect: () => {
                              openConfirm({
                                title: `删除资料《${doc.title}》`,
                                message: '删除后该资料及其检索分块将被移除，无法撤销。',
                                confirmText: '确认删除',
                                danger: true,
                                onConfirm: () => deleteKnowledgeDoc(book.id, doc.id),
                              });
                            },
                          },
                        );
                      }
                      openContextMenu({
                        x: e.clientX,
                        y: e.clientY,
                        title: doc.title,
                        items,
                      });
                    }}
                  >
                    <div className="list-row-title">
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {doc.title}
                      </span>
                      <span className="badge badge-neutral" style={{ fontSize: 10, flexShrink: 0 }}>
                        {doc.chunks.length} 块
                      </span>
                    </div>
                    <div className="list-row-meta">
                      <span>
                        {doc.materialRole === 'finalized-chapter' && doc.sourceChapter
                          ? `第 ${doc.sourceChapter} 章定稿`
                          : `${countChineseAndWords(doc.content).toLocaleString()} 字`}
                      </span>
                      <span>{formatShortDate(doc.updatedAt)}</span>
                    </div>
                  </button>
                );
              })}
            </>
          ) : shelf === 'reference' && filteredArchives.length > 0 ? null : (
            <div style={{ padding: '20px 12px', textAlign: 'center', fontSize: 12, color: 'var(--text-muted)' }}>
              {query.trim() ? '无匹配资料' : '当前书架暂无内容'}
            </div>
          )}
        </div>
      </div>

      {/* 右栏：专注工作区（新建 / 分道检索 / 文档阅读与原地编辑 / 拆书档案） */}
      <div className="kb-detail-pane">
        {effectiveMode === 'create' ? (
          <div className="kb-editor-shell">
            <div className="kb-detail-toolbar">
              <div className="row" style={{ gap: 8, minWidth: 0 }}>
                <FilePlus2 size={15} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                <strong style={{ fontSize: 14 }}>新建创作资料</strong>
                <span className="badge badge-accent">创作资料道 · AI 自动检索</span>
              </div>
              <div className="row" style={{ gap: 6 }}>
                <SingleFieldPatchPopover
                  fieldLabel={newTitle.trim() ? `新建资料 · ${newTitle.trim()}` : '新建创作资料'}
                  currentText={newContent}
                  onApply={(next) => setNewContent(next)}
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setRightMode('doc')}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={!newContent.trim()}
                  onClick={() => {
                    tryImportDoc(newTitle.trim() || '新建资料.md', newContent, 'author-material');
                    setNewTitle('');
                    setNewContent('');
                  }}
                >
                  <Save size={13} />
                  切块入库
                </button>
              </div>
            </div>

            <div className="kb-editor-body">
              <input
                className="kb-title-input"
                placeholder="输入资料标题（例如：剑修境界与宗门制度.md）"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                autoFocus
              />
              <textarea
                className="kb-content-editor"
                placeholder="在此撰写背景设定、器物规则、势力关系……或点击右上角「AI 补全」在右侧独立对话栏生成并一键写入。"
                value={newContent}
                onChange={(e) => setNewContent(e.target.value)}
              />
            </div>
          </div>
        ) : effectiveMode === 'search' ? (
          <div className="page-scroll">
            <div className="page-inner stack" style={{ gap: 16 }}>
              <div className="row-between" style={{ flexWrap: 'wrap', gap: 10 }}>
                <div>
                  <h1 className="page-title" style={{ fontSize: 18 }}>
                    资料检索与防剧透核验
                  </h1>
                  <p className="page-desc">
                    按当前写作进度检索创作资料与已定稿前文，自动避开第 {scopeChapter} 章及之后内容与拆书参考。
                  </p>
                </div>
                <div className="row" style={{ gap: 8 }}>
                  <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>当前写作章：</span>
                  <input
                    className="input"
                    type="number"
                    min={1}
                    style={{ width: 68, padding: '4px 8px' }}
                    value={scopeChapter}
                    onChange={(e) => setScopeChapter(Math.max(1, Number(e.target.value) || 1))}
                  />
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() =>
                      openAssistantForKnowledgeQa(
                        book.id,
                        scopeChapter,
                        Boolean(query.trim()),
                        query.trim()
                          ? `请结合知识库中关于「${query.trim()}」的相关设定与第 ${scopeChapter} 章之前的定稿内容，为我梳理关键事实并指出潜在冲突或可展开细节。`
                          : '',
                      )
                    }
                  >
                    <Sparkles size={13} />
                    {query.trim() ? '交给 AI 追问' : '打开知识库 AI 问答'}
                  </button>
                </div>
              </div>

              <div className="search-box" style={{ maxWidth: '100%' }}>
                <Search size={15} />
                <input
                  className="input"
                  placeholder="输入设定词、器物名、地名或人物名检索…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  autoFocus
                />
              </div>

              {query.trim() ? (
                hits.length > 0 ? (
                  <div className="stack" style={{ gap: 8 }}>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      共命中 {hits.length} 段（点击任意结果可直接打开原文）
                    </div>
                    {hits.map((h, i) => (
                      <button
                        key={`${h.docId}-${i}`}
                        type="button"
                        className="card kb-hit-card"
                        onClick={() => openHitDoc(h.docId, h.materialRole)}
                      >
                        <div className="row-between" style={{ width: '100%' }}>
                          <span className="row" style={{ gap: 6 }}>
                            <strong style={{ fontSize: 13 }}>{h.docTitle}</strong>
                            <span
                              className={`badge ${h.materialRole === 'author-material' ? 'badge-accent' : 'badge-sage'}`}
                            >
                              {h.materialRole === 'author-material'
                                ? '创作资料道'
                                : `定稿道 · 第 ${h.sourceChapter} 章`}
                            </span>
                          </span>
                          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                            相关度 {h.score}
                          </span>
                        </div>
                        <div className="kb-hit-snippet">{h.snippet}</div>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="empty-state card" style={{ padding: 28 }}>
                    未命中「{query.trim()}」相关片段（已自动排除拆书参考与第 {scopeChapter} 章及之后的定稿）。
                  </div>
                )
              ) : (
                <div className="empty-state card" style={{ padding: 28 }}>
                  输入关键词即可实时验证写作/审稿时的分道召回效果，或点击右上角「打开知识库 AI 问答」直接向 AI 提问。
                </div>
              )}
            </div>
          </div>
        ) : effectiveMode === 'archive' && activeArchive ? (
          <div className="page-scroll">
            <div className="page-inner stack" style={{ gap: 16 }}>
              <div className="row-between" style={{ flexWrap: 'wrap', gap: 10 }}>
                <div className="stack" style={{ gap: 4 }}>
                  <div className="row" style={{ gap: 8 }}>
                    <h1 className="page-title" style={{ fontSize: 19 }}>
                      {activeArchive.sourceTitle}
                    </h1>
                    <span className="badge badge-ochre">
                      {activeArchive.intent === 'style-only' ? '只学文风' : '隔离拆解'}
                    </span>
                    {activeArchive.appliedToBookAt && (
                      <span className="badge badge-sage">已复制到本书</span>
                    )}
                  </div>
                  <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    <Lock size={11} style={{ verticalAlign: -1, marginRight: 4 }} />
                    拆书参考常驻硬隔离，绝不混入正文起草、审稿与修稿检索。
                  </span>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => applyReferenceArchiveToBook(book.id, activeArchive.id, 'replace')}
                  >
                    替换到本书文风
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => applyReferenceArchiveToBook(book.id, activeArchive.id, 'append')}
                  >
                    追加到本书文风
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ color: 'var(--vermilion)' }}
                    onClick={() =>
                      openConfirm({
                        title: '删除拆书参考档案',
                        message: `确定删除参考档案「${activeArchive.sourceTitle}」吗？`,
                        confirmText: '确认删除',
                        danger: true,
                        onConfirm: () => deleteReferenceArchive(book.id, activeArchive.id),
                      })
                    }
                  >
                    <Trash2 size={13} />
                    删除
                  </button>
                </div>
              </div>

              <div className="card stack" style={{ padding: 16, gap: 10 }}>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  五分位采样章节：{activeArchive.sampledChapters.join(' / ') || '无'}
                </div>
                <div
                  style={{
                    fontSize: 14,
                    fontFamily: 'var(--font-serif)',
                    lineHeight: 1.85,
                    whiteSpace: 'pre-wrap',
                  }}
                >
                  {activeArchive.styleSummary}
                </div>
                {activeArchive.leakedTerms.length > 0 && (
                  <div
                    style={{
                      fontSize: 12,
                      color: 'var(--vermilion)',
                      background: 'var(--vermilion-soft)',
                      padding: '8px 10px',
                      borderRadius: 6,
                    }}
                  >
                    专名防泄漏提示：{activeArchive.leakedTerms.join('、')}
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : activeDoc ? (
          <div className="kb-editor-shell">
            <div className="kb-detail-toolbar">
              <div className="row" style={{ gap: 8, minWidth: 0, flexWrap: 'wrap' }}>
                <BookMarked size={15} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                <span
                  className={`badge ${
                    activeDoc.materialRole === 'author-material'
                      ? 'badge-accent'
                      : activeDoc.materialRole === 'finalized-chapter'
                        ? 'badge-sage'
                        : 'badge-ochre'
                  }`}
                >
                  {activeDoc.materialRole === 'author-material'
                    ? '创作资料道 · AI 自动检索'
                    : activeDoc.materialRole === 'finalized-chapter'
                      ? `定稿第 ${activeDoc.sourceChapter ?? '?'} 章 · 只读`
                      : '拆书参考 · 硬隔离'}
                </span>
                <span style={{ fontSize: 12, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                  {countChineseAndWords(
                    activeDoc.materialRole === 'author-material' ? editContent : activeDoc.content,
                  ).toLocaleString()}{' '}
                  字 · {activeDoc.chunks.length} 块
                </span>
                {isDirty && (
                  <span className="badge badge-ochre" style={{ fontSize: 10 }}>
                    未保存
                  </span>
                )}
              </div>

              <div className="row" style={{ gap: 6, flexShrink: 0 }}>
                {activeDoc.materialRole === 'author-material' && (
                  <>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{ color: 'var(--accent)', whiteSpace: 'nowrap' }}
                      onClick={() =>
                        openAssistantForField({
                          fieldKey: `kb.${activeDoc.id}`,
                          fieldLabel: `创作资料 · ${editTitle.trim() || activeDoc.title}`,
                          currentText: editContent,
                          draftPrompt: `请结合本书设定，帮我整理、去重并结构化优化这份创作资料「${editTitle.trim() || activeDoc.title}」（保留全部关键事实，直接输出可写回的整理版）：\n\n我希望补充或强调的重点：`,
                          onApply: (next) => {
                            setEditContent(next);
                            updateKnowledgeDoc(
                              book.id,
                              activeDoc.id,
                              next,
                              editTitle.trim() || activeDoc.title,
                            );
                          },
                        })
                      }
                    >
                      <Sparkles size={13} />
                      AI 整理
                    </button>
                    <button
                      type="button"
                      className={`btn btn-sm ${isDirty ? 'btn-primary' : ''}`}
                      disabled={!isDirty}
                      onClick={handleSaveActiveDoc}
                      title="保存并重建本地分块 (⌘S)"
                    >
                      <Save size={13} />
                      保存
                    </button>
                  </>
                )}
                {activeDoc.materialRole === 'finalized-chapter' && activeDoc.sourceChapter && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      setActiveChapterNumber(activeDoc.sourceChapter!);
                      setStage('chapters');
                    }}
                  >
                    前往该章正文
                    <ArrowRight size={13} />
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-ghost btn-icon btn-sm"
                  style={{ color: 'var(--vermilion)' }}
                  title="删除此资料"
                  onClick={() =>
                    openConfirm({
                      title: '删除知识库资料',
                      message: `确定删除「${activeDoc.title}」吗？删除后将不再参与后续检索。`,
                      confirmText: '确认删除',
                      danger: true,
                      onConfirm: () => deleteKnowledgeDoc(book.id, activeDoc.id),
                    })
                  }
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>

            {activeDoc.materialRole === 'author-material' ? (
              <div className="kb-editor-body">
                <input
                  className="kb-title-input"
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  placeholder="资料标题"
                />
                <textarea
                  className="kb-content-editor"
                  value={editContent}
                  onChange={(e) => setEditContent(e.target.value)}
                  placeholder="在此直接编辑创作资料内容，按 ⌘S 或点击右上角「保存」即自动重建分块供 AI 检索…"
                />
              </div>
            ) : (
              <div className="kb-editor-body" style={{ overflowY: 'auto' }}>
                <h2
                  style={{
                    margin: '0 0 12px',
                    fontFamily: 'var(--font-serif)',
                    fontSize: 20,
                    fontWeight: 600,
                  }}
                >
                  {activeDoc.title}
                </h2>
                <div className="kb-readonly-body">{activeDoc.content}</div>
              </div>
            )}
          </div>
        ) : (
          <div className="kb-empty-workspace">
            <FileText size={32} style={{ color: 'var(--text-muted)', opacity: 0.5 }} />
            <strong style={{ fontSize: 15 }}>
              {shelf === 'author-material'
                ? '创作资料书架暂无内容'
                : shelf === 'finalized-chapter'
                  ? '暂无已定稿章节快照'
                  : '暂无拆书参考档案'}
            </strong>
            <p
              style={{
                margin: 0,
                fontSize: 13,
                color: 'var(--text-secondary)',
                maxWidth: 420,
                textAlign: 'center',
                lineHeight: 1.65,
              }}
            >
              {shelf === 'author-material'
                ? '放进这里的世界观、器物、势力与规则笔记会自动接入起草、审稿、修稿、选区与 AI 助手，且在写章时优先呈现。'
                : shelf === 'finalized-chapter'
                  ? '在正文写作页面点击「定稿」后，章节快照会自动切块入库，并严格按防剧透章号召回。'
                  : '通过书房右上角「导入 / 拆书学习」导入的参考书会隔离存放在这里，绝不污染本书检索。'}
            </p>
            {shelf === 'author-material' && (
              <div className="row" style={{ gap: 8, marginTop: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => setRightMode('create')}
                >
                  <FilePlus2 size={13} />
                  新建创作资料
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => fileRef.current?.click()}
                >
                  <Upload size={13} />
                  导入 .txt / .md / .epub
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    openAssistantForKnowledgeQa(
                      book.id,
                      scopeChapter,
                      false,
                      `请结合《${book.title}》的题材与已有设定，帮我梳理一份核心世界观/器物设定资料并写入知识库。`,
                    )
                  }
                >
                  <Sparkles size={13} style={{ color: 'var(--accent)' }} />
                  让 AI 帮我起草
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {conflict && (
        <div className="overlay-backdrop" onClick={() => setConflict(null)}>
          <div className="modal-panel" style={{ width: 460 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">检测到同名资料冲突</h3>
              <button
                className="btn btn-ghost btn-icon btn-sm"
                onClick={() => setConflict(null)}
              >
                <X size={16} />
              </button>
            </div>
            <div className="modal-body" style={{ fontSize: 13 }}>
              书架中已存在 <strong>{conflict.title}</strong> 且内容不同。请选择处理方式：
            </div>
            <div className="modal-footer">
              <button
                className="btn"
                onClick={() => {
                  addKnowledgeDoc(book.id, conflict.title, conflict.content, 'author-material');
                  setConflict(null);
                }}
              >
                两份都留并编号
              </button>
              <button
                className="btn btn-primary"
                onClick={() => {
                  addKnowledgeDoc(
                    book.id,
                    conflict.title,
                    conflict.content,
                    'author-material',
                    conflict.existingId,
                  );
                  setConflict(null);
                }}
              >
                替换旧版本
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

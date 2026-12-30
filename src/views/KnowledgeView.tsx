import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookMarked,
  BookOpen,
  Check,
  CheckCheck,
  Copy,
  Edit3,
  Eye,
  FileText,
  Link2,
  Lock,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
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
import { CustomSelect } from '../components/CustomSelect';
import { MarkdownContent } from '../components/MarkdownContent';
import { BookProject, MaterialRole, WikiCategory, WikiEntry } from '../types/novel';
import { searchKnowledgeLocal } from '../services/mockApi';
import { backendClient, extractBackendError, isTauriRuntime } from '../services/client';
import {
  computePendingWikiDocs,
  extractWikiLinks,
  WIKI_CATEGORY_LABELS,
} from '../utils/wikiEngine';
import { countChineseAndWords, formatShortDate, uid } from '../utils/format';
import { useT } from '../i18n';

interface Props {
  book: BookProject;
}

type KbTab = 'docs' | 'wiki' | 'archive';

interface DisplayHit {
  docId: string;
  docTitle: string;
  materialRole: 'author-material' | 'finalized-chapter';
  sourceChapter?: number;
  snippet: string;
  score: number;
}

const WIKI_CATEGORY_OPTIONS: Array<{ value: WikiCategory; label: string }> = [
  { value: 'location', label: '地点场景' },
  { value: 'faction', label: '势力组织' },
  { value: 'rule', label: '规则体系' },
  { value: 'history', label: '历史事件' },
  { value: 'concept', label: '核心概念' },
  { value: 'other', label: '其它设定' },
];

export function KnowledgeView({ book }: Props) {
  const {
    settings,
    runs,
    activeChapterNumber,
    addKnowledgeDoc,
    updateKnowledgeDoc,
    deleteKnowledgeDoc,
    applyReferenceArchiveToBook,
    deleteReferenceArchive,
    upsertWikiEntry,
    confirmWikiEntry,
    confirmAllWikiEntries,
    deleteWikiEntry,
    resolveWikiConflict,
    compileKnowledgeWiki,
    openAssistantForKnowledgeQa,
    openAssistantForField,
    openConfirm,
    setActiveChapterNumber,
    setStage,
    pushToast,
  } = useAppStore();
  const { tErr } = useT();

  const [tab, setTab] = useState<KbTab>('docs');
  const [query, setQuery] = useState('');
  const [searchViewOpen, setSearchViewOpen] = useState(false);
  const [scopeChapter, setScopeChapter] = useState<number>(Math.max(1, activeChapterNumber || 1));

  // 选中态（单层主从，彻底无套娃）
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [selectedArchiveId, setSelectedArchiveId] = useState<string | null>(null);
  const [selectedWikiId, setSelectedWikiId] = useState<string | null>(null);
  const [showConflictsPane, setShowConflictsPane] = useState(false);

  // 创作资料预览/编辑态 + 静默自动保存
  const [docViewMode, setDocViewMode] = useState<'preview' | 'edit'>('preview');
  const [editTitle, setEditTitle] = useState('');
  const [editContent, setEditContent] = useState('');
  const [saveState, setSaveState] = useState<'saved' | 'saving'>('saved');

  // 百科编辑态
  const [wikiEditing, setWikiEditing] = useState(false);
  const [draftWikiId, setDraftWikiId] = useState('');
  const [draftWikiTitle, setDraftWikiTitle] = useState('');
  const [draftWikiCat, setDraftWikiCat] = useState<WikiCategory>('concept');
  const [draftWikiAliases, setDraftWikiAliases] = useState('');
  const [draftWikiSummary, setDraftWikiSummary] = useState('');
  const [draftWikiContent, setDraftWikiContent] = useState('');
  const [draftWikiAsOf, setDraftWikiAsOf] = useState('');
  const [draftWikiSource, setDraftWikiSource] = useState<'author' | 'ai'>('author');
  const [draftWikiSourceDocIds, setDraftWikiSourceDocIds] = useState<string[]>([]);

  // 拖拽文件导入态
  const [dragOver, setDragOver] = useState(false);
  const [conflict, setConflict] = useState<{
    title: string;
    content: string;
    existingId: string;
  } | null>(null);

  // 混合检索状态（仅在检索面板展开时激活）
  const [rustHits, setRustHits] = useState<DisplayHit[] | null>(null);
  const [searchMeta, setSearchMeta] = useState<{
    mode: string;
    cached: number;
    newlyEmbedded: number;
    totalCandidates: number;
  } | null>(null);
  const [syncingEmbeddings, setSyncingEmbeddings] = useState(false);

  const fileRef = useRef<HTMLInputElement>(null);
  const docTitleRef = useRef<HTMLInputElement>(null);
  const docContentRef = useRef<HTMLTextAreaElement>(null);
  const autoSaveTimerRef = useRef<number | null>(null);

  const configuredEmbeddingModel = useMemo(
    () =>
      settings.routing.embedding
        ? settings.models.find(
            (m) => m.id === settings.routing.embedding && m.enabled !== false,
          ) ?? null
        : null,
    [settings.routing.embedding, settings.models],
  );
  const configuredRerankModel = useMemo(
    () =>
      settings.routing.rerank
        ? settings.models.find(
            (m) => m.id === settings.routing.rerank && m.enabled !== false,
          ) ?? null
        : null,
    [settings.routing.rerank, settings.models],
  );

  // 文档分组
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
  const archiveTotal = finalDocs.length + refDocs.length + book.referenceArchives.length;

  // Wiki 数据
  const wikiEntries = book.wiki?.entries ?? [];
  const unresolvedConflicts = useMemo(
    () => (book.wiki?.conflicts ?? []).filter((c) => !c.resolved),
    [book.wiki?.conflicts],
  );
  const unconfirmedWikiCount = useMemo(
    () => wikiEntries.filter((e) => !e.confirmed).length,
    [wikiEntries],
  );
  const { pendingDocs: wikiPendingDocs } = useMemo(() => computePendingWikiDocs(book), [book]);
  const isCompilingWiki = useMemo(
    () =>
      runs.some(
        (r) => r.bookId === book.id && r.taskType === 'wiki-compile' && r.status === 'running',
      ),
    [runs, book.id],
  );

  // 列表过滤
  const qLower = query.trim().toLowerCase();
  const filteredAuthorDocs = useMemo(
    () =>
      !qLower
        ? authorDocs
        : authorDocs.filter(
            (d) =>
              d.title.toLowerCase().includes(qLower) || d.content.toLowerCase().includes(qLower),
          ),
    [authorDocs, qLower],
  );
  const filteredFinalDocs = useMemo(
    () =>
      !qLower
        ? finalDocs
        : finalDocs.filter(
            (d) =>
              d.title.toLowerCase().includes(qLower) || d.content.toLowerCase().includes(qLower),
          ),
    [finalDocs, qLower],
  );
  const filteredRefDocs = useMemo(
    () =>
      !qLower
        ? refDocs
        : refDocs.filter(
            (d) =>
              d.title.toLowerCase().includes(qLower) || d.content.toLowerCase().includes(qLower),
          ),
    [refDocs, qLower],
  );
  const filteredArchives = useMemo(
    () =>
      !qLower
        ? book.referenceArchives
        : book.referenceArchives.filter(
            (a) =>
              a.sourceTitle.toLowerCase().includes(qLower) ||
              a.styleSummary.toLowerCase().includes(qLower),
          ),
    [book.referenceArchives, qLower],
  );
  const filteredWikiEntries = useMemo(
    () =>
      !qLower
        ? wikiEntries
        : wikiEntries.filter(
            (e) =>
              e.title.toLowerCase().includes(qLower) ||
              e.summary.toLowerCase().includes(qLower) ||
              (e.aliases ?? []).some((a) => a.toLowerCase().includes(qLower)) ||
              e.content.toLowerCase().includes(qLower),
          ),
    [wikiEntries, qLower],
  );

  // 当前激活条目
  const activeDoc = useMemo(() => {
    if (tab === 'docs') {
      return (
        authorDocs.find((d) => d.id === selectedDocId) ??
        filteredAuthorDocs[0] ??
        authorDocs[0] ??
        null
      );
    }
    if (tab === 'archive') {
      if (selectedArchiveId) return null;
      return (
        finalDocs.find((d) => d.id === selectedDocId) ??
        refDocs.find((d) => d.id === selectedDocId) ??
        filteredFinalDocs[0] ??
        filteredRefDocs[0] ??
        null
      );
    }
    return null;
  }, [
    tab,
    selectedDocId,
    selectedArchiveId,
    authorDocs,
    filteredAuthorDocs,
    finalDocs,
    refDocs,
    filteredFinalDocs,
    filteredRefDocs,
  ]);

  const activeArchive = useMemo(() => {
    if (tab !== 'archive') return null;
    if (selectedArchiveId) {
      return book.referenceArchives.find((a) => a.id === selectedArchiveId) ?? null;
    }
    if (!activeDoc) {
      return filteredArchives[0] ?? book.referenceArchives[0] ?? null;
    }
    return null;
  }, [tab, selectedArchiveId, activeDoc, book.referenceArchives, filteredArchives]);

  const activeWikiEntry = useMemo(
    () =>
      wikiEntries.find((e) => e.id === selectedWikiId) ??
      filteredWikiEntries[0] ??
      wikiEntries[0] ??
      null,
    [wikiEntries, selectedWikiId, filteredWikiEntries],
  );

  // 切换文档时同步编辑缓冲（先刷盘上一个未保存修改）
  const activeDocIdRef = useRef<string | null>(null);
  const latestBufRef = useRef<{ docId: string | null; title: string; content: string }>({
    docId: null,
    title: '',
    content: '',
  });

  const flushPendingDocSave = () => {
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
      const cur = latestBufRef.current;
      if (cur.docId) {
        updateKnowledgeDoc(book.id, cur.docId, cur.content, cur.title.trim() || '未命名资料', true);
      }
      setSaveState('saved');
    }
  };

  useEffect(() => {
    if (activeDoc && activeDoc.materialRole === 'author-material') {
      if (activeDocIdRef.current !== activeDoc.id) {
        flushPendingDocSave();
        activeDocIdRef.current = activeDoc.id;
        setEditTitle(activeDoc.title);
        setEditContent(activeDoc.content);
        latestBufRef.current = {
          docId: activeDoc.id,
          title: activeDoc.title,
          content: activeDoc.content,
        };
        setSaveState('saved');
        // 已有内容默认进入「预览」方便阅读，空白新资料自动进入「编辑」即建即写
        setDocViewMode(activeDoc.content.trim() ? 'preview' : 'edit');
      }
    } else {
      flushPendingDocSave();
      activeDocIdRef.current = null;
    }
  }, [activeDoc?.id]);

  // 600ms 静默自动保存创作资料（无需手动点保存，零弹窗打扰）
  const scheduleDocAutoSave = (docId: string, nextTitle: string, nextContent: string) => {
    latestBufRef.current = { docId, title: nextTitle, content: nextContent };
    setSaveState('saving');
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
    }
    autoSaveTimerRef.current = window.setTimeout(() => {
      autoSaveTimerRef.current = null;
      const cur = latestBufRef.current;
      if (cur.docId === docId) {
        updateKnowledgeDoc(book.id, docId, cur.content, cur.title.trim() || '未命名资料', true);
        setSaveState('saved');
      }
    }, 600);
  };

  useEffect(() => {
    return () => {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
        const cur = latestBufRef.current;
        if (cur.docId) {
          updateKnowledgeDoc(book.id, cur.docId, cur.content, cur.title.trim() || '未命名资料', true);
        }
      }
    };
  }, [book.id]);

  // ⌘S 立即落盘；⌘E 切换预览 / 编辑
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (useAppStore.getState().settingsOpen) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        if (tab === 'docs' && activeDoc && !searchViewOpen) {
          e.preventDefault();
          if (autoSaveTimerRef.current !== null) {
            window.clearTimeout(autoSaveTimerRef.current);
            autoSaveTimerRef.current = null;
          }
          updateKnowledgeDoc(
            book.id,
            activeDoc.id,
            editContent,
            editTitle.trim() || '未命名资料',
            false,
          );
          setSaveState('saved');
        }
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'e') {
        if (tab === 'docs' && activeDoc && activeDoc.materialRole === 'author-material' && !searchViewOpen) {
          e.preventDefault();
          setDocViewMode((prev) => {
            if (prev === 'edit') {
              flushPendingDocSave();
              return 'preview';
            }
            window.requestAnimationFrame(() => docContentRef.current?.focus());
            return 'edit';
          });
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tab, activeDoc?.id, searchViewOpen, editTitle, editContent, book.id, updateKnowledgeDoc]);

  // 本地即时片段检索（用于提示命中条数）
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

  // 仅当用户进入「片段检索」视图且桌面端时执行 Rust 混合检索
  useEffect(() => {
    const trimmed = query.trim();
    if (!searchViewOpen || !trimmed || !isTauriRuntime()) {
      setRustHits(null);
      setSearchMeta(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const res =
          configuredEmbeddingModel || configuredRerankModel
            ? await backendClient.searchKnowledgeHybrid({
                bookId: book.id,
                query: trimmed,
                currentChapter: scopeChapter,
                includeFinalizedLane: true,
                embeddingModel: configuredEmbeddingModel
                  ? {
                      id: configuredEmbeddingModel.id,
                      name: configuredEmbeddingModel.name,
                      protocol: configuredEmbeddingModel.protocol,
                      baseUrl: configuredEmbeddingModel.baseUrl,
                      modelName: configuredEmbeddingModel.modelName,
                      contextWindow: configuredEmbeddingModel.contextWindow,
                      isLocal: configuredEmbeddingModel.isLocal,
                    }
                  : null,
                rerankModel: configuredRerankModel
                  ? {
                      id: configuredRerankModel.id,
                      name: configuredRerankModel.name,
                      protocol: configuredRerankModel.protocol,
                      baseUrl: configuredRerankModel.baseUrl,
                      modelName: configuredRerankModel.modelName,
                      contextWindow: configuredRerankModel.contextWindow,
                      isLocal: configuredRerankModel.isLocal,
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
        const meta = res as {
          retrievalMode?: string;
          cachedChunks?: number;
          newlyEmbeddedChunks?: number;
          totalCandidateChunks?: number;
        };
        setSearchMeta({
          mode: meta.retrievalMode ?? 'lexical',
          cached: meta.cachedChunks ?? 0,
          newlyEmbedded: meta.newlyEmbeddedChunks ?? 0,
          totalCandidates: meta.totalCandidateChunks ?? 0,
        });
      } catch {
        if (!cancelled) {
          setRustHits(null);
          setSearchMeta(null);
        }
      }
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    searchViewOpen,
    book.id,
    book.updatedAt,
    query,
    scopeChapter,
    configuredEmbeddingModel,
    configuredRerankModel,
    settings.proxy,
  ]);

  const hits = rustHits ?? localHits;

  const tryImportDoc = (title: string, content: string, role: MaterialRole = 'author-material') => {
    const same = book.knowledge.find((d) => d.title === title && d.materialRole === role);
    if (same) {
      if (same.content.trim() === content.trim()) {
        pushToast('已存在完全相同的资料，已自动跳过', 'info');
        return;
      }
      setConflict({ title, content, existingId: same.id });
      return;
    }
    const newId = addKnowledgeDoc(book.id, title, content, role);
    setTab(role === 'author-material' ? 'docs' : 'archive');
    setSearchViewOpen(false);
    setSelectedArchiveId(null);
    setSelectedDocId(newId);
  };

  const importFiles = async (files: FileList | File[]) => {
    const list = Array.from(files).filter((f) =>
      /\.(txt|md|markdown|epub)$/i.test(f.name),
    );
    if (list.length === 0) {
      pushToast('仅支持导入 .txt、.md 或 .epub 文档', 'warn');
      return;
    }
    for (const file of list) {
      try {
        let text = '';
        if (isTauriRuntime() && file.name.toLowerCase().endsWith('.epub')) {
          const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
          const parsed = await backendClient.parseImportedDocumentBytes(file.name, bytes);
          if (!parsed || !parsed.rawText.trim()) {
            pushToast(`未能从 ${file.name} 提取正文`, 'warn');
            continue;
          }
          text = parsed.rawText;
        } else {
          text = await file.text();
        }
        tryImportDoc(file.name, text, 'author-material');
      } catch (err) {
        const { code, detail } = extractBackendError(err);
        pushToast(detail ? `${tErr(code)}：${detail}` : tErr(code), 'warn');
      }
    }
  };

  // 一键新建空白资料（直接进入编辑并自动保存，零中间步骤）
  const handleInstantCreateDoc = () => {
    const newId = addKnowledgeDoc(book.id, '未命名资料', '', 'author-material', undefined, true);
    setTab('docs');
    setSearchViewOpen(false);
    setSelectedDocId(newId);
    setDocViewMode('edit');
    window.requestAnimationFrame(() => {
      docTitleRef.current?.focus();
      docTitleRef.current?.select();
    });
  };

  // 一键新建百科词条
  const startCreateWikiEntry = () => {
    setTab('wiki');
    setSearchViewOpen(false);
    setShowConflictsPane(false);
    setDraftWikiId(uid('wiki'));
    setDraftWikiTitle('');
    setDraftWikiCat('concept');
    setDraftWikiAliases('');
    setDraftWikiSummary('');
    setDraftWikiContent('');
    setDraftWikiAsOf('');
    setDraftWikiSource('author');
    setDraftWikiSourceDocIds([]);
    setWikiEditing(true);
  };

  const startEditWikiEntry = (entry: WikiEntry) => {
    setDraftWikiId(entry.id);
    setDraftWikiTitle(entry.title);
    setDraftWikiCat(entry.category);
    setDraftWikiAliases((entry.aliases ?? []).join('、'));
    setDraftWikiSummary(entry.summary);
    setDraftWikiContent(entry.content);
    setDraftWikiAsOf(entry.asOfChapter ? String(entry.asOfChapter) : '');
    setDraftWikiSource(entry.source);
    setDraftWikiSourceDocIds(entry.sourceDocIds);
    setWikiEditing(true);
  };

  const saveWikiDraft = () => {
    const title = draftWikiTitle.trim();
    const content = draftWikiContent.trim();
    if (!title || !content) {
      pushToast('词条标题与正文不能为空', 'warn');
      return;
    }
    const aliases = draftWikiAliases
      .split(/[、,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const asOfNum = draftWikiAsOf.trim() ? Number(draftWikiAsOf) : undefined;
    const inlineLinks = extractWikiLinks(content).filter((t) => t !== title);
    const next: WikiEntry = {
      id: draftWikiId || uid('wiki'),
      title,
      category: draftWikiCat,
      aliases,
      summary: draftWikiSummary.trim() || content.replace(/\s+/g, ' ').slice(0, 60),
      content,
      relatedTitles: inlineLinks,
      sourceDocIds: draftWikiSourceDocIds,
      asOfChapter:
        asOfNum && Number.isFinite(asOfNum) && asOfNum >= 1 ? Math.floor(asOfNum) : undefined,
      source: draftWikiSource,
      confirmed: true,
      updatedAt: new Date().toISOString(),
    };
    upsertWikiEntry(book.id, next);
    setSelectedWikiId(next.id);
    setWikiEditing(false);
    pushToast(`已保存词条「${next.title}」`, 'success');
  };

  const jumpToWikiTitle = (title: string) => {
    const low = title.trim().toLowerCase();
    const found = wikiEntries.find(
      (e) =>
        e.title.trim().toLowerCase() === low ||
        (e.aliases ?? []).some((a) => a.trim().toLowerCase() === low),
    );
    if (found) {
      setTab('wiki');
      setWikiEditing(false);
      setShowConflictsPane(false);
      setSearchViewOpen(false);
      setSelectedWikiId(found.id);
    } else {
      pushToast(`百科暂未收录「${title}」`, 'info');
    }
  };

  const openDocById = (docId: string, role: MaterialRole = 'author-material') => {
    setTab(role === 'author-material' ? 'docs' : 'archive');
    setSearchViewOpen(false);
    setSelectedArchiveId(null);
    setSelectedDocId(docId);
  };

  const handleSyncEmbeddings = async () => {
    if (!isTauriRuntime() || !configuredEmbeddingModel || syncingEmbeddings) return;
    setSyncingEmbeddings(true);
    try {
      const res = await backendClient.syncKnowledgeEmbeddings(
        book.id,
        {
          id: configuredEmbeddingModel.id,
          name: configuredEmbeddingModel.name,
          protocol: configuredEmbeddingModel.protocol,
          baseUrl: configuredEmbeddingModel.baseUrl,
          modelName: configuredEmbeddingModel.modelName,
          contextWindow: configuredEmbeddingModel.contextWindow,
          isLocal: configuredEmbeddingModel.isLocal,
        },
        settings.proxy,
      );
      if (res) {
        pushToast(
          res.newlyEmbedded > 0
            ? `语义索引已更新（新增 ${res.newlyEmbedded} 段，共 ${res.indexedChunks}/${res.totalChunks} 段）`
            : `语义索引已是最新（${res.indexedChunks}/${res.totalChunks} 段）`,
          'success',
        );
      }
    } catch {
      pushToast('语义索引更新失败，请检查向量模型连接', 'warn');
    } finally {
      setSyncingEmbeddings(false);
    }
  };

  const renderWikiLinkedText = (text: string) => {
    const parts = text.split(/(\[\[[^\[\]\n]{1,40}\]\])/g);
    return parts.map((part, idx) => {
      const m = part.match(/^\[\[([^\[\]\n]{1,40})\]\]$/);
      if (!m) return <React.Fragment key={idx}>{part}</React.Fragment>;
      const target = m[1].trim();
      const exists = wikiEntries.some(
        (e) =>
          e.title.trim().toLowerCase() === target.toLowerCase() ||
          (e.aliases ?? []).some((a) => a.trim().toLowerCase() === target.toLowerCase()),
      );
      return (
        <button
          key={idx}
          type="button"
          className={`wiki-inline-link ${exists ? '' : 'is-missing'}`}
          onClick={() => jumpToWikiTitle(target)}
        >
          {target}
        </button>
      );
    });
  };

  const openDocContextMenu = (e: React.MouseEvent, doc: BookProject['knowledge'][number]) => {
    e.preventDefault();
    const items: ContextMenuItem[] = [
      {
        id: 'kb-copy',
        label: '复制全文',
        icon: <Copy size={14} />,
        disabled: !doc.content.trim(),
        onSelect: async () => {
          await copyToClipboard(doc.content, `《${doc.title}》`);
        },
      },
      {
        id: 'kb-ask',
        label: '向 AI 提问此资料',
        icon: <MessageSquare size={14} />,
        accent: true,
        onSelect: () =>
          openAssistantForKnowledgeQa(
            book.id,
            scopeChapter,
            true,
            `请结合《${doc.title}》的设定内容，帮我梳理重点并指出可延伸的剧情切入点。`,
          ),
      },
    ];
    if (doc.materialRole === 'author-material') {
      items.push(
        { type: 'separator' },
        {
          id: 'kb-del',
          label: '删除资料',
          icon: <Trash2 size={14} />,
          danger: true,
          onSelect: () =>
            openConfirm({
              title: '删除创作资料',
              message: `确定删除「${doc.title}」吗？`,
              confirmText: '确认删除',
              danger: true,
              onConfirm: () => deleteKnowledgeDoc(book.id, doc.id),
            }),
        },
      );
    }
    openContextMenu({ x: e.clientX, y: e.clientY, title: doc.title, items });
  };

  return (
    <div
      className="split-list-detail kb-drop-host"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        if (e.dataTransfer.files?.length) {
          void importFiles(e.dataTransfer.files);
        }
      }}
    >
      {dragOver && (
        <div className="kb-drop-overlay" onDragLeave={() => setDragOver(false)}>
          <div className="kb-drop-box">
            <Upload size={26} style={{ color: 'var(--accent)' }} />
            <strong>松开即可导入到创作资料</strong>
            <span>支持 .txt、.md、.epub 多文件拖入</span>
          </div>
        </div>
      )}

      {/* 左栏：极简 2 层结构（标题+新建/导入 + 3 分段与搜索） */}
      <div className="list-pane">
        <div className="list-pane-header">
          <strong style={{ fontSize: 13 }}>知识库</strong>
          <div className="row" style={{ gap: 4 }}>
            <input
              ref={fileRef}
              type="file"
              multiple
              accept=".txt,.md,.markdown,.epub"
              style={{ display: 'none' }}
              onChange={(e) => {
                if (e.target.files?.length) {
                  void importFiles(e.target.files);
                }
                e.target.value = '';
              }}
            />
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-sm"
              title="导入本地文件 (.txt / .md / .epub)，也支持直接拖入"
              onClick={() => fileRef.current?.click()}
            >
              <Upload size={14} />
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              style={{ padding: '0 9px' }}
              onClick={() => {
                if (tab === 'wiki') {
                  startCreateWikiEntry();
                } else {
                  handleInstantCreateDoc();
                }
              }}
              title={tab === 'wiki' ? '新建百科词条' : '新建空白创作资料（自动保存）'}
            >
              <Plus size={13} />
              新建
            </button>
          </div>
        </div>

        <div className="kb-pane-controls">
          <div className="kb-shelf-tabs">
            <button
              type="button"
              className={`kb-shelf-tab ${tab === 'docs' ? 'active' : ''}`}
              onClick={() => {
                setTab('docs');
                setSearchViewOpen(false);
                setWikiEditing(false);
              }}
            >
              资料{authorDocs.length > 0 ? ` (${authorDocs.length})` : ''}
            </button>
            <button
              type="button"
              className={`kb-shelf-tab ${tab === 'wiki' ? 'active' : ''}`}
              onClick={() => {
                setTab('wiki');
                setSearchViewOpen(false);
                setShowConflictsPane(false);
              }}
            >
              百科{wikiEntries.length > 0 ? ` (${wikiEntries.length})` : ''}
            </button>
            <button
              type="button"
              className={`kb-shelf-tab ${tab === 'archive' ? 'active' : ''}`}
              onClick={() => {
                setTab('archive');
                setSearchViewOpen(false);
                setWikiEditing(false);
              }}
            >
              归档{archiveTotal > 0 ? ` (${archiveTotal})` : ''}
            </button>
          </div>

          <div className="kb-search-row">
            <div className="search-box" style={{ flex: 1, maxWidth: '100%' }}>
              <Search size={13} />
              <input
                className="input"
                style={{ padding: '5px 8px 5px 28px', fontSize: 12 }}
                placeholder={tab === 'wiki' ? '筛选百科词条…' : '搜索资料（Enter 查片段）…'}
                value={query}
                onChange={(e) => {
                  const v = e.target.value;
                  setQuery(v);
                  if (!v.trim() && searchViewOpen) setSearchViewOpen(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && query.trim() && tab !== 'wiki') {
                    setSearchViewOpen(true);
                  } else if (e.key === 'Escape' && query) {
                    setQuery('');
                    setSearchViewOpen(false);
                  }
                }}
              />
            </div>
            {query.trim() && (
              <button
                type="button"
                className="btn btn-ghost btn-icon btn-sm"
                style={{ width: 24, height: 24 }}
                title="清空"
                onClick={() => {
                  setQuery('');
                  setSearchViewOpen(false);
                }}
              >
                <X size={12} />
              </button>
            )}
          </div>

          {/* 仅在「百科」标签下展示精简一键整理条 */}
          {tab === 'wiki' && (
            <div className="row" style={{ gap: 6 }}>
              <button
                type="button"
                className="btn btn-sm"
                style={{ flex: 1, justifyContent: 'center', fontSize: 11.5 }}
                disabled={isCompilingWiki || authorDocs.length === 0}
                onClick={() =>
                  void compileKnowledgeWiki(
                    book.id,
                    wikiEntries.length > 0 && wikiPendingDocs.length > 0 ? 'incremental' : 'full',
                  )
                }
                title="用已配置的通用大模型整理创作资料为结构化百科（无需向量模型）"
              >
                <Sparkles size={12} style={{ color: 'var(--accent)' }} />
                {isCompilingWiki
                  ? '整理中…'
                  : wikiEntries.length > 0 && wikiPendingDocs.length > 0
                    ? `AI 整理 (${wikiPendingDocs.length}篇新)`
                    : 'AI 整理百科'}
              </button>
              {unconfirmedWikiCount > 0 && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  style={{ fontSize: 11.5, padding: '0 8px' }}
                  onClick={() => confirmAllWikiEntries(book.id)}
                  title="确认全部 AI 整理出的词条"
                >
                  <CheckCheck size={12} />
                  确认({unconfirmedWikiCount})
                </button>
              )}
            </div>
          )}
        </div>

        {/* 左栏列表内容 */}
        <div className="list-pane-scroll">
          {/* 搜索词非空时，在列表顶部轻提示可切入跨资料片段检索 */}
          {tab !== 'wiki' && query.trim() && (
            <button
              type="button"
              className={`kb-search-jump-banner ${searchViewOpen ? 'active' : ''}`}
              onClick={() => setSearchViewOpen((v) => !v)}
            >
              <span>
                {searchViewOpen
                  ? '正在查看全库片段检索'
                  : `查看全库片段命中（${localHits.length} 处）`}
              </span>
              <ArrowRight size={12} />
            </button>
          )}

          {tab === 'docs' && (
            <>
              {filteredAuthorDocs.length > 0 ? (
                filteredAuthorDocs.map((doc) => (
                  <button
                    key={doc.id}
                    type="button"
                    className={`list-row ${!searchViewOpen && activeDoc?.id === doc.id ? 'active' : ''}`}
                    onClick={() => {
                      setSearchViewOpen(false);
                      setSelectedDocId(doc.id);
                    }}
                    onContextMenu={(e) => openDocContextMenu(e, doc)}
                  >
                    <div className="list-row-title">
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {doc.title}
                      </span>
                    </div>
                    <div className="list-row-meta">
                      <span>
                        {countChineseAndWords(doc.content) > 0
                          ? `${countChineseAndWords(doc.content).toLocaleString()} 字`
                          : '空白文档'}
                      </span>
                      <span>{formatShortDate(doc.updatedAt)}</span>
                    </div>
                  </button>
                ))
              ) : (
                <div style={{ padding: '24px 12px', textAlign: 'center', fontSize: 12, color: 'var(--text-muted)' }}>
                  {query.trim() ? '没有标题或正文包含该词的资料' : '点击右上角「新建」或直接拖入文档'}
                </div>
              )}
            </>
          )}

          {tab === 'wiki' && (
            <>
              {unresolvedConflicts.length > 0 && (
                <button
                  type="button"
                  className={`kb-conflict-banner ${showConflictsPane ? 'active' : ''}`}
                  onClick={() => {
                    setWikiEditing(false);
                    setShowConflictsPane((v) => !v);
                  }}
                >
                  <AlertTriangle size={12} />
                  <span>发现 {unresolvedConflicts.length} 处跨资料矛盾</span>
                </button>
              )}
              {filteredWikiEntries.length > 0 ? (
                filteredWikiEntries.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    className={`list-row ${
                      !wikiEditing && !showConflictsPane && activeWikiEntry?.id === entry.id
                        ? 'active'
                        : ''
                    }`}
                    onClick={() => {
                      setWikiEditing(false);
                      setShowConflictsPane(false);
                      setSelectedWikiId(entry.id);
                    }}
                  >
                    <div className="list-row-title">
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {entry.title}
                      </span>
                      <span className="row" style={{ gap: 4, flexShrink: 0 }}>
                        {!entry.confirmed && (
                          <span className="badge badge-ochre" style={{ fontSize: 10, padding: '0 4px' }}>
                            待确认
                          </span>
                        )}
                        <span className="badge badge-neutral" style={{ fontSize: 10, padding: '0 4px' }}>
                          {WIKI_CATEGORY_LABELS[entry.category]}
                        </span>
                      </span>
                    </div>
                    <div className="list-row-meta">
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {entry.summary}
                      </span>
                    </div>
                  </button>
                ))
              ) : (
                <div style={{ padding: '24px 12px', textAlign: 'center', fontSize: 12, color: 'var(--text-muted)' }}>
                  {query.trim() ? '无匹配词条' : '暂无设定百科词条'}
                </div>
              )}
            </>
          )}

          {tab === 'archive' && (
            <>
              {filteredFinalDocs.length > 0 && (
                <>
                  <div className="kb-list-section-label">已定稿章节快照（自动防剧透）</div>
                  {filteredFinalDocs.map((doc) => (
                    <button
                      key={doc.id}
                      type="button"
                      className={`list-row ${!searchViewOpen && activeDoc?.id === doc.id ? 'active' : ''}`}
                      onClick={() => {
                        setSearchViewOpen(false);
                        setSelectedArchiveId(null);
                        setSelectedDocId(doc.id);
                      }}
                      onContextMenu={(e) => openDocContextMenu(e, doc)}
                    >
                      <div className="list-row-title">
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {doc.title}
                        </span>
                        <span className="badge badge-sage" style={{ fontSize: 10, flexShrink: 0 }}>
                          第 {doc.sourceChapter} 章
                        </span>
                      </div>
                      <div className="list-row-meta">
                        <span>{countChineseAndWords(doc.content).toLocaleString()} 字</span>
                        <span>只读</span>
                      </div>
                    </button>
                  ))}
                </>
              )}

              {(filteredArchives.length > 0 || filteredRefDocs.length > 0) && (
                <>
                  <div className="kb-list-section-label" style={{ marginTop: filteredFinalDocs.length > 0 ? 8 : 0 }}>
                    拆书参考（常驻隔离，不污染写稿）
                  </div>
                  {filteredArchives.map((arch) => (
                    <button
                      key={arch.id}
                      type="button"
                      className={`list-row ${!searchViewOpen && activeArchive?.id === arch.id ? 'active' : ''}`}
                      onClick={() => {
                        setSearchViewOpen(false);
                        setSelectedDocId(null);
                        setSelectedArchiveId(arch.id);
                      }}
                    >
                      <div className="list-row-title">
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {arch.sourceTitle}
                        </span>
                        <span className="badge badge-ochre" style={{ fontSize: 10, flexShrink: 0 }}>
                          {arch.intent === 'style-only' ? '文风' : '拆解'}
                        </span>
                      </div>
                      <div className="list-row-meta">
                        <span>采样 {arch.sampledChapters.length} 章</span>
                        <span>{formatShortDate(arch.createdAt)}</span>
                      </div>
                    </button>
                  ))}
                  {filteredRefDocs.map((doc) => (
                    <button
                      key={doc.id}
                      type="button"
                      className={`list-row ${!searchViewOpen && activeDoc?.id === doc.id ? 'active' : ''}`}
                      onClick={() => {
                        setSearchViewOpen(false);
                        setSelectedArchiveId(null);
                        setSelectedDocId(doc.id);
                      }}
                      onContextMenu={(e) => openDocContextMenu(e, doc)}
                    >
                      <div className="list-row-title">
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {doc.title}
                        </span>
                        <span className="badge badge-ochre" style={{ fontSize: 10, flexShrink: 0 }}>
                          参考
                        </span>
                      </div>
                      <div className="list-row-meta">
                        <span>{countChineseAndWords(doc.content).toLocaleString()} 字</span>
                        <span>隔离</span>
                      </div>
                    </button>
                  ))}
                </>
              )}

              {archiveTotal === 0 && (
                <div style={{ padding: '24px 12px', textAlign: 'center', fontSize: 12, color: 'var(--text-muted)' }}>
                  章节定稿与拆书参考会自动归档到这里
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* 右栏：干净的单层专注工作区 */}
      <div className="kb-detail-pane">
        {searchViewOpen && query.trim() ? (
          <div className="page-scroll">
            <div className="page-inner stack" style={{ gap: 16 }}>
              <div className="row-between" style={{ flexWrap: 'wrap', gap: 10 }}>
                <div>
                  <h1 className="page-title" style={{ fontSize: 18 }}>
                    「{query.trim()}」片段检索结果
                  </h1>
                  <p className="page-desc">
                    自动避开第 {scopeChapter} 章及之后定稿与拆书参考；点击任意结果直达原文。
                  </p>
                </div>
                <div className="row" style={{ gap: 8 }}>
                  <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>防剧透章号：</span>
                  <input
                    className="input"
                    type="number"
                    min={1}
                    style={{ width: 64, padding: '4px 8px' }}
                    value={scopeChapter}
                    onChange={(e) => setScopeChapter(Math.max(1, Number(e.target.value) || 1))}
                  />
                  {isTauriRuntime() && configuredEmbeddingModel && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={syncingEmbeddings}
                      onClick={() => void handleSyncEmbeddings()}
                    >
                      <RefreshCw size={12} />
                      {syncingEmbeddings ? '索引中…' : '更新语义索引'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() =>
                      openAssistantForKnowledgeQa(
                        book.id,
                        scopeChapter,
                        true,
                        `请结合知识库中关于「${query.trim()}」的设定与第 ${scopeChapter} 章前文，为我梳理关键事实与潜在冲突。`,
                      )
                    }
                  >
                    <Sparkles size={13} />
                    问 AI
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setSearchViewOpen(false)}
                  >
                    返回
                  </button>
                </div>
              </div>

              {hits.length > 0 ? (
                <div className="stack" style={{ gap: 8 }}>
                  <div className="row-between" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    <span>共命中 {hits.length} 段</span>
                    {searchMeta && (
                      <span className={`badge ${searchMeta.mode.startsWith('hybrid') ? 'badge-sage' : 'badge-neutral'}`}>
                        {searchMeta.mode === 'hybrid+rerank'
                          ? '混合语义 + 重排'
                          : searchMeta.mode === 'hybrid'
                            ? '混合语义检索'
                            : '本地全文检索'}
                      </span>
                    )}
                  </div>
                  {hits.map((h, i) => (
                    <button
                      key={`${h.docId}-${i}`}
                      type="button"
                      className="card kb-hit-card"
                      onClick={() => openDocById(h.docId, h.materialRole)}
                    >
                      <div className="row-between" style={{ width: '100%' }}>
                        <span className="row" style={{ gap: 6 }}>
                          <strong style={{ fontSize: 13 }}>{h.docTitle}</strong>
                          <span
                            className={`badge ${h.materialRole === 'author-material' ? 'badge-accent' : 'badge-sage'}`}
                          >
                            {h.materialRole === 'author-material'
                              ? '创作资料'
                              : `第 ${h.sourceChapter} 章定稿`}
                          </span>
                        </span>
                        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                          匹配度 {h.score}
                        </span>
                      </div>
                      <div className="kb-hit-snippet">{h.snippet}</div>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="empty-state card" style={{ padding: 28 }}>
                  未找到包含「{query.trim()}」的相关片段。
                </div>
              )}
            </div>
          </div>
        ) : tab === 'wiki' ? (
          /* 百科右栏：冲突清单 / 编辑词条 / 阅读词条 / 空态 */
          showConflictsPane ? (
            <div className="page-scroll">
              <div className="page-inner stack" style={{ gap: 14 }}>
                <div className="row-between">
                  <div>
                    <h1 className="page-title" style={{ fontSize: 18 }}>
                      跨资料设定矛盾（{unresolvedConflicts.length}）
                    </h1>
                    <p className="page-desc">
                      AI 整理百科时发现多篇资料存在前后出入，核对无误后可标为已解决。
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setShowConflictsPane(false)}
                  >
                    返回词条
                  </button>
                </div>
                {unresolvedConflicts.map((c) => (
                  <div key={c.id} className="card row-between" style={{ padding: 14, gap: 12, alignItems: 'flex-start' }}>
                    <div className="stack" style={{ gap: 4 }}>
                      <strong style={{ fontSize: 13.5 }}>{c.topic}</strong>
                      <div style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
                        {c.description}
                      </div>
                      {c.sourceDocTitles.length > 0 && (
                        <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                          涉及：{c.sourceDocTitles.join(' · ')}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => resolveWikiConflict(book.id, c.id, true)}
                    >
                      <Check size={12} />
                      已核对
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : wikiEditing ? (
            <div className="page-scroll">
              <div className="page-inner stack" style={{ gap: 14 }}>
                <div className="row-between">
                  <strong style={{ fontSize: 15 }}>
                    {wikiEntries.some((e) => e.id === draftWikiId) ? '编辑词条' : '新建百科词条'}
                  </strong>
                  <div className="row" style={{ gap: 6 }}>
                    <button type="button" className="btn btn-sm" onClick={() => setWikiEditing(false)}>
                      取消
                    </button>
                    <button type="button" className="btn btn-primary btn-sm" onClick={saveWikiDraft}>
                      <Check size={13} />
                      保存词条
                    </button>
                  </div>
                </div>
                <div className="grid-2">
                  <div>
                    <label className="field-label">词条名称</label>
                    <input
                      className="input"
                      placeholder="例如：潮汐公会"
                      value={draftWikiTitle}
                      onChange={(e) => setDraftWikiTitle(e.target.value)}
                      autoFocus
                    />
                  </div>
                  <div>
                    <label className="field-label">分类</label>
                    <CustomSelect
                      value={draftWikiCat}
                      onChange={(v) => setDraftWikiCat(v as WikiCategory)}
                      options={WIKI_CATEGORY_OPTIONS}
                      ariaLabel="百科分类"
                    />
                  </div>
                </div>
                <div className="grid-2">
                  <div>
                    <label className="field-label">别名（可选，用顿号或逗号分隔）</label>
                    <input
                      className="input"
                      placeholder="例如：旧公会、灯塔帮"
                      value={draftWikiAliases}
                      onChange={(e) => setDraftWikiAliases(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label">生效章号（可选，防提前剧透）</label>
                    <input
                      className="input"
                      type="number"
                      min={1}
                      placeholder="留空表示全书可见"
                      value={draftWikiAsOf}
                      onChange={(e) => setDraftWikiAsOf(e.target.value)}
                    />
                  </div>
                </div>
                <div>
                  <label className="field-label">一句话目录摘要</label>
                  <input
                    className="input"
                    placeholder="简短概括，用于写稿与 AI 助手快速索引"
                    value={draftWikiSummary}
                    onChange={(e) => setDraftWikiSummary(e.target.value)}
                  />
                </div>
                <div>
                  <label className="field-label">词条正文（可用 [[词条名]] 互相链接）</label>
                  <textarea
                    className="textarea"
                    rows={12}
                    placeholder="详细记录该地点、势力或规则……"
                    value={draftWikiContent}
                    onChange={(e) => setDraftWikiContent(e.target.value)}
                  />
                </div>
              </div>
            </div>
          ) : activeWikiEntry ? (
            <div className="kb-editor-shell">
              <div className="kb-detail-toolbar">
                <div className="row" style={{ gap: 8, minWidth: 0, flexWrap: 'wrap' }}>
                  <span className="badge badge-neutral">
                    {WIKI_CATEGORY_LABELS[activeWikiEntry.category]}
                  </span>
                  <span className={`badge ${activeWikiEntry.confirmed ? 'badge-sage' : 'badge-ochre'}`}>
                    {activeWikiEntry.confirmed ? '已生效' : 'AI 整理待确认'}
                  </span>
                  {activeWikiEntry.asOfChapter && (
                    <span className="badge badge-neutral">
                      <Lock size={10} />
                      第 {activeWikiEntry.asOfChapter} 章起可见
                    </span>
                  )}
                </div>
                <div className="row" style={{ gap: 6, flexShrink: 0 }}>
                  <button
                    type="button"
                    className={`btn btn-sm ${activeWikiEntry.confirmed ? '' : 'btn-primary'}`}
                    onClick={() =>
                      confirmWikiEntry(book.id, activeWikiEntry.id, !activeWikiEntry.confirmed)
                    }
                  >
                    <Check size={12} />
                    {activeWikiEntry.confirmed ? '取消确认' : '确认生效'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => startEditWikiEntry(activeWikiEntry)}
                  >
                    <Edit3 size={12} />
                    编辑
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon btn-sm"
                    title="问 AI 助手"
                    onClick={() =>
                      openAssistantForKnowledgeQa(
                        book.id,
                        scopeChapter,
                        true,
                        `请结合设定百科词条「${activeWikiEntry.title}」，帮我检查与本书当前剧情的衔接或可补充细节。`,
                      )
                    }
                  >
                    <MessageSquare size={14} />
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon btn-sm"
                    style={{ color: 'var(--vermilion)' }}
                    title="删除词条"
                    onClick={() =>
                      openConfirm({
                        title: `删除词条「${activeWikiEntry.title}」`,
                        message: '仅删除此百科词条，不会影响「资料」中的原始文档。',
                        confirmText: '确认删除',
                        danger: true,
                        onConfirm: () => deleteWikiEntry(book.id, activeWikiEntry.id),
                      })
                    }
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>

              <div className="kb-editor-body" style={{ overflowY: 'auto', gap: 14 }}>
                <div className="stack" style={{ gap: 4 }}>
                  <h2 style={{ margin: 0, fontFamily: 'var(--font-serif)', fontSize: 22, fontWeight: 600 }}>
                    {activeWikiEntry.title}
                  </h2>
                  {activeWikiEntry.aliases && activeWikiEntry.aliases.length > 0 && (
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      别名：{activeWikiEntry.aliases.join(' · ')}
                    </div>
                  )}
                </div>

                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 8,
                    background: 'var(--bg-elevated)',
                    fontSize: 13,
                    color: 'var(--text-secondary)',
                    lineHeight: 1.6,
                  }}
                >
                  {activeWikiEntry.summary}
                </div>

                <div className="wiki-entry-prose">
                  {renderWikiLinkedText(activeWikiEntry.content)}
                </div>

                {activeWikiEntry.relatedTitles.length > 0 && (
                  <div className="row" style={{ flexWrap: 'wrap', gap: 6, paddingTop: 10, borderTop: '1px solid var(--border-subtle)' }}>
                    <span className="row" style={{ gap: 4, fontSize: 11.5, color: 'var(--text-muted)' }}>
                      <Link2 size={12} />
                      关联：
                    </span>
                    {activeWikiEntry.relatedTitles.map((rel) => (
                      <button
                        key={rel}
                        type="button"
                        className="wiki-inline-link"
                        onClick={() => jumpToWikiTitle(rel)}
                      >
                        {rel}
                      </button>
                    ))}
                  </div>
                )}

                {activeWikiEntry.sourceDocIds.length > 0 && (
                  <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                    <span className="row" style={{ gap: 4, fontSize: 11.5, color: 'var(--text-muted)' }}>
                      <FileText size={12} />
                      来源：
                    </span>
                    {activeWikiEntry.sourceDocIds.map((docId) => {
                      const src = book.knowledge.find((d) => d.id === docId);
                      if (!src) return null;
                      return (
                        <button
                          key={docId}
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ height: 22, padding: '0 7px', fontSize: 11.5 }}
                          onClick={() => openDocById(docId, 'author-material')}
                        >
                          {src.title}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="kb-empty-workspace">
              <BookOpen size={30} style={{ color: 'var(--accent)', opacity: 0.75 }} />
              <strong style={{ fontSize: 15 }}>一键把零散资料整理成设定百科</strong>
              <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)', maxWidth: 420, textAlign: 'center', lineHeight: 1.7 }}>
                直接用已配置的通用大模型把「资料」里的笔记归并为结构化词条与总目录，自动揪出设定矛盾，无需额外配置向量模型。
              </p>
              <div className="row" style={{ gap: 8, marginTop: 6 }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={isCompilingWiki || authorDocs.length === 0}
                  onClick={() => void compileKnowledgeWiki(book.id, 'full')}
                >
                  <Sparkles size={13} />
                  {authorDocs.length > 0 ? `AI 整理 ${authorDocs.length} 篇资料` : '请先添加创作资料'}
                </button>
                <button type="button" className="btn btn-sm" onClick={startCreateWikiEntry}>
                  <Plus size={13} />
                  手动新建词条
                </button>
              </div>
            </div>
          )
        ) : activeArchive ? (
          /* 归档 -> 拆书参考档案 */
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
                  </div>
                  <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    <Lock size={11} style={{ verticalAlign: -1, marginRight: 4 }} />
                    拆书参考常驻隔离，绝不混入本书写稿检索。
                  </span>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => applyReferenceArchiveToBook(book.id, activeArchive.id, 'replace')}
                  >
                    套用到本书文风
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => applyReferenceArchiveToBook(book.id, activeArchive.id, 'append')}
                  >
                    追加到文风
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon btn-sm"
                    style={{ color: 'var(--vermilion)' }}
                    onClick={() =>
                      openConfirm({
                        title: '删除拆书参考档案',
                        message: `确定删除「${activeArchive.sourceTitle}」吗？`,
                        confirmText: '确认删除',
                        danger: true,
                        onConfirm: () => deleteReferenceArchive(book.id, activeArchive.id),
                      })
                    }
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
              <div className="card stack" style={{ padding: 16, gap: 10 }}>
                <div style={{ fontSize: 14, fontFamily: 'var(--font-serif)', lineHeight: 1.85, whiteSpace: 'pre-wrap' }}>
                  {activeArchive.styleSummary}
                </div>
                {activeArchive.leakedTerms.length > 0 && (
                  <div style={{ fontSize: 12, color: 'var(--vermilion)', background: 'var(--vermilion-soft)', padding: '8px 10px', borderRadius: 6 }}>
                    专名提醒：{activeArchive.leakedTerms.join('、')}
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : activeDoc ? (
          /* 资料编辑 / 只读归档预览 */
          <div className="kb-editor-shell">
            <div className="kb-detail-toolbar">
              <div className="row" style={{ gap: 8, minWidth: 0 }}>
                <BookMarked size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  {countChineseAndWords(
                    activeDoc.materialRole === 'author-material' ? editContent : activeDoc.content,
                  ).toLocaleString()}{' '}
                  字
                  {activeDoc.materialRole === 'author-material'
                    ? saveState === 'saving'
                      ? ' · 自动保存中…'
                      : ' · 已自动保存'
                    : activeDoc.materialRole === 'finalized-chapter'
                      ? ` · 第 ${activeDoc.sourceChapter} 章定稿快照`
                      : ' · 拆书参考（隔离）'}
                </span>
              </div>

              <div className="row" style={{ gap: 6, flexShrink: 0 }}>
                {activeDoc.materialRole === 'author-material' && (
                  <div className="kb-mode-switch" role="tablist" aria-label="切换预览或编辑状态">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={docViewMode === 'preview'}
                      className={`kb-mode-btn ${docViewMode === 'preview' ? 'active' : ''}`}
                      title="渲染预览阅读 (⌘E)"
                      onClick={() => {
                        flushPendingDocSave();
                        setDocViewMode('preview');
                      }}
                    >
                      <Eye size={12} />
                      <span>预览</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={docViewMode === 'edit'}
                      className={`kb-mode-btn ${docViewMode === 'edit' ? 'active' : ''}`}
                      title="Markdown 源码编辑 (⌘E)"
                      onClick={() => {
                        setDocViewMode('edit');
                        window.requestAnimationFrame(() => docContentRef.current?.focus());
                      }}
                    >
                      <Edit3 size={12} />
                      <span>编辑</span>
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => openAssistantForKnowledgeQa(book.id, scopeChapter, false)}
                >
                  <MessageSquare size={13} />
                  问 AI
                </button>
                {activeDoc.materialRole === 'author-material' && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ color: 'var(--accent)' }}
                    onClick={() =>
                      openAssistantForField({
                        fieldKey: `kb.${activeDoc.id}`,
                        fieldLabel: `创作资料 · ${editTitle.trim() || activeDoc.title}`,
                        currentText: editContent,
                        draftPrompt: `请结合本书设定，帮我梳理并润色这份创作资料「${editTitle.trim() || activeDoc.title}」：`,
                        onApply: (next) => {
                          setEditContent(next);
                          updateKnowledgeDoc(
                            book.id,
                            activeDoc.id,
                            next,
                            editTitle.trim() || activeDoc.title,
                            false,
                          );
                          setSaveState('saved');
                        },
                      })
                    }
                  >
                    <Sparkles size={13} />
                    AI 润色
                  </button>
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
                    前往正文
                    <ArrowRight size={13} />
                  </button>
                )}
                {activeDoc.materialRole !== 'finalized-chapter' && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon btn-sm"
                    style={{ color: 'var(--vermilion)' }}
                    title="删除"
                    onClick={() =>
                      openConfirm({
                        title: '删除资料',
                        message: `确定删除「${activeDoc.title}」吗？`,
                        confirmText: '确认删除',
                        danger: true,
                        onConfirm: () => deleteKnowledgeDoc(book.id, activeDoc.id),
                      })
                    }
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            </div>

            {activeDoc.materialRole === 'author-material' ? (
              docViewMode === 'preview' ? (
                <div
                  className="kb-editor-body kb-preview-scroll"
                  onDoubleClick={() => {
                    setDocViewMode('edit');
                    window.requestAnimationFrame(() => docContentRef.current?.focus());
                  }}
                  title="双击正文即可进入编辑模式"
                >
                  <h2 className="kb-preview-title">
                    {editTitle.trim() || activeDoc.title}
                  </h2>
                  {editContent.trim() ? (
                    <div className="kb-markdown-preview">
                      <MarkdownContent content={editContent} />
                    </div>
                  ) : (
                    <div
                      className="kb-preview-empty"
                      onClick={() => {
                        setDocViewMode('edit');
                        window.requestAnimationFrame(() => docContentRef.current?.focus());
                      }}
                    >
                      暂无正文内容，点击或切换至「编辑」开始记录…
                    </div>
                  )}
                </div>
              ) : (
                <div className="kb-editor-body">
                  <input
                    ref={docTitleRef}
                    className="kb-title-input"
                    value={editTitle}
                    onChange={(e) => {
                      const nextTitle = e.target.value;
                      setEditTitle(nextTitle);
                      scheduleDocAutoSave(activeDoc.id, nextTitle, editContent);
                    }}
                    placeholder="输入资料标题…"
                  />
                  <textarea
                    ref={docContentRef}
                    className="kb-content-editor"
                    value={editContent}
                    onChange={(e) => {
                      const nextContent = e.target.value;
                      setEditContent(nextContent);
                      scheduleDocAutoSave(activeDoc.id, editTitle, nextContent);
                    }}
                    placeholder="直接写下世界观、势力、规则或器物设定——输入即自动保存并接入 AI 写作上下文，也可直接把本地 .txt / .md / .epub 文件拖进来…"
                  />
                </div>
              )
            ) : (
              <div className="kb-editor-body kb-preview-scroll">
                <h2 className="kb-preview-title">{activeDoc.title}</h2>
                {activeDoc.materialRole === 'reference' && /\.md$/i.test(activeDoc.title) ? (
                  <div className="kb-markdown-preview">
                    <MarkdownContent content={activeDoc.content} />
                  </div>
                ) : (
                  <div className="kb-readonly-body">{activeDoc.content}</div>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="kb-empty-workspace">
            <FileText size={30} style={{ color: 'var(--text-muted)', opacity: 0.55 }} />
            <strong style={{ fontSize: 15 }}>
              {tab === 'docs' ? '还没有创作资料' : '暂无归档记录'}
            </strong>
            <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)', maxWidth: 400, textAlign: 'center', lineHeight: 1.65 }}>
              {tab === 'docs'
                ? '点击下方新建笔记，或直接把 .txt / .md / .epub 文件拖进来——所有资料自动保存并接入写稿与 AI 助手。'
                : '章节定稿快照与拆书参考会自动归档在这里，并严格做好防剧透与参考隔离。'}
            </p>
            {tab === 'docs' && (
              <div className="row" style={{ gap: 8, marginTop: 6 }}>
                <button type="button" className="btn btn-primary btn-sm" onClick={handleInstantCreateDoc}>
                  <Plus size={13} />
                  新建创作资料
                </button>
                <button type="button" className="btn btn-sm" onClick={() => fileRef.current?.click()}>
                  <Upload size={13} />
                  导入文档
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {conflict && (
        <div className="overlay-backdrop" onClick={() => setConflict(null)}>
          <div className="modal-panel" style={{ width: 440 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">同名资料已存在</h3>
              <button className="btn btn-ghost btn-icon btn-sm" onClick={() => setConflict(null)}>
                <X size={16} />
              </button>
            </div>
            <div className="modal-body" style={{ fontSize: 13 }}>
              知识库中已有 <strong>{conflict.title}</strong> 且内容不同，要如何处理？
            </div>
            <div className="modal-footer">
              <button
                className="btn"
                onClick={() => {
                  const id = addKnowledgeDoc(book.id, conflict.title, conflict.content, 'author-material');
                  setSelectedDocId(id);
                  setConflict(null);
                }}
              >
                保留两份
              </button>
              <button
                className="btn btn-primary"
                onClick={() => {
                  const id = addKnowledgeDoc(
                    book.id,
                    conflict.title,
                    conflict.content,
                    'author-material',
                    conflict.existingId,
                  );
                  setSelectedDocId(id);
                  setConflict(null);
                }}
              >
                覆盖旧版
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

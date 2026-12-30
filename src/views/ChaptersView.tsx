import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  AlignLeft,
  BookOpen,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ClipboardPaste,
  Copy,
  Expand,
  FileLock2,
  GitCompareArrows,
  History,
  Lock,
  Maximize2,
  MessageSquare,
  MessageSquarePlus,
  MessageSquareQuote,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  PenLine,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Scissors,
  Search,
  SlidersHorizontal,
  Sparkles,
  TextSelect,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import {
  ContextMenuItem,
  MOD_KEY,
  copyToClipboard,
  openContextMenu,
  readFromClipboard,
} from '../components/ContextMenu';
import { isTauriRuntime } from '../services/client';
import { BookProject, EditorWidthMode } from '../types/novel';
import { buildParagraphDiff } from '../utils/diff';
import { scanAntiAiSignals } from '../utils/antiAiRules';
import { groupItemsByVolume } from '../utils/bookInsights';
import { countChineseAndWords, formatShortDate } from '../utils/format';
import { extractMustAppearMarkers } from '../utils/storySecrets';
import { locateQuoteRelaxed } from '../utils/quoteAnchor';
import {
  CrossChapterMatch,
  applyContinuationInsert,
  extractFollowingStopAnchor,
  findMatchesAcrossChapters,
  findNonOverlappingMatches,
  normalizeChineseParagraphIndent,
} from '../utils/editorHelpers';

interface Props {
  book: BookProject;
}

const STATUS_LABEL = {
  planned: { text: '待写', cls: 'badge-neutral' },
  draft: { text: '草稿', cls: 'badge-accent' },
  reopened: { text: '重开稿', cls: 'badge-ochre' },
  finalized: { text: '已定稿', cls: 'badge-sage' },
} as const;

const PANE_STORAGE_KEY = 'inkwell-pane-widths-v1';
const DEFAULT_LIST_WIDTH = 224;
const DEFAULT_INSPECTOR_WIDTH = 336;

function clampWidth(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(val)));
}

function loadSavedPaneWidths(): { list: number; inspector: number } {
  try {
    const raw = window.localStorage.getItem(PANE_STORAGE_KEY);
    if (!raw) return { list: DEFAULT_LIST_WIDTH, inspector: DEFAULT_INSPECTOR_WIDTH };
    const parsed = JSON.parse(raw) as { list?: number; inspector?: number };
    return {
      list:
        typeof parsed.list === 'number' && Number.isFinite(parsed.list)
          ? clampWidth(parsed.list, 180, 340)
          : DEFAULT_LIST_WIDTH,
      inspector:
        typeof parsed.inspector === 'number' && Number.isFinite(parsed.inspector)
          ? clampWidth(parsed.inspector, 280, 480)
          : DEFAULT_INSPECTOR_WIDTH,
    };
  } catch {
    return { list: DEFAULT_LIST_WIDTH, inspector: DEFAULT_INSPECTOR_WIDTH };
  }
}

function savePaneWidths(widths: { list: number; inspector: number }) {
  try {
    window.localStorage.setItem(PANE_STORAGE_KEY, JSON.stringify(widths));
  } catch {
    // 忽略存储配额错误
  }
}

export function ChaptersView({ book }: Props) {
  const {
    settings,
    activeChapterNumber,
    focusMode,
    toggleFocusMode,
    updateSettings,
    setActiveChapterNumber,
    ensureChapter,
    updateChapterContent,
    replaceAcrossChapters,
    updateChapterTitle,
    updateChapterBeatSheet,
    finalizeChapter,
    retryPostFinalizeStep,
    reopenChapter,
    trashChapter,
    setTrashDrawerOpen,
    restoreVersionAsDraft,
    flushExplicitSave,
    applyUnsavedCopy,
    dismissUnsavedCopy,
    toggleReviewSelected,
    addAuthorReview,
    reopenReviewIssue,
    deleteReview,
    addAnnotation,
    regenerateAnnotationProposal,
    deleteAnnotation,
    startDraftGeneration,
    startReviewGeneration,
    startReviseGeneration,
    startAnnotateBatch,
    runSelectionTool,
    pendingDiff,
    allSkippedNotice,
    dismissAllSkippedNotice,
    setPendingDiffChoice,
    setAllPendingDiffChoices,
    acceptPendingDiff,
    cancelPendingDiff,
    setStage,
    assistantOpen,
    setAssistantOpen,
    clearAssistantFieldTarget,
    sendAssistantMessage,
    openConfirm,
    pushToast,
  } = useAppStore();

  const [inspectorOpen, setInspectorOpen] = useState(!assistantOpen);
  const inspectorBeforeAssistantRef = useRef(true);
  const prevAssistantOpenRef = useRef(assistantOpen);

  // 右侧 AI 助手/运行监视窗体展开时自动收起「审稿/批注/版本」辅助栏，避免五栏挤压正文编辑器；关闭后自动恢复
  useEffect(() => {
    if (assistantOpen === prevAssistantOpenRef.current) return;
    prevAssistantOpenRef.current = assistantOpen;
    if (assistantOpen) {
      inspectorBeforeAssistantRef.current = inspectorOpen;
      if (inspectorOpen) {
        setInspectorOpen(false);
      }
    } else if (inspectorBeforeAssistantRef.current) {
      setInspectorOpen(true);
    }
  }, [assistantOpen, inspectorOpen]);
  const [chapterListOpen, setChapterListOpen] = useState(true);
  const [paneWidths, setPaneWidths] = useState<{ list: number; inspector: number }>(() =>
    loadSavedPaneWidths(),
  );
  const [draggingPane, setDraggingPane] = useState<'list' | 'inspector' | null>(null);
  const [collapsedVolumes, setCollapsedVolumes] = useState<Record<string, boolean>>({});
  const [inspectorTab, setInspectorTab] = useState<'review' | 'annotations' | 'versions'>('review');
  const [customReviseNote, setCustomReviseNote] = useState('');
  const [newReviewText, setNewReviewText] = useState('');
  const [beatOpen, setBeatOpen] = useState(false);
  const [skippedExpanded, setSkippedExpanded] = useState(true);
  const [prevChapterReviewsOpen, setPrevChapterReviewsOpen] = useState(false);

  const [findOpen, setFindOpen] = useState(false);
  const [findScope, setFindScope] = useState<'chapter' | 'book'>('chapter');
  const [findQuery, setFindQuery] = useState('');
  const [replaceQuery, setReplaceQuery] = useState('');
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  const [activeBookMatchIdx, setActiveBookMatchIdx] = useState(0);
  const [bookResultsOpen, setBookResultsOpen] = useState(true);
  const [unsavedPreviewOpen, setUnsavedPreviewOpen] = useState(false);

  const [selStart, setSelStart] = useState(0);
  const [selEnd, setSelEnd] = useState(0);
  const [selBusy, setSelBusy] = useState(false);
  const [customSelOpen, setCustomSelOpen] = useState(false);
  const [customSelText, setCustomSelText] = useState('');
  const [annInputOpen, setAnnInputOpen] = useState(false);
  const [annComment, setAnnComment] = useState('');

  const [finalizeConfirmOpen, setFinalizeConfirmOpen] = useState(false);
  const [simulatePostFail, setSimulatePostFail] = useState(false);
  const [previewVersionId, setPreviewVersionId] = useState<string | null>(null);
  const [versionPreviewMode, setVersionPreviewMode] = useState<'content' | 'diff'>('content');
  const [versionDiffOnlyChanged, setVersionDiffOnlyChanged] = useState(true);

  const editorRef = useRef<HTMLTextAreaElement>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const tabFocusModeRef = useRef(false);
  const pendingJumpSpanRef = useRef<{ chapterNumber: number; start: number; end: number } | null>(null);

  const chapter = useMemo(
    () =>
      book.chapters.find((c) => c.chapterNumber === activeChapterNumber) ??
      book.chapters[0] ??
      null,
    [book.chapters, activeChapterNumber],
  );

  const isReadOnly = chapter?.status === 'finalized';
  const wordCount = chapter ? countChineseAndWords(chapter.content) : 0;
  const selectedText =
    chapter && selEnd > selStart ? chapter.content.slice(selStart, selEnd) : '';

  const mustAppear = useMemo(
    () => (chapter ? extractMustAppearMarkers(book.setup.mustAppearRules, chapter.chapterNumber) : []),
    [book.setup.mustAppearRules, chapter],
  );

  const antiAiSignals = useMemo(
    () => (chapter ? scanAntiAiSignals(chapter.content) : []),
    [chapter?.content],
  );
  const antiAiTotalHits = useMemo(
    () => antiAiSignals.reduce((sum, s) => sum + s.count, 0),
    [antiAiSignals],
  );

  const startPaneResize = (which: 'list' | 'inspector', e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = which === 'list' ? paneWidths.list : paneWidths.inspector;
    setDraggingPane(which);
    let latest = { ...paneWidths };

    const onMove = (ev: PointerEvent) => {
      const delta = ev.clientX - startX;
      if (which === 'list') {
        latest = { ...latest, list: clampWidth(startWidth + delta, 180, 340) };
      } else {
        latest = { ...latest, inspector: clampWidth(startWidth - delta, 280, 480) };
      }
      setPaneWidths(latest);
    };

    const onUp = () => {
      setDraggingPane(null);
      savePaneWidths(latest);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const resetPaneWidth = (which: 'list' | 'inspector') => {
    const next =
      which === 'list'
        ? { ...paneWidths, list: DEFAULT_LIST_WIDTH }
        : { ...paneWidths, inspector: DEFAULT_INSPECTOR_WIDTH };
    setPaneWidths(next);
    savePaneWidths(next);
  };

  const laterStateFindings = useMemo(() => {
    if (!chapter) return [];
    return book.blueprintSuggestions.filter(
      (s) => s.status === 'pending' && s.chapterNumber > chapter.chapterNumber && s.sourceFinalChapter <= chapter.chapterNumber,
    );
  }, [book.blueprintSuggestions, chapter]);

  const findMatchSpans = useMemo(() => {
    if (!chapter || !findQuery) return [];
    return findNonOverlappingMatches(chapter.content, findQuery);
  }, [chapter, findQuery]);

  const bookSearch = useMemo(() => {
    if (findScope !== 'book' || !findQuery) {
      return {
        matches: [] as CrossChapterMatch[],
        matchedChapters: 0,
        editableMatchCount: 0,
        editableChapterCount: 0,
        finalizedMatchCount: 0,
        finalizedChapterCount: 0,
      };
    }
    return findMatchesAcrossChapters(book.chapters, findQuery);
  }, [book.chapters, findQuery, findScope]);

  const findMatches = findMatchSpans.length;
  const clampedMatchIdx = findMatches > 0 ? Math.min(activeMatchIdx, findMatches - 1) : 0;
  const clampedBookMatchIdx =
    bookSearch.matches.length > 0 ? Math.min(activeBookMatchIdx, bookSearch.matches.length - 1) : 0;

  const isDiffActive =
    pendingDiff !== null && chapter !== null && pendingDiff.chapterNumber === chapter.chapterNumber;

  const hasReviewDrift =
    Boolean(chapter?.reviewedContentSnapshot) && chapter?.reviewedContentSnapshot !== chapter?.content;

  useEffect(() => {
    setActiveMatchIdx(0);
    setActiveBookMatchIdx(0);
  }, [findQuery, findScope]);

  useEffect(() => {
    setActiveMatchIdx(0);
  }, [chapter?.chapterNumber]);

  useEffect(() => {
    const pending = pendingJumpSpanRef.current;
    if (!pending || !chapter || pending.chapterNumber !== chapter.chapterNumber) return;
    pendingJumpSpanRef.current = null;
    window.requestAnimationFrame(() => {
      const el = editorRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(pending.start, pending.end);
      setSelStart(pending.start);
      setSelEnd(pending.end);
      const ratio = pending.start / Math.max(1, chapter.content.length);
      el.scrollTop = Math.max(0, el.scrollHeight * ratio - 120);
    });
  }, [chapter?.chapterNumber, chapter?.content]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (useAppStore.getState().settingsOpen) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setFindOpen((v) => {
          const next = !v;
          if (next) {
            window.requestAnimationFrame(() => findInputRef.current?.focus());
          }
          return next;
        });
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void flushExplicitSave(book.id);
      } else if (e.key === 'Escape' && findOpen) {
        setFindOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [book.id, findOpen, flushExplicitSave]);

  if (!chapter) {
    return (
      <div className="empty-state">
        <p>当前作品还没有章节</p>
        <button
          className="btn btn-primary"
          onClick={() => {
            ensureChapter(book.id, 1);
            setActiveChapterNumber(1);
          }}
        >
          创建第 1 章
        </button>
      </div>
    );
  }

  const locateQuote = (quote: string) => {
    const el = editorRef.current;
    if (!el || !quote) return;
    const hit = locateQuoteRelaxed(chapter.content, quote);
    if (!hit) {
      pushToast('未在当前正文中唯一定位到该引用原文（可能已被修改或出现多处）', 'warn');
      return;
    }
    el.focus();
    el.setSelectionRange(hit.start, hit.end);
    setSelStart(hit.start);
    setSelEnd(hit.end);
    const ratio = hit.start / Math.max(1, chapter.content.length);
    el.scrollTop = Math.max(0, el.scrollHeight * ratio - 120);
  };

  const jumpToMatch = (targetIndex: number) => {
    if (!findMatchSpans.length || !editorRef.current) return;
    const wrapped = ((targetIndex % findMatchSpans.length) + findMatchSpans.length) % findMatchSpans.length;
    setActiveMatchIdx(wrapped);
    const span = findMatchSpans[wrapped];
    const el = editorRef.current;
    el.focus();
    el.setSelectionRange(span.start, span.end);
    setSelStart(span.start);
    setSelEnd(span.end);
    const ratio = span.start / Math.max(1, chapter.content.length);
    el.scrollTop = Math.max(0, el.scrollHeight * ratio - 120);
  };

  const jumpToBookMatch = (targetIndex: number) => {
    if (!bookSearch.matches.length) return;
    const wrapped =
      ((targetIndex % bookSearch.matches.length) + bookSearch.matches.length) %
      bookSearch.matches.length;
    setActiveBookMatchIdx(wrapped);
    const hit = bookSearch.matches[wrapped];
    if (hit.chapterNumber === chapter.chapterNumber) {
      const el = editorRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(hit.start, hit.end);
      setSelStart(hit.start);
      setSelEnd(hit.end);
      const ratio = hit.start / Math.max(1, chapter.content.length);
      el.scrollTop = Math.max(0, el.scrollHeight * ratio - 120);
    } else {
      pendingJumpSpanRef.current = {
        chapterNumber: hit.chapterNumber,
        start: hit.start,
        end: hit.end,
      };
      setActiveChapterNumber(hit.chapterNumber);
      setAnnInputOpen(false);
      setCustomSelOpen(false);
    }
  };

  const triggerBookReplaceAll = () => {
    if (!findQuery || bookSearch.editableMatchCount === 0) return;
    const skipNote =
      bookSearch.finalizedMatchCount > 0
        ? `另有 ${bookSearch.finalizedChapterCount} 个已定稿章节中的 ${bookSearch.finalizedMatchCount} 处将自动跳过保护。`
        : '所有命中章节均处于可编辑状态。';
    openConfirm({
      title: '全书批量替换',
      message: `将把 ${bookSearch.editableChapterCount} 个未定稿章节中的 ${bookSearch.editableMatchCount} 处「${findQuery}」替换为「${replaceQuery || '（空文本）'}」。${skipNote}`,
      confirmText: '确认替换',
      danger: !replaceQuery,
      onConfirm: () => {
        const res = replaceAcrossChapters(book.id, findQuery, replaceQuery);
        if (res.totalReplaced > 0) {
          const skipMsg =
            res.skippedFinalizedMatches > 0
              ? `（已跳过 ${res.skippedFinalizedChapters} 个已定稿章节中的 ${res.skippedFinalizedMatches} 处）`
              : '';
          pushToast(
            `全书已替换 ${res.updatedChapterCount} 章共 ${res.totalReplaced} 处${skipMsg}`,
            'success',
          );
        } else {
          pushToast('没有可替换的未定稿命中项', 'warn');
        }
      },
    });
  };

  const replaceCurrentMatch = () => {
    if (isReadOnly || !findMatchSpans.length) return;
    const span = findMatchSpans[clampedMatchIdx];
    const next = chapter.content.slice(0, span.start) + replaceQuery + chapter.content.slice(span.end);
    updateChapterContent(book.id, chapter.chapterNumber, next);
    pushToast('已替换当前 1 处', 'success');
  };

  const applySelectionAction = async (
    action: 'continue' | 'polish' | 'expand' | 'dialogue' | 'custom',
    instruction?: string,
    overrideRange?: { start: number; end: number },
  ) => {
    const start = overrideRange?.start ?? selStart;
    const end = overrideRange?.end ?? selEnd;
    const targetText = end > start ? chapter.content.slice(start, end) : '';
    if (!targetText || isReadOnly) return;
    setSelBusy(true);
    const followingAnchor =
      action === 'continue' ? extractFollowingStopAnchor(chapter.content, end) : undefined;
    const result = await runSelectionTool(
      book.id,
      chapter.chapterNumber,
      action,
      targetText,
      instruction,
      followingAnchor,
    );
    setSelBusy(false);
    if (!result) return;
    const next =
      action === 'continue'
        ? applyContinuationInsert(chapter.content, start, end, result)
        : chapter.content.slice(0, start) + result + chapter.content.slice(end);
    updateChapterContent(book.id, chapter.chapterNumber, next);
    setSelStart(0);
    setSelEnd(0);
    setCustomSelOpen(false);
    setCustomSelText('');
    pushToast(
      action === 'continue'
        ? isTauriRuntime()
          ? '已衔接插入选区续写'
          : '已衔接插入选区续写（Mock）'
        : isTauriRuntime()
          ? '已应用选区改写'
          : '已应用选区改写（Mock）',
      'success',
    );
  };

  const askAssistantWithSnippet = (snippet: string) => {
    if (!snippet.trim()) return;
    clearAssistantFieldTarget();
    setAssistantOpen(true);
    void sendAssistantMessage(
      `请结合《${book.title}》第 ${chapter.chapterNumber} 章的剧情与设定，帮我分析或提出优化建议：\n\n> ${snippet.slice(0, 1200)}`,
    );
  };

  const handleEditorContextMenu = (e: React.MouseEvent<HTMLTextAreaElement>) => {
    e.preventDefault();
    const el = e.currentTarget;
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    setSelStart(start);
    setSelEnd(end);
    const liveSelected = end > start ? chapter.content.slice(start, end) : '';
    const hasSel = liveSelected.length > 0;

    if (isReadOnly) {
      const items: ContextMenuItem[] = [];
      if (hasSel) {
        items.push(
          {
            id: 'ro-copy-sel',
            label: '复制所选文字',
            icon: <Copy size={14} />,
            shortcut: `${MOD_KEY}C`,
            onSelect: async () => {
              await copyToClipboard(liveSelected, '所选文字');
            },
          },
          {
            id: 'ro-ask',
            label: '向 AI 助手提问此段',
            icon: <MessageSquare size={14} />,
            accent: true,
            onSelect: () => askAssistantWithSnippet(liveSelected),
          },
          { type: 'separator' },
        );
      }
      items.push(
        {
          id: 'ro-copy-all',
          label: '复制全章正文',
          icon: <Copy size={14} />,
          disabled: !chapter.content.trim(),
          onSelect: async () => {
            await copyToClipboard(chapter.content, `第 ${chapter.chapterNumber} 章正文`);
          },
        },
        {
          id: 'ro-find',
          label: '查找内容',
          icon: <Search size={14} />,
          shortcut: `${MOD_KEY}F`,
          onSelect: () => {
            setFindOpen(true);
            window.requestAnimationFrame(() => findInputRef.current?.focus());
          },
        },
        { type: 'separator' },
        {
          id: 'ro-reopen',
          label: '重新打开修改',
          icon: <RotateCcw size={14} />,
          onSelect: () => reopenChapter(book.id, chapter.chapterNumber),
        },
      );
      openContextMenu({
        x: e.clientX,
        y: e.clientY,
        title: hasSel ? `已选 ${liveSelected.length} 字（已定稿）` : `第 ${chapter.chapterNumber} 章 · 已定稿`,
        items,
      });
      return;
    }

    if (hasSel) {
      const range = { start, end };
      const items: ContextMenuItem[] = [
        { type: 'label', label: 'AI 选区精修' },
        {
          id: 'sel-continue',
          label: '续写',
          icon: <PenLine size={14} />,
          disabled: selBusy,
          onSelect: () => applySelectionAction('continue', undefined, range),
        },
        {
          id: 'sel-polish',
          label: '润色',
          icon: <Sparkles size={14} />,
          disabled: selBusy,
          onSelect: () => applySelectionAction('polish', undefined, range),
        },
        {
          id: 'sel-expand',
          label: '扩写',
          icon: <Expand size={14} />,
          disabled: selBusy,
          onSelect: () => applySelectionAction('expand', undefined, range),
        },
        {
          id: 'sel-dialogue',
          label: '对话化',
          icon: <MessageSquareQuote size={14} />,
          disabled: selBusy,
          onSelect: () => applySelectionAction('dialogue', undefined, range),
        },
        {
          id: 'sel-custom',
          label: '按意见改…',
          icon: <SlidersHorizontal size={14} />,
          disabled: selBusy,
          onSelect: () => {
            setCustomSelOpen(true);
            setAnnInputOpen(false);
          },
        },
        {
          id: 'sel-annotate',
          label: '添加批注…',
          icon: <MessageSquarePlus size={14} />,
          accent: true,
          onSelect: () => {
            setAnnInputOpen(true);
            setCustomSelOpen(false);
          },
        },
        { type: 'separator' },
        {
          id: 'sel-ask-ai',
          label: '向 AI 助手提问此段',
          icon: <MessageSquare size={14} />,
          onSelect: () => askAssistantWithSnippet(liveSelected),
        },
        { type: 'separator' },
        {
          id: 'sel-cut',
          label: '剪切',
          icon: <Scissors size={14} />,
          shortcut: `${MOD_KEY}X`,
          onSelect: async () => {
            await copyToClipboard(liveSelected);
            const next = chapter.content.slice(0, start) + chapter.content.slice(end);
            updateChapterContent(book.id, chapter.chapterNumber, next);
            setSelStart(start);
            setSelEnd(start);
            window.requestAnimationFrame(() => {
              el.focus();
              el.setSelectionRange(start, start);
            });
          },
        },
        {
          id: 'sel-copy',
          label: '复制',
          icon: <Copy size={14} />,
          shortcut: `${MOD_KEY}C`,
          onSelect: async () => {
            await copyToClipboard(liveSelected);
          },
        },
        {
          id: 'sel-paste',
          label: '粘贴替换',
          icon: <ClipboardPaste size={14} />,
          shortcut: `${MOD_KEY}V`,
          onSelect: async () => {
            const clip = await readFromClipboard();
            if (clip === null) return;
            const next = chapter.content.slice(0, start) + clip + chapter.content.slice(end);
            updateChapterContent(book.id, chapter.chapterNumber, next);
            const caret = start + clip.length;
            setSelStart(caret);
            setSelEnd(caret);
            window.requestAnimationFrame(() => {
              el.focus();
              el.setSelectionRange(caret, caret);
            });
          },
        },
        {
          id: 'sel-all',
          label: '全选',
          icon: <TextSelect size={14} />,
          shortcut: `${MOD_KEY}A`,
          onSelect: () => {
            el.focus();
            el.select();
            setSelStart(0);
            setSelEnd(chapter.content.length);
          },
        },
      ];
      openContextMenu({
        x: e.clientX,
        y: e.clientY,
        title: `已选 ${liveSelected.length} 字`,
        items,
      });
      return;
    }

    const items: ContextMenuItem[] = [
      { type: 'label', label: '章节创作' },
      {
        id: 'ed-draft',
        label: chapter.content.trim() ? 'AI 续写本章' : 'AI 起草本章',
        icon: <Sparkles size={14} />,
        accent: true,
        onSelect: () => {
          void startDraftGeneration(
            book.id,
            chapter.chapterNumber,
            settings.routing.drafting || settings.defaultModelId,
            '',
          );
        },
      },
      {
        id: 'ed-review',
        label: '发起 AI 审稿',
        icon: <Wand2 size={14} />,
        disabled: !chapter.content.trim(),
        onSelect: () => {
          void startReviewGeneration(book.id, chapter.chapterNumber);
        },
      },
      {
        id: 'ed-indent',
        label: '整理中文缩进',
        icon: <AlignLeft size={14} />,
        disabled: !chapter.content.trim(),
        onSelect: () => {
          const normalized = normalizeChineseParagraphIndent(chapter.content);
          updateChapterContent(book.id, chapter.chapterNumber, normalized);
          pushToast('已整理中文首行两字缩进', 'success');
        },
      },
      {
        id: 'ed-find',
        label: '查找与替换',
        icon: <Search size={14} />,
        shortcut: `${MOD_KEY}F`,
        onSelect: () => {
          setFindOpen(true);
          window.requestAnimationFrame(() => findInputRef.current?.focus());
        },
      },
      {
        id: 'ed-save',
        label: '立即保存',
        icon: <Save size={14} />,
        shortcut: `${MOD_KEY}S`,
        onSelect: () => void flushExplicitSave(book.id),
      },
      { type: 'separator' },
      {
        id: 'ed-paste',
        label: '粘贴',
        icon: <ClipboardPaste size={14} />,
        shortcut: `${MOD_KEY}V`,
        onSelect: async () => {
          const clip = await readFromClipboard();
          if (clip === null) return;
          const next = chapter.content.slice(0, start) + clip + chapter.content.slice(end);
          updateChapterContent(book.id, chapter.chapterNumber, next);
          const caret = start + clip.length;
          window.requestAnimationFrame(() => {
            el.focus();
            el.setSelectionRange(caret, caret);
          });
        },
      },
      {
        id: 'ed-select-all',
        label: '全选',
        icon: <TextSelect size={14} />,
        shortcut: `${MOD_KEY}A`,
        disabled: !chapter.content.length,
        onSelect: () => {
          el.focus();
          el.select();
          setSelStart(0);
          setSelEnd(chapter.content.length);
        },
      },
      {
        id: 'ed-copy-all',
        label: '复制全章正文',
        icon: <Copy size={14} />,
        disabled: !chapter.content.trim(),
        onSelect: async () => {
          await copyToClipboard(chapter.content, `第 ${chapter.chapterNumber} 章正文`);
        },
      },
    ];
    openContextMenu({
      x: e.clientX,
      y: e.clientY,
      title: `第 ${chapter.chapterNumber} 章 · ${chapter.title}`,
      items,
    });
  };

  const handleChapterRowContextMenu = (
    e: React.MouseEvent,
    ch: BookProject['chapters'][number],
  ) => {
    e.preventDefault();
    const isFinal = ch.status === 'finalized';
    const items: ContextMenuItem[] = [
      {
        id: 'ch-open',
        label: '打开本章',
        icon: <BookOpen size={14} />,
        onSelect: () => {
          setActiveChapterNumber(ch.chapterNumber);
          setSelStart(0);
          setSelEnd(0);
          setAnnInputOpen(false);
        },
      },
    ];
    if (!isFinal) {
      items.push(
        {
          id: 'ch-draft',
          label: ch.content.trim() ? 'AI 续写本章' : 'AI 起草本章',
          icon: <Sparkles size={14} />,
          accent: true,
          onSelect: () => {
            setActiveChapterNumber(ch.chapterNumber);
            void startDraftGeneration(
              book.id,
              ch.chapterNumber,
              settings.routing.drafting || settings.defaultModelId,
              '',
            );
          },
        },
        {
          id: 'ch-review',
          label: '发起 AI 审稿',
          icon: <Wand2 size={14} />,
          disabled: !ch.content.trim(),
          onSelect: () => {
            setActiveChapterNumber(ch.chapterNumber);
            void startReviewGeneration(book.id, ch.chapterNumber);
          },
        },
        {
          id: 'ch-finalize',
          label: '定稿本章',
          icon: <CheckCheck size={14} />,
          disabled: !ch.content.trim(),
          onSelect: () => {
            setActiveChapterNumber(ch.chapterNumber);
            setFinalizeConfirmOpen(true);
          },
        },
      );
    } else {
      items.push({
        id: 'ch-reopen',
        label: '重新打开修改',
        icon: <RotateCcw size={14} />,
        onSelect: () => reopenChapter(book.id, ch.chapterNumber),
      });
    }
    items.push(
      {
        id: 'ch-copy',
        label: '复制全章正文',
        icon: <Copy size={14} />,
        disabled: !ch.content.trim(),
        onSelect: async () => {
          await copyToClipboard(ch.content, `第 ${ch.chapterNumber} 章正文`);
        },
      },
      { type: 'separator' },
      {
        id: 'ch-trash',
        label: '移入回收站',
        icon: <Trash2 size={14} />,
        danger: true,
        onSelect: () => {
          openConfirm({
            title: `将第 ${ch.chapterNumber} 章移入回收站`,
            message: '移入后可随时在底部「回收站」恢复该章内容与审稿记录。',
            confirmText: '移入回收站',
            danger: true,
            onConfirm: () => trashChapter(book.id, ch.chapterNumber),
          });
        },
      },
    );
    openContextMenu({
      x: e.clientX,
      y: e.clientY,
      title: `第 ${ch.chapterNumber} 章 · ${ch.title}`,
      items,
    });
  };

  const selectedReviewCount = chapter.reviews.filter((r) => r.selected).length;
  const openAnnCount = chapter.annotations.filter((a) => a.status === 'open').length;
  const previewVersion = chapter.versions.find((v) => v.id === previewVersionId) ?? null;
  const previewVersionDiff = previewVersion
    ? buildParagraphDiff(previewVersion.content, chapter.content)
    : [];
  const previewVersionDiffStats = previewVersionDiff.reduce(
    (acc, b) => {
      acc[b.kind] += 1;
      return acc;
    },
    { same: 0, changed: 0, added: 0, removed: 0 },
  );
  const editorWidthMode: EditorWidthMode = settings.editorWidth ?? 'standard';
  const showListPane = !focusMode && chapterListOpen;
  const showInspector = !focusMode && inspectorOpen;
  const studioGridTemplate = focusMode
    ? 'minmax(0, 1fr)'
    : showListPane && showInspector
      ? `${paneWidths.list}px 5px minmax(0, 1fr) 5px ${paneWidths.inspector}px`
      : showListPane
        ? `${paneWidths.list}px 5px minmax(0, 1fr)`
        : showInspector
          ? `minmax(0, 1fr) 5px ${paneWidths.inspector}px`
          : 'minmax(0, 1fr)';

  return (
    <div
      className={`chapter-studio ${showListPane ? '' : 'no-list'} ${showInspector ? '' : 'no-inspector'} ${focusMode ? 'is-focus-mode' : ''}`}
      style={{ gridTemplateColumns: studioGridTemplate }}
    >
      {showListPane && (
        <>
        <div className="list-pane">
        <div className="list-pane-header">
          <strong style={{ fontSize: 13 }}>章节（{book.chapters.length}）</strong>
          <button
            className="btn btn-sm"
            onClick={() => {
              const nextNum = Math.max(0, ...book.chapters.map((c) => c.chapterNumber)) + 1;
              ensureChapter(book.id, nextNum);
              setActiveChapterNumber(nextNum);
            }}
          >
            <Plus size={13} />
            新章
          </button>
        </div>

        <div className="list-pane-scroll">
          {(() => {
            const grouped = groupItemsByVolume(book.chapters, book.volumes);
            const renderRow = (ch: BookProject['chapters'][number]) => {
              const st = STATUS_LABEL[ch.status];
              return (
                <button
                  key={ch.id}
                  className={`list-row ${ch.chapterNumber === chapter.chapterNumber ? 'active' : ''}`}
                  onContextMenu={(e) => handleChapterRowContextMenu(e, ch)}
                  onClick={() => {
                    setActiveChapterNumber(ch.chapterNumber);
                    setSelStart(0);
                    setSelEnd(0);
                    setAnnInputOpen(false);
                  }}
                >
                  <div className="list-row-title">
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {ch.chapterNumber}. {ch.title}
                    </span>
                    <span className={`badge ${st.cls}`}>{st.text}</span>
                  </div>
                  <div className="list-row-meta">
                    {(() => {
                      const words = countChineseAndWords(ch.content);
                      const openReviews = ch.reviews.filter((r) => !r.resolved).length;
                      return (
                        <>
                          <span>{words > 0 ? `${words.toLocaleString()} 字` : '尚未动笔'}</span>
                          {openReviews > 0 ? (
                            <span style={{ color: 'var(--ochre)' }}>{openReviews} 条意见</span>
                          ) : ch.versions.length > 1 ? (
                            <span>{ch.versions.length} 版</span>
                          ) : null}
                        </>
                      );
                    })()}
                  </div>
                </button>
              );
            };
            if (!grouped) {
              return book.chapters.map(renderRow);
            }
            return grouped.map((bucket) => {
              const key = bucket.volume?.id ?? '__unassigned__';
              const isCollapsed = Boolean(collapsedVolumes[key]);
              return (
                <div key={key} className="volume-list-group">
                  <button
                    type="button"
                    className="volume-list-header"
                    onClick={() =>
                      setCollapsedVolumes((prev) => ({ ...prev, [key]: !prev[key] }))
                    }
                  >
                    <span className="row" style={{ gap: 5, minWidth: 0 }}>
                      {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                      <span className="volume-list-title">
                        {bucket.volume ? bucket.volume.title : '未分卷章节'}
                      </span>
                    </span>
                    <span className="volume-list-count">{bucket.items.length}</span>
                  </button>
                  {!isCollapsed && bucket.items.map(renderRow)}
                </div>
              );
            });
          })()}
        </div>

        <div style={{ padding: '10px 12px', borderTop: '1px solid var(--border-subtle)' }}>
          <button
            className="btn btn-ghost btn-sm"
            style={{ width: '100%', justifyContent: 'space-between' }}
            onClick={() => setTrashDrawerOpen(true)}
          >
            <span className="row" style={{ gap: 6 }}>
              <Trash2 size={13} />
              回收站
            </span>
            {book.trash.length > 0 && (
              <span className="badge badge-neutral">{book.trash.length}</span>
            )}
          </button>
        </div>
      </div>
        <div
          className={`split-resizer ${draggingPane === 'list' ? 'is-dragging' : ''}`}
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整章节栏宽度，双击重置"
          title="拖动调整章节栏宽度（双击恢复默认）"
          onPointerDown={(e) => startPaneResize('list', e)}
          onDoubleClick={() => resetPaneWidth('list')}
        />
        </>
      )}

      <div className="editor-center">
        <div className="editor-toolbar">
          <div className="editor-toolbar-group">
            {!focusMode && (
              <button
                type="button"
                className="btn btn-ghost btn-icon btn-sm"
                onClick={() => setChapterListOpen((v) => !v)}
                title={chapterListOpen ? '收起章节列表' : '展开章节列表'}
                aria-label={chapterListOpen ? '收起章节列表' : '展开章节列表'}
              >
                {chapterListOpen ? <PanelLeftClose size={15} /> : <PanelLeftOpen size={15} />}
              </button>
            )}
            <span className={`badge ${STATUS_LABEL[chapter.status].cls}`} style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>
              {STATUS_LABEL[chapter.status].text}
            </span>
            <span className="editor-word-count">
              {wordCount.toLocaleString()} / {book.setup.wordsPerChapter.toLocaleString()} 字
            </span>
            <span className="editor-toolbar-divider" />
            <button
              type="button"
              className={`btn btn-ghost btn-icon btn-sm ${findOpen ? 'is-active' : ''}`}
              onClick={() => setFindOpen((v) => !v)}
              title="查找替换 (⌘F)"
              aria-label="查找替换"
            >
              <Search size={14} />
            </button>
            {!isReadOnly && (
              <>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon btn-sm"
                  title="整理中文首行缩进（跳过分节线与标题行）"
                  aria-label="整理缩进"
                  onClick={() => {
                    const formatted = normalizeChineseParagraphIndent(chapter.content);
                    if (formatted === chapter.content) {
                      pushToast('当前段落缩进已整齐，无需调整', 'info');
                      return;
                    }
                    updateChapterContent(book.id, chapter.chapterNumber, formatted);
                    pushToast('已整理中文首行缩进（跳过分节线与标题）', 'success');
                  }}
                >
                  <AlignLeft size={14} />
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon btn-sm"
                  title="立即保存并清理未保存留存 (⌘S)"
                  aria-label="立即保存"
                  onClick={() => void flushExplicitSave(book.id)}
                >
                  <Save size={14} />
                </button>
              </>
            )}
            {focusMode && (
              <>
                <span className="editor-toolbar-divider" />
                <div className="segmented-pill" role="group" aria-label="版心宽度">
                  {(
                    [
                      ['narrow', '窄版'],
                      ['standard', '标准'],
                      ['wide', '宽版'],
                    ] as const
                  ).map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      className={`segmented-pill-btn ${editorWidthMode === mode ? 'active' : ''}`}
                      onClick={() => updateSettings({ editorWidth: mode })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>

          <div className="editor-toolbar-group">
            {isReadOnly ? (
              <button type="button" className="btn btn-sm" style={{ whiteSpace: 'nowrap' }} onClick={() => reopenChapter(book.id, chapter.chapterNumber)}>
                <RotateCcw size={13} />
                重新打开修改
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ whiteSpace: 'nowrap' }}
                  onClick={() =>
                    startDraftGeneration(
                      book.id,
                      chapter.chapterNumber,
                      settings.routing.drafting || settings.defaultModelId,
                      '',
                    )
                  }
                >
                  <Sparkles size={13} />
                  {chapter.content.trim() ? 'AI 续写' : 'AI 起草'}
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  style={{ whiteSpace: 'nowrap' }}
                  disabled={!chapter.content.trim()}
                  onClick={() => setFinalizeConfirmOpen(true)}
                >
                  <CheckCheck size={13} />
                  定稿
                </button>
              </>
            )}

            <button
              type="button"
              className={`btn btn-ghost btn-icon btn-sm ${focusMode ? 'is-active' : ''}`}
              onClick={toggleFocusMode}
              title={focusMode ? '退出专注写作模式 (⌘\\)' : '专注写作模式 (⌘\\)'}
              aria-label={focusMode ? '退出专注写作模式' : '专注写作模式'}
            >
              {focusMode ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>

            <button
              type="button"
              className="btn btn-ghost btn-icon btn-sm"
              title="移入回收站"
              aria-label="移入回收站"
              onClick={() => {
                openConfirm({
                  title: '移入回收站',
                  message: `将第 ${chapter.chapterNumber} 章移入回收站？之后仍可在回收站恢复为草稿。`,
                  confirmText: '移入回收站',
                  danger: true,
                  onConfirm: () => trashChapter(book.id, chapter.chapterNumber),
                });
              }}
            >
              <Trash2 size={14} />
            </button>
            {!focusMode && (
              <button
                type="button"
                className="btn btn-ghost btn-icon btn-sm"
                onClick={() => {
                  const next = !inspectorOpen;
                  setInspectorOpen(next);
                  if (next && assistantOpen) {
                    inspectorBeforeAssistantRef.current = true;
                    setAssistantOpen(false);
                  }
                }}
                title={inspectorOpen ? '收起辅助栏' : '展开辅助栏'}
                aria-label={inspectorOpen ? '收起辅助栏' : '展开辅助栏'}
              >
                {inspectorOpen ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}
              </button>
            )}
          </div>
        </div>

        {findOpen && (
          <div className="find-bar-wrap">
            <div className="find-bar">
              <div className="segmented-pill" role="group" aria-label="查找范围">
                <button
                  type="button"
                  className={`segmented-pill-btn ${findScope === 'chapter' ? 'active' : ''}`}
                  onClick={() => setFindScope('chapter')}
                >
                  当前章
                </button>
                <button
                  type="button"
                  className={`segmented-pill-btn ${findScope === 'book' ? 'active' : ''}`}
                  onClick={() => {
                    setFindScope('book');
                    setBookResultsOpen(true);
                  }}
                >
                  全书
                </button>
              </div>
              <input
                ref={findInputRef}
                className="input"
                style={{ width: 176, padding: '4px 8px' }}
                placeholder={findScope === 'book' ? '全书查找（Enter 下一处）…' : '查找内容（Enter 下一处）…'}
                value={findQuery}
                onChange={(e) => setFindQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (findScope === 'book' && bookSearch.matches.length > 0) {
                      jumpToBookMatch(e.shiftKey ? clampedBookMatchIdx - 1 : clampedBookMatchIdx + 1);
                    } else if (findScope === 'chapter' && findMatches > 0) {
                      jumpToMatch(e.shiftKey ? clampedMatchIdx - 1 : clampedMatchIdx + 1);
                    }
                  } else if (e.key === 'Escape') {
                    setFindOpen(false);
                  }
                }}
                autoFocus
              />
              <span style={{ fontSize: 12, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums', minWidth: 86 }}>
                {findScope === 'book'
                  ? findQuery
                    ? bookSearch.matches.length > 0
                      ? `${clampedBookMatchIdx + 1}/${bookSearch.matches.length} 处 · ${bookSearch.matchedChapters} 章`
                      : '全书无匹配'
                    : `共 ${book.chapters.length} 章`
                  : findQuery
                    ? findMatches > 0
                      ? `第 ${clampedMatchIdx + 1} / ${findMatches} 处`
                      : '无匹配'
                    : '仅查当前章'}
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-icon btn-sm"
                disabled={findScope === 'book' ? bookSearch.matches.length === 0 : findMatches === 0}
                onClick={() =>
                  findScope === 'book'
                    ? jumpToBookMatch(clampedBookMatchIdx - 1)
                    : jumpToMatch(clampedMatchIdx - 1)
                }
                title="上一处 (Shift+Enter)"
              >
                <ChevronUp size={14} />
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-icon btn-sm"
                disabled={findScope === 'book' ? bookSearch.matches.length === 0 : findMatches === 0}
                onClick={() =>
                  findScope === 'book'
                    ? jumpToBookMatch(clampedBookMatchIdx + 1)
                    : jumpToMatch(clampedMatchIdx + 1)
                }
                title="下一处 (Enter)"
              >
                <ChevronDown size={14} />
              </button>
              {(findScope === 'book' || !isReadOnly) && (
                <>
                  <input
                    className="input"
                    style={{ width: 150, padding: '4px 8px' }}
                    placeholder="替换为…"
                    value={replaceQuery}
                    onChange={(e) => setReplaceQuery(e.target.value)}
                  />
                  {findScope === 'chapter' && !isReadOnly && (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={!findQuery || findMatches === 0}
                        onClick={replaceCurrentMatch}
                      >
                        替换
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={!findQuery || findMatches === 0}
                        onClick={() => {
                          const count = findMatches;
                          updateChapterContent(book.id, chapter.chapterNumber, chapter.content.split(findQuery).join(replaceQuery));
                          pushToast(`已替换 ${count} 处`, 'success');
                        }}
                      >
                        全部替换
                      </button>
                    </>
                  )}
                  {findScope === 'book' && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={!findQuery || bookSearch.editableMatchCount === 0}
                      onClick={triggerBookReplaceAll}
                      title="仅替换未定稿章节，自动保护已定稿不可变快照"
                    >
                      全书替换 ({bookSearch.editableMatchCount})
                    </button>
                  )}
                </>
              )}
              {findScope === 'book' && bookSearch.matches.length > 0 && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ fontSize: 11.5 }}
                  onClick={() => setBookResultsOpen((v) => !v)}
                >
                  {bookResultsOpen ? '收起列表' : `展开列表 (${bookSearch.matches.length})`}
                </button>
              )}
              <button type="button" className="btn btn-ghost btn-icon btn-sm" style={{ marginLeft: 'auto' }} onClick={() => setFindOpen(false)}>
                <X size={14} />
              </button>
            </div>

            {findScope === 'book' && findQuery && bookResultsOpen && bookSearch.matches.length > 0 && (
              <div className="cross-find-results">
                {bookSearch.finalizedMatchCount > 0 && (
                  <div className="cross-find-notice">
                    <Lock size={11} />
                    <span>
                      其中 {bookSearch.finalizedChapterCount} 个已定稿章节共 {bookSearch.finalizedMatchCount} 处匹配受不可变快照保护，全书替换时将自动跳过。
                    </span>
                  </div>
                )}
                {bookSearch.matches.slice(0, 120).map((m, idx) => (
                  <button
                    key={`${m.chapterNumber}-${m.start}`}
                    type="button"
                    className={`cross-find-row ${idx === clampedBookMatchIdx ? 'active' : ''}`}
                    onClick={() => jumpToBookMatch(idx)}
                  >
                    <span className="cross-find-chap">
                      第 {m.chapterNumber} 章 · {m.chapterTitle}
                      {m.chapterStatus === 'finalized' && (
                        <span className="badge badge-sage" style={{ marginLeft: 5, fontSize: 10, padding: '0 5px' }}>
                          已定稿
                        </span>
                      )}
                    </span>
                    <span className="cross-find-snippet">
                      {m.previewBefore}
                      <mark className="cross-find-mark">{m.matchText}</mark>
                      {m.previewAfter}
                    </span>
                  </button>
                ))}
                {bookSearch.matches.length > 120 && (
                  <div className="cross-find-notice">
                    仅展示前 120 条命中，可使用「上一处 / 下一处」遍历全部 {bookSearch.matches.length} 处。
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        <div className="editor-scroll">
          {isDiffActive && pendingDiff ? (
            <div className="paper-sheet" style={{ padding: '28px 32px' }}>
              <div className="row-between" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
                <div>
                  <h2 style={{ margin: 0, fontFamily: 'var(--font-serif)', fontSize: 20 }}>
                    {pendingDiff.title}
                  </h2>
                  <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--text-secondary)' }}>
                    {pendingDiff.summary}
                    {pendingDiff.driftFilteredCount ? `（审后漂移已过滤 ${pendingDiff.driftFilteredCount} 条失效意见）` : ''}
                  </p>
                </div>
                <div className="row">
                  <button className="btn btn-sm" onClick={() => setAllPendingDiffChoices('original')}>全留原稿</button>
                  <button className="btn btn-sm" onClick={() => setAllPendingDiffChoices('revised')}>全用修订</button>
                  <button className="btn btn-sm" onClick={cancelPendingDiff}>取消</button>
                  <button className="btn btn-primary btn-sm" onClick={() => acceptPendingDiff()}>
                    <Check size={13} />
                    应用合并并自动复查
                  </button>
                </div>
              </div>

              {pendingDiff.skippedNotes && pendingDiff.skippedNotes.length > 0 && (
                <div
                  style={{
                    marginBottom: 14,
                    border: '1px solid rgba(168, 107, 36, 0.35)',
                    background: 'var(--ochre-soft)',
                    borderRadius: 8,
                    padding: '10px 12px',
                  }}
                >
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ padding: 0, height: 'auto', color: 'var(--ochre)' }}
                    onClick={() => setSkippedExpanded((v) => !v)}
                  >
                    {skippedExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    <strong>有 {pendingDiff.skippedNotes.length} 条意见这次没改（作者意见禁止跳过）</strong>
                  </button>
                  {skippedExpanded && (
                    <div className="stack" style={{ marginTop: 8, gap: 6 }}>
                      {pendingDiff.skippedNotes.map((sk) => (
                        <div key={sk.id} style={{ fontSize: 12, color: 'var(--text-primary)' }}>
                          <span className="badge badge-neutral" style={{ marginRight: 6 }}>{sk.category}</span>
                          {sk.summary} — <span style={{ color: 'var(--text-secondary)' }}>原因：{sk.reason}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {pendingDiff.blocks.map((block) => {
                if (block.kind === 'same') {
                  return (
                    <div
                      key={block.id}
                      style={{
                        padding: '8px 12px',
                        fontFamily: 'var(--font-serif)',
                        fontSize: settings.fontSize - 1,
                        lineHeight: 1.8,
                        color: 'var(--text-secondary)',
                      }}
                    >
                      <span className="badge badge-neutral" style={{ fontSize: 10, marginRight: 6 }}>
                        P{block.paragraphIndex ?? '·'} 未动
                      </span>
                      {block.original}
                    </div>
                  );
                }

                return (
                  <div key={block.id} className="diff-block">
                    <div className="row-between" style={{ marginBottom: 8 }}>
                      <span className="badge badge-ochre">
                        P{block.paragraphIndex ?? '·'} ·{' '}
                        {block.kind === 'added' ? '新增段落' : block.kind === 'removed' ? '删除段落' : '局部补丁'}
                      </span>
                      <div className="row">
                        <button
                          className={`btn btn-sm ${block.choice === 'original' ? 'btn-primary' : ''}`}
                          onClick={() => setPendingDiffChoice(block.id, 'original')}
                        >
                          保留原稿
                        </button>
                        <button
                          className={`btn btn-sm ${block.choice === 'revised' ? 'btn-primary' : ''}`}
                          onClick={() => setPendingDiffChoice(block.id, 'revised')}
                        >
                          采用修订
                        </button>
                      </div>
                    </div>
                    {block.original && <div className="diff-del">{block.original}</div>}
                    {block.revised && <div className="diff-add">{block.revised}</div>}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className={`paper-sheet paper-width-${editorWidthMode}`}>
              {book.unsavedCopy && (() => {
                const uc = book.unsavedCopy;
                const ucChapter = book.chapters.find((c) => c.chapterNumber === uc.chapterNumber);
                const canRestoreInPlace =
                  Boolean(ucChapter) &&
                  ucChapter?.status !== 'finalized' &&
                  (uc.baseContent === undefined || uc.baseContent === ucChapter?.content);
                return (
                  <div
                    className="stack"
                    style={{
                      gap: 8,
                      marginBottom: 14,
                      padding: '10px 12px',
                      borderRadius: 8,
                      border: '1px solid rgba(168, 107, 36, 0.35)',
                      background: 'var(--ochre-soft)',
                    }}
                  >
                    <div className="row-between" style={{ flexWrap: 'wrap', gap: 8 }}>
                      <div style={{ fontSize: 12, color: 'var(--ochre)' }}>
                        <strong>
                          检测到第 {uc.chapterNumber} 章的未保存留存（{formatShortDate(uc.savedAt)}）
                        </strong>
                        <span style={{ marginLeft: 6, color: 'var(--text-secondary)' }}>
                          {canRestoreInPlace
                            ? '原稿未发生外部变动，可直接接回编辑器。'
                            : '原稿已变动或已定稿，仅提供只读副本供查阅复制，绝不覆盖现稿。'}
                        </span>
                      </div>
                      <div className="row" style={{ gap: 6 }}>
                        {canRestoreInPlace && (
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => applyUnsavedCopy(book.id)}
                          >
                            接回正文
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => setUnsavedPreviewOpen((v) => !v)}
                        >
                          {unsavedPreviewOpen ? '收起只读副本' : '查看只读副本'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            void navigator.clipboard?.writeText(uc.content);
                            pushToast('已复制未保存副本正文', 'info');
                          }}
                        >
                          <Copy size={12} />
                          复制
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => {
                            setUnsavedPreviewOpen(false);
                            dismissUnsavedCopy(book.id);
                          }}
                        >
                          丢弃
                        </button>
                      </div>
                    </div>

                    {unsavedPreviewOpen && (
                      <div className="stack" style={{ gap: 6 }}>
                        <div
                          style={{
                            maxHeight: 180,
                            overflowY: 'auto',
                            padding: '8px 10px',
                            borderRadius: 6,
                            background: 'var(--bg-surface)',
                            border: '1px solid var(--border-subtle)',
                            fontFamily: 'var(--font-serif)',
                            fontSize: 12.5,
                            lineHeight: 1.75,
                            whiteSpace: 'pre-wrap',
                          }}
                        >
                          {uc.content || '（空正文）'}
                        </div>
                        {uc.openAnnotations && uc.openAnnotations.length > 0 && (
                          <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                            附带 {uc.openAnnotations.length} 条未执行批注：
                            {uc.openAnnotations.map((a) => `「${a.comment}」`).join('、')}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}

              {allSkippedNotice &&
                allSkippedNotice.bookId === book.id &&
                allSkippedNotice.chapterNumber === chapter.chapterNumber && (
                  <div
                    className="stack"
                    style={{
                      gap: 8,
                      marginBottom: 14,
                      padding: '10px 12px',
                      borderRadius: 8,
                      border: '1px solid var(--border-strong)',
                      background: 'var(--bg-elevated)',
                    }}
                  >
                    <div className="row-between">
                      <strong style={{ fontSize: 12, color: 'var(--text-primary)' }}>
                        本次修稿核对后未修改正文（共 {allSkippedNotice.notes.length} 条理由）
                      </strong>
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon btn-sm"
                        onClick={dismissAllSkippedNotice}
                        aria-label="关闭理由卡片"
                      >
                        <X size={13} />
                      </button>
                    </div>
                    {allSkippedNotice.notes.map((sk) => (
                      <div key={sk.id} style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                        <span className="badge badge-neutral" style={{ marginRight: 6 }}>{sk.category}</span>
                        {sk.summary} — <strong>理由：</strong>{sk.reason}
                      </div>
                    ))}
                  </div>
                )}

              {isReadOnly && (
                <div className="stack" style={{ gap: 8, marginBottom: 14 }}>
                  <div className="row" style={{ fontSize: 12, color: 'var(--sage)', background: 'var(--sage-soft)', padding: '6px 12px', borderRadius: 6 }}>
                    <FileLock2 size={14} />
                    <span>本章已定稿（不可变只读快照）。如需修改请点击“重新打开修改”。</span>
                  </div>

                  {laterStateFindings.length > 0 && (
                    <div className="row-between" style={{ fontSize: 12, color: 'var(--ochre)', background: 'var(--ochre-soft)', padding: '8px 12px', borderRadius: 6 }}>
                      <span className="row">
                        <AlertTriangle size={14} />
                        后面 {laterStateFindings.length} 章还按旧状态写。
                      </span>
                      <button className="btn btn-sm" onClick={() => setStage('blueprints')}>
                        看第 {laterStateFindings[0].chapterNumber} 章
                      </button>
                    </div>
                  )}

                  {chapter.postFinalizeSteps && chapter.postFinalizeSteps.length > 0 && (
                    <div className="card" style={{ padding: '10px 12px', background: 'var(--bg-elevated)' }}>
                      <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
                        定稿后处理流水线（失败不破坏正文，可单项重试）
                      </div>
                      <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                        {chapter.postFinalizeSteps.map((st) => (
                          <div key={st.key} className="row" style={{ gap: 4 }}>
                            <span
                              className={`badge ${
                                st.status === 'done'
                                  ? 'badge-sage'
                                  : st.status === 'failed'
                                    ? 'badge-vermilion'
                                    : 'badge-neutral'
                              }`}
                              title={st.detail}
                            >
                              {st.label} · {st.status === 'done' ? '完成' : st.status === 'failed' ? '失败' : '跳过'}
                            </span>
                            {st.status === 'failed' && (
                              <button
                                className="btn btn-sm"
                                style={{ height: 20, fontSize: 11, padding: '0 6px' }}
                                onClick={() => retryPostFinalizeStep(book.id, chapter.chapterNumber, st.key)}
                              >
                                <RefreshCw size={10} />
                                重试
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {mustAppear.length > 0 && !isReadOnly && (
                <div style={{ fontSize: 12, background: 'var(--accent-soft)', color: 'var(--accent)', padding: '6px 10px', borderRadius: 6, marginBottom: 12 }}>
                  <strong>本章必现：</strong>
                  {mustAppear.join('；')}
                </div>
              )}

              {!isReadOnly && (
                <div style={{ marginBottom: 12 }}>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ padding: 0, height: 'auto', fontSize: 12, color: 'var(--text-muted)' }}
                    onClick={() => setBeatOpen((v) => !v)}
                  >
                    {beatOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    写前细纲（仅指导写稿，审稿时不视为已发生事实）
                  </button>
                  {beatOpen && (
                    <textarea
                      className="textarea"
                      rows={3}
                      style={{ marginTop: 6, fontSize: 12 }}
                      placeholder="按节拍列出本章场景推进……"
                      value={chapter.beatSheet ?? ''}
                      onChange={(e) => updateChapterBeatSheet(book.id, chapter.chapterNumber, e.target.value)}
                    />
                  )}
                </div>
              )}

              {customSelOpen && selectedText && (
                <div className="card stack" style={{ padding: 10, marginBottom: 12, background: 'var(--bg-elevated)', gap: 8 }}>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    按意见改（已选 {selectedText.length} 字）：“{selectedText.slice(0, 48)}{selectedText.length > 48 ? '…' : ''}”
                  </div>
                  <div className="row" style={{ gap: 6 }}>
                    <input
                      className="input"
                      style={{ fontSize: 12, padding: '5px 8px' }}
                      placeholder="输入针对所选片段的修改指令（Enter 应用，Esc 取消）…"
                      value={customSelText}
                      onChange={(e) => setCustomSelText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && customSelText.trim() && !selBusy) {
                          e.preventDefault();
                          void applySelectionAction('custom', customSelText);
                        } else if (e.key === 'Escape') {
                          setCustomSelOpen(false);
                        }
                      }}
                      autoFocus
                    />
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={selBusy || !customSelText.trim()}
                      onClick={() => applySelectionAction('custom', customSelText)}
                    >
                      应用
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setCustomSelOpen(false)}
                    >
                      取消
                    </button>
                  </div>
                </div>
              )}

              {annInputOpen && selectedText && (
                <div className="card stack" style={{ padding: 12, marginBottom: 14, background: 'var(--bg-elevated)', gap: 8 }}>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    引用：“{selectedText.slice(0, 60)}{selectedText.length > 60 ? '…' : ''}”
                  </div>
                  <input
                    className="input"
                    placeholder="输入修改批注（Enter 保存，Esc 取消）…"
                    value={annComment}
                    onChange={(e) => setAnnComment(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && annComment.trim()) {
                        e.preventDefault();
                        addAnnotation(book.id, chapter.chapterNumber, selectedText, annComment);
                        setAnnComment('');
                        setAnnInputOpen(false);
                        setInspectorOpen(true);
                        if (assistantOpen) {
                          inspectorBeforeAssistantRef.current = true;
                          setAssistantOpen(false);
                        }
                        setInspectorTab('annotations');
                      } else if (e.key === 'Escape') {
                        setAnnInputOpen(false);
                      }
                    }}
                    autoFocus
                  />
                  <div className="row">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={!annComment.trim()}
                      onClick={() => {
                        addAnnotation(book.id, chapter.chapterNumber, selectedText, annComment);
                        setAnnComment('');
                        setAnnInputOpen(false);
                        setInspectorOpen(true);
                        if (assistantOpen) {
                          inspectorBeforeAssistantRef.current = true;
                          setAssistantOpen(false);
                        }
                        setInspectorTab('annotations');
                      }}
                    >
                      保存批注
                    </button>
                    <button type="button" className="btn btn-sm" onClick={() => setAnnInputOpen(false)}>取消</button>
                  </div>
                </div>
              )}

              <input
                className="chapter-title-input"
                value={chapter.title}
                readOnly={isReadOnly}
                onChange={(e) => updateChapterTitle(book.id, chapter.chapterNumber, e.target.value)}
                placeholder="章节标题"
              />

              <textarea
                ref={editorRef}
                className="prose-textarea"
                style={{ fontSize: settings.fontSize }}
                value={chapter.content}
                readOnly={isReadOnly}
                placeholder="在此落笔，或点击右上角“AI 起草”。选中文本可右键精修或添加批注，Tab 插入两字缩进（先按 Esc 再按 Tab 可移出焦点）。"
                onContextMenu={handleEditorContextMenu}
                onChange={(e) => updateChapterContent(book.id, chapter.chapterNumber, e.target.value)}
                onBlur={() => {
                  tabFocusModeRef.current = false;
                }}
                onSelect={(e) => {
                  const target = e.currentTarget;
                  setSelStart(target.selectionStart ?? 0);
                  setSelEnd(target.selectionEnd ?? 0);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    tabFocusModeRef.current = true;
                    return;
                  }
                  if (e.key === 'Tab' && !isReadOnly) {
                    if (tabFocusModeRef.current) {
                      tabFocusModeRef.current = false;
                      return; // 允许键盘焦点正常移出编辑区
                    }
                    e.preventDefault();
                    const el = e.currentTarget;
                    const start = el.selectionStart;
                    const end = el.selectionEnd;
                    const next = chapter.content.slice(0, start) + '　　' + chapter.content.slice(end);
                    updateChapterContent(book.id, chapter.chapterNumber, next);
                    window.requestAnimationFrame(() => {
                      el.selectionStart = el.selectionEnd = start + 2;
                    });
                    return;
                  }
                  tabFocusModeRef.current = false;
                }}
              />
            </div>
          )}
        </div>

        {!isDiffActive && selectedText.length > 0 && !customSelOpen && !annInputOpen && (
          <div className="selection-float-dock" role="toolbar" aria-label="选区快捷 AI 工具条">
            <div className="selection-float-bar">
              <span className="selection-float-count">
                {selBusy ? 'AI 处理中…' : `已选 ${selectedText.length} 字`}
              </span>
              <span className="selection-float-sep" />
              {!isReadOnly ? (
                <>
                  <button
                    type="button"
                    className="selection-float-btn"
                    disabled={selBusy}
                    onClick={() => void applySelectionAction('continue')}
                    title="衔接续写选中片段之后的内容"
                  >
                    <PenLine size={12} />
                    续写
                  </button>
                  <button
                    type="button"
                    className="selection-float-btn"
                    disabled={selBusy}
                    onClick={() => void applySelectionAction('polish')}
                    title="保留原意润色文笔"
                  >
                    <Sparkles size={12} />
                    润色
                  </button>
                  <button
                    type="button"
                    className="selection-float-btn"
                    disabled={selBusy}
                    onClick={() => void applySelectionAction('expand')}
                    title="丰富动作、感官与细节描写"
                  >
                    <Expand size={12} />
                    扩写
                  </button>
                  <button
                    type="button"
                    className="selection-float-btn"
                    disabled={selBusy}
                    onClick={() => void applySelectionAction('dialogue')}
                    title="改写为更具人物张力的对话"
                  >
                    <MessageSquareQuote size={12} />
                    对话化
                  </button>
                  <button
                    type="button"
                    className="selection-float-btn"
                    disabled={selBusy}
                    onClick={() => {
                      setCustomSelOpen(true);
                      setAnnInputOpen(false);
                    }}
                  >
                    <SlidersHorizontal size={12} />
                    按意见改
                  </button>
                  <button
                    type="button"
                    className="selection-float-btn is-accent"
                    disabled={selBusy}
                    onClick={() => {
                      setAnnInputOpen(true);
                      setCustomSelOpen(false);
                    }}
                  >
                    <MessageSquarePlus size={12} />
                    批注
                  </button>
                  <button
                    type="button"
                    className="selection-float-btn"
                    disabled={selBusy}
                    onClick={() => askAssistantWithSnippet(selectedText)}
                  >
                    <MessageSquare size={12} />
                    问助手
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="selection-float-btn"
                    onClick={() => void copyToClipboard(selectedText, '所选文字')}
                  >
                    <Copy size={12} />
                    复制
                  </button>
                  <button
                    type="button"
                    className="selection-float-btn is-accent"
                    onClick={() => askAssistantWithSnippet(selectedText)}
                  >
                    <MessageSquare size={12} />
                    问助手
                  </button>
                </>
              )}
              <button
                type="button"
                className="selection-float-close"
                title="关闭选区工具条"
                aria-label="关闭选区工具条"
                onClick={() => {
                  setSelStart(0);
                  setSelEnd(0);
                }}
              >
                <X size={12} />
              </button>
            </div>
          </div>
        )}
      </div>

      {showInspector && (
        <>
        <div
          className={`split-resizer ${draggingPane === 'inspector' ? 'is-dragging' : ''}`}
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整审稿栏宽度，双击重置"
          title="拖动调整审稿栏宽度（双击恢复默认）"
          onPointerDown={(e) => startPaneResize('inspector', e)}
          onDoubleClick={() => resetPaneWidth('inspector')}
        />
        <aside className="inspector-pane">
          <div className="tabs">
            {(() => {
              const openReviews = chapter.reviews.filter((r) => !r.resolved).length;
              return (
                <>
                  <button className={`tab-btn ${inspectorTab === 'review' ? 'active' : ''}`} onClick={() => setInspectorTab('review')}>
                    <Wand2 size={13} />
                    审稿{openReviews > 0 ? ` (${openReviews})` : ''}
                  </button>
                  <button className={`tab-btn ${inspectorTab === 'annotations' ? 'active' : ''}`} onClick={() => setInspectorTab('annotations')}>
                    <MessageSquarePlus size={13} />
                    批注{openAnnCount > 0 ? ` (${openAnnCount})` : ''}
                  </button>
                  <button className={`tab-btn ${inspectorTab === 'versions' ? 'active' : ''}`} onClick={() => setInspectorTab('versions')}>
                    <History size={13} />
                    版本{chapter.versions.length > 0 ? ` (${chapter.versions.length})` : ''}
                  </button>
                </>
              );
            })()}
          </div>

          <div className="inspector-scroll">
            {inspectorTab === 'review' && (
              <>
                {hasReviewDrift && !isReadOnly && (
                  <div style={{ fontSize: 11, color: 'var(--ochre)', background: 'var(--ochre-soft)', padding: '6px 8px', borderRadius: 6 }}>
                    检测到审后正文已改动（B ≠ A），修稿将自动过滤失效引文意见。
                  </div>
                )}

                <button
                  className="btn btn-sm"
                  style={{ width: '100%' }}
                  disabled={isReadOnly || !chapter.content.trim()}
                  onClick={() => startReviewGeneration(book.id, chapter.chapterNumber)}
                >
                  <Sparkles size={13} />
                  发起 AI 审稿
                </button>

                {!isReadOnly && chapter.content.trim() && (
                  antiAiTotalHits > 0 ? (
                    <div
                      className="stack"
                      style={{
                        gap: 6,
                        padding: '8px 10px',
                        borderRadius: 8,
                        background: 'var(--ochre-soft)',
                        fontSize: 11.5,
                      }}
                    >
                      <div className="row-between" style={{ gap: 6 }}>
                        <strong style={{ color: 'var(--ochre)' }}>
                          表达自检：发现 {antiAiTotalHits} 处常见 AI 味词句
                        </strong>
                        <button
                          type="button"
                          className="btn btn-sm"
                          style={{ height: 22, padding: '0 7px', fontSize: 11 }}
                          onClick={() => {
                            const list = antiAiSignals
                              .slice(0, 6)
                              .map((h) => `「${h.phrase}」(${h.count}次)`)
                              .join('、');
                            void startReviseGeneration(
                              book.id,
                              chapter.chapterNumber,
                              `请重点去除正文中高频的套话与解释性总结（本次扫描命中：${list}），改用具体动作、感官与克制留白呈现，保持情节事实与角色视角完全不变。`,
                            );
                          }}
                        >
                          <Wand2 size={11} />
                          一键去味
                        </button>
                      </div>
                      <div style={{ color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                        命中：{antiAiSignals.slice(0, 5).map((h) => `「${h.phrase}」×${h.count}`).join(' · ')}
                      </div>
                    </div>
                  ) : wordCount >= 120 ? (
                    <div style={{ fontSize: 11, color: 'var(--sage)', padding: '2px 2px' }}>
                      表达自检通过：未检出常见高频套话
                    </div>
                  ) : null
                )}

                {!isReadOnly && (
                  <div className="row">
                    <input
                      className="input"
                      style={{ padding: '5px 8px', fontSize: 12 }}
                      placeholder="补充作者意见（禁止跳过）…"
                      value={newReviewText}
                      onChange={(e) => setNewReviewText(e.target.value)}
                    />
                    <button
                      className="btn btn-sm"
                      disabled={!newReviewText.trim()}
                      onClick={() => {
                        addAuthorReview(book.id, chapter.chapterNumber, newReviewText, selectedText || undefined);
                        setNewReviewText('');
                      }}
                    >
                      添加
                    </button>
                  </div>
                )}

                {chapter.reviews
                  .filter((r) => r.previousChapterSource === undefined)
                  .map((r) => (
                  <div key={r.id} className="issue-card" style={{ opacity: r.resolved ? 0.68 : 1 }}>
                    <div className="row-between">
                      <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          disabled={isReadOnly || r.resolved}
                          checked={r.selected}
                          onChange={() => toggleReviewSelected(book.id, chapter.chapterNumber, r.id)}
                        />
                        <span className={`badge ${r.severity === 'high' ? 'badge-vermilion' : r.severity === 'medium' ? 'badge-ochre' : 'badge-neutral'}`}>
                          {r.category}
                        </span>
                      </label>
                      <button className="btn btn-ghost btn-icon btn-sm" style={{ width: 22, height: 22 }} onClick={() => deleteReview(book.id, chapter.chapterNumber, r.id)}>
                        <X size={12} />
                      </button>
                    </div>
                    <div style={{ fontSize: 12, lineHeight: 1.5 }}>{r.summary}</div>
                    {r.quote && (
                      <button className="issue-quote" onClick={() => locateQuote(r.quote!)}>
                        “{r.quote}”
                      </button>
                    )}
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>建议：{r.suggestion}</div>
                    {r.recheckStatus && (
                      <div className="row-between" style={{ marginTop: 2 }}>
                        <span className={`badge ${r.recheckStatus === 'fixed' ? 'badge-sage' : r.recheckStatus === 'unfixed' ? 'badge-vermilion' : 'badge-ochre'}`}>
                          自动复查：{r.recheckStatus === 'fixed' ? '已改好' : r.recheckStatus === 'unfixed' ? '没改好' : '说不准'}
                        </span>
                        {r.resolved && (
                          <button
                            className="btn btn-ghost btn-sm"
                            style={{ fontSize: 11, height: 20, padding: '0 4px' }}
                            onClick={() => reopenReviewIssue(book.id, chapter.chapterNumber, r.id)}
                          >
                            重开意见
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))}

                {(() => {
                  const prevIssues = chapter.reviews.filter((r) => r.previousChapterSource !== undefined);
                  if (!prevIssues.length) return null;
                  return (
                    <div className="card stack" style={{ padding: '8px 10px', gap: 6, background: 'var(--bg-elevated)' }}>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ padding: 0, height: 'auto', justifyContent: 'flex-start', fontSize: 11.5, color: 'var(--text-muted)' }}
                        onClick={() => setPrevChapterReviewsOpen((v) => !v)}
                      >
                        {prevChapterReviewsOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                        有 {prevIssues.length} 条意见引自上一章，已自动折叠（不计入本章修稿）
                      </button>
                      {prevChapterReviewsOpen &&
                        prevIssues.map((r) => (
                          <div key={r.id} style={{ fontSize: 11.5, color: 'var(--text-secondary)', borderTop: '1px solid var(--border-subtle)', paddingTop: 6 }}>
                            <div className="row-between">
                              <span className="badge badge-neutral">引自第 {r.previousChapterSource} 章</span>
                              <button className="btn btn-ghost btn-icon btn-sm" style={{ width: 20, height: 20 }} onClick={() => deleteReview(book.id, chapter.chapterNumber, r.id)}>
                                <X size={11} />
                              </button>
                            </div>
                            <div style={{ marginTop: 4 }}>{r.summary}</div>
                            {r.quote && <div style={{ color: 'var(--text-muted)', marginTop: 2 }}>“{r.quote}”</div>}
                          </div>
                        ))}
                    </div>
                  );
                })()}

                {!isReadOnly && (
                  <div className="stack" style={{ marginTop: 4, paddingTop: 10, borderTop: '1px solid var(--border-subtle)', gap: 8 }}>
                    <textarea className="textarea" rows={2} placeholder="整体修稿要求（可选）…" value={customReviseNote} onChange={(e) => setCustomReviseNote(e.target.value)} />
                    <button
                      className="btn btn-primary btn-sm"
                      disabled={selectedReviewCount === 0 && !customReviseNote.trim()}
                      onClick={() => {
                        startReviseGeneration(book.id, chapter.chapterNumber, customReviseNote);
                        setCustomReviseNote('');
                      }}
                    >
                      <Wand2 size={13} />
                      生成段落补丁 ({selectedReviewCount})
                    </button>
                  </div>
                )}
              </>
            )}

            {inspectorTab === 'annotations' && (
              <>
                {openAnnCount > 0 && !isReadOnly && (
                  <button className="btn btn-primary btn-sm" onClick={() => startAnnotateBatch(book.id, chapter.chapterNumber)}>
                    <Sparkles size={13} />
                    统一修改（{openAnnCount}）
                  </button>
                )}
                {chapter.annotations.map((a) => (
                  <div key={a.id} className="issue-card">
                    <div className="row-between">
                      <span className={`badge ${a.status === 'applied' ? 'badge-sage' : 'badge-ochre'}`}>
                        {a.status === 'applied' ? '已应用' : '待处理'}
                      </span>
                      <div className="row">
                        <button
                          className="btn btn-ghost btn-sm"
                          style={{ height: 22, fontSize: 11, padding: '0 5px' }}
                          onClick={() => regenerateAnnotationProposal(book.id, chapter.chapterNumber, a.id)}
                        >
                          <RefreshCw size={11} />
                          重生成
                        </button>
                        <button className="btn btn-ghost btn-icon btn-sm" style={{ width: 22, height: 22 }} onClick={() => deleteAnnotation(book.id, chapter.chapterNumber, a.id)}>
                          <X size={12} />
                        </button>
                      </div>
                    </div>
                    <button className="issue-quote" onClick={() => locateQuote(a.quote)}>
                      “{a.quote}”
                    </button>
                    <div style={{ fontSize: 12 }}>{a.comment}</div>
                    {a.proposedText && (
                      <div className="diff-add" style={{ fontSize: 11, marginTop: 2 }}>
                        {a.proposedText}
                      </div>
                    )}
                  </div>
                ))}
              </>
            )}

            {inspectorTab === 'versions' &&
              chapter.versions.map((v) => (
                <div key={v.id} className="issue-card">
                  <div className="row-between">
                    <strong style={{ fontSize: 12 }}>{v.label}</strong>
                    <span className="badge badge-neutral">{formatShortDate(v.createdAt)}</span>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {v.wordCount.toLocaleString()} 字 · {v.kind === 'replaced-final' ? '只读历史定稿' : v.kind === 'finalized' ? '当前定稿' : '历史稿件'}
                  </div>
                  <div className="row" style={{ flexWrap: 'wrap' }}>
                    <button
                      className="btn btn-sm"
                      onClick={() => {
                        setVersionPreviewMode('content');
                        setPreviewVersionId(v.id);
                      }}
                    >
                      预览
                    </button>
                    <button
                      className="btn btn-sm"
                      onClick={() => {
                        setVersionPreviewMode('diff');
                        setVersionDiffOnlyChanged(true);
                        setPreviewVersionId(v.id);
                      }}
                    >
                      <GitCompareArrows size={12} />
                      对比
                    </button>
                    <button className="btn btn-sm" onClick={() => restoreVersionAsDraft(book.id, chapter.chapterNumber, v.id)}>回退为草稿</button>
                  </div>
                </div>
              ))}
          </div>
        </aside>
        </>
      )}

      {finalizeConfirmOpen && (
        <div className="overlay-backdrop" onClick={() => setFinalizeConfirmOpen(false)}>
          <div className="modal-panel" style={{ width: 480 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">{chapter.status === 'reopened' ? '替换定稿影响清单' : '确认定稿'}</h3>
              <button className="btn btn-ghost btn-icon btn-sm" onClick={() => setFinalizeConfirmOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <div className="modal-body stack">
              <p style={{ margin: 0, fontSize: 13 }}>
                即将执行定稿流水线：知识库入库 → 生成摘要 → 更新角色状态 → 自动触发后续蓝图 state-check。
              </p>
              <label className="row" style={{ fontSize: 12, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={simulatePostFail}
                  onChange={(e) => setSimulatePostFail(e.target.checked)}
                />
                模拟“更新角色状态”步骤失败（演示正文已安全保存且可单项重试）
              </label>
            </div>
            <div className="modal-footer">
              <button className="btn" onClick={() => setFinalizeConfirmOpen(false)}>取消</button>
              <button
                className="btn btn-primary"
                onClick={() => {
                  finalizeChapter(book.id, chapter.chapterNumber, simulatePostFail);
                  setFinalizeConfirmOpen(false);
                }}
              >
                确认定稿
              </button>
            </div>
          </div>
        </div>
      )}

      {previewVersion && (
        <div className="overlay-backdrop" onClick={() => setPreviewVersionId(null)}>
          <div
            className="modal-panel"
            style={{ width: versionPreviewMode === 'diff' ? 780 : 660, maxWidth: '92vw' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                <h3 className="modal-title">{previewVersion.label}</h3>
                <div className="segmented-pill" role="group" aria-label="版本查看模式">
                  <button
                    type="button"
                    className={`segmented-pill-btn ${versionPreviewMode === 'content' ? 'active' : ''}`}
                    onClick={() => setVersionPreviewMode('content')}
                  >
                    全文预览
                  </button>
                  <button
                    type="button"
                    className={`segmented-pill-btn ${versionPreviewMode === 'diff' ? 'active' : ''}`}
                    onClick={() => setVersionPreviewMode('diff')}
                  >
                    与当前正文对比
                  </button>
                </div>
              </div>
              <button className="btn btn-ghost btn-icon btn-sm" onClick={() => setPreviewVersionId(null)}>
                <X size={16} />
              </button>
            </div>
            <div className="modal-body">
              {versionPreviewMode === 'content' ? (
                <div style={{ fontFamily: 'var(--font-serif)', whiteSpace: 'pre-wrap', lineHeight: 1.9, fontSize: 15 }}>
                  {previewVersion.content}
                </div>
              ) : (
                <div className="stack" style={{ gap: 12 }}>
                  <div className="row-between" style={{ flexWrap: 'wrap', gap: 8 }}>
                    <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                      <span className="badge badge-ochre">修改 {previewVersionDiffStats.changed} 段</span>
                      <span className="badge badge-sage">新增 {previewVersionDiffStats.added} 段</span>
                      <span className="badge badge-vermilion">删除 {previewVersionDiffStats.removed} 段</span>
                      <span className="badge badge-neutral">未变 {previewVersionDiffStats.same} 段</span>
                    </div>
                    <label className="row" style={{ fontSize: 12, cursor: 'pointer', color: 'var(--text-secondary)' }}>
                      <input
                        type="checkbox"
                        checked={versionDiffOnlyChanged}
                        onChange={(e) => setVersionDiffOnlyChanged(e.target.checked)}
                      />
                      仅看改动段落
                    </label>
                  </div>

                  {previewVersionDiffStats.changed +
                    previewVersionDiffStats.added +
                    previewVersionDiffStats.removed ===
                  0 ? (
                    <div className="empty-state" style={{ padding: '32px 16px' }}>
                      该历史版本与当前正文内容完全一致。
                    </div>
                  ) : (
                    previewVersionDiff
                      .map((block, idx) => ({ block, idx }))
                      .filter(({ block }) => !versionDiffOnlyChanged || block.kind !== 'same')
                      .map(({ block, idx }) =>
                        block.kind === 'same' ? (
                          <div
                            key={block.id}
                            style={{
                              padding: '6px 10px',
                              fontFamily: 'var(--font-serif)',
                              fontSize: 13.5,
                              lineHeight: 1.75,
                              color: 'var(--text-muted)',
                            }}
                          >
                            <span className="badge badge-neutral" style={{ fontSize: 10, marginRight: 6 }}>
                              P{idx + 1} 未变
                            </span>
                            {block.original}
                          </div>
                        ) : (
                          <div key={block.id} className="diff-block">
                            <div className="row-between" style={{ marginBottom: 6 }}>
                              <span
                                className={`badge ${
                                  block.kind === 'added'
                                    ? 'badge-sage'
                                    : block.kind === 'removed'
                                      ? 'badge-vermilion'
                                      : 'badge-ochre'
                                }`}
                              >
                                P{idx + 1} ·{' '}
                                {block.kind === 'added'
                                  ? '当前稿新增'
                                  : block.kind === 'removed'
                                    ? '当前稿已删'
                                    : '段落改动'}
                              </span>
                              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                                红：历史版本 · 绿：当前正文
                              </span>
                            </div>
                            {block.original && <div className="diff-del">{block.original}</div>}
                            {block.revised && <div className="diff-add">{block.revised}</div>}
                          </div>
                        ),
                      )
                  )}
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button className="btn" onClick={() => setPreviewVersionId(null)}>关闭</button>
              <button
                className="btn btn-primary"
                onClick={() => {
                  restoreVersionAsDraft(book.id, chapter.chapterNumber, previewVersion.id);
                  setPreviewVersionId(null);
                }}
              >
                回退此版本为草稿
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

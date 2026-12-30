import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BookMarked,
  BookOpen,
  FileText,
  GitBranch,
  Info,
  Layers,
  Maximize2,
  Moon,
  Network,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Users,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { WorkspaceStage } from '../types/novel';

interface CmdItem {
  id: string;
  label: string;
  hint: string;
  icon: React.ReactNode;
  run: () => void;
}

export function CommandPalette() {
  const {
    commandOpen,
    setCommandOpen,
    books,
    activeBookId,
    focusMode,
    openBook,
    closeBook,
    setStage,
    setActiveChapterNumber,
    toggleFocusMode,
    toggleTheme,
    setSettingsOpen,
    setRunDrawerOpen,
    setExportModalOpen,
  } = useAppStore();

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (commandOpen) {
      setQuery('');
      setActiveIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [commandOpen]);

  const activeBook = books.find((b) => b.id === activeBookId);

  const items = useMemo<CmdItem[]>(() => {
    const list: CmdItem[] = [];
    if (activeBook) {
      list.push({
        id: 'toggle-focus-mode',
        label: focusMode ? '退出专注写作模式' : '进入专注写作模式',
        hint: '⌘\\ · 沉浸版心',
        icon: <Maximize2 size={15} />,
        run: () => toggleFocusMode(),
      });
      const stages: Array<{ key: WorkspaceStage; label: string; icon: React.ReactNode }> = [
        { key: 'setup', label: '前往：作品设定 & 秘密边界', icon: <SlidersHorizontal size={15} /> },
        { key: 'architecture', label: '前往：故事架构', icon: <Layers size={15} /> },
        { key: 'characters', label: '前往：角色与时间线', icon: <Users size={15} /> },
        { key: 'threads', label: '前往：伏笔线索', icon: <GitBranch size={15} /> },
        { key: 'blueprints', label: '前往：章节蓝图', icon: <Sparkles size={15} /> },
        { key: 'plot-tree', label: '前往：只读剧情树', icon: <Network size={15} /> },
        { key: 'chapters', label: '前往：正文写作', icon: <FileText size={15} /> },
        { key: 'knowledge', label: '前往：知识库三书架', icon: <Search size={15} /> },
      ];
      stages.forEach((st) => {
        list.push({
          id: `stage-${st.key}`,
          label: st.label,
          hint: activeBook.title,
          icon: st.icon,
          run: () => setStage(st.key),
        });
      });
      activeBook.chapters.forEach((ch) => {
        list.push({
          id: `ch-${ch.id}`,
          label: `打开章节：第 ${ch.chapterNumber} 章 · ${ch.title}`,
          hint: ch.status === 'finalized' ? '定稿' : ch.status === 'reopened' ? '重开稿' : '草稿',
          icon: <FileText size={15} />,
          run: () => {
            setStage('chapters');
            setActiveChapterNumber(ch.chapterNumber);
          },
        });
      });
      activeBook.characters.forEach((c) => {
        list.push({
          id: `char-${c.id}`,
          label: `角色档案：${c.name}${c.aliases.length ? `（${c.aliases.join(' / ')}）` : ''}`,
          hint: c.role,
          icon: <Users size={15} />,
          run: () => setStage('characters'),
        });
      });
      activeBook.threads.forEach((th) => {
        list.push({
          id: `thread-${th.id}`,
          label: `伏笔/线索：${th.title}`,
          hint: th.status === 'resolved' ? '已回收' : `目标第 ${th.dueChapter} 章`,
          icon: <GitBranch size={15} />,
          run: () => setStage('threads'),
        });
      });
      activeBook.knowledge
        .filter((k) => k.materialRole === 'author-material')
        .forEach((doc) => {
          list.push({
            id: `kb-${doc.id}`,
            label: `知识库资料：${doc.title}`,
            hint: '创作资料道',
            icon: <BookMarked size={15} />,
            run: () => setStage('knowledge'),
          });
        });
      list.push(
        { id: 'open-export', label: '导出 / 便携归档', hint: activeBook.title, icon: <FileText size={15} />, run: () => setExportModalOpen(true) },
        { id: 'go-library', label: '返回书房', hint: '作品列表', icon: <BookOpen size={15} />, run: () => closeBook() },
      );
    } else {
      books.forEach((b) => {
        list.push({ id: `open-${b.id}`, label: `打开作品：《${b.title}》`, hint: b.setup.genre, icon: <BookOpen size={15} />, run: () => openBook(b.id) });
      });
    }

    list.push(
      { id: 'open-runs', label: '打开运行侧页', hint: '任务 / 诊断', icon: <Activity size={15} />, run: () => setRunDrawerOpen(true) },
      { id: 'open-settings', label: '打开设置', hint: '模型 / 分工 / 规则 / 代理', icon: <Settings size={15} />, run: () => setSettingsOpen(true) },
      { id: 'open-about', label: '关于砚台', hint: '项目简介 / 开源地址 / 协议', icon: <Info size={15} />, run: () => setSettingsOpen(true, 'about') },
      { id: 'toggle-theme', label: '切换浅色 / 深色主题', hint: '外观', icon: <Moon size={15} />, run: () => toggleTheme() },
    );

    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter((i) => i.label.toLowerCase().includes(q) || i.hint.toLowerCase().includes(q));
  }, [activeBook, books, closeBook, focusMode, openBook, query, setActiveChapterNumber, setExportModalOpen, setRunDrawerOpen, setSettingsOpen, setStage, toggleFocusMode, toggleTheme]);

  const clampedActiveIndex = items.length > 0 ? Math.min(activeIndex, items.length - 1) : 0;

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    const el = itemRefs.current[clampedActiveIndex];
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [clampedActiveIndex, commandOpen]);

  if (!commandOpen) return null;

  return (
    <div className="overlay-backdrop" onClick={() => setCommandOpen(false)} role="dialog" aria-modal="true">
      <div className="cmd-panel" onClick={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          className="cmd-input"
          placeholder="搜索页面、章节、角色、伏笔或资料（↑/↓ 选择，Enter 执行）…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setCommandOpen(false);
              return;
            }
            if (!items.length) return;
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActiveIndex((prev) => (prev + 1) % items.length);
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActiveIndex((prev) => (prev - 1 + items.length) % items.length);
            } else if (e.key === 'Home') {
              e.preventDefault();
              setActiveIndex(0);
            } else if (e.key === 'End') {
              e.preventDefault();
              setActiveIndex(items.length - 1);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              const chosen = items[clampedActiveIndex];
              if (chosen) {
                chosen.run();
                setCommandOpen(false);
              }
            }
          }}
        />
        <div className="cmd-list" role="listbox" aria-label="快捷跳转列表">
          {items.length ? (
            items.map((item, idx) => (
              <button
                key={item.id}
                ref={(el) => {
                  itemRefs.current[idx] = el;
                }}
                type="button"
                role="option"
                aria-selected={idx === clampedActiveIndex}
                className={`cmd-item ${idx === clampedActiveIndex ? 'is-active' : ''}`}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => {
                  item.run();
                  setCommandOpen(false);
                }}
              >
                <span className="row" style={{ minWidth: 0 }}>
                  <span style={{ color: 'var(--text-muted)', display: 'inline-flex' }}>{item.icon}</span>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.label}</span>
                </span>
                <span style={{ fontSize: 11, color: 'var(--text-muted)', flexShrink: 0 }}>{item.hint}</span>
              </button>
            ))
          ) : (
            <div className="empty-state">未找到匹配指令</div>
          )}
        </div>
      </div>
    </div>
  );
}

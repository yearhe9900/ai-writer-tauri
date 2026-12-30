import {
  Activity,
  ChevronLeft,
  Download,
  Lock,
  Maximize2,
  MessageSquare,
  Minimize2,
  Moon,
  Search,
  Settings,
  Sun,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { isTauriRuntime } from '../services/client';
import { useT } from '../i18n';

export function TopBar() {
  const {
    books,
    activeBookId,
    settings,
    runs,
    settingsOpen,
    focusMode,
    assistantOpen,
    assistantStreamingThreadKey,
    closeBook,
    toggleTheme,
    toggleFocusMode,
    toggleAssistant,
    setSettingsOpen,
    setRunDrawerOpen,
    setCommandOpen,
    setExportModalOpen,
    lockApp,
  } = useAppStore();
  const { t } = useT();

  const activeBook = books.find((b) => b.id === activeBookId);
  const runningCount = runs.filter((r) => r.status === 'running').length;
  const isDesktop = isTauriRuntime();

  return (
    <header className="topbar">
      <div className="topbar-left">
        {settingsOpen ? (
          <>
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => setSettingsOpen(false)}
              title={activeBook ? `返回《${activeBook.title}》` : t('backToLibrary')}
            >
              <ChevronLeft size={16} />
              {activeBook ? activeBook.title : t('backToLibrary')}
            </button>
            <span className="crumb-sep">/</span>
            <span className="book-crumb">{t('settings')}</span>
          </>
        ) : activeBook ? (
          <>
            <button className="btn btn-ghost btn-sm" onClick={closeBook} title={t('backToLibrary')}>
              <ChevronLeft size={16} />
              {t('backToLibrary')}
            </button>
            <span className="crumb-sep">/</span>
            <span className="brand-seal" style={{ width: 22, height: 22, fontSize: 12 }}>
              砚
            </span>
            <span className="book-crumb">{activeBook.title}</span>
          </>
        ) : (
          <div className="brand-mark">
            <span className="brand-seal">砚</span>
            <span>{t('brandName')}</span>
          </div>
        )}
        {!isDesktop && (
          <span className="mock-pill" title="前端先行阶段：本地 Mock 演示">
            {t('mockPill')}
          </span>
        )}
      </div>

      <div className="topbar-right">
        {activeBook && (
          <>
            <button
              className={`btn btn-sm ${focusMode ? 'btn-primary' : 'btn-ghost'}`}
              onClick={toggleFocusMode}
              title={focusMode ? '退出专注模式 (⌘\\)' : '专注写作模式 (⌘\\)'}
            >
              {focusMode ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
              <span>{focusMode ? '退出专注' : '专注'}</span>
            </button>
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => setExportModalOpen(true)}
              title={t('export')}
            >
              <Download size={14} />
              {t('export')}
            </button>
          </>
        )}

        <button className="btn btn-sm" onClick={() => setCommandOpen(true)} title="⌘K / Ctrl+K">
          <Search size={14} />
          <span>{t('quickJump')}</span>
          <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>⌘K</span>
        </button>

        <button
          className="btn btn-sm"
          onClick={() => setRunDrawerOpen(true, runningCount > 0 ? 'active' : 'history')}
          title={t('runs')}
        >
          <Activity size={14} />
          <span>{t('runs')}</span>
          {runningCount > 0 && (
            <span className="badge badge-accent" style={{ padding: '0 6px' }}>
              {runningCount}
            </span>
          )}
        </button>

        <button
          className="btn btn-ghost btn-icon btn-sm"
          onClick={toggleTheme}
          title={settings.theme === 'light' ? t('toggleThemeDark') : t('toggleThemeLight')}
        >
          {settings.theme === 'light' ? <Moon size={15} /> : <Sun size={15} />}
        </button>

        <button
          className="btn btn-ghost btn-icon btn-sm"
          onClick={lockApp}
          title={t('lockNow')}
        >
          <Lock size={15} />
        </button>

        <button
          className={`btn btn-icon btn-sm ${settingsOpen ? 'btn-primary' : 'btn-ghost'}`}
          onClick={() => setSettingsOpen(!settingsOpen)}
          title={`${t('settings')} (⌘,)`}
        >
          <Settings size={15} />
        </button>

        <button
          className={`btn btn-sm ${assistantOpen ? 'btn-primary' : ''}`}
          onClick={toggleAssistant}
          title={`${t('assistant')} (⌘⇧L)`}
        >
          <MessageSquare size={14} />
          <span>{t('assistant')}</span>
          {assistantStreamingThreadKey && <span className="assistant-live-dot" />}
        </button>
      </div>
    </header>
  );
}

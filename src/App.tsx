import { useEffect } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  BookMarked,
  FileText,
  GitBranch,
  Layers,
  Network,
  SlidersHorizontal,
  Sparkles,
  Users,
} from 'lucide-react';
import { useAppStore } from './store/useAppStore';
import { isTauriRuntime } from './services/client';
import { I18nKey, useT } from './i18n';
import { WorkspaceStage } from './types/novel';
import { TopBar } from './components/TopBar';
import { AssistantSidebar } from './components/AssistantSidebar';
import { ConfirmDialog } from './components/ConfirmDialog';
import { ContextMenuHost } from './components/ContextMenu';
import { ToastHost } from './components/ToastHost';
import { CommandPalette } from './components/CommandPalette';
import { RunDrawer } from './components/RunDrawer';
import { SettingsModal } from './components/SettingsModal';
import { TrashDrawer } from './components/TrashDrawer';
import { BlueprintRippleDialog } from './components/BlueprintRippleDialog';
import { BatchDraftModal } from './components/BatchDraftModal';
import { ExportModal } from './components/ExportModal';
import { CoverDesignerModal } from './components/CoverDesignerModal';
import { LibraryView } from './views/LibraryView';
import { LockView } from './views/LockView';
import { SetupView } from './views/SetupView';
import { ArchitectureView } from './views/ArchitectureView';
import { CharactersView } from './views/CharactersView';
import { ThreadsView } from './views/ThreadsView';
import { BlueprintsView } from './views/BlueprintsView';
import { PlotTreeView } from './views/PlotTreeView';
import { ChaptersView } from './views/ChaptersView';
import { KnowledgeView } from './views/KnowledgeView';

const NAV_ITEMS: Array<{
  key: WorkspaceStage;
  group: 'plan' | 'write';
  labelKey: I18nKey;
  icon: React.ReactNode;
}> = [
  { key: 'setup', group: 'plan', labelKey: 'navSetup', icon: <SlidersHorizontal size={15} /> },
  { key: 'architecture', group: 'plan', labelKey: 'navArchitecture', icon: <Layers size={15} /> },
  { key: 'characters', group: 'plan', labelKey: 'navCharacters', icon: <Users size={15} /> },
  { key: 'threads', group: 'plan', labelKey: 'navThreads', icon: <GitBranch size={15} /> },
  { key: 'blueprints', group: 'write', labelKey: 'navBlueprints', icon: <Sparkles size={15} /> },
  { key: 'plot-tree', group: 'write', labelKey: 'navPlotTree', icon: <Network size={15} /> },
  { key: 'chapters', group: 'write', labelKey: 'navChapters', icon: <FileText size={15} /> },
  { key: 'knowledge', group: 'write', labelKey: 'navKnowledge', icon: <BookMarked size={15} /> },
];

export default function App() {
  const {
    isLocked,
    books,
    activeBookId,
    activeStage,
    focusMode,
    setStage,
    settings,
    settingsOpen,
    setSettingsOpen,
    setCommandOpen,
    toggleAssistant,
    toggleFocusMode,
    bootstrapDesktop,
  } = useAppStore();
  const { t } = useT();

  useEffect(() => {
    if (isTauriRuntime()) {
      void bootstrapDesktop();
    }
  }, [bootstrapDesktop]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', settings.theme);
  }, [settings.theme]);

  useEffect(() => {
    document.documentElement.setAttribute('lang', settings.locale);
    const appTitle = settings.locale === 'zh-CN' ? '砚台' : 'Inkwell Studio';
    document.title = appTitle;
    if (isTauriRuntime()) {
      void getCurrentWindow().setTitle(appTitle).catch(() => {});
    }
  }, [settings.locale]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen(true);
      } else if ((e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault();
        setSettingsOpen(!useAppStore.getState().settingsOpen);
      } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        toggleAssistant();
      } else if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
        if (useAppStore.getState().activeBookId && !useAppStore.getState().settingsOpen) {
          e.preventDefault();
          toggleFocusMode();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setCommandOpen, setSettingsOpen, toggleAssistant, toggleFocusMode]);

  const activeBook = books.find((b) => b.id === activeBookId) ?? null;

  const getCount = (key: WorkspaceStage): string | null => {
    if (!activeBook) return null;
    if (key === 'characters') {
      const pending = activeBook.characterProposals.filter((p) => p.status === 'pending').length;
      if (pending > 0) return `+${pending}`;
      return activeBook.characters.length > 0 ? String(activeBook.characters.length) : null;
    }
    if (key === 'threads') {
      const openCount = activeBook.threads.filter((t) => t.status !== 'resolved').length;
      return openCount > 0 ? String(openCount) : null;
    }
    if (key === 'blueprints') {
      return activeBook.blueprints.length > 0 ? String(activeBook.blueprints.length) : null;
    }
    if (key === 'chapters') {
      return activeBook.chapters.length > 0 ? String(activeBook.chapters.length) : null;
    }
    if (key === 'knowledge') {
      return activeBook.knowledge.length > 0 ? String(activeBook.knowledge.length) : null;
    }
    if (key === 'architecture') {
      const pending = activeBook.architecture.suggestions.filter((s) => s.status === 'pending').length;
      return pending > 0 ? `+${pending}` : null;
    }
    return null;
  };

  if (settings.appLock.enabled && isLocked) {
    return (
      <>
        <LockView />
        <ToastHost />
      </>
    );
  }

  return (
    <div className="app-shell">
      <TopBar />

      <div className="app-body">
        <div className="app-main">
          {settingsOpen && <SettingsModal />}
          <div
            style={{
              display: settingsOpen ? 'none' : 'flex',
              flex: 1,
              minWidth: 0,
              minHeight: 0,
              overflow: 'hidden',
            }}
          >
            {activeBook ? (
              <div className={`workspace-layout ${focusMode ? 'is-focus-mode' : ''}`}>
                {!focusMode && (
                  <nav className="stage-rail" aria-label="创作流程">
                    <div className="rail-section-label">{t('groupPlan')}</div>
                    {NAV_ITEMS.filter((i) => i.group === 'plan').map((item) => {
                      const count = getCount(item.key);
                      return (
                        <button
                          key={item.key}
                          className={`rail-item ${activeStage === item.key ? 'active' : ''}`}
                          onClick={() => setStage(item.key)}
                        >
                          <span className="rail-item-left">
                            {item.icon}
                            <span>{t(item.labelKey)}</span>
                          </span>
                          {count && <span className="rail-count">{count}</span>}
                        </button>
                      );
                    })}

                    <div className="rail-section-label" style={{ marginTop: 10 }}>
                      {t('groupWrite')}
                    </div>
                    {NAV_ITEMS.filter((i) => i.group === 'write').map((item) => {
                      const count = getCount(item.key);
                      return (
                        <button
                          key={item.key}
                          className={`rail-item ${activeStage === item.key ? 'active' : ''}`}
                          onClick={() => setStage(item.key)}
                        >
                          <span className="rail-item-left">
                            {item.icon}
                            <span>{t(item.labelKey)}</span>
                          </span>
                          {count && <span className="rail-count">{count}</span>}
                        </button>
                      );
                    })}
                  </nav>
                )}

                <main className="workspace-content">
                  {activeStage === 'setup' && <SetupView book={activeBook} />}
                  {activeStage === 'architecture' && <ArchitectureView book={activeBook} />}
                  {activeStage === 'characters' && <CharactersView book={activeBook} />}
                  {activeStage === 'threads' && <ThreadsView book={activeBook} />}
                  {activeStage === 'blueprints' && <BlueprintsView book={activeBook} />}
                  {activeStage === 'plot-tree' && <PlotTreeView book={activeBook} />}
                  {activeStage === 'chapters' && <ChaptersView book={activeBook} />}
                  {activeStage === 'knowledge' && <KnowledgeView book={activeBook} />}
                </main>

                <TrashDrawer book={activeBook} />
                <BlueprintRippleDialog book={activeBook} />
                <BatchDraftModal book={activeBook} />
                <ExportModal book={activeBook} />
              </div>
            ) : (
              <LibraryView />
            )}
          </div>
        </div>

        <AssistantSidebar />
      </div>

      <CoverDesignerModal />
      <RunDrawer />
      <CommandPalette />
      <ConfirmDialog />
      <ContextMenuHost />
      <ToastHost />
    </div>
  );
}

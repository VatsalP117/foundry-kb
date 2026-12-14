import { useEffect } from 'react';
import { AskDrawer } from './components/AskDrawer';
import { IngestModal } from './components/IngestModal';
import { SearchPalette } from './components/SearchPalette';
import { Sidebar } from './components/Sidebar';
import { SourceViewer } from './components/SourceViewer';
import { Titlebar } from './components/Titlebar';
import { api } from './lib/api';
import { markMilestone } from './lib/milestones';
import { useApp } from './store/app';
import { DigestView } from './views/DigestView';
import { GraphView } from './views/GraphView';
import { LibraryView } from './views/LibraryView';
import { TodayView } from './views/TodayView';
import { QuestionsView } from './views/QuestionsView';
import { RecallView } from './views/RecallView';
import { RadarView } from './views/RadarView';
import { SettingsView } from './views/SettingsView';
import { WikiView } from './views/WikiView';

const INGESTIBLE = /\.(x?html?|md|markdown|txt)$/i;

export function App() {
  const theme = useApp((s) => s.theme);
  const view = useApp((s) => s.view);
  const searchOpen = useApp((s) => s.searchOpen);
  const ingestOpen = useApp((s) => s.ingestOpen);
  const viewingSourceId = useApp((s) => s.viewingSourceId);
  const loadError = useApp((s) => s.loadError);
  const askOpen = useApp((s) => s.askOpen);

  useEffect(() => {
    const { refresh, pushActivity } = useApp.getState();
    void refresh();
    // Coalesce bursts of watcher events (an ingest touches several files).
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = (): void => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void useApp.getState().refresh(), 150);
    };
    const offVault = api.onVaultChanged(scheduleRefresh);
    const offActivity = api.onActivity(pushActivity);
    // Global "save clipboard" shortcut / menu-bar item (works while another app is focused).
    const offCapture = api.onCapture(({ text }) => {
      const s = useApp.getState();
      s.setAskOpen(false);
      s.openIngest(null, text || null);
      markMilestone('captured');
    });
    const offNavigate = api.onNavigate((target) => useApp.getState().setView(target));
    void api.update.state().then((update) => useApp.setState({ update }));
    const offUpdate = api.update.onState((update) => useApp.setState({ update }));
    return () => {
      offVault();
      offActivity();
      offCapture();
      offNavigate();
      offUpdate();
      if (timer) clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        const s = useApp.getState();
        s.setSearchOpen(!s.searchOpen);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        const s = useApp.getState();
        s.setAskOpen(!s.askOpen);
      } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        useApp.getState().openIngest();
      } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && ['1', '2', '3'].includes(e.key)) {
        e.preventDefault();
        useApp.getState().setView(e.key === '1' ? 'today' : e.key === '2' ? 'recall' : 'library');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Drop an article file — or a link dragged from the browser — anywhere on the window → Save.
  const onDragOver = (e: React.DragEvent): void => e.preventDefault();
  const onDrop = (e: React.DragEvent): void => {
    e.preventDefault();
    const file = e.dataTransfer.files[0];
    if (file) {
      const p = api.pathForFile(file);
      if (INGESTIBLE.test(p)) useApp.getState().openIngest(p);
      return;
    }
    const text = (e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain')).trim();
    if (text) useApp.getState().openIngest(null, text);
  };

  return (
    <div className="kb-shell h-full flex flex-col" data-testid="app-shell" data-theme={theme} onDragOver={onDragOver} onDrop={onDrop}>
      <Titlebar />
      <div className="flex flex-1 min-h-0">
        <Sidebar />
        <main className="flex-1 min-w-0 overflow-y-auto kb-scroll kb-dot-bg p-4 sm:p-6">
          {loadError && (
            <div className="kb-accent-card rounded-lg p-3 mb-4 kb-mono text-xs" style={{ color: 'var(--kb-accent)' }}>
              Could not load the vault index: {loadError}
            </div>
          )}
          {view === 'today' && <TodayView />}
          {view === 'library' && <LibraryView />}
          {view === 'radar' && <RadarView />}
          {view === 'wiki' && <WikiView />}
          {view === 'graph' && <GraphView />}
          {view === 'recall' && <RecallView />}
          {view === 'questions' && <QuestionsView />}
          {view === 'digests' && <DigestView />}
          {view === 'settings' && <SettingsView />}
        </main>
      </div>
      {askOpen && <AskDrawer />}
      {searchOpen && <SearchPalette />}
      {ingestOpen && <IngestModal />}
      {viewingSourceId && <SourceViewer sourceId={viewingSourceId} />}
    </div>
  );
}

import { create } from 'zustand';
import type { ActivityRow, AppInfo, ConceptSummary, QuestionSummary, RadarStats } from '../../../shared/api';
import { api } from '../lib/api';

export type ViewId = 'radar' | 'wiki' | 'graph' | 'recall' | 'questions' | 'digests' | 'settings';
export type Theme = 'dark' | 'light';
export type SortMode = 'decay' | 'sources';

const THEME_KEY = 'foundry.theme';

interface AppState {
  theme: Theme;
  view: ViewId;
  domainFilter: string;
  sortMode: SortMode;
  selectedConceptId: string | null;
  wikiTab: 'compiled' | 'raw';
  /** Bumped on every vault change so detail views refetch. */
  revision: number;

  concepts: ConceptSummary[];
  radar: RadarStats | null;
  info: AppInfo | null;
  activity: ActivityRow[];
  questions: QuestionSummary[];
  loadError: string | null;

  searchOpen: boolean;
  ingestOpen: boolean;
  /** File path handed to the ingest modal by a window-level drop. */
  ingestPrefillPath: string | null;
  /** Source shown in the standalone source viewer (from ⌘K). */
  viewingSourceId: string | null;

  /** Explicit drill queue ("Drill This Concept"); null = today's due queue. */
  recallDrillIds: string[] | null;
  askOpen: boolean;
  /** Digest shown in the reader (null = latest). */
  digestId: string | null;
  graphDomain: string;
  graphSelectedId: string | null;

  setTheme(theme: Theme): void;
  startDrill(drillIds: string[] | null): void;
  setAskOpen(open: boolean): void;
  openDigest(id: string | null): void;
  setGraphDomain(domain: string): void;
  setGraphSelected(id: string | null): void;
  setView(view: ViewId): void;
  setDomainFilter(domain: string): void;
  setSortMode(mode: SortMode): void;
  openConcept(id: string, tab?: 'compiled' | 'raw'): void;
  setWikiTab(tab: 'compiled' | 'raw'): void;
  setSearchOpen(open: boolean): void;
  openIngest(prefillPath?: string | null): void;
  closeIngest(): void;
  viewSource(id: string | null): void;
  refresh(): Promise<void>;
  pushActivity(rows: ActivityRow[]): void;
}

function initialTheme(): Theme {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === 'dark' || saved === 'light') return saved;
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

export const useApp = create<AppState>((set, get) => ({
  theme: initialTheme(),
  view: 'radar',
  domainFilter: 'ALL',
  sortMode: 'decay',
  selectedConceptId: null,
  wikiTab: 'compiled',
  revision: 0,

  concepts: [],
  radar: null,
  info: null,
  activity: [],
  questions: [],
  loadError: null,

  searchOpen: false,
  ingestOpen: false,
  ingestPrefillPath: null,
  viewingSourceId: null,

  recallDrillIds: null,
  askOpen: false,
  digestId: null,
  graphDomain: 'ALL',
  graphSelectedId: null,

  setAskOpen(askOpen) {
    set({ askOpen, ...(askOpen ? { searchOpen: false } : {}) });
  },
  openDigest(digestId) {
    set({ digestId, view: 'digests' });
  },
  startDrill(recallDrillIds) {
    set({ recallDrillIds, view: 'recall' });
  },
  setGraphDomain(graphDomain) {
    set({ graphDomain });
  },
  setGraphSelected(graphSelectedId) {
    set({ graphSelectedId });
  },

  setTheme(theme) {
    localStorage.setItem(THEME_KEY, theme);
    set({ theme });
  },
  setView(view) {
    // Nav clicks on 04 always open today's due queue.
    set(view === 'recall' ? { view, recallDrillIds: null } : { view });
  },
  setDomainFilter(domain) {
    set({ domainFilter: domain, view: 'radar' });
  },
  setSortMode(sortMode) {
    set({ sortMode });
  },
  openConcept(id, tab = 'compiled') {
    set({ selectedConceptId: id, view: 'wiki', wikiTab: tab, searchOpen: false, ingestOpen: false, ingestPrefillPath: null, viewingSourceId: null, askOpen: false });
  },
  setWikiTab(wikiTab) {
    set({ wikiTab });
  },
  setSearchOpen(searchOpen) {
    set({ searchOpen });
  },
  openIngest(prefillPath = null) {
    set({ ingestOpen: true, ingestPrefillPath: prefillPath, searchOpen: false });
  },
  closeIngest() {
    set({ ingestOpen: false, ingestPrefillPath: null });
  },
  viewSource(viewingSourceId) {
    set({ viewingSourceId, searchOpen: false });
  },

  async refresh() {
    try {
      const [concepts, radar, info, activity, questions] = await Promise.all([
        api.concepts.list(),
        api.radar(),
        api.appInfo(),
        api.activity.list(12),
        api.questions.list()
      ]);
      const selected = get().selectedConceptId;
      set((s) => ({
        concepts,
        radar,
        info,
        activity,
        questions,
        loadError: null,
        revision: s.revision + 1,
        selectedConceptId: selected && concepts.some((c) => c.id === selected) ? selected : (concepts[0]?.id ?? null)
      }));
    } catch (err) {
      set({ loadError: (err as Error).message });
    }
  },

  pushActivity(rows) {
    set((s) => {
      const seen = new Set(s.activity.map((a) => a.id));
      const merged = [...rows.filter((r) => !seen.has(r.id)), ...s.activity].sort((a, b) => b.id - a.id);
      return { activity: merged.slice(0, 12) };
    });
  }
}));

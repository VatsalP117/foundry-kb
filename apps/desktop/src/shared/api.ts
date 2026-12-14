/**
 * Typed IPC contract between the Electron main process and the renderer.
 * The preload script exposes `window.foundry: FoundryApi` via contextBridge.
 */
import type {
  ActivityRow,
  AskCitation,
  AskContextConcept,
  AskTurn,
  ConnectionTestResult,
  Digest,
  DigestSummary,
  PresetDefaults,
  ProviderPreset,
  ProviderProfile,
  ConceptGraph,
  FeynmanGrade,
  GraphEdge,
  GraphNode,
  RecallCard,
  RecallRating,
  ConceptDetail,
  ConceptKind,
  ConceptSummary,
  GitStatusSummary,
  Maturity,
  IngestStep,
  IngestTraceEvent,
  QuestionSummary,
  RadarStats,
  ReviewPulse,
  SampleStatus,
  SavedSource,
  SearchHit,
  SearchResponse,
  SourceType
} from '@foundry/core';

export type {
  ActivityRow,
  AskCitation,
  AskContextConcept,
  AskTurn,
  ConnectionTestResult,
  Digest,
  DigestSummary,
  PresetDefaults,
  ProviderPreset,
  ProviderProfile,
  ConceptGraph,
  FeynmanGrade,
  GraphEdge,
  GraphNode,
  RecallCard,
  RecallRating,
  ConceptDetail,
  ConceptKind,
  ConceptSummary,
  GitStatusSummary,
  Maturity,
  IngestStep,
  IngestTraceEvent,
  QuestionSummary,
  RadarStats,
  ReviewPulse,
  SampleStatus,
  SavedSource,
  SearchHit,
  SearchResponse,
  SourceType
};

export const IPC = {
  appInfo: 'app:info',
  conceptsList: 'concepts:list',
  conceptsGet: 'concepts:get',
  conceptsUpdateDelta: 'concepts:update-delta',
  sourceRaw: 'sources:raw',
  sourcesList: 'sources:list',
  reviewPulse: 'review:pulse',
  prefsGet: 'prefs:get',
  prefsSet: 'prefs:set',
  samplesClear: 'samples:clear',
  updateGetState: 'update:get-state',
  updateCheck: 'update:check',
  updateDownload: 'update:download',
  updateInstall: 'update:install',
  updateSetAuto: 'update:set-auto',
  search: 'search:query',
  radar: 'radar:stats',
  questionsList: 'questions:list',
  activityList: 'activity:list',
  ingestRun: 'ingest:run',
  ingestPickFile: 'ingest:pick-file',
  revealInFinder: 'system:reveal',
  graph: 'graph:get',
  recallQueue: 'recall:queue',
  recallCard: 'recall:card',
  recallGrade: 'recall:grade',
  recallReview: 'recall:review',
  questionsCreate: 'questions:create',
  questionsResynthesize: 'questions:resynthesize',
  questionsSetStatus: 'questions:set-status',
  askRun: 'ask:run',
  askSaveTakeaway: 'ask:save-takeaway',
  digestsList: 'digests:list',
  digestsGet: 'digests:get',
  digestsGenerate: 'digests:generate',
  settingsGet: 'settings:get',
  settingsSaveProfile: 'settings:save-profile',
  settingsDeleteProfile: 'settings:delete-profile',
  settingsSetActive: 'settings:set-active',
  settingsFetchModels: 'settings:fetch-models',
  settingsTest: 'settings:test',
  settingsChooseVault: 'settings:choose-vault',
  settingsRebuildIndex: 'settings:rebuild-index',
  clipboardWrite: 'clipboard:write',
  // main → renderer events
  evVaultChanged: 'vault:changed',
  evActivity: 'activity:new',
  evIngestTrace: 'ingest:trace',
  evRecallToken: 'recall:token',
  evAskToken: 'ask:token',
  /** Global "save clipboard" shortcut / tray item → renderer opens Save prefilled. */
  evCapture: 'capture:clipboard',
  /** Notification / tray click → renderer switches view. */
  evNavigate: 'app:navigate',
  /** Updater state changes. */
  evUpdate: 'update:state'
} as const;

export interface AgentConnection {
  agent: string;
  lastSeen: string;
  calls7d: number;
}

export interface AppInfo {
  version: string;
  platform: NodeJS.Platform;
  vaultPath: string;
  /** Vault path with $HOME shortened to ~ */
  vaultDisplay: string;
  git: GitStatusSummary;
  llm: { chat: string | null; embedding: string | null; source: 'env' | 'settings' | 'none' };
  agents: AgentConnection[];
  /** MCP calls in the last 7 days. */
  mcpCalls7d: number;
  /** True when an MCP call was logged in the last 15 minutes. */
  mcpLive: boolean;
  indexErrors: Array<{ file_path: string; message: string }>;
  /** Sample topics a fresh vault starts with that are still present. */
  samples: SampleStatus;
}

export interface UpdateDeltaResult {
  changed: boolean;
  commit: string | null;
  updatedAt: string;
}

export interface RawSourceResult {
  sourceId: string;
  title: string;
  sourceType: SourceType;
  originUrl: string | null;
  /** Raw archived HTML (unsanitized — the renderer sanitizes before display). */
  html: string | null;
  /** Clean extracted Markdown (always available). */
  markdown: string;
  capturedAt: string;
}

export type IngestMode = 'file' | 'url' | 'text';

export interface IngestUiRequest {
  runId: string;
  mode: IngestMode;
  filePath?: string;
  url?: string;
  text?: string;
  title?: string;
  /** "What surprised you?" */
  userTake?: string;
  /** Chat transcript vs. plain note for text mode. */
  textKind?: 'text' | 'chat';
  dryRun?: boolean;
}

export interface IngestUiResult {
  ok: boolean;
  error?: string;
  status?: 'ingested' | 'captured' | 'preview';
  sourceId?: string;
  title?: string;
  created?: string[];
  merged?: string[];
  questionsLinked?: string[];
  drillsAdded?: string[];
  files?: string[];
  commit?: string | null;
  warnings?: string[];
  previews?: Record<string, string>;
  /** Display titles for every concept id in created / merged. */
  conceptTitles?: Record<string, string>;
  /** When the first new review card comes due (ISO). */
  firstReviewAt?: string | null;
}

export interface VaultChangedEvent {
  path?: string;
  entityType?: string;
  entityId?: string;
  reason: 'watcher' | 'ingest' | 'edit' | 'mcp';
}

/** App-level (per machine, not per vault) habit preferences, stored in userData/settings.json. */
export interface AppPrefs {
  /** Daily "cards are ready" notification + Dock badge. */
  reminderEnabled: boolean;
  /** Local hour (0–23) after which the daily reminder may fire. */
  reminderHour: number;
  /** Global accelerator that saves the clipboard to the vault. */
  captureShortcut: string;
  /** Whether the shortcut was registered with the OS (false = taken by another app). */
  captureShortcutActive?: boolean;
}

export interface ClearSamplesUiResult {
  ok: boolean;
  error?: string;
  removed?: number;
  /** Sample topics kept because they hold the person's own saves or notes. */
  kept?: number;
  commit?: string | null;
}

export type UpdateStatus = 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'verifying' | 'ready' | 'error';

/** In-app updater (GitHub Releases → download → verify → swap bundle on restart). */
export interface UpdateState {
  status: UpdateStatus;
  currentVersion: string;
  /** Check a few times a day and download new versions in the background. */
  autoUpdate: boolean;
  /** False when this copy can't replace itself (dev build, not in a writable folder, …). */
  canInstall: boolean;
  /** Why it can't, in plain words. */
  blocker: string | null;
  lastCheckedAt: string | null;
  latestVersion?: string;
  notes?: string;
  releaseUrl?: string;
  publishedAt?: string | null;
  downloadSize?: number | null;
  /** 0–100 while downloading. */
  progress?: number;
  error?: string;
}

export interface CaptureMessage {
  text: string;
}

export type NavigateTarget = 'today' | 'recall' | 'library';

export interface IngestTraceMessage {
  runId: string;
  event: IngestTraceEvent;
}

export type Unsubscribe = () => void;

export interface RecallGradeResult {
  ok: boolean;
  error?: string;
  grade?: FeynmanGrade;
}

export interface RecallTokenMessage {
  runId: string;
  text: string;
}

export interface RecallReviewResult {
  drillId: string;
  conceptId: string;
  rating: RecallRating;
  intervalBefore: number;
  intervalAfter: number;
  stabilityBefore: number;
  stabilityAfter: number;
  nextDue: string;
  commit: string | null;
}

export interface QuestionActionResult {
  ok: boolean;
  error?: string;
  id?: string;
  confidence?: number;
  previousConfidence?: number;
  added?: string[];
}

export interface AskRunResult {
  ok: boolean;
  error?: string;
  answer?: string;
  concepts?: AskContextConcept[];
  citations?: AskCitation[];
  mode?: 'hybrid' | 'bm25' | 'vector';
}

export interface SaveTakeawayUiResult {
  ok: boolean;
  error?: string;
  sourceId?: string;
  commit?: string | null;
}

export interface DigestGenerateResult {
  ok: boolean;
  error?: string;
  id?: string;
  replaced?: boolean;
}

/** Editable fields of a provider profile (id absent = new profile). */
export interface ProfileDraft {
  id?: string;
  name: string;
  preset: ProviderPreset;
  baseURL: string;
  chatModel: string;
  embeddingModel: string;
  headers: Record<string, string>;
  cliPath?: string;
}

export interface McpSetup {
  command: string;
  args: string[];
  env: Record<string, string>;
  /** Claude Desktop / Antigravity `mcpServers` JSON. */
  json: string;
  /** One-line `claude mcp add …` command. */
  claudeCode: string;
  packaged: boolean;
}

export interface SettingsInfo {
  vaultPath: string;
  vaultDisplay: string;
  vaultFromEnv: boolean;
  git: GitStatusSummary;
  providers: ProviderProfile[];
  activeChatProfileId: string | null;
  activeEmbeddingProfileId: string | null;
  /** Set when FOUNDRY_LLM_* environment variables override the saved profiles. */
  envOverride: string | null;
  secrets: { available: boolean; backend: string };
  presets: Record<ProviderPreset, PresetDefaults>;
  mcp: McpSetup;
}

export interface RebuildIndexUiResult {
  ok: boolean;
  error?: string;
  indexed?: number;
  errors?: Array<{ path: string; message: string }>;
  orphanEmbeddingsRemoved?: number;
  embedded?: number | null;
  embedError?: string;
  durationMs?: number;
}

export interface ProfileActionResult {
  ok: boolean;
  error?: string;
  profile?: ProviderProfile;
}

export interface FetchModelsResult {
  ok: boolean;
  error?: string;
  models?: string[];
}

export type TestConnectionUiResult = ConnectionTestResult & { embeddingDims?: number };

export interface FoundryApi {
  platform: NodeJS.Platform;
  appInfo(): Promise<AppInfo>;
  concepts: {
    list(): Promise<ConceptSummary[]>;
    get(id: string): Promise<ConceptDetail | null>;
    updateDelta(id: string, delta: string): Promise<UpdateDeltaResult>;
  };
  sources: {
    raw(sourceId: string): Promise<RawSourceResult | null>;
    list(limit?: number): Promise<SavedSource[]>;
  };
  reviewPulse(): Promise<ReviewPulse>;
  clearSamples(): Promise<ClearSamplesUiResult>;
  update: {
    state(): Promise<UpdateState>;
    check(): Promise<UpdateState>;
    download(): Promise<UpdateState>;
    install(): Promise<{ ok: boolean; error?: string }>;
    setAuto(enabled: boolean): Promise<UpdateState>;
    onState(listener: (state: UpdateState) => void): Unsubscribe;
  };
  prefs: {
    get(): Promise<AppPrefs>;
    set(patch: Partial<Omit<AppPrefs, 'captureShortcutActive'>>): Promise<AppPrefs>;
  };
  onCapture(listener: (message: CaptureMessage) => void): Unsubscribe;
  onNavigate(listener: (target: NavigateTarget) => void): Unsubscribe;
  search(query: string, options?: { limit?: number; types?: Array<'concept' | 'source' | 'question'> }): Promise<SearchResponse>;
  radar(): Promise<RadarStats>;
  questions: {
    list(): Promise<QuestionSummary[]>;
    create(input: { title: string; domain?: string }): Promise<QuestionActionResult>;
    resynthesize(id: string): Promise<QuestionActionResult>;
    setStatus(id: string, status: 'active' | 'answered' | 'parked'): Promise<QuestionActionResult>;
  };
  graph(domain?: string | null): Promise<ConceptGraph>;
  ask: {
    run(runId: string, question: string, history: AskTurn[]): Promise<AskRunResult>;
    saveTakeaway(input: { conceptId: string; takeaway: string; question: string; answer: string }): Promise<SaveTakeawayUiResult>;
    onToken(listener: (message: { runId: string; text: string }) => void): Unsubscribe;
  };
  digests: {
    list(): Promise<DigestSummary[]>;
    get(id: string): Promise<Digest | null>;
    generate(): Promise<DigestGenerateResult>;
  };
  settings: {
    get(): Promise<SettingsInfo>;
    /** apiKey: undefined keeps the stored key, '' removes it, a string replaces it. */
    saveProfile(draft: ProfileDraft, apiKey?: string): Promise<ProfileActionResult>;
    deleteProfile(id: string): Promise<ProfileActionResult>;
    setActive(chat: string | null, embedding: string | null): Promise<ProfileActionResult>;
    fetchModels(draft: ProfileDraft, apiKey?: string): Promise<FetchModelsResult>;
    test(draft: ProfileDraft, apiKey?: string): Promise<TestConnectionUiResult>;
    chooseVault(): Promise<{ changed: boolean; path?: string }>;
    rebuildIndex(): Promise<RebuildIndexUiResult>;
  };
  copyToClipboard(text: string): Promise<void>;
  recall: {
    queue(): Promise<RecallCard[]>;
    card(drillId: string): Promise<RecallCard | null>;
    grade(runId: string, drillId: string, answer: string): Promise<RecallGradeResult>;
    review(drillId: string, rating: RecallRating, notes?: string): Promise<RecallReviewResult>;
    onToken(listener: (message: RecallTokenMessage) => void): Unsubscribe;
  };
  activity: { list(limit?: number): Promise<ActivityRow[]> };
  ingest: {
    run(request: IngestUiRequest): Promise<IngestUiResult>;
    pickFile(): Promise<string | null>;
    onTrace(listener: (message: IngestTraceMessage) => void): Unsubscribe;
  };
  /** Absolute path of a dropped File (Electron webUtils). */
  pathForFile(file: File): string;
  revealInFinder(relativePath: string): Promise<void>;
  onVaultChanged(listener: (event: VaultChangedEvent) => void): Unsubscribe;
  onActivity(listener: (rows: ActivityRow[]) => void): Unsubscribe;
}

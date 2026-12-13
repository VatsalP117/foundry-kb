/**
 * Typed IPC contract between the Electron main process and the renderer.
 * The preload script exposes `window.foundry: FoundryApi` via contextBridge.
 */
import type {
  ActivityRow,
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
  SearchHit,
  SearchResponse,
  SourceType
} from '@foundry/core';

export type {
  ActivityRow,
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
  // main → renderer events
  evVaultChanged: 'vault:changed',
  evActivity: 'activity:new',
  evIngestTrace: 'ingest:trace',
  evRecallToken: 'recall:token'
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
}

export interface VaultChangedEvent {
  path?: string;
  entityType?: string;
  entityId?: string;
  reason: 'watcher' | 'ingest' | 'edit' | 'mcp';
}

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
  };
  search(query: string, options?: { limit?: number; types?: Array<'concept' | 'source' | 'question'> }): Promise<SearchResponse>;
  radar(): Promise<RadarStats>;
  questions: {
    list(): Promise<QuestionSummary[]>;
    create(input: { title: string; domain?: string }): Promise<QuestionActionResult>;
    resynthesize(id: string): Promise<QuestionActionResult>;
    setStatus(id: string, status: 'active' | 'answered' | 'parked'): Promise<QuestionActionResult>;
  };
  graph(domain?: string | null): Promise<ConceptGraph>;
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

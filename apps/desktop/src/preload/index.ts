import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import { IPC, type FoundryApi, type Unsubscribe } from '../shared/api.js';

/** Typed, minimal bridge: the renderer never gets raw ipcRenderer or Node access. */

function subscribe<T>(channel: string, listener: (payload: T) => void): Unsubscribe {
  const wrapped = (_e: IpcRendererEvent, payload: T): void => listener(payload);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
}

const api: FoundryApi = {
  platform: process.platform,
  appInfo: () => ipcRenderer.invoke(IPC.appInfo),
  concepts: {
    list: () => ipcRenderer.invoke(IPC.conceptsList),
    get: (id) => ipcRenderer.invoke(IPC.conceptsGet, id),
    updateDelta: (id, delta) => ipcRenderer.invoke(IPC.conceptsUpdateDelta, id, delta)
  },
  sources: {
    raw: (id) => ipcRenderer.invoke(IPC.sourceRaw, id),
    list: (limit) => ipcRenderer.invoke(IPC.sourcesList, limit)
  },
  reviewPulse: () => ipcRenderer.invoke(IPC.reviewPulse),
  clearSamples: () => ipcRenderer.invoke(IPC.samplesClear),
  update: {
    state: () => ipcRenderer.invoke(IPC.updateGetState),
    check: () => ipcRenderer.invoke(IPC.updateCheck),
    download: () => ipcRenderer.invoke(IPC.updateDownload),
    install: () => ipcRenderer.invoke(IPC.updateInstall),
    setAuto: (enabled) => ipcRenderer.invoke(IPC.updateSetAuto, enabled),
    onState: (listener) => subscribe(IPC.evUpdate, listener)
  },
  prefs: {
    get: () => ipcRenderer.invoke(IPC.prefsGet),
    set: (patch) => ipcRenderer.invoke(IPC.prefsSet, patch)
  },
  onCapture: (listener) => subscribe(IPC.evCapture, listener),
  onNavigate: (listener) => subscribe(IPC.evNavigate, listener),
  search: (query, options) => ipcRenderer.invoke(IPC.search, query, options),
  radar: () => ipcRenderer.invoke(IPC.radar),
  questions: {
    list: () => ipcRenderer.invoke(IPC.questionsList),
    create: (input) => ipcRenderer.invoke(IPC.questionsCreate, input),
    resynthesize: (id) => ipcRenderer.invoke(IPC.questionsResynthesize, id),
    setStatus: (id, status) => ipcRenderer.invoke(IPC.questionsSetStatus, id, status)
  },
  graph: (domain) => ipcRenderer.invoke(IPC.graph, domain ?? null),
  ask: {
    run: (runId, question, history) => ipcRenderer.invoke(IPC.askRun, runId, question, history),
    saveTakeaway: (input) => ipcRenderer.invoke(IPC.askSaveTakeaway, input),
    onToken: (listener) => subscribe(IPC.evAskToken, listener)
  },
  digests: {
    list: () => ipcRenderer.invoke(IPC.digestsList),
    get: (id) => ipcRenderer.invoke(IPC.digestsGet, id),
    generate: () => ipcRenderer.invoke(IPC.digestsGenerate)
  },
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet),
    saveProfile: (draft, apiKey) => ipcRenderer.invoke(IPC.settingsSaveProfile, draft, apiKey),
    deleteProfile: (id) => ipcRenderer.invoke(IPC.settingsDeleteProfile, id),
    setActive: (chat, embedding) => ipcRenderer.invoke(IPC.settingsSetActive, chat, embedding),
    fetchModels: (draft, apiKey) => ipcRenderer.invoke(IPC.settingsFetchModels, draft, apiKey),
    test: (draft, apiKey) => ipcRenderer.invoke(IPC.settingsTest, draft, apiKey),
    chooseVault: () => ipcRenderer.invoke(IPC.settingsChooseVault),
    rebuildIndex: () => ipcRenderer.invoke(IPC.settingsRebuildIndex)
  },
  copyToClipboard: (text) => ipcRenderer.invoke(IPC.clipboardWrite, text),
  recall: {
    queue: () => ipcRenderer.invoke(IPC.recallQueue),
    card: (drillId) => ipcRenderer.invoke(IPC.recallCard, drillId),
    grade: (runId, drillId, answer) => ipcRenderer.invoke(IPC.recallGrade, runId, drillId, answer),
    review: (drillId, rating, notes) => ipcRenderer.invoke(IPC.recallReview, drillId, rating, notes),
    onToken: (listener) => subscribe(IPC.evRecallToken, listener)
  },
  activity: { list: (limit) => ipcRenderer.invoke(IPC.activityList, limit) },
  ingest: {
    run: (request) => ipcRenderer.invoke(IPC.ingestRun, request),
    pickFile: () => ipcRenderer.invoke(IPC.ingestPickFile),
    onTrace: (listener) => subscribe(IPC.evIngestTrace, listener)
  },
  pathForFile: (file) => webUtils.getPathForFile(file),
  revealInFinder: (rel) => ipcRenderer.invoke(IPC.revealInFinder, rel),
  onVaultChanged: (listener) => subscribe(IPC.evVaultChanged, listener),
  onActivity: (listener) => subscribe(IPC.evActivity, listener)
};

contextBridge.exposeInMainWorld('foundry', api);

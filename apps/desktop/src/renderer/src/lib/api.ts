import type { FoundryApi } from '../../../shared/api';

declare global {
  interface Window {
    foundry: FoundryApi;
  }
}

/** The typed preload bridge (contextBridge → window.foundry). */
export const api: FoundryApi = window.foundry;

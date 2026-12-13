import { EventEmitter } from 'node:events';
import path from 'node:path';
import { watch, type FSWatcher } from 'chokidar';
import { ENTITY_DIRS, ENTITY_TYPES } from '../vault/schema.js';
import type { Indexer, IndexFileResult } from './indexer.js';

/**
 * chokidar watcher → debounced incremental re-index. Picks up edits made by MCP
 * agents, external editors (Obsidian, VS Code) or `git pull`.
 */

export interface VaultWatcherEvents {
  ready: [];
  indexed: [result: IndexFileResult];
  error: [error: Error];
}

export interface VaultWatcherOptions {
  /** Per-file debounce before re-indexing (ms). */
  debounceMs?: number;
  /** Use polling (for network drives / tests on exotic file systems). */
  usePolling?: boolean;
}

export class VaultWatcher extends EventEmitter<VaultWatcherEvents> {
  private watcher: FSWatcher | null = null;
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly debounceMs: number;
  private readonly usePolling: boolean;

  constructor(
    private readonly indexer: Indexer,
    options: VaultWatcherOptions = {}
  ) {
    super();
    this.debounceMs = options.debounceMs ?? 150;
    this.usePolling = options.usePolling ?? false;
  }

  get root(): string {
    return this.indexer.vault.root;
  }

  start(): Promise<void> {
    if (this.watcher) return Promise.resolve();
    const dirs = ENTITY_TYPES.map((t) => path.join(this.root, ENTITY_DIRS[t]));
    this.watcher = watch(dirs, {
      ignoreInitial: true,
      depth: 0,
      ...(this.usePolling ? { backend: 'polling' as const, pollingInterval: 100 } : {}),
      ignored: (file, stats) => Boolean(stats?.isFile() && !file.endsWith('.md'))
    });
    const schedule = (abs: string): void => this.schedule(abs);
    this.watcher.on('add', schedule).on('change', schedule).on('unlink', schedule);
    this.watcher.on('error', (err) => this.emit('error', err instanceof Error ? err : new Error(String(err))));
    return new Promise((resolve) => {
      this.watcher?.once('ready', () => {
        this.emit('ready');
        resolve();
      });
    });
  }

  private schedule(absPath: string): void {
    if (!absPath.endsWith('.md')) return;
    const rel = this.indexer.vault.relative(absPath);
    const existing = this.timers.get(rel);
    if (existing) clearTimeout(existing);
    this.timers.set(
      rel,
      setTimeout(() => {
        this.timers.delete(rel);
        try {
          const result = this.indexer.indexFile(rel);
          if (result.status !== 'unchanged' && result.status !== 'ignored') this.emit('indexed', result);
        } catch (err) {
          this.emit('error', err as Error);
        }
      }, this.debounceMs)
    );
  }

  async stop(): Promise<void> {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    await this.watcher?.close();
    this.watcher = null;
  }
}

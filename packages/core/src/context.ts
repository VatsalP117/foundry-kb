import { existsSync } from 'node:fs';
import { resolveVaultPath } from './config.js';
import { Indexer, type IndexAllResult } from './db/indexer.js';
import { openDatabase, type DB } from './db/sqlite.js';
import { VaultWatcher, type VaultWatcherOptions } from './db/watcher.js';
import { seedVault } from './seed/seedVault.js';
import { Vault } from './vault/vault.js';

/**
 * One-call bootstrap shared by the Electron main process, the MCP server,
 * scripts and tests: resolve vault → (init + seed) → open index → full sync.
 */

export interface FoundryContext {
  vault: Vault;
  db: DB;
  indexer: Indexer;
  initialIndex: IndexAllResult;
  /** Start the chokidar watcher (idempotent). */
  watch(options?: VaultWatcherOptions): Promise<VaultWatcher>;
  close(): Promise<void>;
}

export interface OpenFoundryOptions {
  vaultPath?: string;
  /** Create the vault layout + Git repo if missing (default true). */
  init?: boolean;
  /** Seed the sample knowledge base into a freshly created vault (default false). */
  seed?: boolean;
  now?: () => Date;
}

export async function openFoundry(options: OpenFoundryOptions = {}): Promise<FoundryContext> {
  const root = resolveVaultPath(options.vaultPath);
  const vault = new Vault(root);
  const fresh = !vault.isInitialized();
  if (fresh) {
    if (options.init === false) throw new Error(`no Foundry vault at ${root}`);
    await vault.init();
  }
  if (options.seed && (fresh || vault.listFiles('concept').length === 0)) {
    await seedVault(vault, options.now ? { now: options.now() } : {});
  }
  if (!existsSync(vault.paths.foundryDir)) throw new Error(`vault is missing .foundry/: ${root}`);

  const db = openDatabase(vault.paths.indexDb);
  const indexer = new Indexer(db, vault, options.now);
  const initialIndex = indexer.indexAll();
  let watcher: VaultWatcher | null = null;

  return {
    vault,
    db,
    indexer,
    initialIndex,
    async watch(watchOptions) {
      if (!watcher) {
        watcher = new VaultWatcher(indexer, watchOptions);
        await watcher.start();
      }
      return watcher;
    },
    async close() {
      await watcher?.stop();
      watcher = null;
      db.close();
    }
  };
}

import { existsSync } from 'node:fs';
import path from 'node:path';
import { simpleGit, type SimpleGit } from 'simple-git';

/**
 * Git auto-commit helper. Every vault mutation is committed so the user's
 * knowledge history is versioned. Commits are serialized per vault to avoid
 * `index.lock` races between concurrent writers inside one process.
 */

export interface GitIdentity {
  name: string;
  email: string;
}

export interface CommitResult {
  committed: boolean;
  hash: string | null;
  files: string[];
}

export interface GitStatusSummary {
  isRepo: boolean;
  branch: string | null;
  clean: boolean;
  modified: string[];
  lastCommit: { hash: string; message: string; date: string } | null;
}

const queues = new Map<string, Promise<unknown>>();

function serialize<T>(root: string, task: () => Promise<T>): Promise<T> {
  const prev = queues.get(root) ?? Promise.resolve();
  const next = prev.then(task, task);
  queues.set(
    root,
    next.catch(() => undefined)
  );
  return next;
}

export class VaultGit {
  private client: SimpleGit | null = null;

  constructor(
    readonly root: string,
    private readonly identity: GitIdentity = { name: 'Foundry KB', email: 'foundry-kb@localhost' }
  ) {}

  /** Created lazily: simple-git refuses directories that don't exist yet. */
  private get git(): SimpleGit {
    this.client ??= simpleGit({ baseDir: this.root });
    return this.client;
  }

  isRepo(): boolean {
    return existsSync(path.join(this.root, '.git'));
  }

  /** `git init` (idempotent) and set a local identity only if none is configured. */
  async init(): Promise<void> {
    if (!this.isRepo()) await this.git.init(['--initial-branch=main']);
    const name = await this.git.getConfig('user.name');
    const email = await this.git.getConfig('user.email');
    if (!name.value) await this.git.addConfig('user.name', this.identity.name, false, 'local');
    if (!email.value) await this.git.addConfig('user.email', this.identity.email, false, 'local');
  }

  /**
   * Stage the given vault-relative paths (or everything when omitted) and commit.
   * Returns `committed: false` when there was nothing to commit.
   */
  commit(message: string, paths?: readonly string[]): Promise<CommitResult> {
    return serialize(this.root, async () => {
      if (paths && paths.length > 0) {
        await this.git.raw(['add', '-A', '--', ...paths]);
      } else {
        await this.git.add(['-A']);
      }
      const status = await this.git.status();
      const staged = status.files.filter((f) => f.index !== ' ' && f.index !== '?').map((f) => f.path);
      if (staged.length === 0) return { committed: false, hash: null, files: [] };
      const result = await this.git.commit(message, undefined, { '--no-verify': null });
      return { committed: true, hash: result.commit || null, files: staged };
    });
  }

  async status(): Promise<GitStatusSummary> {
    if (!this.isRepo()) return { isRepo: false, branch: null, clean: true, modified: [], lastCommit: null };
    const status = await this.git.status();
    let lastCommit: GitStatusSummary['lastCommit'] = null;
    try {
      const log = await this.git.log({ maxCount: 1 });
      if (log.latest) lastCommit = { hash: log.latest.hash, message: log.latest.message, date: log.latest.date };
    } catch {
      lastCommit = null; // no commits yet
    }
    return {
      isRepo: true,
      branch: status.current,
      clean: status.isClean(),
      modified: status.files.map((f) => f.path),
      lastCommit
    };
  }

  async log(maxCount = 20): Promise<Array<{ hash: string; message: string; date: string }>> {
    const log = await this.git.log({ maxCount });
    return log.all.map((e) => ({ hash: e.hash, message: e.message, date: e.date }));
  }
}

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  defaultVaultConfig,
  loadVaultConfig,
  saveVaultConfig,
  vaultPaths,
  writeFileAtomic,
  type VaultConfig,
  type VaultPaths
} from '../config.js';
import { VaultGit } from './git.js';
import {
  parseConcept,
  parseDigest,
  parseDocument,
  parseQuestion,
  parseSource,
  serializeConcept,
  serializeDigest,
  serializeQuestion,
  serializeSource
} from './markdown.js';
import {
  ENTITY_DIRS,
  ENTITY_TYPES,
  type Concept,
  type ConceptInput,
  type Digest,
  type DigestInput,
  type EntityType,
  type Question,
  type QuestionInput,
  type Source,
  type SourceInput,
  type VaultDocument
} from './schema.js';

export const VAULT_GITIGNORE = `# Foundry KB — derived files (rebuildable from Markdown + .foundry/fsrs-state.json)
.foundry/index.sqlite
.foundry/index.sqlite-*
.foundry/*.tmp
*.tmp
.DS_Store
`;

/** Filesystem access to a Foundry vault. All paths returned are vault-relative POSIX paths. */
export class Vault {
  readonly paths: VaultPaths;
  readonly git: VaultGit;

  constructor(readonly root: string) {
    this.root = path.resolve(root);
    this.paths = vaultPaths(this.root);
    const config = this.isInitialized() ? safeLoadConfig(this.root) : defaultVaultConfig();
    this.git = new VaultGit(this.root, { name: config.git.authorName, email: config.git.authorEmail });
  }

  isInitialized(): boolean {
    return existsSync(this.paths.foundryDir) && existsSync(this.paths.concepts);
  }

  /**
   * Create the vault directory layout, `.gitignore`, default config and a Git repo.
   * Idempotent: never overwrites existing files.
   */
  async init(options: { commit?: boolean } = {}): Promise<void> {
    for (const dir of [
      this.root,
      this.paths.foundryDir,
      this.paths.concepts,
      this.paths.sources,
      this.paths.raw,
      this.paths.questions,
      this.paths.digests
    ]) {
      mkdirSync(dir, { recursive: true });
    }
    const gitignore = path.join(this.root, '.gitignore');
    if (!existsSync(gitignore)) writeFileSync(gitignore, VAULT_GITIGNORE);
    if (!existsSync(this.paths.config)) saveVaultConfig(this.root, defaultVaultConfig());
    for (const dir of ['concepts', 'sources', 'raw', 'questions', 'digests']) {
      const keep = path.join(this.root, dir, '.gitkeep');
      if (readdirSync(path.join(this.root, dir)).length === 0) writeFileSync(keep, '');
    }
    await this.git.init();
    if (options.commit !== false) await this.git.commit('chore(vault): initialize Foundry vault');
  }

  config(): VaultConfig {
    return loadVaultConfig(this.root);
  }

  saveConfig(config: VaultConfig): void {
    saveVaultConfig(this.root, config);
  }

  // -------------------------------------------------------------------------
  // Paths
  // -------------------------------------------------------------------------

  relativePathFor(type: EntityType, id: string): string {
    return `${ENTITY_DIRS[type]}/${id}.md`;
  }

  absolute(relativePath: string): string {
    return path.join(this.root, ...relativePath.split('/'));
  }

  relative(absolutePath: string): string {
    return path.relative(this.root, absolutePath).split(path.sep).join('/');
  }

  /** Infer the entity type from a vault path (`concepts/x.md` → concept). */
  entityTypeForPath(filePath: string): EntityType | null {
    const rel = path.isAbsolute(filePath) ? this.relative(filePath) : filePath.split(path.sep).join('/');
    if (!rel.endsWith('.md')) return null;
    const parts = rel.split('/');
    if (parts.length !== 2) return null;
    const dir = parts[0];
    return ENTITY_TYPES.find((t) => ENTITY_DIRS[t] === dir) ?? null;
  }

  exists(type: EntityType, id: string): boolean {
    return existsSync(this.absolute(this.relativePathFor(type, id)));
  }

  /** List vault-relative Markdown paths for one entity type (or all). */
  listFiles(type?: EntityType): string[] {
    const types = type ? [type] : [...ENTITY_TYPES];
    const out: string[] = [];
    for (const t of types) {
      const dir = path.join(this.root, ENTITY_DIRS[t]);
      if (!existsSync(dir)) continue;
      for (const name of readdirSync(dir).sort()) {
        if (name.endsWith('.md') && !name.startsWith('.')) out.push(`${ENTITY_DIRS[t]}/${name}`);
      }
    }
    return out;
  }

  readText(relativePath: string): string {
    return readFileSync(this.absolute(relativePath), 'utf8');
  }

  readDocument(relativePath: string): VaultDocument {
    const type = this.entityTypeForPath(relativePath);
    if (!type) throw new Error(`not a vault document path: ${relativePath}`);
    return parseDocument(type, this.readText(relativePath), relativePath);
  }

  // -------------------------------------------------------------------------
  // Typed read / write
  // -------------------------------------------------------------------------

  readConcept(id: string): Concept {
    const rel = this.relativePathFor('concept', id);
    return parseConcept(this.readText(rel), rel);
  }

  readSource(id: string): Source {
    const rel = this.relativePathFor('source', id);
    return parseSource(this.readText(rel), rel);
  }

  readQuestion(id: string): Question {
    const rel = this.relativePathFor('question', id);
    return parseQuestion(this.readText(rel), rel);
  }

  readDigest(id: string): Digest {
    const rel = this.relativePathFor('digest', id);
    return parseDigest(this.readText(rel), rel);
  }

  writeConcept(concept: ConceptInput): string {
    return this.writeRaw(this.relativePathFor('concept', concept.id), serializeConcept(concept));
  }

  writeSource(source: SourceInput): string {
    return this.writeRaw(this.relativePathFor('source', source.id), serializeSource(source));
  }

  writeQuestion(question: QuestionInput): string {
    return this.writeRaw(this.relativePathFor('question', question.id), serializeQuestion(question));
  }

  writeDigest(digest: DigestInput): string {
    return this.writeRaw(this.relativePathFor('digest', digest.id), serializeDigest(digest));
  }

  /** Save an immutable raw artifact under `raw/`. Refuses to overwrite. Returns relative path. */
  writeRawArtifact(fileName: string, content: string | Buffer): string {
    const rel = `raw/${path.basename(fileName)}`;
    const abs = this.absolute(rel);
    if (existsSync(abs)) throw new Error(`raw artifact already exists (immutable): ${rel}`);
    writeFileAtomic(abs, content);
    return rel;
  }

  writeRaw(relativePath: string, content: string): string {
    writeFileAtomic(this.absolute(relativePath), content);
    return relativePath;
  }

  /** Pick an id that doesn't collide with an existing file (`slug`, `slug-2`, ...). */
  uniqueId(type: EntityType, base: string): string {
    if (!this.exists(type, base)) return base;
    for (let i = 2; ; i++) {
      const candidate = `${base}-${i}`;
      if (!this.exists(type, candidate)) return candidate;
    }
  }
}

function safeLoadConfig(root: string): VaultConfig {
  try {
    return loadVaultConfig(root);
  } catch {
    return defaultVaultConfig();
  }
}

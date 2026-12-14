// Index + vector-search benchmark on a synthetic vault: pnpm --filter @foundry/core bench [concepts=2000]
import { mkdtempSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openFoundry } from '../src/context.js';
import { Indexer } from '../src/db/indexer.js';
import { vectorSearch, upsertEmbedding } from '../src/db/search.js';

const N = Number(process.argv[2] ?? 2000);
const dir = mkdtempSync(path.join(tmpdir(), 'bench-'));
const ctx = await openFoundry({ vaultPath: dir, seed: true });
const cdir = path.join(dir, 'concepts');
const files = readdirSync(cdir, { recursive: true }).map(String).filter((f) => f.endsWith('.md'));
const tmpl = files.map((f) => [f, readFileSync(path.join(cdir, f), 'utf8')] as const);
for (let i = 0; i < N; i++) {
  const [f, txt] = tmpl[i % tmpl.length]!;
  const id = txt.match(/^id:\s*(\S+)/m)![1]!;
  const nid = `${id}-b${i}`;
  writeFileSync(path.join(cdir, path.dirname(f), `${nid}.md`), txt.replace(new RegExp(`^id:\\s*${id}`, 'm'), `id: ${nid}`).replace(/^title:\s*(.*)$/m, `title: $1 ${i}`));
}
await ctx.close();
const ctx2 = await openFoundry({ vaultPath: dir });
console.log('startup indexAll (cold):', ctx2.initialIndex.durationMs, 'ms, indexed', ctx2.initialIndex.indexed);
const idx = new Indexer(ctx2.db, ctx2.vault);
let t = performance.now(); idx.indexAll(); console.log('startup indexAll (warm/unchanged):', Math.round(performance.now() - t), 'ms');
t = performance.now(); idx.indexAll({ force: true }); console.log('rebuild indexAll(force):', Math.round(performance.now() - t), 'ms');
// vectors
const ids = ctx2.db.prepare('SELECT id FROM concepts').all() as { id: string }[];
const D = 1536;
ctx2.db.transaction(() => { for (const { id } of ids) { const v = new Float32Array(D); for (let j = 0; j < D; j++) v[j] = Math.random() - 0.5; upsertEmbedding(ctx2.db, { entityType: 'concept', entityId: id, model: 'm', vector: v }); } })();
const q = new Float32Array(D).map(() => Math.random() - 0.5);
vectorSearch(ctx2.db, q, 30, 'm');
t = performance.now(); for (let i = 0; i < 10; i++) vectorSearch(ctx2.db, q, 30, 'm'); console.log(`vectorSearch x${ids.length} (${D}d):`, ((performance.now() - t) / 10).toFixed(1), 'ms/query');
await ctx2.close();

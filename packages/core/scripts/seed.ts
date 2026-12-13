/**
 * Create (if needed) and seed a vault with the sample knowledge base, then index it.
 *   pnpm --filter @foundry/core run seed -- [vaultPath]
 * Defaults to $FOUNDRY_VAULT_PATH or ~/FoundryVault.
 */
import { openFoundry, resolveVaultPath, seedVault, Vault } from '../src/index.js';

const target = resolveVaultPath(process.argv.slice(2).find((a) => !a.startsWith('-')));
const vault = new Vault(target);
if (!vault.isInitialized()) await vault.init();
const seeded = await seedVault(vault, { force: process.argv.includes('--force') });
const ctx = await openFoundry({ vaultPath: target });
console.log(
  JSON.stringify({ vault: target, seeded, index: ctx.initialIndex }, null, 2)
);
await ctx.close();

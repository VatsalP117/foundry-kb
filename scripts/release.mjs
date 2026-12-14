#!/usr/bin/env node
// Cut a release: bump the app version, commit and push to main.
// .github/workflows/release.yml sees the new version, builds the macOS app, creates
// the v<version> tag and publishes the GitHub Release the in-app updater installs from.
//
//   pnpm release 0.3.0        # explicit version
//   pnpm release patch|minor|major
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgPath = path.join(root, 'apps/desktop/package.json');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const die = (msg) => {
  console.error(`release: ${msg}`);
  process.exit(1);
};

const arg = process.argv[2];
if (!arg) die('usage: pnpm release <x.y.z | patch | minor | major>');

const pkgText = readFileSync(pkgPath, 'utf8');
const current = JSON.parse(pkgText).version;
const [maj, min, pat] = current.split('.').map(Number);
const next =
  arg === 'major' ? `${maj + 1}.0.0` : arg === 'minor' ? `${maj}.${min + 1}.0` : arg === 'patch' ? `${maj}.${min}.${pat + 1}` : arg.replace(/^v/, '');
if (!/^\d+\.\d+\.\d+$/.test(next)) die(`not a version: ${arg}`);

const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
if (branch !== 'main') die(`releases are cut from main (you are on ${branch})`);
if (git('status', '--porcelain')) die('working tree is not clean');
const tag = `v${next}`;
execFileSync('git', ['fetch', '--tags', '--quiet', 'origin'], { cwd: root });
if (git('tag', '--list', tag)) die(`${tag} is already released — pick a higher version`);
if (next === current) die(`version is already ${current}; pass a higher one`);

writeFileSync(pkgPath, pkgText.replace(`"version": "${current}"`, `"version": "${next}"`));
git('commit', '-am', `chore(release): ${tag}`);
execFileSync('git', ['push', 'origin', 'main'], { cwd: root, stdio: 'inherit' });
console.log(`\n${tag} pushed. GitHub Actions is building it: https://github.com/VatsalP117/foundry-kb/actions`);

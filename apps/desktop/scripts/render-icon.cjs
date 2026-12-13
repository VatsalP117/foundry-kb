// Regenerate resources/icon.png (1024×1024, transparent corners) from resources/icon.svg
// with the Playwright Chromium used by the e2e tests:  pnpm --filter desktop icon
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');

(async () => {
  const dir = path.join(__dirname, '..', 'resources');
  const svg = fs.readFileSync(path.join(dir, 'icon.svg'), 'utf8');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1024, height: 1024 }, deviceScaleFactor: 1 });
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`);
  await page.locator('svg').screenshot({ path: path.join(dir, 'icon.png'), omitBackground: true });
  await browser.close();
  console.log('wrote resources/icon.png');
})();

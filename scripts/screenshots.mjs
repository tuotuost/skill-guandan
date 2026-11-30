/**
 * Capture lobby / skill-pick / in-game / settlement screenshots into media/.
 */
import puppeteer from 'puppeteer-core';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mediaDir = process.argv[2] || '/cursor/stores/self/media';
fs.mkdirSync(mediaDir, { recursive: true });

const CHROME = process.env.CHROME || '/usr/bin/google-chrome-stable';
const BASE = process.env.BASE_URL || 'http://127.0.0.1:3080';

async function shot(page, name) {
  const dest = path.join(mediaDir, name);
  await page.screenshot({ path: dest, fullPage: false });
  console.log('saved', dest, fs.existsSync(dest) ? fs.statSync(dest).size : 0);
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--window-size=1280,800'],
  defaultViewport: { width: 1280, height: 800 },
});

const page = await browser.newPage();
page.setDefaultTimeout(20000);

await page.goto(BASE, { waitUntil: 'networkidle2' });
await page.waitForSelector('#btn-create');
await new Promise((r) => setTimeout(r, 800));
await shot(page, 'demo-lobby.png');

await page.goto(`${BASE}/?solo=1`, { waitUntil: 'networkidle2' });
await page.waitForSelector('#btn-create');
await page.click('#player-name', { clickCount: 3 });
await page.type('#player-name', '吴宇恒');
await page.click('#btn-create');
await page.waitForSelector('#screen-room:not(.hidden)');
await new Promise((r) => setTimeout(r, 400));
await shot(page, 'demo-room.png');

await page.click('#btn-fill-ai');
await new Promise((r) => setTimeout(r, 200));
await page.click('#btn-start');

// Skill pick screen
await page.waitForSelector('#screen-skill-pick:not(.hidden)', { timeout: 8000 });
await new Promise((r) => setTimeout(r, 500));
await shot(page, 'demo-skill-pick.png');

// Pick first offered group
await page.click('.skill-offer-card');
await page.waitForSelector('#screen-table:not(.hidden)', { timeout: 10000 });
await new Promise((r) => setTimeout(r, 700));
await page.click('#btn-arrange').catch(() => {});
await new Promise((r) => setTimeout(r, 400));
await shot(page, 'demo-ingame-skills.png');

const settled = await page.evaluate(async () => {
  if (!window.__GUANDAN__) return false;
  return window.__GUANDAN__.playToSettle(500);
});
console.log('settled', settled);
await new Promise((r) => setTimeout(r, 500));
await page.waitForSelector('#settle-overlay:not(.hidden)', { timeout: 5000 }).catch(() => {});
await shot(page, 'demo-settlement.png');

await browser.close();
console.log('done');

// Judges' tool: build, then capture the standard viewpoints + perf stats.
// Usage: node tools/shots.mjs [cam ...] [--t=17:05] [--out=shots] [--w=1280 --h=720]
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import { mkdir, writeFile, stat } from 'node:fs/promises';
import { execSync } from 'node:child_process';
const args = process.argv.slice(2);
const opt = Object.fromEntries(args.filter(a => a.startsWith('--')).map(a => a.slice(2).split('=')));
let cams = args.filter(a => !a.startsWith('--'));
if (!cams.length) cams = ['aerial', 'park', 'sp_street', 'corner_2nd_bryant', 'brannan', 'player'];
const here = new URL('../', import.meta.url);
const outDir = new URL((opt.out || 'shots') + '/', here);
await mkdir(outDir, { recursive: true });
const file = new URL('game.html', outDir);
execSync('node build.mjs', { cwd: here, stdio: 'inherit', env: { ...process.env, SP_OUT: file.pathname } });
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: +(opt.w || 1280), height: +(opt.h || 720) } });
const logs = [];
page.on('console', m => { if (['error', 'warning'].includes(m.type())) logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', e => logs.push('[pageerror] ' + e.message));
const results = {};
for (const cam of cams) {
  const q = new URLSearchParams({ shot: '1', pause: '1', ...(cam !== 'player' ? { cam } : {}), ...(opt.t ? { t: opt.t } : {}), ...(opt.q ? { q: opt.q } : {}) });
  const t0 = Date.now();
  await page.goto(file.href + '?' + q);
  await page.waitForFunction(() => window.__ready, null, { timeout: 120000 });
  await page.waitForTimeout(300);
  const s = await page.evaluate(() => ({ ...window.__stats, build: window.__buildTimes }));
  await page.screenshot({ path: new URL(cam + '.png', outDir).pathname });
  results[cam] = { ...s, loadMs: Date.now() - t0 };
}
const { size } = await stat(file);
const report = { htmlKB: Math.round(size / 1024), cams: results, console: [...new Set(logs)].slice(0, 40) };
await writeFile(new URL('stats.json', outDir), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();

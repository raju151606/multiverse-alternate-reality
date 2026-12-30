// Judges' tool: build, then capture the standard viewpoints + perf stats.
// Usage: node tools/shots.mjs [cam ...] [--t=17:05] [--out=shots] [--w=1280 --h=720] [--q=low] [--off=ssr,bloom] [--seq=4 --every=500] [--gpu=webgpu]
// --seq=N: motion check. The sim runs (no pause) and N frames are saved per cam, --every ms apart (cam-1.png ...).
// Headless WebGPU (SwiftShader) renders but screenshots blank, so shots default to the WebGL2 fallback backend.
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
const gameDir = new URL('game/', outDir).pathname;
execSync('node build.mjs', { cwd: here, stdio: 'inherit', env: { ...process.env, SP_OUT: gameDir } });
const { serve } = await import('./serve.mjs');
const { server, url: baseUrl } = await serve(gameDir);
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] });
const page = await browser.newPage({ viewport: { width: +(opt.w || 1280), height: +(opt.h || 720) } });
const logs = [];
page.on('console', m => { if (['error', 'warning'].includes(m.type())) logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', e => logs.push('[pageerror] ' + e.message));
const results = {};
for (const cam of cams) {
  const q = new URLSearchParams({ shot: '1', pause: opt.seq ? '0' : '1', ...(cam !== 'player' ? { cam } : {}), ...(opt.t ? { t: opt.t } : {}), ...(opt.q ? { q: opt.q } : {}), ...(opt.off ? { off: opt.off } : {}), ...(opt.gpu === 'webgpu' ? {} : { gl: '1' }) });
  const t0 = Date.now();
  await page.goto(baseUrl + '?' + q);
  await page.waitForFunction(() => window.__ready, null, { timeout: 120000 });
  await page.waitForTimeout(600);
  const s = await page.evaluate(() => ({ ...window.__stats, build: window.__buildTimes, backend: window.__backend }));
  if (opt.seq) for (let i = 1; i <= +opt.seq; i++) { await page.screenshot({ path: new URL(`${cam}-${i}.png`, outDir).pathname }); await page.waitForTimeout(+(opt.every || 500)); }
  else await page.screenshot({ path: new URL(cam + '.png', outDir).pathname });
  results[cam] = { ...s, loadMs: Date.now() - t0 };
}
const report = { cams: results, console: [...new Set(logs)].slice(0, 40) };
await writeFile(new URL('stats.json', outDir), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();
server.close();

// Memory comparison: the three.js browser build vs the Godot build (desktop and, when exported, web).
// Same machine, same window size, same scripted play: load, walk and run for --secs seconds, sample every second.
// Usage: node tools/memory.mjs [--secs=40] [--q=high] [--w=1280 --h=720] [--only=three,godot,godotweb] [--out=/abs/file.json]
//
// What is measured (all in MB):
//   rss     resident memory of every process the game uses, summed (browser: browser + page + GPU process + helpers)
//   pss     the same, but memory shared between processes is split fairly (Linux /proc/<pid>/smaps_rollup)
//   jsHeap  (browser) JavaScript heap in use, from the DevTools protocol
//   engine  (Godot) Godot's own counters: static memory, video memory, textures, buffers
// On this machine there is no graphics card: the software driver keeps "GPU memory" in ordinary RAM, so it is
// counted in rss for both builds. On a real PC part of it moves to the graphics card instead.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { spawn, execSync } from 'node:child_process';
import { tmpdir } from 'node:os';
const require = createRequire('/home/user/multiverse-alternate-reality/southpark/');
const { chromium } = require('playwright');

const opt = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith('--')).map(a => { const [k, v] = a.slice(2).split('='); return [k, v ?? '1']; }));
const SECS = +(opt.secs || 40), Q = opt.q || 'high', W = +(opt.w || 1280), H = +(opt.h || 720);
const TMP = (opt.tmp || tmpdir() + '/sp-memory');
const ONLY = new Set((opt.only || 'three,godot,godotweb').split(','));
const ROOT = '/home/user/multiverse-alternate-reality';
const GODOT = process.env.GODOT || '/usr/local/bin/godot';
const MB = kb => +(kb / 1024).toFixed(1);

// ---- /proc helpers
const children = pid => { try { return readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').trim().split(/\s+/).filter(Boolean).map(Number); } catch { return []; } };
const tree = pid => { const out = [pid]; for (const c of children(pid)) out.push(...tree(c)); return out; };
function memOf(pids) {
  let rss = 0, pss = 0;
  for (const p of pids) {
    try { const s = readFileSync(`/proc/${p}/status`, 'utf8'); rss += +(s.match(/VmRSS:\s+(\d+)/)?.[1] || 0); } catch {}
    try { const s = readFileSync(`/proc/${p}/smaps_rollup`, 'utf8'); pss += +(s.match(/^Pss:\s+(\d+)/m)?.[1] || 0); } catch {}
  }
  return { rss: MB(rss), pss: MB(pss), procs: pids.length };
}
const summarize = samples => {
  const k = ['rss', 'pss'], o = {};
  for (const key of k) { const v = samples.map(s => s[key]); o[key + 'Peak'] = Math.max(...v); o[key + 'Avg'] = +(v.reduce((a, b) => a + b, 0) / v.length).toFixed(1); o[key + 'End'] = v[v.length - 1]; }
  return o;
};
// a fixed play script: walk forward, turn right, run, walk back toward spawn. Same for every build.
const PLAN = [['KeyW', 6], ['KeyD', 3], ['ShiftLeft+KeyW', 6], ['KeyA', 3], ['KeyW', 6], ['KeyS', 4], ['KeyT', 0], ['KeyW', 6]];

async function playBrowser(page, secs, samplePids) {
  const samples = []; const t0 = Date.now(); let step = 0, next = 0;
  while ((Date.now() - t0) / 1000 < secs) {
    const el = (Date.now() - t0) / 1000;
    if (el >= next && step < PLAN.length) {
      const [keys, dur] = PLAN[step++]; const ks = keys.split('+');
      if (dur === 0) await page.keyboard.press(ks[0]);
      else { for (const k of ks) await page.keyboard.down(k); setTimeout(async () => { for (const k of ks) await page.keyboard.up(k).catch(() => {}); }, dur * 1000); }
      next = el + dur;
    }
    samples.push({ t: +el.toFixed(1), ...memOf(samplePids()) });
    await new Promise(r => setTimeout(r, 1000));
  }
  return samples;
}

async function browserRun(label, dir, query) {
  const { serve } = await import(`${ROOT}/southpark/tools/serve.mjs`);
  const { server, url } = await serve(dir);
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--enable-precise-memory-info'] });
  // all chromium processes started for this run: descendants of this node process that are chrome
  const pids = () => tree(process.pid).filter(p => p !== process.pid && (() => { try { return /chrom/i.test(readFileSync(`/proc/${p}/cmdline`, 'utf8')); } catch { return false; } })());
  const base = memOf(pids());
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  // remember every WebAssembly memory the page creates, so the Godot web heap can be read (it is not part of the JS heap)
  await page.addInitScript(() => {
    const mems = window.__wasmMems = [];
    const M = WebAssembly.Memory; WebAssembly.Memory = function (d) { const m = new M(d); mems.push(m); return m; }; WebAssembly.Memory.prototype = M.prototype;
    const grab = r => { const ex = (r.instance || r).exports || {}; for (const k in ex) if (ex[k] instanceof M) mems.push(ex[k]); return r; };
    const I = WebAssembly.instantiate, IS = WebAssembly.instantiateStreaming;
    WebAssembly.instantiate = (...a) => I(...a).then(grab);
    if (IS) WebAssembly.instantiateStreaming = (...a) => IS(...a).then(grab);
  });
  const cdp = await page.context().newCDPSession(page);
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const t0 = Date.now();
  await page.goto(url + query);
  await page.waitForFunction(() => window.__ready || window.__godotReady, null, { timeout: 300000 }).catch(() => errors.push('never ready'));
  const loadS = +((Date.now() - t0) / 1000).toFixed(1);
  const afterLoad = memOf(pids());
  await page.mouse.click(W / 2, H / 2).catch(() => {});
  const samples = await playBrowser(page, SECS, pids);
  const heap = await cdp.send('Runtime.getHeapUsage').catch(() => null);
  const info = await page.evaluate(() => window.__stats || null).catch(() => null);
  const fin = await page.evaluate(() => window.__finStats ? { texMB: window.__finStats.texMB, geoMB: window.__finStats.geoMB, rts: window.__finStats.rts } : null).catch(() => null);
  const wasmMB = await page.evaluate(() => (window.__wasmMems || []).reduce((a, m) => Math.max(a, m.buffer.byteLength), 0) / 1048576).catch(() => 0);
  // "ours": the game's own memory. three.js: JS heap + GPU estimate from renderer.info (textures + geometry).
  // Godot web: wasm heap (the engine's whole CPU side) + Godot's video-memory counter.
  const heapMB = heap ? heap.usedSize / 1048576 : 0;
  const ours = fin ? heapMB + (fin.texMB || 0) + (fin.geoMB || 0) : (wasmMB ? wasmMB + (info?.memory?.video_mem_MB || 0) : heapMB);
  await browser.close(); server.close();
  return { label, loadS, browserEmpty: base, afterLoad, ...summarize(samples), jsHeapUsedMB: heap ? MB(heap.usedSize / 1024) : null, jsHeapTotalMB: heap ? MB(heap.totalSize / 1024) : null, gameStats: info, fin, wasmMB: +wasmMB.toFixed(1), oursMB: +ours.toFixed(1), samples, errors };
}

const ALL_OFF = 'qm,textures,roads,buildings,cars,people,finishing';
async function godotDesktopRun(gl = false, empty = false) {
  const proj = `${ROOT}/southpark-godot`;
  const child = spawn('xvfb-run', ['-a', '-s', `-screen 0 ${W}x${H}x24`, GODOT, '--path', proj, '--audio-driver', 'Dummy', ...(gl ? ['--rendering-method', 'gl_compatibility', '--rendering-driver', 'opengl3'] : ['--rendering-driver', 'vulkan']), '--resolution', `${W}x${H}`, '--', `--q=${Q}`, '--autoplay', `--memlog=${SECS}`, `--off=${empty ? ALL_OFF : 'qm'}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; child.stdout.on('data', d => out += d); child.stderr.on('data', d => out += d);
  const t0 = Date.now(); const samples = []; let loadS = null;
  const godotPid = () => tree(child.pid).find(p => { try { return /godot/i.test(readFileSync(`/proc/${p}/comm`, 'utf8')) || /Godot_v/.test(readFileSync(`/proc/${p}/cmdline`, 'utf8')); } catch { return false; } });
  while (Date.now() - t0 < (SECS + 300) * 1000 && child.exitCode === null) {
    if (loadS === null && /READY/.test(out)) loadS = +((Date.now() - t0) / 1000).toFixed(1);
    const gp = godotPid();
    if (gp && loadS !== null) samples.push({ t: +((Date.now() - t0) / 1000).toFixed(1), ...memOf(tree(gp)) });
    await new Promise(r => setTimeout(r, 1000));
  }
  if (child.exitCode === null) child.kill('SIGKILL');
  const engine = [...out.matchAll(/^MEM (.*)$/gm)].map(m => JSON.parse(m[1]));
  return { label: (gl ? 'Godot desktop (Compatibility)' : 'Godot desktop (Forward+)') + (empty ? ' EMPTY SCENE' : ''), loadS, ...(samples.length ? summarize(samples) : {}), engine: engine.at(-1) || null, samples, log: out.split('\n').filter(l => /ERROR|SCRIPT/.test(l)).slice(0, 10) };
}

// --baseline adds an empty-scene run for each renderer: what the engine/browser costs before any game content.
const BASE = !!opt.baseline;
const results = [];
if (ONLY.has('three')) {
  execSync('node build.mjs', { cwd: `${ROOT}/southpark`, stdio: 'ignore', env: { ...process.env, SP_OUT: TMP + '/three/' } });
  if (BASE) {
    const d = TMP + '/empty/'; mkdirSync(d, { recursive: true });
    writeFileSync(d + 'index.html', `<!doctype html><canvas id=c width=${W} height=${H}></canvas><script>const g=document.getElementById('c').getContext('webgl2');(function f(){g.clearColor(.5,.6,.7,1);g.clear(g.COLOR_BUFFER_BIT);requestAnimationFrame(f)})();window.__ready=true</script>`);
    results.push(await browserRun('Chromium with an empty WebGL2 page EMPTY SCENE', d, ''));
  }
  results.push(await browserRun('three.js in Chromium (WebGL2)', TMP + '/three/', `?gl=1&q=${Q}`));
}
if (ONLY.has('godot')) { if (BASE) results.push(await godotDesktopRun(false, true)); results.push(await godotDesktopRun()); }
if (ONLY.has('godotgl')) { if (BASE) results.push(await godotDesktopRun(true, true)); results.push(await godotDesktopRun(true)); }
if (ONLY.has('godotweb') && existsSync(`${ROOT}/southpark-godot/export/web/index.html`)) {
  if (BASE) results.push(await browserRun('Godot web export in Chromium (Compatibility) EMPTY SCENE', `${ROOT}/southpark-godot/export/web/`, `?q=${Q}&off=${ALL_OFF}`));
  results.push(await browserRun('Godot web export in Chromium (Compatibility)', `${ROOT}/southpark-godot/export/web/`, `?q=${Q}&off=qm`));
}
const out = opt.out || TMP + '/memory.json';
mkdirSync(out.replace(/\/[^/]*$/, ''), { recursive: true });
writeFileSync(out, JSON.stringify({ when: new Date().toISOString(), secs: SECS, quality: Q, size: `${W}x${H}`, results }, null, 2));
for (const r of results) console.log(`${r.label}: load ${r.loadS}s · RSS peak ${r.rssPeak} MB avg ${r.rssAvg} · PSS peak ${r.pssPeak} MB avg ${r.pssAvg}` + (r.jsHeapUsedMB != null ? ` · JS heap ${r.jsHeapUsedMB} MB` : '') + (r.engine ? ` · ours ${r.engine.ours_MB.toFixed(0)} MB, pipelines ${r.engine.renderer === 'gl_compatibility' ? 'n/a on GL' : r.engine.pipelines}` : '') + (r.oursMB != null ? ` · ours ${r.oursMB} MB` + (r.wasmMB ? ` (wasm heap ${r.wasmMB})` : '') : '') + (r.errors?.length ? ` · errors: ${r.errors.slice(0, 2).join(' | ')}` : ''));
console.log('written', out);
// Headline: what the game adds over the same engine/browser with an empty scene.
const oursOf = r => r.engine ? r.engine.ours_MB : r.oursMB;
for (const r of results.filter(r => !/EMPTY/.test(r.label))) {
  const base = results.find(b => /EMPTY/.test(b.label) && b.label.split(' EMPTY')[0].replace('Chromium with an empty WebGL2 page', 'three.js in Chromium (WebGL2)') === r.label);
  if (base) console.log(`HEADLINE ${r.label}: game adds ${(oursOf(r) - oursOf(base)).toFixed(0)} MB of its own (ours ${oursOf(r)?.toFixed?.(0)} − empty ${oursOf(base)?.toFixed?.(0)}); whole process ${(r.pssAvg - base.pssAvg).toFixed(0)} MB over empty`);
}

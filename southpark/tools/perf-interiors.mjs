// Interior performance check (phase2/slice1-cafe/PERF-INTERIORS.md): builds the game, then in headless Chromium
// (software rendering: compare runs with each other, never with a real GPU) measures, per backend (WebGPU default
// and ?gl=1), the load time and, for each scene, frame time, draw calls, triangles, JS heap and the GPU memory
// estimate (texture + geometry bytes three.js reports). Scenes that need interiors are skipped on a build without them.
// Usage: node tools/perf-interiors.mjs --label=before [--out=../phase2/slice1-cafe/perf] [--backends=webgpu,webgl2] [--stream]
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { execSync } from 'node:child_process';
const { chromium } = createRequire(import.meta.url)('playwright');
const opt = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith('--')).map(a => { const [k, v] = a.slice(2).split('='); return [k, v ?? '1']; }));
const here = new URL('../', import.meta.url);
const label = opt.label || 'run';
const outDir = new URL((opt.out || '../phase2/slice1-cafe/perf') + '/', here);
await mkdir(outDir, { recursive: true });
const buildDir = new URL('shots/perf-build/', here).pathname;
const t0 = Date.now();
execSync('node build.mjs', { cwd: here, stdio: 'inherit', env: { ...process.env, SP_OUT: buildDir } });
const buildMs = Date.now() - t0;
const { serve } = await import('./serve.mjs');
const { server, url } = await serve(buildDir);
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] });
const backends = (opt.backends || 'webgpu,webgl2').split(',');
const SAMPLE_MS = +(opt.sample || 4000);

// scenes: where the player stands and which way the camera looks. 'door' scenes are relative to a life place's door.
const SCENES = [
  { id: 'street', note: 'eye level on the north sidewalk of South Park St (the spawn point)', spawn: true },
  { id: 'cafe-windows', note: 'across the sidewalk from the café, looking at its windows', door: 'place:cafe', back: 6.5 },
  { id: 'in-cafe', note: 'inside the café, by the counter', inside: 'place:cafe' },
  { id: 'in-flat', note: "inside the Delgados' flat", inside: 'place:delgado-flat' },
  { id: 'in-office', note: 'inside the Halloran Properties office', inside: 'place:halloran-office' },
];

async function measure(page) {
  return page.evaluate(async ms => {
    const times = []; let last = performance.now();
    await new Promise(res => { const t1 = last + ms; const f = now => { times.push(now - last); last = now; if (now < t1) requestAnimationFrame(f); else res(); }; requestAnimationFrame(f); });
    times.shift();
    times.sort((a, b) => a - b);
    const s = window.__stats, fin = window.__finStats || {}, mem = performance.memory || {};
    return {
      frames: times.length, medianMs: +times[Math.floor(times.length / 2)].toFixed(1), p90Ms: +times[Math.floor(times.length * 0.9)].toFixed(1),
      calls: s.calls, triangles: s.triangles, geometries: s.geometries, textures: s.textures,
      heapMB: mem.usedJSHeapSize ? +(mem.usedJSHeapSize / 1048576).toFixed(1) : null,
      texMB: fin.texMB ?? null, geoMB: fin.geoMB ?? null, rts: fin.rts ?? null,
      interiors: window.__game?.interiorStats?.() ?? null,
    };
  }, SAMPLE_MS);
}
async function gc(page) { try { const c = await page.context().newCDPSession(page); await c.send('HeapProfiler.collectGarbage'); await c.detach(); } catch { /* not available */ } }
// performance.memory is rounded and refreshed rarely unless Chrome is launched with extra flags, so it reads the
// same number in every scene; the DevTools protocol gives the exact JS heap, read after a full GC
async function heapMB(page) {
  try { const c = await page.context().newCDPSession(page); await c.send('HeapProfiler.collectGarbage'); const h = await c.send('Runtime.getHeapUsage'); await c.detach(); return +(h.usedSize / 1048576).toFixed(1); } catch { return null; }
}

const report = { label, when: new Date().toISOString(), commit: execSync('git rev-parse --short HEAD', { cwd: here }).toString().trim(), dirty: !!execSync('git status --porcelain -- src ../life', { cwd: here }).toString().trim(), buildMs, sampleMs: SAMPLE_MS, viewport: '1280x720', backends: {} };
for (const be of backends) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  const q = new URLSearchParams({ newgame: '1', lifeseed: '7', q: 'high', ...(be === 'webgl2' ? { gl: '1' } : {}) });
  const ts = Date.now();
  await page.goto(url + '?' + q);
  await page.waitForFunction(() => window.__ready, null, { timeout: 180000 });
  const loadMs = Date.now() - ts;
  await page.waitForTimeout(1500);
  const r = { loadMs, backend: await page.evaluate(() => window.__backend), texGpuMB: await page.evaluate(() => window.__texStats?.gpuMB ?? null), scenes: {}, errors: [] };
  for (const sc of SCENES) {
    const ok = await page.evaluate(sc => {
      const g = window.__game, w = window.__world, cam = window.__cam;
      if (!g) return false;
      if (sc.inside) { if (!g.debugEnter) return false; return g.debugEnter(sc.inside); }
      g.debugLeave?.();
      if (sc.spawn) { const s = w.layout.spawn; w.placePlayer(s.x, s.z, s.heading); cam.yaw = s.heading + Math.PI; cam.pitch = 0.2; return true; }
      const a = g.anchor(sc.door); if (!a) return false;
      const h = Math.atan2(-a.nx, -a.nz);
      w.placePlayer(a.x + a.nx * sc.back, a.z + a.nz * sc.back, h); cam.yaw = h + Math.PI; cam.pitch = 0.12; cam.dist = 4;
      return true;
    }, sc);
    if (!ok) { r.scenes[sc.id] = { skipped: 'no interiors in this build' }; continue; }
    await page.waitForTimeout(2500);
    await gc(page);
    r.scenes[sc.id] = { note: sc.note, ...(await measure(page)) };
    r.scenes[sc.id].heapMB = await heapMB(page);
    // the same viewpoint with every inside hidden: what the insides themselves add (draw calls, triangles)
    const ab = await page.evaluate(async () => {
      const root = window.__interiors?.root; if (!root || !root.children.length) return null;
      const read = () => new Promise(res => requestAnimationFrame(() => requestAnimationFrame(() => res({ calls: window.__stats.calls, triangles: window.__stats.triangles }))));
      const on = await read(); root.visible = false; const off = await read(); root.visible = true; await read();
      return { calls: on.calls - off.calls, triangles: on.triangles - off.triangles, callsHidden: off.calls };
    });
    if (ab) r.scenes[sc.id].interiorsAdd = ab;
    // a frame with no draw calls is a blank screen (headless WebGPU on SwiftShader loses its device): not a result
    if (!r.scenes[sc.id].calls) r.scenes[sc.id] = { note: sc.note, invalid: 'blank frame (0 draw calls): not measurable on this backend headless', errors: errs.slice(0, 3) };
    if (opt.shots) await page.screenshot({ path: new URL(`${label}-${be}-${sc.id}.png`, outDir).pathname });
  }
  if (opt.stream) {
    // walk in and out of several interiors and watch memory: the pool should cap what is loaded
    const seq = await page.evaluate(() => window.__game?.debugSites?.() ?? []);
    const trace = [];
    for (const [i, site] of seq.entries()) {
      const ok = await page.evaluate(s => window.__game.debugEnter(s), site);
      if (!ok) continue;
      await page.waitForTimeout(1800);
      trace.push({ site, heapMB: await heapMB(page), ...(await page.evaluate(() => ({ geoMB: window.__finStats?.geoMB, geometries: window.__stats.geometries, calls: window.__stats.calls, interiors: window.__game.interiorStats() }))) });
    }
    await page.evaluate(() => window.__game.debugLeave?.());
    await page.waitForTimeout(2500);
    trace.push({ site: 'street (after)', heapMB: await heapMB(page), ...(await page.evaluate(() => ({ geoMB: window.__finStats?.geoMB, geometries: window.__stats.geometries, calls: window.__stats.calls, interiors: window.__game.interiorStats() }))) });
    r.stream = trace;
  }
  r.errors = [...new Set(errs)].slice(0, 10);
  report.backends[be] = r;
  await page.close();
}
await browser.close();
server.close();
// the life simulation's step cost (node, no view): see life/tools/bench-step.mjs
try { report.life = JSON.parse(execSync('node ../life/tools/bench-step.mjs --json', { cwd: here }).toString()); } catch (e) { report.life = { error: e.message }; }
await writeFile(new URL(label + '.json', outDir), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));

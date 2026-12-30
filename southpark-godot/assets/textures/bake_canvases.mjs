// TEXTURES builder: bakes the procedural canvases of the three.js library (southpark/src/view/textures.mjs) into PNGs
// for the Godot port, by running that file's own drawing code in headless Chromium. Same pixels as the web build,
// and Godot imports them VRAM-compressed (the JS build kept them as uncompressed canvases).
// Usage (from southpark-godot/): node assets/textures/bake_canvases.mjs   → assets/textures/gen/{high,low}/*.png, env.hdr, atlas.json
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
const here = new URL('./', import.meta.url).pathname;
const repo = new URL('../../../', import.meta.url).pathname;
const js = repo + 'southpark/';
const req = createRequire(js + 'tools/x.js');
const { build } = req('esbuild');
const { chromium } = req('playwright');
const tmp = here + '.bake/';
mkdirSync(tmp, { recursive: true });
writeFileSync(tmp + 'entry.mjs', `
import * as T0 from 'three/webgpu';
import { createTextureLibrary } from ${JSON.stringify(js + 'src/view/textures.mjs')};
const rec = [];
class CanvasTexture extends T0.CanvasTexture { constructor(c, ...a) { super(c, ...a); rec.push({ t: this, c }); } }
class DataTexture extends T0.DataTexture { constructor(...a) { super(...a); if (this.type === T0.HalfFloatType) rec.push({ t: this, hdr: true }); } }
window.bake = async (q, ORDER) => {
  rec.length = 0;
  const lib = await createTextureLibrary({ ...T0, CanvasTexture, DataTexture }, null, q);
  const canv = rec.filter(r => !r.hdr), env = rec.find(r => r.hdr);
  if (canv.length !== ORDER.length) return { error: 'canvas count ' + canv.length + ' != ' + ORDER.length + ': textures.mjs changed, update ORDER' };
  const by = Object.fromEntries(ORDER.map((n, i) => [n, canv[i].c]));
  const imgs = {};
  for (const n of ORDER) {
    if (n.endsWith('_a')) continue;
    let c = by[n];
    if (n.startsWith('card_')) { // colour in RGB, coverage (the alpha canvas's red) in A
      const m = document.createElement('canvas'); m.width = c.width; m.height = c.height;
      const x = m.getContext('2d'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height); const a = by[n + '_a'].getContext('2d').getImageData(0, 0, c.width, c.height).data;
      for (let i = 0; i < a.length; i += 4) d.data[i + 3] = a[i];
      x.putImageData(d, 0, 0); c = m;
    }
    imgs[n] = c.toDataURL('image/png');
  }
  const f = new Float32Array(env.t.image.data.length); env.t.image.data.forEach((v, i) => { f[i] = T0.DataUtils.fromHalfFloat(v); });
  let bin = ''; const u8 = new Uint8Array(f.buffer); for (let i = 0; i < u8.length; i += 8192) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 8192));
  const A = lib.atlas;
  return { imgs, env: { w: env.t.image.width, h: env.t.image.height, b64: btoa(bin) }, atlas: { signs: A.signs.cells, windowLit: A.windowLit, groundDecals: A.groundDecals, wallDecals: A.wallDecals, manhole: A.manhole, stormDrain: A.stormDrain, plate: A.plate, puddle: A.puddle } };
};`);
await build({ entryPoints: [tmp + 'entry.mjs'], bundle: true, format: 'esm', outfile: tmp + 'b.js', nodePaths: [js + 'node_modules'], logLevel: 'error' });
writeFileSync(tmp + 'index.html', '<script type="module" src="b.js"></script>');
const { serve } = await import(js + 'tools/serve.mjs');
const { server, url } = await serve(tmp);
const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto(url);
await page.waitForFunction(() => window.bake);
// canvas creation order in textures.mjs (CanvasTexture constructor calls); n = normal map, card = colour+alpha pair
const ORDER = ['swdetail', 'mark', 'crosswalk', 'manhole', 'manhole_n', 'stormdrain', 'stormdrain_n', 'ground_decals', 'wall_decals', 'ripple_n',
  'windows', 'storefront', 'awning', 'signs', 'signs_em', 'wood', 'wood_n', 'card_plane', 'card_plane_a', 'card_ficus', 'card_ficus_a', 'card_bare', 'card_bare_a',
  'plate', 'cloth_n', 'cloth', 'denim', 'denim_n'];
function rgbe(w, h, f) { // Radiance .hdr (flat RLE-free scanlines), row 0 = top = straight up
  const head = Buffer.from(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${h} +X ${w}\n`);
  const b = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const src = ((h - 1 - y) * w + x) * 4; const r = f[src], g = f[src + 1], bl = f[src + 2]; const m = Math.max(r, g, bl); const o = (y * w + x) * 4;
    if (m < 1e-32) continue; const e = Math.ceil(Math.log2(m) + 1e-9); const s = 256 / 2 ** e; const k = m * s >= 256 ? s / 2 : s;
    b[o] = r * k; b[o + 1] = g * k; b[o + 2] = bl * k; b[o + 3] = e + 128 + (m * s >= 256 ? 1 : 0);
  }
  return Buffer.concat([head, b]);
}
const gen = here + 'gen/';
for (const q of ['high', 'low']) {
  const O = q === 'low' ? ORDER.filter(n => !['stormdrain_n', 'wood_n', 'denim_n'].includes(n)) : ORDER; // LOW skips these normal canvases
  const r = await page.evaluate(([q, O]) => window.bake(q, O), [q, O]);
  if (r.error) throw new Error(r.error);
  const dir = gen + q + '/'; rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
  for (const [n, d] of Object.entries(r.imgs)) writeFileSync(dir + n + '.png', Buffer.from(d.split(',')[1], 'base64'));
  const fb = Buffer.from(r.env.b64, 'base64'); const f = new Float32Array(fb.buffer, fb.byteOffset, fb.length / 4);
  writeFileSync(dir + 'env.hdr', rgbe(r.env.w, r.env.h, f));
  writeFileSync(dir + 'atlas.json', JSON.stringify(r.atlas, null, 1));
  console.log(q, Object.keys(r.imgs).length, 'images + env', r.env.w + 'x' + r.env.h);
}
await browser.close(); server.close();
rmSync(tmp, { recursive: true, force: true });

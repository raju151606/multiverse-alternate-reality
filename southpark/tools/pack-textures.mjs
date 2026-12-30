// TEXTURES builder: pack the Poly Haven sources (assets-src/polyhaven, see fetch-textures.mjs) into
// GPU-compressed KTX2 files in public/assets/tex/ (committed), plus manifest.json and CREDITS.md,
// and copy the Basis transcoder into public/assets/basis/.
//
// Per set it writes three files (all with full mip chains):
//   <id>_c.ktx2    colour, ETC1S (sRGB). Poly Haven AO is baked in (multiplied) so creases read without AO maps.
//   <id>_n.ktx2    OpenGL normal map: UASTC + RDO + zstd for hero sets, ETC1S normal-map mode otherwise.
//   <id>_orh.ktx2  linear ETC1S: R = ambient occlusion, G = roughness, B = height (displacement, 0.5 when none).
// Offline procedural extras: sidewalk expansion joints every 1.5 m (colour, normal, height) and 90° rotation
// of planks into horizontal siding (normal vectors are rotated too).
//
// Encoder: npm `ktx2-encoder` (Basis Universal wasm) + `sharp`, installed on first run into the gitignored
// assets-src/.tools/ so package.json is untouched. Usage: node tools/pack-textures.mjs [--force] [id ...]
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile, readFile, stat, cp } from 'node:fs/promises';
import { join } from 'node:path';
import { SETS, MAPS } from './texture-sets.mjs';

const here = new URL('..', import.meta.url).pathname;
const src = join(here, 'assets-src/polyhaven');
const toolsDir = join(here, 'assets-src/.tools');
const out = join(here, 'public/assets/tex');
const args = process.argv.slice(2);
const force = args.includes('--force');
const only = args.filter(a => !a.startsWith('--'));
const exists = p => stat(p).then(() => true, () => false);
const PINNED = { ktx2: '0.6.0', sharp: '0.35.6' }; // exact tool versions (bump deliberately: output bytes change)
// encoder settings; any change to these or to a set's entry in texture-sets.mjs triggers a repack of that set
const ENC = {
  colour: (size) => ({ isUASTC: false, qualityLevel: size > 1024 ? 80 : 110, isPerceptual: true, isSetKTX2SRGBTransferFunc: true }),
  normalHero: { isUASTC: true, isNormalMap: true, needSupercompression: true, enableRDO: true, rdoQualityLevel: 4, isPerceptual: false },
  normal: { isUASTC: false, isNormalMap: true, qualityLevel: 200, isPerceptual: false },
  orh: { isUASTC: false, qualityLevel: 128, isPerceptual: false, isSetKTX2SRGBTransferFunc: false },
  aoBake: 0.55, joint: { halfW: 0.006, margin: 0.03, groove: 0.012, heightHalfW: 0.008 },
};
const { createHash } = await import('node:crypto');
const settingsHash = (s, src) => createHash('sha1').update(JSON.stringify({ s, src, ENC: { ...ENC, colour: ENC.colour(s.size) }, PINNED, v: 2 })).digest('hex').slice(0, 12);
let oldManifest = {}; try { oldManifest = JSON.parse(await readFile(join(here, 'public/assets/tex/manifest.json'), 'utf8')); } catch {}

if (!(await exists(join(toolsDir, 'node_modules/ktx2-encoder')))) {
  await mkdir(toolsDir, { recursive: true });
  await writeFile(join(toolsDir, 'package.json'), '{"name":"sp-tex-tools","private":true,"type":"module"}\n');
  execSync(`npm install --no-audit --no-fund --save-exact ktx2-encoder@${PINNED.ktx2} sharp@${PINNED.sharp}`, { cwd: toolsDir, stdio: 'inherit' });
}
const sharp = createRequire(join(toolsDir, 'x.js'))('sharp');
const { encodeToKTX2 } = await import(join(toolsDir, 'node_modules/ktx2-encoder/dist/node/index.js'));

await mkdir(out, { recursive: true });
await mkdir(join(here, 'public/assets/basis'), { recursive: true });
for (const f of ['basis_transcoder.js', 'basis_transcoder.wasm'])
  await cp(join(here, 'node_modules/three/examples/jsm/libs/basis', f), join(here, 'public/assets/basis', f));

async function load(file, size, rot) {
  let img = sharp(file).resize(size, size, { kernel: 'lanczos3' });
  if (rot) img = img.rotate(90);
  const { data, info } = await img.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data: new Uint8Array(data) };
}
async function encode(img, opts) {
  // the Basis wasm prints progress to stdout: silence it
  const w = process.stdout.write, l = console.log;
  process.stdout.write = () => true; console.log = () => {};
  try { return await encodeToKTX2(new Uint8Array(1), { generateMipmap: true, ...opts, imageDecoder: async () => img }); }
  finally { process.stdout.write = w; console.log = l; }
}
// distance (px) to the nearest tile edge, for joints baked at u=0 / v=0 (they wrap when tiled)
const edgeDist = (i, n) => Math.min(i + 0.5, n - i - 0.5);
// joint profile: 1 at the joint centre, 0 outside. Physical widths in metres over a 1.5 m tile.
function jointMask(x, y, n, tileM, halfW) {
  const px = halfW / tileM * n;
  const d = Math.min(edgeDist(x, n), edgeDist(y, n));
  return Math.max(0, 1 - d / px);
}

const manifest = { version: 2, generated: 'tools/pack-textures.mjs', tools: PINNED, sets: {} };
let total = 0;
for (const s of SETS) {
  const dir = join(src, s.id);
  const info = JSON.parse(await readFile(join(dir, 'info.json'), 'utf8'));
  const tileM = s.tile ?? +(info.dimensions[0] / 1000).toFixed(3);
  const files = { c: `${s.id}_c.ktx2`, n: `${s.id}_n.ktx2`, orh: `${s.id}_orh.ktx2` };
  const entry = { name: info.name, tile: tileM, size: s.size, nsize: s.nsize, rsize: s.rsize, files, height: !!s.disp, url: `https://polyhaven.com/a/${s.id}`, licence: 'CC0', authors: Object.keys(info.authors || {}), use: s.use };
  manifest.sets[s.id] = entry;
  { // source file md5s from Poly Haven's files.json: a repack is reproducible only from these exact jpgs
    const pf = JSON.parse(await readFile(join(dir, 'files.json'), 'utf8'));
    entry.source = {};
    for (const [key, apiName] of Object.entries(MAPS)) { const f = pf[apiName]?.[s.res]?.jpg; if (f && (key !== 'disp' || s.disp)) entry.source[key] = { res: s.res, md5: f.md5 }; }
  }
  { // mean colour (sRGB 0–1) so the runtime can tint each set to the rulebook palette (§6)
    const st = await sharp(join(dir, 'diff.jpg')).resize(64, 64).stats();
    entry.mean = st.channels.slice(0, 3).map(c => +(c.mean / 255).toFixed(4));
  }
  // ---- colour (AO baked); built before the skip check so meanPacked is always fresh ----
  const c = await load(join(dir, 'diff.jpg'), s.size, s.rot);
  const armC = await load(join(dir, 'arm.jpg'), s.size, s.rot);
  const acc = [0, 0, 0];
  for (let y = 0, i = 0; y < c.height; y++) for (let x = 0; x < c.width; x++, i += 4) {
    let k = 1 - ENC.aoBake * (1 - armC.data[i] / 255);
    if (s.joints) {
      const j = jointMask(x, y, c.width, tileM, ENC.joint.halfW), margin = jointMask(x, y, c.width, tileM, ENC.joint.margin);
      k *= (1 - 0.6 * j) * (1 + 0.05 * (margin > 0 && j === 0 ? 1 : 0)); // dark joint, slightly lighter tooled margin
    }
    for (let ch = 0; ch < 3; ch++) acc[ch] += (c.data[i + ch] = Math.min(255, c.data[i + ch] * k));
  }
  // mean of what the GPU actually samples (sRGB 0–1); the runtime tints against this one
  entry.meanPacked = acc.map(v => +(v / (c.width * c.height) / 255).toFixed(4));

  entry.settings = settingsHash(s, entry.source);
  const same = oldManifest.sets?.[s.id]?.settings === entry.settings && (await exists(join(out, files.orh)));
  const skip = !force && (only.length ? !only.includes(s.id) : same);
  const sizes = async () => { entry.bytes = {}; for (const [k, f] of Object.entries(files)) total += (entry.bytes[k] = (await stat(join(out, f))).size); };
  if (skip) { await sizes(); continue; }
  const t0 = Date.now();
  const cK = await encode(c, ENC.colour(s.size));

  // ---- normal ----
  const n = await load(join(dir, 'nor_gl.jpg'), s.nsize, s.rot);
  for (let y = 0, i = 0; y < n.height; y++) for (let x = 0; x < n.width; x++, i += 4) {
    let nx = n.data[i] / 127.5 - 1, ny = n.data[i + 1] / 127.5 - 1, nz = n.data[i + 2] / 127.5 - 1;
    if (s.rot) { const t = nx; nx = ny; ny = -t; } // content rotated 90° clockwise: rotate the vectors with it
    if (s.joints) { // V-groove: slopes face into the joint (whiteout blend with the photo normal)
      const px = ENC.joint.groove / tileM * n.width;
      const dx = edgeDist(x, n.width), dy = edgeDist(y, n.height);
      if (dx < px) { const sgn = x < n.width / 2 ? 1 : -1; nx += sgn * 0.8 * (1 - dx / px); }
      if (dy < px) { const sgn = y < n.height / 2 ? -1 : 1; ny += sgn * 0.8 * (1 - dy / px); } // image rows go down, GL green goes up
    }
    const l = Math.hypot(nx, ny, nz) || 1;
    n.data[i] = (nx / l * 0.5 + 0.5) * 255; n.data[i + 1] = (ny / l * 0.5 + 0.5) * 255; n.data[i + 2] = (nz / l * 0.5 + 0.5) * 255;
  }
  const nK = await encode(n, s.hero ? ENC.normalHero : ENC.normal);

  // ---- ORH: AO, roughness, height ----
  const a = await load(join(dir, 'arm.jpg'), s.rsize, s.rot);
  const h = s.disp ? await load(join(dir, 'disp.jpg'), s.rsize, s.rot) : null;
  for (let y = 0, i = 0; y < a.height; y++) for (let x = 0; x < a.width; x++, i += 4) {
    let hv = h ? h.data[i] : 128, r = a.data[i + 1];
    if (s.joints) { const j = jointMask(x, y, a.width, tileM, ENC.joint.heightHalfW); hv *= 1 - 0.8 * j; r = Math.min(255, r + 25 * j); }
    a.data[i + 2] = hv; a.data[i + 1] = r; a.data[i + 3] = 255;
  }
  const oK = await encode(a, ENC.orh);

  await writeFile(join(out, files.c), cK); await writeFile(join(out, files.n), nK); await writeFile(join(out, files.orh), oK);
  const kb = (cK.length + nK.length + oK.length) / 1024;
  await sizes();
  console.log(`[pack] ${s.id.padEnd(32)} c ${(cK.length / 1024).toFixed(0)} KB  n ${(nK.length / 1024).toFixed(0)} KB  orh ${(oK.length / 1024).toFixed(0)} KB  = ${kb.toFixed(0)} KB  (${Date.now() - t0} ms)`);
}
manifest.totalBytes = total;
await writeFile(join(out, 'manifest.json'), JSON.stringify(manifest, null, 1) + '\n');

const credits = ['# Texture credits', '', 'All photo textures are from [Poly Haven](https://polyhaven.com) and are licensed **CC0** (public domain); no attribution is required, but we list them anyway.',
  'They are re-encoded to KTX2 by `tools/pack-textures.mjs` (sources fetched by `tools/fetch-textures.mjs`). Atlases (signs, lit windows, ground decals, wall grime) and markings are procedural, drawn in `src/view/textures.mjs`.', '',
  '| Poly Haven id | Name | Authors | Used for | Source | Licence |', '|---|---|---|---|---|---|',
  ...Object.entries(manifest.sets).map(([id, e]) => `| \`${id}\` | ${e.name} | ${e.authors.join(', ')} | ${e.use} | ${e.url} | CC0 |`), ''];
await writeFile(join(out, 'CREDITS.md'), credits.join('\n'));
console.log(`[pack] total ${(total / 1024 / 1024).toFixed(2)} MB → ${out}`);

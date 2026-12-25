// TEXTURES builder owns this file: the material library (RULEBOOK §10, §11, §7a layers 2, 3, 6, 7, 11).
//
//   const tex = await createTextureLibrary(THREE, renderer, quality)
//   → { mat, tex, atlas, tile, uniforms, envMap, makeCanvasTexture, makeSignAtlas, triplanar, makeWater, setEnvMap, stats }
//
// LOADING: async. The library downloads its KTX2 sets (public/assets/tex, packed by tools/pack-textures.mjs)
// in parallel, waits for them (a failed file falls back to a flat placeholder, never blocks), then builds every
// material, so everything is fully textured before the first frame. `mat` is a Proxy: asking for an unknown
// name warns once and returns magenta.
//
// UVs ARE IN METRES (§10). Tiling materials scale UVs in their TSL nodes by 1/tile, where tile is the Poly Haven
// physical size (or ours). `lib.tile[name]` lists every tile size in metres. Builders never scale textures.
// Ground: U/V = world X/Z or along/across the road (both fine; sidewalk joints sit at multiples of 1.5 m in U and V).
// Walls: U = horizontal metres along the facade, V = height in metres, V up (siding boards, brick courses run along U).
// Atlas materials (windowLit, signs, groundDecals, wallDecals, manhole, stormDrain, puddle, plate, foliage cards)
// use 0–1 UVs inside a cell; cell rectangles are in `lib.atlas.<name>` as [u0, v0, u1, v1] (already inset).
//
// TINTING (§10): carPaint, cloth, skin, awning, woodSiding, paint* are white-based. InstancedMesh.setColorAt or
// vertex colours (woodSiding/awningVC have vertexColors: true; use woodSidingPlain/awning without vertex colours).
// signalLamp, streetLamp, headlight, taillight: emissive colour = instance/vertex colour × emissiveIntensity, so one
// material serves red/amber/green heads (set a dark colour for "off").
//
// EMISSIVES (layer 11): windowLit, storefrontGlass, signs, signalLamp, streetLamp, headlight, taillight all honour
// `material.emissiveIntensity` (finishing drives it with the clock). `lib.emissives` lists them.
//
// SHARED UNIFORMS: lib.uniforms.wetness (0..1, default 0.35, January damp) darkens and glosses every ground PBR
// material; finishing may animate it. Water materials expose material.userData.uniforms {flowDir, flowSpeed, ripple}.
// No onBeforeCompile / ShaderMaterial anywhere: all custom shading is TSL node materials (§10).
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import {
  Fn, uv, vec2, vec3, vec4, float, texture, uniform, materialColor, materialEmissive, normalMap, bumpMap,
  mx_noise_float, positionWorld, normalWorld, parallaxDirection, triplanarTexture, mix, smoothstep, clamp, select,
  floor, fract, min, max, time, diffuseColor, length, abs, sin, dot,
} from 'three/tsl';
import { makeRng } from '../sim/rng.mjs';
import { nameOf } from '../sim/names.mjs';
import manifest from '../../public/assets/tex/manifest.json';

// ---------------------------------------------------------------- small CPU noise for canvas atlases
function hash2(i, j, s) {
  let h = (Math.imul(i | 0, 374761393) + Math.imul(j | 0, 668265263) + Math.imul(s | 0, 1274126177)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1103515245); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
const sm = t => t * t * (3 - 2 * t);
/** tileable value noise (period p lattice cells), x,y in cell units */
function vnoise(x, y, p, s) {
  const xi = Math.floor(x), yi = Math.floor(y), fx = sm(x - xi), fy = sm(y - yi);
  const w = i => ((i % p) + p) % p;
  const a = hash2(w(xi), w(yi), s), b = hash2(w(xi + 1), w(yi), s), c = hash2(w(xi), w(yi + 1), s), d = hash2(w(xi + 1), w(yi + 1), s);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}
function fbm(x, y, p, s, oct = 4) {
  let v = 0, amp = 0.5, tot = 0;
  for (let o = 0; o < oct; o++) { v += vnoise(x, y, p, s + o * 17) * amp; tot += amp; x *= 2; y *= 2; p *= 2; amp *= 0.5; }
  return v / tot;
}
const clamp01 = x => (x < 0 ? 0 : x > 1 ? 1 : x);

export async function createTextureLibrary(THREE, renderer, quality = 'high') {
  const T0 = performance.now();
  const LOW = quality === 'low', HIGH = quality === 'high';
  const aniso = HIGH ? 8 : LOW ? 2 : 4;
  const C = (n) => (LOW ? n >> 1 : n); // canvas size by tier
  const stats = { ms: 0, loadMs: 0, buildMs: 0, downloadBytes: 0, gpuBytes: 0, textures: 0, failed: [] };
  const rngFor = s => makeRng('tex:' + s);
  const mats = {};
  const tile = {};
  const atlas = {};
  const emissives = [];
  const uniforms = { wetness: uniform(0.35) };

  // ------------------------------------------------------------ texture helpers
  const isWebGPU = !!renderer?.backend?.isWebGPUBackend;
  function track(t, w, h, bpp) { stats.textures++; stats.gpuBytes += w * h * bpp * 4 / 3; return t; }
  function makeCanvas(w, h) {
    const c = typeof OffscreenCanvas !== 'undefined' && !isWebGPU ? document.createElement('canvas') : document.createElement('canvas');
    c.width = w; c.height = h; return c;
  }
  /** Contract helper: draw(ctx, w, h) on a canvas → CanvasTexture. opts.tile (metres) sets repeat = 1/tile. */
  function makeCanvasTexture(w, h, draw, { repeat = true, srgb = true, tile: tl = null } = {}) {
    const c = makeCanvas(w, h);
    draw(c.getContext('2d', { willReadFrequently: false }), w, h);
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.anisotropy = aniso;
    if (tl) t.repeat.set(1 / (Array.isArray(tl) ? tl[0] : tl), 1 / (Array.isArray(tl) ? tl[1] : tl));
    return track(t, w, h, 4);
  }
  /** per-pixel canvas fill: fn(x, y) → [r, g, b, a] in 0..255 */
  function pixelTexture(w, h, fn, opts) {
    return makeCanvasTexture(w, h, (ctx) => {
      const img = ctx.createImageData(w, h), d = img.data;
      for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 4) {
        const p = fn(x, y); d[i] = p[0]; d[i + 1] = p[1]; d[i + 2] = p[2]; d[i + 3] = p[3] ?? 255;
      }
      ctx.putImageData(img, 0, 0);
    }, opts);
  }
  /** height function (tileable) → tangent-space normal map canvas (OpenGL convention, V up = canvas up) */
  function normalTexture(w, h, height, strength = 2) {
    const H = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) H[y * w + x] = height(x, y);
    return pixelTexture(w, h, (x, y) => {
      const l = H[y * w + ((x - 1 + w) % w)], r = H[y * w + ((x + 1) % w)];
      const up = H[((y - 1 + h) % h) * w + x], dn = H[((y + 1) % h) * w + x];
      let nx = (l - r) * strength, ny = (dn - up) * strength, nz = 1; // canvas rows go down, GL V goes up
      const k = 1 / Math.hypot(nx, ny, nz);
      return [(nx * k * 0.5 + 0.5) * 255, (ny * k * 0.5 + 0.5) * 255, (nz * k * 0.5 + 0.5) * 255, 255];
    }, { srgb: false });
  }
  function flat(color, srgb = true) {
    const t = new THREE.DataTexture(new Uint8Array(color), 1, 1);
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.needsUpdate = true; return t;
  }

  // ------------------------------------------------------------ KTX2 sets (Poly Haven CC0)
  const base = new URL('assets/', typeof location !== 'undefined' ? location.href : 'http://localhost/');
  const ktx2 = new KTX2Loader().setTranscoderPath(new URL('basis/', base).href);
  try { ktx2.detectSupport(renderer); } catch (e) { console.warn('[tex] KTX2 detectSupport failed', e); }
  const sets = {};
  const tLoad = performance.now();
  const fmtBpp = (t) => {
    const f = t.format;
    if (f === THREE.RGBAFormat) return 4;
    if ([THREE.RGB_ETC1_Format, THREE.RGB_ETC2_Format, THREE.RGBA_S3TC_DXT1_Format, THREE.RGB_S3TC_DXT1_Format, THREE.RGB_PVRTC_4BPPV1_Format].includes(f)) return 0.5;
    return 1;
  };
  async function loadKTX2(file, srgb, fallback) {
    try {
      const url = new URL('tex/' + file, base).href;
      const t = await ktx2.loadAsync(url);
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = aniso;
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.needsUpdate = true;
      const w = t.image?.width || 1024, h = t.image?.height || 1024;
      track(t, w, h, fmtBpp(t));
      return t;
    } catch (e) {
      stats.failed.push(file); console.warn('[tex] could not load', file, e?.message || e);
      return flat(fallback, srgb);
    }
  }
  await Promise.all(Object.entries(manifest.sets).map(async ([id, e]) => {
    const [c, n, orh] = await Promise.all([
      loadKTX2(e.files.c, true, [128, 128, 128, 255]),
      LOW ? Promise.resolve(null) : loadKTX2(e.files.n, false, [128, 128, 255, 255]),
      loadKTX2(e.files.orh, false, [255, 200, 128, 255]),
    ]);
    sets[id] = { c, n, orh, tile: e.tile, height: e.height };
    if (e.bytes) stats.downloadBytes += e.bytes.c + e.bytes.orh + (LOW ? 0 : e.bytes.n);
  }));
  if (!stats.downloadBytes) stats.downloadBytes = manifest.totalBytes;
  stats.loadMs = Math.round(performance.now() - tLoad);
  const tBuild = performance.now();

  // ------------------------------------------------------------ TSL building blocks
  /** world-space macro variation, kills tiling: returns a multiplier node around 1 */
  const macro = (amt, scale, stretchY = 1) => mx_noise_float(positionWorld.mul(vec3(scale, scale * stretchY, scale))).mul(amt).add(1);
  /** vertical soot / rain streaks for walls: 0..1 mask, darker toward streak centres */
  const streaks = (scale = 0.7) => smoothstep(0.15, 0.85, mx_noise_float(positionWorld.mul(vec3(scale, scale * 0.08, scale))).mul(0.5).add(0.5)
    .mul(mx_noise_float(positionWorld.mul(vec3(0.05, 0.05, 0.05))).mul(0.5).add(0.6)));

  const configs = {};
  /** linear tint that maps a set's mean colour onto a rulebook palette colour (§6); keeps the photo's own variation */
  function tintFor(setId, target, k = 1) {
    const mean = manifest.sets[setId]?.mean; const c = new THREE.Color(target);
    if (!mean) return c;
    const lin = v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return new THREE.Color().setRGB(...[c.r, c.g, c.b].map((t, i) => Math.min(4, (t / Math.max(0.01, lin(mean[i]))) ** k)), THREE.LinearSRGBColorSpace);
  }
  const colorOf = (setId, o) => (o.target ? tintFor(setId, o.target, o.tintK ?? 1) : new THREE.Color(o.tint ?? 0xffffff));
  /**
   * Poly Haven PBR material. o: { tint, tile, rough (mul), roughAdd, metal, normal (scale), parallax (m),
   * macro: [amt, scale, stretchY], soot (0..1), wet (true = follows uniforms.wetness), vertexColors, side }
   */
  function pbr(name, setId, o = {}) {
    configs[name] = { setId, o };
    const S = sets[setId];
    const tileM = o.tile ?? S.tile;
    tile[name] = tileM;
    const m = new THREE.MeshStandardNodeMaterial({ color: colorOf(setId, o), roughness: 1, metalness: o.metal ?? 0, vertexColors: !!o.vertexColors, side: o.side ?? THREE.FrontSide });
    m.name = name;
    let uvN = uv().mul(1 / tileM);
    if (o.parallax && S.height && !LOW) {
      const h = texture(S.orh, uvN).b;
      const V = parallaxDirection.normalize();
      uvN = uvN.add(V.xy.div(max(V.z, 0.3)).mul(h.sub(0.5).mul(o.parallax / tileM)));
    }
    const orh = texture(S.orh, uvN);
    let col = texture(S.c, uvN).rgb.mul(materialColor);
    if (o.macro) col = col.mul(macro(...o.macro));
    if (o.soot) col = col.mul(float(1).sub(streaks().mul(o.soot)));
    let rough = orh.g.mul(o.rough ?? 1).add(o.roughAdd ?? 0);
    if (o.wet) {
      const w = uniforms.wetness.mul(mx_noise_float(positionWorld.mul(0.09)).mul(0.35).add(0.75)).clamp(0, 1);
      col = col.mul(mix(float(1), float(0.62), w));
      rough = rough.mul(mix(float(1), float(0.45), w));
    }
    m.colorNode = col;
    m.roughnessNode = clamp(rough, 0.03, 1);
    m.aoNode = mix(float(1), orh.r, 0.6);
    if (S.n && !LOW) m.normalNode = normalMap(texture(S.n, uvN), vec2(o.normal ?? 1));
    m.userData.tile = tileM; m.userData.set = setId;
    return (mats[name] = m);
  }

  /** world-space triplanar version of a PBR material (no UVs needed, never stretches). Cached per name. */
  const triCache = {};
  function triplanar(name, extra = {}) {
    if (triCache[name]) return triCache[name];
    const cfg = configs[name];
    if (!cfg) { console.warn('[tex] triplanar: no PBR set behind', name); return mat[name]; }
    const S = sets[cfg.setId], o = { ...cfg.o, ...extra };
    const sc = float(1 / (o.tile ?? S.tile));
    const m = new THREE.MeshStandardNodeMaterial({ color: colorOf(cfg.setId, o), roughness: 1, metalness: o.metal ?? 0, vertexColors: !!o.vertexColors });
    m.name = name + 'Tri';
    let col = triplanarTexture(texture(S.c), null, null, sc, positionWorld, normalWorld).rgb.mul(materialColor);
    if (o.macro) col = col.mul(macro(...o.macro));
    if (o.soot) col = col.mul(float(1).sub(streaks().mul(o.soot)));
    const orh = triplanarTexture(texture(S.orh), null, null, sc, positionWorld, normalWorld);
    m.colorNode = col;
    m.roughnessNode = clamp(orh.g.mul(o.rough ?? 1).add(o.roughAdd ?? 0), 0.03, 1);
    m.aoNode = mix(float(1), orh.r, 0.6);
    if (!LOW) m.normalNode = bumpMap(S.height ? orh.b : dot(col, vec3(0.3, 0.6, 0.1)), float(S.height ? 1.5 : 0.6));
    return (triCache[name] = m);
  }

  // ================================================================ GROUND
  pbr('asphalt', 'clean_asphalt', { target: '#3a3a3c', macro: [0.14, 0.06], wet: true, normal: 0.9 });
  pbr('asphaltWorn', 'asphalt_02', { target: '#4a4846', macro: [0.16, 0.05], wet: true, normal: 1.0 });
  pbr('asphaltPatch', 'tarred_gravel', { target: '#2e2e30', macro: [0.08, 0.1], wet: true, rough: 0.95 });
  pbr('sidewalk', 'brushed_concrete_03', { target: '#a9a49a', macro: [0.12, 0.08], wet: true, parallax: 0.004 });
  pbr('curb', 'brushed_concrete_03', { target: '#b5b0a5', macro: [0.1, 0.3], wet: true });
  pbr('gutter', 'brushed_concrete_03', { target: '#77726a', macro: [0.18, 0.25], wet: true, rough: 0.75 });
  pbr('lotPaving', 'cracked_concrete', { target: '#8d887e', macro: [0.15, 0.06], wet: true });
  pbr('lawn', 'leafy_grass', { target: '#5d7a3a', macro: [0.2, 0.08] });
  pbr('lawnDry', 'leafy_grass', { target: '#8a8a52', macro: [0.15, 0.1], tile: 2.3 });
  pbr('path', 'stadium_limestone_gravel_floor', { target: '#b8a27c', macro: [0.12, 0.12], wet: true });

  // wet asphalt with standing water in the low spots (layer 7)
  {
    const S = sets.clean_asphalt, k = 1 / S.tile;
    tile.wetAsphalt = S.tile;
    const m = new THREE.MeshStandardNodeMaterial({ color: tintFor('clean_asphalt', '#3a3a3c'), roughness: 1, metalness: 0 });
    m.name = 'wetAsphalt';
    const uvN = uv().mul(k);
    const pm = smoothstep(0.25, 0.55, mx_noise_float(positionWorld.mul(vec3(0.16, 0, 0.16))).add(mx_noise_float(positionWorld.mul(0.7)).mul(0.25)));
    m.colorNode = texture(S.c, uvN).rgb.mul(materialColor).mul(mix(float(0.72), float(0.5), pm)).mul(macro(0.1, 0.05));
    m.roughnessNode = mix(texture(S.orh, uvN).g.mul(0.32), float(0.025), pm);
    if (S.n && !LOW) m.normalNode = normalMap(texture(S.n, uvN), vec2(mix(float(0.7), float(0.04), pm)));
    mats.wetAsphalt = m;
  }

  // ---- road markings: worn thermoplastic, white-based, 2 m tile (alpha = paint coverage) ----
  function markingTexture(seed, wear) {
    const N = C(256);
    return pixelTexture(N, N, (x, y) => {
      const u = x / N * 4, v = y / N * 4;
      const n = fbm(u, v, 4, seed, 4), pit = hash2(x, y, seed);
      const track = wear > 0.4 ? fbm(u * 0.25, v * 3, 1, seed + 9, 3) : 0; // wheel-path wear stretched along V
      let a = clamp01((n - wear * 0.55 - track * wear * 0.6) * 4 + 0.8);
      if (pit > 0.985) a *= 0.2;
      const g = 225 + 25 * fbm(u * 2, v * 2, 8, seed + 3, 2) - 30 * (1 - a);
      return [g, g, g * 0.98, a * 255];
    }, { srgb: true });
  }
  function marking(name, color, mapT) {
    const m = new THREE.MeshStandardNodeMaterial({ color, roughness: 0.55, metalness: 0, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
    m.name = name;
    const t = texture(mapT, uv().mul(0.5));
    m.colorNode = t.rgb.mul(materialColor).mul(macro(0.12, 0.2));
    m.opacityNode = t.a;
    m.roughnessNode = mix(float(0.75), float(0.4), uniforms.wetness);
    tile[name] = 2;
    return (mats[name] = m);
  }
  const markTex = markingTexture(11, 0.25), xwalkTex = markingTexture(23, 0.6);
  marking('markWhite', 0xece9e0, markTex);
  marking('markYellow', 0xe0b23a, markTex);
  marking('crosswalk', 0xf0eee6, xwalkTex);

  // ---- manhole (0–1 UV across the cover square; alphaTest cuts the disc) ----
  {
    const N = C(256), R = N * 0.47;
    const H = (x, y) => {
      const dx = x - N / 2, dy = y - N / 2, r = Math.hypot(dx, dy);
      if (r > R) return 0;
      if (r > R * 0.9) return 0.9;                                        // rim
      const ring = Math.abs(((r / R) * 6) % 1 - 0.5) < 0.08 ? 1 : 0;       // concentric bands
      const dia = (Math.abs(((dx + dy) / N * 14) % 1) < 0.18 || Math.abs(((dx - dy) / N * 14) % 1) < 0.18) ? 1 : 0;
      return 0.4 + 0.5 * Math.max(ring, dia * (r < R * 0.82 ? 1 : 0));
    };
    const map = pixelTexture(N, N, (x, y) => {
      const r = Math.hypot(x - N / 2, y - N / 2);
      if (r > R + 1) return [60, 58, 55, 0];
      const h = H(x, y), rust = fbm(x / N * 6, y / N * 6, 6, 5, 3);
      const g = 38 + 55 * h + 25 * hash2(x, y, 2);
      return [g + rust * 40, g * 0.95 + rust * 18, g * 0.9, 255];
    }, { repeat: false });
    const nrm = normalTexture(N, N, H, 3);
    const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.55, metalness: 0.6, alphaTest: 0.5, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
    m.name = 'manhole'; m.map = map; if (!LOW) m.normalMap = nrm;
    mats.manhole = m; atlas.manhole = { cells: [[0, 0, 1, 1]], note: '0–1 UV on a square quad; disc cut by alphaTest; diameter 0.94 of the quad' };
  }
  // ---- storm drain grate (0–1 UV, 2:1 aspect: a curb-inlet grate about 0.9 × 0.45 m) ----
  {
    const W = C(256), Hh = C(128);
    const H = (x, y) => {
      const fx = x / W, fy = y / Hh;
      if (fx < 0.05 || fx > 0.95 || fy < 0.1 || fy > 0.9) return 0.8;
      return Math.abs((fx * 11) % 1 - 0.5) < 0.28 ? 0 : 0.7; // slots
    };
    const map = pixelTexture(W, Hh, (x, y) => {
      const h = H(x, y), rust = fbm(x / W * 4, y / Hh * 2, 4, 8, 3);
      const g = h === 0 ? 12 : 55 + 40 * h + 20 * hash2(x, y, 4);
      return [g + rust * 35, g * 0.92 + rust * 15, g * 0.85, 255];
    }, { repeat: false });
    const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.6, metalness: 0.5 });
    m.name = 'stormDrain'; m.map = map; if (!LOW) m.normalMap = normalTexture(W, Hh, H, 3);
    mats.stormDrain = m; atlas.stormDrain = { cells: [[0, 0, 1, 1]], aspect: 2 };
  }

  // ---- decal atlases (layer 2 ageing): ground and wall ----
  function decalAtlas(name, cellDraw, n = 4) {
    const N = C(1024), cs = N / n;
    const t = makeCanvasTexture(N, N, (ctx) => {
      for (let i = 0; i < n * n; i++) {
        const cx = (i % n) * cs, cy = Math.floor(i / n) * cs;
        ctx.save(); ctx.beginPath(); ctx.rect(cx, cy, cs, cs); ctx.clip(); ctx.translate(cx, cy);
        cellDraw(ctx, i, cs, rngFor(name + i)); ctx.restore();
      }
    }, { repeat: false });
    const cells = [];
    const inset = 1.5 / N;
    for (let i = 0; i < n * n; i++) {
      const c = i % n, r = Math.floor(i / n); // canvas row r from the top; flipY → v = 1 − y
      cells.push([c / n + inset, 1 - (r + 1) / n + inset, (c + 1) / n - inset, 1 - r / n - inset]);
    }
    return { t, cells };
  }
  function blob(ctx, x, y, r, color, alpha, rng, lobes = 7) {
    ctx.fillStyle = color; ctx.globalAlpha = alpha; ctx.beginPath(); const ph1 = rng.range(0, 6.3), ph2 = rng.range(0, 6.3);
    for (let k = 0; k <= 32; k++) {
      const a = k / 32 * Math.PI * 2;
      const rr = r * (0.8 + 0.14 * Math.sin(a * 2 + ph1) + 0.08 * Math.sin(a * lobes * 0.5 + ph2));
      k ? ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr) : ctx.moveTo(x + rr, y);
    }
    ctx.fill(); ctx.globalAlpha = 1;
  }
  function crackPath(ctx, x, y, ang, len, w, rng, depth = 0) {
    ctx.lineWidth = w; ctx.beginPath(); ctx.moveTo(x, y);
    for (let s = 0; s < len; s += 4) {
      ang += (rng.next() - 0.5) * 0.7; x += Math.cos(ang) * 4; y += Math.sin(ang) * 4; ctx.lineTo(x, y);
      if (depth < 2 && rng.chance(0.03)) { ctx.stroke(); crackPath(ctx, x, y, ang + (rng.next() - 0.5) * 2, len * 0.4, w * 0.6, rng, depth + 1); ctx.beginPath(); ctx.moveTo(x, y); }
    }
    ctx.stroke();
  }
  {
    // ground: 0–3 oil stains, 4–6 cracks, 7–8 tyre marks, 9–10 gum spots, 11–12 water/rust stains, 13 leaves,
    // 14 "NO DUMPING" storm-drain stencil, 15 utility-cut patch
    const G = decalAtlas('groundDecals', (ctx, i, s, rng) => {
      if (i <= 3) {
        const grd = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s * 0.45);
        grd.addColorStop(0, 'rgba(12,10,8,0.85)'); grd.addColorStop(0.6, 'rgba(20,16,12,0.5)'); grd.addColorStop(1, 'rgba(20,16,12,0)');
        ctx.fillStyle = grd; blob(ctx, s / 2, s / 2, s * 0.42, grd, 1, rng);
        for (let k = 0; k < 6; k++) blob(ctx, s / 2 + (rng.next() - 0.5) * s * 0.5, s / 2 + (rng.next() - 0.5) * s * 0.5, s * rng.range(0.04, 0.12), '#0c0a08', 0.5, rng);
      } else if (i <= 6) {
        ctx.strokeStyle = 'rgba(15,13,11,0.9)'; ctx.lineCap = 'round';
        for (let k = 0; k < 2 + (i - 4); k++) crackPath(ctx, rng.range(0, s * 0.3), rng.range(s * 0.2, s * 0.8), rng.range(-0.4, 0.4), s * 1.2, rng.range(1.5, 3), rng);
      } else if (i <= 8) {
        for (const off of [-0.17, 0.17]) {
          const grd = ctx.createLinearGradient(0, 0, 0, s); grd.addColorStop(0, 'rgba(10,10,10,0)'); grd.addColorStop(0.3, 'rgba(10,10,10,0.7)'); grd.addColorStop(1, 'rgba(10,10,10,0.2)');
          ctx.strokeStyle = grd; ctx.lineWidth = s * 0.09; ctx.beginPath();
          ctx.moveTo(s * (0.5 + off), 0); ctx.bezierCurveTo(s * (0.5 + off), s * 0.4, s * (0.5 + off + (i === 8 ? 0.25 : 0.05)), s * 0.7, s * (0.5 + off + (i === 8 ? 0.35 : 0.08)), s); ctx.stroke();
        }
      } else if (i <= 10) {
        for (let k = 0; k < 70; k++) blob(ctx, rng.range(0, s), rng.range(0, s), s * rng.range(0.008, 0.02), rng.chance(0.5) ? '#2a2a2c' : '#4a4846', 0.85, rng, 5);
      } else if (i <= 12) {
        const col = i === 11 ? '50,44,36' : '96,56,30';
        for (let k = 0; k < 4; k++) {
          const grd = ctx.createRadialGradient(s / 2, s / 2, s * 0.1, s / 2, s / 2, s * 0.45);
          grd.addColorStop(0, `rgba(${col},0.0)`); grd.addColorStop(0.75, `rgba(${col},0.35)`); grd.addColorStop(0.9, `rgba(${col},0.55)`); grd.addColorStop(1, `rgba(${col},0)`);
          blob(ctx, s / 2 + rng.range(-8, 8), s / 2 + rng.range(-8, 8), s * rng.range(0.3, 0.45), grd, 0.6, rng);
        }
      } else if (i === 13) {
        for (let k = 0; k < 40; k++) {
          ctx.save(); ctx.translate(rng.range(0, s), rng.range(0, s)); ctx.rotate(rng.range(0, 6.3));
          ctx.fillStyle = rng.pick(['#7a5a2a', '#8f6a32', '#5e4424', '#a07a3a', '#6b6a34']);
          const r = s * rng.range(0.03, 0.06);
          ctx.beginPath(); for (let a = 0; a < 5; a++) { const an = a / 5 * Math.PI * 2; ctx.lineTo(Math.cos(an) * r, Math.sin(an) * r); ctx.lineTo(Math.cos(an + 0.6) * r * 0.45, Math.sin(an + 0.6) * r * 0.45); }
          ctx.fill(); ctx.restore();
        }
      } else if (i === 14) {
        ctx.fillStyle = 'rgba(235,232,220,0.8)'; ctx.font = `bold ${s * 0.12}px Arial, sans-serif`; ctx.textAlign = 'center';
        ctx.fillText('NO DUMPING', s / 2, s * 0.4); ctx.font = `bold ${s * 0.085}px Arial, sans-serif`; ctx.fillText('DRAINS TO BAY', s / 2, s * 0.56);
        ctx.globalCompositeOperation = 'destination-out';
        for (let k = 0; k < 300; k++) { ctx.globalAlpha = rng.range(0.3, 1); ctx.fillRect(rng.range(0, s), rng.range(0, s), rng.range(1, 4), rng.range(1, 4)); }
      } else {
        ctx.fillStyle = 'rgba(22,22,24,0.85)'; ctx.fillRect(s * 0.1, s * 0.1, s * 0.8, s * 0.8);
        ctx.strokeStyle = 'rgba(8,8,8,0.9)'; ctx.lineWidth = 3; ctx.strokeRect(s * 0.1, s * 0.1, s * 0.8, s * 0.8);
        for (let k = 0; k < 400; k++) { ctx.fillStyle = `rgba(90,90,90,${rng.range(0.1, 0.4)})`; ctx.fillRect(s * 0.1 + rng.range(0, s * 0.8), s * 0.1 + rng.range(0, s * 0.8), 2, 2); }
      }
    });
    const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.8, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6 });
    m.name = 'groundDecals'; m.map = G.t;
    mats.groundDecals = m;
    atlas.groundDecals = { cols: 4, rows: 4, cells: G.cells, kinds: { oil: [0, 1, 2, 3], crack: [4, 5, 6], tyre: [7, 8], gum: [9, 10], stain: [11, 12], leaves: [13], stencil: [14], patch: [15] }, note: 'quads lying 2–5 mm above the ground, 0–1 UV inside a cell; transparent, depthWrite off' };

    // wall ageing: 0–3 soot streaks (hang from the top edge), 4–6 water stains under sills, 7–9 rust drips (from a top point),
    // 10–11 efflorescence (salt bloom), 12–13 splash grime (sits on the bottom edge), 14 faded painted patch, 15 tag scribble
    const W = decalAtlas('wallDecals', (ctx, i, s, rng) => {
      if (i <= 3 || (i >= 7 && i <= 9)) {
        const rust = i >= 7; const n = rust ? 6 : 14;
        for (let k = 0; k < n; k++) {
          const x = rust ? s * 0.5 + rng.range(-s * 0.08, s * 0.08) : rng.range(0, s), w = rust ? rng.range(2, 7) : rng.range(6, 30), len = s * rng.range(0.4, 1);
          const grd = ctx.createLinearGradient(0, 0, 0, len);
          const c = rust ? '120,62,28' : '18,16,14';
          grd.addColorStop(0, `rgba(${c},${rust ? 0.8 : 0.55})`); grd.addColorStop(1, `rgba(${c},0)`);
          ctx.fillStyle = grd; ctx.fillRect(x - w / 2, 0, w, len);
        }
      } else if (i <= 6) {
        const grd = ctx.createLinearGradient(0, 0, 0, s); grd.addColorStop(0, 'rgba(40,36,30,0.45)'); grd.addColorStop(1, 'rgba(40,36,30,0)');
        ctx.fillStyle = grd; ctx.beginPath(); ctx.moveTo(s * 0.15, 0); ctx.lineTo(s * 0.85, 0);
        for (let x = 0.85; x >= 0.15; x -= 0.05) ctx.lineTo(s * x, s * rng.range(0.3, 0.95));
        ctx.fill();
      } else if (i <= 11) {
        for (let k = 0; k < 10; k++) blob(ctx, rng.range(s * 0.2, s * 0.8), rng.range(s * 0.2, s * 0.8), s * rng.range(0.08, 0.2), '#e8e4d8', 0.18, rng);
      } else if (i <= 13) {
        const grd = ctx.createLinearGradient(0, s, 0, s * 0.3); grd.addColorStop(0, 'rgba(30,26,20,0.6)'); grd.addColorStop(1, 'rgba(30,26,20,0)');
        ctx.fillStyle = grd; ctx.fillRect(0, 0, s, s);
        for (let k = 0; k < 200; k++) { ctx.fillStyle = 'rgba(30,26,20,0.4)'; ctx.fillRect(rng.range(0, s), s - rng.range(0, s * 0.5) ** 1.5 / (s * 0.5) ** 0.5, 2, 2); }
      } else if (i === 14) {
        ctx.fillStyle = 'rgba(200,190,160,0.35)'; ctx.fillRect(s * 0.08, s * 0.2, s * 0.84, s * 0.6);
        ctx.globalCompositeOperation = 'destination-out';
        for (let k = 0; k < 500; k++) { ctx.globalAlpha = rng.range(0.2, 0.8); ctx.fillRect(rng.range(0, s), rng.range(0, s), rng.range(2, 10), rng.range(1, 3)); }
      } else {
        ctx.strokeStyle = 'rgba(25,25,30,0.85)'; ctx.lineWidth = s * 0.03; ctx.lineCap = 'round'; ctx.beginPath();
        let x = s * 0.12, y = s * 0.55; ctx.moveTo(x, y);
        for (let k = 0; k < 9; k++) { const nx = x + s * rng.range(0.04, 0.12), ny = s * rng.range(0.3, 0.7); ctx.quadraticCurveTo((x + nx) / 2, ny - s * 0.25, nx, ny); x = nx; y = ny; }
        ctx.stroke();
      }
    });
    const mw = new THREE.MeshStandardNodeMaterial({ roughness: 0.9, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
    mw.name = 'wallDecals'; mw.map = W.t;
    mats.wallDecals = mw;
    atlas.wallDecals = { cols: 4, rows: 4, cells: W.cells, kinds: { soot: [0, 1, 2, 3], waterStain: [4, 5, 6], rust: [7, 8, 9], salt: [10, 11], splash: [12, 13], fadedPaint: [14], tag: [15] }, note: 'facade quads 1–3 cm proud of the wall; soot/water/rust hang from the cell top, splash sits on the cell bottom' };
  }

  // ---- water (layer 7): puddles, gutter runoff. Flow along U by default. ----
  const rippleTex = (() => {
    const N = C(256);
    return normalTexture(N, N, (x, y) => fbm(x / N * 8, y / N * 8, 8, 77, 4) + 0.3 * fbm(x / N * 24, y / N * 24, 24, 91, 2), 6);
  })();
  /** makeWater({ puddle, color, flowDir:[x,y], flowSpeed, ripple, flowMap }) → node material; uniforms in userData.uniforms */
  function makeWater({ puddle = false, color = 0x1c2126, flowDir = [1, 0], flowSpeed = 0.25, ripple = 0.25, flowMap = null } = {}) {
    const u = { flowDir: uniform(new THREE.Vector2(...flowDir)), flowSpeed: uniform(flowSpeed), ripple: uniform(ripple) };
    const m = new THREE.MeshPhysicalNodeMaterial({ color, roughness: 0.03, metalness: 0, ior: 1.33, transparent: puddle, depthWrite: !puddle, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -5 });
    let dir = u.flowDir;
    if (flowMap) dir = texture(flowMap, uv()).xy.mul(2).sub(1);
    const base = puddle ? uv().mul(2) : uv();
    const off = dir.mul(time.mul(u.flowSpeed));
    const n1 = texture(rippleTex, base.mul(0.9).add(off));
    const n2 = texture(rippleTex, base.mul(1.7).sub(off.mul(0.6)).add(vec2(0.37, 0.71)));
    if (!LOW) m.normalNode = normalMap(mix(n1, n2, 0.5), vec2(u.ripple));
    m.colorNode = materialColor;
    m.roughnessNode = float(0.03);
    if (puddle) {
      const d = length(uv().sub(0.5)).mul(2).add(mx_noise_float(vec3(uv().mul(5), 0)).mul(0.22));
      m.opacityNode = float(1).sub(smoothstep(0.6, 0.92, d)).mul(0.92);
    }
    m.userData.uniforms = u;
    return m;
  }
  mats.water = makeWater({});
  mats.gutterWater = makeWater({ flowSpeed: 0.45, ripple: 0.35, color: 0x23272a });
  mats.puddle = makeWater({ puddle: true, flowSpeed: 0.02, ripple: 0.12, color: 0x14181c });
  tile.water = tile.gutterWater = 1;
  atlas.puddle = { cells: [[0, 0, 1, 1]], note: '0–1 UV quad a few mm above asphalt; soft irregular edge via opacity' };

  // ================================================================ BUILDINGS
  pbr('brickRed', 'red_brick_03', { target: '#8e4a36', tintK: 0.55, parallax: 0.012, soot: 0.35, macro: [0.12, 0.15, 0.35] });
  pbr('brickOxblood', 'brick_wall_10', { target: '#7a3b2e', tintK: 0.55, parallax: 0.012, soot: 0.3, macro: [0.12, 0.15, 0.35] });
  pbr('brickPainted', 'whitewashed_brick', { target: '#d8cbb0', parallax: 0.01, soot: 0.25, macro: [0.08, 0.2, 0.3] });
  pbr('woodSiding', 'white_planks_clean', { target: '#ebe8e2', vertexColors: true, parallax: 0.006, soot: 0.12, macro: [0.06, 0.3, 0.3] });
  pbr('woodSidingPlain', 'white_planks_clean', { target: '#ece6d8', parallax: 0.006, soot: 0.12, macro: [0.06, 0.3, 0.3] });
  pbr('trim', 'white_planks_clean', { target: '#ece6d8', rough: 0.8, macro: [0.05, 0.5] });
  pbr('stucco', 'white_stucco', { target: '#c9bda4', soot: 0.25, macro: [0.1, 0.2, 0.3] });
  pbr('concrete', 'brushed_concrete_03', { target: '#9a958b', tile: 2, soot: 0.3, macro: [0.12, 0.15, 0.3] });
  pbr('corrugated', 'corrugated_iron_02', { target: '#8c8e8a', metal: 0.55, parallax: 0.01, macro: [0.15, 0.3, 0.2] });
  pbr('roofTar', 'tarred_gravel', { target: '#3b3a38', tile: 3, macro: [0.15, 0.08], rough: 0.9 });
  pbr('roofGravel', 'tarred_gravel', { target: '#8f8a80', macro: [0.12, 0.1] });
  pbr('rollupDoor', 'painted_metal_shutter', { target: '#a8a8a2', metal: 0.25, macro: [0.1, 0.4, 0.3] });
  pbr('metalPaint', 'painted_metal_shutter', { target: '#5a6a5e', metal: 0.2, macro: [0.1, 0.4] });

  /** painted steel with world-space rust and grime (no UVs needed) — fire escapes, poles, boxes, signal heads */
  function paintedMetal(name, color, { metal = 0.15, rough = 0.55, rust = 0.25, grime = 0.2 } = {}) {
    const m = new THREE.MeshStandardNodeMaterial({ color, roughness: 1, metalness: metal });
    m.name = name;
    const r = smoothstep(0.62, 0.8, mx_noise_float(positionWorld.mul(6)).mul(0.5).add(0.5).add(mx_noise_float(positionWorld.mul(23)).mul(0.15))).mul(rust);
    const g = mx_noise_float(positionWorld.mul(vec3(2, 0.4, 2))).mul(0.5).add(0.5).mul(grime);
    m.colorNode = mix(materialColor.mul(float(1).sub(g)), vec3(0.32, 0.16, 0.08), r);
    m.roughnessNode = mix(float(rough).add(g.mul(0.3)), float(0.95), r);
    m.metalnessNode = mix(float(metal), float(0), r);
    tile[name] = 'world';
    return (mats[name] = m);
  }
  paintedMetal('metalDark', 0x2b2d30, { rust: 0.35 });
  paintedMetal('metalPole', 0x8a8e8c, { metal: 0.55, rough: 0.45, rust: 0.12 });
  paintedMetal('signalHousing', 0x2f3a2e, { rust: 0.15 });
  paintedMetal('paintGreen', 0x2f4a35, { rust: 0.25 });
  paintedMetal('paintRed', 0x9a2a22, { rust: 0.2 });
  paintedMetal('paintBlue', 0x2b4a7a, { rust: 0.15 });
  paintedMetal('paintYellow', 0xd9b440, { rust: 0.2 });

  // ---- glass (layer 6) ----
  function glassMat(name, color, rough = 0.04) {
    const m = new THREE.MeshPhysicalNodeMaterial({ color, roughness: rough, metalness: 0, ior: 1.9, specularIntensity: 1, envMapIntensity: 1.2 });
    m.name = name;
    // dirt smudges vary the reflection sharpness
    m.roughnessNode = float(rough).add(smoothstep(0.3, 0.9, mx_noise_float(positionWorld.mul(1.7)).mul(0.5).add(0.5)).mul(0.12));
    return (mats[name] = m);
  }
  glassMat('glass', 0x2a3640);
  glassMat('glassDark', 0x141a20, 0.05);

  // ---- lit interiors atlas: 8 cols × 4 rows of window cards (each 1:2) ----
  const winAtlas = (() => {
    const cols = 8, rows = 4, W = C(1024), H = C(1024), cw = W / cols, ch = H / rows;
    const kinds = [];
    const t = makeCanvasTexture(W, H, (ctx) => {
      for (let i = 0; i < cols * rows; i++) {
        const rng = rngFor('win' + i);
        const kind = i < 10 ? 'warm' : i < 18 ? 'crt' : i < 22 ? 'blinds' : 'dark';
        kinds.push(kind);
        ctx.save(); ctx.translate((i % cols) * cw, Math.floor(i / cols) * ch); ctx.beginPath(); ctx.rect(0, 0, cw, ch); ctx.clip();
        drawRoom(ctx, kind, cw, ch, rng, i);
        ctx.restore();
      }
    }, { repeat: false });
    const inset = 1.5 / W, cells = [];
    for (let i = 0; i < cols * rows; i++) { const c = i % cols, r = Math.floor(i / cols); cells.push([c / cols + inset, 1 - (r + 1) / rows + inset, (c + 1) / cols - inset, 1 - r / rows - inset]); }
    const by = k => kinds.map((x, i) => (x === k ? i : -1)).filter(i => i >= 0);
    return { t, cols, rows, cells, kinds: { warm: by('warm'), crt: by('crt'), blinds: by('blinds'), dark: by('dark') } };
  })();
  // the back wall of a room seen through a window (interior mapping adds the side walls, floor and ceiling)
  function drawRoom(ctx, kind, w, h, rng, i) {
    const warm = kind === 'warm', crt = kind === 'crt', dark = kind === 'dark';
    const wall = warm ? rng.pick(['#c89a62', '#b88a5a', '#d2aa70', '#a67a52']) : crt ? rng.pick(['#8a9294', '#7c8a8e', '#9aa09a']) : kind === 'blinds' ? '#b08a5a' : rng.pick(['#2a2622', '#22201e', '#302a24']);
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, shade(wall, dark ? 0.5 : 0.7)); g.addColorStop(0.55, wall); g.addColorStop(1, shade(wall, 0.45));
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    if (warm) {
      const lx = w * rng.range(0.2, 0.8), ly = h * rng.range(0.35, 0.55);
      const lg = ctx.createRadialGradient(lx, ly, 2, lx, ly, w * 0.9);
      lg.addColorStop(0, 'rgba(255,214,150,0.95)'); lg.addColorStop(0.3, 'rgba(255,180,100,0.45)'); lg.addColorStop(1, 'rgba(255,160,80,0)');
      ctx.fillStyle = lg; ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#fff0c8'; ctx.fillRect(lx - 5, ly - 8, 10, 10); // lampshade
      ctx.fillStyle = 'rgba(40,26,16,0.85)';
      if (rng.chance(0.6)) ctx.fillRect(w * rng.range(0.05, 0.4), h * 0.18, w * 0.35, h * 0.55); // bookshelf
      if (rng.chance(0.5)) { ctx.fillStyle = 'rgba(70,40,30,0.8)'; ctx.fillRect(w * 0.55, h * 0.3, w * 0.25, h * 0.14); } // picture frame
      ctx.fillStyle = 'rgba(50,30,22,0.9)'; ctx.fillRect(0, h * 0.78, w, h * 0.22); // sofa back / furniture
      if (i % 4 === 1) { // curtains
        ctx.fillStyle = rng.pick(['rgba(160,40,30,0.85)', 'rgba(220,200,160,0.7)', 'rgba(90,110,70,0.85)']);
        for (const side of [0, 1]) { const cwid = w * rng.range(0.18, 0.3); ctx.fillRect(side ? w - cwid : 0, 0, cwid, h); }
      }
    } else if (crt) {
      ctx.fillStyle = 'rgba(235,245,255,0.95)'; for (let k = 0; k < 2; k++) ctx.fillRect(w * (0.15 + k * 0.45), h * 0.04, w * 0.28, h * 0.025); // fluorescent tubes
      ctx.fillStyle = 'rgba(70,78,84,0.95)'; ctx.fillRect(0, h * 0.58, w, h * 0.12); // cubicle partitions
      for (let k = 0; k < rng.int(1, 3); k++) {
        const x = w * rng.range(0.1, 0.7), y = h * rng.range(0.42, 0.5);
        const gl = ctx.createRadialGradient(x + 12, y + 8, 1, x + 12, y + 8, w * 0.45);
        gl.addColorStop(0, 'rgba(120,180,255,0.7)'); gl.addColorStop(1, 'rgba(80,140,255,0)');
        ctx.fillStyle = gl; ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#d8d0b8'; ctx.fillRect(x, y, 26, 20); ctx.fillStyle = rng.pick(['#5aa0ff', '#3a7ad8', '#88c0ff']); ctx.fillRect(x + 3, y + 3, 20, 14); // beige CRT with blue screen
      }
    } else if (kind === 'blinds') {
      const lg = ctx.createRadialGradient(w / 2, h * 0.4, 2, w / 2, h * 0.4, w);
      lg.addColorStop(0, 'rgba(255,220,160,0.9)'); lg.addColorStop(1, 'rgba(255,180,110,0.1)');
      ctx.fillStyle = lg; ctx.fillRect(0, 0, w, h);
      for (let y = 0; y < h * rng.range(0.5, 1); y += 6) { ctx.fillStyle = 'rgba(225,215,190,0.95)'; ctx.fillRect(0, y, w, 4); ctx.fillStyle = 'rgba(60,50,40,0.6)'; ctx.fillRect(0, y + 4, w, 1); }
    } else {
      ctx.fillStyle = 'rgba(10,10,12,0.6)'; ctx.fillRect(0, h * 0.6, w, h * 0.4);
      if (rng.chance(0.5)) { ctx.fillStyle = 'rgba(60,62,70,0.6)'; ctx.fillRect(w * 0.3, h * 0.2, w * 0.4, h * 0.3); }
      if (rng.chance(0.4)) { for (let y = 0; y < h; y += 6) { ctx.fillStyle = 'rgba(90,86,80,0.8)'; ctx.fillRect(0, y, w, 4); } } // closed blinds
    }
    // window grime vignette
    const v = ctx.createRadialGradient(w / 2, h / 2, w * 0.3, w / 2, h / 2, h * 0.7);
    v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,0.35)');
    ctx.fillStyle = v; ctx.fillRect(0, 0, w, h);
  }
  function shade(hex, k) {
    const n = parseInt(hex.slice(1), 16);
    const f = c => Math.round(Math.min(255, c * k)).toString(16).padStart(2, '0');
    return '#' + f(n >> 16 & 255) + f(n >> 8 & 255) + f(n & 255);
  }

  /**
   * Interior mapping ("room behind the glass"): ray-cast a box room behind the surface in tangent space.
   * cellUV/cellOrigin give the 0–1 position inside the room's window and the atlas cell; room = vec3 metres (w, h, depth).
   */
  const interior = (tex, cellUV, sampleCell, room) => {
    const p = cellUV;
    const V = parallaxDirection.normalize();
    const r = V.negate().div(room);
    const rz = min(r.z, -0.0001);
    const tX = select(r.x.greaterThan(0), float(1).sub(p.x), p.x).div(max(abs(r.x), 0.0001));
    const tY = select(r.y.greaterThan(0), float(1).sub(p.y), p.y).div(max(abs(r.y), 0.0001));
    const tZ = float(1).div(rz.negate());
    const tW = min(tX, tY);
    const t = min(tW, tZ);
    const hit = p.add(r.xy.mul(t));
    const depth = r.z.mul(t).negate().clamp(0, 1);
    const back = sampleCell(clamp(hit, 0.004, 0.996));
    const avg = sampleCell(vec2(0.5, 0.5), 5);
    const wallK = select(tX.lessThan(tY), float(0.62), select(r.y.greaterThan(0), float(0.85), float(0.42)));
    const side = avg.mul(wallK).mul(mix(float(0.95), float(0.6), depth));
    return select(tZ.lessThan(tW), back, side);
  };
  function interiorMaterial(name, tex, cellUV, sampleCell, room, { dayDim = 0.35, emissive = 1, tint = 0xffffff } = {}) {
    const m = new THREE.MeshPhysicalNodeMaterial({ color: tint, roughness: 0.05, metalness: 0, ior: 1.5, envMapIntensity: 0.75, emissive: 0xffffff, emissiveIntensity: emissive });
    m.name = name;
    const col = interior(tex, cellUV, sampleCell, room);
    m.colorNode = col.mul(dayDim).mul(materialColor);
    m.emissiveNode = col.mul(materialEmissive);
    m.roughnessNode = float(0.05).add(smoothstep(0.4, 0.9, mx_noise_float(positionWorld.mul(1.9)).mul(0.5).add(0.5)).mul(0.1));
    emissives.push(name);
    return (mats[name] = m);
  }
  {
    const A = winAtlas, cr = vec2(A.cols, A.rows);
    const g = uv().mul(cr), cell = floor(g);
    const sample = (local, level) => { const t = texture(A.t, cell.add(local).div(cr)); return (level ? t.level(level) : t).rgb; };
    interiorMaterial('windowLit', A.t, fract(g), sample, vec3(1.3, 2.3, 3.5), { emissive: 0.5, dayDim: 0.45 });
    atlas.windowLit = { cols: A.cols, rows: A.rows, cells: A.cells, kinds: A.kinds, aspect: 0.5, note: 'map each window pane quad onto one cell (0–1 inside the cell, V up). Interior mapping draws a room ~3.5 m deep behind it. warm = residential lamp light (incl. curtains), blinds = warm through blinds, crt = office fluorescent + blue CRT glow, dark = unlit.' };
  }
  // storefront interiors: one shop interior image; UVs in metres, one room per 4 m × 3 m of glass
  {
    const W = C(512), H = C(384);
    const st = makeCanvasTexture(W, H, (ctx) => {
      const rng = rngFor('store');
      const g = ctx.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#5a5040'); g.addColorStop(0.7, '#8a7a60'); g.addColorStop(1, '#3a3028');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = 'rgba(250,250,235,0.95)'; for (let k = 0; k < 3; k++) ctx.fillRect(W * (0.1 + k * 0.3), H * 0.03, W * 0.18, H * 0.02);
      for (let s = 0; s < 4; s++) { // shelves with goods
        const y = H * (0.25 + s * 0.13);
        ctx.fillStyle = '#3a3028'; ctx.fillRect(W * 0.05, y + H * 0.08, W * 0.9, H * 0.015);
        for (let x = W * 0.06; x < W * 0.94; x += rng.range(6, 14)) { ctx.fillStyle = `hsl(${rng.int(0, 360)},${rng.int(12, 38)}%,${rng.int(30, 55)}%)`; ctx.fillRect(x, y + H * rng.range(0.02, 0.05), rng.range(4, 10), H * 0.08 - H * 0.02); }
      }
      ctx.fillStyle = '#4a3a2c'; ctx.fillRect(W * 0.55, H * 0.72, W * 0.4, H * 0.28); // counter
      ctx.fillStyle = '#c8c0b0'; ctx.fillRect(W * 0.62, H * 0.66, W * 0.08, H * 0.06); // register
      ctx.fillStyle = 'rgba(200,40,30,0.9)'; ctx.fillRect(W * 0.08, H * 0.1, W * 0.2, H * 0.08); // poster
    }, { repeat: false });
    const room = vec3(4, 3, 4);
    const g = uv().div(vec2(4, 3));
    const sample = (local, level) => { const t = texture(st, local); return (level ? t.level(level) : t).rgb; };
    interiorMaterial('storefrontGlass', st, fract(g), sample, room, { dayDim: 0.4, emissive: 0.25 });
    tile.storefrontGlass = [4, 3];
  }

  // ---- awning canvas (white-based weave, 1 m tile) ----
  {
    const N = C(256);
    const t = pixelTexture(N, N, (x, y) => {
      const weave = 0.92 + 0.05 * Math.sin(x * Math.PI * 0.5) * Math.sin(y * Math.PI * 0.5) + 0.04 * fbm(x / N * 6, y / N * 6, 6, 3, 3);
      const fade = 0.9 + 0.1 * fbm(x / N * 2, y / N * 8, 2, 5, 3);
      const g = 255 * weave * fade;
      return [g, g, g];
    });
    for (const [name, vc] of [['awning', false], ['awningVC', true]]) {
      const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.85, vertexColors: vc, side: THREE.DoubleSide });
      m.name = name;
      m.colorNode = texture(t, uv()).rgb.mul(materialColor).mul(float(1).sub(streaks(1.2).mul(0.25)));
      mats[name] = m; tile[name] = 1;
    }
  }

  // ---- signs: atlas maker (names come from src/sim/names.mjs) ----
  /**
   * makeSignAtlas(entries) → { material, texture, cells: [{u0, v0, u1, v1, aspect, text}] }
   * entry = { key?: names.mjs key (preferred for business names), text?: generic text ('OPEN'), sub?: second line,
   *           aspect?: width/height, style: { bg, fg, font, kind: 'painted' | 'vinyl' | 'neon' | 'awning' } }
   * Neon cells glow (emissiveMap); material.emissiveIntensity is driven by finishing.
   */
  function makeSignAtlas(entries, { width = 1024, cellH = 128, seed = 'signs' } = {}) {
    const W = C(width); let ch = C(cellH);
    const measure = makeCanvas(8, 8).getContext('2d');
    const items = entries.map(e => {
      const text = e.key ? nameOf(e.key) : (e.text ?? '');
      const st = { kind: 'painted', bg: '#e8dfc8', fg: '#7a2a1e', font: null, ...(e.style || {}) };
      const fam = st.font || (st.kind === 'vinyl' ? '"Arial Black", Arial, sans-serif' : st.kind === 'neon' ? '"Brush Script MT", "Trebuchet MS", cursive' : st.kind === 'awning' ? 'Georgia, "Times New Roman", serif' : 'Georgia, "Times New Roman", serif');
      measure.font = `bold 100px ${fam}`;
      const tw = measure.measureText(text).width;
      const aspect = e.aspect ?? Math.max(1.4, Math.min(8, (tw / 100) * 0.62 + 0.6));
      return { e, text, st, fam, aspect };
    });
    // shelf packing
    let rowsNeeded;
    const pack = () => {
      let x = 0, y = 0; const out = [];
      for (const it of items) { const w = Math.min(W, Math.round(ch * it.aspect)); if (x + w > W) { x = 0; y += ch; } out.push({ x, y, w }); x += w; }
      rowsNeeded = y + ch; return out;
    };
    let pos = pack();
    while (rowsNeeded > W && ch > 16) { ch = Math.floor(ch * 0.8); pos = pack(); }
    const H = Math.max(ch, rowsNeeded);
    const anyNeon = items.some(it => it.st.kind === 'neon');
    const emC = anyNeon ? makeCanvas(W, H) : null, emCtx = emC?.getContext('2d');
    if (emCtx) { emCtx.fillStyle = '#000'; emCtx.fillRect(0, 0, W, H); }
    const t = makeCanvasTexture(W, H, (ctx) => {
      items.forEach((it, i) => {
        const { x, y, w } = pos[i]; const rng = rngFor(seed + i + it.text);
        ctx.save(); ctx.translate(x, y); ctx.beginPath(); ctx.rect(0, 0, w, ch); ctx.clip();
        drawSign(ctx, it, w, ch, rng, emCtx ? { ctx: emCtx, x, y } : null);
        ctx.restore();
      });
    }, { repeat: false });
    let emT = null;
    if (emC) { emT = new THREE.CanvasTexture(emC); emT.colorSpace = THREE.SRGBColorSpace; track(emT, W, H, 4); }
    const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.75, metalness: 0, emissive: anyNeon ? 0xffffff : 0x000000, emissiveIntensity: 1 });
    material.name = 'signs'; material.map = t;
    if (emT) material.emissiveMap = emT;
    const ins = 0.75;
    const cells = items.map((it, i) => ({ u0: (pos[i].x + ins) / W, v0: 1 - (pos[i].y + ch - ins) / H, u1: (pos[i].x + pos[i].w - ins) / W, v1: 1 - (pos[i].y + ins) / H, aspect: pos[i].w / ch, text: it.text, key: it.e.key }));
    return { material, texture: t, cells };
  }
  function drawSign(ctx, it, w, h, rng, em) {
    const { st, text, fam } = it;
    const fitFont = (scale, weight = 'bold') => {
      let size = h * scale; ctx.font = `${weight} ${size}px ${fam}`;
      const tw = ctx.measureText(text).width; if (tw > w * 0.86) size *= w * 0.86 / tw;
      ctx.font = `${weight} ${size}px ${fam}`; return size;
    };
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    if (st.kind === 'neon') {
      ctx.fillStyle = st.bg || '#141414'; ctx.fillRect(0, 0, w, h);
      const size = fitFont(0.55);
      ctx.lineWidth = Math.max(2, size * 0.07); ctx.strokeStyle = st.fg; ctx.shadowColor = st.fg; ctx.shadowBlur = size * 0.4;
      ctx.strokeText(text, w / 2, h / 2); ctx.shadowBlur = 0; ctx.strokeStyle = '#fff'; ctx.lineWidth *= 0.35; ctx.strokeText(text, w / 2, h / 2);
      if (em) { const e = em.ctx; e.save(); e.translate(em.x, em.y); e.font = ctx.font; e.textAlign = 'center'; e.textBaseline = 'middle'; e.lineWidth = Math.max(2, size * 0.09); e.strokeStyle = st.fg; e.shadowColor = st.fg; e.shadowBlur = size * 0.5; e.strokeText(text, w / 2, h / 2); e.restore(); }
      return;
    }
    // background
    ctx.fillStyle = st.bg; ctx.fillRect(0, 0, w, h);
    if (st.kind === 'awning') {
      for (let y = 0; y < h; y += 3) { ctx.fillStyle = 'rgba(0,0,0,0.05)'; ctx.fillRect(0, y, w, 1); }
      const size = fitFont(0.5); ctx.fillStyle = st.fg; ctx.fillText(text.toUpperCase(), w / 2, h * 0.55);
      if (it.e.sub) { ctx.font = `${size * 0.4}px ${fam}`; ctx.fillText(it.e.sub, w / 2, h * 0.85); }
    } else if (st.kind === 'vinyl') {
      for (let k = 0; k < 5; k++) { // wrinkles
        const g = ctx.createLinearGradient(rng.range(0, w), 0, rng.range(0, w), h);
        g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.5, `rgba(${rng.chance(0.5) ? '255,255,255' : '0,0,0'},0.08)`); g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
      }
      ctx.strokeStyle = st.fg; ctx.globalAlpha = 0.5; ctx.lineWidth = h * 0.05; ctx.beginPath(); ctx.arc(w * 0.12, h * 1.4, h * 1.1, -1.2, -0.3); ctx.stroke(); ctx.globalAlpha = 1; // dot-com swoosh
      const size = fitFont(0.48, '900'); ctx.fillStyle = st.fg; ctx.fillText(text, w / 2, it.e.sub ? h * 0.42 : h / 2);
      if (it.e.sub) { ctx.font = `bold ${h * 0.2}px Arial, sans-serif`; ctx.fillText(it.e.sub, w / 2, h * 0.8); }
      ctx.fillStyle = '#9a9a9a'; for (const [gx, gy] of [[0.04, 0.12], [0.96, 0.12], [0.04, 0.88], [0.96, 0.88]]) { ctx.beginPath(); ctx.arc(w * gx, h * gy, h * 0.035, 0, 7); ctx.fill(); } // grommets
    } else { // painted
      ctx.strokeStyle = st.fg; ctx.lineWidth = h * 0.04; ctx.strokeRect(h * 0.07, h * 0.07, w - h * 0.14, h - h * 0.14);
      const size = fitFont(0.5);
      ctx.fillStyle = 'rgba(0,0,0,0.25)'; ctx.fillText(text, w / 2 + size * 0.04, (it.e.sub ? h * 0.44 : h / 2) + size * 0.04);
      ctx.fillStyle = st.fg; ctx.fillText(text, w / 2, it.e.sub ? h * 0.44 : h / 2);
      if (it.e.sub) { ctx.font = `bold ${size * 0.42}px ${fam}`; ctx.fillText(it.e.sub, w / 2, h * 0.76); }
      ctx.globalCompositeOperation = 'source-atop'; // paint flaking over letters
      for (let k = 0; k < 120; k++) { ctx.fillStyle = st.bg; ctx.globalAlpha = rng.range(0.3, 0.9); ctx.fillRect(rng.range(0, w), rng.range(0, h), rng.range(1, 5), rng.range(1, 3)); }
      ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
    }
    // sun fade (stronger at the top) and grime toward the bottom
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, 'rgba(255,245,225,0.28)'); g.addColorStop(0.5, 'rgba(255,245,225,0.08)'); g.addColorStop(1, 'rgba(40,30,20,0.22)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    for (let k = 0; k < 6; k++) { ctx.fillStyle = 'rgba(40,30,20,0.12)'; ctx.fillRect(rng.range(0, w), h * rng.range(0.5, 0.9), rng.range(1, 3), h); }
  }
  {
    const def = makeSignAtlas([
      { key: 'cafe', style: { kind: 'painted', bg: '#2f4a35', fg: '#efe4c4' } },
      { key: 'cafe2', style: { kind: 'awning', bg: '#7a2a24', fg: '#f2e8d0' } },
      { key: 'deli', style: { kind: 'painted', bg: '#e9dfc4', fg: '#9a2a1e' } },
      { key: 'printshop', style: { kind: 'painted', bg: '#2b4a7a', fg: '#f4f0e4' } },
      { key: 'autobody', style: { kind: 'painted', bg: '#d9c48a', fg: '#2a2622' } },
      { key: 'startupA', sub: 'NOW HIRING', style: { kind: 'vinyl', bg: '#f2f2ee', fg: '#1d5fa8' } },
      { key: 'startupB', style: { kind: 'vinyl', bg: '#2a2a30', fg: '#f0a030' } },
      { key: 'startupC', style: { kind: 'vinyl', bg: '#e8e6dc', fg: '#3a7a3a' } },
      { text: 'OPEN', aspect: 2, style: { kind: 'neon', bg: '#121212', fg: '#ff4a3a' } },
      { text: 'LIQUOR', aspect: 2.6, style: { kind: 'neon', bg: '#121212', fg: '#4ad8ff' } },
      { text: 'FOR LEASE', sub: 'LOFT SPACE', style: { kind: 'painted', bg: '#f0ece0', fg: '#b02a1e' } },
      { text: 'PARKING', style: { kind: 'painted', bg: '#1e3a6a', fg: '#ffffff' } },
    ], { seed: 'default' });
    mats.signs = def.material;
    atlas.signs = { cells: def.cells, note: 'default sign atlas (names from src/sim/names.mjs). Make your own with tex.makeSignAtlas(entries).' };
    emissives.push('signs');
  }

  // ================================================================ STREET FURNITURE: lamps, wood
  function emissiveTinted(name, color, intensity, { rough = 0.3 } = {}) {
    const m = new THREE.MeshStandardNodeMaterial({ color, roughness: rough, metalness: 0, emissive: 0xffffff, emissiveIntensity: intensity });
    m.name = name;
    m.emissiveNode = diffuseColor.rgb.mul(materialEmissive); // = (colour × instance/vertex colour) × emissiveIntensity
    emissives.push(name);
    return (mats[name] = m);
  }
  emissiveTinted('signalLamp', 0xffffff, 2.5);
  emissiveTinted('streetLamp', 0xffb15a, 0.15, { rough: 0.2 });
  emissiveTinted('headlight', 0xfff1d6, 0.3, { rough: 0.1 });
  emissiveTinted('taillight', 0xb01010, 0.4, { rough: 0.2 });
  {
    const N = C(256);
    const H = (x, y) => fbm(x / N * 2, y / N * 24, 2, 31, 4) + 0.3 * (fbm(x / N * 1, y / N * 60, 1, 37, 2) > 0.72 ? -1 : 0);
    const t = pixelTexture(N, N, (x, y) => { const h = H(x, y); const g = 0.75 + 0.35 * h; return [122 * g, 106 * g, 86 * g]; });
    const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.85 });
    m.name = 'wood';
    m.colorNode = texture(t, uv()).rgb.mul(materialColor).mul(macro(0.1, 0.8));
    if (!LOW) m.normalNode = normalMap(texture(normalTexture(N, N, H, 4), uv()), vec2(0.8));
    mats.wood = m; tile.wood = 1;
    atlas.woodNote = 'wood grain runs along U';
  }

  // ================================================================ VEGETATION
  function leafCard(name, palette, leaves, shape, seed) {
    const N = C(256);
    const t = makeCanvasTexture(N, N, (ctx) => {
      const rng = rngFor(seed);
      for (let k = 0; k < leaves; k++) {
        const x = N * (0.5 + (rng.next() - 0.5) * 0.9 * Math.sqrt(rng.next())), y = N * (0.5 + (rng.next() - 0.5) * 0.9 * Math.sqrt(rng.next()));
        const depth = Math.hypot(x - N / 2, y - N / 2) / (N / 2);
        ctx.save(); ctx.translate(x, y); ctx.rotate(rng.range(0, Math.PI * 2));
        const col = rng.pick(palette), k2 = 0.6 + 0.4 * depth + rng.range(-0.1, 0.1);
        ctx.fillStyle = shade(col, k2);
        const r = N * shape.size * rng.range(0.7, 1.2);
        ctx.beginPath();
        if (shape.palmate) { for (let a = 0; a < 5; a++) { const an = a / 5 * Math.PI * 2; ctx.lineTo(Math.cos(an) * r, Math.sin(an) * r); ctx.lineTo(Math.cos(an + 0.63) * r * 0.5, Math.sin(an + 0.63) * r * 0.5); } }
        else ctx.ellipse(0, 0, r, r * 0.45, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = shade(col, k2 * 1.25); ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(-r * 0.8, 0); ctx.lineTo(r * 0.8, 0); ctx.stroke();
        ctx.restore();
      }
    }, { repeat: false });
    const m = new THREE.MeshStandardNodeMaterial({ roughness: shape.rough, alphaTest: 0.5, side: THREE.DoubleSide });
    m.name = name; m.map = t;
    atlas[name] = { cells: [[0, 0, 1, 1]], note: 'one leaf-cluster card per quad, 0–1 UV, alphaTest, double-sided' };
    return (mats[name] = m);
  }
  // London planes in January keep some late olive-yellow-brown leaves; ficus is dark glossy evergreen
  leafCard('foliage', ['#6b7a3a', '#8a8a42', '#a08a44', '#7a6034', '#5d6e34'], 150, { size: 0.07, palmate: true, rough: 0.8 }, 'plane');
  leafCard('foliageFicus', ['#2e4a26', '#3a5a2c', '#28401f', '#44622f'], 260, { size: 0.045, palmate: false, rough: 0.5 }, 'ficus');
  {
    // London plane camouflage bark, 1 m tile (trunk circumference about 1.2 m)
    const N = C(256);
    const pal = [[125, 122, 90], [201, 193, 160], [143, 144, 121], [138, 116, 88], [170, 165, 130]];
    const cell = (x, y) => { const u = x / N * 9 + fbm(x / N * 4, y / N * 4, 4, 41, 3) * 2.2, v = y / N * 6 + fbm(x / N * 4, y / N * 4, 4, 43, 3) * 2.2; return [Math.floor(u), Math.floor(v), u % 1, v % 1]; };
    const H = (x, y) => { const [, , fu, fv] = cell(x, y); const e = Math.min(fu, 1 - fu, fv, 1 - fv); return e < 0.03 ? 0.35 : 0.55 + 0.1 * Math.min(1, e * 8) + 0.3 * fbm(x / N * 16, y / N * 16, 16, 47, 2); };
    const t = pixelTexture(N, N, (x, y) => { const [cu, cv] = cell(x, y); const c = pal[Math.floor(hash2(((cu % 9) + 9) % 9, ((cv % 6) + 6) % 6, 49) * pal.length)]; const k = (H(x, y) < 0.4 ? 0.8 : 0.95) + 0.1 * fbm(x / N * 20, y / N * 20, 20, 51, 2); return [c[0] * k, c[1] * k, c[2] * k]; });
    const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.85 });
    m.name = 'bark'; m.colorNode = texture(t, uv()).rgb.mul(materialColor);
    if (!LOW) m.normalNode = normalMap(texture(normalTexture(N, N, H, 3), uv()), vec2(1));
    mats.bark = m; tile.bark = 1;
  }
  pbr('hedge', 'leafy_grass', { target: '#3f5a2a', tile: 0.8, normal: 1.6, macro: [0.25, 1.2] });

  // ================================================================ CARS
  {
    const m = new THREE.MeshPhysicalNodeMaterial({ color: 0xffffff, roughness: 0.38, metalness: 0.25, clearcoat: 1, clearcoatRoughness: 0.06, envMapIntensity: 1.1 });
    m.name = 'carPaint'; mats.carPaint = m;
    mats.carGlass = new THREE.MeshPhysicalNodeMaterial({ color: 0x0c1216, roughness: 0.04, metalness: 0, ior: 1.8, envMapIntensity: 1.3 }); mats.carGlass.name = 'carGlass';
    mats.tire = new THREE.MeshStandardNodeMaterial({ color: 0x18181a, roughness: 0.92 }); mats.tire.name = 'tire';
    mats.chrome = new THREE.MeshStandardNodeMaterial({ color: 0xd8dce0, roughness: 0.1, metalness: 1 }); mats.chrome.name = 'chrome';
    mats.plasticBlack = new THREE.MeshStandardNodeMaterial({ color: 0x1b1b1c, roughness: 0.62 }); mats.plasticBlack.name = 'plasticBlack';
    // California-style 1990s plate, 0–1 UV over the whole plate (2:1)
    const W = C(256), H = W / 2;
    const plate = makeCanvasTexture(W, H, (ctx) => {
      ctx.fillStyle = '#eeeee6'; ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = '#6a6a6a'; ctx.lineWidth = 3; ctx.strokeRect(3, 3, W - 6, H - 6);
      ctx.fillStyle = '#b0281e'; ctx.font = `italic bold ${H * 0.2}px "Brush Script MT", Georgia, serif`; ctx.textAlign = 'center'; ctx.fillText('California', W / 2, H * 0.27);
      ctx.fillStyle = '#1e2a5a'; ctx.font = `bold ${H * 0.5}px "Courier New", monospace`; ctx.fillText('3KXR582', W / 2, H * 0.8);
      ctx.fillStyle = '#d8a020'; ctx.fillRect(W * 0.82, H * 0.08, W * 0.12, H * 0.14); ctx.fillStyle = '#2a7a3a'; ctx.fillRect(W * 0.06, H * 0.08, W * 0.12, H * 0.14);
      const g = ctx.createLinearGradient(0, 0, 0, H); g.addColorStop(0, 'rgba(60,50,40,0)'); g.addColorStop(1, 'rgba(60,50,40,0.25)'); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    }, { repeat: false });
    mats.plate = new THREE.MeshStandardNodeMaterial({ roughness: 0.45, metalness: 0.2 }); mats.plate.map = plate; mats.plate.name = 'plate';
    atlas.plate = { cells: [[0, 0, 1, 1]], aspect: 2 };
  }

  // ================================================================ PEOPLE
  {
    const N = C(128);
    const weaveH = (x, y) => 0.5 + 0.25 * Math.sin(x / N * Math.PI * 2 * 24) * Math.sin(y / N * Math.PI * 2 * 24) + 0.25 * fbm(x / N * 8, y / N * 8, 8, 61, 3);
    const clothN = normalTexture(N, N, weaveH, 1.5);
    const clothC = pixelTexture(N, N, (x, y) => { const g = 225 + 30 * fbm(x / N * 8, y / N * 8, 8, 63, 3); return [g, g, g]; });
    const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.9 }); m.name = 'cloth';
    m.colorNode = texture(clothC, uv().mul(4)).rgb.mul(materialColor);
    if (!LOW) m.normalNode = normalMap(texture(clothN, uv().mul(4)), vec2(0.6));
    mats.cloth = m; tile.cloth = 0.25;
    const twillH = (x, y) => (((x + y) / N * 32) % 1 < 0.5 ? 1 : 0) * 0.6 + 0.4 * fbm(x / N * 6, y / N * 6, 6, 67, 3);
    const denimC = pixelTexture(N, N, (x, y) => { const k = 0.8 + 0.25 * twillH(x, y) + (hash2(x, y, 69) > 0.9 ? 0.2 : 0); const fade = 0.9 + 0.2 * fbm(x / N * 2, y / N * 2, 2, 71, 3); return [61 * k * fade, 84 * k * fade, 112 * k * fade]; });
    const d = new THREE.MeshStandardNodeMaterial({ roughness: 0.88 }); d.name = 'denim';
    d.colorNode = texture(denimC, uv().mul(4)).rgb.mul(materialColor);
    if (!LOW) d.normalNode = normalMap(texture(normalTexture(N, N, twillH, 1.5), uv().mul(4)), vec2(0.5));
    mats.denim = d; tile.denim = 0.25;
    const sk = new THREE.MeshPhysicalNodeMaterial({ color: 0xffffff, roughness: 0.55, sheen: 0.3, sheenRoughness: 0.8, sheenColor: 0xffd8c8 }); sk.name = 'skin'; mats.skin = sk;
    mats.hair = new THREE.MeshStandardNodeMaterial({ color: 0x2a2018, roughness: 0.5 }); mats.hair.name = 'hair';
    mats.hairTint = new THREE.MeshStandardNodeMaterial({ color: 0xffffff, roughness: 0.5 }); mats.hairTint.name = 'hairTint';
    mats.shoe = new THREE.MeshStandardNodeMaterial({ color: 0x1e1b19, roughness: 0.45 }); mats.shoe.name = 'shoe';
  }

  // ================================================================ ENVIRONMENT (layer 3): golden-hour sky, HDR equirect
  const envMap = (() => {
    const W = LOW ? 256 : 512, H = W / 2;
    const data = new Uint16Array(W * H * 4);
    const toH = THREE.DataUtils.toHalfFloat;
    // sun: azimuth 235° (from north, clockwise) → light comes from (−X, +Z); elevation 12°
    const el = 12 * Math.PI / 180, az = 235 * Math.PI / 180;
    const sun = [Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)]; // north = −Z, east = +X
    const sky = (dx, dy, dz) => {
      const cs = dx * sun[0] + dy * sun[1] + dz * sun[2];
      const hz = Math.sqrt(dx * dx + dz * dz) || 1;
      const csH = (dx * sun[0] + dz * sun[2]) / (hz * Math.hypot(sun[0], sun[2])); // horizontal facing toward the sun
      if (dy >= 0) {
        const t = Math.pow(1 - dy, 4);
        const warm = Math.pow(Math.max(0, csH * 0.5 + 0.5), 3);
        const zen = [0.11, 0.2, 0.44];
        const hor = [0.55 + 1.05 * warm, 0.52 + 0.5 * warm, 0.56 - 0.12 * warm]; // cool haze opposite, amber toward the sun
        let r = zen[0] + (hor[0] - zen[0]) * t, g = zen[1] + (hor[1] - zen[1]) * t, b = zen[2] + (hor[2] - zen[2]) * t;
        const halo = Math.pow(Math.max(0, cs), 12) * 1.6 + Math.pow(Math.max(0, cs), 90) * 6;
        r += halo * 1.0; g += halo * 0.62; b += halo * 0.3;
        if (cs > 0.99975) { r += 60; g += 44; b += 26; } // sun disc (~1.3°)
        // fog bank on the horizon (bay side, east, slightly stronger)
        const fog = Math.exp(-dy * 40) * (0.25 + 0.2 * Math.max(0, dx / hz));
        r += (0.82 - r) * fog; g += (0.78 - g) * fog; b += (0.78 - b) * fog;
        return [r, g, b];
      }
      // below the horizon: SoMa streets and facades, warm where lit by the low sun, with a dark skyline band near the horizon
      const lit = Math.max(0, csH) * 0.35;
      const k = Math.exp(dy * 6);
      return [0.05 + (0.16 + lit) * k, 0.045 + (0.13 + lit * 0.65) * k, 0.04 + (0.11 + lit * 0.35) * k];
    };
    // a city skyline band just above the horizon (blocks 2–12° tall) so glass reflects buildings, not empty sky
    const bands = []; { const rng = rngFor('skyline'); let a = 0; while (a < W) { const w = rng.int(4, 18) * W / 512; bands.push([a, a + w, rng.range(0.03, 0.2) * (rng.chance(0.2) ? 1.6 : 1), rng.range(0.6, 1.1)]); a += w; } }
    for (let y = 0; y < H; y++) {
      const v = (y + 0.5) / H; const lat = (v - 0.5) * Math.PI; const dy = Math.sin(lat), cl = Math.cos(lat);
      for (let x = 0; x < W; x++) {
        const u = (x + 0.5) / W; const phi = (u - 0.5) * Math.PI * 2; // three equirect: dir.x = cos φ, dir.z = sin φ
        const dx = Math.cos(phi) * cl, dz = Math.sin(phi) * cl;
        let c = sky(dx, dy, dz);
        const b = bands.find(bb => x >= bb[0] && x < bb[1]);
        if (b && dy >= 0 && dy < Math.sin(b[2])) {
          const csH = (dx * sun[0] + dz * sun[2]) / Math.hypot(sun[0], sun[2]);
          const face = Math.max(0, -csH); // facades facing back toward the sun are lit warm
          const win = (hash2(Math.floor(x / 2), Math.floor(dy * 200), 7) > 0.8) ? 0.1 : 0;
          c = [(0.06 + face * 0.2 + win) * b[3], (0.06 + face * 0.13 + win) * b[3], (0.075 + face * 0.1 + win * 0.6) * b[3]];
          const fog = Math.exp(-dy * 30) * 0.45; c = c.map((q, i) => q + ([0.62, 0.56, 0.55][i] - q) * fog);
        }
        const i = (y * W + x) * 4;
        data[i] = toH(c[0]); data[i + 1] = toH(c[1]); data[i + 2] = toH(c[2]); data[i + 3] = toH(1);
      }
    }
    const t = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.HalfFloatType);
    t.mapping = THREE.EquirectangularReflectionMapping; t.colorSpace = THREE.LinearSRGBColorSpace;
    t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearFilter; t.generateMipmaps = false; t.flipY = false; t.needsUpdate = true; // row 0 = v 0 = straight down
    track(t, W, H, 8);
    return t;
  })();
  const envUsers = ['glass', 'glassDark', 'windowLit', 'storefrontGlass', 'carPaint', 'carGlass', 'chrome', 'water', 'gutterWater', 'puddle', 'wetAsphalt'];
  function setEnvMap(t) { for (const n of envUsers) if (mats[n]) { mats[n].envMap = t; mats[n].needsUpdate = true; } lib.envMap = t; texs.envMap = t; }

  // ------------------------------------------------------------ finish
  for (const m of Object.values(mats)) if (m.map && !m.map.anisotropy) m.map.anisotropy = aniso;
  const mat = new Proxy(mats, {
    get(t, k) {
      if (typeof k === 'string' && !(k in t)) { console.warn('[tex] missing material', k); t[k] = new THREE.MeshStandardNodeMaterial({ color: 0xff00ff }); }
      return t[k];
    },
  });
  const texs = { envMap, atlas, windowLit: winAtlas.t, groundDecals: mats.groundDecals.map, wallDecals: mats.wallDecals.map, ripple: rippleTex, sets };
  stats.buildMs = Math.round(performance.now() - tBuild);
  stats.ms = Math.round(performance.now() - T0);
  stats.gpuMB = +(stats.gpuBytes / 1048576).toFixed(1);
  stats.downloadMB = +(stats.downloadBytes / 1048576).toFixed(2);
  const lib = { mat, tex: texs, atlas, tile, uniforms, envMap, emissives, makeCanvasTexture, makeSignAtlas, triplanar, makeWater, setEnvMap, stats, quality };
  setEnvMap(envMap);
  if (typeof window !== 'undefined') window.__texStats = stats;
  console.info(`[tex] ${Object.keys(mats).length} materials, ${stats.textures} textures, ~${stats.gpuMB} MB GPU, ${stats.downloadMB} MB KTX2; load ${stats.loadMs} ms, build ${stats.buildMs} ms`);
  ktx2.dispose();
  return lib;
}

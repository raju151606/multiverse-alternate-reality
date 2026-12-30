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
// TINTING (§10): carPaint, cloth, skin, awning, woodSiding are white-based: tint with InstancedMesh.setColorAt or
// vertex colours. paintGreen/Red/Blue/Yellow are already coloured (tint with white to keep them, or clone for others);
// instance colour multiplies them too (woodSiding/awningVC have vertexColors: true; use woodSidingPlain/awning without vertex colours).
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
  floor, fract, min, max, time, diffuseColor, length, abs, sin, dot, step, cameraPosition, screenCoordinate,
  normalView, positionViewDirection, pow, normalize, fwidth,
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
  const owned = new Set(); // every texture the library creates; dispose() frees them
  function track(t, w, h, bpp) { stats.textures++; stats.gpuBytes += w * h * bpp * 4 / 3; owned.add(t); return t; }
  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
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
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.needsUpdate = true; owned.add(t); return t;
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
    sets[id] = { c, n, orh, tile: e.tile, height: e.height, mean: e.meanPacked ?? e.mean };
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
  const lin = v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  /** linear tint that maps a set's mean colour onto a rulebook palette colour (§6); keeps the photo's own variation */
  function tintFor(setId, target, k = 1, sat = 1) {
    const mean = manifest.sets[setId]?.meanPacked ?? manifest.sets[setId]?.mean; const c = new THREE.Color(target);
    if (!mean) return c;
    let m = mean.map(lin); const L = 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2];
    m = m.map(v => L + (v - L) * sat); // tint against the (optionally desaturated) texture actually sampled
    return new THREE.Color().setRGB(...[c.r, c.g, c.b].map((t, i) => Math.min(4, (t / Math.max(0.01, m[i])) ** k)), THREE.LinearSRGBColorSpace);
  }
  const colorOf = (setId, o) => (o.target ? tintFor(setId, o.target, o.tintK ?? 1, o.sat ?? 1) : new THREE.Color(o.tint ?? 0xffffff));
  /**
   * Poly Haven PBR material. o: { tint, tile, rough (mul), roughAdd, metal, normal (scale), parallax (m),
   * macro: [amt, scale, stretchY], soot (0..1), wet (true = follows uniforms.wetness), vertexColors, side }
   */
  const LUMA = vec3(0.2126, 0.7152, 0.0722);
  function pbr(name, setId, o = {}) {
    configs[name] = { setId, o };
    const S = sets[setId];
    const tileM = o.tile ?? S.tile;
    tile[name] = tileM;
    const m = new THREE.MeshStandardNodeMaterial({ color: colorOf(setId, o), roughness: 1, metalness: o.metal ?? 0, vertexColors: !!o.vertexColors, side: o.side ?? THREE.FrontSide });
    m.name = name;
    let uvN = uv().mul(1 / tileM);
    let slabK = null, slabNew = null;
    if (o.slabs) {
      // every tile is one slab: rotate/mirror it per slab (8 variants, joints stay on the edges) and vary its tone
      const cell = floor(uvN);
      const hA = fract(sin(dot(cell, vec2(12.9898, 78.233))).mul(43758.5453));
      const hB = fract(sin(dot(cell, vec2(39.3468, 11.135))).mul(24634.6345));
      const rot = floor(hA.mul(4));
      const r1 = vec2(uvN.y, uvN.x.negate()), r2 = uvN.negate(), r3 = vec2(uvN.y.negate(), uvN.x);
      let ru = select(rot.lessThan(1), uvN, select(rot.lessThan(2), r1, select(rot.lessThan(3), r2, r3)));
      ru = select(hB.greaterThan(0.5), vec2(ru.x.negate(), ru.y), ru);
      uvN = ru;
      slabNew = step(0.93, hB);                             // ~7 % of slabs were replaced: lighter, cleaner, smoother
      slabK = hA.sub(0.5).mul(o.slabs).add(1).mul(mix(float(1), float(1.13), slabNew));
    }
    if (o.parallax && S.height && !LOW) {
      const h = texture(S.orh, uvN).b;
      const V = parallaxDirection.normalize();
      uvN = uvN.add(V.xy.div(max(V.z, 0.3)).mul(h.sub(0.5).mul(o.parallax / tileM)));
    }
    // texture bombing: a second, rotated + offset sample blended in by world noise hides the photo's period
    const bm = o.bomb && !LOW ? smoothstep(-0.25, 0.25, mx_noise_float(positionWorld.mul(vec3(0.21, 0, 0.21)))) : null;
    const uvB = vec2(uvN.y.negate(), uvN.x).add(vec2(0.37, 0.61));
    const samp = (t) => (bm ? mix(texture(t, uvN), texture(t, uvB), bm) : texture(t, uvN));
    const orh = samp(S.orh);
    let tx = samp(S.c).rgb;
    if (o.contrast && manifest.sets[setId]) {
      // expand the photo's local contrast around its mean (aggregate, grain) before tinting
        const Lm = dot(vec3(...(manifest.sets[setId].meanPacked ?? manifest.sets[setId].mean).map(lin)), LUMA);
      tx = tx.mul(pow(max(dot(tx, LUMA), 1e-4).div(Lm), o.contrast - 1)); // luminance-ratio stretch: no clipping, no hue shift
    }
    if (o.sat !== undefined) tx = mix(vec3(dot(tx, LUMA)), tx, o.sat); // tame the photo's own colour blotches before tinting
    let col = tx.mul(materialColor);
    if (o.worn) { // trampled / dry patches and bare dirt blended in by world-space noise
      const n = mx_noise_float(positionWorld.mul(vec3(0.09, 0, 0.09))).add(mx_noise_float(positionWorld.mul(0.45)).mul(0.3));
      const dry = smoothstep(0.25, 0.6, n), dirt = smoothstep(0.55, 0.85, n);
      col = mix(col, tx.mul(tintFor(setId, o.worn.target)), dry.mul(0.8));
      col = mix(col, tx.mul(tintFor(setId, o.worn.dirt)), dirt.mul(0.55));
    }
    if (slabK) col = col.mul(slabK).mul(mix(vec3(1), vec3(0.97, 0.99, 1.03), slabNew));
    if (o.macro) col = col.mul(macro(...o.macro));
    if (o.grain) { // aggregate: 1–3 cm stones, light and dark, world-space so it never tiles
      const g = mx_noise_float(positionWorld.mul(48)).mul(0.65).add(mx_noise_float(positionWorld.mul(115)).mul(0.35));
      col = col.mul(g.mul(o.grain).add(1));
    }
    if (o.soot) col = col.mul(float(1).sub(streaks().mul(o.soot)));
    let rough = orh.g.mul(o.rough ?? 1).add(o.roughAdd ?? 0);
    if (slabNew) rough = rough.mul(mix(float(1), float(0.9), slabNew));
    let nScale = float(o.normal ?? 1);
    if (o.detail) { // sidewalk life: gum, stains, cracks, joint dirt (world-space overlay, non-commensurate tile)
      // each slab reads the overlay at its own random offset (the joint hides the jump), so nothing repeats slab to slab
      const off = slabK ? vec2(fract(sin(dot(floor(uv().mul(1 / tileM)), vec2(7.13, 3.71))).mul(9631.7)), fract(sin(dot(floor(uv().mul(1 / tileM)), vec2(2.31, 8.97))).mul(5413.3))) : vec2(0);
      const d = texture(detailTex, positionWorld.xz.div(o.detail).add(off));
      col = mix(col, d.rgb, d.a);
      rough = mix(rough, float(0.6), d.a.mul(0.5));
      if (o.slabs) {
        const f = fract(uv().mul(1 / tileM));
        const e = min(min(f.x, float(1).sub(f.x)), min(f.y, float(1).sub(f.y))).mul(tileM); // metres to the nearest joint
        const je = smoothstep(0.003, 0.018, e);
        col = col.mul(mix(vec3(0.6, 0.6, 0.6), vec3(1), je));          // grime packed into joints
        rough = mix(float(1), rough, je); nScale = mix(float(0.3), nScale, je); // dirty joints: no sky glint along the groove
      }
    }
    if (o.wet) {
      // broad damp: at most ~12 % darker; strong darkening only in real low spots (standing water)
      const w = uniforms.wetness.mul(mx_noise_float(positionWorld.mul(0.09)).mul(0.3).add(0.85)).clamp(0, 1);
      col = col.mul(mix(float(1), float(0.88), w));
      rough = rough.mul(mix(float(1), float(0.72), w));
      if (o.lowSpots) {
        const heavy = o.lowSpots === 'heavy';
        // wetter → standing water both deeper and wider: strength is linear in wetness (full at 1.0) and the
        // threshold drops with it, so nothing saturates before the street is soaked
        const wv = uniforms.wetness.clamp(0, 1);
        const t0 = float(heavy ? 0.42 : 0.6).sub(wv.mul(0.25));
        const ls = smoothstep(t0, t0.add(0.22), mx_noise_float(positionWorld.mul(vec3(0.11, 0, 0.11))).add(mx_noise_float(positionWorld.mul(0.6)).mul(0.18)))
          .mul(wv.mul(heavy ? 1.0 : 0.85).add(heavy ? 0.15 : 0.1).min(1).mul(smoothstep(0, 0.15, wv)));
        col = col.mul(mix(float(1), float(0.6), ls));
        rough = mix(rough, float(0.06), ls);
        nScale = mix(nScale, float(0.12), ls);
      }
    }
    if (o.tracks) { // tyre polish: slightly darker (rubber + oil film) and only a little glossier; oil strip between
      const { mask, oil } = o.tracks;
      col = col.mul(mix(float(1), float(0.93), mask)).mul(mix(float(1), float(0.8), oil));
      rough = rough.mul(mix(float(1), float(0.8), mask));
      nScale = nScale.mul(mix(float(1), float(0.8), mask));
    }
    m.colorNode = col;
    m.roughnessNode = clamp(rough, 0.03, 1);
    m.aoNode = mix(float(1), orh.r, 0.6);
    if (S.n && !LOW) m.normalNode = normalMap(bm ? samp(S.n) : texture(S.n, uvN), vec2(nScale)); // (bomb: blended normals lose a little strength; fine)
    m.userData.tile = tileM; m.userData.set = setId;
    return (mats[name] = m);
  }

  /**
   * Wheel-track mask (TSL) for a straight road: axis 'x' (road runs along X, lanes offset in Z) or 'z'.
   * at = centreline coordinate; lanes = signed offsets of lane centres from the centreline (metres).
   * Tracks sit ±trackHalf from each lane centre (cars are 1.8 m wide → wheels ~0.8 m off centre).
   */
  function trackMask({ axis = 'x', at = 0, lanes = [-1.65, 1.65], trackHalf = 0.8, width = 0.5 }) {
    const d = (axis === 'x' ? positionWorld.z : positionWorld.x).sub(at);
    const jitter = mx_noise_float(positionWorld.mul(vec3(0.15, 0, 0.15))).mul(0.12);
    let mask = float(0), oil = float(0);
    for (const c of lanes) {
      for (const s of [-1, 1]) mask = max(mask, float(1).sub(smoothstep(width * 0.25, width * 0.75, abs(d.sub(c + s * trackHalf).add(jitter)))));
      oil = max(oil, float(1).sub(smoothstep(0.1, 0.45, abs(d.sub(c).add(jitter)))));
    }
    const breakup = smoothstep(-0.4, 0.5, mx_noise_float(positionWorld.mul(vec3(0.35, 0, 0.35))));
    return { mask: mask.mul(breakup.mul(0.5).add(0.5)), oil: oil.mul(smoothstep(0.1, 0.8, mx_noise_float(positionWorld.mul(1.3)).mul(0.5).add(0.5))).mul(0.8) };
  }
  const trackCache = {};
  /** tex.asphaltTracks(base, {axis, at, lanes, trackHalf}) → cached asphalt material with wheel-track polish bands */
  function asphaltTracks(base = 'asphaltWorn', opts = {}) {
    const key = base + JSON.stringify(opts);
    if (trackCache[key]) return trackCache[key];
    const cfg = configs[base];
    const keep = mats[base];
    const m = pbr(base + 'Tracks', cfg.setId, { ...cfg.o, tracks: trackMask(opts) });
    mats[base] = keep; delete mats[base + 'Tracks'];
    m.name = base + 'Tracks';
    return (trackCache[key] = m);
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
  // Overlays (markings, decals, puddles) are alpha-blended in colour, but the metal/rough MRT that SSR reads has no
  // blending: whatever an overlay fragment writes replaces the ground's value. So overlays discard near-empty texels
  // (alphaTest) and pull their roughness toward a typical ground value as coverage falls.
  const OVERLAY_GROUND_ROUGH = 0.85;
  const overlayRough = (rough, alpha) => mix(float(OVERLAY_GROUND_ROUGH), rough, alpha.clamp(0, 1));
  // sidewalk life overlay (gum, drink stains, drips, hairline cracks), world-space, 4.7 m tile so it never lines up with slabs
  const detailTex = (() => {
    const N = C(1024), P = 4.7, px = N / P; // px per metre
    return makeCanvasTexture(N, N, (ctx) => {
      const rng = rngFor('swdetail');
      const wrap = (x, y, r, fn) => { for (const ox of [-N, 0, N]) for (const oy of [-N, 0, N]) if (x + ox > -r && x + ox < N + r && y + oy > -r && y + oy < N + r) fn(x + ox, y + oy); };
      for (let k = 0; k < 7; k++) { // drink / coffee stains and damp patches
        const x = rng.range(0, N), y = rng.range(0, N), r = px * rng.range(0.15, 0.5), dark = rng.chance(0.5);
        wrap(x, y, r, (X, Y) => { const g = ctx.createRadialGradient(X, Y, r * 0.2, X, Y, r); const c = dark ? '52,44,34' : '70,62,50';
          g.addColorStop(0, `rgba(${c},0.22)`); g.addColorStop(0.85, `rgba(${c},0.3)`); g.addColorStop(1, `rgba(${c},0)`); blob(ctx, X, Y, r, g, 1, rng); });
      }
      for (let c = 0; c < 4; c++) { // gum clusters (old gum is flattened, dark grey to near black)
        const cx = rng.range(0, N), cy = rng.range(0, N), n = rng.int(6, 25), spread = px * rng.range(0.4, 1.2);
        for (let k = 0; k < n; k++) {
          const x = cx + rng.range(-1, 1) * spread * rng.next(), y = cy + rng.range(-1, 1) * spread * rng.next(), r = px * rng.range(0.008, 0.02);
          const g = rng.int(28, 70);
          wrap(x, y, r, (X, Y) => { ctx.fillStyle = `rgba(${g},${g},${g + 2},0.92)`; ctx.beginPath(); ctx.ellipse(X, Y, r, r * rng.range(0.7, 1), rng.range(0, 3), 0, 7); ctx.fill(); });
        }
      }
      for (let k = 0; k < 45; k++) { // scattered gum and drips
        const x = rng.range(0, N), y = rng.range(0, N), r = px * rng.range(0.006, 0.016), g = rng.int(30, 80);
        wrap(x, y, r, (X, Y) => { ctx.fillStyle = `rgba(${g},${g - 2},${g - 4},0.85)`; ctx.beginPath(); ctx.arc(X, Y, r, 0, 7); ctx.fill(); });
      }
      ctx.strokeStyle = 'rgba(40,36,30,0.75)'; ctx.lineCap = 'round';
      for (let k = 0; k < 6; k++) { // hairline slab cracks
        const x = rng.range(px, N - px), y = rng.range(px, N - px);
        crackPath(ctx, x, y, rng.range(0, 6.3), px * rng.range(0.5, 1.3), Math.max(1, px * 0.006), rng);
      }
      for (let k = 0; k < 25; k++) { // bits of leaf litter and paper
        const x = rng.range(0, N), y = rng.range(0, N), r = px * rng.range(0.02, 0.04);
        ctx.fillStyle = rng.pick(['rgba(120,86,40,0.8)', 'rgba(150,110,50,0.8)', 'rgba(220,215,200,0.7)']);
        ctx.save(); ctx.translate(x, y); ctx.rotate(rng.range(0, 6)); ctx.fillRect(-r, -r * 0.5, r * 2, r); ctx.restore();
      }
    }, { srgb: true });
  })();

  pbr('asphalt', 'clean_asphalt', { target: '#4f4d4b', bomb: true, contrast: 2.6, grain: 0.32, macro: [0.12, 0.06], wet: true, lowSpots: true, normal: 1.5 });
  pbr('asphaltWorn', 'asphalt_02', { target: '#55524f', bomb: true, contrast: 1.7, grain: 0.15, macro: [0.14, 0.05], wet: true, lowSpots: true, normal: 1.6 });
  pbr('sidewalk', 'brushed_concrete_03', { target: '#ada89d', sat: 0.45, contrast: 1.3, slabs: 0.16, detail: 4.7, macro: [0.1, 0.08], wet: true, parallax: 0.004 });
  pbr('curb', 'brushed_concrete_03', { target: '#b5b0a5', sat: 0.45, macro: [0.12, 0.3], wet: true });
  pbr('gutter', 'brushed_concrete_03', { target: '#77726a', sat: 0.45, macro: [0.18, 0.25], wet: true, lowSpots: true, rough: 0.75 });
  pbr('lotPaving', 'cracked_concrete', { target: '#8d887e', macro: [0.15, 0.06], wet: true, lowSpots: true });
  // lawn: lifted toward #5d7a3a in sun, with worn / dry patches blended in (world-space)
  pbr('lawn', 'leafy_grass', { target: '#6e8c48', contrast: 1.15, macro: [0.15, 0.08], worn: { target: '#8a8a52', dirt: '#6b5a43' }, normal: 0.8 });
  pbr('lawnDry', 'leafy_grass', { target: '#8a8a52', macro: [0.15, 0.1], tile: 2.3 });
  pbr('path', 'stadium_limestone_gravel_floor', { target: '#b8a27c', macro: [0.12, 0.12], wet: true });
  // colours the roads builder's grass-blade shader should use so blades and ground agree (linear RGB)
  uniforms.grassColor = uniform(new THREE.Color('#6a8a42'));
  uniforms.grassDryColor = uniform(new THREE.Color('#9a9458'));

  // asphalt patches: 0–1 UV across the patch rectangle (roads: oquad(..., unit=true)); a glossy tar-sealed band (~8 % of each side, noise-wobbled)
  // runs round the edge; the grain is world-space (tarred_gravel, 2.2 m) so it stays metric on any patch size.
  function patchMat(name, target, { band = 0.045 } = {}) {
    const S = sets.tarred_gravel;
    const m = new THREE.MeshStandardNodeMaterial({ color: tintFor('tarred_gravel', target), roughness: 1, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
    m.name = name;
    const wuv = positionWorld.xz.div(S.tile);
    const f = uv();
    const e = min(min(f.x, float(1).sub(f.x)), min(f.y, float(1).sub(f.y))).add(mx_noise_float(positionWorld.mul(2.5)).mul(band * 0.25));
    // band only with a 0–1 patch UV; with world-metre UVs (outside 0–1) the patch is grain only
    const unitUV = step(-0.001, min(f.x, f.y)).mul(step(max(f.x, f.y), 1.001));
    const seal = float(1).sub(smoothstep(band * 0.6, band, e)).mul(unitUV);
    const Lm = dot(vec3(...(manifest.sets.tarred_gravel.meanPacked ?? manifest.sets.tarred_gravel.mean).map(lin)), LUMA);
    const t0 = texture(S.c, wuv).rgb, tx = t0.mul(pow(max(dot(t0, LUMA), 1e-4).div(Lm), 1.0)); // grain x2 contrast
    m.colorNode = mix(tx.mul(materialColor).mul(macro(0.08, 0.3)), vec3(0.022, 0.021, 0.02), seal.mul(0.85));
    m.roughnessNode = mix(texture(S.orh, wuv).g.mul(mix(float(1), float(0.75), uniforms.wetness)), float(0.6), seal); // seal band: tar, not glass
    if (S.n && !LOW) m.normalNode = normalMap(texture(S.n, wuv), vec2(mix(float(1.3), float(0.15), seal)));
    tile[name] = 'patch 0–1 UV (grain world-space 2.2 m)';
    return (mats[name] = m);
  }
  patchMat('asphaltPatch', '#38383a');
  patchMat('asphaltPatchLight', '#66635e');

  // wet asphalt (layer 7): the same recipe as `asphalt` (so it butts against it without a seam) with heavier standing
  // water in the low spots and a slightly damper film everywhere
  pbr('wetAsphalt', 'clean_asphalt', { target: '#4f4d4b', bomb: true, contrast: 2.6, grain: 0.32, macro: [0.12, 0.06], wet: true, lowSpots: 'heavy', normal: 1.5, rough: 0.85 });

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
    m.opacityNode = t.a; m.alphaTest = 0.04;
    m.roughnessNode = overlayRough(mix(float(0.75), float(0.4), uniforms.wetness), t.a);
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
      if (i <= 3) { // oil: near-black soaked core, darker tide-line rim, drips; glossy (see roughnessNode)
        const grd = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s * 0.45);
        grd.addColorStop(0, 'rgba(6,5,4,0.95)'); grd.addColorStop(0.55, 'rgba(10,8,6,0.82)'); grd.addColorStop(0.85, 'rgba(4,3,2,0.9)'); grd.addColorStop(1, 'rgba(10,8,6,0)');
        blob(ctx, s / 2, s / 2, s * 0.42, grd, 1, rng);
        for (let k = 0; k < 8; k++) blob(ctx, s / 2 + (rng.next() - 0.5) * s * 0.6, s / 2 + (rng.next() - 0.5) * s * 0.6, s * rng.range(0.03, 0.1), '#060504', 0.8, rng);
        const hal = ctx.createRadialGradient(s / 2, s / 2, s * 0.15, s / 2, s / 2, s * 0.35); // faint rainbow film
        hal.addColorStop(0, 'rgba(60,40,90,0)'); hal.addColorStop(0.5, 'rgba(70,60,110,0.18)'); hal.addColorStop(0.8, 'rgba(90,80,40,0.12)'); hal.addColorStop(1, 'rgba(0,0,0,0)');
        blob(ctx, s / 2, s / 2, s * 0.34, hal, 1, rng);
      } else if (i <= 6) {
        ctx.strokeStyle = 'rgba(15,13,11,0.9)'; ctx.lineCap = 'round';
        for (let k = 0; k < 2 + (i - 4); k++) crackPath(ctx, rng.range(0, s * 0.3), rng.range(s * 0.2, s * 0.8), rng.range(-0.4, 0.4), s * 1.2, rng.range(1.5, 3), rng);
      } else if (i <= 8) {
        for (const off of [-0.17, 0.17]) {
          const grd = ctx.createLinearGradient(0, 0, 0, s); grd.addColorStop(0, 'rgba(6,6,6,0)'); grd.addColorStop(0.2, 'rgba(6,6,6,0.92)'); grd.addColorStop(0.7, 'rgba(8,8,8,0.8)'); grd.addColorStop(1, 'rgba(8,8,8,0.35)');
          ctx.strokeStyle = grd; ctx.lineWidth = s * 0.1; ctx.beginPath();
          ctx.moveTo(s * (0.5 + off), 0); ctx.bezierCurveTo(s * (0.5 + off), s * 0.4, s * (0.5 + off + (i === 8 ? 0.25 : 0.05)), s * 0.7, s * (0.5 + off + (i === 8 ? 0.35 : 0.08)), s); ctx.stroke();
        }
      } else if (i <= 10) {
        // gum: flattened, near-black to dark grey with a lighter worn centre so it reads on pale concrete (cell = 1 m)
        for (let k = 0; k < 90; k++) {
          const x = rng.range(0, s), y = rng.range(0, s), r = s * rng.range(0.008, 0.022);
          blob(ctx, x, y, r, rng.pick(['#141416', '#1e1e20', '#2a2a2c', '#38363a']), 0.95, rng, 5);
          if (rng.chance(0.5)) blob(ctx, x, y, r * 0.5, '#55534f', 0.6, rng, 5);
        }
      } else if (i <= 12) {
        const col = i === 11 ? '50,44,36' : '96,56,30';
        for (let k = 0; k < 4; k++) {
          const grd = ctx.createRadialGradient(s / 2, s / 2, s * 0.1, s / 2, s / 2, s * 0.45);
          grd.addColorStop(0, `rgba(${col},0.0)`); grd.addColorStop(0.75, `rgba(${col},0.35)`); grd.addColorStop(0.9, `rgba(${col},0.55)`); grd.addColorStop(1, `rgba(${col},0)`);
          blob(ctx, s / 2 + rng.range(-8, 8), s / 2 + rng.range(-8, 8), s * rng.range(0.3, 0.45), grd, 0.6, rng);
        }
      } else if (i === 13) { // plane-tree leaf litter: big palmate leaves (cell = 1 m → 12–20 cm leaves), dark veins, soft shadow
        for (let k = 0; k < 26; k++) {
          const x = rng.range(s * 0.08, s * 0.92), y = rng.range(s * 0.08, s * 0.92), rot = rng.range(0, 6.3), r = s * rng.range(0.06, 0.1);
          const col = rng.pick(['#8a5e26', '#a8742e', '#6a4520', '#c08a3a', '#7d7232', '#9c5a22']);
          for (const pass of [0, 1]) {
            ctx.save(); ctx.translate(x + (pass ? 0 : r * 0.08), y + (pass ? 0 : r * 0.08)); ctx.rotate(rot);
            ctx.fillStyle = pass ? col : 'rgba(0,0,0,0.35)';
            ctx.beginPath(); for (let a = 0; a < 5; a++) { const an = a / 5 * Math.PI * 2 - Math.PI / 2; ctx.lineTo(Math.cos(an) * r, Math.sin(an) * r); ctx.lineTo(Math.cos(an + 0.63) * r * 0.5, Math.sin(an + 0.63) * r * 0.5); }
            ctx.closePath(); ctx.fill();
            if (pass) { ctx.strokeStyle = shade(col, 0.6); ctx.lineWidth = Math.max(1, s / 200); for (let a = 0; a < 5; a++) { const an = a / 5 * Math.PI * 2 - Math.PI / 2; ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.cos(an) * r * 0.9, Math.sin(an) * r * 0.9); ctx.stroke(); } }
            ctx.restore();
          }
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
    m.alphaTest = 0.04;
    m.roughnessNode = overlayRough(select(uv().y.greaterThan(0.75), float(0.25), float(0.85)), texture(G.t, uv()).a); // top row = oil cells: glossy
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
    mw.name = 'wallDecals'; mw.map = W.t; mw.alphaTest = 0.04;
    mats.wallDecals = mw;
    atlas.wallDecals = { cols: 4, rows: 4, cells: W.cells, kinds: { soot: [0, 1, 2, 3], waterStain: [4, 5, 6], rust: [7, 8, 9], salt: [10, 11], splash: [12, 13], fadedPaint: [14], tag: [15] }, note: 'facade quads 1–3 cm proud of the wall; soot/water/rust hang from the cell top, splash sits on the cell bottom' };
  }

  // ---- water (layer 7): puddles, gutter runoff. Flow along U by default. ----
  const rippleTex = (() => {
    const N = C(256);
    return normalTexture(N, N, (x, y) => fbm(x / N * 8, y / N * 8, 8, 77, 4) + 0.3 * fbm(x / N * 24, y / N * 24, 24, 91, 2), 6);
  })();
  /** makeWater({ puddle, color, flowDir:[x,y], flowSpeed, ripple, flowMap }) → node material; uniforms in userData.uniforms */
  function makeWater({ puddle = false, color = 0x101417, flowDir = [1, 0], flowSpeed = 0.25, ripple = 0.25, flowMap = null, envMapIntensity = 0.65 } = {}) {
    const u = { flowDir: uniform(new THREE.Vector2(...flowDir)), flowSpeed: uniform(flowSpeed), ripple: uniform(ripple) };
    const m = new THREE.MeshPhysicalNodeMaterial({ color, roughness: 0.03, metalness: 0, ior: 1.33, envMapIntensity, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -5 });
    let dir = u.flowDir;
    if (flowMap) dir = texture(flowMap, uv()).xy.mul(2).sub(1);
    const base = puddle ? uv().mul(2) : uv();
    const off = dir.mul(time.mul(u.flowSpeed));
    const n1 = texture(rippleTex, base.mul(0.9).add(off));
    const n2 = texture(rippleTex, base.mul(1.7).sub(off.mul(0.6)).add(vec2(0.37, 0.71)));
    if (!LOW) m.normalNode = normalMap(mix(n1, n2, 0.5), vec2(u.ripple));
    m.colorNode = materialColor;
    // Fresnel-weighted coverage: looking straight down you see the wet ground through the film; at grazing angles it mirrors
    const fres = pow(float(1).sub(clamp(dot(normalView, positionViewDirection), 0, 1)), 4);
    let shape = float(1);
    if (puddle) { // soft, stretched, noise-shaped edge (long axis = U), no rim
      const q = uv().sub(0.5).mul(vec2(1.7, 2.2));
      const w = vec3(uv().mul(vec2(2.2, 3.4)), 1.7);
      const d = length(q).add(mx_noise_float(w).mul(0.38)).add(mx_noise_float(vec3(uv().mul(vec2(6, 9)), 4.1)).mul(0.1));
      shape = float(1).sub(smoothstep(0.2, 1.0, d)).pow(1.5);
    }
    // straight down: mostly see-through (damp ground ~15 % darker); grazing: the film becomes a sky mirror
    m.opacityNode = shape.mul(mix(float(puddle ? 0.6 : 0.7), float(0.97), fres));
    m.alphaTest = 0.03;                          // outside the puddle shape: write nothing (no mirror on the lawn)
    m.roughnessNode = overlayRough(float(0.03), shape);
    m.userData.uniforms = u;
    return m;
  }
  mats.water = makeWater({});
  mats.gutterWater = makeWater({ flowSpeed: 0.45, ripple: 0.35, color: 0x15191c });
  mats.puddle = makeWater({ puddle: true, flowSpeed: 0.02, ripple: 0.12, color: 0x3a3836, envMapIntensity: 0.9 }); // base ≈ damp asphalt × 0.85
  tile.water = tile.gutterWater = 1;
  atlas.puddle = { cells: [[0, 0, 1, 1]], note: '0–1 UV quad a few mm above asphalt; soft irregular edge via opacity' };

  let storefrontTex = null; // shop-interior canvas behind storefrontGlass
  // ================================================================ BUILDINGS
  pbr('brickRed', 'red_brick_03', { target: '#8e4a36', tintK: 0.55, parallax: 0.012, soot: 0.35, macro: [0.12, 0.15, 0.35] });
  pbr('brickOxblood', 'brick_wall_10', { target: '#7a3b2e', tintK: 0.55, parallax: 0.012, soot: 0.3, macro: [0.12, 0.15, 0.35] });
  pbr('brickPainted', 'whitewashed_brick', { target: '#d8cbb0', parallax: 0.01, soot: 0.25, macro: [0.08, 0.2, 0.3] });
  pbr('woodSiding', 'white_planks_clean', { target: '#ebe8e2', vertexColors: true, parallax: 0.006, soot: 0.12, macro: [0.06, 0.3, 0.3] });
  pbr('woodSidingPlain', 'white_planks_clean', { target: '#ece6d8', parallax: 0.006, soot: 0.12, macro: [0.06, 0.3, 0.3] });
  pbr('trim', 'white_planks_clean', { target: '#ece6d8', rough: 0.8, macro: [0.05, 0.5] });
  pbr('stucco', 'white_stucco', { target: '#c9bda4', soot: 0.25, macro: [0.1, 0.2, 0.3] });
  pbr('concrete', 'brushed_concrete_03', { target: '#9a958b', sat: 0.5, tile: 2, soot: 0.3, macro: [0.12, 0.15, 0.3] });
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
    storefrontTex = st; // exposed as tex.tex.storefront (created via makeCanvasTexture → tracked, freed by dispose())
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
  // Cards draw colour and coverage on separate canvases: colour is opaque (leaf colour bleeds under the cut-out, so
  // mips never fringe dark) and alpha is cut with a screen-space dither (TAA resolves it) instead of a hard alphaTest.
  // Back-lit translucency: leaves glow warm when the camera looks toward the sun (uniforms.sunDir / sunColor).
  uniforms.sunDir = uniform(new THREE.Vector3(Math.sin(235 * Math.PI / 180) * Math.cos(0.21), Math.sin(0.21), -Math.cos(235 * Math.PI / 180) * Math.cos(0.21)).normalize());
  uniforms.sunColor = uniform(new THREE.Color(1.0, 0.78, 0.52));
  uniforms.translucency = uniform(0.9);
  const ign = fract(float(52.9829189).mul(fract(dot(screenCoordinate.xy, vec2(0.06711056, 0.00583715)))));
  function cardMaterial(name, drawFn, seed, { rough = 0.8, translucent = 1, bg = '#556b30', fill = 0.22, diffuse = 1 } = {}) {
    const N = 512; // full size on every tier: at 256 a leaf is ~9 px and the cut-out mips blur into squares
    const colT = makeCanvasTexture(N, N, (ctx) => { ctx.fillStyle = bg; ctx.fillRect(0, 0, N, N); drawFn(ctx, N, rngFor(seed), false); }, { repeat: false });
    const aT = makeCanvasTexture(N, N, (ctx) => { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, N, N); drawFn(ctx, N, rngFor(seed), true); }, { repeat: false, srgb: false });
    const m = new THREE.MeshStandardNodeMaterial({ roughness: rough, side: THREE.DoubleSide, transparent: false });
    m.name = name;
    const c = texture(colT, uv()).rgb.mul(materialColor);
    m.colorNode = c.mul(diffuse);
    if (LOW) {
      // low (FXAA, no TRAA): a hard cut-out that keeps the leaf outline at every distance. Sample one mip sharper and
      // rebuild an edge from the screen-space alpha gradient, so a blurred mip still cuts on the leaf silhouette.
      const a = texture(aT, uv()).bias(-1).r;
      m.opacityNode = clamp(a.sub(0.5).div(max(fwidth(a), 1e-4)).add(0.5), 0, 1);
    } else m.opacityNode = texture(aT, uv()).r;
    if (LOW) m.alphaTest = 0.5;                // low tier has FXAA, not TRAA: a plain cut-out, no dither noise
    else m.alphaTestNode = ign.mul(0.5).add(0.25); // medium/high: dithered coverage, resolved by TRAA
    m.envMapIntensity = 0.45; // thin cards: cap the blue sky share
    const warmFill = c.mul(vec3(0.55, 0.42, 0.3)).mul(fill); // grey-brown floor so shade sides never go navy
    m.emissiveNode = warmFill;
    if (translucent) {
      const V = normalize(cameraPosition.sub(positionWorld));
      const back = pow(max(dot(V.negate(), uniforms.sunDir), 0), 3);
      m.emissiveNode = c.mul(uniforms.sunColor).mul(back.mul(uniforms.translucency).mul(translucent)).add(warmFill);
    }
    atlas[name] = { cells: [[0, 0, 1, 1]], note: 'one card per quad, 0–1 UV, double-sided, dithered alpha. Bend normals with tex.bendFoliageNormals(geometry, centre) for rounded crowns.' };
    return (mats[name] = m);
  }
  function leafDraw(palette, leaves, size, palmate) {
    return (ctx, N, rng, alpha) => {
      for (let k = 0; k < leaves; k++) {
        const x = N * (0.5 + (rng.next() - 0.5) * 0.9 * Math.sqrt(rng.next())), y = N * (0.5 + (rng.next() - 0.5) * 0.9 * Math.sqrt(rng.next()));
        const depth = Math.hypot(x - N / 2, y - N / 2) / (N / 2);
        const rot = rng.range(0, Math.PI * 2), col = rng.pick(palette), k2 = 0.75 + 0.35 * depth + rng.range(-0.08, 0.08), r = N * size * rng.range(0.7, 1.2);
        ctx.save(); ctx.translate(x, y); ctx.rotate(rot);
        ctx.fillStyle = alpha ? '#fff' : shade(col, k2);
        ctx.beginPath();
        if (palmate) { for (let a = 0; a < 5; a++) { const an = a / 5 * Math.PI * 2; ctx.lineTo(Math.cos(an) * r, Math.sin(an) * r); ctx.lineTo(Math.cos(an + 0.63) * r * 0.55, Math.sin(an + 0.63) * r * 0.55); } }
        else ctx.ellipse(0, 0, r, r * 0.45, 0, 0, Math.PI * 2);
        ctx.fill();
        if (!alpha) { ctx.strokeStyle = shade(col, k2 * 1.2); ctx.lineWidth = Math.max(1, N / 256); ctx.beginPath(); ctx.moveTo(-r * 0.8, 0); ctx.lineTo(r * 0.8, 0); ctx.stroke(); }
        ctx.restore();
      }
    };
  }
  // London planes in January: a few late olive-yellow-brown leaves; ficus: dark glossy evergreen
  cardMaterial('foliage', leafDraw(['#7d8a44', '#9c9a4c', '#b29a50', '#8c6e3c', '#6f7e3e'], 150, 0.035, true), 'plane', { bg: '#8a8444' });
  cardMaterial('foliageFicus', leafDraw(['#3e5e30', '#4a6c36', '#36542a', '#56763a'], 300, 0.022, false), 'ficus', { rough: 0.5, bg: '#44622f', translucent: 0.6 });
  // bare winter plane-tree twig tiers with hanging seed balls (and a few dead leaves)
  cardMaterial('foliageBare', (ctx, N, rng, alpha) => {
    const twig = (x, y, ang, len, w, depth) => {
      const x2 = x + Math.cos(ang) * len, y2 = y + Math.sin(ang) * len;
      ctx.strokeStyle = alpha ? '#fff' : shade('#6e6656', 0.85 + 0.3 * rng.next()); ctx.lineWidth = w; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(x, y); ctx.quadraticCurveTo((x + x2) / 2 + rng.range(-len, len) * 0.15, (y + y2) / 2 + rng.range(-len, len) * 0.15, x2, y2); ctx.stroke();
      if (depth < 5) { const n = depth < 2 ? 3 : 2; for (let k = 0; k < n; k++) twig(x2, y2, ang + rng.range(-0.75, 0.75), len * rng.range(0.6, 0.8), Math.max(N / 512, w * 0.62), depth + 1); }
      else if (rng.chance(0.12)) { // seed ball on a thin stalk
        const by = y2 + N * 0.035; ctx.lineWidth = Math.max(1, N / 700); ctx.beginPath(); ctx.moveTo(x2, y2); ctx.lineTo(x2, by); ctx.stroke();
        ctx.fillStyle = alpha ? '#fff' : '#5a4630'; ctx.beginPath(); ctx.arc(x2, by, N * 0.012, 0, 7); ctx.fill();
        if (!alpha) { ctx.fillStyle = 'rgba(140,110,70,0.6)'; ctx.beginPath(); ctx.arc(x2 - N * 0.004, by - N * 0.004, N * 0.005, 0, 7); ctx.fill(); }
      } else if (rng.chance(0.05)) { ctx.fillStyle = alpha ? '#fff' : rng.pick(['#8c6a36', '#a2803e']); ctx.beginPath(); ctx.ellipse(x2, y2, N * 0.018, N * 0.012, rng.range(0, 3), 0, 7); ctx.fill(); }
    };
    for (let k = 0; k < 3; k++) twig(N * (0.35 + k * 0.15), N * 0.98, -Math.PI / 2 + rng.range(-0.4, 0.4), N * 0.22, N / 70, 0);
  }, 'bare', { bg: '#6a6252', rough: 0.9, translucent: 0, fill: 0.5, diffuse: 0.65 }); // thin twigs: mostly self-lit warm grey-brown, sky can't turn them navy
  /** rewrite a foliage geometry's normals toward "outward from the crown centre" (amount 0..1) so cards shade like a volume */
  function bendFoliageNormals(geometry, center = null, amount = 0.75) {
    geometry.computeBoundingBox();
    const c = center ? new THREE.Vector3(...(center.isVector3 ? center.toArray() : center)) : geometry.boundingBox.getCenter(new THREE.Vector3());
    const p = geometry.attributes.position, n = geometry.attributes.normal; const v = new THREE.Vector3(), q = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).sub(c).normalize(); q.fromBufferAttribute(n, i);
      if (q.dot(v) < 0) q.negate(); // double-sided cards: use the face side pointing outward
      q.lerp(v, amount).normalize(); n.setXYZ(i, q.x, q.y, q.z);
    }
    n.needsUpdate = true; return geometry;
  }
  // bark: real London plane (Platanus) scan for normal / roughness / micro-detail, plus a soft world-space mottle
  // (5–15 cm flakes of cream, olive-grey and grey-brown, no outlines, low contrast, seamless on any trunk mesh)
  function barkMat(name, tones, { mottle = 1, normal = 0.8, rough = 1 } = {}) {
    const S = sets.bark_platanus, uvN = uv().div(S.tile);
    const m = new THREE.MeshStandardNodeMaterial({ roughness: 1 });
    m.name = name;
    const t = texture(S.c, uvN).rgb;
    const Lm = dot(vec3(...(manifest.sets.bark_platanus.meanPacked ?? manifest.sets.bark_platanus.mean).map(lin)), LUMA);
    const detail = pow(max(dot(t, LUMA), 1e-4).div(Lm), 0.55); // keep the scan's texture, soften its contrast
    const pw = positionWorld.mul(vec3(1, 0.6, 1)); // flakes slightly taller than wide
    const n1 = mx_noise_float(pw.mul(9)).add(mx_noise_float(pw.mul(21)).mul(0.35));
    const n2 = mx_noise_float(pw.mul(6).add(vec3(13.1, 0, 7.7))).add(mx_noise_float(pw.mul(17)).mul(0.3));
    const [c0, c1, c2] = tones.map(h => { const c = new THREE.Color(h); return vec3(c.r, c.g, c.b); });
    let col = mix(c0, c1, smoothstep(-0.15, 0.2, n1).mul(mottle));
    col = mix(col, c2, smoothstep(0.25, 0.55, n2).mul(0.45 * mottle));
    // large grey-olive patches (25–50 cm) so the trunk stays mottled at mid distance where flakes average out
    const n3 = mx_noise_float(pw.mul(1.8).add(vec3(5.3, 0, 2.1))).add(mx_noise_float(pw.mul(4.2)).mul(0.3));
    col = mix(col, vec3(0.17, 0.18, 0.13), smoothstep(-0.2, 0.3, n3).mul(0.72 * mottle));
    m.colorNode = col.mul(detail).mul(materialColor);
    m.roughnessNode = texture(S.orh, uvN).g.mul(rough);
    m.aoNode = mix(float(1), texture(S.orh, uvN).r, 0.6);
    if (S.n && !LOW) m.normalNode = normalMap(texture(S.n, uvN), vec2(normal));
    tile[name] = S.tile;
    return (mats[name] = m);
  }
  barkMat('bark', ['#77705c', '#9b977c', '#bdb592'], { mottle: 1, normal: 0.7 });          // London plane: grey-brown, olive, cream
  barkMat('barkFicus', ['#7c7a74', '#8c8a83', '#96938b'], { mottle: 0.5, normal: 0.35, rough: 0.9 }); // ficus: smooth grey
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
  const envUsers = ['glass', 'glassDark', 'windowLit', 'storefrontGlass', 'carPaint', 'carGlass', 'chrome', 'water', 'gutterWater', 'puddle']; // ground PBR (incl. wetAsphalt) follows scene.environment, so adjoining surfaces match
  function setEnvMap(t) { for (const n of envUsers) if (mats[n]) { mats[n].envMap = t; mats[n].needsUpdate = true; } lib.envMap = t; texs.envMap = t; }

  // ------------------------------------------------------------ finish
  for (const m of Object.values(mats)) if (m.map && !m.map.anisotropy) m.map.anisotropy = aniso;
  const mat = new Proxy(mats, {
    get(t, k) {
      if (typeof k === 'string' && !(k in t)) { console.warn('[tex] missing material', k); t[k] = new THREE.MeshStandardNodeMaterial({ color: 0xff00ff }); }
      return t[k];
    },
  });
  const texs = { envMap, atlas, storefront: storefrontTex, windowLit: winAtlas.t, groundDecals: mats.groundDecals.map, wallDecals: mats.wallDecals.map, ripple: rippleTex, sets };
  stats.buildMs = Math.round(performance.now() - tBuild);
  stats.ms = Math.round(performance.now() - T0);
  stats.gpuMB = +(stats.gpuBytes / 1048576).toFixed(1);
  stats.downloadMB = +(stats.downloadBytes / 1048576).toFixed(2);
  /** free everything the library made: materials (incl. triplanar / track variants) and canvas, data and KTX2 textures */
  function dispose() {
    for (const m of new Set([...Object.values(mats), ...Object.values(triCache), ...Object.values(trackCache)])) m?.dispose?.();
    for (const t of owned) t.dispose();
    owned.clear();
  }
  const lib = { mat, tex: texs, atlas, tile, uniforms, envMap, emissives, makeCanvasTexture, makeSignAtlas, triplanar, makeWater, asphaltTracks, trackMask, bendFoliageNormals, setEnvMap, dispose, stats, quality };
  setEnvMap(envMap);
  if (typeof window !== 'undefined') window.__texStats = stats;
  console.info(`[tex] ${Object.keys(mats).length} materials, ${stats.textures} textures, ~${stats.gpuMB} MB GPU, ${stats.downloadMB} MB KTX2; load ${stats.loadMs} ms, build ${stats.buildMs} ms`);
  ktx2.dispose();
  return lib;
}

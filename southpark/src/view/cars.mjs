// CARS builder owns this file: vehicle meshes, instanced and driven by sim traffic (RULEBOOK §5, §7a layers 1, 5, 6,
// 11, 13, 14). Reads state.cars / state.parked, never writes the sim.
//
// SHADER-ONLY MATERIALS (RULEBOOK §2 ruling): `contactShadowMat` (soft AO/contact-shadow quad under every car) and
// `beamMat` (headlight pool on the road after dusk) are TSL node materials with no texture. Everything else comes
// from tex.mat: carPaint (instance-tinted clearcoat), carGlass, tire, chrome, plasticBlack, headlight, taillight, plate.
//
// SHAPES are generated, not modelled: every kind has a side profile (roofline, beltline, sill), a plan profile
// (half-width along the length) and a rounded cross-section; the body is lofted through stations along the length,
// with wheel arches cut by raising the sill around each wheel. Glass, pillars, the underbody and the wheel wells are
// picked per loft quad from the same grid, so they share smooth normals. Bumpers, grille, mirrors, door seams, rub
// strips, wipers and bed/van details are placed against the lofted surface (probe()). The archetypes are generic
// 1985–2000 period shapes (aero sedan, compact hatch, 80s three-box, pickup, full-size courier van, cab), not
// copies of a real model. No badge text: brand/fleet names would come from names.mjs (none requested yet).
//
// INSTANCING / LOD: one InstancedMesh per kind per material for near cars (paint, glass, plastic, chrome), shared by
// parked and moving cars; global InstancedMeshes for tyres, hubcaps, headlamps (also indicators and the cab roof
// light), tail lamps, plates and contact shadows; far cars use a shared-body impostor per class (car / pickup / van,
// paint + dark) scaled per kind. Each frame the cars are culled against the camera frustum on the CPU and the nearest
// get the detailed LOD (counts per tier below). frustumCulled is off on these meshes because the CPU does the culling
// per instance. Shadows: only paint bodies cast (near and far); glass, wheels, lamps, plates and contact quads don't.
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { uv, vec2, vec3, float, abs, max, length, exp, dot, smoothstep, clamp, min, uniform } from 'three/tsl';
import { KINDS } from '../sim/traffic.mjs';

// ---------------------------------------------------------------- profiles
/** Monotone cubic (Fritsch–Carlson) through keys [[u, v], ...]. */
function mono(keys) {
  const n = keys.length, xs = keys.map(k => k[0]), ys = keys.map(k => k[1]);
  if (n === 1) return () => ys[0];
  const d = [], m = new Array(n).fill(0);
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  return x => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0; while (x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}

// u runs 0 (rear) → 1 (front). Heights in metres from the road. halfW is a fraction of W/2.
const SPECS = {
  sedan: { // early-90s aero mid-size sedan
    wheelR: 0.31, wheelZ: [1.42, -1.28], tyreW: 0.2,
    top: [[0, 0.9], [0.008, 0.935], [0.04, 0.962], [0.14, 0.99], [0.215, 1.0], [0.3, 1.23], [0.37, 1.365], [0.47, 1.405], [0.58, 1.39], [0.655, 1.2], [0.735, 0.975], [0.8, 0.9], [0.92, 0.835], [0.975, 0.77], [1, 0.6]],
    belt: [[0, 0.86], [0.035, 0.915], [0.15, 0.955], [0.4, 0.94], [0.7, 0.92], [1, 0.6]],
    sill: [[0, 0.38], [0.06, 0.27], [0.14, 0.23], [0.86, 0.23], [0.95, 0.25], [1, 0.31]],
    halfW: [[0, 0.88], [0.025, 0.95], [0.07, 0.985], [0.3, 1], [0.72, 1], [0.9, 0.985], [0.97, 0.95], [1, 0.86]],
    roofW: 0.74, rRoof: 0.085, rRocker: 0.07, bulge: 1.012, crown: 0.045,
    side: [[0.315, 0.665]], pillarB: [0.478, 0.494], bBlack: true, windshield: [0.582, 0.738], backlight: [0.212, 0.372],
    seams: [0.716, 0.486, 0.318], hoodSeams: [0.742, 0.972], trunkSeams: [0.208, 0.04],
    bumper: { y: 0.45, h: 0.25, d: 0.26, mat: 'paint', strip: true, bend: 0.09 },
    head: [{ x: 0.56, y: 0.665, w: 0.44, h: 0.13 }], indF: { x: 0.8, y: 0.655, w: 0.13, h: 0.1 },
    tail: [{ x: 0.58, y: 0.84, w: 0.46, h: 0.15 }], indR: { x: 0.82, y: 0.84, w: 0.1, h: 0.15 }, chmsl: true,
    grille: { y: 0.665, w: 0.5, h: 0.08, slats: 1, mat: 'plastic', chrome: false },
    plateR: { y: 0.66 }, plateF: true, mirror: 'paint', rub: 0.5, handle: 'plastic', antenna: -0.15,
  },
  compact: { // 90s compact hatchback
    wheelR: 0.29, wheelZ: [1.38, -1.17], tyreW: 0.185,
    top: [[0, 0.8], [0.015, 0.95], [0.045, 1.06], [0.09, 1.2], [0.16, 1.335], [0.24, 1.385], [0.55, 1.39], [0.615, 1.31], [0.7, 1.08], [0.755, 0.93], [0.85, 0.84], [0.95, 0.77], [0.99, 0.72], [1, 0.62]],
    belt: [[0, 0.75], [0.04, 0.92], [0.2, 0.94], [0.6, 0.9], [0.74, 0.88], [1, 0.5]],
    sill: [[0, 0.35], [0.05, 0.26], [0.12, 0.22], [0.9, 0.22], [1, 0.29]],
    halfW: [[0, 0.91], [0.03, 0.965], [0.08, 0.995], [0.5, 1], [0.88, 0.985], [0.96, 0.94], [1, 0.85]],
    roofW: 0.76, rRoof: 0.09, rRocker: 0.07, bulge: 1.01, crown: 0.04,
    side: [[0.17, 0.62]], pillarB: [0.43, 0.445], bBlack: true, windshield: [0.598, 0.758], backlight: [0.065, 0.24],
    seams: [0.735, 0.44, 0.17], hoodSeams: [0.762, 0.98], trunkSeams: [0.03],
    bumper: { y: 0.46, h: 0.27, d: 0.24, mat: 'plastic', strip: false, bend: 0.08 },
    head: [{ x: 0.5, y: 0.67, w: 0.38, h: 0.1 }], indF: { x: 0.74, y: 0.66, w: 0.1, h: 0.08 },
    tail: [{ x: 0.64, y: 0.9, w: 0.2, h: 0.22 }], indR: { x: 0.64, y: 0.75, w: 0.18, h: 0.06 }, chmsl: false,
    grille: { y: 0.67, w: 0.5, h: 0.05, slats: 1, mat: 'plastic', chrome: false },
    plateR: { y: 0.66 }, plateF: true, mirror: 'plastic', rub: 0.48, handle: 'plastic', antenna: 0.72,
  },
  boxy: { // 80s three-box sedan: upright greenhouse, flat panels, chrome bumpers, quad sealed-beam lamps
    wheelR: 0.3, wheelZ: [1.5, -1.15], tyreW: 0.19,
    top: [[0, 0.8], [0.008, 0.925], [0.022, 0.965], [0.2, 0.985], [0.245, 0.995], [0.292, 1.3], [0.322, 1.385], [0.6, 1.395], [0.636, 1.36], [0.71, 1.025], [0.728, 0.975], [0.97, 0.905], [0.99, 0.87], [1, 0.72]],
    belt: [[0, 0.78], [0.02, 0.935], [0.5, 0.935], [0.73, 0.925], [1, 0.7]],
    sill: [[0, 0.34], [0.04, 0.25], [0.96, 0.25], [1, 0.32]],
    halfW: [[0, 0.965], [0.012, 0.993], [0.5, 1], [0.988, 0.995], [1, 0.965]],
    roofW: 0.83, rRoof: 0.035, rRocker: 0.03, bulge: 1.003, crown: 0.03,
    side: [[0.305, 0.666]], pillarB: [0.474, 0.494], bBlack: false, windshield: [0.632, 0.726], backlight: [0.243, 0.318],
    seams: [0.71, 0.494, 0.474, 0.31], hoodSeams: [0.73, 0.99], trunkSeams: [0.24, 0.02],
    bumper: { y: 0.44, h: 0.17, d: 0.2, mat: 'chrome', strip: true, bend: 0.02 },
    head: [{ x: 0.4, y: 0.71, w: 0.18, h: 0.13 }, { x: 0.61, y: 0.71, w: 0.18, h: 0.13 }], indF: { x: 0.5, y: 0.44, w: 0.16, h: 0.06, onBumper: true },
    tail: [{ x: 0.56, y: 0.78, w: 0.42, h: 0.17 }], indR: { x: 0.82, y: 0.78, w: 0.1, h: 0.17 }, chmsl: false,
    grille: { y: 0.71, w: 0.55, h: 0.15, slats: 4, mat: 'plastic', chrome: true },
    plateR: { y: 0.7 }, plateF: true, mirror: 'chrome', rub: 0.58, handle: 'chrome', antenna: 0.74, beltTrim: 'chrome',
  },
  pickup: { // late-80s/90s full-size pickup: tall cab, open bed
    wheelR: 0.37, wheelZ: [1.65, -1.45], tyreW: 0.23,
    top: [[0, 1.2], [0.395, 1.215], [0.402, 1.62], [0.41, 1.75], [0.425, 1.79], [0.56, 1.795], [0.585, 1.745], [0.655, 1.285], [0.68, 1.22], [0.95, 1.165], [0.985, 1.1], [1, 0.98]],
    belt: [[0, 1.18], [1, 1.17]],
    sill: [[0, 0.56], [0.05, 0.5], [0.95, 0.48], [1, 0.56]],
    halfW: [[0, 0.985], [0.015, 1], [0.95, 1], [0.985, 0.975], [1, 0.935]],
    roofW: 0.82, rRoof: 0.06, rRocker: 0.04, bulge: 1.0, crown: 0.03,
    side: [[0.43, 0.578]], pillarB: null, windshield: [0.583, 0.66], backlight: [0.399, 0.412], bed: [0.012, 0.396],
    seams: [0.66, 0.428], hoodSeams: [0.672, 0.985], trunkSeams: [],
    bumper: { y: 0.62, h: 0.22, d: 0.22, mat: 'chrome', strip: false, bend: 0.03, rearStep: true },
    head: [{ x: 0.6, y: 0.93, w: 0.3, h: 0.16 }], indF: { x: 0.6, y: 0.8, w: 0.3, h: 0.07 },
    tail: [{ x: 0.9, y: 1.02, w: 0.09, h: 0.34, corner: true }], indR: null, chmsl: true,
    grille: { y: 0.93, w: 0.8, h: 0.2, slats: 4, mat: 'plastic', chrome: true },
    plateR: { y: 0.62, onBumper: true }, plateF: true, mirror: 'chrome', rub: 0, handle: 'chrome', antenna: 0.7,
  },
  van: { // full-size courier van: short nose, tall slab sides, cargo body
    wheelR: 0.34, wheelZ: [1.6, -1.15], tyreW: 0.22,
    top: [[0, 1.95], [0.01, 2.05], [0.035, 2.09], [0.7, 2.1], [0.74, 2.04], [0.8, 1.5], [0.812, 1.36], [0.92, 1.22], [0.985, 1.12], [1, 0.98]],
    belt: [[0, 1.2], [1, 1.2]],
    sill: [[0, 0.46], [0.04, 0.41], [0.96, 0.41], [1, 0.48]],
    halfW: [[0, 0.975], [0.015, 0.997], [0.96, 1], [0.99, 0.96], [1, 0.92]],
    roofW: 0.9, rRoof: 0.09, rRocker: 0.05, bulge: 1.004, crown: 0.03,
    side: [[0.645, 0.792]], pillarB: null, windshield: [0.735, 0.812], backlight: null,
    seams: [0.795, 0.64, 0.63, 0.4], hoodSeams: [0.82, 0.99], trunkSeams: [], tallSeams: [0.63, 0.4],
    bumper: { y: 0.56, h: 0.22, d: 0.22, mat: 'plastic', strip: false, bend: 0.03 },
    head: [{ x: 0.62, y: 0.93, w: 0.3, h: 0.18 }], indF: { x: 0.85, y: 0.93, w: 0.09, h: 0.16 },
    tail: [{ x: 0.9, y: 1.05, w: 0.1, h: 0.42, corner: true }], indR: null, chmsl: true, rearWindows: true,
    grille: { y: 0.93, w: 0.86, h: 0.16, slats: 3, mat: 'plastic', chrome: false },
    plateR: { y: 0.62, onBumper: true }, plateF: true, mirror: 'plastic', rub: 0, handle: 'plastic', antenna: 0,
  },
};
// cab: the sedan archetype with chrome-trimmed bumpers and a lit roof sign
SPECS.cab = { ...SPECS.sedan, bumper: { ...SPECS.sedan.bumper, mat: 'paint', strip: true }, roofLight: true, mirror: 'chrome' };
const FAR_CLASS = { sedan: 'sedan', compact: 'sedan', boxy: 'sedan', cab: 'sedan', pickup: 'pickup', van: 'van' };
const TIER = {
  high:   { stations: 30, arch: 7, wheelSeg: 16, near: 40, nearDist: 42, midDist: 115, farDist: 520 },
  medium: { stations: 24, arch: 6, wheelSeg: 14, near: 26, nearDist: 30, midDist: 85, farDist: 420 },
  low:    { stations: 16, arch: 4, wheelSeg: 10, near: 12, nearDist: 18, midDist: 60, farDist: 320 },
};

function prepSpec(kind) {
  const s = SPECS[kind], k = KINDS[kind];
  const sp = { kind, ...s, L: k.L, W: k.W, H: k.H, fTop: mono(s.top), fBelt: mono(s.belt), fSill: mono(s.sill), fHalf: mono(s.halfW) };
  sp.archR = s.wheelR + 0.075;
  const roofTop = Math.max(...s.top.map(t => t[1]));
  sp.ghFull = roofTop - sp.fBelt(0.5);
  sp.track = k.W / 2 - 0.035 - s.tyreW / 2;
  return sp;
}

/** Half cross-section at u: [[x, y, tag]] from the underbody centre round to the roof centre. tag = segment class. */
function section(sp, u, out = []) {
  const W2 = sp.W / 2, z = (u - 0.5) * sp.L;
  const yT = sp.fTop(u);
  const yB = Math.min(sp.fBelt(u), yT - sp.crown);
  let yS = sp.fSill(u), arch = false;
  for (const wz of sp.wheelZ) {
    const dz = z - wz;
    if (Math.abs(dz) < sp.archR) { const ya = sp.wheelR + Math.sqrt(sp.archR * sp.archR - dz * dz); if (ya > yS) { yS = ya; arch = true; } }
  }
  yS = Math.min(yS, yB - 0.08);
  const w = sp.fHalf(u) * W2;
  const gh = Math.max(0, yT - yB), tg = Math.min(1, gh / sp.ghFull);
  const wg = w * 0.955 + (sp.roofW * W2 - w * 0.955) * tg;
  const rr = Math.min(sp.rRoof, gh * 0.4 + 0.006), rk = sp.rRocker, b = sp.bulge;
  out.length = 0;
  out.push(
    [0, yS + 0.05, 'under'], [w * 0.8, yS, 'rocker'], [w - rk * 0.45, yS + rk * 0.25, 'lower'], [w, yS + rk, 'lower'],
    [w * b, yS + (yB - yS) * 0.55, 'lower'], [w * (1 + (b - 1) * 0.4), yB - 0.045, 'lower'], [w * 0.992, yB, 'crease'],
    [w * 0.992, yB, 'shoulder'], [w * 0.958, yB + Math.min(0.014, gh * 0.3), 'win'], [wg, yT - rr, 'edge'],
    [wg - rr * 0.42, yT - rr * 0.1, 'roof'], [wg * 0.55, yT - Math.min(0.022, gh * 0.06), 'roof'], [0, yT, null],
  );
  out.arch = arch; out.gh = gh; out.yS = yS; out.yB = yB; out.yT = yT; out.w = w;
  return out;
}
const FAR_RING = [0, 3, 5, 6, 7, 8, 9, 11, 12];
const inRange = (u, r) => r && u > r[0] && u < r[1];

/** Is (x, y) (x ≥ 0) inside the half cross-section polygon? */
function insideSec(sec, x, y) {
  let c = false;
  for (let i = 0, j = sec.length - 1; i < sec.length; j = i++) {
    const [xi, yi] = sec[i], [xj, yj] = sec[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
}
/** z of the body surface at (x, y) seen from the front (end = 1) or rear (end = −1); null if the ray misses. */
function probeZ(sp, x, y, end) {
  const sec = [];
  const N = 600;
  for (let i = 0; i <= N; i++) {
    const u = end > 0 ? 1 - i / N : i / N;
    section(sp, u, sec);
    if (insideSec(sec, Math.abs(x), y)) return (u - 0.5) * sp.L;
  }
  return null;
}
/** Surface point + outward normal at (x, y) on the front/rear face. */
function probe(sp, x, y, end) {
  const z = probeZ(sp, x, y, end);
  if (z === null) return null;
  const e = 0.03;
  const zx0 = probeZ(sp, x - e, y, end) ?? z, zx1 = probeZ(sp, x + e, y, end) ?? z;
  const zy0 = probeZ(sp, x, y - e, end) ?? z, zy1 = probeZ(sp, x, y + e, end) ?? z;
  const gx = (zx1 - zx0) / (2 * e), gy = (zy1 - zy0) / (2 * e);
  const n = end > 0 ? [-gx, -gy, 1] : [gx, gy, -1];
  const l = Math.hypot(...n);
  return { x, y, z, n: n.map(v => v / l) };
}
/** Half-width of the body side at (u, y), or null. */
function sideX(sp, u, y) {
  const sec = section(sp, u, []);
  let best = null;
  for (let i = 0; i + 1 < sec.length; i++) {
    const [x0, y0] = sec[i], [x1, y1] = sec[i + 1];
    if ((y0 - y) * (y1 - y) <= 0 && y0 !== y1) { const x = x0 + (x1 - x0) * (y - y0) / (y1 - y0); if (best === null || x > best) best = x; }
  }
  return best;
}

// ---------------------------------------------------------------- geometry assembly
function makeBuilder(THREE) {
  const V = new THREE.Vector3(), Q = new THREE.Quaternion(), Z = new THREE.Vector3(0, 0, 1);
  const geo = {};
  function bucket(name) { return (geo[name] ||= { parts: [], pos: [], nor: [], uv: [] }); }
  function tri(b, a, c, d) { // a, c, d: [x, y, z, nx, ny, nz, u, v]
    for (const p of [a, c, d]) { b.pos.push(p[0], p[1], p[2]); b.nor.push(p[3], p[4], p[5]); b.uv.push(p[6], p[7]); }
  }
  function add(name, g) { bucket(name).parts.push(g.index ? g.toNonIndexed() : g); }
  /** Box (rounded when r > 0) placed at p with its +Z along n (or rotated by quaternion q), optional plan bend. */
  function box(name, w, h, d, p, { r = 0, n = null, q = null, bend = 0, seg = 2, rotY = 0, rotX = 0, rotZ = 0 } = {}) {
    let g = r > 0 ? new RoundedBoxGeometry(w, h, d, seg, Math.min(r, w / 2 - 1e-3, h / 2 - 1e-3, d / 2 - 1e-3)) : new THREE.BoxGeometry(w, h, d);
    if (bend) { const a = g.attributes.position; for (let i = 0; i < a.count; i++) { const x = a.getX(i) / (w / 2); a.setZ(i, a.getZ(i) - bend * x * x); } g.computeVertexNormals(); }
    if (n) { Q.setFromUnitVectors(Z, V.set(n[0], n[1], n[2]).normalize()); g.applyQuaternion(Q); }
    else if (q) g.applyQuaternion(q);
    if (rotX) g.rotateX(rotX);
    if (rotZ) g.rotateZ(rotZ);
    if (rotY) g.rotateY(rotY);
    g.translate(p[0], p[1], p[2]);
    add(name, g);
    return g;
  }
  function finish() {
    const out = {};
    for (const [name, b] of Object.entries(geo)) {
      const parts = [...b.parts];
      if (b.pos.length) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
        g.setAttribute('normal', new THREE.Float32BufferAttribute(b.nor, 3));
        g.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
        parts.push(g);
      }
      for (const p of parts) { for (const k of Object.keys(p.attributes)) if (!['position', 'normal', 'uv'].includes(k)) p.deleteAttribute(k); if (!p.attributes.uv) p.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(p.attributes.position.count * 2), 2)); }
      out[name] = parts.length === 1 ? parts[0] : mergeGeometries(parts, false);
      out[name].computeBoundingSphere();
    }
    return out;
  }
  return { bucket, tri, box, add, finish };
}

/** Loft the body of a spec into material buckets. lod: 'near' | 'far'. */
function loftBody(THREE, B, sp, { stations, arch, far = false, xfar = false }) {
  // stations: uniform + arch-dense + every key that should be crisp (glass edges, pillar edges, seams)
  const us = [];
  for (let i = 0; i <= stations; i++) us.push(i / stations);
  for (const wz of sp.wheelZ) for (let k = 0; k <= arch * 2; k++) { const z = wz + sp.archR * Math.cos(Math.PI * k / (arch * 2)); us.push(z / sp.L + 0.5); }
  const keys = xfar ? [...sp.windshield, ...(sp.backlight || [])] : [...sp.side.flat(), ...(sp.pillarB || []), ...sp.windshield, ...(sp.backlight || []), ...(sp.bed || [])];
  if (!far) for (const t of sp.top) keys.push(t[0]);
  for (const k of keys) us.push(k);
  us.sort((a, b) => a - b);
  const U = us.filter((u, i) => u >= 0 && u <= 1 && (i === 0 || u - us[i - 1] > (far ? 0.02 : 0.003)));
  if (U[U.length - 1] < 1) U.push(1);
  const ring = far ? FAR_RING : null;
  const secs = U.map(u => { const s = section(sp, u); return ring ? Object.assign(ring.map(i => s[i]), { arch: s.arch, gh: s.gh }) : s; });
  const nH = secs[0].length;              // half-ring points (incl. both axis points)
  const nR = nH * 2 - 2;                  // full ring (axis points shared)
  const ringPt = (sec, j) => j < nH ? [sec[j][0], sec[j][1]] : [-sec[nR - j][0], sec[nR - j][1]];
  const halfSeg = j => (j < nH - 1 ? j : nR - 1 - j); // segment index in the half ring
  const P = U.map((u, i) => { const z = (u - 0.5) * sp.L; const a = []; for (let j = 0; j < nR; j++) { const [x, y] = ringPt(secs[i], j); a.push([x, y, z]); } return a; });
  // smooth normals over the whole grid (area-weighted, degenerate quads add nothing)
  const N = P.map(r => r.map(() => [0, 0, 0]));
  const cross = (a, b, c) => { const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2]; return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]; };
  for (let i = 0; i + 1 < U.length; i++) for (let j = 0; j < nR; j++) {
    const j1 = (j + 1) % nR;
    const n = cross(P[i][j], P[i][j1], P[i + 1][j]), n2 = cross(P[i + 1][j], P[i][j1], P[i + 1][j1]);
    for (const [a, b] of [[i, j], [i + 1, j], [i, j1], [i + 1, j1]]) { N[a][b][0] += n[0] + n2[0]; N[a][b][1] += n[1] + n2[1]; N[a][b][2] += n[2] + n2[2]; }
  }
  for (const r of N) for (const n of r) { const l = Math.hypot(...n) || 1; n[0] /= l; n[1] /= l; n[2] /= l; }
  const V = (i, j) => { const p = P[i][j], n = N[i][j]; return [p[0], p[1], p[2], n[0], n[1], n[2], p[2], p[1] + Math.abs(p[0])]; };
  const tagOf = (sec, hs) => sec[hs][2];
  for (let i = 0; i + 1 < U.length; i++) {
    const um = (U[i] + U[i + 1]) / 2, secA = secs[i], secB = secs[i + 1];
    const isArch = secA.arch || secB.arch, gh = Math.min(secA.gh, secB.gh);
    for (let j = 0; j < nR; j++) {
      const hs = halfSeg(j), tag = tagOf(secA, hs);
      if (tag === 'crease') continue;
      let mat = 'paint';
      if (tag === 'under') mat = 'plastic';
      else if (isArch && (tag === 'rocker' || (tag === 'lower' && hs <= (far ? 1 : 2)))) mat = 'plastic';   // wheel well
      else if (tag === 'win' && gh > 0.12 && (sp.side.some(r => inRange(um, r)) || (sp.bBlack && inRange(um, sp.pillarB)))) mat = 'glass';
      else if ((tag === 'roof' || (far && tag === 'edge')) && (inRange(um, sp.windshield) || inRange(um, sp.backlight))) mat = 'glass';
      if (sp.bed && inRange(um, sp.bed) && (tag === 'edge' || tag === 'roof')) continue;   // open pickup bed
      if (far && mat !== 'paint') mat = 'dark';
      const j1 = (j + 1) % nR;
      const a = V(i, j), b = V(i + 1, j), c = V(i, j1), d = V(i + 1, j1);
      const bk = B.bucket(mat);
      const area = Math.hypot(...cross(P[i][j], P[i + 1][j], P[i][j1])) + Math.hypot(...cross(P[i + 1][j], P[i + 1][j1], P[i][j1]));
      if (area < 1e-7) continue;
      B.tri(bk, a, c, b); B.tri(bk, b, c, d);
    }
  }
  // end caps (flat): rear (u=0) faces −Z, front (u=1) faces +Z
  for (const [i, nz] of [[0, -1], [U.length - 1, 1]]) {
    const r = P[i]; let cx = 0, cy = 0; for (const p of r) { cx += p[0]; cy += p[1]; } cx /= r.length; cy /= r.length;
    const bk = B.bucket(far ? 'paint' : 'paint');
    for (let j = 0; j < nR; j++) {
      const p = r[j], q = r[(j + 1) % nR], c = [cx, cy, p[2]];
      const A = [p[0], p[1], p[2], 0, 0, nz, p[0], p[1]], Bq = [q[0], q[1], q[2], 0, 0, nz, q[0], q[1]], C = [c[0], c[1], c[2], 0, 0, nz, c[0], c[1]];
      if (nz > 0) B.tri(bk, A, Bq, C); else B.tri(bk, A, C, Bq);
    }
  }
  return { U, secs };
}

/** Ribbon across the body at station u, from half-ring index j0 to j1, mirrored to both sides when `across`. */
function seamRibbon(B, sp, u, j0, j1, { width = 0.0055, lift = 0.003, across = false, mat = 'plastic' } = {}) {
  const sec = section(sp, u, []);
  const z = (u - 0.5) * sp.L;
  const pts = [];
  for (let j = j0; j <= j1; j++) pts.push(sec[j]);
  const sides = across ? [1, -1] : [1, -1];
  for (const sx of sides) {
    for (let k = 0; k + 1 < pts.length; k++) {
      const [x0, y0] = pts[k], [x1, y1] = pts[k + 1];
      const dx = x1 - x0, dy = y1 - y0, l = Math.hypot(dx, dy);
      if (l < 1e-4) continue;
      const nx = dy / l, ny = -dx / l;       // outward normal of the half section (points away from the body)
      const o = lift;
      const A = [sx * (x0 + nx * o), y0 + ny * o], C = [sx * (x1 + nx * o), y1 + ny * o];
      const N = [sx * nx, ny, 0];
      const v = (p, dz) => [p[0], p[1], z + dz, N[0], N[1], N[2], 0, 0];
      const bk = B.bucket(mat);
      if (sx > 0) { B.tri(bk, v(A, -width), v(C, -width), v(A, width)); B.tri(bk, v(C, -width), v(C, width), v(A, width)); }
      else { B.tri(bk, v(A, -width), v(A, width), v(C, -width)); B.tri(bk, v(C, -width), v(A, width), v(C, width)); }
    }
  }
}
/** Longitudinal strip along the body side at height y between u0 and u1 (skips where the side is missing). */
function sideStrip(B, sp, u0, u1, y, h, { mat = 'plastic', proud = 0.012, steps = 14 } = {}) {
  let prev = null;
  for (let k = 0; k <= steps; k++) {
    const u = u0 + (u1 - u0) * k / steps;
    const sec = section(sp, u, []);
    const ok = y - h / 2 > sec.yS + 0.04 && y + h / 2 < sec.yB;
    const x = ok ? sideX(sp, u, y) : null;
    const cur = x === null ? null : { x: x + proud, z: (u - 0.5) * sp.L };
    if (prev && cur) for (const sx of [1, -1]) {
      const bk = B.bucket(mat);
      const p = (q, yy, ny) => [sx * q.x, yy, q.z, sx * 0.97, ny, 0, 0, 0];
      const a = p(prev, y - h / 2, -0.2), b = p(cur, y - h / 2, -0.2), c = p(prev, y + h / 2, 0.2), d = p(cur, y + h / 2, 0.2);
      if (sx > 0) { B.tri(bk, a, c, b); B.tri(bk, b, c, d); } else { B.tri(bk, a, b, c); B.tri(bk, b, d, c); }
      // top lip so the strip reads as a raised moulding
      const e = p({ x: prev.x - proud, z: prev.z }, y + h / 2, 1), f = p({ x: cur.x - proud, z: cur.z }, y + h / 2, 1);
      if (sx > 0) { B.tri(bk, c, e, d); B.tri(bk, d, e, f); } else { B.tri(bk, c, d, e); B.tri(bk, d, f, e); }
    }
    prev = cur;
  }
}

/** Bumper-style bar: a rounded rectangle (height h, depth d, corner r) swept across the width along a plan curve
 *  z = −bend·(x/halfW)², so it wraps around the corners. Faces +Z when end = 1, −Z when end = −1. */
function bentBar(B, mat, halfW, h, d, r, bend, cy, cz, end, { steps = 12, corner = 3 } = {}) {
  const prof = [];   // (zOff, yOff) round the rectangle, counter-clockwise seen from +X
  const rr = Math.min(r, h / 2 - 1e-3, d / 2 - 1e-3);
  const cs = [[d / 2 - rr, h / 2 - rr, 0], [-d / 2 + rr, h / 2 - rr, Math.PI / 2], [-d / 2 + rr, -h / 2 + rr, Math.PI], [d / 2 - rr, -h / 2 + rr, 1.5 * Math.PI]];
  for (const [zc, yc, a0] of cs) for (let k = 0; k <= corner; k++) { const a = a0 + (Math.PI / 2) * k / corner; prof.push([zc + Math.cos(a) * rr, yc + Math.sin(a) * rr, Math.cos(a), Math.sin(a)]); }
  const path = [];
  for (let k = 0; k <= steps; k++) {
    const x = -halfW + 2 * halfW * k / steps, t = x / halfW;
    const dz = -bend * t * t, slope = -2 * bend * t / halfW;   // dz/dx
    const ln = Math.hypot(1, slope);
    path.push({ x, z: dz, tx: 1 / ln, tz: slope / ln });
  }
  const bk = B.bucket(mat);
  const P = (pi, k) => {
    const q = path[k], [pz, py, nz, ny] = prof[pi];
    // the profile's local z axis is the path normal (−tz, tx) in plan
    const nxp = -q.tz, nzp = q.tx;
    const x = q.x + nxp * pz, z = q.z + nzp * pz;
    const px = end > 0 ? x : -x, pzz = end > 0 ? z : -z;
    const nx = nxp * nz, nzz = nzp * nz;
    return [px, cy + py, cz + pzz, end > 0 ? nx : -nx, ny, end > 0 ? nzz : -nzz, 0, 0];
  };
  for (let k = 0; k < steps; k++) for (let pi = 0; pi < prof.length; pi++) {
    const p1 = (pi + 1) % prof.length;
    const a = P(pi, k), b = P(pi, k + 1), c = P(p1, k), dd = P(p1, k + 1);
    B.tri(bk, a, b, c); B.tri(bk, b, dd, c);   // end < 0 is a half-turn about Y, so the winding stays
  }
  for (const k of [0, steps]) {           // end caps
    const sgn = k === 0 ? -1 : 1;
    const ctr = P(0, k).slice(); ctr[1] = cy; ctr[2] = cz + (end > 0 ? path[k].z : -path[k].z);
    for (let pi = 0; pi < prof.length; pi++) {
      const a = P(pi, k), b = P((pi + 1) % prof.length, k);
      const n = end > 0 ? [sgn * path[k].tx, 0, sgn * path[k].tz] : [-sgn * path[k].tx, 0, -sgn * path[k].tz];
      const v = q => [q[0], q[1], q[2], n[0], n[1], n[2], 0, 0];
      if (sgn > 0) B.tri(bk, v(ctr), v(a), v(b)); else B.tri(bk, v(ctr), v(b), v(a));
    }
  }
}

/** Build all near-LOD body geometry for one kind. Returns { geos, lamps, plates, wheels }. */
function buildKind(THREE, kind, tier, detail) {
  const sp = prepSpec(kind);
  const B = makeBuilder(THREE);
  loftBody(THREE, B, sp, { stations: detail ? tier.stations : Math.round(tier.stations * 0.7), arch: tier.arch });
  const W2 = sp.W / 2, L2 = sp.L / 2;
  const matOf = m => m === 'paint' ? 'paint' : m === 'chrome' ? 'chrome' : 'plastic';
  // bumpers
  const bm = sp.bumper;
  for (const end of [1, -1]) {
    const yb = end < 0 && bm.rearStep ? bm.y + 0.02 : bm.y;
    const wHalf = (sideX(sp, end > 0 ? 0.97 : 0.03, yb) ?? W2 * 0.95) + 0.025;
    const zc = end * (L2 - bm.d / 2 + 0.05);
    bentBar(B, matOf(bm.mat), wHalf, bm.h, bm.d, Math.min(0.07, bm.h / 2.2), bm.bend, yb, zc, end, { steps: detail ? 12 : 6, corner: detail ? 3 : 1 });
    if (bm.strip) bentBar(B, 'plastic', wHalf * 0.96, 0.055, 0.03, 0.012, bm.bend * 0.96, yb + 0.01, end * (L2 + 0.05 + 0.008), end, { steps: detail ? 10 : 5, corner: 1 });
    if (bm.mat === 'chrome' && detail) for (const sx of [-1, 1]) B.box('plastic', 0.06, bm.h * 1.02, bm.d * 0.9, [sx * (wHalf - 0.06), yb, zc - end * 0.02], { r: 0.02, seg: 1 }); // rubber end caps
    if (end < 0 && bm.rearStep) B.box('plastic', wHalf * 1.2, 0.02, 0.1, [0, yb + bm.h / 2 + 0.006, zc - end * 0.04], {}); // step pad
  }
  // grille + surround + slats
  const gr = sp.grille;
  const gp = probe(sp, 0, gr.y, 1);
  if (gp) {
    B.box('plastic', gr.w, gr.h, 0.05, [0, gr.y, gp.z - 0.012], { n: gp.n, r: 0.012, seg: 1 });
    if (gr.chrome) B.box('chrome', gr.w + 0.04, gr.h + 0.04, 0.03, [0, gr.y, gp.z - 0.02], { n: gp.n, r: 0.015, seg: 1 });
    if (detail) for (let s = 0; s < gr.slats; s++) {
      const y = gr.y - gr.h / 2 + gr.h * (s + 0.5) / gr.slats;
      B.box(gr.chrome ? 'chrome' : 'plastic', gr.w * 0.96, Math.min(0.018, gr.h / gr.slats * 0.35), 0.02, [0, y, gp.z + 0.016], { n: gp.n });
    }
  }
  // lamps: placed on the front / rear faces (instanced globally; recorded as local transforms)
  const lamps = [];
  const lamp = (type, x, y, w, h, end, { onBumper = false, corner = false } = {}) => {
    let p;
    if (onBumper) p = { x, y, z: end * (L2 + 0.05) - end * bm.bend * (x / W2) ** 2, n: [0, 0, end] };
    else if (corner) { const z = end * (L2 - 0.02); p = { x: Math.sign(x) * ((sideX(sp, end > 0 ? 0.99 : 0.01, y) ?? W2 * 0.95) - 0.035), y, z, n: [Math.sign(x) * 0.35, 0, end] }; }
    else p = probe(sp, x, y, end);
    if (!p) return;
    const ny = Math.max(-0.3, Math.min(0.45, p.n[1] / Math.hypot(...p.n)));
    const nx = p.n[0] / Math.hypot(...p.n), l = Math.hypot(nx, ny, end), n = [nx / l, ny / l, end / l];
    lamps.push({ type, pos: [p.x, p.y, p.z - end * 0.014], n, size: [w, h, 0.045] });
  };
  for (const h of sp.head) for (const sx of [-1, 1]) lamp('head', sx * h.x, h.y, h.w, h.h, 1);
  if (sp.indF) for (const sx of [-1, 1]) lamp(sx > 0 ? 'indL' : 'indR', sx * sp.indF.x, sp.indF.y, sp.indF.w, sp.indF.h, 1, { onBumper: sp.indF.onBumper });
  for (const t of sp.tail) for (const sx of [-1, 1]) lamp('tail', sx * t.x, t.y, t.w, t.h, -1, { corner: t.corner });
  if (sp.indR) for (const sx of [-1, 1]) lamp(sx > 0 ? 'indL' : 'indR', sx * sp.indR.x, sp.indR.y, sp.indR.w, sp.indR.h, -1);
  if (sp.chmsl) {
    if (sp.backlight) { const u = sp.backlight[0] + 0.012; const y = sp.fTop(u) + 0.01; lamps.push({ type: 'chmsl', pos: [0, y, (u - 0.5) * sp.L], n: [0, 0.5, -0.86], size: [0.26, 0.04, 0.03] }); }
    else lamps.push({ type: 'chmsl', pos: [0, sp.fTop(0.02) - 0.08, -L2 + 0.0], n: [0, 0, -1], size: [0.3, 0.05, 0.03] });
  }
  if (sp.roofLight) lamps.push({ type: 'roof', pos: [0, sp.fTop(0.5) + 0.125, -0.05], n: [0, 0, 1], size: [0.86, 0.19, 0.3] });
  // lamp bezels (dark surround makes each lamp read as a unit)
  if (detail) for (const lp of lamps) if (lp.type !== 'roof' && lp.type !== 'chmsl') B.box('plastic', lp.size[0] + 0.025, lp.size[1] + 0.025, 0.03, [lp.pos[0] - lp.n[0] * 0.02, lp.pos[1] - lp.n[1] * 0.02, lp.pos[2] - lp.n[2] * 0.022], { n: lp.n });
  if (sp.roofLight) { B.box('plastic', 0.9, 0.035, 0.34, [0, sp.fTop(0.5) + 0.02, -0.05], { r: 0.012, seg: 1 }); B.box('plastic', 0.92, 0.025, 0.33, [0, sp.fTop(0.5) + 0.23, -0.05], { r: 0.01, seg: 1 }); }
  // plates: front on the bumper, rear on the trunk lid / bumper
  const plates = [];
  {
    const y = sp.plateR.y;
    let p = sp.plateR.onBumper ? { x: 0, y, z: -(L2 + 0.052), n: [0, 0, -1] } : probe(sp, 0, y, -1);
    if (p) { plates.push({ pos: [0, y, p.z + 0.016 * p.n[2]], n: p.n }); B.box('plastic', 0.34, 0.18, 0.02, [0, y, p.z + 0.002 * p.n[2]], { n: p.n }); }
    if (sp.plateF) plates.push({ pos: [0, bm.y - 0.01, L2 + 0.052 + 0.004], n: [0, 0, 1] });
  }
  // mirrors at the A-pillar base
  {
    const u = sp.windshield[1] - 0.025, z = (u - 0.5) * sp.L, sec = section(sp, u, []);
    const y = sec.yB + 0.12, x = sec.w * 0.99 + 0.1;
    for (const sx of [-1, 1]) {
      B.box(matOf(sp.mirror), 0.1, 0.13, 0.2, [sx * x, y, z - 0.03], { r: 0.035, seg: detail ? 2 : 1, rotY: sx * 0.12 });
      B.box('plastic', 0.09, 0.05, 0.08, [sx * (x - 0.07), y - 0.03, z], {});
      if (detail) B.box('glass', 0.01, 0.1, 0.16, [sx * (x - 0.052 + 0.0), y, z - 0.03], { rotY: sx * 0.12 });
    }
  }
  // details: seams, mouldings, handles, wipers, antenna, bed / van specifics
  if (detail) {
    for (const u of sp.seams) seamRibbon(B, sp, u, 3, 7, {});
    if (sp.tallSeams) for (const u of sp.tallSeams) seamRibbon(B, sp, u, 7, 9, {});
    for (const u of [...sp.hoodSeams, ...sp.trunkSeams]) seamRibbon(B, sp, u, 7, 12, { width: 0.0045 });
    if (sp.rub) {
      const [f, r] = [sp.wheelZ[0] / sp.L + 0.5, sp.wheelZ[1] / sp.L + 0.5], a = sp.archR / sp.L;
      sideStrip(B, sp, r + a + 0.01, f - a - 0.01, sp.rub, 0.055, { mat: sp.beltTrim === 'chrome' ? 'chrome' : 'plastic' });
      sideStrip(B, sp, f + a + 0.01, 0.985, sp.rub, 0.055, { steps: 4 });
      sideStrip(B, sp, 0.015, r - a - 0.01, sp.rub, 0.055, { steps: 4 });
    }
    for (const rg of sp.side) sideStrip(B, sp, rg[0] + 0.003, rg[1] - 0.003, section(sp, (rg[0] + rg[1]) / 2, []).yB + 0.006, 0.022, { mat: sp.beltTrim === 'chrome' ? 'chrome' : 'plastic', proud: 0.004, steps: 10 });
    // door handles just behind each door's front edge
    const doorFronts = sp.seams.slice(0, sp.kind === 'van' ? 1 : 2);
    for (const u0 of doorFronts) {
      const u = u0 - 0.085, y = section(sp, u, []).yB - 0.07, x = sideX(sp, u, y);
      if (x !== null) for (const sx of [-1, 1]) B.box(matOf(sp.handle), 0.025, 0.035, 0.13, [sx * (x + 0.008), y, (u - 0.5) * sp.L], { r: 0.01, seg: 1 });
    }
    // wipers resting at the cowl
    { const u = sp.windshield[0] + (sp.windshield[1] - sp.windshield[0]) * 0.88, y = sp.fTop(u) + 0.02, z = (u - 0.5) * sp.L;
      for (const x of [-0.28, 0.3]) B.box('plastic', 0.6, 0.014, 0.025, [x, y, z], { rotY: -0.06 }); }
    if (sp.antenna) { const u = sp.antenna > 0 ? sp.antenna : 0.5 + sp.antenna, z = (u - 0.5) * sp.L, sec = section(sp, u, []);
      B.box('chrome', 0.006, 0.78, 0.006, [-sec.w * 0.9, sec.yT + 0.39, z], { rotX: sp.antenna > 0 ? -0.08 : 0.05 }); }
  }
  // wheel-well liners: a dark disc inside each arch so you never see through the car
  for (const wz of sp.wheelZ) for (const sx of [-1, 1]) {
    const bk = B.bucket('plastic'), xw = sx * (W2 - 0.26), R = sp.archR, n = 10;
    for (let k = 0; k < n; k++) {
      const a0 = Math.PI * k / n, a1 = Math.PI * (k + 1) / n;
      const p0 = [xw, sp.wheelR + Math.sin(a0) * R, wz + Math.cos(a0) * R], p1 = [xw, sp.wheelR + Math.sin(a1) * R, wz + Math.cos(a1) * R], c = [xw, sp.wheelR - 0.08, wz];
      const v = p => [p[0], p[1], p[2], sx, 0, 0, 0, 0];
      if (sx > 0) B.tri(bk, v(c), v(p1), v(p0)); else B.tri(bk, v(c), v(p0), v(p1));
    }
  }
  // pickup bed: floor, inner walls, front wall, tailgate inner face, wheel humps, tailgate handle
  if (sp.bed) {
    const z0 = (sp.bed[0] - 0.5) * sp.L, z1 = (sp.bed[1] - 0.5) * sp.L, zl = z1 - z0, zc = (z0 + z1) / 2;
    const sec = section(sp, (sp.bed[0] + sp.bed[1]) / 2, []), xi = sec.w * 0.955 - 0.035, yF = 0.95, yR = sec.yT;
    B.box('plastic', xi * 2, 0.03, zl, [0, yF, zc], {});
    for (const sx of [-1, 1]) B.box('paint', 0.04, yR - yF, zl, [sx * (xi - 0.0), (yF + yR) / 2, zc], {});
    B.box('paint', xi * 2, yR - yF + 0.02, 0.05, [0, (yF + yR) / 2, z1 - 0.01], {});
    B.box('paint', xi * 2, yR - yF, 0.05, [0, (yF + yR) / 2, z0 + 0.02], {});
    const rz = sp.wheelZ[1];
    for (const sx of [-1, 1]) B.box('plastic', 0.26, 0.24, sp.archR * 2, [sx * (xi - 0.15), yF + 0.12, rz], { r: 0.06, seg: 2 });
    B.box('chrome', 0.22, 0.05, 0.03, [0, 1.08, -L2 - 0.004], { r: 0.01, seg: 1 });
    seamRibbon(B, sp, 0.012, 7, 9, {});
  }
  // van: rear door windows, centre seam, high step
  if (sp.rearWindows) {
    for (const sx of [-1, 1]) { const p = probe(sp, sx * 0.45, 1.6, -1); if (p) B.box('glass', 0.66, 0.46, 0.03, [p.x, p.y, p.z + 0.006], { n: p.n, r: 0.03, seg: 1 }); }
    B.box('plastic', 0.014, 1.55, 0.012, [0, 1.25, -L2 - 0.004], {});
    B.box('chrome', 0.16, 0.04, 0.03, [0.12, 1.15, -L2 - 0.01], { r: 0.01, seg: 1 });
  }
  // contact patch reference for wheels
  const wheels = [];
  for (const wz of sp.wheelZ) for (const sx of [-1, 1]) wheels.push({ x: sx * sp.track, z: wz, front: wz > 0, left: sx > 0 });
  return { sp, geos: B.finish(), lamps, plates, wheels };
}

/** Far impostor body: coarse loft, paint + one dark bucket (glass, wheels, bumpers, underbody). */
function buildFar(THREE, kind, xfar = false) {
  const sp = prepSpec(kind);
  const B = makeBuilder(THREE);
  loftBody(THREE, B, sp, { stations: xfar ? 5 : 8, arch: xfar ? 1 : 2, far: true, xfar });
  if (xfar) return { sp, geos: B.finish() };
  const W2 = sp.W / 2, L2 = sp.L / 2;
  for (const wz of sp.wheelZ) for (const sx of [-1, 1]) {
    const g = new THREE.CylinderGeometry(sp.wheelR, sp.wheelR, sp.tyreW, 7, 1, true); g.rotateZ(Math.PI / 2); g.translate(sx * sp.track, sp.wheelR, wz);
    const c = new THREE.CircleGeometry(sp.wheelR * 0.97, 7); c.rotateY(sx * Math.PI / 2); c.translate(sx * (sp.track + sp.tyreW / 2), sp.wheelR, wz); B.add('dark', c);
    B.add('dark', g);
  }
  for (const end of [1, -1]) B.box('dark', W2 * 1.9, sp.bumper.h, 0.2, [0, sp.bumper.y, end * (L2 - 0.06)], {});
  if (sp.bed) { const z0 = (sp.bed[0] - 0.5) * sp.L, z1 = (sp.bed[1] - 0.5) * sp.L; B.box('dark', W2 * 1.8, 0.02, z1 - z0, [0, 1.0, (z0 + z1) / 2], {}); }
  return { sp, geos: B.finish() };
}

/** Unit lamp lens: a box whose front face (+Z) is chamfered, back face omitted (18 triangles). */
function chamferBox(THREE, c) {
  const h = 0.5, i = h - c;
  const F = [[-i, -i, h], [i, -i, h], [i, i, h], [-i, i, h]], E = [[-h, -h, h - c], [h, -h, h - c], [h, h, h - c], [-h, h, h - c]], Bk = [[-h, -h, -h], [h, -h, -h], [h, h, -h], [-h, h, -h]];
  const pos = [];
  const quad = (a, b, cc, d) => pos.push(...a, ...b, ...cc, ...a, ...cc, ...d);
  quad(F[0], F[1], F[2], F[3]);
  for (let k = 0; k < 4; k++) { const k1 = (k + 1) % 4; quad(E[k], E[k1], F[k1], F[k]); quad(Bk[k], Bk[k1], E[k1], E[k]); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(pos.length / 3 * 2), 2));
  g.computeVertexNormals();
  return g;
}

function buildWheel(THREE, seg) {
  // profile (radius, axial) for a 0.31 m tyre, 0.2 m wide; outer face toward +axial (→ +X after rotation)
  const V2 = (r, a) => new THREE.Vector2(r, a);
  const tyre = new THREE.LatheGeometry([V2(0.29, -0.1), V2(0.31, -0.08), V2(0.316, -0.02), V2(0.314, 0.055), V2(0.298, 0.094), V2(0.255, 0.103), V2(0.205, 0.088), V2(0.195, 0.03)], seg);
  const cap = new THREE.LatheGeometry([V2(0.207, 0.086), V2(0.185, 0.078), V2(0.12, 0.062), V2(0.06, 0.068), V2(0.035, 0.084), V2(0.0, 0.086)], seg);
  for (const g of [tyre, cap]) { g.rotateZ(-Math.PI / 2); g.deleteAttribute('uv'); g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2)); }
  // vent slots on the wheel cover read as dark rubber-coloured holes
  const slots = [];
  for (let k = 0; k < 8; k++) {
    const a = k / 8 * Math.PI * 2, r = 0.145;
    const s = new THREE.PlaneGeometry(0.03, 0.05); s.rotateY(Math.PI / 2); s.rotateX(a); s.translate(0.0675, Math.cos(a) * r, Math.sin(a) * r);
    s.deleteAttribute('uv'); s.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(s.attributes.position.count * 2), 2));
    slots.push(s.toNonIndexed());
  }
  const tyreAll = mergeGeometries([tyre.toNonIndexed(), ...slots], false);
  const capG = cap.toNonIndexed();
  tyreAll.computeBoundingSphere(); capG.computeBoundingSphere();
  return { tyre: tyreAll, cap: capG, r0: 0.31 };
}

// ---------------------------------------------------------------- build
export async function build(ctx) {
  const { THREE, tex, quality = 'high' } = ctx;
  const off = ctx.off || new Set();
  const detail = !off.has('cars-detail') && quality !== 'low';
  const tier = TIER[quality] || TIER.high;
  const group = new THREE.Group();
  group.name = 'cars';
  const M = tex.mat;
  const mats = { paint: M.carPaint, glass: M.carGlass, plastic: M.plasticBlack, chrome: M.chrome, dark: M.carGlass };

  // shader-only materials (declared at the top of this file)
  const contactShadowMat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  {
    const q = abs(uv().mul(2).sub(1));                                     // 0 at centre, 1 at the quad edge (x across, y along)
    const e = max(q.sub(vec2(0.5, 0.68)), 0).div(vec2(0.5, 0.32));
    const body = float(1).sub(clamp(length(e), 0, 1)).pow(1.6).mul(0.62);
    const core = float(1).sub(smoothstep(0.35, 0.8, max(q.x.div(0.78), q.y.div(0.9)))).mul(0.25);
    const d = q.sub(vec2(0.74, 0.6));
    const tyres = exp(dot(d, d).mul(-60)).mul(0.35);
    contactShadowMat.colorNode = vec3(0.012, 0.011, 0.01);
    contactShadowMat.opacityNode = min(body.add(core).add(tyres), 0.9);
  }
  const beamStrength = uniform(0);                                         // 0 by day → ~0.3 when dark (from the clock)
  const beamMat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
  {
    const p = uv().mul(2).sub(1);                                          // x across, y along (−1 near the car, +1 far)
    const along = p.y.mul(0.5).add(0.5);
    const spread = along.mul(0.75).add(0.25);
    const lat = p.x.div(spread);
    const fall = float(1).sub(along).pow(1.8).mul(smoothstep(0, 0.1, along));
    beamMat.colorNode = vec3(1.0, 0.88, 0.66).mul(exp(lat.mul(lat).mul(-3.0)).mul(fall).mul(beamStrength));
  }

  // ---- geometry
  const kinds = Object.keys(SPECS);
  const K = {};
  for (const kind of kinds) K[kind] = buildKind(THREE, kind, tier, detail);
  const FAR = {};
  for (const cls of ['sedan', 'pickup', 'van']) FAR[cls] = buildFar(THREE, cls);
  const XFAR = buildFar(THREE, 'sedan', true);
  const wheel = buildWheel(THREE, detail ? tier.wheelSeg : Math.max(8, tier.wheelSeg - 4));
  const lampGeo = chamferBox(THREE, 0.16);
  const plateGeo = new THREE.PlaneGeometry(0.305, 0.152);
  const shadowGeo = new THREE.PlaneGeometry(1, 1); shadowGeo.rotateX(-Math.PI / 2);
  const beamGeo = new THREE.PlaneGeometry(1, 1); beamGeo.rotateX(-Math.PI / 2);

  // ---- instanced batches
  const batches = [];
  function batch(name, geo, mat, cap, { color = false, cast = false } = {}) {
    const mesh = new THREE.InstancedMesh(geo, mat, cap);
    mesh.name = 'cars:' + name;
    mesh.frustumCulled = false;         // CPU-culled per instance every frame (see header)
    mesh.castShadow = cast; mesh.receiveShadow = !(mat === contactShadowMat || mat === beamMat);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    if (color) { mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3).fill(1), 3); mesh.instanceColor.setUsage(THREE.DynamicDrawUsage); }
    mesh.count = 0;
    const b = { name, mesh, n: 0, cap, m: mesh.instanceMatrix.array, c: color ? mesh.instanceColor.array : null, tris: (geo.index ? geo.index.count : geo.attributes.position.count) / 3, cast };
    batches.push(b); group.add(mesh);
    return b;
  }
  const nearCap = tier.near;
  const NB = {};
  for (const kind of kinds) {
    NB[kind] = {};
    for (const [mname, g] of Object.entries(K[kind].geos)) NB[kind][mname] = batch(`${kind}.${mname}`, g, mats[mname], nearCap, { color: mname === 'paint', cast: mname === 'paint' });
  }
  const maxCars = 420;
  const FB = {};
  for (const cls of Object.keys(FAR)) {
    FB[cls] = {};
    for (const [mname, g] of Object.entries(FAR[cls].geos)) FB[cls][mname] = batch(`far-${cls}.${mname}`, g, mats[mname], maxCars, { color: mname === 'paint', cast: mname === 'paint' });
  }
  const XB = {};
  for (const [mname, g] of Object.entries(XFAR.geos)) XB[mname] = batch(`xfar.${mname}`, g, mats[mname], maxCars, { color: mname === 'paint', cast: false });
  const tyreB = batch('tyre', wheel.tyre, M.tire, nearCap * 4);
  const capB = batch('hubcap', wheel.cap, M.chrome, nearCap * 4);
  const headB = batch('headlamp', lampGeo, M.headlight, maxCars * 7, { color: true });
  const tailB = batch('taillamp', lampGeo, M.taillight, maxCars * 3, { color: true });
  const plateB = batch('plate', plateGeo, M.plate, nearCap * 2);
  const shadowB = batch('contact', shadowGeo, contactShadowMat, maxCars);
  shadowB.mesh.renderOrder = -1;
  const beamB = batch('beam', beamGeo, beamMat, 64);

  // ---- per-kind local transforms (lamps, plates, wheels, contact quad)
  const tmpM = new THREE.Matrix4(), tmpQ = new THREE.Quaternion(), tmpV = new THREE.Vector3(), tmpS = new THREE.Vector3(), Zp = new THREE.Vector3(0, 0, 1);
  const localOf = (pos, n, size) => {
    // rear-facing parts: turn about Y first so text and bevels stay upright, then tilt to the surface normal
    tmpV.set(n[0], n[1], n[2]).normalize();
    if (tmpV.z < 0) { tmpQ.setFromUnitVectors(new THREE.Vector3(0, 0, -1), tmpV).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI)); }
    else tmpQ.setFromUnitVectors(Zp, tmpV);
    return new THREE.Matrix4().compose(new THREE.Vector3(...pos), tmpQ.clone(), new THREE.Vector3(...size));
  };
  const LOC = {};
  for (const kind of kinds) {
    const k = K[kind];
    LOC[kind] = {
      lamps: k.lamps.map(l => ({ type: l.type, m: localOf(l.pos, l.n, l.size) })),
      plates: k.plates.map(p => localOf(p.pos, p.n, [1, 1, 1])),
      wheels: k.wheels,
      wheelS: k.sp.wheelR / wheel.r0 * (k.sp.tyreW / 0.2 * 0.5 + 0.5),
      wheelR: k.sp.wheelR,
      shadow: new THREE.Matrix4().compose(new THREE.Vector3(0, 0.012, 0), new THREE.Quaternion(), new THREE.Vector3(k.sp.W + 0.55, 1, k.sp.L + 0.7)),
      wb: k.sp.wheelZ[0] - k.sp.wheelZ[1],
      farScale: (() => { const f = FAR[FAR_CLASS[kind]].sp; return new THREE.Vector3(k.sp.W / f.W, k.sp.H / f.H, k.sp.L / f.L); })(),
      xfarScale: (() => { const f = XFAR.sp; return new THREE.Vector3(k.sp.W / f.W, k.sp.H / f.H, k.sp.L / f.L); })(),
    };
  }

  // ---- lamp colours (instance colour × emissive material; finishing drives emissiveIntensity with the clock)
  const AMBER = [1.0, 0.42, 0.02];
  function lampColor(type, car, blinkOn, out) {
    const lights = !!car.lights, brake = !!car.braking && car.speed !== undefined;
    let k = 1, c = null;
    switch (type) {
      case 'head': k = lights ? 4.0 : 0.2; break;
      case 'tail': k = brake ? (lights ? 5.5 : 4.2) : lights ? 2.0 : 0.75; break;
      case 'chmsl': k = brake ? 4.5 : 0.5; break;
      case 'roof': c = [1.0, 0.86, 0.5]; k = lights ? 2.6 : 1.1; break;
      case 'indL': c = AMBER; k = car.signalLeft && blinkOn ? 3.2 : 0.32; break;
      case 'indR': c = AMBER; k = car.signalRight && blinkOn ? 3.2 : 0.32; break;
    }
    if (c) { out[0] = c[0] * k; out[1] = c[1] * k; out[2] = c[2] * k; } else { out[0] = out[1] = out[2] = k; }
    return out;
  }

  // ---- per-car view state (wheel spin, steering, pitch/roll springs); parked cars get a static setup
  const view = new Map();
  const vs = (id, n = 0) => { let s = view.get(id); if (!s) { s = { spin: (n * 2.39) % 6.28, steer: 0, pitch: 0, pv: 0, roll: 0, rv: 0, acc: 0, yaw: 0, x: NaN, z: NaN, h: 0, v: 0 }; view.set(id, s); } return s; };
  const parkedState = { lights: false, braking: false, speed: 0, signalLeft: false, signalRight: false };

  // ---- frame
  const frustum = new THREE.Frustum(), projM = new THREE.Matrix4(), sphere = new THREE.Sphere();
  const bodyM = new THREE.Matrix4(), groundM = new THREE.Matrix4(), wM = new THREE.Matrix4(), rM = new THREE.Matrix4(), col = [0, 0, 0];
  const euler = new THREE.Euler(0, 0, 0, 'YXZ'), qq = new THREE.Quaternion();
  const pivot = 0.5;
  let clock = 0;
  const visible = [];
  const put = (b, m, rgb) => {
    if (b.n >= b.cap) return;
    m.toArray(b.m, b.n * 16);
    if (b.c && rgb) { b.c[b.n * 3] = rgb[0]; b.c[b.n * 3 + 1] = rgb[1]; b.c[b.n * 3 + 2] = rgb[2]; }
    b.n++;
  };
  // sim colours are sRGB hex; instance colours are linear (working colour space)
  const linCache = new Map(), tmpC = new THREE.Color();
  const rgbOf = (hex, out) => {
    let c = linCache.get(hex);
    if (!c) { tmpC.setHex(hex); c = [tmpC.r, tmpC.g, tmpC.b]; linCache.set(hex, c); }
    out[0] = c[0]; out[1] = c[1]; out[2] = c[2]; return out;
  };
  const paintCol = [0, 0, 0];
  const stats = { draws: 0, tris: 0, shadowTris: 0, near: 0, far: 0, culled: 0 };
  group.userData.stats = stats;

  function update(state, dt = 1 / 60) {
    clock += dt;
    // darkness 0..1 from the clock: beams only show once it is properly dusk (sunset ≈ 17:15 in mid-January)
    const mins = state.time?.minutes ?? 990;
    const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    const dark = Math.max(sm(17 * 60 + 15, 18 * 60, mins), 1 - sm(6 * 60 + 40, 7 * 60 + 30, mins));
    beamStrength.value = 0.3 * dark;
    const cam = ctx.camera;
    cam.updateMatrixWorld();
    projM.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    frustum.setFromProjectionMatrix(projM);
    const cp = cam.position;
    for (const b of batches) b.n = 0;
    visible.length = 0;
    const consider = (car, moving) => {
      sphere.center.set(car.x, 1, car.z); sphere.radius = 4.5;
      if (!frustum.intersectsSphere(sphere)) { stats.culled++; return; }
      const d = Math.hypot(car.x - cp.x, car.z - cp.z, 1 - cp.y);
      if (d > tier.farDist) return;
      visible.push({ car, moving, d });
    };
    stats.culled = 0;
    for (const p of state.parked) consider(p, false);
    for (const c of state.cars) consider(c, true);
    visible.sort((a, b) => a.d - b.d);
    // moving-car dynamics (view-only smoothing)
    const live = new Set();
    for (const c of state.cars) {
      const s = vs('m' + c.id, c.id); live.add('m' + c.id);
      const jump = !(Math.hypot(c.x - s.x, c.z - s.z) < 3);
      if (jump) { s.pitch = s.pv = s.roll = s.rv = s.acc = s.yaw = 0; s.v = c.speed; s.h = c.heading; }
      const k = LOC[c.kind];
      const a = (c.speed - s.v) / Math.max(dt, 1e-3);
      s.acc += (a - s.acc) * Math.min(1, dt * 6);
      let dh = c.heading - s.h; dh = Math.atan2(Math.sin(dh), Math.cos(dh));
      s.yaw += (dh / Math.max(dt, 1e-3) - s.yaw) * Math.min(1, dt * 8);
      const steerT = Math.max(-0.6, Math.min(0.6, Math.atan(k.wb * s.yaw / Math.max(c.speed, 1.5))));
      s.steer += (steerT - s.steer) * Math.min(1, dt * 6);
      s.spin += c.speed * dt / k.wheelR;
      const pT = Math.max(-0.03, Math.min(0.035, -s.acc * 0.0068));
      s.pv += ((pT - s.pitch) * 70 - s.pv * 12) * dt; s.pitch += s.pv * dt;
      const rT = Math.max(-0.035, Math.min(0.035, c.speed * s.yaw * 0.0075));
      s.rv += ((rT - s.roll) * 60 - s.rv * 11) * dt; s.roll += s.rv * dt;
      s.x = c.x; s.z = c.z; s.v = c.speed; s.h = c.heading;
    }
    for (const id of view.keys()) if (id[0] === 'm' && !live.has(id)) view.delete(id);

    let nNear = 0;
    for (const { car, moving, d } of visible) {
      const k = LOC[car.kind];
      if (!k) continue;
      const s = moving ? vs('m' + car.id, car.id) : vs('p' + car.id, car.id);
      groundM.makeRotationY(car.heading).setPosition(car.x, 0, car.z);
      if (moving && (s.pitch || s.roll)) {
        euler.set(s.pitch, 0, s.roll); qq.setFromEuler(euler);
        rM.makeRotationFromQuaternion(qq);
        wM.makeTranslation(0, pivot, 0).multiply(rM).multiply(tmpM.makeTranslation(0, -pivot, 0));
        bodyM.multiplyMatrices(groundM, wM);
      } else bodyM.copy(groundM);
      rgbOf(car.color ?? 0xcccccc, paintCol);
      { // view-only paint age: some cars sun-dulled and a touch lighter, some freshly washed (stable per car)
        const hsh = Math.sin((car.id + (moving ? 977 : 0)) * 12.9898) * 43758.5453, f = hsh - Math.floor(hsh);
        const dull = f * 0.16, k = 1 - dull * 0.5;
        for (let c = 0; c < 3; c++) paintCol[c] = paintCol[c] * k + dull * 0.05;
      }
      const st = moving ? car : parkedState;
      const blinkOn = ((clock * 1.55 + car.id * 0.137) % 1) < 0.55;
      const near = d < tier.nearDist && nNear < nearCap;
      if (near) {
        nNear++;
        for (const [mname, b] of Object.entries(NB[car.kind])) put(b, bodyM, mname === 'paint' ? paintCol : null);
        for (const w of k.wheels) {
          const steer = moving && w.front ? s.steer : 0;
          euler.set(w.left ? s.spin : -s.spin, steer + (w.left ? 0 : Math.PI), 0);
          qq.setFromEuler(euler);
          tmpS.setScalar(k.wheelS);
          wM.compose(tmpV.set(w.x, k.wheelR, w.z), qq, tmpS);
          rM.multiplyMatrices(groundM, wM);
          put(tyreB, rM); put(capB, rM);
        }
        for (const pl of k.plates) { rM.multiplyMatrices(bodyM, pl); put(plateB, rM); }
      } else {
        const xf = d > tier.midDist, sc = xf ? k.xfarScale : k.farScale;
        tmpM.makeScale(sc.x, sc.y, sc.z);
        rM.multiplyMatrices(bodyM, tmpM);
        for (const [mname, b] of Object.entries(xf ? XB : FB[FAR_CLASS[car.kind]])) put(b, rM, mname === 'paint' ? paintCol : null);
      }
      const lit = st.lights || st.braking || st.signalLeft || st.signalRight || car.kind === 'cab';
      for (const l of k.lamps) {
        if (!near && (!lit || l.type === 'chmsl' || ((l.type === 'indL' || l.type === 'indR') && !(st.signalLeft || st.signalRight)))) continue;
        rM.multiplyMatrices(bodyM, l.m);
        lampColor(l.type, st, blinkOn, col);
        put(l.type === 'tail' || l.type === 'chmsl' ? tailB : headB, rM, col);
      }
      rM.multiplyMatrices(groundM, k.shadow); put(shadowB, rM);
      if (moving && car.lights && dark > 0.02 && d < 160) {
        tmpM.compose(tmpV.set(0, 0.02, k.shadow.elements[10] / 2 + 4.2), qq.identity(), tmpS.set(3.6, 1, 8.5));
        rM.multiplyMatrices(groundM, tmpM); put(beamB, rM);
      }
    }
    stats.draws = 0; stats.tris = 0; stats.shadowTris = 0; stats.near = nNear; stats.far = visible.length - nNear;
    for (const b of batches) {
      const m = b.mesh;
      m.count = b.n; m.visible = b.n > 0;
      if (b.n) {
        m.instanceMatrix.clearUpdateRanges(); m.instanceMatrix.addUpdateRange(0, b.n * 16); m.instanceMatrix.needsUpdate = true;
        if (b.c) { m.instanceColor.clearUpdateRanges(); m.instanceColor.addUpdateRange(0, b.n * 3); m.instanceColor.needsUpdate = true; }
        stats.draws++; stats.tris += b.n * b.tris; if (b.cast) stats.shadowTris += b.n * b.tris;
      }
    }
    if (typeof globalThis !== 'undefined') globalThis.__carStats = stats;
  }
  return { group, update };
}

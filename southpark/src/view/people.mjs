// PEOPLE builder owns this file: the crowd and the player's body (RULEBOOK §5, §7a layers 13 life, 14 the year 2000).
//
// SHADER-ONLY MATERIAL (RULEBOOK §2 ruling): `PEOPLE_BODY`, one MeshStandardNodeMaterial with no texture maps.
//   It skins every vertex on the GPU from a baked bone-matrix animation texture (a DataTexture baked here from
//   code: walk, run, idle, wait, sit clips) and colours each region (skin, top, bottoms, shoes, hair, bag, cap)
//   from per-instance colours, with a procedural weave/knit tone and baked-style contact darkening.
//
// SHADER-ONLY MATERIAL: `PEOPLE_CONTACT`, a MeshBasicNodeMaterial: soft dark ellipse (radial falloff from uv), one
//   instanced quad under every drawn person, independent of the sun (contact shadow so feet sit on the ground).
// ROUTE: coded rigged human (the rulebook's fallback). Bodies are lofted per bone from elliptical rings with real
//   proportions (~7.5 heads, 1.75 m base, scaled per person 1.55–1.95), 15 bones with 2-bone blend weights at the
//   joints, period clothing as optional pieces toggled per instance (puffer, long coat, messenger bag, cap, beanie,
//   long hair, white sneakers). Animation: forward kinematics per clip baked to a 45×N float texture; the vertex
//   shader fetches and blends two frames. Hundreds of people cost 3 draws (near / mid / far LOD) + 1 shadow proxy.
// SHADOWS: the main meshes never cast. A cheap far-LOD proxy on layer 1 casts for everyone within the sun's
//   shadow box. The sun's shadow camera gets layer 1 enabled at runtime (see enableShadowLayer: request to
//   finishing to own this), so the proxy is drawn in the shadow pass only. Fallback: near + mid meshes cast.
import { Fn, float, int, ivec2, vec3, vec4, attribute, instancedBufferAttribute, textureLoad, positionGeometry, normalGeometry,
  normalLocal, positionView, varying, mix, floor, fract, mod, select, cos, sin, pow, exp2, smoothstep, dot, normalize, abs, vec2, screenCoordinate, uv } from 'three/tsl';

const SHADOW_LAYER = 1;
// ---------------------------------------------------------------- skeleton (rest pose, metres, facing +Z, left = +X)
const J = [
  [0, 0.98, 0], [0, 1.12, -0.005], [0, 1.50, -0.01],                                   // 0 pelvis, 1 chest, 2 head
  [0.185, 1.435, -0.01], [0.205, 1.15, -0.02], [0.215, 0.905, 0.0],                     // 3 L upper arm, 4 L forearm, 5 L hand
  [-0.185, 1.435, -0.01], [-0.205, 1.15, -0.02], [-0.215, 0.905, 0.0],                  // 6 R upper arm, 7 R forearm, 8 R hand
  [0.09, 0.92, 0], [0.095, 0.50, 0.012], [0.10, 0.085, -0.01],                          // 9 L thigh, 10 L shin, 11 L foot
  [-0.09, 0.92, 0], [-0.095, 0.50, 0.012], [-0.10, 0.085, -0.01],                       // 12 R thigh, 13 R shin, 14 R foot
];
const PARENT = [-1, 0, 1, 1, 3, 4, 1, 6, 7, 0, 9, 10, 0, 12, 13];
const NB = J.length;
const BASE_H = 1.775;
// regions (colour slots) and optional pieces (bit index + 1; 0 = always)
const RG = { skin: 0, top: 1, bottom: 2, shoe: 3, hair: 4, bag: 5, cap: 6, eye: 7 };
const OPT = { puffer: 1, coat: 2, bag: 3, cap: 4, beanie: 5, longHair: 6, shortHair: 7, sneaker: 8, jeans: 9 }; // jeans: flag only (denim shading)
const BIT = k => 1 << (OPT[k] - 1);

// ---------------------------------------------------------------- tiny matrix helpers (3×3 row-major)
const m3 = () => [1, 0, 0, 0, 1, 0, 0, 0, 1];
const mul = (a, b) => { const r = new Array(9); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j]; return r; };
const rx = a => { const c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, c, -s, 0, s, c]; };
const ry = a => { const c = Math.cos(a), s = Math.sin(a); return [c, 0, s, 0, 1, 0, -s, 0, c]; };
const rz = a => { const c = Math.cos(a), s = Math.sin(a); return [c, -s, 0, s, c, 0, 0, 0, 1]; };
const mv = (m, v) => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];
const D = Math.PI / 180;
// local rotation from {x: pitch, y: yaw, z: roll} in degrees; order R = Ry·Rz·Rx
const rot = (p) => mul(ry((p.y || 0) * D), mul(rz((p.z || 0) * D), rx((p.x || 0) * D)));
const wrap = a => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
const keyed = (th, keys) => { // periodic cosine-interpolated keys [[angle, value], ...] sorted by angle in [0, 2π)
  th = wrap(th);
  for (let i = 0; i < keys.length; i++) {
    const [a0, v0] = keys[i], [a1r, v1] = keys[(i + 1) % keys.length], a1 = i + 1 < keys.length ? a1r : a1r + 2 * Math.PI;
    const t = th >= a0 ? th : th + 2 * Math.PI;
    if (t >= a0 && t <= a1) { const u = (1 - Math.cos(Math.PI * (t - a0) / (a1 - a0))) / 2; return v0 + (v1 - v0) * u; }
  }
  return keys[0][1];
};

// ---------------------------------------------------------------- poses per clip (local rotations, degrees)
function poseWalk(th, run) {
  const P = Array.from({ length: NB }, () => ({}));
  const s = Math.sin(th);
  const leg = (t, thigh, shin, foot) => {
    const hip = run ? 36 * Math.sin(t) + 6 : 21 * Math.sin(t);
    const k = run ? 14 + 92 * Math.pow(Math.max(0, Math.cos(t + 0.55)), 1.3) + 18 * Math.exp(-((wrap(t) - 2.5) ** 2) / 0.25)
      : 5 + 52 * Math.pow(Math.max(0, Math.cos(t + 0.3)), 1.6) + 9 * Math.exp(-((wrap(t) - 2.1) ** 2) / 0.3);
    const fw = run ? keyed(t, [[0, -10], [1.57, -8], [2.6, 0], [3.9, 10], [4.71, 30]]) : keyed(t, [[0, -6], [1.57, -12], [2.4, 0], [3.9, 2], [4.71, 24]]);
    P[thigh].x = -hip; P[shin].x = k; P[foot].x = hip - k + fw; // foot world pitch = fw (toe down > 0)
  };
  leg(th, 9, 10, 11); leg(th + Math.PI, 12, 13, 14);
  const arm = run ? 34 : 15;
  const fL = -arm * s, fR = arm * s;
  P[3] = { x: -fL, z: 4 }; P[4] = { x: -(run ? 82 + 8 * Math.max(0, fL / arm) : 14 + 14 * Math.max(0, fL / arm)) };
  P[6] = { x: -fR, z: -4 }; P[7] = { x: -(run ? 82 + 8 * Math.max(0, fR / arm) : 14 + 14 * Math.max(0, fR / arm)) };
  P[0] = { y: -(run ? 7 : 5) * s, x: run ? 6 : 2 };
  P[1] = { y: (run ? 10 : 7) * s, x: run ? 7 : 3 };
  P[2] = { y: -3 * s, x: run ? -8 : -4 };
  P[5] = { x: -6 }; P[8] = { x: -6 };
  return { P, sway: (run ? 0.006 : 0.012) * Math.sin(th), lift: run ? 0.035 * Math.max(0, -Math.cos(2 * th)) : 0 };
}
function poseIdle(th, kind) {
  const P = Array.from({ length: NB }, () => ({}));
  const b = Math.sin(th), w = Math.sin(th * 0.5);
  P[0] = { z: 1.5 * w, y: 2 * w }; P[1] = { x: 1.2 * b + 1, z: -1.5 * w }; P[2] = { y: 8 * Math.sin(th * 0.5 + 1), x: -2 };
  P[9] = { x: 0, z: -1.5 * w - 1 }; P[12] = { z: -1.5 * w + 1, x: 4 }; P[13] = { x: 8 }; P[14] = { x: -8 }; P[10] = { x: 2 }; P[11] = { x: -2 };
  if (kind === 'strap') { // left hand on the bag strap at the chest, right arm relaxed, weight on one leg
    P[3] = { x: -28, z: -8, y: 30 }; P[4] = { x: -105, y: 25 }; P[5] = { x: -10 };
    P[6] = { x: 2, z: -5 }; P[7] = { x: -16 - 4 * b }; P[8] = { x: -8 };
    P[2] = { y: -14 * Math.sin(th * 0.5 + 0.6), x: -3 };
  } else if (kind === 'wait') { // hands in jacket pockets, looking up the street
    P[3] = { x: 8, z: 9 }; P[4] = { x: -28 }; P[6] = { x: 8, z: -9 }; P[7] = { x: -28 }; P[5] = { x: 10, z: -15 }; P[8] = { x: 10, z: 15 };
    P[2] = { y: 18 * Math.sin(th * 0.5), x: -1 };
  } else if (kind === 'still') { // arms set by the caller (poseHold)
    P[3] = { x: -3, z: 4 }; P[4] = { x: -15 }; P[5] = { x: -8 };
  } else { // talking: right forearm gestures now and then
    const g = Math.max(0, Math.sin(th)) ** 4; // once a cycle, kept below the chest (read as a wave when higher)
    P[3] = { x: -3, z: 4 }; P[4] = { x: -15 }; P[5] = { x: -8 }; P[6] = { x: -10 - 8 * g, z: -6 }; P[7] = { x: -25 - 30 * g, y: -10 * g }; P[8] = { x: -5 };
  }
  return { P, sway: 0.012 * w, lift: 0 };
}
function poseSit(th) {
  const P = Array.from({ length: NB }, () => ({}));
  const b = Math.sin(th);
  P[0] = { x: -8 }; P[1] = { x: -2 + 1 * b }; P[2] = { x: 6, y: 10 * Math.sin(th * 0.5) };
  P[9] = { x: -80, z: 5 }; P[10] = { x: 76 }; P[11] = { x: 12 }; P[12] = { x: -80, z: -5 }; P[13] = { x: 76 }; P[14] = { x: 12 };
  P[3] = { x: -12, z: 9 }; P[4] = { x: -38 }; P[6] = { x: -12, z: -9 }; P[7] = { x: -38 }; P[5] = { x: 25 }; P[8] = { x: 25 };
  return { P, sway: 0, lift: 0, sit: true };
}
// holding and handing things (the café: a cup, a plate, money). Arms are held still so a prop can sit in the hand
// (handOffset below); the body keeps its idle sway or walk.
const ARMS = {
  carry: P => { P[6] = { x: -12, z: -4 }; P[7] = { x: -88, y: 8 }; P[8] = { x: 0 }; },                         // a cup in the right hand at the chest
  give: P => { P[6] = { x: -52, z: -5 }; P[7] = { x: -38 }; P[8] = { x: -4 }; P[3] = { x: -20, z: 4 }; P[4] = { x: -30 }; }, // right arm held out
  reach: P => { P[6] = { x: -70, z: -10 }; P[7] = { x: -22 }; P[8] = { x: -10 }; P[3] = { x: -42, z: 8 }; P[4] = { x: -40 }; }, // both hands at a machine
  sitcup: P => { P[6] = { x: -24, z: -9 }; P[7] = { x: -62 }; P[8] = { x: 0 }; },                           // seated, cup on the table in hand
  sitdrink: P => { P[6] = { x: -40, z: -14, y: 10 }; P[7] = { x: -128, y: 20 }; P[8] = { x: 10 }; P[2] = { x: -10 }; }, // cup at the lips
};
function poseHold(th, name) {
  const base = name === 'carrywalk' ? poseWalk(th, false) : name.startsWith('sit') ? poseSit(th) : poseIdle(th, 'still');
  ARMS[name === 'carrywalk' ? 'carry' : name](base.P);
  return base;
}
// FK → per-bone skin matrices [R | t] with v' = R v + t
function solve(pose) {
  const { P } = pose;
  const R = new Array(NB), W = new Array(NB);
  for (let b = 0; b < NB; b++) {
    const l = rot(P[b] || {});
    if (PARENT[b] < 0) { R[b] = l; W[b] = J[b].slice(); continue; }
    const p = PARENT[b];
    R[b] = mul(R[p], l);
    const off = mv(R[p], [J[b][0] - J[p][0], J[b][1] - J[p][1], J[b][2] - J[p][2]]);
    W[b] = [W[p][0] + off[0], W[p][1] + off[1], W[p][2] + off[2]];
  }
  // grounding: drop / raise the pelvis so the lower ankle sits at its rest height (no floating, no sinking)
  let dy;
  if (pose.sit) dy = 0.555 - J[9][1];
  else dy = J[11][1] - Math.min(W[11][1], W[14][1]) + pose.lift;
  // sitting: put the hips over the spot (the seat), knees forward
  const dz = pose.sit ? 0.02 : 0;
  for (let b = 0; b < NB; b++) { W[b][1] += dy; W[b][0] += pose.sway; W[b][2] += dz; }
  const out = [];
  for (let b = 0; b < NB; b++) {
    const r = R[b], t = mv(r, J[b]);
    for (let k = 0; k < 3; k++) out.push(r[k * 3], r[k * 3 + 1], r[k * 3 + 2], W[b][k] - t[k]);
  }
  return out;
}
const CLIPS = { walk: { n: 32 }, run: { n: 24 }, idle: { n: 48 }, wait: { n: 48 }, strap: { n: 48 }, sit: { n: 16 }, carry: { n: 24 }, carrywalk: { n: 32 }, give: { n: 16 }, reach: { n: 24 }, sitcup: { n: 16 }, sitdrink: { n: 16 } };
const HOLD = new Set(['carry', 'carrywalk', 'give', 'reach', 'sitcup', 'sitdrink']);
function bakeClips() {
  let row = 0; const rows = [];
  for (const [name, c] of Object.entries(CLIPS)) {
    c.row = row;
    for (let f = 0; f < c.n; f++) {
      const th = (f / c.n) * 2 * Math.PI;
      const pose = name === 'walk' ? poseWalk(th, false) : name === 'run' ? poseWalk(th, true) : name === 'sit' ? poseSit(th) : HOLD.has(name) ? poseHold(th, name) : poseIdle(th, name);
      rows.push(solve(pose)); row++;
    }
  }
  const data = new Float32Array(NB * 3 * 4 * row);
  rows.forEach((r, i) => data.set(r, i * NB * 12));
  return { data, rows: row };
}

/**
 * Where the right hand is in a pose (metres, body frame: facing +Z, left +X, feet at 0, for a 1.775 m body; scale by
 * height / 1.775): what a view holds a prop at. Only the holding poses keep the hand still.
 */
const HANDS = new Map();
export function handOffset(pose) {
  if (!HOLD.has(pose)) return null;
  if (!HANDS.has(pose)) {
    const p = poseHold(0, pose), m = solve(p), b = 8 * 12;
    // bone 8 (right hand): v' = R v + t at the hand joint, nudged a few cm along the palm
    const v = [J[8][0], J[8][1] - 0.06, J[8][2] + 0.03];
    HANDS.set(pose, [0, 1, 2].map(k => m[b + k * 4] * v[0] + m[b + k * 4 + 1] * v[1] + m[b + k * 4 + 2] * v[2] + m[b + k * 4 + 3]));
  }
  return HANDS.get(pose);
}
export const HOLD_POSES = HOLD;

// ---------------------------------------------------------------- body geometry (lofted rings per piece)
// ring: { y, rx, f (front depth), k (back depth), cx, cz, tilt, b: [b0, b1, w0] }  (horizontal ellipse, rest pose)
function buildBody(lod) {
  const pos = [], skin = [], idx = [];
  const radial = n => Math.max(4, Math.round(n * [1, 0.55, 0.4, 0.3][lod]));
  const thin = rings => lod < 1 || rings.length <= 4 ? rings : rings.filter((r, i) => i === 0 || i === rings.length - 1 || i % 2 === 1 || r.keep);
  const code = (region, opt = 0) => region + 16 * opt;
  function tube(ringsIn, n, region, opt = 0, mirror = 1) {
    if (lod === 3 && opt && opt !== OPT.shortHair && opt !== OPT.coat) return; // shadow proxy: body silhouette only
    if (lod === 2 && opt === OPT.puffer) return; // far body: the top colour carries the jacket
    const rings = thin(ringsIn); n = radial(n);
    const base = pos.length / 3;
    for (const r of rings) {
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
        const x = (r.cx || 0) + r.rx * ca, zf = sa > 0 ? (r.f ?? r.rx) : (r.k ?? r.rx);
        const z = (r.cz || 0) + zf * sa, y = r.y + (r.tilt || 0) * (z - (r.cz || 0));
        const b = r.wfn ? r.wfn(ca, sa) : r.b;
        pos.push(x * mirror, y, z); skin.push(b[0], b[1] ?? b[0], b[2] ?? 1, code(region, opt));
      }
    }
    for (let j = 0; j + 1 < rings.length; j++) for (let i = 0; i < n; i++) {
      const a = base + j * n + i, b2 = base + j * n + (i + 1) % n, c = a + n, d = b2 + n;
      if (mirror > 0) idx.push(a, c, b2, b2, c, d); else idx.push(a, b2, c, b2, d, c);
    }
  }
  function along(ringsIn, n, region, opt, mirror, b) { // loft along +Z (feet, cap brim): ring = { z, rx, ry, cx, cy }
    const rings = thin(ringsIn); n = radial(n);
    const base = pos.length / 3;
    for (const r of rings) for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      pos.push(((r.cx || 0) + r.rx * Math.cos(a)) * mirror, r.cy + r.ry * Math.sin(a) * (Math.sin(a) < 0 ? (r.flat ?? 1) : 1), r.z);
      skin.push(b, b, 1, code(region, opt));
    }
    for (let j = 0; j + 1 < rings.length; j++) for (let i = 0; i < n; i++) {
      const a = base + j * n + i, b2 = base + j * n + (i + 1) % n, c = a + n, d = b2 + n;
      if (mirror > 0) idx.push(a, b2, c, b2, d, c); else idx.push(a, c, b2, b2, c, d);
    }
  }
  const B = (b0, b1 = b0, w = 1) => [b0, b1, w];
  // torso (top): hem over the waistband, chest, shoulders sloping into the neck
  const torso = [
    { y: 0.86, rx: 0.002, f: 0.002, k: 0.002, b: B(0), keep: 1 },
    { y: 0.87, rx: 0.168, f: 0.108, k: 0.118, b: B(0) },
    { y: 0.95, rx: 0.165, f: 0.104, k: 0.114, b: B(0) },
    { y: 1.04, rx: 0.153, f: 0.098, k: 0.104, b: B(0, 1, 0.6) },
    { y: 1.12, rx: 0.155, f: 0.104, k: 0.100, b: B(1, 0, 0.75) },
    { y: 1.22, rx: 0.168, f: 0.118, k: 0.104, b: B(1) },
    { y: 1.32, rx: 0.180, f: 0.118, k: 0.106, b: B(1) },
    { y: 1.39, rx: 0.184, f: 0.108, k: 0.102, b: B(1) },
    { y: 1.435, rx: 0.172, f: 0.094, k: 0.094, b: B(1) },
    { y: 1.468, rx: 0.135, f: 0.082, k: 0.084, b: B(1) },
    { y: 1.495, rx: 0.095, f: 0.07, k: 0.074, b: B(1) },
    { y: 1.515, rx: 0.07, f: 0.062, k: 0.066, cz: -0.008, b: B(1, 2, 0.8), keep: 1 },
  ];
  tube(torso, 14, RG.top);
  // waist and seat (bottoms) under the hem
  tube([{ y: 0.77, rx: 0.002, b: B(0), keep: 1 }, { y: 0.79, rx: 0.12, f: 0.07, k: 0.09, b: B(0) }, { y: 0.86, rx: 0.158, f: 0.1, k: 0.118, b: B(0) }, { y: 0.97, rx: 0.152, f: 0.096, k: 0.108, b: B(0) }], 12, RG.bottom);
  // legs (bottoms) + shoes
  for (const m of [1, -1]) {
    const T = m > 0 ? 9 : 12, S2 = T + 1, F = T + 2;
    const L = (y, rr, f, k, cx, b, cz = 0) => ({ y, rx: rr, f, k, cx, cz, b });
    tube([
      L(0.98, 0.075, 0.085, 0.09, 0.085, B(0, T, 0.5)), L(0.90, 0.088, 0.092, 0.098, 0.09, B(T, 0, 0.75)), L(0.80, 0.083, 0.086, 0.092, 0.092, B(T)),
      L(0.68, 0.072, 0.075, 0.076, 0.094, B(T)), L(0.57, 0.061, 0.064, 0.061, 0.095, B(T, S2, 0.75), 0.006), L(0.50, 0.057, 0.06, 0.057, 0.095, B(S2, T, 0.5), 0.01),
      L(0.43, 0.055, 0.058, 0.055, 0.095, B(S2, T, 0.8), 0.01), L(0.33, 0.056, 0.05, 0.064, 0.096, B(S2), 0.008), L(0.22, 0.047, 0.046, 0.05, 0.098, B(S2), 0.0),
      L(0.11, 0.05, 0.052, 0.052, 0.1, B(S2, F, 0.85), -0.005), L(0.07, 0.051, 0.053, 0.053, 0.1, B(S2, F, 0.7), -0.005),
    ], 12, RG.bottom, 0, m);
    const shoe = [
      { z: -0.075, rx: 0.012, ry: 0.012, cx: 0.1, cy: 0.05 }, { z: -0.065, rx: 0.04, ry: 0.045, cx: 0.1, cy: 0.055, flat: 0.95 },
      { z: -0.03, rx: 0.048, ry: 0.06, cx: 0.1, cy: 0.06, flat: 1 }, { z: 0.04, rx: 0.051, ry: 0.05, cx: 0.102, cy: 0.05, flat: 1 },
      { z: 0.12, rx: 0.05, ry: 0.038, cx: 0.105, cy: 0.04, flat: 1 }, { z: 0.185, rx: 0.042, ry: 0.03, cx: 0.107, cy: 0.032, flat: 1 },
      { z: 0.212, rx: 0.026, ry: 0.02, cx: 0.107, cy: 0.028, flat: 1 }, { z: 0.222, rx: 0.004, ry: 0.004, cx: 0.107, cy: 0.028, keep: 1 },
    ];
    along(shoe, 10, RG.shoe, 0, m, F);
  }
  // arms (top: long sleeves in January) + hands (skin)
  for (const m of [1, -1]) {
    const U = m > 0 ? 3 : 6, Fo = U + 1, H = U + 2;
    const A = (y, rr, f, cx, b, cz = -0.01) => ({ y, rx: rr, f, k: f, cx, cz, b });
    tube([
      A(1.462, 0.012, 0.012, 0.17, B(1, U, 0.5)), A(1.45, 0.05, 0.05, 0.176, B(U, 1, 0.5)), A(1.42, 0.057, 0.055, 0.19, B(U, 1, 0.8)), A(1.37, 0.054, 0.052, 0.197, B(U)),
      A(1.26, 0.047, 0.046, 0.202, B(U)), A(1.18, 0.043, 0.043, 0.205, B(U, Fo, 0.7), -0.018), A(1.13, 0.041, 0.042, 0.206, B(Fo, U, 0.6), -0.02),
      A(1.04, 0.040, 0.040, 0.209, B(Fo), -0.014), A(0.95, 0.036, 0.034, 0.213, B(Fo), -0.006), A(0.915, 0.037, 0.035, 0.214, B(Fo, H, 0.8), -0.002),
    ], 10, RG.top, 0, m);
    tube([
      { y: 0.93, rx: 0.024, f: 0.024, k: 0.024, cx: 0.214, b: B(H, Fo, 0.6) }, { y: 0.88, rx: 0.025, f: 0.042, k: 0.036, cx: 0.216, cz: 0.004, b: B(H) },
      { y: 0.83, rx: 0.024, f: 0.044, k: 0.038, cx: 0.218, cz: 0.006, b: B(H) }, { y: 0.79, rx: 0.023, f: 0.04, k: 0.03, cx: 0.219, cz: 0.012, b: B(H) },
      { y: 0.75, rx: 0.016, f: 0.03, k: 0.022, cx: 0.218, cz: 0.024, b: B(H) }, { y: 0.728, rx: 0.004, f: 0.006, k: 0.004, cx: 0.217, cz: 0.032, b: B(H), keep: 1 },
    ], 8, RG.skin, 0, m);
    if (lod === 0) tube([{ y: 0.885, rx: 0.013, cx: 0.205, cz: 0.035, b: B(H) }, { y: 0.85, rx: 0.012, cx: 0.2, cz: 0.05, b: B(H) }, { y: 0.82, rx: 0.009, cx: 0.201, cz: 0.056, b: B(H) }, { y: 0.805, rx: 0.002, cx: 0.202, cz: 0.056, b: B(H) }], 6, RG.skin, 0, m);
  }
  // neck and head (skin)
  tube([{ y: 1.47, rx: 0.064, f: 0.058, k: 0.062, cz: -0.012, b: B(1, 2, 0.6) }, { y: 1.52, rx: 0.05, f: 0.048, k: 0.054, cz: -0.012, b: B(2, 1, 0.7) }, { y: 1.585, rx: 0.048, f: 0.046, k: 0.052, cz: -0.02, b: B(2) }], 10, RG.skin);
  const HD = (y, r, f, k, cz, tilt = 0) => ({ y, rx: r, f, k, cz, tilt, b: B(2) });
  tube([
    HD(1.537, 0.004, 0.004, 0.004, 0.036), HD(1.548, 0.034, 0.03, 0.03, 0.034), HD(1.562, 0.05, 0.058, 0.046, 0.02), HD(1.585, 0.062, 0.076, 0.058, 0.01), HD(1.61, 0.07, 0.086, 0.07, 0.002),
    HD(1.635, 0.074, 0.093, 0.084, -0.004), HD(1.67, 0.077, 0.094, 0.094, -0.01), HD(1.705, 0.076, 0.088, 0.096, -0.014), HD(1.738, 0.066, 0.07, 0.088, -0.018),
    HD(1.762, 0.044, 0.044, 0.058, -0.02), HD(1.775, 0.006, 0.006, 0.008, -0.02),
  ], 14, RG.skin);
  if (lod < 1) { // nose, ears
    tube([{ y: 1.668, rx: 0.011, f: 0.008, k: 0.004, cz: 0.087, b: B(2) }, { y: 1.64, rx: 0.014, f: 0.02, k: 0.006, cz: 0.088, b: B(2) }, { y: 1.622, rx: 0.016, f: 0.022, k: 0.006, cz: 0.084, b: B(2) }, { y: 1.612, rx: 0.003, f: 0.004, k: 0.003, cz: 0.084, b: B(2) }], 6, RG.skin);
    for (const m of [1, -1]) tube([{ y: 1.685, rx: 0.002, cx: 0.075, cz: -0.012, b: B(2) }, { y: 1.67, rx: 0.011, f: 0.02, k: 0.016, cx: 0.077, cz: -0.012, b: B(2) }, { y: 1.64, rx: 0.01, f: 0.016, k: 0.014, cx: 0.076, cz: -0.012, b: B(2) }, { y: 1.628, rx: 0.002, cx: 0.075, cz: -0.012, b: B(2) }], 5, RG.skin, 0, m);
  }
  // hair: short shell (default), long curtain, cap, beanie
  const HR = (y, r, f, k, cz, tilt = 0) => ({ y, rx: r, f, k, cz, tilt, b: B(2) });
  tube([HR(1.662, 0.081, 0.09, 0.104, -0.014, 0.62), HR(1.685, 0.087, 0.097, 0.11, -0.016, 0.5), HR(1.722, 0.088, 0.094, 0.11, -0.018, 0.25), HR(1.758, 0.076, 0.078, 0.094, -0.02, 0.1), HR(1.788, 0.05, 0.05, 0.062, -0.022), HR(1.802, 0.006, 0.006, 0.006, -0.022)], 14, RG.hair, OPT.shortHair);
  tube([
    { y: 1.74, rx: 0.084, f: 0.07, k: 0.1, cz: -0.02, b: B(2) }, { y: 1.66, rx: 0.088, f: 0.05, k: 0.105, cz: -0.025, b: B(2) }, { y: 1.58, rx: 0.088, f: 0.02, k: 0.09, cz: -0.04, b: B(2, 1, 0.7) },
    { y: 1.50, rx: 0.095, f: 0.012, k: 0.07, cz: -0.06, b: B(1, 2, 0.6) }, { y: 1.44, rx: 0.09, f: 0.01, k: 0.05, cz: -0.075, b: B(1) }, { y: 1.43, rx: 0.003, f: 0.003, k: 0.003, cz: -0.075, b: B(1) },
  ], 12, RG.hair, OPT.longHair);
  tube([HR(1.70, 0.086, 0.095, 0.104, -0.012, 0.18), HR(1.745, 0.083, 0.088, 0.098, -0.014, 0.1), HR(1.775, 0.064, 0.064, 0.074, -0.016), HR(1.795, 0.035, 0.035, 0.04, -0.016), HR(1.802, 0.003, 0.003, 0.003, -0.016)], 14, RG.cap, OPT.cap);
  if (lod < 3) tube([{ y: 1.712, rx: 0.002, f: 0.002, k: 0.002, cz: 0.1, b: B(2) }, { y: 1.716, rx: 0.08, f: 0.085, k: 0.01, cz: 0.1, tilt: -0.08, b: B(2) }, { y: 1.722, rx: 0.08, f: 0.085, k: 0.01, cz: 0.1, tilt: -0.08, b: B(2) }, { y: 1.726, rx: 0.002, cz: 0.1, b: B(2) }], 12, RG.cap, OPT.cap);
  tube([HR(1.665, 0.088, 0.098, 0.106, -0.012, 0.35), HR(1.70, 0.09, 0.098, 0.108, -0.014, 0.25), HR(1.75, 0.08, 0.083, 0.096, -0.016), HR(1.79, 0.052, 0.054, 0.062, -0.016), HR(1.81, 0.004, 0.004, 0.004, -0.016)], 14, RG.cap, OPT.beanie);
  // puffer jacket: quilted shell over torso and sleeves
  {
    const rings = [{ y: 0.84, rx: 0.002, b: B(0), keep: 1 }];
    for (let y = 0.85, i = 0; y < 1.47; y += 0.055, i++) {
      const t = torso.reduce((a, r) => (Math.abs(r.y - y) < Math.abs(a.y - y) ? r : a));
      const g = (i % 2 ? 1.17 : 1.25) * (y > 1.42 ? 0.92 : 1);
      rings.push({ y, rx: t.rx * g + 0.012, f: t.f * g + 0.014, k: t.k * g + 0.014, b: y < 1.0 ? B(0) : y < 1.12 ? B(1, 0, 0.5) : B(1) });
    }
    rings.push({ y: 1.50, rx: 0.13, f: 0.1, k: 0.1, b: B(1) }, { y: 1.565, rx: 0.085, f: 0.085, k: 0.085, cz: -0.01, b: B(1, 2, 0.7) }, { y: 1.57, rx: 0.065, f: 0.06, k: 0.065, cz: -0.012, b: B(1, 2, 0.7), keep: 1 });
    tube(rings, 14, RG.top, OPT.puffer);
    for (const m of [1, -1]) {
      const U = m > 0 ? 3 : 6, Fo = U + 1;
      const sl = [];
      for (let y = 1.46, i = 0; y > 0.93; y -= 0.06, i++) {
        const g = i % 2 ? 0.068 : 0.078, cx = 0.17 + 0.04 * Math.min(1, (1.49 - y) / 0.12);
        sl.push({ y, rx: g - (1.49 - y) * 0.03, f: g - (1.49 - y) * 0.03, k: g - (1.49 - y) * 0.03, cx: Math.min(cx, 0.21), cz: -0.012, b: y > 1.2 ? B(U, 1, y > 1.43 ? 0.6 : 1) : y > 1.1 ? B(U, Fo, 0.5) : B(Fo) });
      }
      sl.push({ y: 0.93, rx: 0.044, cx: 0.214, cz: -0.004, b: B(Fo) });
      tube(sl, 10, RG.top, OPT.puffer, m);
    }
  }
  // long coat: skirt from the waist to the knee; each side follows its thigh partly
  {
    const W = (y) => (ca) => { const k = Math.max(0, (1.0 - y) / 0.52) * 0.6 * Math.abs(ca); return ca > 0 ? [0, 9, 1 - k] : [0, 12, 1 - k]; };
    tube([0.92, 0.82, 0.70, 0.58, 0.48].map((y, i) => ({ y, rx: 0.185 + i * 0.012, f: 0.125 + i * 0.012, k: 0.135 + i * 0.012, wfn: W(y) })), 14, RG.top, OPT.coat);
  }
  // messenger bag: flap bag on the left hip, strap over the right shoulder
  {
    const bx = [0.168, 0.235], by = [0.83, 1.10], bz = [-0.17, 0.12];
    const corners = []; for (const x of bx) for (const y of by) for (const z of bz) corners.push([x, y, z]);
    const faces = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];
    for (const f of faces) {
      const b0 = pos.length / 3;
      for (const c of f) { pos.push(...corners[c]); skin.push(0, 0, 1, code(RG.bag, OPT.bag)); }
      idx.push(b0, b0 + 1, b0 + 2, b0, b0 + 2, b0 + 3);
    }
    if (lod < 1) for (const side of [1, -1]) { // strap: band across the chest (front) and back
      const pts = 7;
      const b0 = pos.length / 3;
      for (let i = 0; i < pts; i++) {
        const t = i / (pts - 1), x = -0.135 + t * 0.31, y = 1.475 - t * 0.43;
        const tr = torso.reduce((a, r) => (Math.abs(r.y - y) < Math.abs(a.y - y) ? r : a));
        const zz = side * ((side > 0 ? tr.f : tr.k) * Math.sqrt(Math.max(0.05, 1 - (x / (tr.rx + 0.01)) ** 2)) + 0.03);
        const bb = y > 1.12 ? 1 : 0;
        for (const o of [-0.022, 0.022]) { pos.push(x + o * 0.7, y + o * 0.7, zz); skin.push(bb, bb, 1, code(RG.bag, OPT.bag)); }
      }
      for (let i = 0; i + 1 < pts; i++) { const a = b0 + i * 2; if (side > 0) idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); else idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    }
  }
  return { pos: new Float32Array(pos), skin: new Float32Array(skin), idx: new Uint32Array(idx) };
}

// ---------------------------------------------------------------- 2000 wardrobe (sRGB hex), chosen per person from `look`
const PAL = {
  officeTop: [0x2b3245, 0x3a3b3f, 0x9c8460, 0x8d7d5e, 0x9db4cc, 0xd9d6cf, 0x6b6d70, 0x1c1b1b, 0x4d5a6e, 0x5e4b3c],
  officeBot: [0xa8946b, 0x3c3d41, 0x2a2f3d, 0xb49c74, 0x1d1d1f, 0x6b6a66],
  fleece: [0x2f4a3a, 0xb4602e, 0x77787a, 0x263248, 0x8a2b2b, 0x1b1b1d, 0x2d5c5a, 0x4a3a5c, 0x8c8a5a, 0x3d5f8a],
  jeans: [0x3c4f6e, 0x6f84a3, 0x2e3a52, 0x4a5f80, 0x1f2430],
  cargo: [0x5a5a3e, 0x8c7f5f, 0x3e3d38, 0x6b6450],
  puffer: [0x1e1e20, 0x232c40, 0x7d2525, 0x8d9095, 0x2e4636, 0x8f7652, 0xb8401e, 0xc79b23, 0x2c4b8a],
  coat: [0x9c8460, 0x6a6866, 0x2a2f3d, 0x5a4030, 0x3a3b3f, 0x7a6a55],
  work: [0x4b3621, 0x6b5034, 0x3a3f46],
  skin: [0xe6c3a8, 0xdcb092, 0xd2a07e, 0xc08a66, 0xa8714f, 0x8a5a3c, 0x6e4530, 0x553424, 0xd9b48f, 0xc79c76],
  hair: [0x1a1614, 0x241a14, 0x2e2119, 0x4a3324, 0x6e5236, 0xa88a5a, 0x5c2f1e, 0x161210],
  grey: [0x8a8682, 0xa9a5a0, 0x6c6864, 0xc4c0ba],
  cap: [0x1d2540, 0x6b1e1d, 0x1b1b1d, 0x2f4a3a, 0x8c8a85, 0xb4602e],
};
function outfit(kind, sex, look) {
  let s = look >>> 0;
  const r = () => { s = (Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0; s ^= s >>> 13; return (s >>> 0) / 4294967296; };
  const pick = a => a[Math.floor(r() * a.length)];
  let top, bot, opts = 0, girth = 0.96 + r() * 0.1;
  const skin = pick(PAL.skin);
  let hair = kind === 'elder' ? pick(PAL.grey) : pick(PAL.hair);
  if (kind === 'office') {
    top = pick(PAL.officeTop); bot = pick(PAL.officeBot);
    if (r() < 0.25) { opts |= BIT('coat'); top = pick(PAL.coat); }
    if (r() < 0.28) opts |= BIT('bag');
  } else if (kind === 'dotcom') {
    top = pick(PAL.fleece); bot = r() < 0.55 ? pick(PAL.jeans) : pick(PAL.cargo);
    if (r() < 0.6) opts |= BIT('bag');
    if (r() < 0.18) { opts |= BIT('puffer'); top = pick(PAL.puffer); }
    const h = r(); if (h < 0.24) opts |= BIT('cap'); else if (h < 0.34) opts |= BIT('beanie');
    if (r() < 0.45) opts |= BIT('sneaker');
    girth -= 0.03;
  } else if (kind === 'resident') {
    bot = pick(PAL.jeans);
    if (r() < 0.45) { opts |= BIT('puffer'); top = pick(PAL.puffer); } else if (r() < 0.2) { opts |= BIT('coat'); top = pick(PAL.coat); } else top = pick(PAL.fleece);
    if (r() < 0.15) opts |= BIT('beanie');
    if (r() < 0.2) opts |= BIT('sneaker');
  } else if (kind === 'courier') {
    top = pick(PAL.puffer); bot = pick(PAL.cargo); opts |= BIT('bag');
    if (r() < 0.5) opts |= BIT('puffer');
    const h = r(); if (h < 0.4) opts |= BIT('beanie'); else if (h < 0.7) opts |= BIT('cap');
  } else if (kind === 'elder') {
    top = pick(PAL.coat); bot = pick(PAL.officeBot); if (r() < 0.7) opts |= BIT('coat');
    if (r() < 0.25) opts |= BIT('cap');
    girth += 0.04;
  } else if (kind === 'worker') {
    top = pick(PAL.work); bot = r() < 0.5 ? top : pick(PAL.jeans);
    if (r() < 0.5) opts |= BIT('cap');
    girth += 0.04;
  } else { // player: forest fleece, khakis, black messenger bag
    top = 0x2f4a3a; bot = 0xa8946b; hair = 0x2e2119; opts |= BIT('bag') | BIT('shortHair'); girth = 1.0;
    return { top, bot, skin: 0xd2a07e, hair, cap: 0x1d2540, opts, girth };
  }
  if (PAL.jeans.includes(bot)) opts |= BIT('jeans');
  const longHair = sex === 'f' && r() < 0.8;
  if (longHair) opts |= BIT('longHair');
  if (!(opts & (BIT('cap') | BIT('beanie'))) || longHair) opts |= BIT('shortHair');
  if (opts & (BIT('cap') | BIT('beanie'))) opts |= BIT('shortHair');
  if (sex === 'f') girth *= 0.93;
  return { top, bot, skin, hair, cap: pick(PAL.cap), opts, girth };
}
const pack = hex => hex; // sRGB 24-bit integer, exactly representable as float32

// ---------------------------------------------------------------- the view module
export async function build(ctx) {
  const { THREE, quality, off, scene, camera } = ctx;
  const group = new THREE.Group();
  if (off?.has('people')) return { group, update() {}, dispose() {} };
  const LOW = quality === 'low', MED = quality === 'medium';
  const DEBUG = /[?&]debug\b/.test(globalThis.location?.search || '');

  // animation texture
  const { data, rows } = bakeClips();
  const boneTex = new THREE.DataTexture(data, NB * 3, rows, THREE.RGBAFormat, THREE.FloatType);
  boneTex.minFilter = boneTex.magFilter = THREE.NearestFilter; boneTex.generateMipmaps = false; boneTex.needsUpdate = true;

  const TIERS = LOW ? { nearMax: 8, near: 12, midMax: 30, mid: 40, far: 130 }
    : MED ? { nearMax: 14, near: 18, midMax: 45, mid: 50, far: 260 }
      : { nearMax: 22, near: 24, midMax: 60, mid: 60, far: 340 };
  const MAXI = 160;

  // shared per-instance attributes are per mesh (each LOD draws its own visible set)
  function makeLod(lod, max) {
    const b = buildBody(lod);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(b.pos, 3));
    g.setAttribute('skin', new THREE.BufferAttribute(b.skin, 4));
    g.setIndex(new THREE.BufferAttribute(b.idx, 1));
    g.computeVertexNormals();
    const attrs = ['iPos', 'iAnim', 'iShape', 'iCol'].map(n => { const a = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4); a.setUsage(THREE.DynamicDrawUsage); return [n, a]; });
    return { g, attrs: Object.fromEntries(attrs), tris: b.idx.length / 3, max };
  }
  const lb = LOW ? 1 : 0; // low tier: every band one body coarser
  const lods = [makeLod(lb, TIERS.nearMax + 1), makeLod(1 + lb, TIERS.midMax), makeLod(2 + lb, MAXI)];
  const shadowLod = makeLod(3, TIERS.nearMax + TIERS.midMax + 24);

  // PEOPLE_BODY material (shader-only, see header). One material per attribute set (the nodes bind the buffers).
  function bodyMaterial(L) {
    const A = L.attrs;
    const iPos = instancedBufferAttribute(A.iPos), iAnim = instancedBufferAttribute(A.iAnim), iShape = instancedBufferAttribute(A.iShape), iCol = instancedBufferAttribute(A.iCol);
    const sk = attribute('skin', 'vec4');
    const region = mod(sk.w, 16), optIdx = floor(sk.w.div(16));
    const optOn = optIdx.lessThan(0.5).or(mod(floor(iShape.y.div(exp2(optIdx.sub(1)))), 2).greaterThan(0.5));
    const fetch = (bone, k, row) => textureLoad(boneTex, ivec2(int(bone.mul(3).add(k)), int(row)));
    const skinned = (bone, f0, f1, t, p, n) => {
      const r0 = mix(fetch(bone, 0, f0), fetch(bone, 0, f1), t).toVar(), r1 = mix(fetch(bone, 1, f0), fetch(bone, 1, f1), t).toVar(), r2 = mix(fetch(bone, 2, f0), fetch(bone, 2, f1), t).toVar();
      return [vec3(dot(r0.xyz, p).add(r0.w), dot(r1.xyz, p).add(r1.w), dot(r2.xyz, p).add(r2.w)), vec3(dot(r0.xyz, n), dot(r1.xyz, n), dot(r2.xyz, n))];
    };
    const unpack = v => { const r = floor(v.div(65536)), g = mod(floor(v.div(256)), 256), b = mod(v, 256); return pow(vec3(r, g, b).div(255), vec3(2.2)); };
    const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.85, metalness: 0 });
    m.name = 'PEOPLE_BODY';
    m.positionNode = Fn(() => {
      const fr = fract(iAnim.z).mul(iAnim.y), f0i = floor(fr), t = fr.sub(f0i);
      const f0 = iAnim.x.add(f0i), f1 = iAnim.x.add(mod(f0i.add(1), iAnim.y));
      const p = positionGeometry, n = normalGeometry;
      const pa = skinned(sk.x, f0, f1, t, p, n), pb = skinned(sk.y, f0, f1, t, p, n);
      const sp = mix(pb[0], pa[0], sk.z), sn = mix(pb[1], pa[1], sk.z);
      const s = iAnim.w, gx = iShape.x;
      const lp = vec3(sp.x.mul(gx), sp.y, sp.z.mul(gx.mul(0.5).add(0.5))).mul(s);
      const c = cos(iPos.w), sn2 = sin(iPos.w);
      const wp = vec3(lp.x.mul(c).add(lp.z.mul(sn2)), lp.y, lp.z.mul(c).sub(lp.x.mul(sn2))).add(iPos.xyz);
      const nn = normalize(vec3(sn.x.mul(c).add(sn.z.mul(sn2)), sn.y, sn.z.mul(c).sub(sn.x.mul(sn2))));
      normalLocal.assign(nn);
      return select(optOn, wp, vec3(0, -20, 0));
    })();
    // colour per region, decided in the vertex stage
    const albedo = varying(Fn(() => {
      const top = unpack(iCol.x), bot = unpack(iCol.y), skn = unpack(iCol.z), hair = unpack(iCol.w);
      const sneaker = mod(floor(iShape.y.div(exp2(float(OPT.sneaker - 1)))), 2).greaterThan(0.5);
      const shoe = select(sneaker, vec3(0.62, 0.6, 0.57), vec3(0.03, 0.026, 0.024));
      const capc = unpack(iShape.z);
      const c = select(region.lessThan(0.5), skn, select(region.lessThan(1.5), top, select(region.lessThan(2.5), bot, select(region.lessThan(3.5), shoe,
        select(region.lessThan(4.5), hair, select(region.lessThan(5.5), vec3(0.02, 0.02, 0.022), select(region.lessThan(6.5), capc, vec3(0.015, 0.012, 0.01))))))));
      // contact darkening toward the feet, under the arms and chin (baked-style AO by rest height)
      const y = positionGeometry.y;
      const px = abs(positionGeometry.x), pz = positionGeometry.z;
      const isSkin = region.lessThan(0.5), isTop = region.greaterThan(0.5).and(region.lessThan(1.5)), isBot = region.greaterThan(1.5).and(region.lessThan(2.5));
      let ao = smoothstep(0.0, 0.45, y).mul(0.25).add(0.75);
      ao = ao.mul(select(isSkin.and(y.lessThan(1.56)).and(y.greaterThan(1.45)), 0.6, 1.0));                                        // under the chin, neck
      ao = ao.mul(select(isSkin.and(px.greaterThan(0.012)).and(px.lessThan(0.05)).and(y.greaterThan(1.655)).and(y.lessThan(1.69)).and(pz.greaterThan(0.06)), 0.5, 1.0)); // eye sockets
      ao = ao.mul(select(isSkin.and(px.lessThan(0.03)).and(y.greaterThan(1.598)).and(y.lessThan(1.618)).and(pz.greaterThan(0.06)), 0.62, 1.0)); // under the nose
      ao = ao.mul(select(isSkin.and(y.greaterThan(1.69)).and(pz.greaterThan(0.03)), 0.78, 1.0));                                         // forehead shadow under the hairline
      ao = ao.mul(select(isSkin.and(px.greaterThan(0.045)).and(y.greaterThan(1.6)).and(y.lessThan(1.66)).and(pz.greaterThan(0.04)), 1.12, 1.0)); // lit cheekbones
      ao = ao.mul(select(isSkin.and(y.greaterThan(1.54)).and(y.lessThan(1.575)), 0.72, 1.0));                                          // jaw line
      ao = ao.mul(select(isTop.and(y.lessThan(0.93)), 0.8, 1.0));                                                                         // hem / waist
      ao = ao.mul(select(isTop.and(px.greaterThan(0.13)).and(px.lessThan(0.2)).and(y.greaterThan(1.26)).and(y.lessThan(1.4)), mix(0.62, 1.0, smoothstep(0.12, 0.19, px.add(abs(pz)).sub(0.03))), 1.0)); // armpits
      ao = ao.mul(select(isBot.and(px.lessThan(0.06)).and(y.lessThan(0.86)).and(y.greaterThan(0.7)), 0.7, 1.0));                         // crotch
      ao = ao.mul(select(isBot.and(y.greaterThan(0.84)), 0.82, 1.0));                                                                     // waistband under the hem
      return c.mul(ao);
    })());
    const vRest = varying(positionGeometry), vReg = varying(region);
    const bitOn = k => mod(floor(iShape.y.div(exp2(float(OPT[k] - 1)))), 2);
    const vFlags = varying(vec2(select(bitOn('coat').greaterThan(0.5), 2.0, bitOn('puffer')), bitOn('jeans')));
    const vFade = varying(iShape.w);
    m.colorNode = Fn(() => {
      // weave / knit tone in body space (moves with the cloth), skin and hair kept smooth
      const p = vRest.mul(vec3(210, 260, 210));
      const weave = sin(p.x.add(p.y)).mul(sin(p.z.sub(p.y))).mul(0.036);
      const cloth = vReg.greaterThan(0.5).and(vReg.lessThan(3.5));
      // denim: diagonal twill, slightly lighter on the thigh fronts and knees (wear)
      const tw = sin(vRest.x.add(vRest.y).mul(900)).mul(0.1).add(0.95);
      const wear = smoothstep(0.03, 0.09, vRest.z).mul(smoothstep(0.35, 0.6, vRest.y)).mul(0.3).add(1.0);
      const denim = vReg.greaterThan(1.5).and(vReg.lessThan(2.5)).and(vFlags.y.greaterThan(0.5));
      // puffer: baffle sheen bands; coat: wool fleck
      const baffle = sin(vRest.y.mul(114)).abs().mul(0.24).add(0.84);
      const nylon = vReg.greaterThan(0.5).and(vReg.lessThan(1.5)).and(vFlags.x.greaterThan(0.5)).and(vFlags.x.lessThan(1.5));
      const fleck = sin(p.x.mul(3.1)).mul(sin(p.y.mul(2.7))).mul(sin(p.z.mul(3.3))).mul(0.12).add(0.97);
      const wool = vReg.greaterThan(0.5).and(vReg.lessThan(1.5)).and(vFlags.x.greaterThan(1.5));
      const k = select(denim, tw.mul(wear), select(nylon, baffle, select(wool, fleck, select(cloth, weave.add(0.98), 1.0))));
      // garment edges and folds (rest space): collar, cuffs, hems, elbow / knee creases, ankle bunching
      const fx = abs(vRest.x), fy = vRest.y, fz = vRest.z;
      const isT = vReg.greaterThan(0.5).and(vReg.lessThan(1.5)), isB = vReg.greaterThan(1.5).and(vReg.lessThan(2.5));
      const band = (a, b) => smoothstep(a - 0.006, a, fy).mul(smoothstep(b + 0.006, b, fy));
      let g = float(1);
      g = g.mul(select(isT, float(1).sub(smoothstep(1.43, 1.45, fy).mul(0.45)), 1.0));                                              // collar
      g = g.mul(select(isT.and(fx.greaterThan(0.185)), float(1).sub(band(0.915, 0.965).mul(0.5)), 1.0));                          // cuffs
      g = g.mul(select(isT.and(fx.lessThan(0.185)), float(1).sub(band(0.84, 0.89).mul(0.5)).mul(float(1).sub(band(0.47, 0.525).mul(0.5))), 1.0)); // jacket / coat hem
      g = g.mul(select(isT.and(fx.greaterThan(0.185)), float(1).sub(band(1.12, 1.18).mul(smoothstep(0.0, -0.03, fz)).mul(0.3)), 1.0)); // elbow crease
      g = g.mul(select(isB, float(1).sub(band(0.47, 0.53).mul(smoothstep(0.0, -0.03, fz)).mul(0.35)).mul(float(1).sub(band(0.07, 0.105).mul(0.45))), 1.0)); // knee crease, trouser hem
      g = g.mul(select(isB.and(fy.lessThan(0.3)), sin(fy.mul(95).add(fx.mul(40))).mul(0.07).add(0.94), 1.0));                    // bunching at the ankle
      g = g.mul(select(isT.and(fy.greaterThan(0.88)).and(fy.lessThan(1.1)), sin(fy.mul(60).add(fx.mul(14))).mul(0.06).add(0.95), 1.0)); // drape folds at the waist
      // face, per fragment so it survives the coarse head: eyes, brows, nose shadow, mouth (read at 6–8 m)
      const face = vReg.lessThan(0.5).and(fz.greaterThan(0.045)).and(fy.greaterThan(1.55)).and(fy.lessThan(1.73));
      const near = smoothstep(7.5, 4.5, positionView.z.negate()); // eye / brow marks fade out past ~6 m (they merged into a band)
      const eye = mix(float(1), smoothstep(0.65, 1.0, vec2(fx.sub(0.031).div(0.021), fy.sub(1.671).div(0.013)).length()).mul(0.9).add(0.1), near);
      const brow = float(1).sub(band(1.686, 1.699).mul(smoothstep(0.01, 0.016, fx)).mul(smoothstep(0.058, 0.05, fx)).mul(near.mul(0.65).add(0.15)));
      const nose = float(1).sub(band(1.603, 1.616).mul(smoothstep(0.022, 0.012, fx)).mul(0.65)).mul(float(1).sub(band(1.616, 1.662).mul(smoothstep(0.01, 0.016, fx)).mul(smoothstep(0.028, 0.02, fx)).mul(0.35))).mul(float(1).sub(smoothstep(0.05, 0.075, fx).mul(0.22))); // + cheek planes turning away
      const lip = smoothstep(0.6, 1.0, vec2(fx.div(0.026), fy.sub(1.588).div(0.007)).length());
      const fc = mix(vec3(0.36, 0.2, 0.2), vec3(1), lip).mul(eye.mul(brow).mul(nose));
      return albedo.mul(k).mul(g).mul(select(face, fc, vec3(1)));
    })();
    const topR = select(vFlags.x.greaterThan(1.5), 0.95, select(vFlags.x.greaterThan(0.5), 0.42, 0.84));      // wool coat, nylon puffer, fleece / cotton
    const botR = select(vFlags.y.greaterThan(0.5), 0.9, 0.8);                                                // denim, twill
    m.roughnessNode = select(vReg.lessThan(0.5), 0.52, select(vReg.lessThan(1.5), topR, select(vReg.lessThan(2.5), botR, select(vReg.lessThan(3.5), 0.42, select(vReg.lessThan(4.5), 0.5, select(vReg.lessThan(5.5), 0.55, 0.8))))));
    // fade (thinning / portal spawns): screen-space hashed alpha, no sorting
    m.alphaTest = 0.5; m.vFade = vFade;
    m.opacityNode = select(vFade.greaterThan(fract(sin(dot(screenCoordinate.xy, vec2(12.9898, 78.233))).mul(43758.5453))), 1.0, 0.0);
    return m;
  }
  const meshes = lods.map((L, i) => {
    const mesh = new THREE.InstancedMesh(L.g, bodyMaterial(L), L.max);
    mesh.frustumCulled = false; mesh.count = 0; mesh.castShadow = false; mesh.receiveShadow = true; mesh.name = 'people-lod' + i;
    group.add(mesh); return mesh;
  });
  const shadowMat = bodyMaterial(shadowLod);
  // the shadow pass multiplies alpha by colorNode.a when alphaTest is set (our colour is vec3) and dropped every proxy: depth-only, fade as a mask
  shadowMat.alphaTest = 0; shadowMat.opacityNode = null; shadowMat.maskShadowNode = shadowMat.vFade.greaterThan(0.5);
  const shadowMesh = new THREE.InstancedMesh(shadowLod.g, shadowMat, shadowLod.max);
  shadowMesh.frustumCulled = false; shadowMesh.count = 0; shadowMesh.castShadow = true; shadowMesh.receiveShadow = false; shadowMesh.name = 'people-shadow';
  shadowMesh.layers.set(SHADOW_LAYER);
  if (!off?.has('shadow')) group.add(shadowMesh);
  // contact shadows: one instanced draw of soft ellipses under the feet
  const blobG = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const blobM = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  blobM.name = 'PEOPLE_CONTACT';
  { const r = uv().sub(0.5).length().mul(2); blobM.colorNode = vec3(0.02, 0.018, 0.016); blobM.opacityNode = smoothstep(1.0, 0.1, r).pow(1.2).mul(0.88); }
  const blobs = new THREE.InstancedMesh(blobG, blobM, MAXI + 2);
  blobs.frustumCulled = false; blobs.count = 0; blobs.renderOrder = 1; blobs.name = 'people-contact';
  if (!off?.has('ao')) group.add(blobs);
  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
  let nBlob = 0;
  function blob(x, y, z, h, scale, pose, fade) {
    if (nBlob >= MAXI + 2) return;
    const sit = pose === 'sit' || pose === 'sitcup' || pose === 'sitdrink', fw = sit ? 0.28 : 0.02;
    _p.set(x + Math.sin(h) * fw * scale, y + 0.012, z + Math.cos(h) * fw * scale);
    _q.setFromAxisAngle(_up, h);
    const k = scale * (0.6 + 0.4 * fade);
    _s.set((sit ? 0.8 : 0.7) * k, 1, (sit ? 1.0 : 0.58) * k);
    _m.compose(_p, _q, _s); blobs.setMatrixAt(nBlob++, _m);
  }
  let shadowMode = 0; // 0 unknown, 1 proxy on the shadow layer, 2 fallback (near + mid cast)
  function enableShadowLayer() {
    let sun = null;
    scene.traverse(o => { if (!sun && o.isDirectionalLight && o.castShadow) sun = o; });
    if (sun && !off?.has('peopleproxy')) shadowMode = 1; // finishing enables the proxy layer on the sun's shadow camera
    else { shadowMode = 2; meshes[0].castShadow = meshes[1].castShadow = true; shadowMesh.visible = false; }
  }

  // per-ped view state
  const outfits = new Map(); // look → packed outfit
  const phase = new Float32Array(MAXI + 1), lastLook = new Int32Array(MAXI + 1).fill(-1);
  const dists = new Float32Array(MAXI + 1), order = new Int32Array(MAXI + 1), vis = new Uint8Array(MAXI + 1);
  const frustum = new THREE.Frustum(), pv = new THREE.Matrix4(), sphere = new THREE.Sphere(new THREE.Vector3(), 1.1);
  const playerPed = { id: MAXI, kind: 'player', sex: 'm', look: 1, h: 1.78 };
  const playerOutfit = outfit('player', 'm', 1);
  function getOutfit(p) {
    if (p === playerPed) return playerOutfit;
    let o = outfits.get(p.look * 8 + (p.sex === 'f' ? 1 : 0));
    if (!o) { o = outfit(p.kind, p.sex, p.look); outfits.set(p.look * 8 + (p.sex === 'f' ? 1 : 0), o); if (outfits.size > 2000) outfits.clear(); }
    return o;
  }
  function write(L, k, p, x, y, z, heading, pose, speed, ph) {
    const A = L.attrs, o = getOutfit(p), s = p.h / BASE_H;
    const clip = pose === 'carry' && speed > 0.25 ? CLIPS.carrywalk : HOLD.has(pose) ? CLIPS[pose] : pose === 'sit' ? CLIPS.sit : pose === 'wait' ? CLIPS.wait : pose === 'strap' ? CLIPS.strap : pose === 'stand' ? CLIPS.idle : speed > 2.6 ? CLIPS.run : speed > 0.25 ? CLIPS.walk : CLIPS.idle;
    A.iPos.array.set([x, y, z, heading], k * 4);
    if (L !== shadowLod) blob(x, y, z, heading, s, pose, p.fade ?? 1);
    A.iAnim.array.set([clip.row, clip.n, ph, s], k * 4);
    A.iShape.array.set([o.girth, o.opts, pack(o.cap), p.fade ?? 1], k * 4);
    A.iCol.array.set([pack(o.top), pack(o.bot), pack(o.skin), pack(o.hair)], k * 4);
  }
  function flush(L, mesh, n) {
    mesh.count = n;
    for (const a of Object.values(L.attrs)) { a.clearUpdateRanges(); a.addUpdateRange(0, Math.max(1, n) * 4); a.needsUpdate = true; }
  }
  const stats = group.userData.stats = { near: 0, mid: 0, far: 0, shadow: 0, tris: 0, shadowTris: 0 };

  function update(state, dt) {
    if (!shadowMode && !off?.has('shadow')) enableShadowLayer();
    // named people of the life simulation (game layer, state.named) take the last places in the pool
    const peds = state.named?.length ? state.peds.slice(0, MAXI - Math.min(state.named.length, 36)).concat(state.named.slice(0, 36)) : state.peds, n = Math.min(peds.length, MAXI);
    camera.updateMatrixWorld();
    pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); frustum.setFromProjectionMatrix(pv);
    const cx = camera.position.x, cz = camera.position.z, cy = camera.position.y;
    // animation phase (view-only): stride-matched for walk/run, slow cycles for idle and sit
    for (let i = 0; i < n; i++) {
      const p = peds[i];
      if (lastLook[i] !== p.look) { lastLook[i] = p.look; phase[i] = (p.look % 997) / 997; }
      if (!p.active) continue;
      const s = p.h / BASE_H, sp = p.speed;
      const rate = p.pose === 'sit' || p.pose === 'sitcup' || p.pose === 'sitdrink' ? 1 / 7 : (p.pose === 'wait' || p.pose === 'stand' || sp <= 0.25) ? 1 / 4.5 : sp > 2.6 ? sp / (2.3 * s) : sp / (1.42 * s);
      phase[i] = (phase[i] + rate * dt) % 1;
    }
    const pl = state.player;
    { const sp = pl.speed, s = playerPed.h / BASE_H; phase[MAXI] = (phase[MAXI] + (pl.moving ? (sp > 2.6 ? sp / (2.3 * s) : sp / (1.42 * s)) : 1 / 4.5) * dt) % 1; }
    // visible set, sorted by distance
    let m = 0;
    for (let i = 0; i < n; i++) {
      const p = peds[i];
      vis[i] = 0;
      if (!p.active) continue;
      const dx = p.x - cx, dz = p.z - cz, dy = p.y + 0.9 - cy, d2 = dx * dx + dz * dz + dy * dy;
      if (d2 > TIERS.far * TIERS.far) continue;
      sphere.center.set(p.x, p.y + 0.9, p.z);
      if (!frustum.intersectsSphere(sphere)) continue;
      vis[i] = 1; dists[i] = d2; order[m++] = i;
    }
    const ord = order.subarray(0, m);
    ord.sort((a, b) => dists[a] - dists[b]);
    let nNear = 0, nMid = 0, nFar = 0; nBlob = 0;
    // the player is always drawn with the near body
    const plPose = pl.moving ? (pl.pose === 'carry' ? 'carry' : 'walk') : (pl.pose ?? 'stand');
    write(lods[0], nNear++, playerPed, pl.x, pl.y, pl.z, pl.heading, plPose, pl.moving ? pl.speed : 0, phase[MAXI]);
    for (let k = 0; k < m; k++) {
      const i = ord[k], p = peds[i], d = Math.sqrt(dists[i]);
      if (d < TIERS.near && nNear < lods[0].max) write(lods[0], nNear++, p, p.x, p.y, p.z, p.heading, p.pose, p.speed, phase[i]);
      else if (d < TIERS.mid && nMid < lods[1].max) write(lods[1], nMid++, p, p.x, p.y, p.z, p.heading, p.pose, p.speed, phase[i]);
      else if (nFar < lods[2].max) write(lods[2], nFar++, p, p.x, p.y, p.z, p.heading, p.pose, p.speed, phase[i]);
    }
    flush(lods[0], meshes[0], nNear); flush(lods[1], meshes[1], nMid); flush(lods[2], meshes[2], nFar);
    blobs.count = nBlob; blobs.instanceMatrix.clearUpdateRanges(); blobs.instanceMatrix.addUpdateRange(0, Math.max(1, nBlob) * 16); blobs.instanceMatrix.needsUpdate = true;
    // shadow proxy: everyone near the player/camera, visible or not (shadows fall into view from off-screen)
    let nSh = 0;
    if (shadowMode === 1) {
      write(shadowLod, nSh++, playerPed, pl.x, pl.y, pl.z, pl.heading, plPose, pl.moving ? pl.speed : 0, phase[MAXI]);
      for (let i = 0; i < n && nSh < shadowLod.max; i++) {
        const p = peds[i];
        if (!p.active) continue;
        const dx = p.x - cx, dz = p.z - cz, d2 = dx * dx + dz * dz;
        // only people drawn with the near or mid body cast (plus off-screen ones close by, whose shadows fall into view)
        if (vis[i] ? Math.sqrt(dists[i]) >= TIERS.mid : d2 > 144) continue;
        write(shadowLod, nSh++, p, p.x, p.y, p.z, p.heading, p.pose, p.speed, phase[i]);
      }
      flush(shadowLod, shadowMesh, nSh);
    }
    stats.near = nNear; stats.mid = nMid; stats.far = nFar; stats.shadow = nSh;
    stats.tris = nNear * lods[0].tris + nMid * lods[1].tris + nFar * lods[2].tris; stats.shadowTris = nSh * shadowLod.tris;
    stats.lodTris = lods.map(l => l.tris);
    if (DEBUG) globalThis.__peopleStats = stats;
  }
  return {
    group, update,
    dispose() { blobG.dispose(); blobM.dispose(); for (const L of [...lods, shadowLod]) L.g.dispose(); for (const me of [...meshes, shadowMesh]) { me.material.dispose(); me.dispose(); } blobs.dispose(); boneTex.dispose(); },
  };
}

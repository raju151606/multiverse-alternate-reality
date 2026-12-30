// ROADS builder: streets, sidewalks, curbs, markings, park ground, grass, trees, street furniture.
// RULEBOOK §3/§4 for sizes and map, §10 for conventions, §7a for the visual bar.
// Every map number comes from ctx.layout; the few local constants below are visual detail sizes
// (curb profile, marking widths, model dimensions), not map positions.
//
// Structure
//   * Static geometry is accumulated per material key in Buckets, then split per chunk (4 block
//     quadrants, the park, 4 context sides) by triangle centroid, so frustum culling works.
//   * Ground buckets carry a vertex colour = baked AO (darker along curbs, walls, under trees).
//   * Repeated foliage clusters, signal lenses and grass blades are instanced (one draw each).
//   * Custom shading (grass, wind, water, signal lenses) is TSL only.
//   * Shadows (RULEBOOK §2 ruling): only poles, signal heads and trees cast (bucket variant {cast:1},
//     bark on high only, leaf clusters). Shadow-casting triangles stay ≤ 40% of the main pass.
//
// SHADER-ONLY MATERIALS owned by this file (RULEBOOK §2 ruling: TSL, no textures):
//   * grass      — instanced blade material (colour, wind, camera-following tiles) in buildGrass(); its only
//                  texture is a CPU-baked DATA mask (coverage / wear / clumps, grassMask()), not an image
//   * contactAO  — soft dark contact-shadow discs (radial falloff from UV) under furniture and trees
//   * paintVC    — LOW tier only: one painted-steel material tinted by vertex colour that replaces
//                  paint*, metalPaint and trim (a clone of tex.mat.paintGreen with a white base)
// Everything textured comes from tex.mat (including clones that only add vertex colours, decal
// offsets or wind).
import * as TSL from 'three/tsl';
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';
import { names as NAMES, nameOf } from '../sim/names.mjs';

const {
  Fn, uniform, attribute, varying, vec2, vec3, vec4, float, positionLocal, uv, mix, smoothstep, sin, cos, time,
  max, abs, length, mod, fract, clamp, normalize, texture, transformNormalToView,
  dot, pow,
} = TSL;

// ---------- visual detail sizes (not map data) ----------
const CURB_W = 0.3;          // RULEBOOK §3 curb width
const GUTTER_W = 0.4;        // RULEBOOK §3 gutter strip
const CR = 3;                // curb return radius at corners
const LINE_W = 0.1;          // painted line width
const BAR_W = 0.45;          // stop bar depth (18 in)
const DASH = 3, GAP = 9;     // SF lane dashes (10 ft / 30 ft)
const Y_MARK = 0.004, Y_PATCH = 0.002, Y_GUTTER = 0.0015;
/** How far (m from the origin) the street grid and ground are drawn. Finishing should make its fog opaque by here. */
export const FAR_EXTENT = 600;
const WORLD_EDGE = FAR_EXTENT;

export async function build(ctx) {
  const { THREE, layout: L, tex } = ctx;
  const q = ctx.quality === 'low' ? 0 : ctx.quality === 'medium' ? 1 : 2;
  const rng = ctx.rng('roads');
  const { STREET, SP, BLOCK, H, streets } = L;
  const HW = STREET.halfWidth, SWALK = STREET.sidewalk, LANE = STREET.lane, PARK = STREET.parking;
  const group = new THREE.Group();
  group.name = 'roads';
  // ?off= debug switches (RULEBOOK §9): skip a feature entirely for the one-feature-off cost table
  const OFF = ctx.off instanceof Set ? ctx.off : new Set();
  const NO_WATER = OFF.has('water'), NO_DECALS = OFF.has('decals'), NO_TREES = OFF.has('trees');

  // =====================================================================================
  // Materials: tex.mat.<name> only. Variants are TSL node clones (AO vertex colours, decal
  // depth offset, wind, wetness); textures are shared with the library.
  // =====================================================================================
  const matCache = new Map();
  const libOwned = new Set(); // library-cached materials handed out by tex.* factories (asphaltTracks): never disposed here
  const COPY = ['color', 'map', 'normalMap', 'normalScale', 'roughness', 'roughnessMap', 'metalness', 'metalnessMap', 'aoMap',
    'aoMapIntensity', 'emissive', 'emissiveMap', 'emissiveIntensity', 'side', 'transparent', 'opacity', 'alphaTest', 'alphaMap',
    'envMap', 'envMapIntensity', 'bumpMap', 'bumpScale', 'clearcoat', 'clearcoatRoughness', 'sheen', 'flatShading'];
  function toNode(src) {
    if (src.isNodeMaterial) return src.clone();
    const m = src.isMeshPhysicalMaterial ? new THREE.MeshPhysicalNodeMaterial() : new THREE.MeshStandardNodeMaterial();
    for (const k of COPY) {
      if (src[k] === undefined || m[k] === undefined) continue;
      const v = src[k];
      m[k] = v && (v.isColor || v.isVector2) ? v.clone() : v;
    }
    return m;
  }
  const windNode = (amp, y0, span) => Fn(() => {
    const p = positionLocal;
    const k = clamp(p.y.sub(y0).div(span), 0, 1);
    const ph = time.mul(1.3).add(p.x.mul(0.21)).add(p.z.mul(0.17));
    const gust = sin(time.mul(0.45).add(p.x.mul(0.02))).mul(0.5).add(0.5);
    const sway = vec3(sin(ph).mul(0.6).add(gust.mul(0.8)), sin(ph.mul(1.7)).mul(0.15), cos(ph.mul(0.8)).mul(0.5).add(gust.mul(0.5)));
    return p.add(sway.mul(k.mul(k)).mul(amp));
  })();
  // variant flags: ao (vertex colour AO), decal (depth offset units), wind [amp,y0,span], damp (wet look)
  function roadSignsMat() { return roadSigns ? roadSigns.material : tex.mat.signs; } // furniture sign atlas (section 8)
  function mat(name, v = {}) {
    const key = name + JSON.stringify(v);
    if (matCache.has(key)) return matCache.get(key);
    if (name === 'roadSigns') return roadSignsMat();
    const src = v.tracks ? tex.asphaltTracks('asphalt', v.tracks) : name === 'paintVC' ? tex.mat.paintGreen : tex.mat[name];
    if (v.tracks) libOwned.add(src); // cached in the library's trackCache: a rebuild gets this same object back
    let m = src;
    const needDecal = v.decal && !src.polygonOffset;
    if (v.ao || needDecal || v.wind) {
      m = toNode(src);
      if (v.ao) m.vertexColors = true;
      if (needDecal) { m.polygonOffset = true; m.polygonOffsetFactor = -1; m.polygonOffsetUnits = -v.decal; }
      if (v.wind) m.positionNode = windNode(...v.wind);
    }
    if (name === 'paintVC') { // shader-only declared above: painted steel, colour from vertex colours
      m = toNode(tex.mat.paintGreen); m.color.set(0xffffff); m.vertexColors = true; m.name = 'paintVC';
      matCache.set(key, m); return m;
    }
    if ((name === 'asphaltPatch' || name === 'asphaltPatchLight') && m !== src && m.roughnessNode) {
      m.roughnessNode = TSL.max(m.roughnessNode, float(0.55)); // the tar-seal band glinted white at grazing sun angles
    }
    if (name === 'wetAsphalt' && m !== src) { // damp sheen, not a white mirror under the placeholder sky
      m.envMapIntensity = 0.12; // damp darkening first, only a faint sheen (it read as pale-blue paint before)
      if (m.roughnessNode) m.roughnessNode = TSL.max(m.roughnessNode, float(0.3));
    }
    matCache.set(key, m);
    return m;
  }

  // =====================================================================================
  // Buckets → chunked meshes
  // =====================================================================================
  const CTX_X = BLOCK.x + 2 * STREET.propertyOffset, CTX_Z = BLOCK.z + 2 * STREET.propertyOffset;
  function chunkOf(x, z) {
    if (Math.abs(x) < CTX_X && Math.abs(z) < CTX_Z) {
      if (L.stadiumDist(x, z) < SP.property && Math.abs(x) < SP.straightHalf + SP.property) return 'park';
      return 'q' + (x > 0 ? 'E' : 'W') + (z > 0 ? 'S' : 'N');
    }
    return Math.abs(x) / CTX_X > Math.abs(z) / CTX_Z ? (x > 0 ? 'cE' : 'cW') : (z > 0 ? 'cS' : 'cN');
  }
  // big ground surfaces are split into the full chunk set; small furniture materials only into
  // block / context, which keeps the draw-call count low while still culling the context ring.
  const FINE = new Set(['asphalt', 'sidewalk', 'curb']);
  // every other material: block / park / context parts so nothing large is un-cullable
  const coarseOf = (name, x, z) => (Math.abs(x) >= CTX_X || Math.abs(z) >= CTX_Z ? 'ctx'
    : L.stadiumDist(x, z) < SP.property && Math.abs(x) < SP.straightHalf + SP.property ? 'park' : 'block');
  class Bucket {
    constructor(name, v) { this.name = name; this.v = v; this.P = []; this.N = []; this.U = []; this.C = []; this.I = []; this.cast = false; }
    vert(x, y, z, nx, ny, nz, u, w, ao = 1) {
      const i = this.P.length / 3;
      this.P.push(x, y, z); this.N.push(nx, ny, nz); this.U.push(u, w);
      if (typeof ao === 'number') this.C.push(ao, ao, ao); else this.C.push(ao[0], ao[1], ao[2]);
      return i;
    }
    tri(a, b, c) { // auto-orient to the stored vertex normals
      const P = this.P, N = this.N;
      const ax = P[3 * a], ay = P[3 * a + 1], az = P[3 * a + 2];
      const ux = P[3 * b] - ax, uy = P[3 * b + 1] - ay, uz = P[3 * b + 2] - az;
      const vx = P[3 * c] - ax, vy = P[3 * c + 1] - ay, vz = P[3 * c + 2] - az;
      const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
      const nx = N[3 * a] + N[3 * b] + N[3 * c], ny = N[3 * a + 1] + N[3 * b + 1] + N[3 * c + 1], nz = N[3 * a + 2] + N[3 * b + 2] + N[3 * c + 2];
      if (fx * nx + fy * ny + fz * nz < 0) this.I.push(a, c, b); else this.I.push(a, b, c);
    }
    quad(a, b, c, d) { this.tri(a, b, c); this.tri(a, c, d); }
    geom(g, m, ao = 1) { // merge a three.js geometry with box-projected metre UVs
      const pos = g.attributes.position, nor = g.attributes.normal;
      const nm = new THREE.Matrix3().getNormalMatrix(m);
      const v = new THREE.Vector3(), n = new THREE.Vector3();
      const base = this.P.length / 3;
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(m);
        n.fromBufferAttribute(nor, i).applyMatrix3(nm).normalize();
        let u;
        if (g.userData.uvm) u = [g.attributes.uv.getX(i), g.attributes.uv.getY(i)]; // geometry already has metre UVs
        else {
          const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
          u = ay >= ax && ay >= az ? [v.x, v.z] : ax >= az ? [v.z, v.y] : [v.x, v.y];
        }
        this.vert(v.x, v.y, v.z, n.x, n.y, n.z, u[0], u[1], ao);
      }
      if (g.index) for (let i = 0; i < g.index.count; i++) this.I.push(base + g.index.getX(i));
      else for (let i = 0; i < pos.count; i++) this.I.push(base + i);
    }
  }
  const buckets = new Map();
  function B(name, v = {}) {
    const key = name + JSON.stringify(v);
    if (!buckets.has(key)) buckets.set(key, new Bucket(name, v));
    return buckets.get(key);
  }
  const G = { ao: true };                 // plain ground: AO vertex colours
  const GD = (u = 2) => ({ ao: true, decal: u });
  // contact AO: soft dark discs under furniture, poles and trunks (layer 5; one draw, TSL falloff, no texture)
  const DA = tex.atlas?.groundDecals, decRng = ctx.rng('roads-decal'), decB = B('groundDecals'); // ground decals (used from section 4 on)
  const contactB = new Bucket('contact', {});
  function contact(x, z, r, k = 0.5, ang = 0, stretch = 1) {
    if (NO_DECALS) return;
    const y = L.groundHeight(x, z) + 0.006, tx = Math.cos(ang), tz = Math.sin(ang), nx = -tz, nz = tx, v = [];
    for (const [s, t] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const px = x + tx * r * stretch * s + nx * r * t, pz = z + tz * r * stretch * s + nz * r * t;
      v.push(contactB.vert(px, y, pz, 0, 1, 0, (s + 1) / 2, (t + 1) / 2, k));
    }
    contactB.quad(v[0], v[1], v[2], v[3]);
  }

  const SPLIT_TRIS = q === 0 ? Infinity : 4000; // low: draw count over culling
  const MID = new Set(['gutter', 'markWhite']); // long thin strips: block + context sides (bounds stay local)
  function finalizeBuckets() {
    for (const b of buckets.values()) {
      if (!b.I.length) continue;
      const parts = new Map();
      // B8: anything big enough to matter is split block / park / context so it can be culled;
      // small buckets stay one draw (splitting them would cost more draws than it saves)
      const split = !b.v.nochunk && b.I.length / 3 >= SPLIT_TRIS;
      const fine = FINE.has(b.name) && !b.v.nochunk, mid = MID.has(b.name);
      for (let t = 0; t < b.I.length; t += 3) {
        const a = b.I[t], c = b.I[t + 1], d = b.I[t + 2];
        const cx = (b.P[3 * a] + b.P[3 * c] + b.P[3 * d]) / 3, cz = (b.P[3 * a + 2] + b.P[3 * c + 2] + b.P[3 * d + 2]) / 3;
        const inB = Math.abs(cx) < CTX_X && Math.abs(cz) < CTX_Z;
        let k;
        if (q === 0 && (fine || mid)) k = inB ? 'block' : 'ctx';                 // low: two parts
        else if (fine) k = chunkOf(cx, cz);
        else if (mid) { const c = chunkOf(cx, cz); k = c[0] === 'c' ? c : 'block'; } // block + 4 context sides
        else k = split ? coarseOf(b.name, cx, cz) : 'all';
        if (!parts.has(k)) parts.set(k, []);
        parts.get(k).push(a, c, d);
      }
      if (fine && q > 0) { // tiny chunk pieces (corner fans) are not worth their own draw call
        const small = [...parts].filter(([, v]) => v.length / 3 < 400);
        if (small.length > 1) { const all = []; for (const [k, v] of small) { for (const i of v) all.push(i); parts.delete(k); } parts.set('small', all); }
      }
      for (const [k, idx] of parts) {
        const remap = new Map(); const P = [], N = [], U = [], C = [], I = [];
        for (const i of idx) {
          let j = remap.get(i);
          if (j === undefined) {
            j = P.length / 3; remap.set(i, j);
            P.push(b.P[3 * i], b.P[3 * i + 1], b.P[3 * i + 2]); N.push(b.N[3 * i], b.N[3 * i + 1], b.N[3 * i + 2]);
            U.push(b.U[2 * i], b.U[2 * i + 1]); C.push(b.C[3 * i], b.C[3 * i + 1], b.C[3 * i + 2]);
          }
          I.push(j);
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
        g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
        g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
        g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
        g.setIndex(P.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(I, 1) : new THREE.Uint16BufferAttribute(I, 1));
        g.computeBoundingSphere(); g.computeBoundingBox();
        const mesh = new THREE.Mesh(g, mat(b.name, b.v));
        mesh.name = `${b.name}:${k}`;
        mesh.receiveShadow = true; mesh.castShadow = !!b.v.cast || ((b.name === 'bark' || b.name === 'barkFicus') && q === 2);
        mesh.matrixAutoUpdate = false; mesh.updateMatrix();
        group.add(mesh);
      }
    }
  }

  // ---------- geometry helpers ----------
  const tmpM = new THREE.Matrix4(), tmpQ = new THREE.Quaternion(), tmpE = new THREE.Euler(), tmpS = new THREE.Vector3(), tmpP = new THREE.Vector3();
  const Y_UP = new THREE.Vector3(0, 1, 0);
  function M(x, y, z, ry = 0, sx = 1, sy = 1, sz = 1, rx = 0, rz = 0) {
    return new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')), new THREE.Vector3(sx, sy, sz));
  }
  const box = (w, h, d, x = 0, y = 0, z = 0, ry = 0, rx = 0, rz = 0) =>
    new THREE.BoxGeometry(w, h, d).applyMatrix4(M(x, y, z, ry, 1, 1, 1, rx, rz));
  function chamferBox(w, h, d, r) {
    const pts = [];
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
      const X = sx * w / 2, Y = sy * h / 2, Z = sz * d / 2;
      pts.push(new THREE.Vector3(X - sx * r, Y, Z - sz * r), new THREE.Vector3(X, Y - sy * r, Z - sz * r), new THREE.Vector3(X - sx * r, Y - sy * r, Z));
    }
    return new ConvexGeometry(pts);
  }
  const SEG = n => (q === 0 ? Math.max(3, Math.ceil(n * 0.6)) : n); // fewer sides on round parts on the low tier
  const cyl = (rt, rb, h, seg, x = 0, y = 0, z = 0, open = false) =>
    new THREE.CylinderGeometry(rt, rb, h, SEG(seg), 1, open).translate(x, y + h / 2, z);
  function tube(p0, p1, r0, r1, seg = 6, open = true, v0 = 0, circOverride = 0) { // tapered cylinder from p0 to p1, metre UVs
    const d = new THREE.Vector3(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
    const len = d.length();
    const g = new THREE.CylinderGeometry(r1, r0, len, SEG(seg), 1, open);
    const uvA = g.attributes.uv, circ = circOverride || Math.PI * (r0 + r1);
    for (let i = 0; i < uvA.count; i++) uvA.setXY(i, uvA.getX(i) * circ, v0 + uvA.getY(i) * len);
    g.userData.uvm = true;
    tmpQ.setFromUnitVectors(Y_UP, d.normalize());
    g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3((p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, (p0[2] + p1[2]) / 2), tmpQ, new THREE.Vector3(1, 1, 1)));
    return g;
  }
  // tiny or glassy parts: shadows nobody sees. Low tier: only trees and poles cast.
  const CAST = { cast: 1 };
  /** pole parts of a model cast shadows (poles, lamp posts, utility poles); every other part never does */
  const castPoles = model => model.map(([n, g, v]) => (['metalPole', 'metalDark', 'wood'].includes(n) ? [n, g, { ...(v || {}), cast: 1 }] : [n, g, v]));
  // LOW tier: paint*, metalPaint and trim merge into one vertex-coloured painted-steel material (B10)
  // all tiers: the four paints share one vertex-coloured material; low also folds in metalPaint and trim
  const LOWMERGE = new Set(['paintRed', 'paintBlue', 'paintYellow', 'paintGreen', ...(q === 0 ? ['metalPaint', 'trim'] : [])]);
  const MERGE_RGB = { metalPaint: [0.1, 0.14, 0.11], trim: [0.8, 0.77, 0.7] };
  const mergeRGB = n => MERGE_RGB[n] || tex.mat[n].color.toArray();
  function bucketFor(name, v) {
    if (LOWMERGE && LOWMERGE.has(name)) return [B('paintVC', v || {}), mergeRGB(name)];
    return [B(name, v || {}), 1];
  }
  // a model = list of [bucketName, geometry, variant?]; placed with a heading (model faces +Z)
  function place(model, x, y, z, h = 0, s = 1) {
    const m = M(x, y, z, h, s, s, s);
    for (const [name, g, v] of model) { const [b, tint] = bucketFor(name, v); b.geom(g, m, tint); }
  }

  // ---------- ground depressions (curb ramps and driveway aprons) ----------
  const dips = [];
  function dep(x, z) {
    let best = 0;
    for (const d of dips) {
      const qx = x - d.px, qz = z - d.pz;
      const t = Math.abs(qx * d.tx + qz * d.tz);
      if (t > d.half + d.flare) continue;
      let u = qx * d.dx + qz * d.dz;
      if (u > d.run) continue;
      u = Math.max(u, 0);
      let fa = t < d.half ? 1 : 1 - (t - d.half) / d.flare;
      fa = fa * fa * (3 - 2 * fa);
      const v = d.depth * fa * (1 - u / d.run);
      if (v > best) best = v;
    }
    return best;
  }
  const lineDense = new Map(); // lineId → [[a0,a1]] ranges that need dense sampling
  const linePaint = new Map(); // lineId → [{a0,a1,name}]
  const lid = (axis, c) => axis + ':' + c.toFixed(2);
  function addDense(id, a0, a1) { if (!lineDense.has(id)) lineDense.set(id, []); lineDense.get(id).push([a0, a1]); }
  function addPaint(id, a0, a1, name) { if (!linePaint.has(id)) linePaint.set(id, []); linePaint.get(id).push({ a0, a1, name }); }

  // A straight curb line: axis 'x' = runs along x at z = c; road lies toward n (±1) across.
  function frame(axis, c, n) {
    return axis === 'x'
      ? { id: lid('x', c), pt: (a, off) => [a, c + n * off], nrm: [0, n] }
      : { id: lid('z', c), pt: (a, off) => [c + n * off, a], nrm: [n, 0] };
  }
  function alongSamples(f, a0, a1, step = 30) {
    const s = new Set([a0, a1]);
    const n = Math.ceil((a1 - a0) / step);
    for (let i = 1; i < n; i++) s.add(a0 + (a1 - a0) * i / n);
    for (const [d0, d1] of lineDense.get(f.id) || []) for (let a = Math.max(a0, d0); a <= Math.min(a1, d1); a += 0.45) s.add(a);
    for (const p of linePaint.get(f.id) || []) { if (p.a0 > a0 && p.a0 < a1) s.add(p.a0); if (p.a1 > a0 && p.a1 < a1) s.add(p.a1); }
    return [...s].sort((p, q) => p - q);
  }
  // profile: [off, dy(top)→y, nn, ny, ao]; y computed from top height (0.15 − dip)
  const CURB_PROFILE = [
    [-CURB_W, t => t, 0, 1, 1],
    [-0.05, t => t, 0, 1, 1],
    [-0.016, t => t - 0.01, 0.6, 0.8, 1],
    [0, t => Math.max(0.006, t - 0.04), 1, 0.15, 0.95],
    [0.008, () => 0, 1, 0, 0.62],
  ];
  function curbStrip(b, pts, tint = null) { // pts: [{x,z,nx,nz,a}] → curb profile ribbon into bucket b; tint = painted curb
    const rows = pts.map(p => {
      const top = H.curb - dep(p.x - p.nx * 0.1, p.z - p.nz * 0.1);
      let v = 0, prev = null;
      return CURB_PROFILE.map(([off, yf, nn, ny, ao]) => {
        const x = p.x + p.nx * off, z = p.z + p.nz * off, y = yf(top);
        if (prev) v += Math.hypot(off - prev[0], y - prev[1]);
        prev = [off, y];
        const l = Math.hypot(nn, ny);
        return b.vert(x, y, z, p.nx * nn / l, ny / l, p.nz * nn / l, p.a, v, tint ? tint.map(c => c * ao) : ao);
      });
    });
    for (let i = 0; i + 1 < rows.length; i++) for (let j = 0; j + 1 < CURB_PROFILE.length; j++) b.quad(rows[i][j], rows[i + 1][j], rows[i + 1][j + 1], rows[i][j + 1]);
  }
  function flatStrip(b, pts, cols, yf, uvMode = 'along') { // cols: [[off, ao]], yf(x,z,off) → y
    const rows = pts.map(p => cols.map(([off, ao]) => {
      const x = p.x + p.nx * off, z = p.z + p.nz * off;
      const [u, v] = uvMode === 'world' ? [x, z] : [p.a, off];
      return b.vert(x, yf(x, z, off), z, 0, 1, 0, u, v, ao);
    }));
    for (let i = 0; i + 1 < rows.length; i++) for (let j = 0; j + 1 < cols.length; j++) b.quad(rows[i][j], rows[i + 1][j], rows[i + 1][j + 1], rows[i][j + 1]);
  }
  const linePts = (f, as) => as.map(a => { const [x, z] = f.pt(a, 0); return { x, z, nx: f.nrm[0], nz: f.nrm[1], a }; });
  function arcPts(cx, cz, r, a0, a1, out, step = 0.5) {
    const n = Math.max(3, Math.ceil(Math.abs(a1 - a0) * r / step));
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const a = a0 + (a1 - a0) * i / n, c = Math.cos(a), s = Math.sin(a);
      pts.push({ x: cx + r * c, z: cz + r * s, nx: out ? c : -c, nz: out ? s : -s, a: r * Math.abs(a - a0) });
    }
    return pts;
  }
  const curbY = (x, z) => H.sidewalk - dep(x, z);
  const WALK_COLS = w => [[-w, 0.7], [-w + 0.35, 0.9], [-w + 0.9, 1], [-1.4, 1], [-0.9, 1], [-0.6, 1], [-CURB_W, 1]].filter((c, i, a) => i === 0 || c[0] > a[i - 1][0] + 0.05);
  const GUTTER_COLS = [[0.008, 0.5], [GUTTER_W, 1]];
  // painted curbs (SF colour code) as a vertex tint on the one curb material: no extra draw calls
  const CURB_PAINT = { paintRed: [0.95, 0.24, 0.18], paintYellow: [1.05, 0.82, 0.32], paintGreen: [0.42, 0.66, 0.44] };

  function curbLine(f, a0, a1) { // straight curb + gutter, with painted intervals
    const as = alongSamples(f, a0, a1);
    const paints = linePaint.get(f.id) || [];
    for (let i = 0; i + 1 < as.length; i++) {
      const mid = (as[i] + as[i + 1]) / 2;
      const p = paints.find(p => mid > p.a0 && mid < p.a1);
      curbStrip(B('curb', G), linePts(f, [as[i], as[i + 1]]), p ? CURB_PAINT[p.name] : null);
    }
    flatStrip(B('gutter', GD(2)), linePts(f, as), GUTTER_COLS, () => Y_GUTTER);
  }
  function walkBand(f, a0, a1, w, wallAO = true) {
    const farLine = Math.abs(+f.id.slice(2)) > L.STREET_EXTENT;
    // split at the street extent so the far part can be cheap
    if (!farLine && (a0 < -L.STREET_EXTENT || a1 > L.STREET_EXTENT)) {
      const e0 = Math.max(a0, -L.STREET_EXTENT), e1 = Math.min(a1, L.STREET_EXTENT);
      if (a0 < e0) flatStrip(B('sidewalk', G), linePts(f, [a0, e0]), [[-w, 0.75], [-w + 0.4, 0.92], [-CURB_W, 1]], curbY);
      if (a1 > e1) flatStrip(B('sidewalk', G), linePts(f, [e1, a1]), [[-w, 0.75], [-w + 0.4, 0.92], [-CURB_W, 1]], curbY);
      if (e1 > e0) walkBand(f, e0, e1, w, wallAO);
      return;
    }
    if (farLine) { flatStrip(B('sidewalk', G), linePts(f, alongSamples(f, a0, a1, 80)), [[-w, 0.75], [-w + 0.4, 0.92], [-CURB_W, 1]], curbY); return; }
    const cols = WALK_COLS(w); if (!wallAO) { cols[0][1] = 1; cols[1][1] = 1; }
    flatStrip(B('sidewalk', G), linePts(f, alongSamples(f, a0, a1)), cols, curbY);
  }
  function curbArc(cx, cz, r, a0, a1, out) {
    const pts = arcPts(cx, cz, r, a0, a1, out, 0.4);
    curbStrip(B('curb', G), pts);
    flatStrip(B('gutter', GD(2)), pts, GUTTER_COLS, () => Y_GUTTER);
    return pts;
  }
  // fan grid from P to a boundary polyline (sidewalk corner pieces)
  function fanFill(b, P, bnd, aoP = 0.72, simple = false) {
    const ts = simple ? [0, 1] : [0, 0.4, 0.7, 0.85, 0.95, 1];
    const rows = bnd.map(([bx, bz]) => ts.map(t => {
      const x = P[0] + (bx - P[0]) * t, z = P[1] + (bz - P[1]) * t;
      return b.vert(x, curbY(x, z), z, 0, 1, 0, x, z, t < 0.01 ? aoP : t < 0.5 ? 0.93 : 1);
    }));
    for (let i = 0; i + 1 < rows.length; i++) for (let j = 0; j + 1 < ts.length; j++) b.quad(rows[i][j], rows[i + 1][j], rows[i + 1][j + 1], rows[i][j + 1]);
  }
  function flatPoly(b, pts, y, aoFn) { // simple polygon (earcut) at height y, world UVs
    const v2 = pts.map(([x, z]) => new THREE.Vector2(x, z));
    const tris = THREE.ShapeUtils.triangulateShape(v2, []);
    const base = pts.map(([x, z]) => b.vert(x, typeof y === 'function' ? y(x, z) : y, z, 0, 1, 0, x, z, aoFn ? aoFn(x, z) : 1));
    for (const [i, j, k] of tris) b.tri(base[i], base[j], base[k]);
  }
  function rectXZ(b, x0, x1, z0, z1, y, ao = 1) {
    const a = b.vert(x0, y, z0, 0, 1, 0, x0, z0, ao), c = b.vert(x1, y, z0, 0, 1, 0, x1, z0, ao);
    const d = b.vert(x1, y, z1, 0, 1, 0, x1, z1, ao), e = b.vert(x0, y, z1, 0, 1, 0, x0, z1, ao);
    b.quad(a, c, d, e);
  }
  // oriented flat quad: centre, along unit (tx,tz), half-length, half-width; uv 0–1 (decals) or metres
  function oquad(b, cx, cz, tx, tz, hl, hw, y, unit = false, ao = 1) {
    const nx = -tz, nz = tx; const v = [];
    for (const [s, t] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const x = cx + tx * hl * s + nx * hw * t, z = cz + tz * hl * s + nz * hw * t;
      v.push(b.vert(x, y, z, 0, 1, 0, unit ? (s + 1) / 2 : x, unit ? (t + 1) / 2 : z, ao));
    }
    b.quad(v[0], v[1], v[2], v[3]);
  }
  // smooth 1-D / 2-D value noise in [-1, 1] (deterministic; shapes edges, puddles and patches)
  const hash1 = n => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return (x - Math.floor(x)) * 2 - 1; };
  const sm = t => t * t * (3 - 2 * t);
  const noise1 = x => { const i = Math.floor(x), f = x - i; return hash1(i) + (hash1(i + 1) - hash1(i)) * sm(f); };
  const noise2 = (x, z) => {
    const i = Math.floor(x), j = Math.floor(z), fx = sm(x - i), fz = sm(z - j);
    const h = (a, b) => hash1(a * 57.3 + b * 113.9);
    return (h(i, j) * (1 - fx) + h(i + 1, j) * fx) * (1 - fz) + (h(i, j + 1) * (1 - fx) + h(i + 1, j + 1) * fx) * fz;
  };
  /** irregular closed outline around (cx, cz): n points, radii ra × rb, noise amount jit, rotation ang */
  function noisyRing(cx, cz, ra, rb, n, jit, ang, seed) {
    const ca = Math.cos(ang), sa = Math.sin(ang), out = [];
    for (let i = 0; i < n; i++) {
      const a = i / n * Math.PI * 2, k = 1 + jit * (0.65 * noise1(seed + a * 1.3) + 0.35 * noise1(seed * 1.7 + a * 3.1));
      const x = Math.cos(a) * ra * k, z = Math.sin(a) * rb * k;
      out.push([cx + x * ca - z * sa, cz + x * sa + z * ca]);
    }
    return out;
  }
  function fan(b, pts, y, aoC = 1, aoE = 1) { // centre fan over a star-shaped outline
    const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length, cz = pts.reduce((a, p) => a + p[1], 0) / pts.length;
    const c = b.vert(cx, y, cz, 0, 1, 0, cx, cz, aoC);
    const ring = pts.map(([x, z]) => b.vert(x, y, z, 0, 1, 0, x, z, aoE));
    for (let i = 0; i < ring.length; i++) b.tri(c, ring[i], ring[(i + 1) % ring.length]);
  }
  /** half-width of a park path at position t along it, on side ±1: trodden, irregular edge */
  const pathEdge = (p, t, side) => p.width / 2 + 0.09 * noise1(t * 0.55 + side * 17 + p.width * 5) + 0.05 * noise1(t * 2.1 + side * 5) + 0.04;
  function blob(b, cx, cz, r, y, n = 12, jit = 0.35, aoC = 1, aoE = 1) { // irregular disc
    const c = b.vert(cx, y, cz, 0, 1, 0, cx, cz, aoC);
    const ring = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2, rr = r * (1 - jit / 2 + jit * rng.next());
      const x = cx + Math.cos(a) * rr, z = cz + Math.sin(a) * rr * (0.6 + 0.4 * ((i * 7) % 3) / 2);
      ring.push(b.vert(x, y, z, 0, 1, 0, x, z, aoE));
    }
    for (let i = 0; i < n; i++) b.tri(c, ring[i], ring[(i + 1) % n]);
  }

  // =====================================================================================
  // 1. Street grid: near streets from layout, plus one more ring of the same grid beyond.
  // =====================================================================================
  const near = streets.map(s => ({ ...s, near: true }));
  const far = streets.map(s => ({ id: s.id + '-far', axis: s.axis, at: 3 * s.at, oneWay: false, near: false }));
  const all = [...near, ...far];
  const XS = all.filter(s => s.axis === 'z').sort((a, b) => a.at - b.at); // fixed x
  const ZS = all.filter(s => s.axis === 'x').sort((a, b) => a.at - b.at); // fixed z
  const isNearX = x => near.some(s => s.axis === 'z' && s.at === x), isNearZ = z => near.some(s => s.axis === 'x' && s.at === z);
  const signalled = (x, z) => L.signals.some(s => s.x === x && s.z === z);

  // ---- SP / stub geometry (needed early for curb breaks) ----
  const S = SP.straightHalf, RIN = SP.innerCurb, ROUT = SP.outerCurb, RP = SP.property, LAWN = SP.lawn;
  const SHW = SP.stub.roadHalf, SWW = SP.stub.walkHalf, RF = SP.outerWalk; // stub fillet radius = outer walk width
  const ZC = SHW + RF;                                                       // fillet centre z (= stub walk edge)
  const stubCurbX = Math.abs(streetsById('second').at) - HW;                  // outer-street curb line x
  function streetsById(id) { return L.streetById[id]; }
  const wedgeEdge = Math.max(...L.lots.filter(l => l.street === 'southpark').map(l => l.x1));

  // ---- driveways and painted curbs: positions from layout (L.curbs), shared with parking ----
  const driveways = [];
  const curbFrame = (s, side) => frame(s.axis === 'z' ? 'z' : 'x', s.at + side * HW, -side);
  for (const d of L.curbs.driveways) {
    const s = L.streetById[d.street]; if (!s) continue;
    const f = curbFrame(s, d.side), [px, pz] = f.pt(d.along, 0);
    const dx = s.axis === 'z' ? d.side : 0, dz = s.axis === 'z' ? 0 : d.side;
    dips.push({ px, pz, tx: s.axis === 'z' ? 0 : 1, tz: s.axis === 'z' ? 1 : 0, dx, dz, half: d.width / 2, flare: 0.7, run: 1.0, depth: 0.125 });
    addDense(f.id, d.along - d.width / 2 - 1, d.along + d.width / 2 + 1);
    driveways.push({ lot: d.lot, street: d.street, x: px, z: pz, along: d.along, width: d.width, side: d.side });
  }
  const ZONE_PAINT = { red: 'paintRed', yellow: 'paintYellow', green: 'paintGreen' };
  for (const z of L.curbs.zones) {
    const s = L.streetById[z.street]; if (!s) continue;
    addPaint(curbFrame(s, z.side).id, z.a0, z.a1, ZONE_PAINT[z.kind]);
  }
  // check: parked cars (layout.parking) across a driveway or a no-parking curb (green is legal); expect none
  const curbConflicts = [];
  for (const p of L.parking) {
    const s = L.streetById[p.street]; if (!s) continue;
    const side = Math.sign((s.axis === 'z' ? p.x : p.z) - s.at), along = s.axis === 'z' ? p.z : p.x;
    const fid = frame(s.axis === 'z' ? 'z' : 'x', s.at + side * HW, -side).id;
    for (const d of driveways) if (d.street === s.id && d.side === side && Math.abs(d.along - along) < d.width / 2 + 2.2) curbConflicts.push({ kind: 'driveway', lot: d.lot, x: p.x, z: p.z });
    for (const z of linePaint.get(fid) || []) if (z.name !== 'paintGreen' && along > z.a0 - 2.2 && along < z.a1 + 2.2) curbConflicts.push({ kind: z.name === 'paintRed' ? 'red curb' : 'loading zone', x: p.x, z: p.z });
  }

  // ---- road surfaces ----
  const asph = B('asphalt', G);
  const asphW = B('asphaltWorn', G);
  // wet low spots (layer 7): irregular patches of the library's wetAsphalt (darker, glossy, standing water)
  // where the crowned road drains: along the gutters by the drains, at curb-ramp dips, in parking-lot sags
  const wetRng = ctx.rng('roads-wet');
  // damp low spots (layer 7): soft-edged darkening (contactAO material, radial falloff) shaped by noise;
  // the glossy standing water itself is the puddle mesh. (Opaque wetAsphalt polygons read as pale-blue paint.)
  function wetPatch(cx, cz, tx, tz, hl, hw) {
    if (NO_WATER || NO_DECALS) return;
    const ring = noisyRing(cx, cz, hl * 1.15, hw * 1.15, 14, 0.25, Math.atan2(tz, tx), cx * 0.3 + cz * 0.7);
    const y = L.groundHeight(cx, cz) + 0.005, k = 0.4 + 0.15 * wetRng.next();
    const c = contactB.vert(cx, y, cz, 0, 1, 0, 0.5, 0.5, k);
    const rim = ring.map(([x, z]) => contactB.vert(x, y, z, 0, 1, 0, 0.5, 1, k));
    for (let i = 0; i < rim.length; i++) contactB.tri(c, rim[i], rim[(i + 1) % rim.length]);
  }
  // wheel-track polish bands (library asphaltTracks): one material per street axis, both near streets of an
  // axis in it (lanes are offsets from at = 0), so it costs two draws in all
  function trackB(s) {
    if (!s.near || !tex.asphaltTracks) return asph;
    const lanes = near.filter(n => n.axis === s.axis).flatMap(n => [-1.5, -0.5, 0.5, 1.5].map(k => n.at + k * LANE));
    return B('asphaltTracks', { ao: true, tracks: { axis: s.axis === 'z' ? 'z' : 'x', at: 0, lanes, trackHalf: 0.8 } });
  }
  // tracks stop at the crosswalks (the junction boxes, stubs and the oval keep plain asphalt, where traffic
  // turns) and across the South Park stub mouths on 2nd / 3rd
  const TRACK_END = 3.6; // crosswalk depth from the junction box edge
  function roadStrip(s, a0, a1) {
    const cuts = [];
    if (s.near && tex.asphaltTracks) {
      if (a0 > -WORLD_EDGE) cuts.push([a0, a0 + TRACK_END]);
      if (a1 < WORLD_EDGE) cuts.push([a1 - TRACK_END, a1]);
      if (s.axis === 'z') cuts.push([-SWW - 1, SWW + 1]);
    }
    // pieces: [from, to, plain?]
    const bounds = new Set([a0, a1]);
    for (const [c0, c1] of cuts) { if (c0 > a0 && c0 < a1) bounds.add(c0); if (c1 > a0 && c1 < a1) bounds.add(c1); }
    const bs = [...bounds].sort((p, q) => p - q);
    for (let i = 0; i + 1 < bs.length; i++) {
      const p0 = bs[i], p1 = bs[i + 1], mid = (p0 + p1) / 2;
      const plain = cuts.some(([c0, c1]) => mid > c0 && mid < c1);
      roadPiece(s, p0, p1, plain ? asph : trackB(s));
    }
  }
  function roadPiece(s, a0, a1, b) {
    const f = s.axis === 'z' ? frame('z', s.at, 1) : frame('x', s.at, 1);
    const n = Math.ceil((a1 - a0) / 40), as = [];
    for (let i = 0; i <= n; i++) as.push(a0 + (a1 - a0) * i / n);
    flatStrip(b, linePts(f, as), [[-HW, 0.85], [-HW + 0.6, 0.96], [-HW + 2.4, 1], [0, 1], [HW - 2.4, 1], [HW - 0.6, 0.96], [HW, 0.85]], () => H.road);
  }
  function crossings(s) { return (s.axis === 'z' ? ZS : XS).map(c => c.at); }
  for (const s of all) {
    const cs = crossings(s);
    let a = -WORLD_EDGE;
    for (const c of cs) { roadStrip(s, a, c - HW); a = c + HW; }
    roadStrip(s, a, WORLD_EDGE);
  }
  for (const sx of XS) for (const sz of ZS) {
    const nearBox = sx.near && sz.near;
    rectXZ(asph, sx.at - HW, sx.at + HW, sz.at - HW, sz.at + HW, H.road); void nearBox; void asphW;
  }

  // ---- cells between streets: sidewalks, curbs, corners, lot ground ----
  const xIv = [], zIv = [];
  for (let i = 0; i <= XS.length; i++) xIv.push([i ? XS[i - 1].at + HW : -WORLD_EDGE, i < XS.length ? XS[i].at - HW : WORLD_EDGE, i > 0, i < XS.length]);
  for (let i = 0; i <= ZS.length; i++) zIv.push([i ? ZS[i - 1].at + HW : -WORLD_EDGE, i < ZS.length ? ZS[i].at - HW : WORLD_EDGE, i > 0, i < ZS.length]);

  const corners = [];
  function cornerPiece(cx, cz, dx, dz, wx, wz, r, ramp) {
    const C = [cx + dx * r, cz + dz * r], P = [cx + dx * wx, cz + dz * wz];
    const a0 = Math.atan2(-dz, 0); let a1 = Math.atan2(0, -dx);
    let da = a1 - a0; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI; a1 = a0 + da;
    const am = (a0 + a1) / 2;
    if (ramp) {
      const ux = Math.cos(am), uz = Math.sin(am);
      dips.push({ px: C[0] + r * ux, pz: C[1] + r * uz, tx: -uz, tz: ux, dx: -ux, dz: -uz, half: 0.75, flare: 0.6, run: 1.35, depth: 0.135 });
    }
    corners.push({ cx, cz, dx, dz, wx, wz, r, C, P, a0, a1, am, ramp });
  }
  const centralCell = (xa, xb, za, zb) => xa < 0 && xb > 0 && za < 0 && zb > 0;
  const cells = [];
  for (const [xa, xb, wS, eS] of xIv) for (const [za, zb, nS, sS] of zIv) {
    const cell = { xa, xb, za, zb, wS, eS, nS, sS, central: centralCell(xa, xb, za, zb) };
    cells.push(cell);
    const nearCorner = (x, z) => isNearX(x) && isNearZ(z) && signalled(x, z);
    const nearC = (x, z) => Math.abs(x) < L.STREET_EXTENT && Math.abs(z) < L.STREET_EXTENT;
    if (wS && nS) cornerPiece(xa, za, 1, 1, SWALK, SWALK, CR, nearC(xa, za));
    if (eS && nS) cornerPiece(xb, za, -1, 1, SWALK, SWALK, CR, nearC(xb, za));
    if (wS && sS) cornerPiece(xa, zb, 1, -1, SWALK, SWALK, CR, nearC(xa, zb));
    if (eS && sS) cornerPiece(xb, zb, -1, -1, SWALK, SWALK, CR, nearC(xb, zb));
    void nearCorner;
  }
  // stub corners on the outer streets (T junctions)
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) cornerPiece(sx * stubCurbX, sz * SHW, -sx, sz, SWALK, SWW - SHW, CR, true);

  // build cells (after all dips are known)
  for (const c of cells) {
    const { xa, xb, za, zb, wS, eS, nS, sS } = c;
    const edges = [];
    if (nS) edges.push({ f: frame('x', za, -1), a0: xa, a1: xb, r0: wS, r1: eS });
    if (sS) edges.push({ f: frame('x', zb, 1), a0: xa, a1: xb, r0: wS, r1: eS });
    if (wS) edges.push({ f: frame('z', xa, -1), a0: za, a1: zb, r0: nS, r1: sS, stub: c.central });
    if (eS) edges.push({ f: frame('z', xb, 1), a0: za, a1: zb, r0: nS, r1: sS, stub: c.central });
    for (const e of edges) {
      const ca0 = e.a0 + (e.r0 ? CR : 0), ca1 = e.a1 - (e.r1 ? CR : 0);
      const ba0 = e.a0 + (e.r0 ? SWALK : 0), ba1 = e.a1 - (e.r1 ? SWALK : 0);
      if (e.stub) {
        curbLine(e.f, ca0, -(SHW + CR)); curbLine(e.f, SHW + CR, ca1);
        walkBand(e.f, ba0, -SWW, SWALK); walkBand(e.f, SWW, ba1, SWALK);
      } else { curbLine(e.f, ca0, ca1); walkBand(e.f, ba0, ba1, SWALK); }
    }
    if (!c.central) { // lot ground behind the property line (context lots stand on it)
      const x0 = xa + (wS ? SWALK : 0), x1 = xb - (eS ? SWALK : 0), z0 = za + (nS ? SWALK : 0), z1 = zb - (sS ? SWALK : 0);
      const lot = B('lotPaving', G);
      const step = 60;
      for (let x = x0; x < x1 - 0.01; x += step) for (let z = z0; z < z1 - 0.01; z += step) rectXZ(lot, x, Math.min(x + step, x1), z, Math.min(z + step, z1), H.lot - 0.02, 0.9);
    }
  }
  for (const k of corners) {
    const { cx, cz, dx, dz, r, C, P, a0, a1 } = k;
    const inner = arcPts(C[0], C[1], r - CURB_W, a0, a1, true, k.ramp ? 0.35 : 0.8).map(p => [p.x, p.z]);
    const bnd = [[P[0], cz + dz * CURB_W], ...inner, [cx + dx * CURB_W, P[1]]];
    fanFill(B('sidewalk', G), P, bnd, 0.72, !k.ramp);
    const pts = curbArc(C[0], C[1], r, a0, a1, true);
    const road = asph; const o = road.vert(cx, H.road, cz, 0, 1, 0, cx, cz);
    const ring = pts.map(p => road.vert(p.x, H.road, p.z, 0, 1, 0, p.x, p.z));
    for (let i = 0; i + 1 < ring.length; i++) road.tri(o, ring[i], ring[i + 1]);
  }

  // =====================================================================================
  // 2. South Park loop, stubs, gap lots, lots
  // =====================================================================================
  function stadPt(r, u) {
    const k = ((Math.floor(u) % 4) + 4) % 4, f = u - Math.floor(u);
    if (k === 0) return [-S + 2 * S * f, -r, 0, -1];
    if (k === 1) { const a = Math.PI * f; return [S + r * Math.sin(a), -r * Math.cos(a), Math.sin(a), -Math.cos(a)]; }
    if (k === 2) return [S - 2 * S * f, r, 0, 1];
    const a = Math.PI * f; return [-S - r * Math.sin(a), r * Math.cos(a), -Math.sin(a), Math.cos(a)];
  }
  function stadUs(u0, u1, nStraight = 6, nCap = 28) {
    const us = [u0];
    let u = u0;
    while (u < u1 - 1e-9) {
      const k = ((Math.floor(u + 1e-9) % 4) + 4) % 4;
      const step = 1 / (k % 2 === 0 ? nStraight : nCap);
      u = Math.min(u1, (Math.floor(u / step + 1e-6) + 1) * step);
      us.push(u);
    }
    return us;
  }
  function stadPath(r, u0, u1, dirOut = true) { // normals point outward (dirOut) or inward
    const us = stadUs(u0, u1); let a = 0, prev = null;
    return us.map(u => {
      const [x, z, nx, nz] = stadPt(r, u);
      if (prev) a += Math.hypot(x - prev[0], z - prev[1]);
      prev = [x, z];
      return { x, z, nx: dirOut ? nx : -nx, nz: dirOut ? nz : -nz, a, u };
    });
  }
  const A1 = Math.acos(ZC / RP) / Math.PI;      // stub opening on the caps, as a fraction of the cap
  const OUT_PIECES = [[3 + (1 - A1), 5 + A1], [1 + (1 - A1), 3 + A1]];
  // inner curb (park side): full ring, road outside
  {
    const pts = stadPath(RIN, 0, 4, true);
    curbStrip(B('curb', G), pts);
    flatStrip(B('gutter', GD(2)), pts, GUTTER_COLS, () => Y_GUTTER);
    flatStrip(B('sidewalk', G), pts, [[-(RIN - LAWN), 0.85], [-(RIN - LAWN) + 0.3, 0.95], [-1.2, 1], [-CURB_W, 1]], curbY);
    // mow strip at the lawn edge
    const ms = stadPath(LAWN, 0, 4, true);
    const b = B('curb', G);
    const rows = ms.map(p => [[-0.15, H.lawn + 0.01, 0, 1], [0, H.lawn + 0.01, 0.5, 0.85], [0.01, H.sidewalk, 1, 0]].map(([o, y, nn, ny]) =>
      b.vert(p.x + p.nx * o, y, p.z + p.nz * o, p.nx * nn, ny, p.nz * nn, p.a, o + y)));
    for (let i = 0; i + 1 < rows.length; i++) for (let j = 0; j < 2; j++) b.quad(rows[i][j], rows[i + 1][j], rows[i + 1][j + 1], rows[i][j + 1]);
    // the loop road
    const rp = stadPath((RIN + ROUT) / 2, 0, 4, true), hr = (ROUT - RIN) / 2;
    flatStrip(asph, rp, [[-hr, 0.85], [-hr + 0.6, 0.96], [0, 1], [hr - 0.6, 0.96], [hr, 0.85]], () => H.road);
  }
  for (const [u0, u1] of OUT_PIECES) {
    const pts = stadPath(ROUT, u0, u1, false); // road inward
    curbStrip(B('curb', G), pts);
    flatStrip(B('gutter', GD(2)), pts, GUTTER_COLS, () => Y_GUTTER);
    flatStrip(B('sidewalk', G), pts, [[-(RP - ROUT), 0.72], [-(RP - ROUT) + 0.35, 0.92], [-1.2, 1], [-CURB_W, 1]], curbY);
  }
  const stubInfo = [];
  for (const sx of [-1, 1]) {
    const capX = sx * S;
    // stub road from the cap's outer curb to the outer-street curb
    const poly = [];
    for (let i = 0; i <= 8; i++) { const z = -SHW + 2 * SHW * i / 8; poly.push([capX + sx * Math.sqrt(ROUT * ROUT - z * z), z]); }
    poly.push([sx * stubCurbX, SHW], [sx * stubCurbX, -SHW]);
    flatPoly(asph, poly, H.road);
    // A9: a skirt under the outer street's road edge closes the T-junction crack at the stub mouth
    rectXZ(asph, Math.min(sx * (stubCurbX - 0.6), sx * (stubCurbX + 1.2)), Math.max(sx * (stubCurbX - 0.6), sx * (stubCurbX + 1.2)), -SWW, SWW, H.road - 0.003);
    for (const sz of [-1, 1]) {
      const Fc = [capX + sx * Math.sqrt(RP * RP - ZC * ZC), sz * ZC];
      const T1 = [capX + (Fc[0] - capX) * ROUT / RP, Fc[1] * ROUT / RP];
      const aT = Math.atan2(T1[1] - Fc[1], T1[0] - Fc[0]); let aS = Math.atan2(-sz, 0);
      let da = aS - aT; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI; aS = aT + da;
      const arc = curbArc(Fc[0], Fc[1], RF, aT, aS, true);
      // sidewalk fan (sector around Fc)
      const inner = arcPts(Fc[0], Fc[1], RF - CURB_W, aT, aS, true, 0.35).map(p => [p.x, p.z]);
      fanFill(B('sidewalk', G), Fc, inner, 0.8);
      // road patch between the cap circle, the stub curb and the fillet
      const Q = [capX + sx * Math.sqrt(ROUT * ROUT - SHW * SHW), sz * SHW];
      const patch = [Q, ...arc.slice().reverse().map(p => [p.x, p.z])];
      const angT = Math.atan2(T1[1], T1[0] - capX), angQ = Math.atan2(Q[1], Q[0] - capX);
      for (let i = 1; i < 6; i++) { const a = angT + (angQ - angT) * i / 6; patch.push([capX + ROUT * Math.cos(a), ROUT * Math.sin(a)]); }
      flatPoly(asph, patch, H.road);
      // stub curb + walk
      const f = frame('x', sz * SHW, -sz);
      const xa = Math.min(Fc[0], sx * (stubCurbX - CR)), xb = Math.max(Fc[0], sx * (stubCurbX - CR));
      curbLine(f, xa, xb);
      const wa = Math.min(Fc[0], sx * BLOCK.x), wb = Math.max(Fc[0], sx * BLOCK.x);
      walkBand(f, wa, wb, SWW - SHW, false);
      // gap lot ground by the cap
      const gp = [[capX, sz * RP], [sx * wedgeEdge, sz * RP], [sx * wedgeEdge, Fc[1]]];
      const aF = Math.atan2(Fc[1], Fc[0] - capX), aE = Math.atan2(sz * RP, 0);
      for (let i = 0; i <= 14; i++) { const a = aF + (aE - aF) * i / 14; gp.push([capX + RP * Math.cos(a), RP * Math.sin(a)]); }
      gp.pop();
      flatPoly(B('lotPaving', G), gp, H.lot, (x, z) => (Math.abs(x) > wedgeEdge - 0.8 || Math.abs(Math.abs(z) - RP) < 0.8 ? 0.75 : 1));
      stubInfo.push({ sx, sz, Fc, gap: gp });
    }
  }
  // central-block lots: parking lots get real paving, built lots a base under the buildings
  const parkingLots = L.lots.filter(l => !l.context && l.arch === 'parking');
  for (const l of L.lots) {
    if (l.context) continue;
    if (l.arch === 'parking') rectXZ(B('lotPaving', G), l.x0, l.x1, l.z0, l.z1, H.lot);
    else rectXZ(B('lotPaving', G), l.x0, l.x1, l.z0, l.z1, H.lot - 0.02, 0.8);
  }
  // far ground under the fog
  rectXZ(B('lotPaving', { ...G, nochunk: 1 }), -FAR_EXTENT, FAR_EXTENT, -FAR_EXTENT, FAR_EXTENT, -0.3);

  // =====================================================================================
  // 3. Markings
  // =====================================================================================
  const mW = B('markWhite', GD(4)), mX = B('crosswalk', GD(4));
  // yellow paint = the white thermoplastic tinted by vertex colour (same texture, one draw call fewer)
  const YELLOW = [0.9, 0.55, 0.07];
  const mY = { vert: (x, y, z, nx, ny, nz, u, w) => mW.vert(x, y, z, nx, ny, nz, u, w, YELLOW), quad: (...a) => mW.quad(...a), tri: (...a) => mW.tri(...a) };
  function streetFrame(s) { return s.axis === 'z' ? frame('z', s.at, 1) : frame('x', s.at, 1); }
  function mark(b, f, a0, a1, o0, o1) { // rectangle in street (along, lateral) coords
    if (a1 - a0 < 0.01) return;
    const n = Math.ceil((a1 - a0) / 40);
    for (let i = 0; i < n; i++) {
      const s0 = a0 + (a1 - a0) * i / n, s1 = a0 + (a1 - a0) * (i + 1) / n;
      const v = [[s0, o0], [s1, o0], [s1, o1], [s0, o1]].map(([a, o]) => { const [x, z] = f.pt(a, o); return b.vert(x, Y_MARK, z, 0, 1, 0, x, z); });
      b.quad(v[0], v[1], v[2], v[3]);
    }
  }
  /** trench strip with patch UVs: v 0–1 across; u 0 at the cut ends and 0.5 along the body, so the library's
   *  seal band runs along both long edges and across the ends at a constant width. lateral = across the street */
  function trench(b, f, a0, a1, o0, o1, y, ao, lateral = false) {
    const L0 = lateral ? o1 - o0 : a1 - a0, end = Math.min(0.5, L0 / 3), n = Math.max(1, Math.ceil(L0 / 2));
    const ts = [0, end]; for (let i = 1; i < n; i++) ts.push(end + (L0 - 2 * end) * i / n); ts.push(L0 - end, L0);
    let prev = null;
    for (const t of ts) {
      const u = t < 0.01 || t > L0 - 0.01 ? 0 : 0.5;
      const row = [0, 1].map(w => {
        const j = 0.035 * noise1(t * 0.9 + w * 31 + a0 + o0) * (w ? 1 : -1); // saw-cut edges wander a few cm
        const [x, z] = lateral ? f.pt(a0 + (a1 - a0) * w + j, o0 + t) : f.pt(a0 + t, o0 + (o1 - o0) * w + j);
        return b.vert(x, y, z, 0, 1, 0, u, w, ao);
      });
      if (prev) b.quad(prev[0], row[0], row[1], prev[1]);
      prev = row;
    }
  }
  function markT(b, f, a0, a1, o0, o1, y, ao) { // mark() at height y with a tone
    const n = Math.ceil((a1 - a0) / 40);
    for (let i = 0; i < n; i++) {
      const s0 = a0 + (a1 - a0) * i / n, s1 = a0 + (a1 - a0) * (i + 1) / n;
      const v = [[s0, o0], [s1, o0], [s1, o1], [s0, o1]].map(([a, o]) => { const [x, z] = f.pt(a, o); return b.vert(x, y, z, 0, 1, 0, x, z, ao); });
      b.quad(v[0], v[1], v[2], v[3]);
    }
  }
  const dashed = (b, f, a0, a1, o, ph = 0) => { for (let a = a0 + ph; a < a1 - 0.5; a += DASH + GAP) mark(b, f, a, Math.min(a + DASH, a1), o - LINE_W / 2, o + LINE_W / 2); };
  const solid = (b, f, a0, a1, o) => mark(b, f, a0, a1, o - LINE_W / 2, o + LINE_W / 2);
  const rightSign = (s, t) => (s.axis === 'z' ? -t : t); // lateral side of travel t (+1/−1 along the axis)
  for (const s of all) {
    const f = streetFrame(s), cs = crossings(s);
    const segs = []; let a = -WORLD_EDGE, prevC = null;
    for (const c of cs) { segs.push([a, c - HW, prevC, c]); a = c + HW; prevC = c; }
    segs.push([a, WORLD_EDGE, prevC, null]);
    for (const [a0, a1, c0, c1] of segs) {
      const sig0 = c0 !== null && (s.axis === 'z' ? signalled(s.at, c0) : signalled(c0, s.at));
      const sig1 = c1 !== null && (s.axis === 'z' ? signalled(s.at, c1) : signalled(c1, s.at));
      const m0 = c0 === null ? 0 : sig0 ? 5.2 : 4, m1 = c1 === null ? 0 : sig1 ? 5.2 : 4;
      const b0 = a0 + m0, b1 = a1 - m1;
      if (b1 <= b0) continue;
      if (s.oneWay) {
        const rs = rightSign(s, s.flow);
        dashed(mW, f, b0, b1, 0); dashed(mW, f, b0, b1, LANE); dashed(mW, f, b0, b1, -LANE);
        solid(mW, f, b0, b1, rs * 2 * LANE); solid(mY, f, b0, b1, -rs * 2 * LANE);
      } else {
        mark(mY, f, b0, b1, -0.18, -0.08); mark(mY, f, b0, b1, 0.08, 0.18);
        if (s.near || true) { dashed(mW, f, b0, b1, LANE); dashed(mW, f, b0, b1, -LANE); }
        solid(mW, f, b0, b1, 2 * LANE); solid(mW, f, b0, b1, -2 * LANE);
      }
      // crosswalks and stop bars at both ends
      for (const [end, sig, dir] of [[a0, sig0, 1], [a1, sig1, -1]]) {
        if ((dir > 0 ? c0 : c1) === null) continue;
        const d = (x0, x1) => dir > 0 ? [end + x0, end + x1] : [end - x1, end - x0];
        if (sig) {
          let [p0, p1] = d(0.4, 0.7); mark(mX, f, p0, p1, -HW + 0.5, HW - 0.5);
          [p0, p1] = d(3.1, 3.4); mark(mX, f, p0, p1, -HW + 0.5, HW - 0.5);
          for (let o = -HW + 0.9; o < HW - 0.8; o += 1.25) { [p0, p1] = d(0.7, 3.1); mark(mW, f, p0, p1, o, o + 0.6); }
          // approaching traffic on this end travels toward the intersection: t = −dir
          const t = -dir;
          if (!s.oneWay || s.flow === t) {
            const rs = rightSign(s, t);
            const [o0, o1] = s.oneWay ? [-2 * LANE, 2 * LANE] : rs > 0 ? [0.25, 2 * LANE] : [-2 * LANE, -0.25];
            [p0, p1] = d(L.MARKINGS.signalBarFromBox - BAR_W, L.MARKINGS.signalBarFromBox); mark(mW, f, p0, p1, o0, o1);
          }
        } else {
          let [p0, p1] = d(0.5, 0.8); mark(mW, f, p0, p1, -HW + 0.5, HW - 0.5);
          [p0, p1] = d(3.2, 3.5); mark(mW, f, p0, p1, -HW + 0.5, HW - 0.5);
        }
      }
    }
  }
  // parking "T" ticks at layout parking slot boundaries
  {
    const seen = new Set();
    for (const p of L.parking) {
      const s = L.streetById[p.street];
      if (!s) continue;
      const along = s.axis === 'z' ? p.z : p.x, lat = (s.axis === 'z' ? p.x : p.z) - s.at, side = Math.sign(lat);
      const f = streetFrame(s);
      for (const e of [along - 3.2, along + 3.2]) {
        const key = s.id + side + e.toFixed(1);
        if (seen.has(key)) continue; seen.add(key);
        mark(mW, f, e - LINE_W / 2, e + LINE_W / 2, side > 0 ? 2 * LANE : -(2 * LANE + 1.7), side > 0 ? 2 * LANE + 1.7 : -2 * LANE);
      }
    }
    // South Park slots: ticks across the parking lane
    for (const p of L.parking) {
      if (p.street !== 'southpark') continue;
      const tx = Math.sin(p.heading), tz = Math.cos(p.heading);
      for (const sgn of [-1, 1]) oquad(mW, p.x + tx * 3.1 * sgn, p.z + tz * 3.1 * sgn, -tz, tx, 0.85, LINE_W / 2, Y_MARK);
    }
  }
  // South Park St: dashed yellow centre, parking edge lines
  {
    const cl = stadPath((RIN + ROUT) / 2, 0, 4, true);
    let acc = 0;
    for (let i = 0; i + 1 < cl.length; i++) {
      const p = cl[i], q2 = cl[i + 1], len = Math.hypot(q2.x - p.x, q2.z - p.z);
      const tx = (q2.x - p.x) / len, tz = (q2.z - p.z) / len;
      for (let s = 0; s < len; s += 0.5) {
        if (((acc + s) % 8) < 3) oquad(mY, p.x + tx * (s + 0.25), p.z + tz * (s + 0.25), tx, tz, 0.26, LINE_W / 2, Y_MARK);
      }
      acc += len;
    }
    const edgeRing = (r, pieces) => {
      for (const [u0, u1] of pieces) {
        const pts = stadPath(r, u0, u1, true);
        flatStrip(mW, pts, [[-LINE_W / 2, 1], [LINE_W / 2, 1]], () => Y_MARK);
      }
    };
    edgeRing(RIN + SP.parking, [[0, 4]]);
    edgeRing(ROUT - SP.parking, OUT_PIECES);
    // stubs: centre line, two-line crosswalk on the outer-street sidewalk line, stop bar
    for (const sx of [-1, 1]) {
      const fx = frame('x', 0, 1);
      const capEnd = S + Math.sqrt(RP * RP - ZC * ZC), cw0 = BLOCK.x + 0.2, cw1 = stubCurbX - 0.2;
      const xs = [capEnd, BLOCK.x - L.MARKINGS.stubBarInset - 0.15].map(v => sx * v).sort((a, b) => a - b);
      mark(mY, fx, xs[0], xs[1], -0.18, -0.08); mark(mY, fx, xs[0], xs[1], 0.08, 0.18);
      for (const xc of [cw0, cw1 - 0.3]) { const a = sx * xc, b2 = sx * (xc + 0.3); mark(mW, fx, Math.min(a, b2), Math.max(a, b2), -SHW + 0.4, SHW - 0.4); }
      // traffic heading out toward the outer street keeps right: +X travel → +Z side
      const t = sx, rs = t; // rightSign for x-axis travel
      const sb = [sx * (BLOCK.x - L.MARKINGS.stubBarInset), sx * (BLOCK.x - L.MARKINGS.stubBarInset + BAR_W)].sort((a, b) => a - b);
      mark(mW, fx, sb[0], sb[1], rs > 0 ? 0.25 : -SHW + 0.4, rs > 0 ? SHW - 0.4 : -0.25);
    }
  }

  // =====================================================================================
  // 4. Wear: patches, tar snakes, manholes, storm drains, water
  // =====================================================================================
  const patchB = B('asphaltPatch', G), patchLB = B(tex.mat.asphaltPatchLight ? 'asphaltPatchLight' : 'asphaltWorn', G); // own polygon offset
  const steam = [], manholes = [];
  const nearStreets = near;
  const inRoad = (s, a) => !crossings(s).some(c => Math.abs(a - c) < HW + 6);
  // A2: utility cuts with irregular, saw-cut-and-broken outlines, a sealed (tar-banded) seam and mixed ages:
  // fresh = dark tar, mid = grey, old = faded close to the road. tone multiplies the library colour.
  function patchPoly(fresh, x, z, tx, tz, hl, hw, tone, y = Y_PATCH) {
    // rim points walk the unit square's perimeter (corners included) so the library's 0–1 UV tar-seal band
    // follows the whole irregular outline; positions get saw-cut-and-broken noise
    const b = fresh ? patchB : patchLB, nx = -tz, nz = tx, seed = x * 0.37 + z * 1.13, PER = q === 0 ? 4 : 7;
    const sq = [];
    for (let side = 0; side < 4; side++) for (let i = 0; i < PER; i++) {
      const t = i / PER;
      sq.push(side === 0 ? [t, 0] : side === 1 ? [1, t] : side === 2 ? [1 - t, 1] : [0, 1 - t]);
    }
    if (!fresh) tone *= 0.82; // old light patches: only a little paler than the road
    const c = b.vert(x, y, z, 0, 1, 0, 0.5, 0.5, tone);
    const rim = sq.map(([u, w], i) => {
      // broken, not ruled: low-frequency wobble plus a per-point chip of a few cm
      const k = 1 + 0.12 * noise1(seed + i * 0.6) + 0.05 * noise1(seed * 2 + i * 2.7);
      const chip = 0.05 * hash1(seed * 3.1 + i * 7.7);
      const lx = (u - 0.5) * 2 * hl * k + Math.sign(u - 0.5) * chip, lz = (w - 0.5) * 2 * hw * k + Math.sign(w - 0.5) * chip;
      const px = x + tx * lx + nx * lz, pz = z + tz * lx + nz * lz;
      return b.vert(px, y, pz, 0, 1, 0, u, w, tone * 0.97);
    });
    for (let i = 0; i < rim.length; i++) b.tri(c, rim[i], rim[(i + 1) % rim.length]);
  }
  const TONES = [0.78, 0.9, 1.0, 1.12, 1.25];
  for (const s of nearStreets) {
    const f = streetFrame(s);
    for (let a = -L.STREET_EXTENT; a < L.STREET_EXTENT; a += rng.range(12, 30)) {
      if (!inRoad(s, a)) continue;
      const o = rng.range(-HW + 1, HW - 1), w = rng.range(0.8, 3), l = rng.range(1.2, 6);
      const [x, z] = f.pt(a, o);
      const ang = rng.range(-0.08, 0.08);
      const tx = s.axis === 'x' ? Math.cos(ang) : Math.sin(ang), tz = s.axis === 'x' ? Math.sin(ang) : Math.cos(ang);
      patchPoly(rng.chance(0.4), x, z, tx, tz, l / 2, w / 2, rng.pick(TONES));
    }
    // long utility trench strips (old and lighter, or newer and dark) with sealed edges, each ending in a
    // service lateral that runs to the curb
    for (let k = 0; k < 3; k++) {
      const a0 = rng.range(-L.STREET_EXTENT, L.STREET_EXTENT - 60), a1 = a0 + rng.range(25, 60), o = rng.range(-HW + 1.5, HW - 1.5), hw = rng.range(0.4, 0.6);
      const b = k ? patchLB : patchB, tone = k ? rng.pick([0.95, 1.05, 1.15]) : 0.95;
      trench(b, f, a0, a1, o - hw, o + hw, Y_PATCH, tone);
      const side = rng.pick([-1, 1]), la = rng.chance(0.5) ? a0 : a1 - 0.8; // service lateral to the curb
      trench(b, f, la, la + 0.8, Math.min(o, side * (HW - 0.4)), Math.max(o, side * (HW - 0.4)), Y_PATCH + 0.0002, tone, true);
    }
    // (lane-centre oil drip lines now come from the library's asphaltTracks oil channel)
    // tar snakes (crack sealant) wandering across lanes
    for (let k = 0; k < [8, 14, 18][q]; k++) {
      let a = rng.range(-L.STREET_EXTENT, L.STREET_EXTENT), o = rng.range(-HW + 0.5, HW - 0.5);
      let dir = rng.range(0, Math.PI * 2);
      for (let j = 0; j < 22; j++) {
        dir += rng.range(-0.6, 0.6);
        const na = a + Math.cos(dir) * 0.9, no = Math.max(-HW + 0.3, Math.min(HW - 0.3, o + Math.sin(dir) * 0.9));
        const [x0, z0] = f.pt(a, o), [x1, z1] = f.pt(na, no);
        const len = Math.hypot(x1 - x0, z1 - z0);
        oquad(patchB, (x0 + x1) / 2, (z0 + z1) / 2, (x1 - x0) / len, (z1 - z0) / len, len / 2 + 0.03, 0.045, Y_PATCH + 0.0005, true, 0.9); // unit UV: all seal band = crack sealant
        a = na; o = no;
      }
    }
    // manholes in the lanes
    const mh = B('manhole', GD(3));
    for (let a = -L.STREET_EXTENT + 20; a < L.STREET_EXTENT; a += rng.range(28, 50)) {
      if (!inRoad(s, a)) continue;
      const o = rng.pick([-1.5, -0.5, 0.5, 1.5]) * LANE + rng.range(-0.6, 0.6);
      const [x, z] = f.pt(a, o);
      disc(mh, x, z, 0.38, Y_MARK + 0.001);
      manholes.push({ x, z });
    }
  }
  function disc(b, x, z, r, y, n = 14) {
    const c = b.vert(x, y, z, 0, 1, 0, 0.5, 0.5);
    const ring = [];
    for (let i = 0; i < n; i++) { const a = i / n * Math.PI * 2; ring.push(b.vert(x + Math.cos(a) * r, y, z + Math.sin(a) * r, 0, 1, 0, 0.5 + Math.cos(a) / 2, 0.5 + Math.sin(a) / 2)); }
    for (let i = 0; i < n; i++) b.tri(c, ring[i], ring[(i + 1) % n]);
  }
  // patches and manholes on South Park St
  {
    const mh = B('manhole', GD(3));
    for (let i = 0; i < 10; i++) {
      const p = L.stadiumPoint((RIN + ROUT) / 2 + rng.range(-2, 2), rng.next());
      patchPoly(rng.chance(0.4), p.x, p.z, Math.sin(p.heading), Math.cos(p.heading), rng.range(0.8, 3), rng.range(0.5, 1.4), rng.pick(TONES));
    }
    for (let i = 0; i < 5; i++) { const p = L.stadiumPoint((RIN + ROUT) / 2 + rng.range(-1.5, 1.5), i / 5 + 0.07); disc(mh, p.x, p.z, 0.38, Y_MARK + 0.001); manholes.push({ x: p.x, z: p.z }); }
    // two steaming manholes for finishing's particles: the one nearest the spawn on South Park St, and the
    // outer-street one nearest the block's north-west corner (seen from the Brannan / 3rd St side)
    const nearest = (px, pz, pool) => pool.reduce((b, m) => (Math.hypot(m.x - px, m.z - pz) < Math.hypot(b.x - px, b.z - pz) ? m : b));
    const spPool = manholes.filter(m => L.stadiumDist(m.x, m.z) < ROUT), outPool = manholes.filter(m => L.stadiumDist(m.x, m.z) >= ROUT);
    if (spPool.length) { const m = nearest(L.spawn.x, L.spawn.z, spPool); steam.push({ x: m.x, y: Y_MARK + 0.01, z: m.z }); }
    if (outPool.length) { const m = nearest(-BLOCK.x, -BLOCK.z, outPool); steam.push({ x: m.x, y: Y_MARK + 0.01, z: m.z }); }
  }
  const puddleB = new Bucket('puddle', {});
  function puddle(x, z, ra, rb, ang, y) {
    if (NO_WATER) return;
    // library puddle: 0–1 UV disc (its noisy soft edge), rotated per puddle so the edge noise differs; the
    // outline itself is noise-shaped in world space too
    const ring = noisyRing(x, z, ra, rb, 16, 0.28, ang, x * 0.71 + z * 0.29), rot = (x * 1.7 + z * 2.3) % 6.283;
    const uvAt = (i, r) => { const a = i / ring.length * Math.PI * 2 + rot; return [0.5 + r * Math.cos(a), 0.5 + r * Math.sin(a)]; };
    const c = puddleB.vert(x, y, z, 0, 1, 0, 0.5, 0.5, 1);
    const mid = ring.map(([px, pz], i) => { const mx = x + (px - x) * 0.55, mz = z + (pz - z) * 0.55; return puddleB.vert(mx, y, mz, 0, 1, 0, ...uvAt(i, 0.275), 1); });
    const rim = ring.map(([px, pz], i) => puddleB.vert(px, y, pz, 0, 1, 0, ...uvAt(i, 0.5), 1));
    for (let i = 0; i < ring.length; i++) { const j = (i + 1) % ring.length; puddleB.tri(c, mid[i], mid[j]); puddleB.quad(mid[i], rim[i], rim[j], mid[j]); }
  }
  const yRoadDecal0 = Y_MARK + 0.0025;
  // storm drains (gutter grate + curb inlet) and the trickle running to them
  const drains = [];
  for (const s of nearStreets) {
    for (const side of [-1, 1]) {
      const c = s.at + side * HW;
      const f = frame(s.axis === 'z' ? 'z' : 'x', c, -side); // +offset runs from the curb face into the road
      for (const cc of crossings(s).filter(cc => Math.abs(cc) < L.STREET_EXTENT)) {
        for (const dir of [-1, 1]) drains.push({ f, a: cc + dir * (HW + CR + 2.2), up: dir, side });
      }
      for (let a = -L.STREET_EXTENT + 30; a < L.STREET_EXTENT - 30; a += 70) if (inRoad(s, a) && rng.chance(0.6)) drains.push({ f, a, up: rng.chance(0.5) ? 1 : -1, side });
    }
  }
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) { // South Park St: outer and park-side curbs on the straights
    drains.push({ f: frame('x', sz * ROUT, -sz), a: sx * 0.4 * S, up: sx, side: sz, sp: true });
    drains.push({ f: frame('x', sz * RIN, sz), a: sx * 0.22 * S, up: -sx, side: sz, sp: true });
  }
  const drainB = B('stormDrain', GD(3)), inletB = B('metalDark');
  for (const d of drains) {
    if (d.ring) {
      const [x, z, nx, nz] = d.ring; // normal outward; curb at ROUT faces inward
      const tx = -nz, tz = nx;
      oquad(drainB, x - nx * 0.22, z - nz * 0.22, tx, tz, 0.5, 0.22, Y_MARK + 0.001, true);
      continue;
    }
    const [x, z] = d.f.pt(d.a, 0.22);
    const tx = d.f.nrm[1] !== 0 ? 1 : 0, tz = d.f.nrm[0] !== 0 ? 1 : 0;
    oquad(drainB, x, z, tx, tz, 0.5, 0.22, Y_MARK + 0.001, true);
    { // the gutter sag in front of the inlet holds water; leaf litter banks against the grate (A10)
      const [wx, wz] = d.f.pt(d.a + d.up * rng.range(0.8, 2), rng.range(0.55, 0.8));
      wetPatch(wx, wz, tx, tz, rng.range(1.8, 3.5), rng.range(0.45, 0.8));
      if (rng.chance(0.55)) { const [px, pz] = d.f.pt(d.a + d.up * rng.range(0.6, 1.4), 0.38); puddle(px, pz, rng.range(0.7, 1.5), rng.range(0.25, 0.42), tx ? 0 : Math.PI / 2, Y_MARK + 0.002); }
      const along = tx ? 0 : Math.PI / 2;
      for (const [da, o, hl] of [[0.55, 0.22, 0.45], [1.2, 0.18, 0.7], [-0.6, 0.15, 0.35]]) { const [lx, lz] = d.f.pt(d.a + d.up * da, o); decal('leaves', lx, lz, along + rng.range(-0.2, 0.2), hl, 0.2, yRoadDecal0); }
    }
    const [ix, iz] = d.f.pt(d.a, 0.004);
    inletB.geom(box(1.1, 0.07, 0.03), M(ix, 0.06, iz, tx ? 0 : Math.PI / 2));
  }
  // puddles (A3): noise-outlined fans in real low spots (gutter sags at drains, curb-ramp dips at corners,
  // South Park kerbside sags, lot sags, a trodden dip at a path edge). Vertex colour = depth (1 inside,
  // 0 at the rim); the material turns it into a soft, noisy edge.
  for (let i = 0; i < 8; i++) { // South Park St kerbside sags
    const outer = i % 2 === 0, p = L.stadiumPoint(outer ? ROUT - 0.9 : RIN + 0.9, rng.next());
    const tx = Math.sin(p.heading), tz = Math.cos(p.heading);
    wetPatch(p.x, p.z, tx, tz, rng.range(2, 4), rng.range(0.7, 1.1));
    if (rng.chance(0.6)) puddle(p.x, p.z, rng.range(0.8, 1.6), rng.range(0.35, 0.6), Math.atan2(tz, tx), Y_MARK + 0.002);
  }
  for (const k of corners.filter(k => Math.abs(k.cx) < CTX_X && Math.abs(k.cz) < CTX_Z)) { // ramp dips
    if (!rng.chance(0.35)) continue;
    const ux = Math.cos(k.am), uz = Math.sin(k.am);
    wetPatch(k.C[0] + ux * (k.r + 1.0), k.C[1] + uz * (k.r + 1.0), -uz, ux, rng.range(1.6, 2.6), rng.range(0.9, 1.3));
    puddle(k.C[0] + ux * (k.r + 0.7), k.C[1] + uz * (k.r + 0.7), rng.range(0.7, 1.2), rng.range(0.35, 0.6), Math.atan2(ux, -uz), Y_MARK + 0.002);
  }
  for (const l of parkingLots) for (let k = 0; k < 2; k++) puddle(rng.range(l.x0 + 3, l.x1 - 3), rng.range(l.z0 + 3, l.z1 - 3), rng.range(0.9, 1.8), rng.range(0.5, 1.0), rng.range(0, 3), H.lot + 0.004);
  for (const p of L.park.paths) {
    const horiz = p.z0 === p.z1, t = rng.range(0.2, 0.8), side = rng.pick([-1, 1]);
    const x = horiz ? p.x0 + (p.x1 - p.x0) * t : p.x0 + side * p.width * 0.28, z = horiz ? p.z0 + side * p.width * 0.28 : p.z0 + (p.z1 - p.z0) * t;
    puddle(x, z, rng.range(0.5, 0.9), rng.range(0.25, 0.4), horiz ? 0 : Math.PI / 2, H.lawn + 0.006);
  }
  if (!NO_WATER) {
    // gutter pan film (round-2 item 2): a 25–40 cm dark, low-roughness water film along every curb that
    // widens and deepens toward each drain. colour attribute = (across 0 curb → 1 edge, strength); U = metres
    // from the nearest drain, so flowDir −U carries the ripples into it.
    const gb = new Bucket('gutterFilm', {});
    const film = (samples, drainPts) => { // samples: [x, z, nx, nz] on the curb face line, n into the road
      let prev = null;
      samples.forEach(([x, z, nx, nz], i) => {
        if (x === null) { prev = null; return; }
        let dd = 99; for (const [dx, dz] of drainPts) dd = Math.min(dd, Math.hypot(dx - x, dz - z));
        const near = Math.pow(Math.max(0, 1 - dd / 7), 1.5), t = x * 0.31 + z * 0.17;
        const w = 0.25 + 0.15 * (0.5 + 0.5 * noise1(t)) + 0.45 * near, k = Math.min(1, 0.75 + 0.12 * noise1(t * 1.7 + 3) + 0.25 * near);
        const y = Y_GUTTER + 0.003;
        const row = [gb.vert(x + nx * 0.01, y, z + nz * 0.01, 0, 1, 0, dd, 0, [0, k, 0]), gb.vert(x + nx * w, y, z + nz * w, 0, 1, 0, dd, w, [1, k, 0])];
        if (prev) gb.quad(prev[0], row[0], row[1], prev[1]);
        prev = row;
      });
    };
    for (const s of nearStreets) for (const side of [-1, 1]) {
      const fc = frame(s.axis === 'z' ? 'z' : 'x', s.at + side * HW, -side);
      const dps = drains.filter(d => d.f.id === fc.id).map(d => d.f.pt(d.a, 0.2));
      const aMax = (s.axis === 'z' ? CTX_Z : CTX_X) + HW, smp = [];
      for (let a = -aMax; a <= aMax; a += 1) smp.push(inRoad(s, a) && !(s.axis === 'z' && side === -Math.sign(s.at) && Math.abs(a) < SWW) ? [...fc.pt(a, 0), fc.nrm[0], fc.nrm[1]] : [null]);
      film(smp, dps);
    }
    { // South Park St, both curbs (stub mouths skipped)
      const spDrains = drains.filter(d => d.sp).map(d => d.f.pt(d.a, 0.2));
      for (const [r, inward] of [[ROUT, -1], [RIN, 1]]) { // inward = sign of the into-road direction along the outward radial
        const n = Math.ceil(L.stadiumLength(r)), smp = [];
        for (let i = 0; i <= n; i++) {
          const p = L.stadiumPoint(r, i / n), ox = p.x - (Math.abs(p.x) > S ? Math.sign(p.x) * S : p.x), lo = Math.hypot(ox, p.z) || 1;
          const nx = inward * ox / lo, nz = inward * p.z / lo;
          const mouth = r === ROUT && Math.abs(p.x) > S && Math.abs(p.z) < SWW;
          smp.push(mouth ? [null] : [p.x, p.z, nx, nz]); // n points into the road: inward for the outer curb, outward for the park curb
        }
        film(smp, spDrains);
      }
    }
    const gw = tex.makeWater ? tex.makeWater({ flowDir: [-1, 0], flowSpeed: 0.3, ripple: 0.25, color: 0x0d1012 }) : tex.mat.gutterWater;
    if (gw !== tex.mat.gutterWater) {
      gw.name = 'gutterFilm';
      const col = attribute('color', 'vec3');
      gw.roughnessNode = mix(float(0.14), float(0.35), col.x);
      if (tex.envMap) gw.envMap = tex.envMap; // own envMap so the intensity below applies (scene.environment ignores it)
      gw.envMapIntensity = 0.18; // dark film with a soft sheen, not a mirror of the pale sky
      gw.opacityNode = clamp(gw.opacityNode.mul(1.25), 0, 1).mul(float(1).sub(smoothstep(0.75, 1, col.x))).mul(col.y);
    }
    addWaterMesh(gb, gw, 'gutterFilm');
    const pm = tex.mat.puddle;
    addWaterMesh(puddleB, pm, 'puddles');
  }

  function addWaterMesh(b, m, name) {
    if (!b.I.length) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(b.P, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(b.N, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(b.U, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(b.C, 3));
    g.setIndex(b.I); g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, m); mesh.name = name; mesh.receiveShadow = true; mesh.renderOrder = 2;
    group.add(mesh);
  }

  // ---- ageing decals from the library atlas: oil, tyre marks, gum, cracks, stains, leaves, stencils ----
  function decal(kind, x, z, ang, hl, hw, y) {
    if (!DA || NO_DECALS) return;
    if (q === 0 && (decRng.next() < 0.5 || Math.abs(x) > CTX_X || Math.abs(z) > CTX_Z)) return; // low tier: half, block only
    const ids = DA.kinds[kind]; if (!ids) return;
    const [u0, v0, u1, v1] = DA.cells[ids[Math.floor(decRng.next() * ids.length)]];
    const tx = Math.cos(ang), tz = Math.sin(ang), nx = -tz, nz = tx; const v = [];
    for (const [sa, sb] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const px = x + tx * hl * sa + nx * hw * sb, pz = z + tz * hl * sa + nz * hw * sb;
      v.push(decB.vert(px, y, pz, 0, 1, 0, sa < 0 ? u0 : u1, sb < 0 ? v0 : v1));
    }
    decB.quad(v[0], v[1], v[2], v[3]);
  }
  const yRoadDecal = Y_MARK + 0.0025, yWalkDecal = H.sidewalk + 0.003;
  const walkOK = (x, z) => dep(x, z) < 0.002 && L.surfaceAt(x, z) === 'sidewalk';
  for (const p of L.parking) { // drips where cars sit
    if (!rng.chance(0.45)) continue;
    const a = p.heading + Math.PI / 2;
    decal('oil', p.x + Math.sin(p.heading) * rng.range(-1.2, 1.2), p.z + Math.cos(p.heading) * rng.range(-1.2, 1.2), rng.range(0, 6.3), rng.range(0.35, 0.8), rng.range(0.3, 0.6), yRoadDecal);
    void a;
  }
  for (const s of nearStreets) {
    const f = streetFrame(s);
    for (const c of crossings(s).filter(c => Math.abs(c) < L.STREET_EXTENT)) for (const dir of [-1, 1]) {
      for (const o of [-1.5, -0.5, 0.5, 1.5]) { // oil and tyre polish in the queue before each stop bar
        const a = c + dir * (HW + 8 + rng.range(0, 10));
        const [x, z] = f.pt(a, o * LANE + rng.range(-0.3, 0.3));
        const ang = s.axis === 'x' ? 0 : Math.PI / 2;
        if (rng.chance(0.7)) decal('oil', x, z, rng.range(0, 6.3), rng.range(0.4, 0.9), rng.range(0.4, 0.7), yRoadDecal);
        if (rng.chance(0.5)) decal('tyre', x, z, ang + rng.range(-0.1, 0.1), rng.range(2, 4), 0.45, yRoadDecal);
      }
    }
    // sidewalk wear on both sides of the street
    for (const side of [-1, 1]) for (let a = -L.STREET_EXTENT; a < L.STREET_EXTENT; a += rng.range(4, 12)) {
      const off = side * (HW + rng.range(0.6, SWALK - 0.4));
      const [x, z] = f.pt(a, off);
      if (!walkOK(x, z)) continue;
      const k = rng.next();
      if (k < 0.45) decal('gum', x, z, rng.range(0, 6.3), rng.range(0.5, 0.9), rng.range(0.5, 0.9), yWalkDecal);
      else if (k < 0.7) decal('crack', x, z, rng.range(0, 6.3), rng.range(0.6, 1.3), rng.range(0.3, 0.6), yWalkDecal);
      else if (k < 0.85) decal('stain', x, z, rng.range(0, 6.3), rng.range(0.5, 1.1), rng.range(0.5, 1), yWalkDecal);
      else if (k < 0.92) decal('patch', x, z, s.axis === 'x' ? 0 : Math.PI / 2, rng.range(0.6, 1.2), rng.range(0.5, 0.9), yWalkDecal);
    }
  }
  for (const d of drains) if (d.f && rng.chance(0.7)) { // "NO DUMPING" stencil on the walk behind the inlet
    const [x, z] = d.f.pt(d.a, -1.0);
    if (walkOK(x, z)) decal('stencil', x, z, d.f.nrm[0] !== 0 ? Math.PI / 2 : 0, 0.45, 0.3, yWalkDecal);
    const [gx, gz] = d.f.pt(d.a + d.up * 1.2, 0.3);
    decal('stain', gx, gz, d.f.nrm[0] !== 0 ? Math.PI / 2 : 0, 1.0, 0.35, yRoadDecal);
  }
  for (let i = 0; i < 60; i++) { // South Park sidewalks: leaves, gum and stains
    const outer = rng.chance(0.5), r = outer ? rng.range(ROUT + 0.6, RP - 0.4) : rng.range(LAWN + 0.4, RIN - 0.6);
    const p = L.stadiumPoint(r, rng.next());
    if (!walkOK(p.x, p.z)) continue;
    decal(rng.pick(['leaves', 'leaves', 'gum', 'stain', 'crack']), p.x, p.z, rng.range(0, 6.3), rng.range(0.5, 1), rng.range(0.4, 0.9), yWalkDecal);
  }
  // ---- A10 / A4: damp gutter band, grime at building bases, litter and leaves against the edges ----
  // contact ribbon: the contactAO material darkens from the edge line (uv.y 0.5) to w out (uv.y 1)
  function contactRibbon(samples, w0, w1, k0, seed) {
    if (NO_DECALS || samples.length < 2) return;
    let prev = null;
    samples.forEach(([x, z, nx, nz, y], i) => {
      const t = seed + i * 0.23, w = w0 + (w1 - w0) * (0.5 + 0.5 * noise1(t)), k = k0 * (0.7 + 0.3 * noise1(t * 1.9 + 7));
      const row = [contactB.vert(x, y, z, 0, 1, 0, 0.5, 0.5, k), contactB.vert(x + nx * w, y, z + nz * w, 0, 1, 0, 0.5, 1, k)];
      if (prev) contactB.quad(prev[0], row[0], row[1], prev[1]);
      prev = row;
    });
  }
  const litter = [];
  const LITTER_N = [0.25, 0.6, 1][q];
  for (const s of nearStreets) for (const side of [-1, 1]) {
    const fc = frame(s.axis === 'z' ? 'z' : 'x', s.at + side * HW, -side); // +off into the road
    const fb = frame(s.axis === 'z' ? 'z' : 'x', s.at + side * (HW + SWALK), -side); // +off from the property line onto the walk
    const nrm = fc.nrm;
    let run = [], runB = [];
    const flush = () => { contactRibbon(run, 0.3, 0.5, 0.55, s.at + side * 3); contactRibbon(runB, 0.35, 0.6, 0.5, s.at * 2 + side); run = []; runB = []; };
    const aMax = (s.axis === 'z' ? CTX_Z : CTX_X) + HW; // dressing where the player walks, not out in the fog
    for (let a = -aMax; a <= aMax; a += 2) {
      if (!inRoad(s, a) || (s.axis === 'z' && side === -Math.sign(s.at) && Math.abs(a) < SWW)) { flush(); continue; }
      const [x, z] = fc.pt(a, 0.01), [bx, bz] = fb.pt(a, 0.02);
      run.push([x, z, nrm[0], nrm[1], Y_GUTTER + 0.004]);
      if (walkOK(bx, bz)) runB.push([bx, bz, nrm[0], nrm[1], H.sidewalk + 0.006]); else if (runB.length) { contactRibbon(runB, 0.35, 0.6, 0.5, a); runB = []; }
      // leaves and litter banked in the gutter and at the building base
      if (rng.chance(0.12)) decal('leaves', ...fc.pt(a, rng.range(0.15, 0.3)), s.axis === 'x' ? rng.range(-0.2, 0.2) : Math.PI / 2 + rng.range(-0.2, 0.2), rng.range(0.5, 1.2), rng.range(0.18, 0.28), yRoadDecal);
      if (rng.chance(0.05) && walkOK(bx, bz)) decal('leaves', ...fb.pt(a, rng.range(0.15, 0.3)), s.axis === 'x' ? 0 : Math.PI / 2, rng.range(0.5, 1), rng.range(0.2, 0.3), yWalkDecal);
      if (rng.chance(0.07 * LITTER_N)) litter.push([...fc.pt(a + rng.range(-0.7, 0.7), rng.range(0.05, 0.3)), H.road]);
      if (rng.chance(0.04 * LITTER_N) && walkOK(bx, bz)) litter.push([...fb.pt(a + rng.range(-0.7, 0.7), rng.range(0.05, 0.25)), H.sidewalk]);
    }
    flush();
  }
  { // South Park St: damp band at both curbs, grime at the outer property line, leaves and litter
    const n = Math.ceil(L.stadiumLength(ROUT) / 1.5), outerG = [], innerG = [], base = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n, po = L.stadiumPoint(ROUT - 0.01, t), pi = L.stadiumPoint(RIN + 0.01, t), pb = L.stadiumPoint(RP - 0.02, t);
      const nOut = [po.x - (Math.abs(po.x) > S ? Math.sign(po.x) * S : po.x), po.z], lo = Math.hypot(...nOut) || 1;
      const ux = nOut[0] / lo, uz = nOut[1] / lo; // outward from the park
      outerG.push([po.x, po.z, -ux, -uz, Y_GUTTER + 0.004]);
      innerG.push([pi.x, pi.z, ux, uz, Y_GUTTER + 0.004]);
      if (walkOK(pb.x - ux * 0.1, pb.z - uz * 0.1)) base.push([pb.x, pb.z, -ux, -uz, H.sidewalk + 0.006]);
      else if (base.length) { contactRibbon(base.splice(0), 0.35, 0.6, 0.5, i); }
      if (rng.chance(0.1)) decal('leaves', po.x - ux * 0.25, po.z - uz * 0.25, Math.atan2(uz, ux) + Math.PI / 2, rng.range(0.5, 1.1), 0.22, yRoadDecal);
      if (rng.chance(0.07 * LITTER_N)) litter.push([po.x - ux * rng.range(0.05, 0.3), po.z - uz * rng.range(0.05, 0.3), H.road]);
      if (rng.chance(0.05 * LITTER_N)) litter.push([pi.x + ux * rng.range(0.05, 0.3), pi.z + uz * rng.range(0.05, 0.3), H.road]);
    }
    // stub openings break the outer ring: drop samples on the stub mouth
    const okOut = outerG.filter(([x, z]) => L.surfaceAt(x - Math.sign(x) * 0.3, z) !== 'road' || Math.abs(z) > SHW + 0.5);
    contactRibbon(okOut, 0.3, 0.5, 0.55, 11); contactRibbon(innerG, 0.3, 0.5, 0.55, 23); contactRibbon(base, 0.35, 0.6, 0.5, 31);
  }
  if (litter.length && !NO_DECALS) { // crumpled paper, a brown bag, a cup lid: one instanced draw, no shadows
    const lr = ctx.rng('roads-litter'), cols = [[0.95, 0.93, 0.88], [0.62, 0.48, 0.32], [0.85, 0.85, 0.9], [0.7, 0.2, 0.15], [0.9, 0.9, 0.82]];
    const geo = new THREE.OctahedronGeometry(1, 0);
    instanced('litter', geo, tex.mat.trim, litter, ([x, z, y]) => M(x, y + 0.015, z, lr.range(0, 6.3), lr.range(0.04, 0.1), lr.range(0.02, 0.035), lr.range(0.03, 0.07), lr.range(-0.3, 0.3), lr.range(-0.3, 0.3)), () => lr.pick(cols), false);
  }
  for (const l of parkingLots) for (let k = 0; k < 14; k++)
    decal(rng.pick(['oil', 'oil', 'stain', 'crack']), rng.range(l.x0 + 1, l.x1 - 1), rng.range(l.z0 + 1, l.z1 - 1), rng.range(0, 6.3), rng.range(0.5, 1.1), rng.range(0.4, 0.9), H.lot + 0.003);
  for (const g of stubInfo) for (let k = 0; k < 6; k++) {
    const x = g.sx * rng.range(S + 20, wedgeEdge - 2), z = g.sz * rng.range(ZC + 2, RP - 2);
    if (L.stadiumDist(x, z) > RP + 1) decal(rng.pick(['oil', 'stain', 'crack', 'patch']), x, z, rng.range(0, 6.3), rng.range(0.6, 1.4), rng.range(0.5, 1), H.lot + 0.003);
  }

  // =====================================================================================
  // 5. Parking lots: stalls, wheel stops, chain-link frontage with a gate
  // =====================================================================================
  const hasChain = 'chainLink' in tex.mat;
  for (const l of parkingLots) {
    const dw = driveways.find(d => d.lot === l.id);
    const alongX = l.front === '-z' || l.front === '+z';
    const fs = l.front[0] === '-' ? -1 : 1;
    const a0 = alongX ? l.x0 : l.z0, a1 = alongX ? l.x1 : l.z1;
    const frontD = alongX ? (fs < 0 ? l.z0 : l.z1) : (fs < 0 ? l.x0 : l.x1);
    const backD = alongX ? (fs < 0 ? l.z1 : l.z0) : (fs < 0 ? l.x1 : l.x0);
    const P = (a, d) => alongX ? [a, d] : [d, a];
    const inward = -fs; // from frontage toward the back
    const ln = B('markWhite', GD(4)), ws = B('concrete');
    const stall = 2.7, rows = [[backD, -inward, 5.4], [backD + inward * 12.6, inward, 5.4]];
    for (const [rowD, faceDir, depthS] of rows) {
      for (let a = a0 + 0.8; a + stall < a1 - 0.6; a += stall) {
        for (const e of [a, a + stall]) {
          const [x, z] = P(e, rowD - faceDir * depthS / 2);
          oquad(ln, x, z, alongX ? 0 : 1, alongX ? 1 : 0, depthS / 2, LINE_W / 2, H.lot + Y_MARK);
        }
        const [wx, wz] = P(a + stall / 2, rowD - faceDir * 0.75);
        ws.geom(box(1.8, 0.12, 0.2), M(wx, H.lot + 0.06, wz, alongX ? 0 : Math.PI / 2));
      }
    }
    // fence along the frontage, gap at the gate (= driveway)
    const gA = dw ? dw.along : (a0 + a1) / 2, gW = dw ? dw.width : 6;
    const post = B('metalPole');
    const fenceH = 2.1;
    const spans = [[a0 + 0.1, gA - gW / 2], [gA + gW / 2, a1 - 0.1]];
    const fd = frontD - (-inward) * 0.15;
    for (const [s0, s1] of spans) {
      if (s1 - s0 < 0.5) continue;
      const n = Math.max(1, Math.round((s1 - s0) / 3));
      for (let i = 0; i <= n; i++) { const [x, z] = P(s0 + (s1 - s0) * i / n, fd); post.geom(cyl(0.035, 0.035, fenceH + (i === 0 || i === n ? 0.15 : 0), 6), M(x, H.lot, z)); }
      const [x0, z0] = P(s0, fd), [x1, z1] = P(s1, fd);
      post.geom(tube([x0, H.lot + fenceH - 0.05, z0], [x1, H.lot + fenceH - 0.05, z1], 0.022, 0.022, 5), new THREE.Matrix4());
      post.geom(tube([x0, H.lot + 0.08, z0], [x1, H.lot + 0.08, z1], 0.008, 0.008, 3), new THREE.Matrix4());
      // barbed-wire arms + three strands leaning toward the street
      for (let k = 0; k < 3; k++) {
        const h = H.lot + fenceH + 0.12 + k * 0.12, off = (k + 1) * 0.09 * (-inward);
        const [bx0, bz0] = P(s0, fd + off), [bx1, bz1] = P(s1, fd + off);
        post.geom(tube([bx0, h, bz0], [bx1, h, bz1], 0.006, 0.006, 3), new THREE.Matrix4());
      }
      if (hasChain) {
        const cb = B('chainLink'); const v = [];
        for (const [a, y] of [[s0, H.lot + 0.05], [s1, H.lot + 0.05], [s1, H.lot + fenceH - 0.05], [s0, H.lot + fenceH - 0.05]]) {
          const [x, z] = P(a, fd); v.push(cb.vert(x, y, z, alongX ? 0 : -inward, 0, alongX ? -inward : 0, a, y));
        }
        cb.quad(v[0], v[1], v[2], v[3]);
      }
    }
    // gate leaves swung open against the fence
    for (const sgn of [-1, 1]) {
      const hinge = gA + sgn * gW / 2;
      const [hx, hz] = P(hinge, fd), [ex, ez] = P(hinge + sgn * 0.3, fd + inward * (gW / 2 - 0.3));
      for (const y of [0.15, fenceH - 0.1]) post.geom(tube([hx, H.lot + y, hz], [ex, H.lot + y, ez], 0.022, 0.022, 5), new THREE.Matrix4());
      post.geom(cyl(0.022, 0.022, fenceH - 0.25, 5), M(ex, H.lot + 0.15, ez));
    }
    // attendant booth by the gate (very 2000 SoMa)
    const [bx, bz] = P(gA + gW / 2 + 1.6, frontD + inward * 1.6);
    place([['paintYellow', box(1.5, 2.3, 1.5, 0, 1.15, 0)], ['glass', box(1.52, 0.9, 1.3, 0, 1.6, 0)], ['metalDark', box(1.8, 0.12, 1.8, 0, 2.36, 0)]], bx, H.lot, bz, 0);
    // cracks in the paving
    for (let k = 0; k < 10; k++) {
      let x = rng.range(l.x0 + 1, l.x1 - 1), z = rng.range(l.z0 + 1, l.z1 - 1), dir = rng.range(0, 6.3);
      for (let j = 0; j < 10; j++) {
        dir += rng.range(-0.8, 0.8);
        const nx = Math.min(l.x1 - 0.2, Math.max(l.x0 + 0.2, x + Math.cos(dir) * 0.7)), nz = Math.min(l.z1 - 0.2, Math.max(l.z0 + 0.2, z + Math.sin(dir) * 0.7));
        const len = Math.hypot(nx - x, nz - z) || 0.01;
        oquad(patchB, (x + nx) / 2, (z + nz) / 2, (nx - x) / len, (nz - z) / len, len / 2 + 0.02, 0.03, H.lot + Y_PATCH, true);
        x = nx; z = nz;
      }
    }
  }
  // cracks and old patches on the gap lots by the caps
  for (const g of stubInfo) {
    const xs = g.gap.map(p => p[0]), zs = g.gap.map(p => p[1]);
    for (let k = 0; k < 8; k++) {
      let x = rng.range(Math.min(...xs) + 2, Math.max(...xs) - 2), z = rng.range(Math.min(...zs) + 2, Math.max(...zs) - 2);
      if (L.stadiumDist(x, z) < RP + 0.5) continue;
      let dir = rng.range(0, 6.3);
      for (let j = 0; j < 9; j++) {
        dir += rng.range(-0.8, 0.8);
        const nx = x + Math.cos(dir) * 0.8, nz = z + Math.sin(dir) * 0.8;
        if (L.stadiumDist(nx, nz) < RP + 0.3) break;
        oquad(patchB, (x + nx) / 2, (z + nz) / 2, Math.cos(dir), Math.sin(dir), 0.42, 0.03, H.lot + Y_PATCH, true);
        x = nx; z = nz;
      }
    }
  }

  // =====================================================================================
  // 6. Park: lawn, paths, playground, benches, hedges, fountain
  // =====================================================================================
  const trees = L.park.trees;
  const treeAO = (x, z) => {
    let ao = 1;
    for (const t of trees) { const d2 = (x - t.x) ** 2 + (z - t.z) ** 2, r = t.height * 0.4; ao = Math.min(ao, 1 - 0.38 * Math.exp(-d2 / (r * r))); }
    return ao;
  };
  {
    const lawnB = B('lawn', G);
    const RL = LAWN - 0.15;
    const nx = Math.ceil(2 * S / 2), nz = 14;
    const grid = [];
    for (let i = 0; i <= nx; i++) {
      grid.push([]);
      for (let j = 0; j <= nz; j++) { const x = -S + 2 * S * i / nx, z = -RL + 2 * RL * j / nz; grid[i].push(lawnB.vert(x, H.lawn, z, 0, 1, 0, x, z, treeAO(x, z))); }
    }
    for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) lawnB.quad(grid[i][j], grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1]);
    for (const sx of [-1, 1]) {
      const na = 24, nr = 8, rows = [];
      for (let i = 0; i <= na; i++) {
        const a = -Math.PI / 2 + Math.PI * i / na; rows.push([]);
        for (let j = 0; j <= nr; j++) {
          const r = RL * j / nr, x = sx * (S + r * Math.cos(a)), z = r * Math.sin(a);
          rows[i].push(lawnB.vert(x, H.lawn, z, 0, 1, 0, x, z, treeAO(x, z)));
        }
      }
      for (let i = 0; i < na; i++) for (let j = 0; j < nr; j++) lawnB.quad(rows[i][j], rows[i + 1][j], rows[i + 1][j + 1], rows[i][j + 1]);
    }
    // worn, dry patches: under trees, at path ends and in front of benches
    // soft-edged like the puddles: noise-shaped outline, opaque core, alpha falling to 0 over the outer ~45 %
    // (colour x = AO, y = alpha; the shader adds world noise to the fade so the rim is ragged, not a polygon)
    const dryB = new Bucket('lawnDrySoft', {});
    const softDry = (cx, cz, r, aoC, aoE) => {
      const ang = rng.range(0, 6.3), ring = noisyRing(cx, cz, r * rng.range(1, 1.3), r * rng.range(0.75, 1), 20, 0.35, ang, cx * 0.53 + cz * 0.37);
      const y = H.lawn + 0.001, v = (x, z, ao, a) => dryB.vert(x, y, z, 0, 1, 0, x, z, [ao, a, 0]);
      const c = v(cx, cz, aoC, 1);
      const mid = ring.map(([x, z]) => v(cx + (x - cx) * 0.55, cz + (z - cz) * 0.55, (aoC + aoE) / 2, 1));
      const rim = ring.map(([x, z]) => v(x, z, aoE, 0));
      for (let i = 0; i < ring.length; i++) { const j = (i + 1) % ring.length; dryB.tri(c, mid[i], mid[j]); dryB.quad(mid[i], rim[i], rim[j], mid[j]); }
    };
    for (const t of trees) if (rng.chance(0.7)) softDry(t.x + rng.range(-1, 1), t.z + rng.range(-1, 1), t.height * 0.26, 0.8, 0.95);
    for (const b of L.park.benches) softDry(b.x, b.z + Math.sign(-b.z) * -0.2, 1.3, 0.85, 0.97);
    if (dryB.I.length) {
      const dm = toNode(tex.mat.lawnDry); dm.name = 'lawnDrySoft';
      const vc = attribute('color', 'vec3');
      if (dm.colorNode) dm.colorNode = dm.colorNode.mul(vc.x);
      dm.transparent = true; dm.depthWrite = false;
      dm.polygonOffset = true; dm.polygonOffsetFactor = -1; dm.polygonOffsetUnits = -1;
      const pw = TSL.positionWorld;
      const n = TSL.mx_noise_float(pw.mul(vec3(1.3, 0, 1.3))).mul(0.6).add(TSL.mx_noise_float(pw.mul(vec3(4.1, 0, 4.1))).mul(0.4));
      dm.opacityNode = smoothstep(0.02, 0.6, vc.y.add(n.mul(0.35)));
      addWaterMesh(dryB, dm, 'lawnDrySoft');
    }
    // decomposed-granite paths with irregular, trodden edges (pathEdge is shared with the grass mask)
    const pathB = B('path', GD(2));
    for (const p of L.park.paths) {
      const horiz = p.z0 === p.z1;
      const t0 = horiz ? p.x0 : p.z0, t1 = horiz ? p.x1 : p.z1, c = horiz ? p.z0 : p.x0;
      const n = Math.ceil((t1 - t0) / 0.6);
      let prev = null;
      for (let i = 0; i <= n; i++) {
        const t = t0 + (t1 - t0) * i / n;
        const e0 = c - pathEdge(p, t, -1), e1 = c + pathEdge(p, t, 1);
        const row = [[e0, 0.86], [c - p.width * 0.2, 0.97], [c + p.width * 0.2, 0.97], [e1, 0.86]].map(([u, ao]) => (horiz ? pathB.vert(t, H.lawn + 0.002, u, 0, 1, 0, t, u, ao) : pathB.vert(u, H.lawn + 0.002, t, 0, 1, 0, u, t, ao)));
        if (prev) for (let k = 0; k < 3; k++) pathB.quad(prev[k], row[k], row[k + 1], prev[k + 1]);
        prev = row;
      }
      if (horiz) for (const ex of [p.x0, p.x1]) fan(pathB, noisyRing(ex, p.z0, p.width * 0.78, p.width * 0.72, 18, 0.12, 0, ex), H.lawn + 0.002, 0.96, 0.86);
    }
    // playground: a sandy pad
    const pg = L.park.playground;
    rectXZ(pathB, pg.x0, pg.x1, pg.z0, pg.z1, H.lawn + 0.002, 0.9);
  }
  const lawnY = H.lawn;
  // playground equipment: steel climbing frame + slide, swing set, sandbox, low iron fence
  {
    const pg = L.park.playground, cx = (pg.x0 + pg.x1) / 2, w = pg.x1 - pg.x0, d = pg.z1 - pg.z0;
    const pipe = (b, a, c, r = 0.035) => { const [bb, tint] = bucketFor(b); bb.geom(tube(a, c, r, r, 6), new THREE.Matrix4(), tint); };
    // climbing frame (3 × 2 × 2 m lattice, 2000-era painted steel)
    const fx = pg.x0 + w * 0.28, fz = pg.z0 + d * 0.78, y0 = lawnY;
    for (let i = 0; i <= 3; i++) for (let k = 0; k <= 2; k++) pipe(i % 2 ? 'paintBlue' : 'paintRed', [fx + i - 1.5, y0, fz + k - 1], [fx + i - 1.5, y0 + 2, fz + k - 1]);
    for (let h = 1; h <= 2; h++) {
      for (let k = 0; k <= 2; k++) pipe('paintYellow', [fx - 1.5, y0 + h, fz + k - 1], [fx + 1.5, y0 + h, fz + k - 1]);
      for (let i = 0; i <= 3; i++) pipe('paintYellow', [fx + i - 1.5, y0 + h, fz - 1], [fx + i - 1.5, y0 + h, fz + 1]);
    }
    // slide off the top deck
    place([['metalPole', box(0.6, 0.04, 3.2, 0, 0, 0, 0, -0.56)], ['metalPole', box(0.04, 0.25, 3.2, -0.3, 0.12, 0, 0, -0.56)], ['metalPole', box(0.04, 0.25, 3.2, 0.3, 0.12, 0, 0, -0.56)]],
      fx + 0.5, y0 + 1.05, fz - 1 - 1.3, Math.PI);
    // swing set
    const sx0 = pg.x0 + w * 0.62, sz0 = pg.z0 + d * 0.22, hs = 2.4, span = 3.6;
    for (const e of [-1, 1]) for (const lg of [-1, 1]) pipe('paintGreen', [sx0 + e * span / 2, y0 + hs, sz0], [sx0 + e * span / 2 + lg * 0.2, y0, sz0 + lg * 0.8], 0.04);
    pipe('paintGreen', [sx0 - span / 2, y0 + hs, sz0], [sx0 + span / 2, y0 + hs, sz0], 0.045);
    for (const sxo of [-0.8, 0.8]) {
      for (const c of [-0.22, 0.22]) pipe('metalDark', [sx0 + sxo + c, y0 + hs, sz0], [sx0 + sxo + c, y0 + 0.5, sz0], 0.008);
      place([['metalDark', box(0.5, 0.04, 0.22)]], sx0 + sxo, y0 + 0.48, sz0, 0);
    }
    // sandbox
    const bx = pg.x0 + w * 0.82, bz = pg.z0 + d * 0.75, bs = 3.2;
    const sbx = [['wood', box(bs, 0.25, 0.15, 0, 0.12, -bs / 2)], ['wood', box(bs, 0.25, 0.15, 0, 0.12, bs / 2)], ['wood', box(0.15, 0.25, bs, -bs / 2, 0.12, 0)], ['wood', box(0.15, 0.25, bs, bs / 2, 0.12, 0)],
      ['path', box(bs - 0.15, 0.12, bs - 0.15, 0, 0.06, 0), GD(2)]];
    place(sbx, bx, y0, bz, 0, 1, false);
    // low black iron fence around the pad, open where the spine path passes
    const spine = L.park.paths.find(p => p.z0 === p.z1);
    const fence = B('metalDark');
    const fenceH = 0.9, open = spine ? spine.width / 2 + 0.8 : 2;
    const runs = [];
    runs.push([[pg.x0, pg.z0], [pg.x1, pg.z0]], [[pg.x0, pg.z1], [pg.x1, pg.z1]]);
    for (const xx of [pg.x0, pg.x1]) runs.push([[xx, pg.z0], [xx, -open]], [[xx, open], [xx, pg.z1]]);
    for (const [[ax, az], [bx2, bz2]] of runs) {
      const len = Math.hypot(bx2 - ax, bz2 - az), n = Math.round(len / 0.3);
      for (const h of [0.12, fenceH - 0.06]) fence.geom(tube([ax, y0 + h, az], [bx2, y0 + h, bz2], 0.015, 0.015, 4), new THREE.Matrix4());
      for (let i = 0; i <= n; i++) { const t = i / n; fence.geom(box(0.018, fenceH, 0.018, ax + (bx2 - ax) * t, y0 + fenceH / 2, az + (bz2 - az) * t), new THREE.Matrix4()); }
      for (let i = 0; i <= Math.round(len / 2.4); i++) { const t = i / Math.max(1, Math.round(len / 2.4)); fence.geom(cyl(0.04, 0.04, fenceH + 0.12, 6, ax + (bx2 - ax) * t, y0, az + (bz2 - az) * t), new THREE.Matrix4()); }
    }
  }
  // benches: cast-iron ends, three wood seat slats and two back slats
  {
    const bench = [];
    for (const e of [-0.8, 0.8]) {
      bench.push(['metalDark', box(0.06, 0.45, 0.5, e, 0.22, 0)], ['metalDark', box(0.06, 0.5, 0.06, e, 0.65, -0.24, 0, -0.18)]);
    }
    for (let i = 0; i < 3; i++) bench.push(['wood', box(1.85, 0.04, 0.12, 0, 0.46, -0.16 + i * 0.14)]);
    for (let i = 0; i < 2; i++) bench.push(['wood', box(1.85, 0.11, 0.035, 0, 0.62 + i * 0.16, -0.27 - i * 0.03, 0, -0.18)]);
    for (const b of L.park.benches) { place(bench, b.x, lawnY, b.z, b.heading); contact(b.x, b.z, 0.55, 0.55, -b.heading, 1.9); }
  }
  // clipped hedge around each cap end of the lawn: one continuous swept box-hedge per run (flat clipped top,
  // rounded shoulders, slightly battered sides), vertex noise for the lumpy clipping, library hedge material
  {
    const hb = B('hedge', { wind: [0.02, 0.4, 1] });
    if (!NO_TREES) {
      const spine = L.park.paths.find(p => p.z0 === p.z1), gapZ = spine ? spine.width / 2 + 1 : 2.5;
      const pg = L.park.playground;
      const HH = 0.95, HWd = 0.5; // clipped height, half-width
      const PROF = (q === 0 ? [[-1, 0], [-0.96, 0.6], [-0.7, 1], [0.7, 1], [0.96, 0.6], [1, 0]]
        : [[-1, 0], [-1, 0.35], [-0.97, 0.7], [-0.88, 0.9], [-0.65, 1], [-0.25, 1.02], [0.25, 1.02], [0.65, 1], [0.88, 0.9], [0.97, 0.7], [1, 0.35], [1, 0]])
        .map(([o, h]) => [o * HWd * (1 - 0.06 * h), h * HH]);
      const step = q === 0 ? 0.6 : 0.3, r = LAWN - 1.2;
      const blocked = (x, z) => Math.abs(z) < gapZ || Math.abs(x) < S + 3 || (x > pg.x0 - 1 && x < pg.x1 + 1 && z > pg.z0 - 1 && z < pg.z1 + 1);
      const lump = (x, y, z) => 0.07 * noise2(x * 1.1 + y * 0.7, z * 1.1) + 0.035 * noise2(x * 3.3, z * 3.3 + y * 2.1);
      for (const sx of [-1, 1]) {
        const n = Math.ceil(Math.PI * r / step);
        let run = [];
        const flushRun = () => {
          if (run.length > 2) {
            const P = [], U = [], I = [];
            let along = 0;
            run.forEach((pt, i) => {
              if (i) along += Math.hypot(pt.x - run[i - 1].x, pt.z - run[i - 1].z);
              let v = 0;
              PROF.forEach(([o, h], j) => {
                if (j) v += Math.hypot(o - PROF[j - 1][0], h - PROF[j - 1][1]);
                const bx = pt.x + pt.nx * o, bz = pt.z + pt.nz * o, d = h > 0.02 ? lump(bx, h, bz) : 0;
                P.push(bx + pt.nx * Math.sign(o) * d, lawnY + h + (h > HH * 0.8 ? d : 0), bz + pt.nz * Math.sign(o) * d);
                U.push(along, v);
              });
            });
            const m = PROF.length;
            for (let i = 0; i + 1 < run.length; i++) for (let j = 0; j + 1 < m; j++) { // wind outward on both cap ends
              const a0 = i * m + j;
              if (sx > 0) I.push(a0, a0 + m, a0 + m + 1, a0, a0 + m + 1, a0 + 1); else I.push(a0, a0 + m + 1, a0 + m, a0, a0 + 1, a0 + m + 1);
            }
            for (const [e, dir] of [[0, -1], [run.length - 1, 1]]) { // rounded end caps: fan over the profile
              const pt = run[e], cIdx = P.length / 3;
              P.push(pt.x + pt.tx * dir * 0.25, lawnY + HH * 0.55, pt.z + pt.tz * dir * 0.25); U.push(0.5, 0.5);
              for (let j = 0; j + 1 < m; j++) { const t = [cIdx, e * m + j, e * m + j + 1]; if ((dir > 0) !== (sx > 0)) t.reverse(); I.push(...t); }
            }
            const g = new THREE.BufferGeometry();
            g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
            g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
            g.setIndex(I); g.computeVertexNormals(); g.userData.uvm = true;
            hb.geom(g, new THREE.Matrix4());
          }
          run = [];
        };
        for (let i = 0; i <= n; i++) {
          const a = -Math.PI / 2 + Math.PI * i / n, c = Math.cos(a), sn = Math.sin(a);
          const x = sx * (S + r * c), z = r * sn;
          if (blocked(x, z)) { flushRun(); continue; }
          run.push({ x, z, nx: sx * c, nz: sn, tx: -sx * sn, tz: c });
        }
        flushRun();
      }
    }
  }
  function displace(g, amt, seed) {
    const p = g.attributes.position, v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      const h = Math.sin(v.x * 7.1 + seed) * Math.cos(v.y * 6.3 - seed * 0.7) * Math.sin(v.z * 5.7 + seed * 1.3);
      v.multiplyScalar(1 + amt * h); p.setXYZ(i, v.x, v.y, v.z);
    }
    g.computeVertexNormals();
    return g;
  }
  // drinking fountain by the spine path (concrete pedestal, steel bowl, a small bubbler arc)
  {
    const spine = L.park.paths.find(p => p.z0 === p.z1);
    const fz = spine ? spine.z0 - spine.width / 2 - 0.6 : -2.2;
    const fx = 0;
    place([['concrete', cyl(0.2, 0.26, 0.85, 10)], ['concrete', cyl(0.33, 0.22, 0.12, 12, 0, 0.85)], ['metalPole', cyl(0.27, 0.2, 0.06, 12, 0, 0.92)], ['metalDark', cyl(0.015, 0.015, 0.1, 6, 0.06, 0.95)]], fx, lawnY, fz, 0);
    const arc = new Bucket('fountain', {});
    for (let i = 0; i < 6; i++) {
      const t0 = i / 6, t1 = (i + 1) / 6, xa = fx + 0.06 - 0.18 * t0, ya = lawnY + 1.05 + 0.12 * Math.sin(Math.PI * t0), xb = fx + 0.06 - 0.18 * t1, yb = lawnY + 1.05 + 0.12 * Math.sin(Math.PI * t1);
      const v = [arc.vert(xa, ya, fz - 0.008, 0, 0, 1, t0, 0, 1), arc.vert(xb, yb, fz - 0.008, 0, 0, 1, t1, 0, 1), arc.vert(xb, yb, fz + 0.008, 0, 0, 1, t1, 1, 1), arc.vert(xa, ya, fz + 0.008, 0, 0, 1, t0, 1, 1)];
      arc.quad(v[0], v[1], v[2], v[3]);
    }
    if (!NO_WATER) addWaterMesh(arc, tex.mat.water, 'fountain');
    puddle(fx + 0.1, fz + 0.45, 0.55, H.lawn + 0.006);
  }

  // =====================================================================================
  // 7. Trees (layer 8): branching skeletons (merged bark, metre UVs) + instanced detail.
  //    London plane in JANUARY: mostly bare. Trunk → limbs → secondaries → twigs, then a dense
  //    tier of fine twig sprays (instanced thin strips), hanging seed balls and a few clinging
  //    brown leaves. Ficus: dense evergreen crown of many overlapping leaf clusters whose normals
  //    bend out from the crown shape. Every tree varies by seed: lean, crown asymmetry, fork height,
  //    limb count, limb angles.
  // =====================================================================================
  const clusters = { foliage: [], foliageFicus: [] };
  const sprays = [], seeds = [];
  const barkPB = B('bark'), barkFB = B(tex.mat.barkFicus ? 'barkFicus' : 'bark'); // cast on high only (finalizeBuckets)
  const SHADOW_DIR = [Math.SQRT1_2, -Math.SQRT1_2]; // low January sun from (−X, +Z) (RULEBOOK §3): shade falls toward (+X, −Z)
  function leafCluster(name) {
    // a loose spray of crossed leaf cards (library leaf texture, alphaTest): ragged edges, holes
    const r = ctx.rng('roads-leaf-' + name);
    const P = [], N = [], U = [];
    const nCards = [4, 5, 5][q];
    for (let i = 0; i < nCards; i++) {
      const u = r.range(-0.5, 1), th = (i / nCards) * Math.PI * 2 + r.range(-0.4, 0.4), sr = Math.sqrt(1 - u * u), rad = r.range(0.15, 0.45);
      const c = new THREE.Vector3(sr * Math.cos(th) * rad, u * rad * 0.7, sr * Math.sin(th) * rad);
      const n = new THREE.Vector3(Math.cos(th) * r.range(0.2, 1), r.range(0.3, 1), Math.sin(th) * r.range(0.2, 1)).normalize();
      const card = new THREE.PlaneGeometry(r.range(0.95, 1.25), r.range(0.8, 1.05));
      const m = new THREE.Matrix4().lookAt(new THREE.Vector3(), n, Math.abs(n.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : Y_UP);
      m.premultiply(new THREE.Matrix4().makeRotationAxis(n, r.range(0, 3)));
      m.setPosition(c);
      card.applyMatrix4(m);
      const g = card.toNonIndexed(), p = g.attributes.position, uu = g.attributes.uv;
      for (let k = 0; k < p.count; k++) { P.push(p.getX(k), p.getY(k), p.getZ(k)); N.push(n.x, n.y, n.z); U.push(uu.getX(k), uu.getY(k)); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
    return g;
  }
  const BARE = !!tex.mat.foliageBare; // library twig-tier card (fine twigs, seed balls, a few dead leaves)
  function twigSpray() {
    if (BARE) { // three crossed cards fanning up from the attachment point (base at y = 0, 1 m tall)
      const parts = [0, 1, 2].map(k => new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0).rotateY(k * Math.PI / 3).rotateX(0.12 * (k - 1)));
      const P = [], N = [], U = [];
      for (const g of parts) { const n = g.toNonIndexed(); P.push(...n.attributes.position.array); N.push(...n.attributes.normal.array); U.push(...n.attributes.uv.array); }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
      return g;
    }
    // fallback: fine winter twigs as tapered thin strips fanning up and out from the origin (unit length ~1 m)
    const r = ctx.rng('roads-twigs');
    const P = [], N = [], U = [];
    const strip = (a, b, w0, w1, side) => {
      const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const n = side;
      const q4 = [[a, -w0], [b, -w1], [b, w1], [a, w0]].map(([p, w]) => [p[0] + n[0] * w, p[1] + n[1] * w, p[2] + n[2] * w]);
      const nx = d[1] * n[2] - d[2] * n[1], ny = d[2] * n[0] - d[0] * n[2], nz = d[0] * n[1] - d[1] * n[0], l = Math.hypot(nx, ny, nz) || 1;
      for (const k of [0, 1, 2, 0, 2, 3]) { P.push(...q4[k]); N.push(nx / l, ny / l, nz / l); U.push(k === 1 || k === 2 ? 1 : 0, k >= 2 ? 0.02 : 0); }
    };
    const nT = [0, 3, 4][q];
    for (let i = 0; i < nT; i++) {
      const az = i / nT * Math.PI * 2 + r.range(-0.4, 0.4), el = r.range(0.35, 1.0), len = r.range(0.6, 1.1);
      const d = [Math.sin(el) * Math.cos(az), Math.cos(el), Math.sin(el) * Math.sin(az)];
      const side = [-Math.sin(az), 0, Math.cos(az)];
      const m = [d[0] * len * 0.5, d[1] * len * 0.5 + 0.04, d[2] * len * 0.5], e = [d[0] * len, d[1] * len + r.range(0, 0.1), d[2] * len];
      strip([0, 0, 0], m, 0.014, 0.009, side); strip(m, e, 0.009, 0.004, side);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
    return g;
  }
  const add3 = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
  const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const dirOf = (az, el) => [Math.sin(el) * Math.cos(az), Math.cos(el), Math.sin(el) * Math.sin(az)]; // el from vertical
  const IDM = new THREE.Matrix4();
  function limbIn(barkB, p0, p1, r0, r1, seg, bend, rr) { // two-piece slightly bent branch, bark continuous across the bend
    const mid = lerp3(p0, p1, 0.5); mid[0] += rr.range(-bend, bend); mid[1] += rr.range(0, bend); mid[2] += rr.range(-bend, bend);
    const circ = Math.PI * (r0 + r1), l1 = Math.hypot(mid[0] - p0[0], mid[1] - p0[1], mid[2] - p0[2]);
    barkB.geom(tube(p0, mid, r0, (r0 + r1) / 2, seg, true, 0, circ), IDM);
    barkB.geom(tube(mid, p1, (r0 + r1) / 2, r1, seg, true, l1, circ), IDM);
  }
  function makeTree(x, z, y0, kind, Ht, seed, street = false) {
    const r = ctx.rng('roads-tree' + seed);
    const ficus = kind === 'ficus';
    const barkB = ficus && tex.mat.barkFicus ? barkFB : barkPB;
    const limb = (p0, p1, r0, r1, seg, bend, rr) => limbIn(barkB, p0, p1, r0, r1, seg, bend, rr);
    const trunkR = (ficus ? 0.11 + Ht * 0.017 : 0.09 + Ht * 0.015) * r.range(0.85, 1.15);
    const forkH = Ht * (ficus ? r.range(0.22, 0.38) : r.range(0.28, 0.5));
    const leanA = r.range(0, Math.PI * 2), lean = r.range(0, ficus ? 0.08 : 0.13);
    const top = [x + Math.cos(leanA) * forkH * lean, y0 + forkH, z + Math.sin(leanA) * forkH * lean], TOP = top;
    limb([x, y0 - 0.1, z], top, trunkR * 1.15, trunkR * 0.8, 9, 0.12, r);
    barkB.geom(tube([x, y0 - 0.05, z], [x, y0 + 0.4, z], trunkR * 1.5, trunkR * 1.14, 9, true, 0, Math.PI * trunkR * 2.3), IDM); // root flare
    const asymA = leanA + r.range(-0.8, 0.8), asym = r.range(0.1, 0.35); // crown pushed toward the lean (light-seeking)
    const crownR = Ht * (ficus ? 0.42 : 0.47) * (street ? 0.8 : 1) * r.range(0.9, 1.1);
    const crownH = (Ht - forkH);
    const C = [top[0] + Math.cos(asymA) * crownR * asym, top[1] + crownH * 0.5, top[2] + Math.sin(asymA) * crownR * asym];
    const cs = Ht * (ficus ? 0.11 : 0.07) * (street ? 0.85 : 1);
    const addCluster = (p, s, brown = false) => {
      const d = [(p[0] - C[0]) / crownR, (p[1] - C[1]) / (crownH * 0.5 + 0.01), (p[2] - C[2]) / crownR];
      const l = Math.hypot(d[0], d[1] + 0.25, d[2]) || 1;
      const depth = Math.min(1, Math.hypot(...d));
      let c;
      if (ficus) { const k = r.range(0.8, 1.05); c = [k * 0.95, k, k * 0.85]; }
      else c = brown ? [r.range(0.95, 1.1), r.range(0.62, 0.75), r.range(0.4, 0.5)] : [1.05, 0.9, 0.62]; // late leaves: russet, ochre
      c = c.map((v, i) => v * (0.68 + 0.4 * depth) * [1.06, 1, 0.86][i]);
      clusters[ficus ? 'foliageFicus' : 'foliage'].push({ p, s: s * r.range(0.85, 1.15), ry: r.range(0, 6.3), rx: r.range(-0.4, 0.4), c, n: [d[0] / l, (d[1] + 0.25) / l, d[2] / l] });
    };
    const tips = [];
    const addSpray = (p, dir, s) => { tips.push(p); if (!ficus && (q > 0 || BARE)) sprays.push({ p, dir, s: s * r.range(0.8, 1.2) * (BARE ? 1.7 : 1), ry: r.range(0, 6.3), c: r.range(0.8, 1.05), n: [(p[0] - C[0]) / crownR, (p[1] - C[1]) / crownH + 0.3, (p[2] - C[2]) / crownR] }); };
    const nLimbs = ficus ? r.int(4, 6) : r.int(3, 5);
    const az0 = r.range(0, Math.PI * 2);
    const lead = [C[0] + r.range(-0.3, 0.3), y0 + Ht * 0.82, C[2] + r.range(-0.3, 0.3)];
    for (let i = 0; i < nLimbs; i++) {
      const az = az0 + i * 2.4 + r.range(-0.3, 0.3); // golden-angle spiral up the leader
      const top = lerp3(TOP, lead, i / nLimbs * (ficus ? 0.25 : r.range(0.2, 0.45)));
      const el = ficus ? r.range(0.7, 1.05) : r.range(0.45, 0.95);
      const reach = 1 + 0.45 * Math.cos(az - asymA) * asym * 2; // longer limbs on the open side
      const L1 = crownR * r.range(0.6, 0.85) * reach / Math.max(0.5, Math.sin(el)) * 0.75;
      const e1 = add3(top, dirOf(az, el), L1);
      limb(top, e1, trunkR * 0.6, trunkR * 0.3, 6, 0.3, r);
      if (ficus) addCluster(lerp3(top, e1, r.range(0.55, 0.75)), cs * 0.85);
      const nSec = q === 0 ? 2 : 3;
      for (let j = 0; j < nSec; j++) {
        const t0 = j === nSec - 1 ? 1 : r.range(0.3, 0.75);
        const s0 = lerp3(top, e1, t0);
        const az2 = az + r.range(-0.9, 0.9), el2 = Math.min(1.35, el + r.range(-0.25, 0.45));
        const L2 = crownR * r.range(0.3, 0.55);
        let e2 = add3(s0, dirOf(az2, el2), L2);
        const dx = (e2[0] - C[0]) / crownR, dy = (e2[1] - C[1]) / (crownH * 0.55), dz = (e2[2] - C[2]) / crownR, dd = Math.hypot(dx, dy, dz);
        if (dd > 1) e2 = [C[0] + dx / dd * crownR, C[1] + dy / dd * crownH * 0.55, C[2] + dz / dd * crownR];
        barkB.geom(tube(s0, e2, trunkR * 0.28, trunkR * 0.09, 4), IDM);
        if (ficus) { addCluster(e2, cs); addCluster(lerp3(s0, e2, r.range(0.45, 0.65)), cs * 0.85); }
        else {
          addSpray(e2, [e2[0] - s0[0], e2[1] - s0[1], e2[2] - s0[2]], 1.0);
          if (BARE && q > 0) addSpray(lerp3(s0, e2, 0.5), [e2[0] - s0[0], e2[1] - s0[1] + 0.5, e2[2] - s0[2]], 0.8);
        }
        const nTw = q === 0 ? 1 : ficus ? 3 : 2;
        for (let k = 0; k < nTw; k++) {
          const tw = add3(e2, dirOf(az2 + r.range(-1.2, 1.2), el2 + r.range(-0.3, 0.5)), L2 * r.range(0.4, 0.6));
          if (q > 0 && (ficus || q === 1)) barkB.geom(tube(e2, tw, trunkR * 0.09, 0.01, 3), IDM); // planes on high: the twig sprays carry it
          if (ficus) addCluster(tw, cs * r.range(0.75, 0.95));
          else {
            addSpray(tw, [tw[0] - e2[0], tw[1] - e2[1], tw[2] - e2[2]], 0.8);
            if (!BARE) for (let b = 0; b < [1, 1, 2][q]; b++) if (r.chance(q === 2 ? 0.4 : 0.6)) seeds.push({ p: [tw[0] + r.range(-0.3, 0.3), tw[1] - r.range(0.1, 0.35), tw[2] + r.range(-0.3, 0.3)], s: r.range(0.014, 0.019) });
          }
        }
      }
    }
    limb(TOP, lead, trunkR * 0.5, trunkR * 0.12, 6, 0.2, r);
    if (ficus) {
      addCluster([lead[0], y0 + Ht * 0.88, lead[2]], cs * 1.05);
      for (let i = 0; i < [8, 14, 18][q]; i++) { // dense evergreen shell
        const a = r.range(0, Math.PI * 2), u = r.range(-0.35, 0.95), sr = Math.sqrt(1 - u * u);
        addCluster([C[0] + Math.cos(a) * sr * crownR * 0.88, C[1] + u * crownH * 0.48, C[2] + Math.sin(a) * sr * crownR * 0.88], cs * 0.95);
      }
    } else {
      addSpray(lead, [0, 1, 0], 1.1);
      for (let i = 0; i < [3, 6, 8][q] && tips.length; i++) { // the few brown leaves still clinging in January, on twig tips
        const t = tips[r.int(0, tips.length - 1)];
        addCluster([t[0], t[1] - 0.1, t[2]], cs * r.range(0.4, 0.65), true);
      }
    }
    return { C, crownR };
  }
  if (!NO_TREES) for (const t of trees) {
    const { C, crownR } = makeTree(t.x, t.z, lawnY, t.kind, t.height, t.seed);
    // soft shade under the crown, offset to the shadow side, and a tight dark ring at the trunk (A8)
    contact(C[0] + SHADOW_DIR[0] * crownR * 0.3, C[2] + SHADOW_DIR[1] * crownR * 0.3, crownR * 0.95, 0.28);
    contact(t.x, t.z, 0.8, 0.45);
  }
  // street trees: mature (6–8 m) in a cast-iron grated well with a dirt centre and a steel edge (A5)
  {
    const W = 0.65; // half-size of the 1.3 m well
    const grate = [];
    for (const s of [-1, 1]) { grate.push(['metalDark', box(2 * W + 0.06, 0.03, 0.06, 0, 0.015, s * W)], ['metalDark', box(0.06, 0.03, 2 * W + 0.06, s * W, 0.015, 0)]); }
    for (let i = 0; i < 8; i++) { // radial bars between the frame and the trunk ring
      const a = i / 8 * Math.PI * 2 + Math.PI / 8, rr = 0.33, ro = W / Math.max(Math.abs(Math.cos(a)), Math.abs(Math.sin(a)));
      const cx = Math.cos(a) * (rr + ro) / 2, cz = Math.sin(a) * (rr + ro) / 2;
      grate.push(['metalDark', box(0.035, 0.025, ro - rr, cx, 0.012, cz, Math.PI / 2 - a)]);
    }
    for (const rr of [0.38]) for (let i = 0; i < 8; i++) {
      const a = i / 8 * Math.PI * 2, b = a + Math.PI / 4, ax = Math.cos(a) * rr, az = Math.sin(a) * rr, bx = Math.cos(b) * rr, bz = Math.sin(b) * rr;
      grate.push(['metalDark', box(0.03, 0.025, Math.hypot(bx - ax, bz - az), (ax + bx) / 2, 0.012, (az + bz) / 2, Math.atan2(bx - ax, bz - az))]);
    }
    for (const f of L.furniture) if (f.kind === 'streettree') {
      const seed = f.seed ?? Math.round(f.x * 100 + f.z);
      const kind = (seed % 3 === 0) ? 'plane' : 'ficus';
      if (!NO_TREES) makeTree(f.x, f.z, H.sidewalk - 0.03, kind, 6 + (seed % 100) / 50, seed, true);
      const db = B('path', GD(2)); // dirt under the grate: decomposed granite darkened by AO
      rectXZ(db, f.x - W, f.x + W, f.z - W, f.z + W, H.sidewalk + 0.002, 0.45);
      place(grate, f.x, H.sidewalk, f.z, f.heading || 0);
      contact(f.x, f.z, 1.0, 0.45);
    }
  }
  function instanced(name, geom, material, list, mtx, colorOf, cast) {
    if (!list.length) return null;
    const im = new THREE.InstancedMesh(geom, material, list.length);
    const col = new THREE.Color();
    list.forEach((c, i) => { im.setMatrixAt(i, mtx(c)); if (colorOf) im.setColorAt(i, col.setRGB(...colorOf(c))); });
    im.castShadow = cast; im.receiveShadow = true; im.name = name;
    im.computeBoundingSphere(); im.computeBoundingBox();
    group.add(im);
    return im;
  }
  for (const [name, list] of Object.entries(clusters)) {
    if (!list.length) continue;
    const m = toNode(tex.mat[name]);
    m.positionNode = windNode(0.16, 2, 9);
    // crown-shape normal, broken up per leaf spray by world-space noise
    const cDir = attribute('cDir', 'vec3');
    const pw = TSL.positionWorld;
    const jit = vec3(TSL.mx_noise_float(pw.mul(1.7)), TSL.mx_noise_float(pw.mul(1.7).add(13.1)), TSL.mx_noise_float(pw.mul(1.7).add(27.3)));
    const g = leafCluster(name);
    if (tex.bendFoliageNormals) tex.bendFoliageNormals(g, [0, 0, 0], 0.7); // rounded cluster
    m.normalNode = transformNormalToView(normalize(cDir.add(TSL.normalGeometry.mul(0.5)).add(jit.mul(0.3))));
    m.side = THREE.DoubleSide;
    const dirs = new Float32Array(list.length * 3);
    list.forEach((c, i) => dirs.set(c.n, i * 3));
    g.setAttribute('cDir', new THREE.InstancedBufferAttribute(dirs, 3));
    instanced(`${name}-clusters`, g, m, list, c => M(c.p[0], c.p[1], c.p[2], c.ry, c.s, c.s * 0.8, c.s, c.rx, 0), c => c.c, name === 'foliageFicus' || q === 2);
  }
  if (sprays.length) { // fine winter twig tier: library twig cards (or thin strips), wind, crown-bent normals, no shadow
    const m = toNode(BARE ? tex.mat.foliageBare : tex.mat.bark); m.side = THREE.DoubleSide; m.positionNode = windNode(0.14, 2, 9); m.name = 'twigTier';
    const g = twigSpray();
    if (BARE) {
      const dirs = new Float32Array(sprays.length * 3);
      sprays.forEach((c, i) => { const l = Math.hypot(...c.n) || 1; dirs.set([c.n[0] / l, c.n[1] / l, c.n[2] / l], i * 3); });
      g.setAttribute('cDir', new THREE.InstancedBufferAttribute(dirs, 3));
      if (tex.bendFoliageNormals) tex.bendFoliageNormals(g, [0, 0.2, 0], 0.6);
      m.normalNode = transformNormalToView(normalize(attribute('cDir', 'vec3').add(TSL.normalGeometry.mul(0.4))));
    }
    const up = new THREE.Vector3(0, 1, 0), qq = new THREE.Quaternion(), dv = new THREE.Vector3();
    instanced('twigSprays', g, m, sprays, c => {
      dv.set(...c.dir).normalize().lerp(up, 0.35).normalize(); qq.setFromUnitVectors(up, dv);
      qq.multiply(new THREE.Quaternion().setFromAxisAngle(up, c.ry));
      return new THREE.Matrix4().compose(new THREE.Vector3(...c.p), qq, new THREE.Vector3(c.s, c.s, c.s));
    }, c => (BARE ? [c.c, c.c, c.c] : [c.c * 0.8, c.c * 0.74, c.c * 0.66]), false);
  }
  if (seeds.length) { // hanging seed balls
    instanced('planeSeedBalls', new THREE.OctahedronGeometry(1, 0), tex.mat.wood, seeds, c => M(c.p[0], c.p[1], c.p[2], 0, c.s, c.s, c.s), () => [0.55, 0.42, 0.3], false);
  }
  // fallen leaves under the plane trees (static flecks)
  {
    const lv = B('lawnDry', GD(1));
    for (const t of trees) if (t.kind === 'plane') for (let k = 0; k < (q ? 40 : 12); k++) {
      const a = rng.range(0, 6.3), d = Math.sqrt(rng.next()) * t.height * 0.45;
      oquad(lv, t.x + Math.cos(a) * d, t.z + Math.sin(a) * d, Math.cos(a * 3), Math.sin(a * 3), 0.09, 0.07, H.lawn + 0.0015);
    }
  }

  // =====================================================================================
  // 8. Street furniture at layout.furniture positions
  // =====================================================================================
  const MODELS = {};
  // bevelled box (a 1-segment rounded box = chamfered edges that catch the light)
  // (44 triangles: 6 faces, 12 edge chamfers, 8 corner facets; a plain box on the low tier)
  const rbox = (w, h, d, x = 0, y = 0, z = 0, r = 0.015) => (q === 0 ? box(w, h, d, x, y, z) : chamferBox(w, h, d, Math.min(r, w / 3, h / 3, d / 3)).translate(x, y, z));
  // ---- one small sign atlas for street furniture (library makeSignAtlas; names via names.mjs keys) ----
  // Newspaper mastheads use names.mjs keys when the coordinator adds them (paperA..paperD); until then
  // generic, non-brand words (free rental and job papers were everywhere in 2000).
  const paper = (key, generic, bg, fg) => (NAMES[key] ? { key, style: { kind: 'painted', bg, fg } } : { text: generic, style: { kind: 'painted', bg, fg } });
  const SIGN_ENTRIES = [
    { id: 'stop', e: { text: 'STOP', aspect: 1, style: { kind: 'painted', bg: '#b3241c', fg: '#f4f1e8', font: 'Arial, Helvetica, sans-serif' } } },
    { id: 'phone', e: { text: 'TELEPHONE', aspect: 3, style: { kind: 'painted', bg: '#1f4f8f', fg: '#f4f1e8', font: 'Arial, Helvetica, sans-serif' } } },
    { id: 'newsA', e: paper('paperA', 'NEWS', '#efe9da', '#1b1b1b') },
    { id: 'newsB', e: paper('paperB', 'WEEKLY', '#c8281e', '#f4f1e8') },
    { id: 'newsC', e: paper('paperC', 'APARTMENTS', '#f2d24a', '#1f2a5a') },
    { id: 'newsD', e: paper('paperD', 'JOBS', '#2a5a9a', '#f4f1e8') },
  ];
  let roadSigns = null;
  try { if (tex.makeSignAtlas) roadSigns = tex.makeSignAtlas(SIGN_ENTRIES.map(s => s.e), { width: 512, cellH: 96, seed: 'roads' }); } catch (e) { console.warn('[roads] sign atlas', e); }
  if (roadSigns) roadSigns.material.name = 'roadSigns';
  const cellOf = id => roadSigns?.cells[SIGN_ENTRIES.findIndex(s => s.id === id)];
  /** quad facing +Z with its UVs inside an atlas cell (w × h metres, centre x,y,z) */
  function signQuad(id, w, h, x, y, z) {
    const c = cellOf(id); if (!c) return null;
    const g = new THREE.PlaneGeometry(w, h).translate(x, y, z);
    const uvA = g.attributes.uv;
    for (let i = 0; i < uvA.count; i++) uvA.setXY(i, c.u0 + (c.u1 - c.u0) * uvA.getX(i), c.v0 + (c.v1 - c.v0) * uvA.getY(i));
    g.userData.uvm = true;
    return g;
  }
  function signOct(id, r, x, y, z) { // octagonal face, cell mapped across it
    const c = cellOf(id); if (!c) return null;
    const P = [0, 0, 0], U = [0.5, 0.5], I = [];
    for (let i = 0; i < 8; i++) { const a = Math.PI / 8 + i * Math.PI / 4, px = Math.cos(a), py = Math.sin(a); P.push(px * r, py * r, 0); U.push(px * 0.5 + 0.5, py * 0.5 + 0.5); }
    for (let i = 0; i < 8; i++) I.push(0, 1 + i, 1 + (i + 1) % 8);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(Array(27).fill(0).map((_, i) => (i % 3 === 2 ? 1 : 0)), 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(U.map((v, i) => (i % 2 ? c.v0 + (c.v1 - c.v0) * v * 0.92 + (c.v1 - c.v0) * 0.04 : c.u0 + (c.u1 - c.u0) * v)), 2));
    g.setIndex(I); g.translate(x, y, z); g.userData.uvm = true;
    return g;
  }
  const sign = (id, g) => (g ? [['roadSigns', g]] : []);

  const COBRA = (y = 8.5) => new THREE.SphereGeometry(1, 8, 5, 0, Math.PI * 2, 0, Math.PI * 0.6).applyMatrix4(M(0, y, 2.25, 0, 0.27, 0.13, 0.45));
  const LENS = (y = 8.47) => new THREE.CircleGeometry(1, 10).rotateX(Math.PI / 2).applyMatrix4(M(0, y - 0.02, 2.3, 0, 0.2, 1, 0.33));
  MODELS.streetlight = [ // galvanised cobra head, arm toward +Z
    ['metalPole', cyl(0.2, 0.24, 0.45, 8, 0, 0, 0, true)],
    ['metalPole', cyl(0.07, 0.12, 8.5, 8, 0, 0, 0, true)],
    ['metalPole', tube([0, 8.15, 0], [0, 8.5, 1.9], 0.06, 0.045, 6)],
    ['metalPole', COBRA()],
    ['streetLamp', LENS()],
  ];
  MODELS.parklamp = [ // black post-top acorn lantern
    ['metalDark', cyl(0.13, 0.17, 0.55, 10)],
    ['metalDark', cyl(0.055, 0.075, 3.2, 8, 0, 0.55)],
    ['metalDark', cyl(0.12, 0.08, 0.12, 10, 0, 3.7)],
    ['streetLamp', new THREE.LatheGeometry([[0.02, 0], [0.16, 0.06], [0.21, 0.24], [0.17, 0.42], [0.06, 0.52], [0.0, 0.54]].map(p => new THREE.Vector2(...p)), 8).translate(0, 3.8, 0)],
    ['metalDark', new THREE.ConeGeometry(0.1, 0.16, 10).translate(0, 4.4, 0)],
  ];
  MODELS.meter = [ // 1990s single-head mechanical meter: grey housing, chrome dome, expiry window, coin slot
    ['metalPole', cyl(0.035, 0.04, 1.02, 6, 0, 0, 0, true)],
    ['metalDark', box(0.13, 0.06, 0.12, 0, 1.04, 0)],
    ['metalPaint', rbox(0.19, 0.27, 0.15, 0, 1.2, 0, 0.03)],
    ['metalPole', new THREE.SphereGeometry(0.095, 6, 2, 0, Math.PI * 2, 0, Math.PI / 2).applyMatrix4(M(0, 1.33, 0, 0, 1, 0.75, 0.85))],
    ['glass', box(0.12, 0.07, 0.02, 0, 1.36, 0.06)],
    ['metalDark', box(0.1, 0.05, 0.02, 0, 1.24, 0.08)],
  ];
  MODELS.hydrant = [
    ['trim', cyl(0.17, 0.19, 0.08, 10)],
    ['trim', cyl(0.13, 0.14, 0.5, 10, 0, 0.08)],
    ['trim', cyl(0.16, 0.16, 0.05, 10, 0, 0.5)],
    ['paintYellow', new THREE.SphereGeometry(0.15, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 0.58, 0)],
    ['paintYellow', cyl(0.03, 0.03, 0.06, 6, 0, 0.72)],
    ['trim', tube([-0.2, 0.42, 0], [0.2, 0.42, 0], 0.05, 0.05, 8, false)],
    ['trim', tube([0, 0.36, 0], [0, 0.36, 0.2], 0.065, 0.065, 8, false)],
    ['metalDark', cyl(0.035, 0.035, 0.03, 5, -0.22, 0.4, 0)], ['metalDark', cyl(0.035, 0.035, 0.03, 5, 0.22, 0.4, 0)],
  ];
  const NEWS_IDS = ['newsA', 'newsB', 'newsC', 'newsD'];
  const NEWS_PAINT = ['paintBlue', 'paintRed', 'paintYellow', 'paintGreen'];
  const newsbox = (c, id) => [ // coin-op news rack: window, masthead, coin box, pull handle, legs
    [c, rbox(0.5, 0.62, 0.42, 0, 0.66, 0, 0.025)],
    [c, rbox(0.52, 0.05, 0.44, 0, 0.995, 0, 0.012)],
    ['metalDark', rbox(0.42, 0.34, 0.02, 0, 0.69, 0.205, 0.01)],
    ['glass', box(0.37, 0.28, 0.01, 0, 0.69, 0.214)],
    ['metalDark', rbox(0.16, 0.1, 0.08, 0.13, 1.065, 0.11, 0.012)],        // coin box
    ['metalPole', box(0.03, 0.006, 0.01, 0.13, 1.09, 0.152)],               // coin slot
    ['metalPole', tube([-0.12, 0.5, 0.23], [0.12, 0.5, 0.23], 0.01, 0.01, 4, false)], // pull handle
    ['metalDark', box(0.48, 0.05, 0.4, 0, 0.31, 0)],
    ...[[-0.2, -0.16], [0.2, -0.16], [-0.2, 0.16], [0.2, 0.16]].map(([a, b]) => ['metalDark', box(0.035, 0.3, 0.035, a, 0.15, b)]),
    ...sign(id, signQuad(id, 0.44, 0.1, 0, 0.93, 0.212)),
  ];
  MODELS.payphone = [ // 2000 street payphone on a pedestal: hood, handset on the hook, keypad, shelf, sign
    ['metalDark', rbox(0.12, 1.1, 0.12, 0, 0.55, -0.05, 0.02)],
    ['metalDark', rbox(0.3, 0.05, 0.3, 0, 0.025, -0.05, 0.01)],
    ['metalPaint', rbox(0.38, 0.62, 0.22, 0, 1.38, 0, 0.03)],
    ['metalPole', rbox(0.3, 0.5, 0.02, 0, 1.4, 0.115, 0.01)],              // brushed steel face
    ['metalDark', rbox(0.11, 0.14, 0.015, 0.06, 1.38, 0.128, 0.005)],      // keypad
    ['metalDark', box(0.06, 0.012, 0.01, 0.06, 1.56, 0.128)],               // coin slot
    ['metalDark', rbox(0.06, 0.26, 0.07, -0.13, 1.42, 0.15, 0.025)],       // handset
    ['metalDark', rbox(0.08, 0.06, 0.08, -0.13, 1.56, 0.15, 0.02)], ['metalDark', rbox(0.08, 0.06, 0.08, -0.13, 1.28, 0.15, 0.02)],
    ['metalPole', tube([-0.13, 1.26, 0.15], [-0.15, 1.12, 0.13], 0.009, 0.009, 4)], // armoured cord
    ['metalPaint', rbox(0.36, 0.03, 0.16, 0, 1.06, 0.15, 0.01)],           // directory shelf
    ['metalPaint', rbox(0.58, 0.06, 0.44, 0, 1.95, 0.05, 0.015)],          // hood
    ['metalPaint', rbox(0.04, 0.55, 0.38, -0.28, 1.65, 0.05, 0.012)], ['metalPaint', rbox(0.04, 0.55, 0.38, 0.28, 1.65, 0.05, 0.012)],
    ...sign('phone', signQuad('phone', 0.54, 0.16, 0, 2.08, 0.27)),
    ['metalPaint', rbox(0.58, 0.2, 0.04, 0, 2.08, 0.245, 0.01)],
  ];
  MODELS.mailbox = [
    ['paintBlue', rbox(0.48, 0.72, 0.5, 0, 0.62, 0, 0.03)],
    ['paintBlue', new THREE.CylinderGeometry(0.25, 0.25, 0.48, 10, 1, false, 0, Math.PI).rotateZ(Math.PI / 2).rotateY(Math.PI / 2).translate(0, 0.98, 0).applyMatrix4(M(0, 0, 0, Math.PI / 2))],
    ['metalDark', rbox(0.38, 0.08, 0.05, 0, 0.96, 0.24, 0.01)],             // pull-down chute
    ['metalPole', tube([-0.1, 0.92, 0.27], [0.1, 0.92, 0.27], 0.01, 0.01, 4, false)],
    ['trim', box(0.3, 0.12, 0.005, 0, 0.7, 0.253)],                          // collection-times plate
    ...[[-0.2, -0.2], [0.2, -0.2], [-0.2, 0.2], [0.2, 0.2]].map(([a, b]) => ['paintBlue', box(0.05, 0.26, 0.05, a, 0.13, b)]),
  ];
  MODELS.trashcan = [ // SF green steel litter can: ribbed body, banded rim, domed lid with a push flap
    ['paintGreen', new THREE.LatheGeometry([[0.0, 0], [0.25, 0], [0.27, 0.05], [0.28, 0.75], [0.3, 0.8], [0.0, 0.8]].map(p => new THREE.Vector2(...p)), 12)],
    ...Array.from({ length: 10 }, (_, i) => { const a = i / 10 * Math.PI * 2; return ['paintGreen', box(0.04, 0.62, 0.025, Math.sin(a) * 0.285, 0.42, Math.cos(a) * 0.285, a)]; }),
    ['metalDark', cyl(0.3, 0.3, 0.05, 12, 0, 0.76)],
    ['metalDark', cyl(0.27, 0.26, 0.05, 12, 0, 0)],
    ['paintGreen', new THREE.SphereGeometry(0.3, 12, 5, 0, Math.PI * 2, 0, Math.PI / 2).applyMatrix4(M(0, 0.8, 0, 0, 1, 0.55, 1))],
    ['metalDark', rbox(0.26, 0.1, 0.06, 0, 0.88, 0.25, 0.015)],
  ];
  MODELS.busstop = [ // open side faces +Z (the street)
    ...[[-1.8, -0.7], [1.8, -0.7], [-1.8, 0.55], [1.8, 0.55]].map(([x, z]) => ['metalPole', cyl(0.045, 0.045, 2.55, 8, x, 0, z)]),
    ['metalPaint', rbox(3.9, 0.1, 1.65, 0, 2.6, -0.05, 0.03)],
    ['metalPaint', rbox(3.95, 0.16, 0.06, 0, 2.55, 0.78, 0.02)],
    ['glass', box(3.5, 1.9, 0.03, 0, 1.25, -0.7)],
    ['glass', box(0.03, 1.9, 1.15, -1.8, 1.25, -0.1)],
    ['metalPaint', rbox(0.12, 1.95, 1.25, 1.8, 1.25, -0.1, 0.02)],
    ['metalDark', rbox(2.2, 0.05, 0.38, 0, 0.47, -0.45, 0.015)],
    ['metalDark', box(0.05, 0.45, 0.05, -0.9, 0.23, -0.45)], ['metalDark', box(0.05, 0.45, 0.05, 0.9, 0.23, -0.45)],
    ['metalPole', cyl(0.035, 0.035, 2.9, 6, 2.6, 0, 0.6)],
    ['paintYellow', rbox(0.04, 0.45, 0.35, 2.6, 2.6, 0.6, 0.01)],
  ];
  MODELS.stopsign = [
    ['metalPole', cyl(0.03, 0.03, 2.45, 6)],
    ['metalPole', new THREE.CylinderGeometry(0.39, 0.39, 0.012, 8).rotateX(Math.PI / 2).rotateZ(Math.PI / 8).translate(0, 2.2, 0.03)],
    ...(cellOf('stop') ? sign('stop', signOct('stop', 0.38, 0, 2.2, 0.038)) : [['paintRed', new THREE.CylinderGeometry(0.37, 0.37, 0.016, 8).rotateX(Math.PI / 2).rotateZ(Math.PI / 8).translate(0, 2.2, 0.04)]]),
  ];
  // SP outer sidewalk: wooden utility poles carry the cobra heads and the overhead wires
  const SPPOLE_H = 11;
  MODELS.utilitypole = [
    ['wood', cyl(0.12, 0.17, SPPOLE_H, 7)],
    ['wood', box(0.1, 0.1, 2.4, 0, SPPOLE_H - 0.5, 0.3)],
    ['wood', box(0.09, 0.09, 1.8, 0, SPPOLE_H - 1.3, 0.2)],
    ...[-0.75, 0.3, 1.35].map(z => ['trim', cyl(0.035, 0.045, 0.14, 6, 0, SPPOLE_H - 0.45, z)]),
    ['metalPole', tube([0, 7.9, 0.1], [0, 8.3, 1.9], 0.05, 0.04, 6)],
    ['metalPole', COBRA(8.3)],
    ['streetLamp', LENS(8.27)],
    ['metalDark', box(0.16, 0.05, 0.05, 0, 7.0, 0.1)],
  ];
  const transformerCan = [['metalPaint', cyl(0.28, 0.28, 0.9, 10, 0, SPPOLE_H - 2.6, -0.45)], ['metalPaint', cyl(0.3, 0.3, 0.06, 10, 0, SPPOLE_H - 1.7, -0.45)]];
  MODELS.streetlightFar = [ // context ring: same silhouette, fewer sides
    ['metalPole', cyl(0.07, 0.12, 8.5, 5, 0, 0, 0, true)],
    ['metalPole', tube([0, 8.15, 0], [0, 8.5, 1.9], 0.06, 0.045, 4)],
    ['metalPole', new THREE.SphereGeometry(1, 6, 3, 0, Math.PI * 2, 0, Math.PI * 0.6).applyMatrix4(M(0, 8.5, 2.25, 0, 0.27, 0.13, 0.45))],
    ['streetLamp', new THREE.CircleGeometry(1, 6).rotateX(Math.PI / 2).applyMatrix4(M(0, 8.45, 2.3, 0, 0.2, 1, 0.33))],
  ];
  const CAST_MODELS = { streetlight: castPoles(MODELS.streetlight), parklamp: castPoles(MODELS.parklamp), utilitypole: castPoles(MODELS.utilitypole) };
  const CONTACT_R = { streetlight: [0.6, 0.55], parklamp: [0.5, 0.55], meter: [0.3, 0.5], hydrant: [0.42, 0.6], newsbox: [0.45, 0.65], payphone: [0.5, 0.55],
    mailbox: [0.5, 0.65], trashcan: [0.5, 0.65], busstop: [1.2, 0.45, 2], stopsign: [0.25, 0.45] };
  // only lights on the play area's own sidewalks cast; the far (context) side of the outer streets does not
  const inPlay = (x, z) => Math.abs(x) < BLOCK.x + STREET.propertyOffset && Math.abs(z) < BLOCK.z + STREET.propertyOffset;
  const spPoles = [];
  let newsI = 0;
  for (const f of L.furniture) {
    const y = L.groundHeight(f.x, f.z);
    if (f.kind === 'streetlight') {
      const d = L.stadiumDist(f.x, f.z);
      if (Math.abs(f.x) < BLOCK.x && Math.abs(f.z) < BLOCK.z && d > ROUT && d < RP) {
        place(CAST_MODELS.utilitypole, f.x, H.sidewalk, f.z, f.heading);
        if (spPoles.length % 3 === 1) place(transformerCan, f.x, H.sidewalk, f.z, f.heading);
        spPoles.push(f);
      } else place(inPlay(f.x, f.z) ? CAST_MODELS.streetlight : Math.abs(f.x) < CTX_X && Math.abs(f.z) < CTX_Z ? MODELS.streetlight : MODELS.streetlightFar, f.x, H.sidewalk, f.z, f.heading);
    } else if (f.kind === 'parklamp') place(CAST_MODELS.parklamp, f.x, H.sidewalk, f.z, f.heading);
    else if (f.kind === 'newsbox') { const k = newsI++; place(newsbox(NEWS_PAINT[k % 4], NEWS_IDS[(k * 3 + 1) % 4]), f.x, y, f.z, f.heading); }
    else if (MODELS[f.kind]) place(MODELS[f.kind], f.x, H.sidewalk, f.z, f.heading);
    const cr = CONTACT_R[f.kind];
    if (cr) contact(f.x, f.z, cr[0], cr[1], -f.heading, cr[2] || 1);
  }
  // wires between consecutive SP poles + service drops to the facades
  {
    const wb = B('metalDark', { wire: 1 }); // thin cables: own non-shadow-casting bucket
    const order = spPoles.map(f => ({ f, t: stadT(f.x, f.z) })).sort((a, b) => a.t - b.t);
    const local = (f, lx, ly, lz) => { const c = Math.cos(f.heading), s = Math.sin(f.heading); return [f.x + lx * c + lz * s, H.sidewalk + ly, f.z - lx * s + lz * c]; };
    const wire = (p0, p1, sag, r) => {
      const n = [4, 6, 7][q]; let prev = p0;
      for (let i = 1; i <= n; i++) {
        const t = i / n;
        const p = [p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t - sag * 4 * t * (1 - t), p0[2] + (p1[2] - p0[2]) * t];
        wb.geom(tube(prev, p, r, r, 3), new THREE.Matrix4()); prev = p;
      }
    };
    const spanMax = 1.4 * Math.max(...spPoles.map((f, i) => Math.min(...spPoles.filter((_, j) => j !== i).map(g => Math.hypot(f.x - g.x, f.z - g.z)))));
    for (let i = 0; i < order.length; i++) {
      const a = order[i].f, b = order[(i + 1) % order.length].f;
      const dist = Math.hypot(a.x - b.x, a.z - b.z);
      if (dist > spanMax) continue;
      for (const [lz, ly, r, sag] of [[-0.75, SPPOLE_H - 0.38, 0.015, 0.55], [0.3, SPPOLE_H - 0.38, 0.015, 0.55], [1.35, SPPOLE_H - 0.38, 0.015, 0.6], [0.1, 7.0, 0.024, 0.8], [0.1, 6.6, 0.018, 0.9]])
        wire(local(a, 0, ly, lz), local(b, 0, ly, lz), sag * dist / 34, r);
    }
    for (const f of spPoles) {
      if (Math.abs(f.x) > S) continue;
      for (const k of [-1, 1]) {
        const tx = Math.cos(f.heading), tz = -Math.sin(f.heading); // pole-local +X in world
        const along = k * rng.range(5, 10);
        const side = Math.sign(f.z);
        const end = [f.x + tx * along, rng.range(5.4, 6.6), side * RP];
        wire(local(f, 0, 6.8, 0.1), end, 0.35, 0.009);
      }
    }
  }
  /** parametric position (0..1) of a point around the South Park loop, in layout.stadiumPoint order (B1) */
  function stadT(x, z) {
    const r = L.stadiumDist(x, z), n = Math.ceil(L.stadiumLength(r) / 0.25);
    let best = 0, bd = Infinity;
    for (let i = 0; i < n; i++) { const p = L.stadiumPoint(r, i / n), d = (p.x - x) ** 2 + (p.z - z) ** 2; if (d < bd) { bd = d; best = i / n; } }
    return best;
  }

  // =====================================================================================
  // 9. Traffic and pedestrian signals (instanced lenses, TSL emissive per instance)
  // =====================================================================================
  const lamps = []; // {x,y,z,h, sig, group:'ns'|'ew', kind:'r'|'y'|'g'|'ped'}
  const lampColor = { r: [1, 0.06, 0.03], y: [1, 0.5, 0.04], g: [0.1, 1, 0.5], walk: [0.95, 0.95, 0.9], hand: [1, 0.35, 0.04] };
  const housing = B('signalHousing', CAST);
  const poleB = B('metalPole', CAST);
  function head(x, y, z, h, sigIdx, grp) { // 3-lamp vehicle head, faces heading h, top at y
    const m = M(x, y, z, h);
    housing.geom(box(0.36, 1.05, 0.26, 0, -0.52, 0), m);
    housing.geom(box(0.56, 1.25, 0.03, 0, -0.52, -0.15), m); // backplate
    ['r', 'y', 'g'].forEach((k, i) => {
      const ly = -0.2 - i * 0.33;
      housing.geom(new THREE.CylinderGeometry(0.15, 0.15, 0.22, 10, 1, true, -Math.PI / 2, Math.PI).rotateX(Math.PI / 2).translate(0, ly + 0.02, 0.22), m); // visor
      const p = new THREE.Vector3(0, ly, 0.135).applyMatrix4(m);
      lamps.push({ x: p.x, y: p.y, z: p.z, h, sig: sigIdx, grp, kind: k });
    });
  }
  function pedHead(x, y, z, h, sigIdx, grp) {
    const m = M(x, y, z, h);
    housing.geom(box(0.4, 0.42, 0.22, 0, 0, 0), m);
    housing.geom(box(0.44, 0.04, 0.2, 0, 0.22, 0.1), m);
    const p = new THREE.Vector3(0, 0, 0.115).applyMatrix4(m);
    lamps.push({ x: p.x, y: p.y, z: p.z, h, sig: sigIdx, grp, kind: 'ped' });
  }
  L.signals.forEach((sg, si) => {
    const zSt = streets.find(s => s.axis === 'z' && s.at === sg.x), xSt = streets.find(s => s.axis === 'x' && s.at === sg.z);
    for (const s of [zSt, xSt]) {
      if (!s) continue;
      const grp = s.axis === 'z' ? 'ns' : 'ew';
      const dirs = s.oneWay ? [s.flow] : [1, -1];
      for (const t of dirs) {
        const T = s.axis === 'z' ? [0, t] : [t, 0];
        const R = [-T[1], T[0]];
        const far = HW + 3.9, side = HW + 0.7;
        const px = sg.x + R[0] * side + T[0] * far, pz = sg.z + R[1] * side + T[1] * far;
        const hFace = Math.atan2(-T[0], -T[1]);
        const armY = 5.9;
        poleB.geom(cyl(0.12, 0.16, 6.3, 10), M(px, H.sidewalk, pz));
        poleB.geom(cyl(0.22, 0.26, 0.3, 10), M(px, H.sidewalk, pz)); contact(px, pz, 0.7, 0.55);
        const reach = s.oneWay ? side + 0.6 : side - LANE * 0.5 + 0.4;
        const ex = px - R[0] * reach, ez = pz - R[1] * reach;
        poleB.geom(tube([px, H.sidewalk + armY, pz], [ex, H.sidewalk + armY + 0.25, ez], 0.11, 0.06, 8), new THREE.Matrix4());
        poleB.geom(tube([px, H.sidewalk + armY + 0.9, pz], [px - R[0] * reach * 0.45, H.sidewalk + armY + 0.1, pz - R[1] * reach * 0.45], 0.025, 0.025, 4), new THREE.Matrix4());
        const offs = s.oneWay ? [1.5, 0.5, -0.5] : [1.5, 0.5];
        for (const o of offs) {
          const hx = sg.x + T[0] * far + R[0] * o * LANE, hz = sg.z + T[1] * far + R[1] * o * LANE;
          head(hx, H.sidewalk + armY - 0.05, hz, hFace, si, grp);
        }
        head(px + T[0] * 0.25 - R[0] * 0.25, H.sidewalk + 3.6, pz + T[1] * 0.25 - R[1] * 0.25, hFace, si, grp);
        if (s.oneWay) { // far-left 4 m pole
          const qx = sg.x - R[0] * side + T[0] * far, qz = sg.z - R[1] * side + T[1] * far;
          poleB.geom(cyl(0.08, 0.1, 4, 8), M(qx, H.sidewalk, qz));
          head(qx, H.sidewalk + 4.05, qz, hFace, si, grp);
        }
      }
    }
    // pedestrian heads on a short post at each corner
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const px = sg.x + sx * (HW + 2.6), pz = sg.z + sz * (HW + 2.6);
      poleB.geom(cyl(0.06, 0.07, 3.0, 8), M(px, H.sidewalk, pz));
      // crossing the z-street (walk along x, parallel to ew traffic) — seen from the corner across
      pedHead(px, H.sidewalk + 2.7, pz - sz * 0.0, Math.atan2(-sx, 0), si, 'ew');
      pedHead(px, H.sidewalk + 2.2, pz, Math.atan2(0, -sz), si, 'ns');
    }
  });
  const lensGeom = new THREE.CircleGeometry(0.115, 12);
  // library signalLamp: emissive = instance colour × emissiveIntensity, so one draw shows red, amber and green
  const lens = new THREE.InstancedMesh(lensGeom, tex.mat.signalLamp, lamps.length);
  lens.name = 'signalLenses';
  const lc = new THREE.Color();
  lamps.forEach((l, i) => { lens.setMatrixAt(i, M(l.x, l.y, l.z, l.h)); lens.setColorAt(i, lc.setRGB(0, 0, 0)); });
  lens.instanceColor.setUsage(THREE.DynamicDrawUsage);
  lens.computeBoundingSphere();
  group.add(lens);
  // B7: dim colours precomputed once; instanceColor is rewritten and uploaded only when a lamp changes
  const DIM = lamps.map(l => (l.kind === 'ped' ? [0.03, 0.02, 0.015] : lampColor[l.kind].map(v => v * 0.03)));
  const lampState = new Int8Array(lamps.length).fill(-1); // −1 unset, 0 dim, 1 lit
  let flash = 0;
  function updateSignals(state, dt) {
    flash += dt;
    const arr = lens.instanceColor.array, blinkOff = (flash % 1) > 0.5;
    let dirty = false;
    for (let i = 0; i < lamps.length; i++) {
      const l = lamps[i];
      const ph = state.signals?.[l.sig]?.phase || 'all-red';
      const mine = ph.startsWith(l.grp);
      let c;
      if (l.kind === 'ped') {
        const walk = mine && ph.endsWith('green');
        c = walk ? lampColor.walk : (mine && ph.endsWith('yellow') && blinkOff) ? null : lampColor.hand;
      } else {
        const on = l.kind === 'g' ? mine && ph.endsWith('green') : l.kind === 'y' ? mine && ph.endsWith('yellow') : !mine || ph === 'all-red';
        c = on ? lampColor[l.kind] : null;
      }
      const st = c === null ? 0 : c === lampColor.walk ? 2 : 1;
      if (st === lampState[i]) continue;
      lampState[i] = st; dirty = true;
      const v = c || DIM[i];
      arr[3 * i] = v[0]; arr[3 * i + 1] = v[1]; arr[3 * i + 2] = v[2];
    }
    if (dirty) lens.instanceColor.needsUpdate = true;
  }

  // =====================================================================================
  // 10. Grass: instanced blades, camera-following nested tiles, TSL wind (one draw call)
  // =====================================================================================
  // low: no blades at all (sparse blades read as green spikes); the lawn texture carries the park
  const grass = OFF.has('grass') || q === 0 ? null : buildGrass();
  function grassMask() {
    // R = blade coverage (lawn edge, path edges with blades spilling 5–8 cm over, trunks, playground,
    // bench feet), G = wear (trodden strips along paths, in front of benches, around trunks), B = clumps
    const RES = 0.2, x0 = -(S + LAWN), z0 = -LAWN, w = 2 * (S + LAWN), h = 2 * LAWN;
    const nx = Math.ceil(w / RES), nz = Math.ceil(h / RES), data = new Uint8Array(nx * nz * 4);
    const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    const pg = L.park.playground;
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const x = x0 + (i + 0.5) * RES, z = z0 + (j + 0.5) * RES;
      let cov = 1 - ss(LAWN - 0.8 + 0.15 * noise2(x * 0.7, z * 0.7), LAWN - 0.3, L.stadiumDist(x, z)), wear = 0;
      for (const p of L.park.paths) {
        const horiz = p.z0 === p.z1, t = horiz ? x : z, a = horiz ? z - p.z0 : x - p.x0, t0 = horiz ? p.x0 : p.z0, t1 = horiz ? p.x1 : p.z1;
        let d; // signed distance from the path edge (negative = on the path)
        if (t >= t0 && t <= t1) d = Math.abs(a) - pathEdge(p, t, Math.sign(a) || 1);
        else d = Infinity;
        if (horiz) for (const ex of [p.x0, p.x1]) d = Math.min(d, Math.hypot(x - ex, z - p.z0) - p.width * 0.75);
        if (d === Infinity) continue;
        cov *= ss(-0.08, 0.05, d + 0.03 * noise2(x * 6, z * 6)); // ragged blades spilling over the edge
        wear = Math.max(wear, 1 - ss(0.05, 0.55 + 0.35 * (noise2(x * 0.9, z * 0.9) * 0.5 + 0.5), d));
      }
      if (x > pg.x0 - 0.3 && x < pg.x1 + 0.3 && z > pg.z0 - 0.3 && z < pg.z1 + 0.3) cov *= 0;
      for (const t of trees) { const d = Math.hypot(x - t.x, z - t.z); cov *= ss(0.3, 0.75, d); wear = Math.max(wear, 1 - ss(0.5, 1.6, d)); }
      for (const b of L.park.benches) {
        const lx = (x - b.x) / 1.4, lz = (z - b.z) / 0.85, d = Math.hypot(lx, lz);
        cov *= 0.25 + 0.75 * ss(0.35, 0.9, d); wear = Math.max(wear, 1 - ss(0.6, 1.5, d));
      }
      const clump = 0.5 + 0.35 * noise2(x * 1.6, z * 1.6) + 0.15 * noise2(x * 5.3, z * 5.3);
      const o = (j * nx + i) * 4;
      data[o] = Math.round(cov * 255); data[o + 1] = Math.round(Math.min(1, wear * (0.8 + 0.2 * noise2(x * 3, z * 3))) * 255); data[o + 2] = Math.round(Math.min(1, Math.max(0, clump)) * 255); data[o + 3] = 255;
    }
    const tex = new THREE.DataTexture(data, nx, nz, THREE.RGBAFormat);
    tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearFilter; tex.needsUpdate = true;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    return { tex, x0, z0, w, h };
  }
  function buildGrass() {
    // nested rings around the camera: [outer radius m, blades, width scale]; high 48k, medium 27k, low 14k blades.
    // Blades live only near the camera and fade (height and colour) into the lawn texture by FADE[1] m.
    const LEVELS = [null /* low: no blades */, [[4, 10000, 0.95], [8, 9000, 1.3], [13, 8000, 2]], [[4, 18000, 0.85], [8, 15000, 1.2], [15, 15000, 1.8]]][q];
    const FADE = [null, [8, 13], [9, 15]][q];
    const N = LEVELS.reduce((a, l) => a + l[1], 0);
    const g = new THREE.InstancedBufferGeometry();
    // one triangle per blade (base pair + tip): the wind bends it at the tip
    g.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0, 1, 0], 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0.5, 1], 2));
    g.setIndex([0, 1, 2]);
    const off = new Float32Array(N * 4), lv = new Float32Array(N * 2);
    const gr = ctx.rng('roads-grass');
    let i = 0, prevR = 0;
    for (const [R, n, wsc] of LEVELS) {
      for (let k = 0; k < n; k++, i++) { off.set([gr.next(), gr.next(), gr.next(), R], i * 4); lv.set([prevR, wsc], i * 2); }
      prevR = R;
    }
    g.setAttribute('gOff', new THREE.InstancedBufferAttribute(off, 4));
    g.setAttribute('gLv', new THREE.InstancedBufferAttribute(lv, 2));
    g.instanceCount = N;
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);

    const cam = uniform(new THREE.Vector2(0, 0));
    const o = attribute('gOff', 'vec4'), l = attribute('gLv', 'vec2');
    const R = o.w, T = R.mul(2);
    const camMin = cam.sub(R);
    const w = camMin.add(mod(o.xy.mul(T).sub(camMin), T)); // world xz, fixed in the world as the tile wraps
    const d = length(w.sub(cam));
    const fadeIn = smoothstep(l.x.mul(0.8), l.x.mul(1.1), d).max(l.x.lessThan(0.5).select(float(1), float(0)));
    const fadeOut = float(1).sub(smoothstep(R.mul(0.82), R, d));
    // coverage / wear / clump mask, baked once on the CPU (B3): one texture fetch per blade
    const gm = grassMask();
    const mk = texture(gm.tex, vec2(w.x.sub(gm.x0).div(gm.w), w.y.sub(gm.z0).div(gm.h))).level(0);
    const mask = mk.x, wear = mk.y, clump = mk.z;
    const farFade = float(1).sub(smoothstep(FADE[0], FADE[1], d));
    const s = mask.mul(fadeIn).mul(fadeOut).mul(farFade);
    const r1 = o.z, r2 = fract(o.z.mul(57.31)), r3 = fract(o.z.mul(131.7));
    // height: per blade, per clump (tufts), shorter where trodden
    const hgt = r2.mul(0.14).add(0.07).mul(s).mul(mix(float(0.55), float(1.45), clump)).mul(mix(float(1), float(0.4), wear))
      .mul(mix(float(0.8), float(1.15), fract(sin(w.x.mul(0.31).add(w.y.mul(0.47))).mul(4373.1))));
    const wid = l.y.mul(0.036).mul(s.sqrt());
    const ang = r1.mul(81.7);
    const ca = cos(ang), sa = sin(ang);
    const ly = positionLocal.y, lx = positionLocal.x;
    const ph = time.mul(1.9).add(w.x.mul(0.33)).add(w.y.mul(0.21));
    const gust = sin(time.mul(0.55).add(w.x.mul(0.045)).add(w.y.mul(0.03))).mul(0.5).add(0.5);
    const bend = ly.mul(ly).mul(hgt).mul(sin(ph).mul(0.18).add(gust.mul(0.45)).add(r3.sub(0.5).mul(0.5)));
    const lean = r3.sub(0.5).mul(0.6).mul(ly).mul(ly).mul(hgt);
    const pos = vec3(
      w.x.add(lx.mul(wid).mul(ca)).add(bend.mul(0.82)).add(lean.mul(sa)),
      float(H.lawn).add(ly.mul(hgt)).sub(bend.abs().mul(0.15)),
      w.y.add(lx.mul(wid).mul(sa)).add(bend.mul(0.57)).sub(lean.mul(ca)),
    );
    const m = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide, roughness: 0.85, metalness: 0 });
    m.positionNode = pos;
    // colour: January SF lawn after the rains, olive-to-yellow-green (RULEBOOK §6 lawn #5d7a3a, dry #8a8a52),
    // varied in patches across the lawn and per blade; dark at the root (self-shadowing), warm at the tip.
    const lin = c => vec3(...new THREE.Color(c).toArray()); // Color() stores linear values
    const vR = varying(r2), vP = varying(TSL.mx_noise_float(vec3(w.x.mul(0.18), 0, w.y.mul(0.18))).mul(0.5).add(0.5)), vW = varying(wear);
    const vFar = varying(smoothstep(FADE[0] * 0.6, FADE[1], d)), vW2 = varying(w);
    const GC = tex.uniforms?.grassColor ?? lin(0x5d7a3a), GD0 = tex.uniforms?.grassDryColor ?? lin(0x8a8a52);
    const base = mix(GC.mul(vec3(0.78, 0.8, 0.7)), GC.mul(vec3(1.02, 0.96, 0.82)), vP); // patchy hue across the lawn
    const dryB = mix(base, GD0, smoothstep(0.7, 1, vR).mul(0.9)); // a quarter of the blades dry, straw
    const blade = mix(dryB, mix(GD0, GD0.mul(vec3(0.85, 0.75, 0.6)), vR), smoothstep(0.15, 0.85, vW).mul(0.8)); // worn: straw / dead
    const tY = uv().y;
    // the lawn ground beneath (library lawn photo + tint, its worn/dry noise): blades take its colour at the
    // root, half of it at the tip, and all of it as they fade out, so they melt into the texture
    let ground = blade;
    const LS = tex.tex?.sets?.leafy_grass, lawnM = tex.mat.lawn;
    if (LS?.c && lawnM?.color) {
      const tl = typeof tex.tile?.lawn === 'number' ? tex.tile.lawn : LS.tile ?? 1;
      ground = texture(LS.c, vW2.div(tl)).rgb.mul(vec3(...lawnM.color.toArray()));
      const pw = vec3(vW2.x, H.lawn, vW2.y);
      const wn = TSL.mx_noise_float(pw.mul(vec3(0.09, 0, 0.09))).add(TSL.mx_noise_float(pw.mul(0.45)).mul(0.3));
      ground = mix(ground, ground.mul(GD0).div(max(GC, vec3(0.02))), smoothstep(0.25, 0.6, wn).mul(0.8));
    }
    const root = mix(ground.mul(0.85), blade.mul(0.5), 0.3);
    const tip = mix(blade.mul(vec3(1.1, 1.06, 0.82)), ground.mul(1.2), 0.5);
    m.colorNode = mix(mix(root, tip, pow(tY, 0.8)), ground, vFar);
    m.roughnessNode = float(0.8);
    // blade-facing normal tilted up: lit by the sun from the side, not flooded by the blue sky dome
    const vN = varying(normalize(vec3(sa.negate().mul(0.55), 0.8, ca.mul(0.55))));
    m.normalNode = transformNormalToView(vN);
    const mesh = new THREE.Mesh(g, m);
    mesh.name = 'grass'; mesh.frustumCulled = false; mesh.receiveShadow = true;
    group.add(mesh);
    return { mesh, cam, maxR: LEVELS[LEVELS.length - 1][0], maskTex: gm.tex };
  }

  // =====================================================================================
  finalizeBuckets();
  if (contactB.I.length) {
    const cm = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 });
    cm.name = 'contactAO';
    cm.colorNode = vec3(0.025, 0.022, 0.018);
    const dd = length(uv().sub(0.5)).mul(2);
    cm.opacityNode = pow(float(1).sub(smoothstep(0.1, 1, dd)), 1.6).mul(attribute('color', 'vec3').x);
    addWaterMesh(contactB, cm, 'contactAO');
  }
  group.userData.lampMaterial = tex.mat.streetLamp;
  group.userData.steamVents = steam;
  group.userData.steamEmitters = steam;
  group.userData.driveways = driveways;
  group.userData.curbConflicts = curbConflicts;
  group.userData.chunks = [...new Set(group.children.map(c => c.name.split(':')[1]).filter(Boolean))];
  group.userData.stats = group.children.filter(o => o.isMesh).map(o => {
    const g = o.geometry, t = (g.index ? g.index.count : g.attributes.position.count) / 3;
    const n = o.isInstancedMesh ? o.count : g.isInstancedBufferGeometry ? g.instanceCount : 1;
    return [o.name, Math.round(t * n), o.castShadow ? 1 : 0];
  }).sort((a, b) => b[1] - a[1]);

  return {
    group,
    /** free everything this module created; library materials (tex.mat, cached tex.asphaltTracks) and textures are left alone */
    dispose() {
      const shared = new Set([...Object.values(tex.mat), ...libOwned]), mats = new Set(), texs = new Set();
      group.traverse(o => {
        if (!o.isMesh) return;
        o.geometry?.dispose();
        for (const m of [].concat(o.material)) if (m && !shared.has(m)) mats.add(m);
        if (o.isInstancedMesh) o.dispose?.();
      });
      for (const m of mats) m.dispose();
      if (grass?.maskTex) texs.add(grass.maskTex);
      if (roadSigns) { texs.add(roadSigns.texture); if (roadSigns.material.emissiveMap) texs.add(roadSigns.material.emissiveMap); }
      for (const t of texs) t.dispose();
      group.removeFromParent();
    },
    update(state, dt) {
      updateSignals(state, dt);
      const c = ctx.camera.position;
      if (grass) grass.cam.value.set(c.x, c.z);
      if (grass) grass.mesh.visible = L.stadiumDist(c.x, c.z) < LAWN + grass.maxR && c.y < grass.maxR * 1.5;
    },
  };
}

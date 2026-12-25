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
import * as TSL from 'three/tsl';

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
const DASH = 3, GAP = 9;     // SF lane dashes (10 ft / 30 ft)
const Y_MARK = 0.004, Y_PATCH = 0.002, Y_GUTTER = 0.0015;
const WORLD_EDGE = 700;      // how far the street grid is drawn before fog takes over

export async function build(ctx) {
  const { THREE, layout: L, tex } = ctx;
  const q = ctx.quality === 'low' ? 0 : ctx.quality === 'medium' ? 1 : 2;
  const rng = ctx.rng('roads');
  const { STREET, SP, BLOCK, H, streets } = L;
  const HW = STREET.halfWidth, SWALK = STREET.sidewalk, LANE = STREET.lane, PARK = STREET.parking;
  const group = new THREE.Group();
  group.name = 'roads';

  // =====================================================================================
  // Materials: tex.mat.<name> only. Variants are TSL node clones (AO vertex colours, decal
  // depth offset, wind, wetness); textures are shared with the library.
  // =====================================================================================
  const matCache = new Map();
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
  function mat(name, v = {}) {
    const key = name + JSON.stringify(v);
    if (matCache.has(key)) return matCache.get(key);
    const src = tex.mat[name];
    let m = src;
    const needDecal = v.decal && !src.polygonOffset;
    if (v.ao || needDecal || v.wind) {
      m = toNode(src);
      if (v.ao) m.vertexColors = true;
      if (needDecal) { m.polygonOffset = true; m.polygonOffsetFactor = -1; m.polygonOffsetUnits = -v.decal; }
      if (v.wind) m.positionNode = windNode(...v.wind);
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
  const COARSE = new Set(['markWhite', 'gutter', 'lotPaving', 'asphaltPatch', 'metalPole', 'streetLamp', 'metalDark', 'groundDecals']);
  const coarseOf = (name, x, z) => (!COARSE.has(name) ? 'all' : Math.abs(x) < CTX_X && Math.abs(z) < CTX_Z ? 'block' : 'ctx');
  class Bucket {
    constructor(name, v) { this.name = name; this.v = v; this.P = []; this.N = []; this.U = []; this.C = []; this.I = []; this.cast = false; }
    vert(x, y, z, nx, ny, nz, u, w, ao = 1) {
      const i = this.P.length / 3;
      this.P.push(x, y, z); this.N.push(nx, ny, nz); this.U.push(u, w); this.C.push(ao);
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
        const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
        const u = ay >= ax && ay >= az ? [v.x, v.z] : ax >= az ? [v.z, v.y] : [v.x, v.y];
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

  function finalizeBuckets() {
    for (const b of buckets.values()) {
      if (!b.I.length) continue;
      const parts = new Map();
      for (let t = 0; t < b.I.length; t += 3) {
        const a = b.I[t], c = b.I[t + 1], d = b.I[t + 2];
        const cx = (b.P[3 * a] + b.P[3 * c] + b.P[3 * d]) / 3, cz = (b.P[3 * a + 2] + b.P[3 * c + 2] + b.P[3 * d + 2]) / 3;
        const k = FINE.has(b.name) ? chunkOf(cx, cz) : coarseOf(b.name, cx, cz);
        if (!parts.has(k)) parts.set(k, []);
        parts.get(k).push(a, c, d);
      }
      for (const [k, idx] of parts) {
        const remap = new Map(); const P = [], N = [], U = [], C = [], I = [];
        for (const i of idx) {
          let j = remap.get(i);
          if (j === undefined) {
            j = P.length / 3; remap.set(i, j);
            P.push(b.P[3 * i], b.P[3 * i + 1], b.P[3 * i + 2]); N.push(b.N[3 * i], b.N[3 * i + 1], b.N[3 * i + 2]);
            U.push(b.U[2 * i], b.U[2 * i + 1]); const ao = b.C[i]; C.push(ao, ao, ao);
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
        mesh.receiveShadow = true; mesh.castShadow = b.cast;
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
  const cyl = (rt, rb, h, seg, x = 0, y = 0, z = 0, open = false) =>
    new THREE.CylinderGeometry(rt, rb, h, seg, 1, open).translate(x, y + h / 2, z);
  function tube(p0, p1, r0, r1, seg = 6, open = true) { // tapered cylinder from p0 to p1
    const d = new THREE.Vector3(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
    const len = d.length();
    const g = new THREE.CylinderGeometry(r1, r0, len, seg, 1, open);
    tmpQ.setFromUnitVectors(Y_UP, d.normalize());
    g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3((p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, (p0[2] + p1[2]) / 2), tmpQ, new THREE.Vector3(1, 1, 1)));
    return g;
  }
  // a model = list of [bucketName, geometry, variant?]; placed with a heading (model faces +Z)
  function place(model, x, y, z, h = 0, s = 1, cast = true) {
    const m = M(x, y, z, h, s, s, s);
    for (const [name, g, v] of model) { const b = B(name, v || {}); b.cast ||= cast; b.geom(g, m); }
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
  function curbStrip(b, pts) { // pts: [{x,z,nx,nz,a}] → curb profile ribbon into bucket b
    const rows = pts.map(p => {
      const top = H.curb - dep(p.x - p.nx * 0.1, p.z - p.nz * 0.1);
      let v = 0, prev = null;
      return CURB_PROFILE.map(([off, yf, nn, ny, ao]) => {
        const x = p.x + p.nx * off, z = p.z + p.nz * off, y = yf(top);
        if (prev) v += Math.hypot(off - prev[0], y - prev[1]);
        prev = [off, y];
        const l = Math.hypot(nn, ny);
        return b.vert(x, y, z, p.nx * nn / l, ny / l, p.nz * nn / l, p.a, v, ao);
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

  function curbLine(f, a0, a1) { // straight curb + gutter, with painted intervals
    const as = alongSamples(f, a0, a1);
    const paints = linePaint.get(f.id) || [];
    for (let i = 0; i + 1 < as.length; i++) {
      const mid = (as[i] + as[i + 1]) / 2;
      const p = paints.find(p => mid > p.a0 && mid < p.a1);
      curbStrip(B(p ? p.name : 'curb', G), linePts(f, [as[i], as[i + 1]]));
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

  // ---- driveways (industrial and parking lots on outer streets) and painted curbs ----
  const driveways = [];
  for (const lot of L.lots) {
    const s = L.streetById[lot.street];
    if (!s) continue;
    const cxL = (lot.x0 + lot.x1) / 2, czL = (lot.z0 + lot.z1) / 2;
    const side = Math.sign((s.axis === 'z' ? cxL : czL) - s.at);
    const c = s.at + side * HW;
    const along = s.axis === 'z' ? czL : cxL;
    const len = s.axis === 'z' ? lot.z1 - lot.z0 : lot.x1 - lot.x0;
    const f = frame(s.axis === 'z' ? 'z' : 'x', c, -side);
    if (lot.arch === 'industrial' || lot.arch === 'parking') {
      const w = lot.arch === 'parking' ? 6 : 4.4;
      const a = along + (lot.arch === 'parking' ? 0 : rng.range(-0.25, 0.25) * (len - w - 2));
      const [px, pz] = f.pt(a, 0);
      const dx = s.axis === 'z' ? side : 0, dz = s.axis === 'z' ? 0 : side;
      dips.push({ px, pz, tx: s.axis === 'z' ? 0 : 1, tz: s.axis === 'z' ? 1 : 0, dx, dz, half: w / 2, flare: 0.7, run: 1.0, depth: 0.125 });
      addDense(f.id, a - w / 2 - 1, a + w / 2 + 1);
      driveways.push({ lot: lot.id, street: s.id, x: px, z: pz, along: a, width: w, side });
    } else if (!lot.context && lot.arch === 'commercial' && rng.chance(0.4)) {
      addPaint(f.id, along - 3.5, along + 3.5, rng.chance(0.75) ? 'paintYellow' : 'paintGreen');
    }
  }
  for (const fu of L.furniture) {
    if (fu.kind !== 'hydrant' && fu.kind !== 'busstop') continue;
    const s = streets.find(s => Math.abs((s.axis === 'z' ? fu.x : fu.z) - s.at) < STREET.propertyOffset);
    if (!s) continue;
    const side = Math.sign((s.axis === 'z' ? fu.x : fu.z) - s.at), along = s.axis === 'z' ? fu.z : fu.x;
    const f = frame(s.axis === 'z' ? 'z' : 'x', s.at + side * HW, -side);
    const half = fu.kind === 'busstop' ? 9 : 1.6;
    addPaint(f.id, along - half, along + half, 'paintRed');
  }

  // ---- road surfaces ----
  const asph = B('asphalt', G);
  const asphW = B('asphaltWorn', G);
  function roadStrip(s, a0, a1) {
    const f = s.axis === 'z' ? frame('z', s.at, 1) : frame('x', s.at, 1);
    const n = Math.ceil((a1 - a0) / 40), as = [];
    for (let i = 0; i <= n; i++) as.push(a0 + (a1 - a0) * i / n);
    flatStrip(asph, linePts(f, as), [[-HW, 1], [-HW + 2.4, 1], [0, 1], [HW - 2.4, 1], [HW, 1]], () => H.road);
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
    const rp = stadPath((RIN + ROUT) / 2, 0, 4, true);
    flatStrip(asph, rp, [[-(ROUT - RIN) / 2, 1], [0, 1], [(ROUT - RIN) / 2, 1]], () => H.road);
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
  rectXZ(B('lotPaving', {}), -3000, 3000, -3000, 3000, -0.3);

  // =====================================================================================
  // 3. Markings
  // =====================================================================================
  const mW = B('markWhite', GD(4)), mY = B('markYellow', GD(4)), mX = B('crosswalk', GD(4));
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
            [p0, p1] = d(4.4, 4.85); mark(mW, f, p0, p1, o0, o1);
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
      const xs = [capEnd, BLOCK.x - 1.8].map(v => sx * v).sort((a, b) => a - b);
      mark(mY, fx, xs[0], xs[1], -0.18, -0.08); mark(mY, fx, xs[0], xs[1], 0.08, 0.18);
      for (const xc of [cw0, cw1 - 0.3]) { const a = sx * xc, b2 = sx * (xc + 0.3); mark(mW, fx, Math.min(a, b2), Math.max(a, b2), -SHW + 0.4, SHW - 0.4); }
      // traffic heading out toward the outer street keeps right: +X travel → +Z side
      const t = sx, rs = t; // rightSign for x-axis travel
      const sb = [sx * (BLOCK.x - 1.65), sx * (BLOCK.x - 1.2)].sort((a, b) => a - b);
      mark(mW, fx, sb[0], sb[1], rs > 0 ? 0.25 : -SHW + 0.4, rs > 0 ? SHW - 0.4 : -0.25);
    }
  }

  // =====================================================================================
  // 4. Wear: patches, tar snakes, manholes, storm drains, water
  // =====================================================================================
  const patchB = B('asphaltPatch', GD(2));
  const steam = [];
  const nearStreets = near;
  const inRoad = (s, a) => !crossings(s).some(c => Math.abs(a - c) < HW + 6);
  for (const s of nearStreets) {
    const f = streetFrame(s);
    for (let a = -L.STREET_EXTENT; a < L.STREET_EXTENT; a += rng.range(12, 30)) {
      if (!inRoad(s, a)) continue;
      const o = rng.range(-HW + 1, HW - 1), w = rng.range(0.8, 3), l = rng.range(1.2, 6);
      const [x, z] = f.pt(a, o);
      const ang = rng.range(-0.05, 0.05);
      const tx = s.axis === 'x' ? Math.cos(ang) : Math.sin(ang), tz = s.axis === 'x' ? Math.sin(ang) : Math.cos(ang);
      oquad(patchB, x, z, tx, tz, l / 2, w / 2, Y_PATCH);
    }
    // long utility trench patches
    for (let k = 0; k < 2; k++) {
      const a0 = rng.range(-L.STREET_EXTENT, L.STREET_EXTENT - 60), o = rng.range(-HW + 1.5, HW - 1.5);
      mark(patchB, f, a0, a0 + rng.range(25, 60), o - 0.45, o + 0.45);
    }
    // tar snakes (crack sealant) wandering across lanes
    for (let k = 0; k < 18; k++) {
      let a = rng.range(-L.STREET_EXTENT, L.STREET_EXTENT), o = rng.range(-HW + 0.5, HW - 0.5);
      let dir = rng.range(0, Math.PI * 2);
      for (let j = 0; j < 14; j++) {
        dir += rng.range(-0.7, 0.7);
        const na = a + Math.cos(dir) * 0.9, no = Math.max(-HW + 0.3, Math.min(HW - 0.3, o + Math.sin(dir) * 0.9));
        const [x0, z0] = f.pt(a, o), [x1, z1] = f.pt(na, no);
        const len = Math.hypot(x1 - x0, z1 - z0);
        oquad(patchB, (x0 + x1) / 2, (z0 + z1) / 2, (x1 - x0) / len, (z1 - z0) / len, len / 2 + 0.03, 0.035, Y_PATCH + 0.0005);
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
      if (steam.length < 4 && rng.chance(0.25) && Math.abs(a) < 140) steam.push({ x, y: 0.02, z });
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
      oquad(patchB, p.x, p.z, Math.sin(p.heading), Math.cos(p.heading), rng.range(0.8, 3), rng.range(0.5, 1.4), Y_PATCH);
    }
    for (let i = 0; i < 5; i++) { const p = L.stadiumPoint((RIN + ROUT) / 2 + rng.range(-1.5, 1.5), i / 5 + 0.07); disc(mh, p.x, p.z, 0.38, Y_MARK + 0.001); }
  }
  // storm drains (gutter grate + curb inlet) and the trickle running to them
  const drains = [];
  for (const s of nearStreets) {
    for (const side of [-1, 1]) {
      const c = s.at + side * HW;
      const f = frame(s.axis === 'z' ? 'z' : 'x', c, side);
      for (const cc of crossings(s).filter(cc => Math.abs(cc) < L.STREET_EXTENT)) {
        for (const dir of [-1, 1]) drains.push({ f, a: cc + dir * (HW + CR + 2.2), up: dir, side });
      }
      for (let a = -L.STREET_EXTENT + 30; a < L.STREET_EXTENT - 30; a += 70) if (inRoad(s, a) && rng.chance(0.6)) drains.push({ f, a, up: rng.chance(0.5) ? 1 : -1, side });
    }
  }
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const p = stadPt(ROUT, sz < 0 ? 0.5 + sx * 0.2 : 2.5 - sx * 0.2);
    drains.push({ ring: p, up: 1 });
  }
  const trickle = new Bucket('water', {});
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
    const [ix, iz] = d.f.pt(d.a, 0.004);
    inletB.geom(box(1.1, 0.07, 0.03), M(ix, 0.06, iz, tx ? 0 : Math.PI / 2));
    // trickle: a thin strip of moving water along the gutter, a stretch upstream of the drain
    if (rng.chance(0.55)) {
      const len = rng.range(6, 16), n = Math.ceil(len / 0.8);
      const rows = [];
      for (let i = 0; i <= n; i++) {
        const s = i / n, a = d.a + d.up * s * len;
        const wid = 0.06 + 0.18 * Math.sin(Math.PI * Math.min(1, s * 1.2 + 0.05)) * (1 - s * 0.6);
        const [x0, z0] = d.f.pt(a, 0.01), [x1, z1] = d.f.pt(a, 0.01 + wid);
        const alpha = Math.min(1, s * 8) * (1 - Math.pow(s, 3));
        rows.push([trickle.vert(x0, Y_MARK + 0.0015, z0, 0, 1, 0, s * len, 0, alpha), trickle.vert(x1, Y_MARK + 0.0015, z1, 0, 1, 0, s * len, wid, alpha * 0.6)]);
      }
      for (let i = 0; i < n; i++) trickle.quad(rows[i][0], rows[i + 1][0], rows[i + 1][1], rows[i][1]);
    }
  }
  // puddles: parking lanes, low corners, parking lots, park paths
  const puddleB = new Bucket('puddle', {});
  function puddle(x, z, r, y) { // library puddle: 0–1 UV quad, soft edge from its opacity node
    const a = rng.range(0, Math.PI), sx = r * rng.range(1.1, 1.6), sz = r * rng.range(0.7, 1.0);
    oquad(puddleB, x, z, Math.cos(a), Math.sin(a), sx, sz, y, true);
  }
  for (const s of nearStreets) for (let k = 0; k < 4; k++) {
    const f = streetFrame(s); const a = rng.range(-150, 150);
    if (!inRoad(s, a)) continue;
    puddle(...f.pt(a, rng.pick([-1, 1]) * (HW - rng.range(0.6, 1.6))), rng.range(0.6, 1.5), Y_MARK + 0.002);
  }
  for (const k of corners.filter(k => Math.abs(k.cx) < 140 && Math.abs(k.cz) < 100)) {
    if (!rng.chance(0.35)) continue;
    const ux = Math.cos(k.am), uz = Math.sin(k.am);
    puddle(k.C[0] + ux * (k.r + 0.9), k.C[1] + uz * (k.r + 0.9), rng.range(0.5, 0.9), Y_MARK + 0.002);
  }
  for (const l of parkingLots) for (let k = 0; k < 2; k++) puddle(rng.range(l.x0 + 3, l.x1 - 3), rng.range(l.z0 + 3, l.z1 - 3), rng.range(0.8, 1.6), H.lot + 0.004);
  for (const p of L.park.paths) puddle(p.x0 + (p.x1 - p.x0) * rng.range(0.2, 0.8), p.z0 + (p.z1 - p.z0) * rng.range(0.2, 0.8), 0.6, H.lawn + 0.006);
  addWaterMesh(trickle, tex.mat.gutterWater, 'trickle');
  addWaterMesh(puddleB, tex.mat.puddle, 'puddles');

  function addWaterMesh(b, m, name) {
    if (!b.I.length) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(b.P, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(b.N, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(b.U, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(b.C.flatMap(c => [c, c, c]), 3));
    g.setIndex(b.I); g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, m); mesh.name = name; mesh.receiveShadow = true; mesh.renderOrder = 2;
    group.add(mesh);
  }

  // ---- ageing decals from the library atlas: oil, tyre marks, gum, cracks, stains, leaves, stencils ----
  const DA = tex.atlas?.groundDecals;
  const decB = B('groundDecals');
  function decal(kind, x, z, ang, hl, hw, y) {
    if (!DA) return;
    const ids = DA.kinds[kind]; if (!ids) return;
    const [u0, v0, u1, v1] = DA.cells[ids[Math.floor(rng.next() * ids.length)]];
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
    ws.cast = true;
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
    const post = B('metalPole'); post.cast = true;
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
        oquad(patchB, (x + nx) / 2, (z + nz) / 2, (nx - x) / len, (nz - z) / len, len / 2 + 0.02, 0.03, H.lot + Y_PATCH);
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
        oquad(patchB, (x + nx) / 2, (z + nz) / 2, Math.cos(dir), Math.sin(dir), 0.42, 0.03, H.lot + Y_PATCH);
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
    const dry = B('lawnDry', GD(1));
    for (const t of trees) if (rng.chance(0.7)) blob(dry, t.x + rng.range(-1, 1), t.z + rng.range(-1, 1), t.height * 0.22, H.lawn + 0.001, 12, 0.45, 0.8, 0.95);
    for (const b of L.park.benches) blob(dry, b.x, b.z + Math.sign(-b.z) * -0.2, 1.1, H.lawn + 0.001, 10, 0.4, 0.95, 1);
    // decomposed-granite paths
    const pathB = B('path', GD(2));
    for (const p of L.park.paths) {
      const horiz = p.z0 === p.z1;
      const [x0, x1, z0, z1] = horiz ? [p.x0, p.x1, p.z0 - p.width / 2, p.z0 + p.width / 2] : [p.x0 - p.width / 2, p.x0 + p.width / 2, p.z0, p.z1];
      const n = Math.ceil((horiz ? x1 - x0 : z1 - z0) / 6);
      for (let i = 0; i < n; i++) {
        const t0 = i / n, t1 = (i + 1) / n;
        if (horiz) rectXZ(pathB, x0 + (x1 - x0) * t0, x0 + (x1 - x0) * t1, z0, z1, H.lawn + 0.002, 0.95);
        else rectXZ(pathB, x0, x1, z0 + (z1 - z0) * t0, z0 + (z1 - z0) * t1, H.lawn + 0.002, 0.95);
      }
      if (horiz) for (const ex of [p.x0, p.x1]) blob(pathB, ex, p.z0, p.width * 0.75, H.lawn + 0.002, 14, 0.15);
    }
    // playground: a sandy pad
    const pg = L.park.playground;
    rectXZ(pathB, pg.x0, pg.x1, pg.z0, pg.z1, H.lawn + 0.002, 0.9);
  }
  const lawnY = H.lawn;
  // playground equipment: steel climbing frame + slide, swing set, sandbox, low iron fence
  {
    const pg = L.park.playground, cx = (pg.x0 + pg.x1) / 2, w = pg.x1 - pg.x0, d = pg.z1 - pg.z0;
    const pipe = (b, a, c, r = 0.035) => { const bb = B(b); bb.cast = true; bb.geom(tube(a, c, r, r, 6), new THREE.Matrix4()); };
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
      ['path', box(bs - 0.15, 0.12, bs - 0.15, 0, 0.06, 0), GD(0)]];
    place(sbx, bx, y0, bz, 0, 1, false);
    // low black iron fence around the pad, open where the spine path passes
    const spine = L.park.paths.find(p => p.z0 === p.z1);
    const fence = B('metalDark'); fence.cast = true;
    const fenceH = 0.9, open = spine ? spine.width / 2 + 0.8 : 2;
    const runs = [];
    runs.push([[pg.x0, pg.z0], [pg.x1, pg.z0]], [[pg.x0, pg.z1], [pg.x1, pg.z1]]);
    for (const xx of [pg.x0, pg.x1]) runs.push([[xx, pg.z0], [xx, -open]], [[xx, open], [xx, pg.z1]]);
    for (const [[ax, az], [bx2, bz2]] of runs) {
      const len = Math.hypot(bx2 - ax, bz2 - az), n = Math.round(len / 0.22);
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
    for (const b of L.park.benches) place(bench, b.x, lawnY, b.z, b.heading);
  }
  // hedges around the cap ends of the lawn (lumpy, wind-stirred)
  {
    const hb = B('hedge', { wind: [0.03, 0.2, 1] }); hb.cast = true;
    const spine = L.park.paths.find(p => p.z0 === p.z1), gapZ = spine ? spine.width / 2 + 1 : 2.5;
    for (const sx of [-1, 1]) {
      const r = LAWN - 1.2, n = 40;
      for (let i = 0; i < n; i++) {
        const a = -Math.PI / 2 + Math.PI * (i + 0.5) / n;
        const x = sx * (S + r * Math.cos(a)), z = r * Math.sin(a);
        if (Math.abs(z) < gapZ || Math.abs(x) < S + 3) continue;
        const pg = L.park.playground;
        if (x > pg.x0 - 1 && x < pg.x1 + 1 && z > pg.z0 - 1 && z < pg.z1 + 1) continue;
        const s = rng.range(0.75, 1.05);
        const g = new THREE.IcosahedronGeometry(0.62, 1); displace(g, 0.12, i * 13.7);
        hb.geom(g, M(x, lawnY + 0.35 * s, z, -a * sx, s * 1.25, s * 0.85, s));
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
    addWaterMesh(arc, tex.mat.water, 'fountain');
    puddle(fx + 0.1, fz + 0.45, 0.55, H.lawn + 0.006);
  }

  // =====================================================================================
  // 7. Trees: branching skeletons (merged bark) + instanced leaf clusters (TSL wind)
  // =====================================================================================
  const clusterGeoms = [leafCluster(0)];
  const clusters = { foliage: [], foliageFicus: [] };
  const barkB = B('bark'); barkB.cast = true;
  function leafCluster(variant) {
    // Library foliage is a leaf-card texture (0–1 UV, alphaTest, double-sided). A cluster is a loose
    // volume of crossed cards (never a solid ball): the alpha gaps and the card edges make the silhouette
    // ragged, and a radial "volume" normal gives the soft, lit-from-the-side canopy shading.
    const r = ctx.rng('roads-leaf' + variant);
    const P = [], N = [], U = [];
    const nCards = [7, 11, 15][q];
    for (let i = 0; i < nCards; i++) {
      const u = r.range(-0.7, 1), th = r.range(0, Math.PI * 2), sr = Math.sqrt(1 - u * u), rad = r.range(0.25, 0.7);
      const c = new THREE.Vector3(sr * Math.cos(th) * rad, u * rad * 0.8, sr * Math.sin(th) * rad);
      const n = new THREE.Vector3(r.range(-1, 1), r.range(-0.4, 1), r.range(-1, 1)).normalize();
      const card = new THREE.PlaneGeometry(r.range(1.1, 1.5), r.range(0.9, 1.2));
      const m = new THREE.Matrix4().lookAt(new THREE.Vector3(), n, Math.abs(n.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : Y_UP);
      m.premultiply(new THREE.Matrix4().makeRotationAxis(n, r.range(0, 3)));
      m.setPosition(c);
      card.applyMatrix4(m);
      const g = card.toNonIndexed(), p = g.attributes.position, uu = g.attributes.uv;
      for (let k = 0; k < p.count; k++) {
        const x = p.getX(k), y = p.getY(k), z = p.getZ(k), l = Math.hypot(x, y + 0.15, z) || 1;
        const nx = x / l, ny = (y + 0.15) / l + 0.25, nz = z / l, kk = Math.hypot(nx, ny, nz);
        P.push(x, y, z); N.push(nx / kk, ny / kk, nz / kk); U.push(uu.getX(k), uu.getY(k));
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
    return g;
  }
  function makeTree(x, z, y0, kind, Ht, seed, street = false) {
    const r = ctx.rng('roads-tree' + seed);
    const ficus = kind === 'ficus';
    const trunkR = ficus ? 0.14 + Ht * 0.02 : 0.1 + Ht * 0.016;
    const forkH = Ht * (ficus ? 0.28 : 0.36) * r.range(0.85, 1.1);
    const lean = [r.range(-0.25, 0.25), r.range(-0.25, 0.25)];
    const top = [x + lean[0], y0 + forkH, z + lean[1]];
    barkB.geom(tube([x, y0 - 0.1, z], top, trunkR * 1.25, trunkR * 0.85, 8, false), new THREE.Matrix4());
    // root flare
    barkB.geom(cyl(trunkR * 0.9, trunkR * 1.7, 0.35, 8, x, y0 - 0.05, z), new THREE.Matrix4());
    const list = clusters[ficus ? 'foliageFicus' : 'foliage'];
    const nLimbs = ficus ? 4 : r.int(3, 4);
    const spread = Ht * (ficus ? 0.36 : 0.4) * (street ? 0.8 : 1);
    const base = r.range(0, Math.PI * 2);
    // plane trees in January: thinning, part-turned foliage; ficus: dense evergreen
    const tint = () => {
      if (ficus) { const k = r.range(0.85, 1.1); return [k, k * 1.02, k * 0.95]; }
      const k = r.next();
      return k < 0.5 ? [0.95, 1.05, 0.9] : k < 0.8 ? [1.1, 1.0, 0.8] : [1.05, 0.85, 0.7];
    };
    const addCluster = (p, s, shade) => { const c = tint(); list.push({ p, s: [s * r.range(0.9, 1.2), s * r.range(0.7, 0.9), s * r.range(0.9, 1.2)], ry: r.range(0, 6.3), c: c.map(v => v * shade), v: 0 }); };
    for (let i = 0; i < nLimbs; i++) {
      const a = base + i / nLimbs * Math.PI * 2 + r.range(-0.4, 0.4);
      const out = spread * r.range(0.55, 0.85), up = Ht * (ficus ? 0.26 : 0.34) * r.range(0.8, 1.1);
      const mid = [top[0] + Math.cos(a) * out, top[1] + up, top[2] + Math.sin(a) * out];
      const knee = [top[0] + Math.cos(a) * out * 0.45, top[1] + up * 0.4, top[2] + Math.sin(a) * out * 0.45];
      barkB.geom(tube(top, knee, trunkR * 0.62, trunkR * 0.45, 6), new THREE.Matrix4());
      barkB.geom(tube(knee, mid, trunkR * 0.45, trunkR * 0.28, 6), new THREE.Matrix4());
      const nSub = 2;
      for (let j = 0; j < nSub; j++) {
        const b = a + r.range(-0.9, 0.9), l2 = spread * r.range(0.35, 0.55);
        const tip = [mid[0] + Math.cos(b) * l2, mid[1] + Ht * r.range(0.08, 0.2), mid[2] + Math.sin(b) * l2];
        barkB.geom(tube(mid, tip, trunkR * 0.26, trunkR * 0.09, 5), new THREE.Matrix4());
        // twigs (planes only, so the January structure shows)
        if (!ficus && q > 0) for (let t = 0; t < 2; t++) {
          const c2 = b + r.range(-1, 1);
          barkB.geom(tube(tip, [tip[0] + Math.cos(c2) * 1.1, tip[1] + r.range(0.3, 0.9), tip[2] + Math.sin(c2) * 1.1], trunkR * 0.12, 0.015, 3), new THREE.Matrix4());
        }
        const cs = Ht * (ficus ? 0.16 : 0.11) * r.range(0.85, 1.2);
        addCluster(tip, cs, 1);
        if (r.chance(ficus ? 0.9 : 0.7)) addCluster([(mid[0] + tip[0]) / 2, (mid[1] + tip[1]) / 2 + cs * 0.3, (mid[2] + tip[2]) / 2], cs * 0.85, 0.8);
      }
    }
    // a crown cap and an inner shaded cluster
    // central leader up into the crown
    const lead = [top[0] + r.range(-0.4, 0.4), y0 + Ht * 0.8, top[2] + r.range(-0.4, 0.4)];
    barkB.geom(tube(top, lead, trunkR * 0.55, trunkR * 0.15, 6), new THREE.Matrix4());
    addCluster([lead[0], y0 + Ht * 0.86, lead[2]], Ht * (ficus ? 0.17 : 0.12), 1.05);
    addCluster([top[0], top[1] + Ht * 0.22, top[2]], Ht * (ficus ? 0.18 : 0.1), 0.6);
    if (ficus) for (let i = 0; i < 3; i++) { const a = r.range(0, 6.3); addCluster([top[0] + Math.cos(a) * spread * 0.5, top[1] + Ht * r.range(0.3, 0.5), top[2] + Math.sin(a) * spread * 0.5], Ht * 0.15, 0.85); }
  }
  for (const t of trees) makeTree(t.x, t.z, lawnY, t.kind, t.height, t.seed);
  // street trees in tree wells
  for (const f of L.furniture) if (f.kind === 'streettree') {
    const seed = f.seed ?? Math.round(f.x * 100 + f.z);
    const kind = (seed % 3 === 0) ? 'plane' : 'ficus';
    makeTree(f.x, f.z, H.sidewalk + 0.02, kind, 5 + (seed % 100) / 50, seed, true);
    const well = 0.6;
    place([['bark', box(1.15, 0.03, 1.15, 0, 0.01, 0), GD(1)], ['metalDark', box(1.25, 0.04, 0.06, 0, 0.02, -well)], ['metalDark', box(1.25, 0.04, 0.06, 0, 0.02, well)],
      ['metalDark', box(0.06, 0.04, 1.25, -well, 0.02, 0)], ['metalDark', box(0.06, 0.04, 1.25, well, 0.02, 0)],
      ['wood', cyl(0.03, 0.03, 2.2, 5, 0.25, 0, 0.1)]], f.x, H.sidewalk, f.z, f.heading || 0, 1, false);
  }
  for (const [name, list] of Object.entries(clusters)) {
    if (!list.length) continue;
    const m = mat(name, { wind: [0.18, 2, 9] });
    for (const v of [0]) {
      const items = list.filter(c => c.v === v);
      if (!items.length) continue;
      const im = new THREE.InstancedMesh(clusterGeoms[v], m, items.length);
      const col = new THREE.Color();
      items.forEach((c, i) => {
        im.setMatrixAt(i, M(c.p[0], c.p[1], c.p[2], c.ry, ...c.s));
        im.setColorAt(i, col.setRGB(...c.c));
      });
      im.castShadow = true; im.receiveShadow = true; im.name = `${name}-clusters${v}`;
      im.computeBoundingSphere();
      group.add(im);
    }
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
  MODELS.meter = [
    ['metalPole', cyl(0.035, 0.04, 1.05, 6, 0, 0, 0, true)],
    ['metalPaint', box(0.2, 0.32, 0.15, 0, 1.2, 0)],
    ['glass', new THREE.SphereGeometry(0.09, 6, 2, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 1.36, 0)],
    ['metalDark', box(0.14, 0.08, 0.02, 0, 1.24, 0.08)],
  ];
  MODELS.hydrant = [
    ['trim', cyl(0.17, 0.19, 0.08, 10)],
    ['trim', cyl(0.13, 0.14, 0.5, 10, 0, 0.08)],
    ['paintYellow', new THREE.SphereGeometry(0.15, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 0.58, 0)],
    ['paintYellow', cyl(0.03, 0.03, 0.06, 6, 0, 0.72)],
    ['trim', tube([-0.2, 0.42, 0], [0.2, 0.42, 0], 0.05, 0.05, 8, false)],
    ['trim', tube([0, 0.36, 0], [0, 0.36, 0.2], 0.065, 0.065, 8, false)],
  ];
  const newsbox = c => [
    [c, box(0.5, 0.82, 0.42, 0, 0.62, 0)],
    ['glass', box(0.4, 0.3, 0.02, 0, 0.78, 0.215)],
    ['metalDark', box(0.04, 0.22, 0.04, -0.2, 0.11, -0.16)], ['metalDark', box(0.04, 0.22, 0.04, 0.2, 0.11, -0.16)],
    ['metalDark', box(0.04, 0.22, 0.04, -0.2, 0.11, 0.16)], ['metalDark', box(0.04, 0.22, 0.04, 0.2, 0.11, 0.16)],
    ['metalDark', box(0.12, 0.08, 0.06, 0, 0.98, 0.2)],
  ];
  MODELS.payphone = [
    ['metalDark', box(0.12, 1.1, 0.12, 0, 0.55, -0.05)],
    ['metalPaint', box(0.38, 0.62, 0.22, 0, 1.38, 0)],
    ['metalPaint', box(0.56, 0.08, 0.42, 0, 1.94, 0.05)],
    ['metalPaint', box(0.04, 0.5, 0.36, -0.27, 1.65, 0.04)], ['metalPaint', box(0.04, 0.5, 0.36, 0.27, 1.65, 0.04)],
    ['metalDark', box(0.06, 0.22, 0.06, -0.12, 1.42, 0.13)],
    ['metalPole', box(0.18, 0.22, 0.02, 0.05, 1.42, 0.115)],
  ];
  MODELS.mailbox = [
    ['paintBlue', box(0.48, 0.72, 0.5, 0, 0.62, 0)],
    ['paintBlue', new THREE.CylinderGeometry(0.25, 0.25, 0.48, 10, 1, false, 0, Math.PI).rotateZ(Math.PI / 2).rotateY(Math.PI / 2).translate(0, 0.98, 0).applyMatrix4(M(0, 0, 0, Math.PI / 2))],
    ['metalDark', box(0.36, 0.05, 0.02, 0, 0.98, 0.255)],
    ...[[-0.2, -0.2], [0.2, -0.2], [-0.2, 0.2], [0.2, 0.2]].map(([a, b]) => ['paintBlue', box(0.05, 0.26, 0.05, a, 0.13, b)]),
  ];
  MODELS.trashcan = [
    ['paintGreen', new THREE.LatheGeometry([[0.0, 0], [0.25, 0], [0.27, 0.05], [0.28, 0.75], [0.3, 0.8], [0.0, 0.8]].map(p => new THREE.Vector2(...p)), 12)],
    ['paintGreen', new THREE.SphereGeometry(0.3, 12, 5, 0, Math.PI * 2, 0, Math.PI / 2).applyMatrix4(M(0, 0.8, 0, 0, 1, 0.55, 1))],
    ['metalDark', box(0.26, 0.08, 0.05, 0, 0.88, 0.26)],
  ];
  MODELS.busstop = [ // open side faces +Z (the street)
    ...[[-1.8, -0.7], [1.8, -0.7], [-1.8, 0.55], [1.8, 0.55]].map(([x, z]) => ['metalPole', cyl(0.045, 0.045, 2.55, 8, x, 0, z)]),
    ['metalPaint', box(3.9, 0.1, 1.65, 0, 2.6, -0.05)],
    ['metalPaint', box(3.95, 0.16, 0.06, 0, 2.55, 0.78)],
    ['glass', box(3.5, 1.9, 0.03, 0, 1.25, -0.7)],
    ['glass', box(0.03, 1.9, 1.15, -1.8, 1.25, -0.1)],
    ['metalPaint', box(0.12, 1.95, 1.25, 1.8, 1.25, -0.1)],
    ['metalDark', box(2.2, 0.05, 0.38, 0, 0.47, -0.45)],
    ['metalDark', box(0.05, 0.45, 0.05, -0.9, 0.23, -0.45)], ['metalDark', box(0.05, 0.45, 0.05, 0.9, 0.23, -0.45)],
    ['metalPole', cyl(0.035, 0.035, 2.9, 6, 2.6, 0, 0.6)],
    ['paintYellow', box(0.04, 0.45, 0.35, 2.6, 2.6, 0.6)],
  ];
  MODELS.stopsign = [
    ['metalPole', cyl(0.03, 0.03, 2.45, 6)],
    ['trim', new THREE.CylinderGeometry(0.4, 0.4, 0.012, 8).rotateX(Math.PI / 2).rotateZ(Math.PI / 8).translate(0, 2.2, 0.035)],
    ['paintRed', new THREE.CylinderGeometry(0.37, 0.37, 0.016, 8).rotateX(Math.PI / 2).rotateZ(Math.PI / 8).translate(0, 2.2, 0.04)],
  ];
  const signAtlas = typeof tex.makeSignAtlas === 'function' ? tryAtlas() : null;
  function tryAtlas() {
    try { return tex.makeSignAtlas([{ id: 'stop', text: 'STOP', bg: '#b8261e', fg: '#f2efe6', w: 256, h: 256, octagon: true }]); } catch { return null; }
  }
  void signAtlas;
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
  const NEWS = ['paintBlue', 'paintRed', 'paintYellow', 'paintGreen'];
  const spPoles = [];
  let newsI = 0;
  for (const f of L.furniture) {
    const y = L.groundHeight(f.x, f.z);
    if (f.kind === 'streetlight') {
      const d = L.stadiumDist(f.x, f.z);
      if (Math.abs(f.x) < BLOCK.x && Math.abs(f.z) < BLOCK.z && d > ROUT && d < RP) {
        place(MODELS.utilitypole, f.x, H.sidewalk, f.z, f.heading);
        if (spPoles.length % 3 === 1) place(transformerCan, f.x, H.sidewalk, f.z, f.heading);
        spPoles.push(f);
      } else place(MODELS.streetlight, f.x, H.sidewalk, f.z, f.heading);
    } else if (f.kind === 'newsbox') place(newsbox(NEWS[newsI++ % NEWS.length]), f.x, y, f.z, f.heading);
    else if (MODELS[f.kind]) place(MODELS[f.kind], f.x, H.sidewalk, f.z, f.heading);
  }
  // wires between consecutive SP poles + service drops to the facades
  {
    const wb = B('metalDark'); wb.cast = false;
    const order = spPoles.map(f => ({ f, t: stadT(f.x, f.z) })).sort((a, b) => a.t - b.t);
    const local = (f, lx, ly, lz) => { const c = Math.cos(f.heading), s = Math.sin(f.heading); return [f.x + lx * c + lz * s, H.sidewalk + ly, f.z - lx * s + lz * c]; };
    const wire = (p0, p1, sag, r) => {
      const n = 10; let prev = p0;
      for (let i = 1; i <= n; i++) {
        const t = i / n;
        const p = [p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t - sag * 4 * t * (1 - t), p0[2] + (p1[2] - p0[2]) * t];
        wb.geom(tube(prev, p, r, r, 3), new THREE.Matrix4()); prev = p;
      }
    };
    for (let i = 0; i < order.length; i++) {
      const a = order[i].f, b = order[(i + 1) % order.length].f;
      const dist = Math.hypot(a.x - b.x, a.z - b.z);
      if (dist > 45) continue;
      for (const [lz, ly, r, sag] of [[-0.75, SPPOLE_H - 0.38, 0.011, 0.55], [0.3, SPPOLE_H - 0.38, 0.011, 0.55], [1.35, SPPOLE_H - 0.38, 0.011, 0.6], [0.1, 7.0, 0.024, 0.8], [0.1, 6.6, 0.018, 0.9]])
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
  function stadT(x, z) { // parametric position around the loop (0..1), matching stadiumPoint order
    const Lr = L.stadiumLength(28);
    if (z < 0 && Math.abs(x) <= S) return (x + S) / Lr;
    if (x > S) { const a = Math.atan2(x - S, -z); return (2 * S + 28 * a) / Lr; }
    if (z > 0 && Math.abs(x) <= S) return (2 * S + Math.PI * 28 + (S - x)) / Lr;
    const a = Math.atan2(-(x + S), z); return (4 * S + Math.PI * 28 + 28 * a) / Lr;
  }

  // =====================================================================================
  // 9. Traffic and pedestrian signals (instanced lenses, TSL emissive per instance)
  // =====================================================================================
  const lamps = []; // {x,y,z,h, sig, group:'ns'|'ew', kind:'r'|'y'|'g'|'ped'}
  const lampColor = { r: [1, 0.06, 0.03], y: [1, 0.5, 0.04], g: [0.1, 1, 0.5], walk: [0.95, 0.95, 0.9], hand: [1, 0.35, 0.04] };
  const housing = B('signalHousing'); housing.cast = true;
  const poleB = B('metalPole'); poleB.cast = true;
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
        poleB.geom(cyl(0.22, 0.26, 0.3, 10), M(px, H.sidewalk, pz));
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
  let flash = 0;
  function updateSignals(state, dt) {
    flash += dt;
    const arr = lens.instanceColor.array;
    lamps.forEach((l, i) => {
      const ph = state.signals?.[l.sig]?.phase || 'all-red';
      const mine = ph.startsWith(l.grp);
      let c = null;
      if (l.kind === 'ped') {
        const walk = mine && ph.endsWith('green');
        const flashing = mine && ph.endsWith('yellow');
        c = walk ? lampColor.walk : (flashing && (flash % 1) > 0.5) ? null : lampColor.hand;
      } else {
        const on = l.kind === 'g' ? mine && ph.endsWith('green') : l.kind === 'y' ? mine && ph.endsWith('yellow') : !mine || ph === 'all-red';
        c = on ? lampColor[l.kind] : null;
      }
      const dim = l.kind === 'ped' ? [0.03, 0.02, 0.015] : [lampColor[l.kind][0] * 0.03, lampColor[l.kind][1] * 0.03, lampColor[l.kind][2] * 0.03];
      const v = c || dim;
      arr[3 * i] = v[0]; arr[3 * i + 1] = v[1]; arr[3 * i + 2] = v[2];
    });
    lens.instanceColor.needsUpdate = true;
  }

  // =====================================================================================
  // 10. Grass: instanced blades, camera-following nested tiles, TSL wind (one draw call)
  // =====================================================================================
  const grass = buildGrass();
  function buildGrass() {
    const LEVELS = [[[7, 17000, 1], [14, 13000, 1.5], [28, 11000, 2.3], [50, 7000, 3.6]], [[6, 11000, 1], [12, 9000, 1.6], [24, 7000, 2.6], [44, 4000, 4]], [[5, 5000, 1.1], [10, 4000, 1.8], [20, 3500, 3], [40, 2500, 4.5]]][2 - q];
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
    // keep blades on the lawn and off paths and the playground
    const sd = length(vec2(max(abs(w.x).sub(S), 0), w.y));
    let mask = float(1).sub(smoothstep(LAWN - 0.75, LAWN - 0.3, sd));
    for (const p of L.park.paths) {
      const horiz = p.z0 === p.z1;
      const [x0, x1, z0, z1] = horiz ? [p.x0, p.x1, p.z0 - p.width / 2, p.z0 + p.width / 2] : [p.x0 - p.width / 2, p.x0 + p.width / 2, p.z0, p.z1];
      const inX = smoothstep(x0 - 0.15, x0 + 0.1, w.x).mul(float(1).sub(smoothstep(x1 - 0.1, x1 + 0.15, w.x)));
      const inZ = smoothstep(z0 - 0.15, z0 + 0.1, w.y).mul(float(1).sub(smoothstep(z1 - 0.1, z1 + 0.15, w.y)));
      mask = mask.mul(float(1).sub(inX.mul(inZ)));
      if (horiz) for (const ex of [p.x0, p.x1]) mask = mask.mul(smoothstep(p.width * 0.6, p.width * 0.8, length(w.sub(vec2(ex, p.z0)))));
    }
    const pg = L.park.playground;
    mask = mask.mul(float(1).sub(smoothstep(pg.x0 - 0.2, pg.x0, w.x).mul(float(1).sub(smoothstep(pg.x1, pg.x1 + 0.2, w.x))).mul(smoothstep(pg.z0 - 0.2, pg.z0, w.y)).mul(float(1).sub(smoothstep(pg.z1, pg.z1 + 0.2, w.y)))));
    for (const t of trees) mask = mask.mul(smoothstep(0.35, 0.8, length(w.sub(vec2(t.x, t.z)))));
    const s = mask.mul(fadeIn).mul(fadeOut);
    const r1 = o.z, r2 = fract(o.z.mul(57.31)), r3 = fract(o.z.mul(131.7));
    const hgt = r2.mul(0.22).add(0.14).mul(s).mul(mix(float(0.75), float(1.15), fract(sin(w.x.mul(0.31).add(w.y.mul(0.47))).mul(4373.1))));
    const wid = l.y.mul(0.04).mul(s.sqrt());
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
    const vW = varying(w), vR = varying(r2);
    const lawnM = tex.mat.lawn;
    let tone = vec3(...new THREE.Color(lawnM.color ? lawnM.color : 0x5d7a3a).toArray());
    if (lawnM.map && lawnM.map.isTexture) tone = texture(lawnM.map, vW.mul(vec2(lawnM.map.repeat.x, lawnM.map.repeat.y))).rgb.mul(tone);
    const dryC = vec3(...new THREE.Color(0x8a8a52).toArray());
    const tone2 = mix(tone, dryC.mul(0.75), smoothstep(0.82, 1, vR).mul(0.7));
    const tY = uv().y;
    const vFar = varying(smoothstep(8, 40, d));
    const tipC = mix(tone2.mul(vec3(1.0, 0.98, 0.72)), tone2.mul(0.8), vFar);
    m.colorNode = mix(tone2.mul(mix(float(0.3), float(0.65), vFar)), tipC, pow(tY, 0.9));
    m.normalNode = transformNormalToView(normalize(vec3(0, 1, 0)));
    const mesh = new THREE.Mesh(g, m);
    mesh.name = 'grass'; mesh.frustumCulled = false; mesh.receiveShadow = true;
    group.add(mesh);
    return { mesh, cam, maxR: LEVELS[LEVELS.length - 1][0] };
  }

  // =====================================================================================
  finalizeBuckets();
  group.userData.lampMaterial = tex.mat.streetLamp;
  group.userData.steamEmitters = steam;
  group.userData.driveways = driveways;
  group.userData.chunks = [...new Set(group.children.map(c => c.name.split(':')[1]).filter(Boolean))];

  return {
    group,
    update(state, dt) {
      updateSignals(state, dt);
      const c = ctx.camera.position;
      grass.cam.value.set(c.x, c.z);
      grass.mesh.visible = L.stadiumDist(c.x, c.z) < LAWN + grass.maxR && c.y < 120;
    },
  };
}

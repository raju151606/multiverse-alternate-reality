// PEOPLE builder owns this file: pedestrians (RULEBOOK §4, §5; layer 13 life, layer 14 the year 2000).
// Plain deterministic JS: no three.js, no DOM, no wall clock, randomness only from the rng passed in.
//
// NAVIGATION: a deterministic waypoint graph built at startup from layout data, not a Recast navmesh.
// Why: createPedestrians() is synchronous (Recast needs an async wasm init), recast-navigation adds ~300 KB gz of
// wasm/JS to a 600 KB budget, and crowd agents in wasm are not guaranteed bit-identical across runs/engines.
// Every walkable route in this block is a 1-D corridor anyway (sidewalk bands, crosswalks, park paths), so a graph
// of centre lines plus a lateral lane offset per walker covers it, and the steering below keeps peds off obstacles.
//
// GRAPH (all from layout): both sidewalks of each outer street; corner nodes at the four signalled junctions joined
// by crosswalk edges (signal-controlled, with curb nodes where walkers wait); the stub mouth crossings on the 2nd/3rd
// sidewalk; the stub sidewalks; the South Park outer and park-side sidewalk rings; unmarked crossings of the loop at
// the caps where no parking slot is near; the park spine and cross paths; doors of the block's lots and
// line ends (portals) where walkers leave and re-enter the pool; "spots" (bench seats, bus stop, chat spots).
//
// STEERING: carrot on the current edge (+ the walker's own lane offset, biased to the right), separation from
// neighbours (fixed grid), soft avoidance + hard push-out of static obstacles (lots, furniture, trees, benches,
// parked cars, the bus shelter). Crossing: wait at the curb node until the matching green has time left (signals)
// or no car is near (unsignalled), and hold if a car is about to overlap. Fixed-size typed arrays, no per-step
// allocation. state.peds holds plain JSON objects, refreshed in place.
import { KINDS } from './traffic.mjs';

export const PED = { count: 150, radius: 0.28, runSpeed: 2.6 };
const KIND_MIX = { office: 0.34, dotcom: 0.26, resident: 0.2, courier: 0.08, elder: 0.07, worker: 0.05 };
const SPEED = { office: [1.3, 1.55], dotcom: [1.25, 1.6], resident: [1.1, 1.4], courier: [1.45, 1.75], elder: [0.85, 1.15], worker: [1.2, 1.45] };
const OB_R = { streetlight: 0.22, parklamp: 0.16, hydrant: 0.25, streettree: 0.4, trashcan: 0.35, mailbox: 0.35, payphone: 0.45, newsbox: 0.32, stopsign: 0.08, meter: 0.1 };
const M_OFF = 0, M_WALK = 1, M_WAIT = 2, M_SPOT = 3, M_TOSPOT = 4, M_TONODE = 5;
const T_WALK = 0, T_SIGNAL = 1, T_FREE = 2;
const FAR = 1e4;

/** Crowd fraction by time of day (minutes since midnight): a Friday in SoMa, thinning after dark. */
export function crowdFraction(m) {
  const k = [[0, 0.08], [360, 0.06], [480, 0.6], [540, 0.85], [720, 1], [1050, 1], [1100, 0.7], [1170, 0.42], [1260, 0.3], [1380, 0.15], [1440, 0.08]];
  for (let i = 1; i < k.length; i++) if (m <= k[i][0]) { const [a, va] = k[i - 1], [b, vb] = k[i]; return va + (vb - va) * (m - a) / (b - a); }
  return 0.08;
}

export function createPedestrians(layout, rng, opts = {}) {
  const { STREET, SP, BLOCK, streets, park, furniture, lots, H } = layout;
  const HW = STREET.halfWidth, WALK = HW + 2.0, CURB = HW + 0.45, S = SP.straightHalf;
  const RO = SP.outerCurb + SP.outerWalk / 2, RI = SP.lawn + SP.parkWalk / 2;
  const yAt = (x, z) => (Math.abs(x) < BLOCK.x && Math.abs(z) < BLOCK.z && layout.stadiumDist(x, z) < SP.lawn) ? H.lawn : layout.groundHeight(x, z);

  // ------------------------------------------------------------------ graph
  const nodes = [], edges = [];
  const node = (x, z, kind = 0) => {
    for (let i = 0; i < nodes.length; i++) if (Math.abs(nodes[i].x - x) < 0.4 && Math.abs(nodes[i].z - z) < 0.4) { if (kind) nodes[i].kind = kind; return i; }
    nodes.push({ x, z, kind, adj: [], spots: [] }); return nodes.length - 1;
  };
  const edge = (a, b, type = T_WALK, w = 0.7, extra = {}) => {
    if (a === b) return -1;
    const A = nodes[a], B = nodes[b], len = Math.hypot(B.x - A.x, B.z - A.z);
    const e = { a, b, type, w, len, ux: (B.x - A.x) / len, uz: (B.z - A.z) / len, sig: -1, need: 0, ...extra };
    edges.push(e); A.adj.push(edges.length - 1); B.adj.push(edges.length - 1); return edges.length - 1;
  };
  const chain = (ids, w) => { for (let i = 1; i < ids.length; i++) edge(ids[i - 1], ids[i], T_WALK, w); };

  // doors: block and context lots facing an outer street or South Park (not parking lots)
  const doors = [];
  for (const l of lots) {
    if (l.arch === 'parking') continue;
    const cx = (l.x0 + l.x1) / 2, cz = (l.z0 + l.z1) / 2;
    const off = 0.35;
    let x, z;
    const ex = l.entry ? l.entry.x : cx, ez = l.entry ? l.entry.z : cz; // the main door buildings draws (layout lot.entry)
    if (l.front === '+x') { x = l.x1 + off; z = ez; } else if (l.front === '-x') { x = l.x0 - off; z = ez; }
    else if (l.front === '+z') { x = ex; z = l.z1 + off; } else { x = ex; z = l.z0 - off; }
    if (l.street === 'southpark' && Math.abs(x) > S) continue; // wedge fronts sit off the ring
    doors.push({ x, z, street: l.street, lot: l.id });
  }

  // outer streets: both sidewalks, cut at the junctions
  const EXT = { z: BLOCK.z + 70, x: BLOCK.x + 70 };
  const busStop = furniture.find(f => f.kind === 'busstop');
  for (const s of streets) {
    const cross = streets.filter(c => c.axis !== s.axis).map(c => c.at).sort((a, b) => a - b);
    const ext = s.axis === 'z' ? EXT.z + 12 : EXT.x + 12;
    for (const side of [-1, 1]) {
      const u = s.at + side * WALK;
      const P = (a, du = 0) => s.axis === 'z' ? [u + du, a] : [a, u + du];
      const blockSide = Math.sign(-s.at) === side;
      const segs = [[-ext, cross[0] - WALK], [cross[0] + WALK, cross[1] - WALK], [cross[1] + WALK, ext]];
      for (const [a0, a1] of segs) {
        const stops = [{ a: a0, kind: a0 === -ext ? 2 : 0 }, { a: a1, kind: a1 === ext ? 2 : 0 }];
        for (let a = a0 + 12; a < a1 - 6; a += 12) stops.push({ a });
        for (const d of doors) {
          if (d.street !== s.id) continue;
          const da = s.axis === 'z' ? d.z : d.x, dd = s.axis === 'z' ? d.x : d.z;
          if (Math.sign(dd - s.at) !== side || da < a0 + 1 || da > a1 - 1) continue;
          stops.push({ a: da, door: d });
        }
        // stub mouths on the 2nd/3rd block-side sidewalk: an unmarked-by-signal crossing with curb nodes
        let stub = false;
        if (s.axis === 'z' && blockSide && a0 < 0 && a1 > 0) {
          stub = true;
          for (const sg of [-1, 1]) { stops.push({ a: sg * (SP.stub.roadHalf + 0.4), curb: sg }); stops.push({ a: sg * (SP.stub.roadHalf + 1.5), stubJoin: sg }); }
        }
        // bus shelter: the line steps behind it
        let bus = null;
        if (busStop && blockSide && s.axis === 'z' && Math.abs(busStop.x - u) < 2 && busStop.z > a0 && busStop.z < a1) {
          bus = busStop;
          for (const k of [-4, -2.2, 2.2, 4]) stops.push({ a: busStop.z + k, bus: Math.abs(k) < 3 });
        }
        stops.sort((p, q) => p.a - q.a);
        const ids = [];
        let prev = -1, prevStop = null;
        for (const st of stops) {
          if (stub && Math.abs(st.a) < SP.stub.roadHalf + 0.3) continue;
          if (bus && Math.abs(st.a - bus.z) < 2.0 && !st.bus) continue;
          const du = st.bus ? side * 1.0 : 0;
          const id = node(...P(st.a, du), st.kind || 0);
          if (st.stubJoin) nodes[id].stubJoin = st.stubJoin;
          if (prev >= 0) {
            const isStubCross = stub && prevStop?.curb === -1 && st.curb === 1;
            const narrow = (prevStop?.bus && st.bus) || (prevStop?.bus && !st.bus) || (!prevStop?.bus && st.bus);
            edge(prev, id, isStubCross ? T_FREE : T_WALK, isStubCross ? 0.9 : narrow ? 0.15 : 0.7, isStubCross ? { lat: 4.5 } : {});
          }
          if (st.door) { const dn = node(st.door.x, st.door.z, 1); edge(id, dn, T_WALK, 0.15, { door: true }); }
          if (st.bus) nodes[id].busNode = true;
          prev = id; prevStop = st; ids.push(id);
        }
      }
    }
  }
  // crosswalks at the signalled junctions
  for (const [si, sg] of layout.signals.entries()) {
    const X = sg.x, Z = sg.z;
    const Q = (sx, sz) => node(X + sx * WALK, Z + sz * WALK);
    for (const sz of [-1, 1]) { // across the street along Z (x = X): walk along x, needs 'ew' green
      const a = Q(-1, sz), b = Q(1, sz), ca = node(X - CURB, Z + sz * WALK), cb = node(X + CURB, Z + sz * WALK);
      edge(a, ca, T_WALK, 0.9); edge(ca, cb, T_SIGNAL, 1.1, { sig: si, need: 1 }); edge(cb, b, T_WALK, 0.9);
    }
    for (const sx of [-1, 1]) { // across the street along X (z = Z): walk along z, needs 'ns' green
      const a = Q(sx, -1), b = Q(sx, 1), ca = node(X + sx * WALK, Z - CURB), cb = node(X + sx * WALK, Z + CURB);
      edge(a, ca, T_WALK, 0.9); edge(ca, cb, T_SIGNAL, 1.1, { sig: si, need: 0 }); edge(cb, b, T_WALK, 0.9);
    }
  }
  // South Park rings (param s along the stadium, as layout.stadiumPoint)
  const stS = (r, x, z) => {
    const L = layout.stadiumLength(r);
    let s;
    if (Math.abs(x) <= S) s = z < 0 ? x + S : 2 * S + Math.PI * r + (S - x);
    else if (x > S) s = 2 * S + Math.atan2(x - S, -z) * r;
    else s = 4 * S + Math.PI * r + Math.atan2(-S - x, z) * r;
    return ((s % L) + L) % L / L;
  };
  const ring = (r, extraT, skip) => {
    const L = layout.stadiumLength(r), ts = [];
    for (let s = 0; s < L - 4; s += 10) ts.push({ t: s / L });
    for (const e of extraT) ts.push(e);
    ts.sort((a, b) => a.t - b.t);
    const ids = ts.map(e => { const p = layout.stadiumPoint(r, e.t); const id = node(p.x, p.z); e.id = id; return id; });
    for (let i = 0; i < ids.length; i++) {
      const a = ids[i], b = ids[(i + 1) % ids.length];
      const mx = (nodes[a].x + nodes[b].x) / 2, mz = (nodes[a].z + nodes[b].z) / 2;
      if (skip && skip(mx, mz)) continue;
      edge(a, b, T_WALK, 0.6);
    }
    return ts;
  };
  const stubZ = SP.stub.roadHalf + 1.5;
  const capX = S + Math.sqrt(RO * RO - stubZ * stubZ);
  const outerExtra = [];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) outerExtra.push({ t: stS(RO, sx * capX, sz * stubZ), stub: [sx, sz] });
  for (const d of doors) if (d.street === 'southpark') outerExtra.push({ t: stS(RO, d.x, d.z), door: d });
  // unmarked loop crossings at the caps, away from every parking slot
  const spSlots = layout.parking.filter(p => p.street === 'southpark');
  const segDist = (px, pz, ax, az, bx, bz) => { const dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz))); return Math.hypot(px - ax - dx * t, pz - az - dz * t); };
  const capCross = [];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    for (let deg = 14; deg <= 70; deg += 1) {
      const ph = deg * Math.PI / 180, cx = Math.cos(ph) * sx, cz = Math.sin(ph) * sz;
      const ax = sx * S + cx * SP.innerCurb, az = cz * SP.innerCurb, bx = sx * S + cx * SP.outerCurb, bz = cz * SP.outerCurb;
      if (spSlots.some(p => segDist(p.x, p.z, ax, az, bx, bz) < 3.4)) continue;
      capCross.push({ cx, cz, sx }); break;
    }
  }
  const innerExtra = [];
  for (const c of capCross) { innerExtra.push({ t: stS(RI, S * c.sx + c.cx * RI, c.cz * RI), cross: c }); outerExtra.push({ t: stS(RO, S * c.sx + c.cx * RO, c.cz * RO), cross: c }); }
  const spine = park.paths.find(p => p.z0 === p.z1);
  const crossPaths = park.paths.filter(p => p.x0 === p.x1);
  for (const sx of [-1, 1]) innerExtra.push({ t: stS(RI, sx * (S + RI), spine.z0), spineEnd: sx });
  for (const cp of crossPaths) for (const sz of [-1, 1]) innerExtra.push({ t: stS(RI, cp.x0, sz * RI), crossPath: cp });
  const outerTs = ring(RO, outerExtra, (x, z) => Math.abs(x) > S && Math.abs(z) < stubZ);
  const innerTs = ring(RI, innerExtra);
  for (const e of outerTs) if (e.door) edge(e.id, node(e.door.x, e.door.z, 1), T_WALK, 0.15, { door: true });
  // stub sidewalks: outer ring ↔ 2nd/3rd sidewalk
  for (const n of nodes.slice()) {
    if (!n.stubJoin) continue;
    const sx = Math.sign(n.x), sz = n.stubJoin;
    const ringId = outerTs.find(e => e.stub && e.stub[0] === sx && e.stub[1] === sz).id;
    edge(ringId, nodes.indexOf(n), T_WALK, 0.7);
  }
  // loop crossings
  for (const c of capCross) {
    const i0 = innerTs.find(e => e.cross === c).id, o0 = outerTs.find(e => e.cross === c).id;
    const ci = node(S * c.sx + c.cx * (SP.innerCurb + 0.4), c.cz * (SP.innerCurb + 0.4)), co = node(S * c.sx + c.cx * (SP.outerCurb - 0.4), c.cz * (SP.outerCurb - 0.4));
    edge(i0, ci, T_WALK, 0.4); edge(ci, co, T_FREE, 0.7, { lat: 8 }); edge(co, o0, T_WALK, 0.4);
  }
  // park: spine (stops at the east cross path: the playground sits on its east end) and cross paths
  const benchXs = [...new Set(park.benches.map(b => b.x))];
  {
    const xs = [-(S + RI), spine.x0, ...crossPaths.map(p => p.x0), ...benchXs.filter(x => x < Math.max(...crossPaths.map(p => p.x0)))].sort((a, b) => a - b);
    const ids = xs.map(x => node(x, spine.z0));
    chain(ids, 0.9);
    for (const cp of crossPaths) {
      const ids2 = [node(cp.x0, -RI), node(cp.x0, -RI / 2), node(cp.x0, spine.z0), node(cp.x0, RI / 2), node(cp.x0, RI)];
      chain(ids2, 0.6);
    }
  }
  // ------------------------------------------------------------------ spots (sit, wait, chat)
  const spots = [];
  const local = (x, z, h, lx, lz) => [x + lx * Math.cos(h) + lz * Math.sin(h), z - lx * Math.sin(h) + lz * Math.cos(h)];
  for (const b of park.benches) for (const lx of [-0.5, 0.45]) {
    const [x, z] = local(b.x, b.z, b.heading, lx, -0.06);
    let best = -1, bd = 1e9;
    nodes.forEach((n, i) => { if (Math.abs(n.z - spine.z0) < 0.1) { const d = Math.hypot(n.x - x, n.z - z); if (d < bd) { bd = d; best = i; } } });
    const sp = { x, z, y: H.lawn, heading: b.heading, pose: 'sit', node: best, occ: -1, kind: 'bench' };
    spots.push(sp); if (bd < 3.5) nodes[best].spots.push(spots.length - 1);
  }
  if (busStop) {
    const bn = nodes.findIndex(n => n.busNode && n.z > busStop.z);
    for (const [lx, lz, pose, dh] of [[-1.45, -0.4, 'wait', 0.2], [0.35, -0.42, 'sit', 0], [0.5, 1.2, 'wait', 1.35], [2.95, 0.95, 'wait', 0.85], [-2.7, 0.75, 'strap', -0.55]]) {
      const [x, z] = local(busStop.x, busStop.z, busStop.heading, lx + rng.range(-0.1, 0.1), lz + rng.range(-0.08, 0.08));
      spots.push({ x, z, y: H.sidewalk, heading: busStop.heading + dh + rng.range(-0.2, 0.2), pose: pose === 'strap' && rng.chance(0.5) ? 'stand' : pose, node: bn, occ: -1, kind: 'bus' });
      nodes[bn].spots.push(spots.length - 1);
    }
  }
  // chat pairs outside a few doors (smokers outside the lofts, two neighbours on a stoop)
  {
    const cand = edges.filter(e => e.door);
    for (let k = 0; k < 4 && cand.length; k++) {
      const e = cand.splice(Math.floor(rng.next() * cand.length), 1)[0];
      const ln = nodes[e.a].kind === 1 ? e.b : e.a, dn = ln === e.a ? e.b : e.a;
      const L = nodes[ln], D = nodes[dn], ux = (D.x - L.x) / e.len, uz = (D.z - L.z) / e.len;
      const mx = L.x + ux * e.len * 0.55, mz = L.z + uz * e.len * 0.55, px = -uz, pz = ux;
      for (const sg of [-1, 1]) spots.push({ x: mx + px * sg * 0.45, z: mz + pz * sg * 0.45, y: yAt(mx, mz), heading: Math.atan2(-px * sg, -pz * sg) + rng.range(-0.3, 0.3), pose: 'stand', node: ln, occ: -1, kind: 'chat' });
    }
  }
  const nN = nodes.length, nE = edges.length;
  const doorNodes = [], portalNodes = [];
  nodes.forEach((n, i) => { if (n.kind === 1) doorNodes.push(i); if (n.kind === 2) portalNodes.push(i); });

  // ------------------------------------------------------------------ static obstacles (grid, 4 m cells)
  const OC = 4, OG = 120, OO = OG * OC / 2; // grid covers ±240 m
  const obCells = Array.from({ length: OG * OG }, () => []);
  const ob = []; // {t:0 circle x z r | t:1 box x0 z0 x1 z1 | t:2 obb x z hw hl sin cos, soft}
  const addOb = (o, x0, z0, x1, z1) => {
    ob.push(o); const id = ob.length - 1;
    const i0 = Math.max(0, Math.floor((x0 - 1 + OO) / OC)), i1 = Math.min(OG - 1, Math.floor((x1 + 1 + OO) / OC));
    const j0 = Math.max(0, Math.floor((z0 - 1 + OO) / OC)), j1 = Math.min(OG - 1, Math.floor((z1 + 1 + OO) / OC));
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) obCells[i * OG + j].push(id);
  };
  const circle = (x, z, r, tag) => addOb({ t: 0, x, z, r, tag }, x - r, z - r, x + r, z + r);
  const obb = (x, z, hw, hl, h, tag) => { const r = Math.hypot(hw, hl); addOb({ t: 2, x, z, hw, hl, s: Math.sin(h), c: Math.cos(h), tag }, x - r, z - r, x + r, z + r); };
  for (const l of lots) if (l.arch !== 'parking') addOb({ t: 1, x0: l.x0, z0: l.z0, x1: l.x1, z1: l.z1, tag: 'lot' }, l.x0, l.z0, l.x1, l.z1);
  for (const f of furniture) if (OB_R[f.kind]) circle(f.x, f.z, OB_R[f.kind], f.kind);
  if (busStop) obb(busStop.x, busStop.z, 0.8, 1.95, busStop.heading + Math.PI / 2, 'busstop');
  for (const t of park.trees) circle(t.x, t.z, 0.5, 'tree');
  for (const b of park.benches) obb(b.x, b.z - Math.cos(b.heading) * 0.05, 0.3, 0.98, b.heading + Math.PI / 2, 'bench');
  circle(0, spine.z0 - spine.width / 2 - 0.6, 0.35, 'fountain'); // drinking fountain (roads.mjs places it by the spine)
  { const pg = park.playground; addOb({ t: 1, x0: pg.x0, z0: pg.z0, x1: pg.x1, z1: pg.z1, tag: 'playground' }, pg.x0, pg.z0, pg.x1, pg.z1); }
  let parkedAdded = false;

  // ------------------------------------------------------------------ ped arrays (fixed size)
  const N = PED.count, R = PED.radius;
  const X = new Float64Array(N), Z = new Float64Array(N), Y = new Float64Array(N), VX = new Float64Array(N), VZ = new Float64Array(N);
  const HD = new Float64Array(N), SPD = new Float64Array(N), LAT = new Float64Array(N), TMR = new Float64Array(N);
  const E = new Int32Array(N), DIR = new Int8Array(N), MODE = new Int8Array(N), SPOT = new Int32Array(N).fill(-1), PREV = new Int32Array(N).fill(-1);
  const TGTN = new Int32Array(N).fill(-1), HOLD = new Float64Array(N), STUCK = new Float64Array(N), SBEST = new Float64Array(N), LASTE = new Int32Array(N).fill(-1), FADE = new Float64Array(N).fill(1), LEAVE = new Int8Array(N);
  const peds = [];
  for (let i = 0; i < N; i++) peds.push({ id: i, x: FAR, y: -50, z: FAR, heading: 0, speed: 0, pose: 'stand', look: 0, kind: 'office', sex: 'm', h: 1.75, active: false, fade: 1 });

  const gauss = () => { let s = 0; for (let k = 0; k < 4; k++) s += rng.next(); return (s - 2) / 0.577; };
  function newPerson(i) {
    const p = peds[i];
    p.kind = rng.weighted(KIND_MIX);
    p.sex = rng.chance(p.kind === 'courier' || p.kind === 'worker' ? 0.88 : 0.56) ? 'm' : 'f';
    p.h = Math.max(1.55, Math.min(1.95, (p.sex === 'm' ? 1.77 : 1.64) + gauss() * (p.sex === 'm' ? 0.07 : 0.06)));
    p.look = Math.floor(rng.next() * 16777216);
    const sp = SPEED[p.kind]; SPD[i] = rng.range(sp[0], sp[1]) * (0.92 + 0.08 * p.h / 1.75) * rng.range(0.9, 1.1);
    LAT[i] = rng.range(-1, 1); p.active = true; FADE[i] = 1; LEAVE[i] = 0;
  }
  const edgeFrom = (e, d) => d ? edges[e].b : edges[e].a;
  const edgeTo = (e, d) => d ? edges[e].a : edges[e].b;
  function placeOnEdge(i, e, d, s) {
    const ed = edges[e], n0 = nodes[edgeFrom(e, d)], ux = d ? -ed.ux : ed.ux, uz = d ? -ed.uz : ed.uz;
    const lat = clampLat(i, ed);
    X[i] = n0.x + ux * s - uz * lat; Z[i] = n0.z + uz * s + ux * lat;
    E[i] = e; DIR[i] = d; HD[i] = Math.atan2(ux, uz); VX[i] = ux * SPD[i]; VZ[i] = uz * SPD[i];
    Y[i] = yAt(X[i], Z[i]); MODE[i] = M_WALK; PREV[i] = -1;
  }
  const clampLat = (i, ed) => Math.max(-ed.w, Math.min(ed.w, LAT[i] * ed.w + (ed.w > 0.5 ? 0.3 : 0) + (i & 1 ? 0.25 : -0.25))); // own lane: same-way walkers don't stack
  function toSpot(i, k, instant) {
    const sp = spots[k]; sp.occ = i; SPOT[i] = k;
    if (instant) { X[i] = sp.x; Z[i] = sp.z; Y[i] = sp.y; HD[i] = sp.heading; VX[i] = VZ[i] = 0; MODE[i] = M_SPOT; TMR[i] = rng.range(20, 260); }
    else { MODE[i] = M_TOSPOT; }
  }

  let activeCount = N, spawnT = 0, thinK = 0, overTarget = false;
  // ------------------------------------------------------------------ initial crowd
  {
    const w = edges.map(e => e.type ? 0 : e.door ? 0.1 : e.len * ((Math.abs(nodes[e.a].x) < BLOCK.x + 14 && Math.abs(nodes[e.a].z) < BLOCK.z + 14) ? 4 : 0.6));
    const tot = w.reduce((a, b) => a + b, 0);
    const spotOrder = spots.map((_, k) => k);
    let i = 0;
    const nSit = 11;
    for (let k = 0; k < spotOrder.length && i < N; k++) {
      const sp = spots[spotOrder[k]];
      const take = sp.kind === 'bench' ? rng.chance(spotOrder[k] % 2 ? 0.28 : 0.62) : sp.kind === 'bus' ? rng.chance(0.92) : true;
      if (!take) continue;
      newPerson(i); toSpot(i, spotOrder[k], true); i++;
    }
    // a few waiting at crosswalk curbs
    const curbEdges = edges.map((e, k) => k).filter(k => edges[k].type === T_SIGNAL);
    for (let k = 0; k < 8 && i < N; k++) {
      const e = curbEdges[Math.floor(rng.next() * curbEdges.length)], d = rng.chance(0.5) ? 1 : 0;
      newPerson(i); placeOnEdge(i, e, d, 0.05); MODE[i] = M_WAIT; VX[i] = VZ[i] = 0; i++;
    }
    for (; i < N; i++) {
      let x = rng.next() * tot, e = 0;
      for (; e < nE - 1; e++) { x -= w[e]; if (x <= 0) break; }
      newPerson(i); placeOnEdge(i, e, rng.chance(0.5) ? 1 : 0, rng.next() * edges[e].len);
      const sp0 = layout.spawn; // the first frame: nobody walking within 16 m of the player
      if (sp0 && Math.hypot(X[i] - sp0.x, Z[i] - sp0.z) < 16) i--;
    }
    // a night start begins thinned: drop walkers (not the seated / waiting) down to the time-of-day target
    const want = Math.round(N * crowdFraction(opts.minutes ?? 990));
    for (let k = N - 1; k >= 0 && activeCount > want; k--) if (MODE[k] === M_WALK) { MODE[k] = M_OFF; activeCount--; }
    for (let k = N - 1; k >= 0 && activeCount > want; k--) if (MODE[k] !== M_OFF) { if (SPOT[k] >= 0) { spots[SPOT[k]].occ = -1; SPOT[k] = -1; } MODE[k] = M_OFF; activeCount--; }
    for (let k = 0; k < N; k++) { if (MODE[k] !== M_SPOT && MODE[k] !== M_OFF) pushOut(k, true); syncOut(k); }
  }

  // ------------------------------------------------------------------ helpers
  function pushOut(i, boxes) {
    const x = X[i], z = Z[i];
    const ci = Math.floor((x + OO) / OC), cj = Math.floor((z + OO) / OC);
    if (ci < 0 || cj < 0 || ci >= OG || cj >= OG) return;
    const list = obCells[ci * OG + cj];
    let px = x, pz = z;
    for (let k = 0; k < list.length; k++) {
      const o = ob[list[k]];
      if (o.t === 0) {
        const dx = px - o.x, dz = pz - o.z, d = Math.hypot(dx, dz), m = o.r + R;
        if (d < m && d > 1e-6) { px = o.x + dx / d * m; pz = o.z + dz / d * m; }
      } else if (o.t === 1) {
        if (!boxes && o.tag !== 'lot') continue;
        const qx = Math.max(o.x0, Math.min(px, o.x1)), qz = Math.max(o.z0, Math.min(pz, o.z1));
        const dx = px - qx, dz = pz - qz, d = Math.hypot(dx, dz);
        if (d < R) {
          if (d < 1e-6) { // inside: leave by the nearest face
            const a = px - o.x0, b = o.x1 - px, c = pz - o.z0, e2 = o.z1 - pz, m = Math.min(a, b, c, e2);
            if (m === a) px = o.x0 - R; else if (m === b) px = o.x1 + R; else if (m === c) pz = o.z0 - R; else pz = o.z1 + R;
          } else { px = qx + dx / d * R; pz = qz + dz / d * R; }
        }
      } else {
        if (!boxes) continue;
        const dx = px - o.x, dz = pz - o.z;
        const lx = dx * o.c - dz * o.s, lz = dx * o.s + dz * o.c; // into the box frame (x across, z along)
        const qx = Math.max(-o.hw, Math.min(lx, o.hw)), qz = Math.max(-o.hl, Math.min(lz, o.hl));
        let ex = lx - qx, ez = lz - qz, d = Math.hypot(ex, ez), nlx = lx, nlz = lz;
        if (d < R) {
          if (d < 1e-6) { const a = o.hw - Math.abs(lx), b = o.hl - Math.abs(lz); if (a < b) nlx = Math.sign(lx || 1) * (o.hw + R); else nlz = Math.sign(lz || 1) * (o.hl + R); }
          else { nlx = qx + ex / d * R; nlz = qz + ez / d * R; }
          px = o.x + nlx * o.c + nlz * o.s; pz = o.z - nlx * o.s + nlz * o.c;
        }
      }
    }
    X[i] = px; Z[i] = pz;
  }
  function avoid(i) { // soft push from nearby circles / boxes, returned through _ax/_az
    _ax = 0; _az = 0;
    const x = X[i], z = Z[i];
    const ci = Math.floor((x + OO) / OC), cj = Math.floor((z + OO) / OC);
    if (ci < 0 || cj < 0 || ci >= OG || cj >= OG) return;
    const list = obCells[ci * OG + cj];
    for (let k = 0; k < list.length; k++) {
      const o = ob[list[k]];
      let dx, dz, d;
      if (o.t === 0) { dx = x - o.x; dz = z - o.z; d = Math.hypot(dx, dz) - o.r; }
      else if (o.t === 2) {
        const rx = x - o.x, rz = z - o.z, lx = rx * o.c - rz * o.s, lz = rx * o.s + rz * o.c;
        const qx = lx - Math.max(-o.hw, Math.min(lx, o.hw)), qz = lz - Math.max(-o.hl, Math.min(lz, o.hl));
        d = Math.hypot(qx, qz); if (d < 1e-6) continue;
        dx = qx * o.c + qz * o.s; dz = -qx * o.s + qz * o.c;
      } else continue;
      const m = d - R;
      if (m < 0.7) { const l = Math.hypot(dx, dz) || 1, f = (1 - Math.max(0, m) / 0.7) * 1.3; _ax += dx / l * f; _az += dz / l * f; }
    }
  }
  let _ax = 0, _az = 0;

  // neighbour grid (2 m cells)
  const GC = 2, GG = 240, GO = GG * GC / 2;
  const head = new Int32Array(GG * GG).fill(-1), nxt = new Int32Array(N), cellOf = new Int32Array(N).fill(-1);

  function syncOut(i) {
    const p = peds[i];
    if (MODE[i] === M_OFF) { p.active = false; p.x = FAR + i; p.z = FAR; p.y = -50; p.speed = 0; p.pose = 'stand'; return; }
    p.fade = FADE[i]; p.active = true; p.x = X[i]; p.z = Z[i]; p.y = Y[i]; p.heading = HD[i];
    const sp = Math.hypot(VX[i], VZ[i]); p.speed = sp;
    const m = MODE[i];
    p.pose = m === M_SPOT ? spots[SPOT[i]].pose : m === M_WAIT ? 'wait' : sp > PED.runSpeed ? 'run' : sp > 0.25 ? 'walk' : 'stand';
  }

  function despawn(i, world) {
    if (LEAVE[i]) { MODE[i] = M_OFF; LEAVE[i] = 0; FADE[i] = 1; return; } // already counted out
    const target = Math.round(N * crowdFraction(world.state.time.minutes));
    if (activeCount > target) { MODE[i] = M_OFF; activeCount--; return; }
    respawn(i, world);
  }
  function respawn(i, world) {
    const pl = world.state.player;
    newPerson(i);
    for (let tries = 0; tries < 12; tries++) {
      const useDoor = rng.chance(0.62);
      const list = useDoor ? doorNodes : portalNodes;
      const n = list[Math.floor(rng.next() * list.length)];
      const nd = nodes[n];
      const dpl = Math.hypot(nd.x - pl.x, nd.z - pl.z);
      if (useDoor ? dpl < 9 : dpl < 50) continue;
      const e = nd.adj[0], d = edges[e].a === n ? 0 : 1;
      placeOnEdge(i, e, d, 0.05); pushOut(i, true);
      FADE[i] = 0;
      return;
    }
    MODE[i] = M_OFF; activeCount--;
  }
  function carClear(px, pz, cars) { // smallest clearance between the ped circle's box and any car box (m)
    let m = 99;
    for (let k = 0; k < cars.length; k++) {
      const c = cars[k], dx = px - c.x, dz = pz - c.z;
      if (dx * dx + dz * dz > 64) continue;
      const kd = KINDS[c.kind] || KINDS.sedan, fx = Math.sin(c.heading), fz = Math.cos(c.heading);
      const lz = dx * fx + dz * fz, lx = dx * fz - dz * fx;
      // a moving car keeps a 0.3 m margin; a stopped one only blocks real overlap, so walkers can slide round it
      m = Math.min(m, Math.max(Math.abs(lx) - kd.W / 2 - R, Math.abs(lz) - kd.L / 2 - R) - (c.speed > 0.3 ? 0.3 : 0));
    }
    return m;
  }
  function mayCross(i, e, world) {
    const ed = edges[e], st = world.state, cars = st.cars;
    const A = nodes[ed.a], B = nodes[ed.b];
    if (ed.type === T_SIGNAL) {
      const sg = st.signals[ed.sig];
      if (!sg || sg.phase !== (ed.need ? 'ew-green' : 'ns-green')) return false;
      if (sg.remaining < (ed.len + 1.5) / Math.max(0.8, SPD[i]) + 1.5) return false;
    }
    // no car on the crossing, and (unsignalled) none approaching
    for (let k = 0; k < cars.length; k++) {
      const c = cars[k];
      const kd = KINDS[c.kind] || KINDS.sedan;
      const d = segDist(c.x, c.z, A.x, A.z, B.x, B.z);
      if (d < (c.speed > 0.3 ? kd.L / 2 + 1.6 : kd.W / 2 + R + 0.1)) return false; // a stopped car only blocks if it sits on the crossing line
      if (ed.type === T_FREE && c.speed > 0.4 && d < 26) {
        const mx = (A.x + B.x) / 2 - c.x, mz = (A.z + B.z) / 2 - c.z;
        const fx = Math.sin(c.heading), fz = Math.cos(c.heading);
        if (mx * fx + mz * fz > 0 && Math.abs(mx * fz - mz * fx) < ed.lat) return false;
      }
    }
    return true;
  }
  function chooseNext(i, n, cameFrom, world) {
    const nd = nodes[n];
    // spots at this node (benches, bus stop)
    if (nd.spots.length && rng.chance(0.22)) {
      for (const k of nd.spots) if (spots[k].occ < 0) { toSpot(i, k, false); return; }
    }
    let tot = 0;
    for (const e of nd.adj) if (e !== cameFrom || nd.adj.length === 1) tot += edges[e].door ? (overTarget ? 1.5 : 0.15) : 1;
    let x = rng.next() * tot, pick = nd.adj[0];
    for (const e of nd.adj) { if (e === cameFrom && nd.adj.length > 1) continue; x -= edges[e].door ? (overTarget ? 1.5 : 0.15) : 1; if (x <= 0) { pick = e; break; } }
    E[i] = pick; DIR[i] = edges[pick].a === n ? 0 : 1; PREV[i] = cameFrom;
    if (edges[pick].type !== T_WALK) MODE[i] = M_WAIT;
  }

  // ------------------------------------------------------------------ step
  function step(dt, world) {
    const st = world.state, cars = st.cars, pl = st.player;
    if (!parkedAdded) { parkedAdded = true; for (const c of st.parked || []) { const k = KINDS[c.kind] || KINDS.sedan; obb(c.x, c.z, k.W / 2, k.L / 2, c.heading, 'parked'); } }
    // pool: keep the active count near the time-of-day target
    const target = Math.round(N * crowdFraction(st.time.minutes));
    spawnT -= dt;
    if (activeCount < target && spawnT <= 0) {
      spawnT = 0.4;
      for (let i = 0; i < N; i++) if (MODE[i] === M_OFF) { activeCount++; respawn(i, world); break; }
    }
    // thin out faster than doors and line ends alone would: walkers far from the player leave quietly
    if (activeCount > target + 2) {
      thinK = (thinK + 1) % N;
      if (MODE[thinK] === M_WALK && !LEAVE[thinK] && Math.hypot(X[thinK] - pl.x, Z[thinK] - pl.z) > 50 && edges[E[thinK]].type === T_WALK) { LEAVE[thinK] = 1; activeCount--; }
    }
    overTarget = activeCount > target;
    // neighbour grid
    for (let i = 0; i < N; i++) { if (cellOf[i] >= 0) head[cellOf[i]] = -1; cellOf[i] = -1; }
    for (let i = 0; i < N; i++) {
      if (MODE[i] === M_OFF) continue;
      const ci = Math.floor((X[i] + GO) / GC), cj = Math.floor((Z[i] + GO) / GC);
      if (ci < 0 || cj < 0 || ci >= GG || cj >= GG) continue;
      const c = ci * GG + cj; cellOf[i] = c; nxt[i] = head[c]; head[c] = i;
    }
    for (let i = 0; i < N; i++) {
      if (LEAVE[i] && MODE[i] !== M_OFF) { FADE[i] -= dt / 1.5; if (FADE[i] <= 0) { MODE[i] = M_OFF; LEAVE[i] = 0; FADE[i] = 1; syncOut(i); continue; } }
      else if (FADE[i] < 1) FADE[i] = Math.min(1, FADE[i] + dt / 1.2);
      const m = MODE[i];
      if (m === M_OFF) continue;
      if (m === M_SPOT) {
        TMR[i] -= dt;
        if (TMR[i] <= 0) { const sp = spots[SPOT[i]]; sp.occ = -1; SPOT[i] = -1; TGTN[i] = sp.node; MODE[i] = M_TONODE; }
        syncOut(i); continue;
      }
      let dvx = 0, dvz = 0, spd = SPD[i];
      let faceX = 0, faceZ = 0;
      if (m === M_TOSPOT || m === M_TONODE) {
        const tx = m === M_TOSPOT ? spots[SPOT[i]].x : nodes[TGTN[i]].x, tz = m === M_TOSPOT ? spots[SPOT[i]].z : nodes[TGTN[i]].z;
        const dx = tx - X[i], dz = tz - Z[i], d = Math.hypot(dx, dz);
        if (d < 0.25) {
          if (m === M_TOSPOT) { toSpot(i, SPOT[i], true); syncOut(i); continue; }
          chooseNext(i, TGTN[i], -1, world); if (MODE[i] === M_TONODE) MODE[i] = M_WALK; if (MODE[i] === M_TOSPOT) { syncOut(i); continue; }
        } else { const v = Math.min(spd, d * 1.5); dvx = dx / d * v; dvz = dz / d * v; }
      }
      if (MODE[i] === M_WALK || MODE[i] === M_WAIT) {
        const e = E[i], ed = edges[e], d = DIR[i];
        const n0 = nodes[edgeFrom(e, d)], ux = d ? -ed.ux : ed.ux, uz = d ? -ed.uz : ed.uz;
        const lat = clampLat(i, ed), rx = -uz, rz = ux;
        const s = (X[i] - n0.x) * ux + (Z[i] - n0.z) * uz;
        if (MODE[i] === M_WAIT) {
          if (mayCross(i, e, world)) MODE[i] = M_WALK;
          else {
            const wx = n0.x + rx * lat - ux * 0.25, wz = n0.z + rz * lat - uz * 0.25, dx = wx - X[i], dz = wz - Z[i], dd = Math.hypot(dx, dz);
            if (dd > 0.05) { const v = Math.min(0.8, dd * 2); dvx = dx / dd * v; dvz = dz / dd * v; }
            faceX = ux; faceZ = uz;
          }
        }
        if (MODE[i] === M_WALK) {
          if (ed.door && nodes[edgeTo(e, d)].kind === 1) FADE[i] = Math.min(FADE[i], Math.max(0, ed.len - 0.5 - s)); // fade into the doorway
          if (s >= ed.len - 0.5) {
            const n = edgeTo(e, d), nd = nodes[n];
            if (nd.kind && nd.adj.length === 1) { despawn(i, world); syncOut(i); continue; }
            chooseNext(i, n, e, world);
            if (MODE[i] !== M_WALK) { syncOut(i); continue; }
          } else {
            const a = Math.min(ed.len, Math.max(0, s) + 1.4);
            const cx = n0.x + ux * a + rx * lat, cz = n0.z + uz * a + rz * lat;
            const dx = cx - X[i], dz = cz - Z[i], dd = Math.hypot(dx, dz) || 1;
            dvx = dx / dd * spd; dvz = dz / dd * spd;
          }
        }
      }
      // separation from neighbours and the player
      const ci = cellOf[i];
      if (ci >= 0) {
        const gi = Math.floor(ci / GG), gj = ci % GG;
        for (let a = gi - 1; a <= gi + 1; a++) for (let b = gj - 1; b <= gj + 1; b++) {
          if (a < 0 || b < 0 || a >= GG || b >= GG) continue;
          for (let j = head[a * GG + b]; j >= 0; j = nxt[j]) {
            if (j === i) continue;
            const dx = X[i] - X[j], dz = Z[i] - Z[j], d2 = dx * dx + dz * dz;
            if (d2 > 1.0 || d2 < 1e-8) continue;
            const d = Math.sqrt(d2), f = (1 - d) * 1.6;
            dvx += dx / d * f; dvz += dz / d * f;
            // walking toward each other: both sidestep to their right
            if (VX[i] * VX[j] + VZ[i] * VZ[j] < 0 && (VX[i] * -dx + VZ[i] * -dz) > 0) { dvx += -VZ[i] * 0.4 * f; dvz += VX[i] * 0.4 * f; }
          }
        }
      }
      { // the player: a 1.6 m personal circle, passers sidestep early instead of trailing in line
        const dx = X[i] - pl.x, dz = Z[i] - pl.z, d = Math.hypot(dx, dz);
        if (d < 1.6 && d > 1e-6) { const f = (1 - d / 1.6) * 2.6; dvx += dx / d * f; dvz += dz / d * f; }
        if (d < 4 && d > 1e-6 && (VX[i] * -dx + VZ[i] * -dz) > 0.6 * d * spd) { const s = (i & 1 ? 1 : -1) * 0.5 * (1 - d / 4); dvx += -VZ[i] * s; dvz += VX[i] * s; }
      }
      if (MODE[i] !== M_TOSPOT && MODE[i] !== M_TONODE) { avoid(i); dvx += _ax; dvz += _az; }
      if (HOLD[i] > 0) { // a car came too close on the crossing: step back toward the curb we came from
        HOLD[i] -= dt;
        if (MODE[i] === M_WALK) { const ed = edges[E[i]], sg = DIR[i] ? 1 : -1; dvx = ed.ux * sg * 0.7; dvz = ed.uz * sg * 0.7; }
      }
      const k = Math.min(1, dt * 4);
      VX[i] += (dvx - VX[i]) * k; VZ[i] += (dvz - VZ[i]) * k;
      let sp = Math.hypot(VX[i], VZ[i]);
      if (sp > spd * 1.25) { VX[i] *= spd * 1.25 / sp; VZ[i] *= spd * 1.25 / sp; sp = spd * 1.25; }
      let nx = X[i] + VX[i] * dt, nz = Z[i] + VZ[i] * dt;
      // never step into a car
      const onRoad = (MODE[i] === M_WALK && edges[E[i]].type !== T_WALK) || layout.surfaceAt(nx, nz) === 'road';
      if (onRoad) {
        const cn = carClear(nx, nz, cars);
        const cc = carClear(X[i], Z[i], cars);
        if (cn < 0 && cn < cc + 1e-4) {
          // slide along one axis if that keeps clear, else hold (and step back if the car is moving)
          const sx = carClear(nx, Z[i], cars), sz = carClear(X[i], nz, cars);
          if (sx >= cc && sx >= sz && sx >= 0) { nz = Z[i]; VZ[i] = 0; }
          else if (sz >= cc && sz >= 0) { nx = X[i]; VX[i] = 0; }
          else { nx = X[i]; nz = Z[i]; VX[i] *= 0.2; VZ[i] *= 0.2; HOLD[i] = 1.2; }
        }
        if (cc < 0) { // a moving car is inside our margin: step to whichever side opens the most clearance
          const st = Math.max(spd, 1.2) * dt;
          let bx = nx, bz = nz, bc = carClear(nx, nz, cars);
          for (let a = 0; a < 8; a++) { const tx = X[i] + Math.sin(a * 0.785) * st, tz = Z[i] + Math.cos(a * 0.785) * st, c = carClear(tx, tz, cars); if (c > bc) { bc = c; bx = tx; bz = tz; } }
          nx = bx; nz = bz;
        }
      }
      // stuck on a crossing beside a car (it yields to us, we can't pass it): turn back to the curb we came from
      if (MODE[i] === M_WALK && edges[E[i]].type !== T_WALK) {
        const ed = edges[E[i]], n0 = nodes[edgeFrom(E[i], DIR[i])], sg = DIR[i] ? -1 : 1;
        const sNow = ((nx - n0.x) * ed.ux + (nz - n0.z) * ed.uz) * sg, key = E[i] * 2 + DIR[i];
        if (LASTE[i] !== key) { LASTE[i] = key; SBEST[i] = sNow; STUCK[i] = 0; }
        else if (sNow > SBEST[i] + 0.3) { SBEST[i] = sNow; STUCK[i] = 0; } else STUCK[i] += dt;
        if (STUCK[i] > 4) { DIR[i] ^= 1; STUCK[i] = 0; HOLD[i] = 0; }
      } else STUCK[i] = 0;
      X[i] = nx; Z[i] = nz;
      pushOut(i, MODE[i] !== M_TOSPOT && MODE[i] !== M_TONODE);
      Y[i] += (yAt(X[i], Z[i]) - Y[i]) * Math.min(1, dt * 14);
      // heading: follow motion; face the crossing while waiting
      let want = HD[i];
      if (faceX || faceZ) { if (sp < 0.3) want = Math.atan2(faceX, faceZ); }
      if (sp > 0.2) want = Math.atan2(VX[i], VZ[i]);
      let dh = want - HD[i]; dh = Math.atan2(Math.sin(dh), Math.cos(dh));
      const maxT = 5 * dt; HD[i] += Math.max(-maxT, Math.min(maxT, dh));
      syncOut(i);
    }
  }

  return {
    peds, step,
    graph: { nodes, edges, spots, doors: doorNodes.length, portals: portalNodes.length, obstacles: ob },
    get activeCount() { return activeCount; },
  };
}

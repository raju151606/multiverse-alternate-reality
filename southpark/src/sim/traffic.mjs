// CARS builder owns this file: parked cars and moving traffic (RULEBOOK §4, §5; layers 13 life, 14 the year 2000).
// Plain deterministic JS: no three.js, no DOM, no wall clock, randomness only from the rng passed in.
//
// MODEL
// - A lane graph is derived from layout.lanes (outer streets as 'line' lanes, the South Park loop as two 'loop'
//   lanes) plus the two stubs (two lanes each, derived from SP.stub / SP.lane). Every lane is cut at junctions:
//   signalled 4-way crossings, the T where each stub meets 2nd/3rd (stop sign on the stub), and the loop caps where
//   the stubs meet the loop (stop on entry). Junctions get "through" pieces and cubic-Bezier turn connectors.
//   Turns follow the one-way rules: right turns only from the rightmost lane into the rightmost lane, left turns
//   only from the leftmost lane into the leftmost lane, never U-turns, never against a one-way.
// - Edges are polylines resampled at even arc length, so a car's pose is an O(1) lookup (edge, s).
// - Car following: IDM (Treiber) against the path leader, stop bars (red/yellow signals, stop signs, gap waits,
//   no room after the junction) and anything standing in the swept corridor ahead (player, peds, crossing cars).
// - Cars leaving the simulated extent respawn at a free entry (pooling). The pool size is fixed.
// state.cars entries hold plain data only (JSON-safe); sim internals live in a parallel array.
import { stadiumPoint, stadiumLength, MARKINGS } from './layout.mjs';

// ---------------------------------------------------------------- vehicle archetypes (RULEBOOK §3 sizes)
// L, W, H in metres. kind ids are shared with src/view/cars.mjs.
export const KINDS = {
  sedan:   { L: 4.7, W: 1.8, H: 1.4 },  // early/mid-90s aero sedan
  compact: { L: 4.2, W: 1.7, H: 1.4 },  // 90s compact hatchback
  pickup:  { L: 5.2, W: 1.9, H: 1.8 },  // late-80s/90s pickup
  van:     { L: 5.0, W: 2.0, H: 2.1 },  // full-size courier van
  cab:     { L: 4.7, W: 1.8, H: 1.4 },  // yellow cab (sedan body, roof light)
  boxy:    { L: 4.8, W: 1.75, H: 1.4 }, // 80s boxy sedan
};
// Period palette, 1985–2000: muted metallics, white, maroon, forest green, beige, navy, teal (very 1995).
export const PALETTE = {
  white: 0xe6e4de, silver: 0xa7abae, champagne: 0xb7a688, beige: 0xc9b998, maroon: 0x5b1c24, forest: 0x203d2d,
  navy: 0x1d2840, black: 0x141516, teal: 0x2e5b58, gunmetal: 0x4a4e54, steelBlue: 0x6f8597, gold: 0x9a8652,
  brown: 0x4d3628, darkRed: 0x6b1e1d, cream: 0xd8ccb0, cabYellow: 0xe8b416, fadedRed: 0xb4523f,
};
const COLOR_MIX = {
  sedan:   { white: 14, silver: 16, champagne: 10, maroon: 9, forest: 9, navy: 8, black: 6, teal: 6, gunmetal: 7, steelBlue: 5, gold: 3, darkRed: 4 },
  compact: { white: 14, silver: 12, maroon: 8, forest: 8, navy: 7, black: 5, teal: 8, steelBlue: 6, darkRed: 6, gunmetal: 5, champagne: 4 },
  boxy:    { white: 8, beige: 10, brown: 9, maroon: 9, navy: 7, silver: 6, forest: 6, cream: 6, darkRed: 5, gold: 5, gunmetal: 4, steelBlue: 4 },
  pickup:  { white: 14, navy: 8, forest: 8, black: 7, darkRed: 7, silver: 6, beige: 5, brown: 4, steelBlue: 3 },
  van:     { white: 20, beige: 3, silver: 3, navy: 2 },
  cab:     { cabYellow: 1 },
};
const PARKED_MIX = { sedan: 34, compact: 24, boxy: 16, pickup: 14, van: 6, cab: 1 };
const MOVING_MIX = { sedan: 34, compact: 22, boxy: 12, pickup: 12, van: 8, cab: 12 };

// ---------------------------------------------------------------- tuning (traffic model, not map geometry)
const P = {
  pool: 32,            // moving cars (RULEBOOK: 24–36)
  spawnMargin: 60,     // simulated length of each outer street beyond its last crossing (m)
  aMax: 1.4, bComf: 2.3, bMax: 7.5, T: 1.3, s0: 2.0, s0Stop: 0.4, delta: 4, // IDM
  aLat: 2.0,           // comfortable lateral acceleration in turns (m/s²)
  vStreet: 12.0, vLoop: 7.0, vStub: 6.0, // desired speeds (≈27 mph outer, 15 mph South Park)
  stopWait: 1.0,       // seconds stopped at a stop sign before proceeding
  look: 60,            // look-ahead (m)
  gapTime: 4.5,        // accepted gap at stop signs / left turns (s)
  playerLead: 1.0,     // a walking/running player is also looked for where they will be this many seconds ahead (s)
  dusk: 17 * 60 + 8, dawn: 7 * 60 + 15, // headlights on (game minutes); per-car offset added
};

// ---------------------------------------------------------------- polylines
/** Resample dense points [{x,z}] into an even-arc-length path. */
function makePath(pts, step = 0.5) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  const len = cum[cum.length - 1];
  const n = Math.max(1, Math.ceil(len / step));
  const ds = len / n;
  const X = new Float64Array(n + 1), Z = new Float64Array(n + 1), Hd = new Float64Array(n + 1);
  let j = 0;
  for (let i = 0; i <= n; i++) {
    const s = i * ds;
    while (j < pts.length - 2 && cum[j + 1] < s) j++;
    const seg = cum[j + 1] - cum[j] || 1, t = Math.min(1, Math.max(0, (s - cum[j]) / seg));
    X[i] = pts[j].x + (pts[j + 1].x - pts[j].x) * t;
    Z[i] = pts[j].z + (pts[j + 1].z - pts[j].z) * t;
  }
  for (let i = 0; i <= n; i++) {
    const a = Math.max(0, i - 1), b = Math.min(n, i + 1);
    Hd[i] = Math.atan2(X[b] - X[a], Z[b] - Z[a]);
  }
  let kMax = 0;
  for (let i = 1; i < n; i++) { let d = Hd[i + 1] - Hd[i - 1]; d = Math.atan2(Math.sin(d), Math.cos(d)); kMax = Math.max(kMax, Math.abs(d) / (2 * ds)); }
  return { X, Z, Hd, n, ds, len, kMax };
}
function poseAt(path, s, out) {
  const f = Math.min(path.n, Math.max(0, s / path.ds));
  const i = Math.min(path.n - 1, Math.floor(f)), t = f - i;
  out.x = path.X[i] + (path.X[i + 1] - path.X[i]) * t;
  out.z = path.Z[i] + (path.Z[i + 1] - path.Z[i]) * t;
  let d = path.Hd[i + 1] - path.Hd[i]; d = Math.atan2(Math.sin(d), Math.cos(d));
  out.h = path.Hd[i] + d * t;
  return out;
}
function bezierPts(a, da, b, db, k0, k1, n = 24) {
  const p1 = { x: a.x + da.x * k0, z: a.z + da.z * k0 }, p2 = { x: b.x - db.x * k1, z: b.z - db.z * k1 };
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = 1 - t;
    pts.push({
      x: u * u * u * a.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * b.x,
      z: u * u * u * a.z + 3 * u * u * t * p1.z + 3 * u * t * t * p2.z + t * t * t * b.z,
    });
  }
  return pts;
}
const rightOf = d => ({ x: -d.z, z: d.x }); // right-hand side of a travel direction (layout convention)

// ---------------------------------------------------------------- lane graph
export function buildNetwork(layout) {
  const { STREET, SP, BLOCK, streets } = layout;
  const HW = STREET.halfWidth, S = SP.straightHalf;
  const MK = layout.MARKINGS ?? MARKINGS;   // stop bars where roads.mjs paints them
  const edges = [], junctions = [];
  const addEdge = (e) => { e.id = edges.length; e.outs = []; e.ins = 0; e.cars = []; e.n = 0; edges.push(e); return e; };
  const junction = (kind, x, z, extra = {}) => { const j = { id: junctions.length, kind, x, z, incoming: [], outgoing: [], internal: [], ...extra }; junctions.push(j); return j; };

  // junctions on the outer streets
  const zStreets = streets.filter(s => s.axis === 'z'), xStreets = streets.filter(s => s.axis === 'x');
  const sigJ = new Map();
  for (const a of zStreets) for (const b of xStreets) {
    const sig = layout.signals.findIndex(g => g.x === a.at && g.z === b.at);
    sigJ.set(a.id + '|' + b.id, junction(sig >= 0 ? 'signal' : 'open', a.at, b.at, { sig }));
  }
  const teeJ = new Map(), capJ = new Map();
  for (const a of zStreets) {
    const sx = Math.sign(a.at);
    teeJ.set(a.id, junction('tee', a.at, 0, { sx }));
    capJ.set(a.id, junction('cap', sx * (S + (SP.innerCurb + SP.outerCurb) / 2), 0, { sx }));
  }
  const extentOf = s => Math.max(...(s.axis === 'z' ? xStreets : zStreets).map(c => Math.abs(c.at))) + P.spawnMargin;

  // outer-street lanes, cut at junctions
  for (const lane of layout.lanes.filter(l => l.kind === 'line')) {
    const st = layout.streetById[lane.street];
    const d = { x: Math.sign(lane.p1.x - lane.p0.x), z: Math.sign(lane.p1.z - lane.p0.z) };
    const E = extentOf(st);
    const pt = a => st.axis === 'z' ? { x: lane.p0.x, z: a } : { x: a, z: lane.p0.z };
    const dir = st.axis === 'z' ? d.z : d.x;               // +1 / −1 along the axis
    const offVec = st.axis === 'z' ? { x: lane.offset, z: 0 } : { x: 0, z: lane.offset };
    const r = rightOf(d), rightness = offVec.x * r.x + offVec.z * r.z;
    const vmax = P.vStreet;
    const events = [];
    for (const c of (st.axis === 'z' ? xStreets : zStreets)) {
      const J = st.axis === 'z' ? sigJ.get(st.id + '|' + c.id) : sigJ.get(c.id + '|' + st.id);
      events.push({ J, c: c.at, e: HW, kind: 'cross' });
    }
    if (st.axis === 'z') events.push({ J: teeJ.get(st.id), c: 0, e: SP.stub.walkHalf, kind: 'tee' });
    events.sort((a, b) => (a.c - b.c) * dir);
    let a = -E * dir, pending = null;   // pending(e): link e as the lane edge leaving the previous junction
    const laneEdge = (a0, a1) => addEdge({ type: 'lane', street: st.id, lane: lane.id, path: makePath([pt(a0), pt(a1)], 1), vmax, entry: false, exit: false });
    for (const ev of events) {
      const aIn = ev.c - ev.e * dir, aOut = ev.c + ev.e * dir;
      const inE = laneEdge(a, aIn);
      if (pending) pending(inE); else inE.entry = true;
      const arm = st.id + ':' + (-dir), armOut = st.id + ':' + dir;
      const thr = addEdge({ type: 'through', street: st.id, lane: lane.id, path: makePath([pt(aIn), pt(aOut)], 1), vmax, junction: ev.J.id, fromArm: arm });
      inE.outs.push(thr); inE.gateJ = ev.J.id;
      ev.J.incoming.push({ edge: inE, arm, rightness, pos: pt(aIn), dir: d, street: st.id });
      ev.J.internal.push(thr);
      const outRec = { edge: null, arm: armOut, rightness, pos: pt(aOut), dir: d, street: st.id };
      ev.J.outgoing.push(outRec);
      pending = e => { thr.outs.push(e); outRec.edge = e; };
      if (ev.J.kind === 'signal') {
        inE.control = 'signal'; inE.sig = ev.J.sig; inE.axis = st.axis === 'z' ? 'ns' : 'ew';
        inE.greenPh = inE.axis + '-green'; inE.yellowPh = inE.axis + '-yellow';
        inE.barS = inE.path.len - MK.signalBarFromBox - 0.2;
      } else inE.control = 'none';
      a = aOut;
    }
    const last = laneEdge(a, E * dir);
    last.exit = true;
    if (pending) pending(last); else last.entry = true;
  }

  // stubs: two lanes each, between the loop cap and the outer street
  const stubZ = SP.lane / 2;
  for (const st of zStreets) {
    const sx = Math.sign(st.at), T = teeJ.get(st.id), C = capJ.get(st.id);
    const xCap = sx * (S + SP.outerCurb), xCurb = st.at - sx * HW;
    // outbound (toward the outer street), keeps right
    const dOut = { x: sx, z: 0 }, zOut = rightOf(dOut).z * stubZ;
    const out = addEdge({ type: 'lane', street: 'stub', path: makePath([{ x: xCap, z: zOut }, { x: xCurb, z: zOut }], 0.5), vmax: P.vStub, control: 'stop', gateJ: T.id });
    out.barS = Math.abs(xCurb - xCap) - (Math.abs(xCurb) - (BLOCK.x - MK.stubBarInset)) - 0.2;
    T.incoming.push({ edge: out, arm: 'stub', rightness: 0, pos: { x: xCurb, z: zOut }, dir: dOut, street: 'stub' });
    C.outgoing.push({ edge: out, arm: 'stub', rightness: 0, pos: { x: xCap, z: zOut }, dir: dOut, street: 'stub' });
    const dIn = { x: -sx, z: 0 }, zIn = rightOf(dIn).z * stubZ;
    const inn = addEdge({ type: 'lane', street: 'stub', path: makePath([{ x: xCurb, z: zIn }, { x: xCap, z: zIn }], 0.5), vmax: P.vStub, control: 'stop', gateJ: C.id });
    inn.barS = inn.path.len - 0.6;
    T.outgoing.push({ edge: inn, arm: 'stub', rightness: 0, pos: { x: xCurb, z: zIn }, dir: dIn, street: 'stub' });
    C.incoming.push({ edge: inn, arm: 'stub', rightness: 0, pos: { x: xCap, z: zIn }, dir: dIn, street: 'stub' });
  }

  // South Park loop lanes, cut at the two caps
  const capDl = 6.5;
  for (const lane of layout.lanes.filter(l => l.kind === 'loop')) {
    const r = lane.r, L = stadiumLength(r);
    const at = s => { const t = ((s / L) % 1 + 1) % 1; const p = stadiumPoint(r, lane.reverse ? 1 - t : t); return { x: p.x, z: p.z }; };
    const loopPath = (s0, s1) => { const pts = []; const n = Math.max(2, Math.ceil((s1 - s0) / 0.5)); for (let i = 0; i <= n; i++) pts.push(at(s0 + (s1 - s0) * i / n)); return makePath(pts, 0.5); };
    const capS = t => lane.reverse ? (1 - t) * L : t * L;
    const sE = capS((2 * S + Math.PI * r / 2) / L), sW = capS((4 * S + 1.5 * Math.PI * r) / L);
    const caps = [{ s: sE, J: [...capJ.values()].find(j => j.sx > 0) }, { s: sW, J: [...capJ.values()].find(j => j.sx < 0) }].sort((a, b) => a.s - b.s);
    // travel order: cap0 in → cap0 out → cap1 in → cap1 out → (wrap) cap0 in
    const pieces = [];
    for (let k = 0; k < 2; k++) {
      const c = caps[k], n = caps[(k + 1) % 2];
      const sNextIn = n.s - capDl + (k === 1 ? L : 0);
      const thr = addEdge({ type: 'through', street: 'southpark', lane: lane.id, path: loopPath(c.s - capDl, c.s + capDl), vmax: P.vLoop, junction: c.J.id });
      const run = addEdge({ type: 'lane', street: 'southpark', lane: lane.id, path: loopPath(c.s + capDl, sNextIn), vmax: P.vLoop, control: 'none', gateJ: n.J.id });
      pieces.push({ c, thr, run });
    }
    for (let k = 0; k < 2; k++) {
      const { c, thr, run } = pieces[k];
      const prevRun = pieces[(k + 1) % 2].run;
      const arm = lane.id;
      const pIn = poseAt(prevRun.path, prevRun.path.len, {}), pOut = poseAt(run.path, 0, {});
      prevRun.outs.push(thr); thr.outs.push(run); thr.fromArm = arm + ':in';
      c.J.internal.push(thr);
      c.J.incoming.push({ edge: prevRun, arm: arm + ':in', rightness: 0, pos: { x: pIn.x, z: pIn.z }, dir: { x: Math.sin(pIn.h), z: Math.cos(pIn.h) }, street: 'southpark' });
      c.J.outgoing.push({ edge: run, arm: arm + ':out', rightness: 0, pos: { x: pOut.x, z: pOut.z }, dir: { x: Math.sin(pOut.h), z: Math.cos(pOut.h) }, street: 'southpark' });
    }
  }

  // turn connectors at every junction
  for (const J of junctions) {
    const extreme = (list, arm, fn) => fn(...list.filter(r => r.arm === arm).map(r => r.rightness));
    for (const i of J.incoming) for (const o of J.outgoing) {
      if (!o.edge || i.arm === o.arm || i.street === o.street) continue;
      const cross = i.dir.x * o.dir.z - i.dir.z * o.dir.x, dot = i.dir.x * o.dir.x + i.dir.z * o.dir.z;
      const ang = Math.atan2(cross, dot);
      if (Math.abs(ang) < 0.5 || Math.abs(ang) > 2.6) continue;      // straight is a through piece; no U-turns
      const turn = ang > 0 ? 'right' : 'left';
      const fn = turn === 'right' ? Math.max : Math.min;
      if (i.rightness !== extreme(J.incoming, i.arm, fn) || o.rightness !== extreme(J.outgoing, o.arm, fn)) continue;
      const dx = o.pos.x - i.pos.x, dz = o.pos.z - i.pos.z;
      const k0 = 0.56 * Math.abs(dx * i.dir.x + dz * i.dir.z), k1 = 0.56 * Math.abs(dx * o.dir.x + dz * o.dir.z);
      const path = makePath(bezierPts(i.pos, i.dir, o.pos, o.dir, k0, k1), 0.5);
      const vmax = Math.min(P.vStreet * 0.8, Math.sqrt(P.aLat / Math.max(path.kMax, 1e-3)));
      const e = addEdge({ type: 'turn', turn, street: o.street, path, vmax, junction: J.id, fromArm: i.arm });
      i.edge.outs.push(e); e.outs.push(o.edge);
      J.internal.push(e);
    }
  }
  for (const e of edges) for (const o of e.outs) o.ins++;
  const entries = edges.filter(e => e.type === 'lane' && e.entry);
  for (const e of edges) e.arm = null;
  for (const J of junctions) for (const i of J.incoming) i.edge.arm = i.arm;
  return { edges, junctions, entries };
}

// ---------------------------------------------------------------- parked cars
function buildParked(layout, rng) {
  const { STREET, SP, BLOCK, streets } = layout;
  const xs = streets.filter(s => s.axis === 'z').map(s => Math.abs(s.at)), zs = streets.filter(s => s.axis === 'x').map(s => Math.abs(s.at));
  const hydrants = layout.furniture.filter(f => f.kind === 'hydrant'), bus = layout.furniture.filter(f => f.kind === 'busstop');
  const parked = [];
  for (const slot of layout.parking) {
    const st = layout.streetById[slot.street];
    let occ;
    if (!st) occ = 0.9;                                                         // South Park: full curbs
    else {
      const a = Math.abs(st.axis === 'z' ? slot.z : slot.x);
      const near = (st.axis === 'z' ? Math.max(...zs) : Math.max(...xs)) + STREET.propertyOffset + 4;
      occ = a < near ? 0.9 : a < near + P.spawnMargin ? 0.55 : 0;               // full by the block, thinning out
    }
    if (hydrants.some(h => Math.hypot(h.x - slot.x, h.z - slot.z) < 4.2)) continue;       // red curb at hydrants
    if (bus.some(b => Math.hypot(b.x - slot.x, b.z - slot.z) < 11.5)) continue;          // bus zone
    if (!rng.chance(occ)) continue;
    const kind = rng.weighted(PARKED_MIX);
    const color = PALETTE[rng.weighted(COLOR_MIX[kind])];
    const along = rng.range(-0.28, 0.28), lat = rng.range(0, 0.14), dh = rng.range(-0.022, 0.022);
    const fx = Math.sin(slot.heading), fz = Math.cos(slot.heading);
    // lateral: toward the curb (from the slot's side of the street / loop)
    let r;
    if (st) { const o = (st.axis === 'z' ? slot.x : slot.z) - st.at; r = st.axis === 'z' ? { x: Math.sign(o), z: 0 } : { x: 0, z: Math.sign(o) }; }
    else {
      const cx = Math.max(-SP.straightHalf, Math.min(SP.straightHalf, slot.x)), dx = slot.x - cx, dz = slot.z, dl = Math.hypot(dx, dz) || 1;
      const inner = layout.stadiumDist(slot.x, slot.z) < (SP.innerCurb + SP.outerCurb) / 2;
      r = { x: (inner ? -dx : dx) / dl, z: (inner ? -dz : dz) / dl };
    }
    const k = KINDS[kind];
    const latOff = Math.max(0, st ? (STREET.parking - k.W) / 2 - 0.08 - lat : (SP.parking - k.W) / 2 - 0.02 - lat * 0.4);
    parked.push({ id: parked.length, x: slot.x + fx * along + r.x * latOff, z: slot.z + fz * along + r.z * latOff, heading: slot.heading + dh, kind, color });
  }
  // one faded-red car, parked where the player first looks
  const sp = layout.spawn;
  let best = null, bd = 1e9;
  for (const p of parked) {
    if (p.kind === 'van' || p.kind === 'cab') continue;
    const dx = p.x - sp.x, dz = p.z - sp.z, d = Math.hypot(dx, dz), ahead = dx * Math.sin(sp.heading) + dz * Math.cos(sp.heading);
    if (ahead > 5 && d < bd) { bd = d; best = p; }
  }
  for (const p of parked) if (p.color === PALETTE.fadedRed) p.color = PALETTE.darkRed;
  if (best) { best.color = PALETTE.fadedRed; best.kind = 'boxy'; }
  void BLOCK;
  return parked;
}

// ---------------------------------------------------------------- traffic
export function createTraffic(layout, rng) {
  const net = buildNetwork(layout);
  const parked = buildParked(layout, rng.fork('parked'));
  const rRoute = rng.fork('route'), rSpawn = rng.fork('spawn');
  const cars = [];     // state.cars (plain data)
  const sim = [];      // internals, same index
  const pose = { x: 0, z: 0, h: 0 };

  const wScratch = new Float64Array(8);
  function chooseNext(edge, car) {
    const outs = edge.outs;
    if (!outs.length) return null;
    if (outs.length === 1) return outs[0];
    let sum = 0;
    for (let i = 0; i < outs.length; i++) {
      const o = outs[i];
      let w;
      if (o.type === 'through') w = edge.street === 'southpark' ? 0.55 : 0.64;
      else {
        const intoStub = o.outs[0]?.street === 'stub';
        const base = o.turn === 'right' ? 0.2 : 0.16;
        w = intoStub ? base * 1.8 + (car.kind === 'cab' ? 0.1 : 0) : edge.street === 'southpark' ? 0.45 : base;
      }
      wScratch[i] = w; sum += w;
    }
    let x = rRoute.next() * sum;
    for (let i = 0; i < outs.length; i++) { x -= wScratch[i]; if (x <= 0) return outs[i]; }
    return outs[outs.length - 1];
  }
  function planRoute(c) {
    while (c.route.length < 3) {
      const last = c.route.length ? c.route[c.route.length - 1] : c.edge;
      const n = chooseNext(last, c);
      if (!n) break;
      c.route.push(n);
    }
  }
  function placeCar(i, edge, s, v) {
    const c = sim[i];
    c.edge = edge; c.s = s; c.v = v; c.route = []; c.stopT = 0; c.gateOk = false; c.gateEdge = -1; c.committed = -1;
    c.fromArm = null; c.acc = 0;
    planRoute(c);
  }
  function newIdentity(i, r) {
    const kind = r.weighted(MOVING_MIX);
    const k = KINDS[kind];
    Object.assign(sim[i], { kind, L: k.L, W: k.W, hl: k.L / 2, hw: k.W / 2, v0f: r.range(0.86, 1.08), lightOff: r.int(-12, 12) });
    Object.assign(cars[i], { kind, color: PALETTE[r.weighted(COLOR_MIX[kind])] });
  }
  /** True when a car of half-size (hw, hl) at (edge, s) would come within 1 m of any point in pts ({x,z}). */
  function footprintHits(e, s, hw, hl, pts) {
    poseAt(e.path, s, pose);
    const fx = Math.sin(pose.h), fz = Math.cos(pose.h);
    for (const p of pts) {
      if (!p) continue;
      const dx = p.x - pose.x, dz = p.z - pose.z;
      if (Math.abs(dx * fx + dz * fz) < hl + 1 && Math.abs(dx * fz - dz * fx) < hw + 1) return true;
    }
    return false;
  }
  // initial placement: spread over lanes (not in the last metres before a gate), a share on South Park,
  // never on top of another car, the player spawn (peds are checked on the first step)
  const laneEdges = net.edges.filter(e => e.type === 'lane');
  const spEdges = laneEdges.filter(e => e.street === 'southpark' || e.street === 'stub');
  const outerEdges = laneEdges.filter(e => e.street !== 'southpark' && e.street !== 'stub');
  const wsum = a => a.reduce((t, e) => t + e.path.len, 0);
  const pickEdge = list => { let x = rSpawn.next() * wsum(list); for (const e of list) { x -= e.path.len; if (x <= 0) return e; } return list[list.length - 1]; };
  const spawnAvoid = [layout.spawn];
  function spawnCar(i, avoid) {
    const c = sim[i];
    c.edge = null;
    for (let tries = 0; tries < 80; tries++) {
      const e = pickEdge(i < Math.round(P.pool * 0.22) ? spEdges : outerEdges);
      const maxS = e.control && e.control !== 'none' ? e.path.len - 18 : e.path.len - 3;
      if (maxS < 4) continue;
      const s = rSpawn.range(3, maxS);
      if (sim.some((o, j) => j !== i && o.edge === e && Math.abs(o.s - s) < 14)) continue;
      if (footprintHits(e, s, c.hw, c.hl, avoid)) continue;
      placeCar(i, e, s, e.vmax * 0.6);
      return;
    }
    placeCar(i, net.entries[i % net.entries.length], 0, 6);
  }
  for (let i = 0; i < P.pool; i++) {
    cars.push({ id: i, x: 0, z: 0, heading: 0, speed: 0, kind: 'sedan', color: 0, braking: false, signalLeft: false, signalRight: false, lights: false });
    sim.push({ i, blk: [], nBlk: 0 });
    newIdentity(i, rSpawn);
    spawnCar(i, spawnAvoid);
  }
  for (const c of sim) for (let j = 0; j < P.pool; j++) c.blk.push({ o: null, g: 0, vo: 0 });

  // ---------------------------------------------------------------- helpers
  const dist2 = (ax, az, bx, bz) => (ax - bx) * (ax - bx) + (az - bz) * (az - bz);
  function idm(v, gap, dv, s0) {
    const sStar = s0 + Math.max(0, v * P.T + v * dv / (2 * Math.sqrt(P.aMax * P.bComf)));
    const g = Math.max(gap, 0.05);
    return -P.aMax * (sStar / g) * (sStar / g);
  }
  function freeAcc(v, v0) { return P.aMax * (1 - Math.pow(Math.max(0, v) / Math.max(v0, 0.1), P.delta)); }
  // Route walking without closures: edge k of a car is c.edge for k = -1, else c.route[k];
  // routeD(c, k) is the distance from the car's centre to the start of that edge (−s for the current edge).
  const routeEdge = (c, k) => (k < 0 ? c.edge : c.route[k]);
  const ROUTE_REACH = P.look + 20;
  function conflictClear(c, J, inEdge, gapWin = P.gapTime) {
    for (const rec of J.incoming) {
      if (rec.edge === inEdge || rec.arm === inEdge.arm) continue;
      for (let q = 0; q < rec.edge.n; q++) {
        const o = rec.edge.cars[q];
        const d = rec.edge.path.len - o.s;
        if (d > 50 || o.v < 0.6) continue;
        if (o.gateEdge === rec.edge.id && !o.gateOk) continue;   // that car will stop
        if (d / Math.max(o.v, 0.1) < gapWin) return false;
      }
    }
    for (const e of J.internal) for (let q = 0; q < e.n; q++) if (e.cars[q] !== c && e.fromArm !== inEdge.arm) return false;
    return true;
  }
  function roomAfter(c, k) {
    // first lane edge after the junction starting at route[k]
    let ahead = 0;
    for (let q = k; q < c.route.length; q++) {
      const e = c.route[q];
      if (e.type === 'lane') {
        let minS = 1e9;
        for (let q = 0; q < e.n; q++) { const o = e.cars[q]; if (o !== c) minS = Math.min(minS, o.s - o.hl); }
        return minS - ahead > c.L + 1.5 || minS > 1e8;
      }
      for (let q = 0; q < e.n; q++) { const o = e.cars[q]; if (o !== c && o.v < 1) ahead += o.L + 1; }
    }
    return true;
  }
  // swept corridor ahead of the current car (filled per car in pass 1)
  const lookPts = new Float64Array(64 * 3);
  let nPts = 0, curHw = 0, curX = 0, curZ = 0;
  const R2 = (P.look + 6) ** 2;
  /** Distance along the corridor to an obstacle of radius rad at (px, pz), minus margin; 1e9 if clear. */
  function corridor(px, pz, rad, margin) {
    if (dist2(px, pz, curX, curZ) > R2) return 1e9;
    const lat = curHw + rad + 0.15;
    for (let q = 0; q < nPts; q++) {
      const dx = px - lookPts[q * 3], dz = pz - lookPts[q * 3 + 1];
      if (dx * dx + dz * dz < lat * lat) return lookPts[q * 3 + 2] - rad - margin;
    }
    return 1e9;
  }
  // first step: move any car that started on a pedestrian or the player
  let placedAgainstPeds = false;
  function clearInitial(peds, player) {
    placedAgainstPeds = true;
    const avoid = [player, ...peds];
    for (const c of sim) if (footprintHits(c.edge, c.s, c.hw, c.hl, avoid)) {
      spawnCar(c.i, avoid);
      poseAt(c.edge.path, c.s, pose);
      Object.assign(cars[c.i], { x: pose.x, z: pose.z, heading: pose.h, speed: c.v });
    }
  }

  // ---------------------------------------------------------------- step
  let tSim = 0;
  function step(dt, world) {
    const st = world.state;
    tSim += dt;
    const minutes = st.time?.minutes ?? 990;
    const peds = st.peds || [], player = st.player;
    if (!placedAgainstPeds) clearInitial(peds, player);
    // where a moving player will be in playerLead seconds: cars brake before the player steps into their lane
    const plSpeed = player ? player.speed ?? 0 : 0, plMove = plSpeed > 0.15;
    const plX = plMove ? player.x + Math.sin(player.heading) * plSpeed * P.playerLead : 0;
    const plZ = plMove ? player.z + Math.cos(player.heading) * plSpeed * P.playerLead : 0;
    // cars per edge, sorted by s (fixed-capacity arrays + count, insertion sort: no allocation per step)
    for (let i = 0; i < net.edges.length; i++) net.edges[i].n = 0;
    for (let i = 0; i < sim.length; i++) { const c = sim[i], e = c.edge; e.cars[e.n++] = c; }
    for (let i = 0; i < net.edges.length; i++) {
      const e = net.edges[i], a = e.cars;
      for (let p = 1; p < e.n; p++) { const x = a[p]; let q = p - 1; while (q >= 0 && a[q].s > x.s) { a[q + 1] = a[q]; q--; } a[q + 1] = x; }
    }

    // pass 1: obstacles and acceleration
    for (const c of sim) {
      const car = cars[c.i];
      const v = c.v;
      let v0 = c.edge.vmax * c.v0f;
      let acc = freeAcc(v, v0);
      let minGap = 1e9;
      // anticipate slower edges (turns, loop)
      for (let k = 0, d = c.edge.path.len - c.s; k < c.route.length && d <= ROUTE_REACH; d += c.route[k].path.len, k++) {
        const e = c.route[k], dd = Math.max(0, d - c.hl);
        const vAllow = Math.sqrt(e.vmax * e.vmax * c.v0f * c.v0f + 2 * P.bComf * 0.7 * dd);
        if (vAllow < v0) { v0 = vAllow; acc = Math.min(acc, freeAcc(v, v0)); }
      }
      // path leader
      for (let k = -1, d = -c.s; k < c.route.length && (k < 0 || d <= ROUTE_REACH); k++) {
        const e = routeEdge(c, k);
        let best = null;
        for (let q = 0; q < e.n; q++) {
          const o = e.cars[q];
          if (o === c) continue;
          if (k < 0 && o.s <= c.s) continue;
          if (!best || o.s < best.s) best = o;
        }
        if (best) {
          const gap = (k < 0 ? best.s - c.s : d + best.s) - c.hl - best.hl;
          acc = Math.min(acc, freeAcc(v, v0) + idm(v, gap, v - best.v, P.s0));
          minGap = Math.min(minGap, gap);
          break;
        }
        d = k < 0 ? c.edge.path.len - c.s : d + e.path.len;
      }
      // gates: the next controlled junction entry along the route
      c.gateEdge = -1; c.gateOk = true;
      for (let k = -1, d = -c.s; k < c.route.length && (k < 0 || d <= ROUTE_REACH); k++) {
        const e = routeEdge(c, k);
        const dNext = k < 0 ? c.edge.path.len - c.s : d + e.path.len;
        if (e.type !== 'lane' || e.gateJ === undefined) { d = dNext; continue; }
        if (dNext - c.hl > P.look) break;
        const nextIdx = k + 1;               // route index of the junction piece after e
        const nxt = c.route[nextIdx];
        if (!nxt) break;
        const J = net.junctions[e.gateJ];
        const barD = (k < 0 ? (e.barS ?? e.path.len) - c.s : d + (e.barS ?? e.path.len)) - c.hl; // front bumper → bar
        let ok = true;
        if (e.control === 'signal') {
          const ph = st.signals[e.sig]?.phase || 'all-red';
          const green = ph === e.greenPh, yellow = ph === e.yellowPh;
          if (barD < -0.5) ok = true;                                  // already over the bar
          else if (green) ok = true;
          else if (yellow) ok = c.committed === e.id || barD < v * v / (2 * 3.2) + 0.5;
          else ok = c.committed === e.id && barD < 1.5;
          if (ok && (green || yellow) && barD < v * v / (2 * 3.2) + 1) c.committed = e.id;
        } else if (e.control === 'stop' && barD > -0.5) {
          if (k < 0 && barD < 1.6 && v < 0.25) c.stopT += dt;
          ok = c.stopT >= P.stopWait && conflictClear(c, J, e);
        }
        if (ok && nxt.type === 'turn' && nxt.turn === 'left' && e.control !== 'stop' && barD > -0.5) {
          ok = conflictClear(c, J, e);
        }
        if (ok && barD > -0.5) ok = roomAfter(c, nextIdx);
        if (k < 0 && barD < -0.5) ok = true;
        c.gateEdge = e.id; c.gateOk = ok;
        if (!ok) {
          acc = Math.min(acc, freeAcc(v, v0) + idm(v, barD, v, P.s0Stop));
          minGap = Math.min(minGap, barD);
        }
        break;
      }
      // corridor: player, pedestrians and crossing cars in the swept path ahead
      nPts = 0; curHw = c.hw; curX = car.x; curZ = car.z;
      {
        const lim = Math.min(P.look, 8 + v * 3.2);
        let sEdge = c.s + c.hl, e = c.edge, k = -1, d = 0;
        while (d <= lim && nPts < 60) {
          while (sEdge > e.path.len) { sEdge -= e.path.len; k++; e = c.route[k]; if (!e) break; }
          if (!e) break;
          poseAt(e.path, sEdge, pose);
          lookPts[nPts * 3] = pose.x; lookPts[nPts * 3 + 1] = pose.z; lookPts[nPts * 3 + 2] = d; nPts++;
          sEdge += 1.5; d += 1.5;
        }
      }
      c.nBlk = 0;
      if (player) {
        const g = corridor(player.x, player.z, 0.35, 1.2);
        if (g < 1e9) { acc = Math.min(acc, freeAcc(v, v0) + idm(v, g, v, P.s0Stop)); minGap = Math.min(minGap, g); }
        // the corridor starts at the front bumper: a player beside the front half (stepped in from the side) holds the car
        const bx = player.x - curX, bz = player.z - curZ, br = c.hl + 1;
        if (bx * bx + bz * bz < br * br) {
          const fx = Math.sin(car.heading), fz = Math.cos(car.heading), along = bx * fx + bz * fz;
          if (along >= 0 && along <= c.hl && Math.abs(bx * fz - bz * fx) < c.hw + 0.5) {
            const gb = along - c.hl - 1.55;
            acc = Math.min(acc, freeAcc(v, v0) + idm(v, gb, v, P.s0Stop)); minGap = Math.min(minGap, gb);
          }
        }
        // a player walking or running into the lane: brake for where they will be (no hard stop: they may turn back)
        if (plMove) {
          const gp = corridor(plX, plZ, 0.35, 1.2);
          if (gp < 1e9) acc = Math.min(acc, freeAcc(v, v0) + idm(v, gp, v, P.s0Stop));
        }
      }
      for (const p of peds) {
        const g = corridor(p.x, p.z, 0.3, 1.2);
        if (g < 1e9) { acc = Math.min(acc, freeAcc(v, v0) + idm(v, g, v, P.s0Stop)); minGap = Math.min(minGap, g); }
      }
      for (const o of sim) {
        if (o === c || o.edge === c.edge || c.route.includes(o.edge)) continue;   // same flow: handled by the leader
        const oc = cars[o.i];
        if (dist2(oc.x, oc.z, curX, curZ) > R2) continue;
        const fx = Math.sin(oc.heading), fz = Math.cos(oc.heading), off = o.hl - o.hw;
        let g = 1e9;
        for (let t = -1; t <= 1; t++) g = Math.min(g, corridor(oc.x + fx * t * off, oc.z + fz * t * off, o.hw, 0.6));
        if (g < 1e9) {
          const b = c.blk[c.nBlk++];
          b.o = o; b.g = g; b.vo = Math.max(0, o.v * Math.cos(oc.heading - car.heading));
        }
      }
      c.accBase = acc; c.v0 = v0; c.minGap = minGap;
    }
    // pass 2: crossing cars — if two cars see each other, the one further from the conflict (then higher id) yields
    for (const c of sim) {
      let acc = c.accBase;
      for (let q = 0; q < c.nBlk; q++) {
        const { o, g, vo } = c.blk[q];
        let mg = -1;
        for (let r = 0; r < o.nBlk; r++) if (o.blk[r].o === c) { mg = o.blk[r].g; break; }
        if (mg >= 0 && (mg > g + 0.5 || (Math.abs(mg - g) <= 0.5 && o.i > c.i))) continue; // they yield to us
        acc = Math.min(acc, freeAcc(c.v, c.v0) + idm(c.v, g, c.v - vo, P.s0Stop));
        c.minGap = Math.min(c.minGap, g);
      }
      c.acc = Math.max(-P.bMax, Math.min(P.aMax, acc));
    }
    // pass 3: integrate and move
    for (const c of sim) {
      const car = cars[c.i];
      let v = Math.max(0, c.v + c.acc * dt);
      let ds = v * dt;
      if (c.minGap < 1e8 && ds > c.minGap - 0.05) { ds = Math.max(0, c.minGap - 0.05); v = Math.min(v, ds / dt); }
      c.v = v;
      c.s += ds;
      let respawn = false;
      while (c.s > c.edge.path.len) {
        const nx = c.route.shift();
        if (!nx) { respawn = true; break; }
        c.s -= c.edge.path.len;
        if (c.edge.type === 'lane') { c.fromArm = c.edge.arm; c.stopT = 0; c.committed = -1; }
        c.edge = nx;
        planRoute(c);
      }
      if (respawn) {
        // pooled: reappear at a free entry with a new identity (rare: allocation here is fine)
        const far = e => Math.hypot(e.path.X[0] - car.x, e.path.Z[0] - car.z) > 60;   // not a visible U-turn
        const free = net.entries.filter(e => far(e) && !sim.some(o => o !== c && o.edge === e && o.s < 25));
        if (free.length) {
          newIdentity(c.i, rSpawn);
          placeCar(c.i, free[Math.floor(rSpawn.next() * free.length)], 0, 7);
        } else c.s = c.edge.path.len;
      }
      poseAt(c.edge.path, c.s, pose);
      car.x = pose.x; car.z = pose.z; car.heading = Math.atan2(Math.sin(pose.h), Math.cos(pose.h));
      car.speed = c.v;
      car.braking = c.acc < -0.45 || c.v < 0.3;
      // indicators: an upcoming turn within 40 m, or on it
      let sig = null;
      if (c.edge.type === 'turn') sig = c.edge.turn;
      else for (let k = 0, d = c.edge.path.len - c.s; k < c.route.length; d += c.route[k].path.len, k++) {
        const e = c.route[k];
        if (d - c.hl > 40) break;
        if (e.type === 'turn') { sig = e.turn; break; }
        if (e.type === 'lane') break;
      }
      car.signalLeft = sig === 'left'; car.signalRight = sig === 'right';
      const m = minutes;
      car.lights = m >= P.dusk + c.lightOff || m < P.dawn + c.lightOff;
    }
  }
  // initialise poses
  for (const c of sim) { poseAt(c.edge.path, c.s, pose); Object.assign(cars[c.i], { x: pose.x, z: pose.z, heading: pose.h, speed: c.v }); }

  return {
    parked,
    cars,
    net,
    /** internal per-car view for tests / debugging (read-only use) */
    debug: () => sim.map(c => ({ edge: c.edge.id, type: c.edge.type, control: c.edge.control, barS: c.edge.barS, hl: c.hl, s: c.s, v: c.v, gateOk: c.gateOk, gateEdge: c.gateEdge, stopT: c.stopT, committed: c.committed })),
    stopWait: P.stopWait,
    colliders(add) {
      for (const p of parked) { const k = KINDS[p.kind]; add.addOrientedBox(p.x, p.z, k.W / 2, k.L / 2, p.heading, k.H, 'parked'); }
    },
    step,
  };
}

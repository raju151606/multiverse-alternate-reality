// South Park, San Francisco, Jan 2000 — the single source of truth for map geometry.
// Pure data + pure helpers. No three.js, no DOM. See RULEBOOK.md §3–§4.
// Axes: +X toward 2nd St, +Z toward Bryant St, origin = centre of the park oval. Metres.
// Heading convention (sim & view): direction = (sin h, cos h) in (x, z); a model built facing +Z
// is oriented with object.rotation.y = h.
import { makeRng } from './rng.mjs';

export const H = { road: 0, curb: 0.15, sidewalk: 0.15, lot: 0.15, lawn: 0.2 };

export const STREET = {
  halfWidth: 9,        // curb-to-curb 18 m
  sidewalk: 3.6,
  get propertyOffset() { return this.halfWidth + this.sidewalk; }, // 12.6
  lane: 3.3,
  parking: 2.4,
};

export const SP = {     // South Park (stadium shape around the origin)
  straightHalf: 58,     // straights run x ∈ [-58, 58]
  lawn: 15,             // lawn half-width / cap radius
  parkWalk: 2.5,        // park-side sidewalk
  road: 10,             // 2×3.0 lanes + 2×2.0 parking
  lane: 3.0,
  parking: 2.0,
  outerWalk: 3,
  get innerCurb() { return this.lawn + this.parkWalk; },        // 17.5
  get outerCurb() { return this.innerCurb + this.road; },        // 27.5
  get property() { return this.outerCurb + this.outerWalk; },    // 30.5
  stub: { roadHalf: 5, walkHalf: 8 },
};

// Outer streets. axis 'z' = street runs along Z (fixed x). dir: travel directions present.
export const streets = [
  { id: 'second',  name: '2nd St',      axis: 'z', at: 125,  oneWay: false },
  { id: 'third',   name: '3rd St',      axis: 'z', at: -125, oneWay: true, flow: -1 }, // toward −Z
  { id: 'brannan', name: 'Brannan St',  axis: 'x', at: -84,  oneWay: false },
  { id: 'bryant',  name: 'Bryant St',   axis: 'x', at: 84,   oneWay: true, flow: -1 }, // toward −X
];
export const streetById = Object.fromEntries(streets.map(s => [s.id, s]));
export const STREET_EXTENT = 260; // streets drawn/simulated from −260..260 along their axis

export const BLOCK = {
  x: 125 - STREET.propertyOffset,  // 112.4 property line half-extent in X
  z: 84 - STREET.propertyOffset,   // 71.4
};

// ---------- surfaces ----------
export function stadiumDist(x, z) {
  const dx = Math.max(Math.abs(x) - SP.straightHalf, 0);
  return Math.hypot(dx, z);
}

/** Surface kind at a point: 'road' | 'sidewalk' | 'lawn' | 'lot' */
export function surfaceAt(x, z) {
  for (const s of streets) {
    const d = s.axis === 'z' ? Math.abs(x - s.at) : Math.abs(z - s.at);
    if (d < STREET.halfWidth) return 'road';
  }
  for (const s of streets) {
    const d = s.axis === 'z' ? Math.abs(x - s.at) : Math.abs(z - s.at);
    if (d < STREET.propertyOffset) return 'sidewalk';
  }
  const ax = Math.abs(x);
  if (ax < BLOCK.x && Math.abs(z) < BLOCK.z) {
    // the oval first (lawn, inner walk, loop road), so the stubs never claim the park caps
    const d = stadiumDist(x, z);
    if (d < SP.lawn) return 'lawn';
    if (d < SP.innerCurb) return 'sidewalk';
    if (d < SP.outerCurb) return 'road';
    // stubs run from the loop road out to 2nd / 3rd St
    if (Math.abs(z) < SP.stub.roadHalf && ax > SP.straightHalf) return 'road';
    if (Math.abs(z) < SP.stub.walkHalf && ax > SP.straightHalf + SP.property - 0.01) return 'sidewalk';
    if (d < SP.property) return 'sidewalk';
  }
  return 'lot';
}
export function groundHeight(x, z) { return H[surfaceAt(x, z)]; }

// ---------- lots ----------
const ARCH = {
  victorian:  { w: [7.6, 7.6], stories: [2, 3] },
  loft:       { w: [15, 30],   stories: [3, 5] },
  commercial: { w: [8, 15],    stories: [1, 2] },
  industrial: { w: [12, 24],   stories: [1, 1] },
  parking:    { w: [18, 28],   stories: [0, 0] },
};
const MIX = {
  park:    { victorian: 0.45, loft: 0.42, commercial: 0.13 },
  outer:   { loft: 0.42, industrial: 0.25, commercial: 0.2, parking: 0.08, victorian: 0.05 },
  context: { loft: 0.45, industrial: 0.28, commercial: 0.2, victorian: 0.07 },
};

/**
 * Split a frontage band into lots.
 * band = { along:'x'|'z', a0, a1, d0, d1, front:'+x'|'-x'|'+z'|'-z', street, mix, context, corners }
 * a = coordinate along the frontage, d = coordinate across (depth).
 */
function splitBand(rng, band, out) {
  let a = band.a0;
  const lots = [];
  while (band.a1 - a > 0.01) {
    const first = lots.length === 0;
    let arch = rng.weighted(MIX[band.mix]);
    if (band.corners && first) arch = 'commercial';
    const spec = ARCH[arch];
    let w = spec.w[0] + (spec.w[1] - spec.w[0]) * rng.next();
    if (band.a1 - (a + w) < 6) w = band.a1 - a;             // absorb a sliver remainder
    lots.push({ arch, a0: a, a1: a + w });
    a += w;
  }
  if (band.corners && lots.length > 1) lots[lots.length - 1].arch = 'commercial';
  for (const [i, l] of lots.entries()) {
    const spec = ARCH[l.arch];
    const [x0, x1, z0, z1] = band.along === 'x' ? [l.a0, l.a1, band.d0, band.d1] : [band.d0, band.d1, l.a0, l.a1];
    out.push({
      id: `${band.id}-${i}`,
      x0, x1, z0, z1,
      front: band.front, street: band.street,
      arch: l.arch,
      stories: rng.int(spec.stories[0], spec.stories[1]),
      corner: !!band.corners && (i === 0 || i === lots.length - 1),
      context: !!band.context,
      seed: Math.floor(rng.next() * 1e9),
    });
  }
}

function buildLots(seed) {
  const rng = makeRng(seed);
  const out = [];
  const B = BLOCK, P = SP.property, S = SP.straightHalf, PO = STREET.propertyOffset;
  const wedgeX = 92;                 // where wedge lots stop and 2nd/3rd-facing lots begin
  const inner = -B.z + 20.4;         // −51: split between outer-street lots and park-facing lots
  const bands = [];
  for (const side of [-1, 1]) {      // −1 north (Brannan), +1 south (Bryant)
    const sName = side < 0 ? 'brannan' : 'bryant';
    const zOut = side * B.z, zMid = side * -inner, zIn = side * P;
    bands.push({ id: `${sName}`, along: 'x', a0: -B.x, a1: B.x, d0: Math.min(zOut, zMid), d1: Math.max(zOut, zMid),
      front: side < 0 ? '-z' : '+z', street: sName, mix: 'outer', corners: true });
    bands.push({ id: `sp-${side < 0 ? 'n' : 's'}`, along: 'x', a0: -S, a1: S, d0: Math.min(zMid, zIn), d1: Math.max(zMid, zIn),
      front: side < 0 ? '+z' : '-z', street: 'southpark', mix: 'park' });
    for (const ex of [-1, 1]) {
      bands.push({ id: `wedge-${side < 0 ? 'n' : 's'}${ex < 0 ? 'w' : 'e'}`, along: 'x',
        a0: ex < 0 ? -wedgeX : S, a1: ex < 0 ? -S : wedgeX, d0: Math.min(zMid, zIn), d1: Math.max(zMid, zIn),
        front: side < 0 ? '+z' : '-z', street: 'southpark', mix: 'park' });
      const st = ex < 0 ? 'third' : 'second';
      bands.push({ id: `${st}-${side < 0 ? 'n' : 's'}`, along: 'z',
        a0: side < 0 ? inner : SP.stub.walkHalf, a1: side < 0 ? -SP.stub.walkHalf : -inner,
        d0: ex < 0 ? -B.x : wedgeX, d1: ex < 0 ? -wedgeX : B.x,
        front: ex < 0 ? '-x' : '+x', street: st, mix: 'outer' });
    }
  }
  // context frontage across each outer street (one row, depth 20, facing the block)
  const cx0 = 125 + PO, cz0 = 84 + PO, D = 20;
  bands.push({ id: 'ctx-brannan', along: 'x', a0: -B.x, a1: B.x, d0: -cz0 - D, d1: -cz0, front: '+z', street: 'brannan', mix: 'context', context: true, corners: true });
  bands.push({ id: 'ctx-bryant',  along: 'x', a0: -B.x, a1: B.x, d0: cz0, d1: cz0 + D, front: '-z', street: 'bryant', mix: 'context', context: true, corners: true });
  bands.push({ id: 'ctx-second',  along: 'z', a0: -B.z, a1: B.z, d0: cx0, d1: cx0 + D, front: '-x', street: 'second', mix: 'context', context: true, corners: true });
  bands.push({ id: 'ctx-third',   along: 'z', a0: -B.z, a1: B.z, d0: -cx0 - D, d1: -cx0, front: '+x', street: 'third', mix: 'context', context: true, corners: true });
  // diagonal corner blocks (two lots each, facing the two streets)
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const xa = sx * cx0, xb = sx * (cx0 + 40), za = sz * cz0, zb = sz * (cz0 + 40);
    bands.push({ id: `ctx-c${sx}${sz}`, along: 'x', a0: Math.min(xa, xb), a1: Math.max(xa, xb), d0: Math.min(za, za + sz * D), d1: Math.max(za, za + sz * D),
      front: sz < 0 ? '+z' : '-z', street: sz < 0 ? 'brannan' : 'bryant', mix: 'context', context: true, corners: true });
  }
  for (const b of bands) {
    if (b.a1 < b.a0) [b.a0, b.a1] = [b.a1, b.a0];
    splitBand(rng.fork(b.id), b, out);
  }
  return out;
}

// ---------- park ----------
function buildPark(seed) {
  const rng = makeRng(seed);
  const paths = [
    { id: 'spine', x0: -SP.straightHalf - 12, z0: 0, x1: SP.straightHalf + 12, z1: 0, width: 3 },
    { id: 'crossW', x0: -30, z0: -SP.lawn, x1: -30, z1: SP.lawn, width: 2.4 },
    { id: 'crossE', x0: 30, z0: -SP.lawn, x1: 30, z1: SP.lawn, width: 2.4 },
  ];
  const playground = { x0: 44, x1: 62, z0: -8, z1: 8 };
  const onPath = (x, z, pad) => paths.some(p => {
    if (p.z0 === p.z1) return Math.abs(z - p.z0) < p.width / 2 + pad && x > p.x0 - pad && x < p.x1 + pad;
    return Math.abs(x - p.x0) < p.width / 2 + pad && z > p.z0 - pad && z < p.z1 + pad;
  });
  const inPlay = (x, z, pad) => x > playground.x0 - pad && x < playground.x1 + pad && z > playground.z0 - pad && z < playground.z1 + pad;
  const trees = [];
  for (let tries = 0; tries < 4000 && trees.length < 30; tries++) {
    const x = rng.range(-SP.straightHalf - 12, SP.straightHalf + 12), z = rng.range(-SP.lawn + 2, SP.lawn - 2);
    if (stadiumDist(x, z) > SP.lawn - 2.2) continue;
    if (onPath(x, z, 2.2) || inPlay(x, z, 2.5)) continue;
    if (trees.some(t => Math.hypot(t.x - x, t.z - z) < 8)) continue;
    trees.push({ x, z, kind: rng.chance(0.65) ? 'plane' : 'ficus', height: rng.range(6, 12), seed: Math.floor(rng.next() * 1e9) });
  }
  const benches = [];
  for (const x of [-50, -40, -18, -6, 6, 18, 40]) for (const side of [-1, 1]) {
    benches.push({ x: x + rng.range(-1, 1), z: side * 2.6, heading: side < 0 ? 0 : Math.PI });
  }
  return { paths, playground, trees, benches };
}

// ---------- furniture (positions the sim collides with and the roads view renders) ----------
function buildFurniture(seed, lots) {
  const rng = makeRng(seed);
  const f = [];
  const PO = STREET.propertyOffset, HW = STREET.halfWidth;
  const curbIn = HW + 1.15;       // furniture line on outer-street sidewalks (≥ 0.8 m clear of parked cars: play-test wedge)
  const nearIntersection = (a, at) => Math.abs(Math.abs(a) - Math.abs(at)) < PO + 6;
  for (const s of streets) {
    const cross = s.axis === 'z' ? [-84, 84] : [-125, 125];
    for (const side of [-1, 1]) {
      const off = s.at + side * curbIn;
      const blockSide = Math.sign(-s.at) === side; // sidewalk facing our block
      // street lights every 30 m, staggered per side
      for (let a = -STREET_EXTENT + (side > 0 ? 15 : 0); a <= STREET_EXTENT; a += 30) {
        if (cross.some(c => Math.abs(a - c) < PO + 2)) continue;
        const [x, z] = s.axis === 'z' ? [off, a] : [a, off];
        f.push({ kind: 'streetlight', x, z, heading: s.axis === 'z' ? (side > 0 ? -Math.PI / 2 : Math.PI / 2) : (side > 0 ? Math.PI : 0) });
      }
      if (!blockSide) continue;
      // meters along the block-side curb
      const lim = s.axis === 'z' ? BLOCK.z : BLOCK.x;
      for (let a = -lim + 4; a < lim - 4; a += 6.2) {
        if (s.axis === 'z' && Math.abs(a) < SP.stub.walkHalf + 2) continue;
        const [x, z] = s.axis === 'z' ? [off, a] : [a, off];
        if (rng.chance(0.08)) continue;
        f.push({ kind: 'meter', x, z, heading: 0 });
      }
      const hyd = s.axis === 'z' ? [-40, 40] : [-60, 30];
      for (const a of hyd) { const [x, z] = s.axis === 'z' ? [off, a + 3] : [a + 3, off]; f.push({ kind: 'hydrant', x, z, heading: 0 }); }
    }
  }
  // corner items: newsboxes, payphone, trash can, mailbox — on block-side corners
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const x = sx * (BLOCK.x + 1.2), z = sz * (BLOCK.z + 1.2);
    f.push({ kind: 'newsbox', x: x - sx * 3, z: z + sz * 0.6, heading: sz > 0 ? 0 : Math.PI });
    f.push({ kind: 'newsbox', x: x - sx * 3.7, z: z + sz * 0.6, heading: sz > 0 ? 0 : Math.PI });
    f.push({ kind: 'trashcan', x: x - sx * 0.2, z: z - sz * 3, heading: 0 });
    if (sx === sz) f.push({ kind: 'payphone', x: x - sx * 6, z: z + sz * 1.6, heading: sz > 0 ? 0 : Math.PI });
    else f.push({ kind: 'mailbox', x: x - sx * 5, z: z + sz * 1.5, heading: sz > 0 ? 0 : Math.PI });
  }
  f.push({ kind: 'busstop', x: 125 - (HW + 1.6), z: -30, heading: Math.PI / 2 });
  // South Park: park lamps on park-side sidewalk, cobra heads on the outer sidewalk
  const ring = (r, step, phase = 0) => {
    const pts = [];
    const L = 2 * SP.straightHalf * 2 + 2 * Math.PI * r;
    for (let s = phase; s < L; s += step) pts.push(stadiumPoint(r, s / L));
    return pts;
  };
  for (const p of ring(SP.innerCurb - 0.5, 22, 5)) f.push({ kind: 'parklamp', x: p.x, z: p.z, heading: p.heading });
  for (const p of ring(SP.outerCurb + 1.15, 34, 12)) {
    if (Math.abs(p.z) < SP.stub.walkHalf + 2 && Math.abs(p.x) > SP.straightHalf) continue;
    f.push({ kind: 'streetlight', x: p.x, z: p.z, heading: p.heading - Math.PI / 2 });
  }
  for (const p of ring(SP.outerCurb + 1.15, 17, 3)) {
    if (Math.abs(p.z) < SP.stub.walkHalf + 2 && Math.abs(p.x) > SP.straightHalf) continue;
    if (rng.chance(0.4)) f.push({ kind: 'streettree', x: p.x, z: p.z, heading: 0, seed: Math.floor(rng.next() * 1e9) });
  }
  for (const p of ring(SP.innerCurb - 0.6, 40, 20)) f.push({ kind: 'trashcan', x: p.x, z: p.z, heading: 0 });
  // stop signs where the stubs meet 2nd/3rd
  for (const ex of [-1, 1]) f.push({ kind: 'stopsign', x: ex * (BLOCK.x - 0.6), z: ex * (SP.stub.roadHalf + 0.8), heading: ex > 0 ? -Math.PI / 2 : Math.PI / 2 });
  return f;
}

/** Point on a stadium loop of half-width r. t ∈ [0,1). Starts at (−S, −r) heading +X (north straight). */
export function stadiumPoint(r, t) {
  const S = SP.straightHalf;
  const L = 4 * S + 2 * Math.PI * r;
  let s = ((t % 1) + 1) % 1 * L;
  if (s < 2 * S) return { x: -S + s, z: -r, heading: Math.PI / 2 };
  s -= 2 * S;
  if (s < Math.PI * r) { const a = s / r; return { x: S + r * Math.sin(a), z: -r * Math.cos(a), heading: Math.PI / 2 - a }; }
  s -= Math.PI * r;
  if (s < 2 * S) return { x: S - s, z: r, heading: -Math.PI / 2 };
  s -= 2 * S;
  const a = s / r; return { x: -S - r * Math.sin(a), z: r * Math.cos(a), heading: -Math.PI / 2 - a };
}
export function stadiumLength(r) { return 4 * SP.straightHalf + 2 * Math.PI * r; }

// ---------- lanes (for traffic) ----------
function buildLanes() {
  const lanes = [];
  const L = STREET.lane, E = STREET_EXTENT;
  for (const s of streets) {
    const offs = s.oneWay ? [-1.5 * L, -0.5 * L, 0.5 * L, 1.5 * L] : [0.5 * L, 1.5 * L, -0.5 * L, -1.5 * L];
    offs.forEach((o, i) => {
      // travel direction along the axis: +1 or −1
      let dir;
      if (s.oneWay) dir = s.flow;
      else dir = i < 2 ? 1 : -1;
      // right-hand traffic: for 'z' streets, +Z travel sits at −X offset; for 'x' streets, +X travel sits at +Z offset
      let off = Math.abs(o) * (s.oneWay ? Math.sign(o) : (s.axis === 'z' ? -dir : dir));
      const a0 = -E * dir, a1 = E * dir;
      const p0 = s.axis === 'z' ? { x: s.at + off, z: a0 } : { x: a0, z: s.at + off };
      const p1 = s.axis === 'z' ? { x: s.at + off, z: a1 } : { x: a1, z: s.at + off };
      lanes.push({ id: `${s.id}-${i}`, street: s.id, kind: 'line', p0, p1, dir, offset: off, curbSide: Math.abs(off) > L });
    });
  }
  // South Park loop: inner lane (r = 21) travels +X on the north straight, outer lane (r = 24) the reverse
  lanes.push({ id: 'sp-inner', street: 'southpark', kind: 'loop', r: SP.innerCurb + SP.parking + SP.lane / 2, reverse: false });
  lanes.push({ id: 'sp-outer', street: 'southpark', kind: 'loop', r: SP.outerCurb - SP.parking - SP.lane / 2, reverse: true });
  return lanes;
}

// ---------- parking slots ----------
// Road-marking positions shared by roads (paint) and traffic (where cars stop).
export const MARKINGS = {
  signalBarFromBox: 4.85, // signal stop bar: this far behind the junction box edge (curb line)
  stubBarInset: 1.65,     // stub stop bar: this far inside the block property line
};

// ---------- curb uses: driveways and painted curbs (shared by roads paint, buildings doors, parking) ----------
// driveways: { lot, street, side, along, width } — side = which side of the street centre (−1/+1), along = position on the street axis.
// zones: { street, side, a0, a1, kind: 'red' | 'yellow' | 'green' } — red = hydrant / bus stop (no parking), yellow = loading, green = short-term.
function buildCurbs(seed, lots, furniture) {
  const rng = makeRng(seed);
  const driveways = [], zones = [];
  for (const lot of lots) {
    const s = streetById[lot.street];
    if (!s) continue;
    const cxL = (lot.x0 + lot.x1) / 2, czL = (lot.z0 + lot.z1) / 2;
    const side = Math.sign((s.axis === 'z' ? cxL : czL) - s.at);
    const along = s.axis === 'z' ? czL : cxL;
    const len = s.axis === 'z' ? lot.z1 - lot.z0 : lot.x1 - lot.x0;
    if (lot.arch === 'industrial' || lot.arch === 'parking') {
      const width = lot.arch === 'parking' ? 6 : 4.4;
      const a = along + (lot.arch === 'parking' ? 0 : rng.range(-0.25, 0.25) * (len - width - 2));
      driveways.push({ lot: lot.id, street: s.id, side, along: a, width });
    } else if (!lot.context && lot.arch === 'commercial' && rng.chance(0.4)) {
      zones.push({ street: s.id, side, a0: along - 3.5, a1: along + 3.5, kind: rng.chance(0.75) ? 'yellow' : 'green' });
    }
  }
  for (const fu of furniture) {
    if (fu.kind !== 'hydrant' && fu.kind !== 'busstop') continue;
    const s = streets.find(s => Math.abs((s.axis === 'z' ? fu.x : fu.z) - s.at) < STREET.propertyOffset);
    if (!s) continue;
    const side = Math.sign((s.axis === 'z' ? fu.x : fu.z) - s.at), along = s.axis === 'z' ? fu.z : fu.x;
    const half = fu.kind === 'busstop' ? 9 : 1.6;
    zones.push({ street: s.id, side, a0: along - half, a1: along + half, kind: 'red' });
  }
  return { driveways, zones };
}

function buildParking(curbs) {
  const slots = [];
  const PL = STREET.halfWidth - STREET.parking / 2; // 7.8
  for (const s of streets) for (const side of [-1, 1]) {
    for (let a = -STREET_EXTENT + 10; a < STREET_EXTENT - 10; a += 6.4) {
      // skip only where a cross street meets this one (not every crossing coordinate on every street)
      if (streets.some(c => c.axis !== s.axis && Math.abs(a - c.at) < STREET.propertyOffset + 4)) continue;
      if (s.axis === 'z' && Math.abs(a) < SP.stub.walkHalf + 3 && side === Math.sign(-s.at)) continue;
      // heading: parked with traffic flow on that side (right-hand)
      let heading;
      if (s.axis === 'z') heading = (s.oneWay ? s.flow < 0 : side > 0) ? Math.PI : 0;
      else heading = (s.oneWay ? s.flow < 0 : side < 0) ? -Math.PI / 2 : Math.PI / 2;
      // keep driveways and painted curbs clear (a car is ~5 m long: 2.2 m margin each way from the slot centre)
      if (curbs.driveways.some(d => d.street === s.id && d.side === side && Math.abs(d.along - a) < d.width / 2 + 2.2)) continue;
      if (curbs.zones.some(zn => zn.street === s.id && zn.side === side && zn.kind !== 'green' && a > zn.a0 - 2.2 && a < zn.a1 + 2.2)) continue;
      const [x, z] = s.axis === 'z' ? [s.at + side * PL, a] : [a, s.at + side * PL];
      slots.push({ x, z, heading, street: s.id });
    }
  }
  for (const [r, rev] of [[SP.innerCurb + SP.parking / 2, false], [SP.outerCurb - SP.parking / 2, true]]) {
    const L = stadiumLength(r), n = Math.floor(L / 6.2);
    for (let i = 0; i < n; i++) {
      const p = stadiumPoint(r, i / n);
      if (Math.abs(p.z) < SP.stub.roadHalf + 4 && Math.abs(p.x) > SP.straightHalf) continue;
      slots.push({ x: p.x, z: p.z, heading: rev ? p.heading + Math.PI : p.heading, street: 'southpark' });
    }
  }
  return slots;
}

// ---------- signals ----------
function buildSignals() {
  const sig = [];
  for (const x of [-125, 125]) for (const z of [-84, 84]) sig.push({ id: `sig${x > 0 ? 'E' : 'W'}${z > 0 ? 'S' : 'N'}`, x, z, offset: (x > 0 ? 0 : 17) + (z > 0 ? 9 : 0) });
  return sig;
}
export const SIGNAL_CYCLE = [ // seconds; 'ns' = streets along Z (2nd, 3rd)
  ['ns-green', 28], ['ns-yellow', 4], ['all-red', 2], ['ew-green', 28], ['ew-yellow', 4], ['all-red', 2],
];

export function createLayout(seed = 2000) {
  const lots = buildLots(seed);
  const furniture = buildFurniture(seed + 2, lots);
  const curbs = buildCurbs(seed + 3, lots, furniture);
  // main entrance of every built lot, on its front property line: buildings draws its main door here,
  // pedestrians enter and leave here. Deterministic from the lot's own seed.
  for (const l of lots) {
    if (l.arch === 'parking') continue;
    const alongX = l.front === '+z' || l.front === '-z';
    const a0 = alongX ? l.x0 : l.z0, a1 = alongX ? l.x1 : l.z1, len = a1 - a0;
    const u = ((l.seed >>> 8) % 1000) / 1000 - 0.5;               // −0.5..0.5
    let a;
    if (l.arch === 'victorian') a = u < 0 ? a0 + 1.6 : a1 - 1.6;   // SF Victorians: side entry beside the bay
    else a = (a0 + a1) / 2 + u * Math.max(0, len - 5) * 0.5;       // stay ≥ 2.5 m from the lot corners
    if (l.arch === 'industrial') {                                  // keep the personnel door ≥ 3.5 m from the curb driveway
      const d = curbs.driveways.find(dw => dw.lot === l.id);
      if (d && Math.abs(d.along - a) < d.width / 2 + 3.5) {
        const lo = d.along - d.width / 2 - 3.5, hi = d.along + d.width / 2 + 3.5;
        a = (lo - a0 >= 2.5) && (lo - a0 >= a1 - hi) ? lo : Math.min(hi, a1 - 2.5);
      }
    }
    const fx = l.front === '+x' ? l.x1 : l.front === '-x' ? l.x0 : null;
    const fz = l.front === '+z' ? l.z1 : l.front === '-z' ? l.z0 : null;
    l.entry = alongX ? { x: a, z: fz } : { x: fx, z: a };
  }
  return {
    seed, H, STREET, SP, BLOCK, MARKINGS, streets, streetById, STREET_EXTENT,
    lots,
    park: buildPark(seed + 1),
    furniture, curbs,
    lanes: buildLanes(),
    parking: buildParking(curbs),
    signals: buildSignals(),
    surfaceAt, groundHeight, stadiumPoint, stadiumLength, stadiumDist,
    spawn: { x: 0, z: -(SP.outerCurb + 1.5), heading: Math.PI / 2 },
  };
}

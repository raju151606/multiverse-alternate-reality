// What a generated interior looks like and how it is solid: plain arrays, no three.js, so it can be tested and
// timed in node. From one interior (life/src/interiors) and its building (frame, floor levels, the facade's
// openings) it makes: the shell (floors, ceilings, walls with their door and window holes, stairs, door leaves)
// as vertex-coloured triangles in world metres; the window glass; furniture placements (kind, position, heading,
// colour) for the shared instanced meshes; collision boxes; and the walking surfaces (floors and stair ramps).
import { KINDS, turn } from '../../../life/src/interiors/catalog.mjs';
import { toWorld, headingOf } from '../sim/sites.mjs';

const WALL_T = 0.1, SKIN = 0.06, DOOR_H = 2.1;
// colours (linear-ish sRGB triplets 0..1) by room kind: [floor, wall, floor cell]
// cells of the interior atlas: 0 plaster, 1 wood boards, 2 chequer tile, 3 carpet, 4 lino, 5 concrete
const ROOM_LOOK = {
  'cafe-front': [[0.5, 0.34, 0.21], [0.54, 0.32, 0.22], 1], counter: [[0.8, 0.79, 0.76], [0.54, 0.32, 0.22], 2], kitchen: [[0.8, 0.8, 0.76], [0.9, 0.9, 0.86], 4],
  backroom: [[0.55, 0.42, 0.3], [0.82, 0.8, 0.7], 1], wc: [[0.85, 0.85, 0.82], [0.88, 0.9, 0.88], 2], stair: [[0.5, 0.38, 0.27], [0.84, 0.8, 0.72], 1], storage: [[0.55, 0.54, 0.5], [0.8, 0.78, 0.72], 5],
  hall: [[0.5, 0.36, 0.24], [0.86, 0.82, 0.7], 1], parlour: [[0.55, 0.37, 0.22], [0.78, 0.82, 0.72], 1], bedroom: [[0.55, 0.38, 0.24], [0.84, 0.78, 0.72], 1], 'home-kitchen': [[0.82, 0.78, 0.66], [0.9, 0.86, 0.66], 4],
  bath: [[0.9, 0.9, 0.88], [0.82, 0.88, 0.88], 2], reception: [[0.42, 0.45, 0.5], [0.86, 0.85, 0.8], 3], office: [[0.42, 0.45, 0.5], [0.86, 0.85, 0.8], 3], 'open-office': [[0.5, 0.48, 0.46], [0.88, 0.86, 0.82], 3],
  meeting: [[0.42, 0.45, 0.5], [0.86, 0.85, 0.8], 3], kitchenette: [[0.8, 0.8, 0.76], [0.9, 0.9, 0.86], 4], server: [[0.5, 0.5, 0.5], [0.8, 0.8, 0.8], 5], lobby: [[0.6, 0.58, 0.55], [0.82, 0.8, 0.76], 2],
  'shop-floor': [[0.7, 0.7, 0.66], [0.88, 0.86, 0.8], 4], workshop: [[0.52, 0.52, 0.5], [0.72, 0.7, 0.66], 5], garage: [[0.5, 0.5, 0.48], [0.7, 0.7, 0.68], 5], files: [[0.42, 0.45, 0.5], [0.86, 0.85, 0.8], 3],
};
// shell cells beyond the floor ones: 9 painted brick (loft skins), 16 suspended ceiling tiles (offices), 20 pressed tin
// (the stamped-metal ceilings of storefronts built after 1906)
const OFFICE_CEIL = new Set(['reception', 'office', 'open-office', 'meeting', 'files', 'server', 'kitchenette']);
const TIN_CEIL = new Set(['cafe-front', 'counter', 'shop-floor']);
const BRICK_ROOMS = new Set(['open-office', 'lobby', 'workshop', 'garage', 'meeting', 'kitchenette', 'server', 'storage']);
const CEIL = [0.9, 0.89, 0.86], STEP = [0.5, 0.36, 0.24], DOORC = [0.42, 0.28, 0.17], RAIL = [0.3, 0.22, 0.15];

/**
 * Trim bands for a room, by building style and room kind: [y0, y1 (m above the floor), depth (cm), colour, cell].
 * Victorian: tall painted skirting, a picture rail, a cornice; halls, front rooms and dining rooms get a panelled
 * wainscot with a dado rail. Café: dark wood wainscot to the counter top. Offices: low rubber skirting. Lofts: a plain
 * timber skirting against the brick.
 */
function TRIM(style, kind, h, wc) {
  const paint = [0.93, 0.91, 0.86], deep = [wc[0] * 0.62, wc[1] * 0.6, wc[2] * 0.58], darkWood = [0.3, 0.19, 0.11];
  const out = [];
  if (kind === 'stair' || kind === 'server' || kind === 'garage') return [[0, 0.1, 1.2, [0.25, 0.24, 0.23], 0]];
  if (kind === 'cafe-front' || kind === 'counter') {
    out.push([0, 0.16, 2.2, darkWood, 1], [0.16, 1.02, 1.2, [0.4, 0.26, 0.15], 17], [1.02, 1.08, 2.6, darkWood, 1], [h - 0.14, h - 0.02, 5, paint, 0]);
    if (h > 3.0) out.push([h - 0.62, h - 0.57, 1.6, darkWood, 1], [h - 0.57, h - 0.14, 0.3, [0.88, 0.82, 0.68], 0]);
    return out;
  }
  if (style === 'victorian') {
    out.push([0, 0.22, 2, paint, 0], [h - 0.17, h - 0.02, 6, paint, 0], [h - 0.48, h - 0.44, 1.8, paint, 0]);
    if (kind === 'hall' || kind === 'parlour' || kind === 'home-kitchen' || kind === 'stair') out.push([0.22, 0.88, 1, deep, 18], [0.88, 0.94, 2.2, paint, 0]);
    return out;
  }
  if (style === 'loft' || style === 'industrial') return [[0, 0.12, 1.6, darkWood, 1]];
  if (kind === 'kitchen' || kind === 'wc' || kind === 'bath') return [[0, 0.1, 1.2, [0.85, 0.85, 0.82], 0], [0.1, 1.3, 0.6, [0.9, 0.92, 0.9], 2]];
  return [[0, 0.1, 1.2, [0.22, 0.22, 0.23], 0]];
}

/** A builder of vertex-coloured triangles: position, normal, colour, uv (metres), cell, light. */
export function mesh() { return { P: [], N: [], C: [], U: [], K: [], L: [], n: 0 }; }
function quad(m, p, nrm, c, cell, uvs, light = 1) {
  for (let i = 0; i < 4; i++) { m.P.push(p[i][0], p[i][1], p[i][2]); m.N.push(nrm[0], nrm[1], nrm[2]); m.C.push(c[0], c[1], c[2]); m.U.push(uvs[i][0], uvs[i][1]); m.K.push(cell); m.L.push(Array.isArray(light) ? light[i] : light); }
  m.n += 4;
}
/** Axis-aligned world box; faces: bit 1 -x, 2 +x, 4 -y, 8 +y, 16 -z, 32 +z. */
function wbox(m, x0, x1, y0, y1, z0, z1, c, cell = 0, faces = 63, light = 1) {
  if (faces & 8) quad(m, [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]], [0, 1, 0], c, cell, [[x0, z0], [x0, z1], [x1, z1], [x1, z0]], light);
  if (faces & 4) quad(m, [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [0, -1, 0], c, cell, [[x0, z0], [x1, z0], [x1, z1], [x0, z1]], light);
  if (faces & 32) quad(m, [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1], c, cell, [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], light);
  if (faces & 16) quad(m, [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], [0, 0, -1], c, cell, [[x1, y0], [x0, y0], [x0, y1], [x1, y1]], light);
  if (faces & 2) quad(m, [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], [1, 0, 0], c, cell, [[z1, y0], [z0, y0], [z0, y1], [z1, y1]], light);
  if (faces & 1) quad(m, [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], [-1, 0, 0], c, cell, [[z0, y0], [z1, y0], [z1, y1], [z0, y1]], light);
}

/** Rect minus rects (all [x0, z0, x1, z1]): a list of rects covering the rest. */
export function subtract(r, holes) {
  let out = [r];
  for (const h of holes) {
    const next = [];
    for (const a of out) {
      if (h[0] >= a[2] || h[2] <= a[0] || h[1] >= a[3] || h[3] <= a[1]) { next.push(a); continue; }
      if (h[1] > a[1]) next.push([a[0], a[1], a[2], h[1]]);
      if (h[3] < a[3]) next.push([a[0], h[3], a[2], a[3]]);
      const z0 = Math.max(a[1], h[1]), z1 = Math.min(a[3], h[3]);
      if (h[0] > a[0]) next.push([a[0], z0, h[0], z1]);
      if (h[2] < a[2]) next.push([h[2], z0, a[2], z1]);
    }
    out = next;
  }
  return out.filter(a => a[2] - a[0] > 0.5 && a[3] - a[1] > 0.5);
}
/** Interval [a0, a1] minus intervals: the parts left. */
function cutSpan(a0, a1, cuts) {
  const out = []; let a = a0;
  for (const [c0, c1] of [...cuts].sort((p, q) => p[0] - q[0])) { if (c0 > a) out.push([a, Math.min(c0, a1)]); a = Math.max(a, c1); if (a >= a1) break; }
  if (a < a1) out.push([a, a1]);
  return out.filter(([p, q]) => q - p > 0.5);
}

/** Room rects (building cm) of a room, its notch taken out. */
function roomRects(r) {
  const base = [r.x0, r.z0, r.x1, r.z1];
  const holes = [];
  if (r.notch) holes.push([r.notch.x0, r.notch.z0, r.notch.x1, r.notch.z1]);
  if (r.cut) holes.push([r.cut.x0, r.cut.z0, r.cut.x1, r.cut.z1]);
  return holes.length ? subtract(base, holes) : [base];
}
const inRect = (r, x, z) => x > r.x0 && x < r.x1 && z > r.z0 && z < r.z1 && !(r.notch && x > r.notch.x0 && x < r.notch.x1 && z > r.notch.z0 && z < r.notch.z1) && !(r.cut && x > r.cut.x0 && x < r.cut.x1 && z > r.cut.z0 && z < r.cut.z1);

/** The edges of a room (building cm), each [x0, z0, x1, z1] with its outward side ('-x' '+x' '-z' '+z'). */
function roomEdges(r) {
  const out = [];
  for (const [x0, z0, x1, z1] of roomRects(r)) {
    out.push({ a: [x0, z0], b: [x1, z0], side: '-z' }, { a: [x0, z1], b: [x1, z1], side: '+z' }, { a: [x0, z0], b: [x0, z1], side: '-x' }, { a: [x1, z0], b: [x1, z1], side: '+x' });
  }
  return out;
}

/**
 * Build everything for one interior.
 * b: { fr (lotFrame), floors: [y metres of each floor], roofY, openings: [...], lot }
 * opts: { doorState(door) → { locked, open }, fixtures (as they are now), hideUnit?, light }
 */
export function buildInterior(it, b, opts = {}) {
  const shell = mesh(), glass = mesh();
  const colliders = [], furniture = [], walks = [], leaves = [];
  const fr = b.fr;
  const W = (x, z) => toWorld(fr, x, z);
  const yOf = f => b.floors[f] ?? (b.floors[0] + f * 3.3);
  const hOf = f => (b.floors[f + 1] ?? b.roofY ?? (yOf(f) + 3.3)) - yOf(f);
  const box = (m, lx0, lx1, lz0, lz1, y0, y1, c, cell, faces = 63, light = 1) => {
    const p = W(lx0, lz0), q = W(lx1, lz1);
    // building faces → world faces: which world side each building side lands on
    wbox(m, Math.min(p.x, q.x), Math.max(p.x, q.x), y0, y1, Math.min(p.z, q.z), Math.max(p.z, q.z), c, cell, worldFaces(fr, faces), light);
  };
  const aabb = (lx0, lx1, lz0, lz1, y0, y1) => { const p = W(lx0, lz0), q = W(lx1, lz1); return { x0: Math.min(p.x, q.x), x1: Math.max(p.x, q.x), z0: Math.min(p.z, q.z), z1: Math.max(p.z, q.z), y0, y1 }; };
  const col = (lx0, lx1, lz0, lz1, y0, y1, kind) => colliders.push({ ...aabb(lx0, lx1, lz0, lz1, y0, y1), kind });
  const roomsOn = f => it.rooms.filter(r => r.floor === f);
  const look = r => ROOM_LOOK[r.kind] ?? ROOM_LOOK.office;
  const doorsOf = (r) => it.doors.filter(d => d.a === r.id || d.b === r.id);

  // ---- floors and ceilings
  for (let f = 0; f < it.floors.length; f++) {
    const y = yOf(f), h = hOf(f);
    const holes = it.holes.filter(hl => hl.floor === f).map(hl => [hl.x0, hl.z0, hl.x1, hl.z1]);
    const holesAbove = it.holes.filter(hl => hl.floor === f + 1).map(hl => [hl.x0, hl.z0, hl.x1, hl.z1]);
    for (const r of roomsOn(f)) {
      const [fc, , cell] = look(r);
      for (const rc of roomRects(r)) {
        for (const [x0, z0, x1, z1] of subtract(rc, holes)) { box(shell, x0, x1, z0, z1, y - 0.04, y, fc, cell, 8, 0.9); walks.push({ floor: f, y, x0, z0, x1, z1 }); }
        for (const [x0, z0, x1, z1] of subtract(rc, holesAbove)) box(shell, x0, x1, z0, z1, y + h - 0.02, y + h, TIN_CEIL.has(r.kind) && it.style !== 'victorian' ? [0.86, 0.82, 0.72] : CEIL, OFFICE_CEIL.has(r.kind) ? 16 : TIN_CEIL.has(r.kind) && it.style !== 'victorian' ? 20 : 0, 4, 1.15);
      }
    }
    // a rail round each stairwell on the floor above it (the side the stair arrives at stays open)
    for (const hl of it.holes.filter(x => x.floor === f)) {
      const s = it.stairs.find(x => x.id === hl.stair), last = s.flights[s.flights.length - 1];
      const arriveZ = last.dir === '+z' ? hl.z1 : hl.z0;
      const rails = [[hl.x0, hl.z0, hl.x0 + 4, hl.z1], [hl.x1 - 4, hl.z0, hl.x1, hl.z1], [hl.x0, hl.z0, hl.x1, hl.z0 + 4], [hl.x0, hl.z1 - 4, hl.x1, hl.z1]];
      for (const [x0, z0, x1, z1] of rails) {
        const along = z1 - z0 < 10;
        const zz = (z0 + z1) / 2;
        const spans = along && Math.abs(zz - arriveZ) < 10 ? cutSpan(x0, x1, [[last.x0, last.x1]]).map(([p, q]) => [p, z0, q, z1]) : [[x0, z0, x1, z1]];
        for (const [a0, c0, a1, c1] of spans) { box(shell, a0, a1, c0, c1, y, y + 0.95, RAIL, 1, 63, 0.8); col(a0, a1, c0, c1, y, y + 1.0, 'rail'); }
      }
    }
  }
  // ---- stairs: one box per tread, ramps to walk on
  for (const s of it.stairs) {
    const yA = yOf(s.from), yB = yOf(s.to);
    const span = s.flights.reduce((t, fl) => t + (fl.y1 - fl.y0), 0) || 1;
    let acc = 0;
    for (const fl of s.flights) {
      const y0 = yA + (yB - yA) * acc / span; acc += fl.y1 - fl.y0; const y1 = yA + (yB - yA) * acc / span;
      const len = fl.z1 - fl.z0, n = Math.max(2, Math.round((y1 - y0) / 0.18));
      for (let i = 0; i < n; i++) {
        const za = fl.dir === '+z' ? fl.z0 + len * i / n : fl.z1 - len * (i + 1) / n, zb = za + len / n;
        const top = y0 + (y1 - y0) * (i + 1) / n;
        box(shell, fl.x0, fl.x1, za, zb, top - 0.18, top, STEP, 1, 63 & ~4, 0.85);
        box(shell, fl.x0, fl.x1, za, zb, y0 - 0.02, top - 0.18, [0.4, 0.3, 0.22], 1, (fl.dir === '+z' ? 16 : 32) | 1 | 2, 0.7);
      }
      walks.push({ floor: s.from, ramp: true, dir: fl.dir, x0: fl.x0, z0: fl.z0, x1: fl.x1, z1: fl.z1, y0, y1 });
      // the open side of a flight has a handrail (colliders keep walkers on the treads)
      // (kept clear of both ends of the flight, so a body can step on and off from the side)
      if (fl.z1 - fl.z0 > 120) for (const lx of [fl.x0 - 3, fl.x1]) col(lx, lx + 3, fl.z0 + 45, fl.z1 - 45, Math.min(y0, y1) + 0.6, Math.max(y0, y1) + 1.0, 'rail');
    }
    for (const ld of s.landings) { const ly = yA + (yB - yA) * (s.flights[0].y1 - s.flights[0].y0) / span; box(shell, ld.x0, ld.x1, ld.z0, ld.z1, ly - 0.2, ly, STEP, 1, 63, 0.85); walks.push({ floor: s.from, y: ly, x0: ld.x0, z0: ld.z0, x1: ld.x1, z1: ld.z1, landing: true }); }
  }
  // ---- walls: each room edge is shared (a partition, drawn once, with its door gaps) or faces outside (a skin
  // inside the facade, with the facade's own window and door holes, and a collider)
  for (let f = 0; f < it.floors.length; f++) {
    const y = yOf(f), h = hOf(f), rooms = roomsOn(f);
    for (const r of rooms) {
      const [, wc] = look(r);
      const wcell = (it.style === 'loft' || it.style === 'industrial') && BRICK_ROOMS.has(r.kind) ? 9 : 0;
      for (const e of roomEdges(r)) {
        const horiz = e.a[1] === e.b[1];
        const fixed = horiz ? e.a[1] : e.a[0], t0 = horiz ? e.a[0] : e.a[1], t1 = horiz ? e.b[0] : e.b[1];
        const out = e.side === '+z' || e.side === '+x' ? 1 : -1;
        // split the edge where other rooms start and end, then classify each piece by what lies just outside it
        const cuts = new Set([t0, t1]);
        for (const q of rooms) { if (q === r) continue; for (const v of horiz ? [q.x0, q.x1, q.notch?.x0, q.notch?.x1] : [q.z0, q.z1, q.notch?.z0, q.notch?.z1]) if (v > t0 && v < t1) cuts.add(v); }
        const ts = [...cuts].sort((p, q) => p - q);
        for (let i = 0; i + 1 < ts.length; i++) {
          const a0 = ts[i], a1 = ts[i + 1], mid = (a0 + a1) / 2;
          const px = horiz ? mid : fixed + out * 2, pz = horiz ? fixed + out * 2 : mid;
          if (inRect(r, px, pz)) continue; // a seam between two pieces of the same room (round a notch): no wall
          const other = rooms.find(q => q !== r && inRect(q, px, pz));
          // inside our own cut-out (a glass meeting room): that room draws the wall
          if (!other && r.cut && inRect({ ...r.cut, notch: null, cut: null }, horiz ? mid : fixed - out * 2, horiz ? fixed - out * 2 : mid)) continue;
          if (other && other.id < r.id) continue; // drawn by the other room
          const gaps = doorsOf(r).filter(d => (!other || d.a === other.id || d.b === other.id) && (horiz ? d.axis === 'x' && Math.abs(d.z - fixed) < 2 : d.axis === 'z' && Math.abs(d.x - fixed) < 2))
            .map(d => ({ d, t0: (horiz ? d.x : d.z) - d.w / 2, t1: (horiz ? d.x : d.z) + d.w / 2 })).filter(g => g.t1 > a0 && g.t0 < a1);
          const glassWall = other && (other.glass || r.glass);
          if (other) {
            // partition: full height except door gaps (lintel above each door)
            const oc = look(other)[1], lo = out > 0 ? wc : oc, hi = out > 0 ? oc : wc;
            const c = glassWall ? null : lo, cHi = glassWall ? null : hi;
            const solid = cutSpan(a0, a1, gaps.map(g => [g.t0, g.t1]));
            for (const [p, q] of solid) wall(p, q, fixed, horiz, y, y + h, c, WALL_T, 'partition', false, cHi);
            for (const g of gaps) {
              if (g.d.kind !== 'open') {
                wall(Math.max(a0, g.t0), Math.min(a1, g.t1), fixed, horiz, y + DOOR_H, y + h, c ?? lo, WALL_T, 'partition', true, cHi ?? hi); doorLeaf(g.d, fixed, horiz, y, out);
                if (opts.doorState?.(g.d)?.locked) { if (horiz) col(g.t0, g.t1, fixed - 5, fixed + 5, y, y + DOOR_H, 'locked:' + g.d.id); else col(fixed - 5, fixed + 5, g.t0, g.t1, y, y + DOOR_H, 'locked:' + g.d.id); }
              }
              else if (h > 2.7) wall(Math.max(a0, g.t0), Math.min(a1, g.t1), fixed, horiz, y + 2.6, y + h, lo, WALL_T, 'partition', true, hi);
            }
          } else {
            // the outside: a skin just inside the facade, holes where the facade has openings
            const notchSide = r.notch && (horiz ? Math.abs(fixed - r.notch.z1) < 2 : Math.abs(fixed - r.notch.x0) < 2 || Math.abs(fixed - r.notch.x1) < 2) && mid > (horiz ? r.notch.x0 : r.notch.z0) - 1 && mid < (horiz ? r.notch.x1 : r.notch.z1) + 1;
            const facadeHoles = openingsOn(b, fr, fixed, horiz, out, a0, a1, y, y + h);
            const doorGaps = gaps.map(g => ({ a0: g.t0, a1: g.t1, y0: y, y1: y + 2.45, door: g.d }));
            const holes = [...facadeHoles, ...doorGaps];
            skin(a0, a1, fixed, horiz, out, y, y + h, wcell ? [0.86, 0.84, 0.8] : wc, holes, notchSide, wcell);
            for (const g of doorGaps) {
              doorLeaf(g.door, fixed, horiz, y, -out);
              const st = opts.doorState?.(g.door);
              if (st?.locked) colGap(g, fixed, horiz, out, y, 'locked:' + g.door.id);
            }
            // colliders: the outside wall, door gaps left open
            for (const [p, q] of cutSpan(a0, a1, doorGaps.map(g => [g.a0, g.a1]))) colWall(p, q, fixed, horiz, out, y, y + h, 'outer');
          }
        }
      }
    }
  }
  // ---- trim: skirting, dado and wainscot, picture rail, cornice, by building style and room (one pass, every interior)
  for (let f = 0; f < it.floors.length; f++) {
    const y = yOf(f), h = hOf(f), rooms = roomsOn(f);
    for (const r of rooms) {
      const t = TRIM(it.style, r.kind, h, look(r)[1]);
      if (!t.length) continue;
      for (const e of roomEdges(r)) {
        const horiz = e.a[1] === e.b[1];
        const fixed = horiz ? e.a[1] : e.a[0], t0 = horiz ? e.a[0] : e.a[1], t1 = horiz ? e.b[0] : e.b[1];
        const out = e.side === '+z' || e.side === '+x' ? 1 : -1;
        const mid = (t0 + t1) / 2, px = horiz ? mid : fixed + out * 2, pz = horiz ? fixed + out * 2 : mid;
        if (inRect(r, px, pz)) continue;
        const other = rooms.find(q => q !== r && inRect(q, px, pz));
        if ((other && (other.glass || r.glass)) || (r.cut && !other && inRect({ ...r.cut, notch: null, cut: null }, horiz ? mid : fixed - out * 2, horiz ? fixed - out * 2 : mid))) continue;
        if (r.notch && !other && (horiz ? Math.abs(fixed - r.notch.z1) < 2 : (Math.abs(fixed - r.notch.x0) < 2 || Math.abs(fixed - r.notch.x1) < 2))) continue;
        const face0 = other ? WALL_T * 50 : SKIN * 100; // how far in from the wall line the wall's inner face is
        const doorCuts = it.doors.filter(d => d.floor === f && (horiz ? d.axis === 'x' && Math.abs(d.z - fixed) < 2 : d.axis === 'z' && Math.abs(d.x - fixed) < 2))
          .map(d => ({ a0: (horiz ? d.x : d.z) - d.w / 2 - 6, a1: (horiz ? d.x : d.z) + d.w / 2 + 6, y0: y, y1: y + DOOR_H + 0.1 }));
        const holes = [...doorCuts, ...(other ? [] : openingsOn(b, fr, fixed, horiz, out, t0, t1, y, y + h).map(o => ({ ...o, a0: o.a0 - 4, a1: o.a1 + 4 })))];
        for (const [ty0, ty1, depth, c, cell] of t) {
          const cuts = holes.filter(o => o.y0 < y + ty1 && o.y1 > y + ty0).map(o => [o.a0, o.a1]);
          const i0 = fixed - out * face0, i1 = fixed - out * (face0 + depth);
          const lo = Math.min(i0, i1), hi = Math.max(i0, i1);
          const facesIn = (horiz ? (out > 0 ? 16 : 32) : (out > 0 ? 1 : 2)) | 8 | 4;
          for (const [p, q] of cutSpan(t0, t1, cuts)) {
            if (q - p < 4) continue;
            if (horiz) box(shell, p, q, lo, hi, y + ty0, y + ty1, c, cell, facesIn | 1 | 2, 1); else box(shell, lo, hi, p, q, y + ty0, y + ty1, c, cell, facesIn | 16 | 32, 1);
          }
        }
      }
    }
  }
  // c is the colour of the face on the low side of the line (-x / -z), cHi (if given) the face on the high side,
  // so each room sees its own wall colour on its side of a partition
  function wall(p, q, fixed, horiz, y0, y1, c, t, kind, lintel, cHi) {
    const half = t * 50, hiBit = horiz ? 32 : 2, all = 63 & ~4 & ~8 | (lintel ? 4 : 0);
    const two = cHi && cHi !== c, m1 = two ? all & ~hiBit : all;
    if (c) {
      if (horiz) box(shell, p, q, fixed - half, fixed + half, y0, y1, c, 0, m1, 1); else box(shell, fixed - half, fixed + half, p, q, y0, y1, c, 0, m1, 1);
      if (two) { if (horiz) box(shell, p, q, fixed - half, fixed + half, y0, y1, cHi, 0, hiBit, 1); else box(shell, fixed - half, fixed + half, p, q, y0, y1, cHi, 0, hiBit, 1); }
    }
    else if (horiz) box(glass, p, q, fixed - 1, fixed + 1, y0, y1, [0.7, 0.78, 0.8], 0, 16 | 32); else box(glass, fixed - 1, fixed + 1, p, q, y0, y1, [0.7, 0.78, 0.8], 0, 1 | 2);
    if (!lintel) { if (horiz) col(p, q, fixed - half, fixed + half, y0, y1, kind); else col(fixed - half, fixed + half, p, q, y0, y1, kind); }
  }
  function skin(a0, a1, fixed, horiz, out, y0, y1, c, holes, glassy, wcell = 0) {
    // the skin sits SKIN m inside the facade line; window holes get reveals back to the facade and a pane in the facade plane
    const off = -out * SKIN * 100, inner = fixed + off;
    const cutsY = new Set([y0, y1]);
    for (const hl of holes) { if (hl.y0 > y0 && hl.y0 < y1) cutsY.add(hl.y0); if (hl.y1 > y0 && hl.y1 < y1) cutsY.add(hl.y1); }
    const ys = [...cutsY].sort((p, q) => p - q);
    const face = horiz ? (out > 0 ? 16 : 32) : (out > 0 ? 1 : 2);
    for (let i = 0; i + 1 < ys.length; i++) {
      const ya = ys[i], yb = ys[i + 1];
      const cut = holes.filter(hl => hl.y0 <= ya + 1e-3 && hl.y1 >= yb - 1e-3).map(hl => [hl.a0, hl.a1]);
      for (const [p, q] of cutSpan(a0, a1, cut)) {
        if (glassy) { if (horiz) box(glass, p, q, inner - 1, inner + 1, ya, yb, [0.7, 0.78, 0.8], 0, 16 | 32); else box(glass, inner - 1, inner + 1, p, q, ya, yb, [0.7, 0.78, 0.8], 0, 1 | 2); continue; }
        if (horiz) box(shell, p, q, inner, inner + 0.5 * (out > 0 ? -1 : 1), ya, yb, c, wcell, face, [0.95, 0.95, 1, 1]);
        else box(shell, inner, inner + 0.5 * (out > 0 ? -1 : 1), p, q, ya, yb, c, wcell, face, 1);
      }
    }
    for (const hl of holes) {
      if (hl.door) continue;
      const p = Math.max(a0, hl.a0), q = Math.min(a1, hl.a1), ya = Math.max(y0, hl.y0), yb = Math.min(y1, hl.y1);
      if (q - p < 5 || yb - ya < 0.05) continue;
      const dz0 = Math.min(fixed, inner), dz1 = Math.max(fixed, inner);
      // reveals (jambs, sill, head) between the skin and the facade
      if (horiz) { box(shell, p - 2, p, dz0, dz1, ya, yb, c, 0, 2, 0.9); box(shell, q, q + 2, dz0, dz1, ya, yb, c, 0, 1, 0.9); box(shell, p, q, dz0, dz1, ya - 0.02, ya, [0.9, 0.88, 0.82], 0, 8, 1); box(shell, p, q, dz0, dz1, yb, yb + 0.02, c, 0, 4, 0.9); }
      else { box(shell, dz0, dz1, p - 2, p, ya, yb, c, 0, 32, 0.9); box(shell, dz0, dz1, q, q + 2, ya, yb, c, 0, 16, 0.9); box(shell, dz0, dz1, p, q, ya - 0.02, ya, [0.9, 0.88, 0.82], 0, 8, 1); box(shell, dz0, dz1, p, q, yb, yb + 0.02, c, 0, 4, 0.9); }
      // the pane, a hair inside the facade's own (now hidden) painted glass
      const g = fixed - out * 4;
      if (horiz) box(glass, p, q, g - 0.5, g + 0.5, ya, yb, [0.7, 0.78, 0.8], 0, 16 | 32); else box(glass, g - 0.5, g + 0.5, p, q, ya, yb, [0.7, 0.78, 0.8], 0, 1 | 2);
    }
  }
  function colWall(p, q, fixed, horiz, out, y0, y1, kind) {
    const a = fixed - out * 10, c = fixed + out * 8;
    if (horiz) col(p, q, Math.min(a, c), Math.max(a, c), y0, y1, kind); else col(Math.min(a, c), Math.max(a, c), p, q, y0, y1, kind);
  }
  function colGap(g, fixed, horiz, out, y, kind) {
    const a = fixed - out * 10, c = fixed + out * 8;
    if (horiz) col(g.a0, g.a1, Math.min(a, c), Math.max(a, c), y, y + 2.4, kind); else col(Math.min(a, c), Math.max(a, c), g.a0, g.a1, y, y + 2.4, kind);
  }
  function doorLeaf(d, fixed, horiz, y, side) {
    // door leaves are drawn by the view as shared instances, closed or swung open, so opening one costs no rebuild
    const w = d.w, t = (horiz ? d.x : d.z), lw = Math.min(w, 95), s = side > 0 ? 1 : -1, top = y + DOOR_H - 0.02;
    const glassy = d.kind === 'street' && it.style !== 'victorian';
    const closed = horiz ? aabb(t - w / 2, t + w / 2, fixed - 2.5, fixed + 2.5, y, top) : aabb(fixed - 2.5, fixed + 2.5, t - w / 2, t + w / 2, y, top);
    const open = horiz ? aabb(t - w / 2, t - w / 2 + 4, fixed + s * 2, fixed + s * (2 + lw), y, top) : aabb(fixed + s * 2, fixed + s * (2 + lw), t - w / 2, t - w / 2 + 4, y, top);
    leaves.push({ door: d.id, kind: d.kind, glass: glassy, closed, open, floor: d.floor });
  }
  // ---- void parts of the footprint (inside the facade but in no room: a porch's solid sides, a garage below) are solid
  for (let f = 0; f < it.floors.length; f++) {
    const xs = new Set([0, it.w]), zs = new Set([0, it.d]);
    for (const r of roomsOn(f)) { xs.add(r.x0); xs.add(r.x1); zs.add(r.z0); zs.add(r.z1); if (r.notch) { xs.add(r.notch.x0); xs.add(r.notch.x1); zs.add(r.notch.z1); } }
    const ex = it.entry, porch = { x0: ex.a - ex.w / 2 - 10, x1: ex.a + ex.w / 2 + 10, z0: 0, z1: ex.recess ?? 0 };
    const X = [...xs].sort((a, b) => a - b), Z = [...zs].sort((a, b) => a - b);
    for (let i = 0; i + 1 < X.length; i++) for (let j = 0; j + 1 < Z.length; j++) {
      const cx = (X[i] + X[i + 1]) / 2, cz = (Z[j] + Z[j + 1]) / 2;
      if (roomsOn(f).some(r => inRect(r, cx, cz))) continue;
      if (f === 0 && cx > porch.x0 && cx < porch.x1 && cz < porch.z1) continue;
      if (roomsOn(f).some(r => r.notch && cx > r.notch.x0 && cx < r.notch.x1 && cz < r.notch.z1)) continue;
      col(X[i], X[i + 1], Z[j], Z[j + 1], yOf(f), yOf(f) + hOf(f), 'void');
    }
  }
  // ---- furniture: kind, world position and heading (the shared meshes draw them)
  for (const x of opts.fixtures ?? it.fixtures) {
    const k = KINDS[x.kind];
    if (!k || x.taken) continue;
    // things against a wall stand clear of the wall's thickness and trim (rooms are measured to the wall line)
    const [ox, oz] = k.wall && !x.on ? turnBy(0, k.mount ? 8 : 7, x.rot) : [0, 0];
    const p = W(x.x + ox, x.z + oz);
    const parent = x.on ? (opts.fixtures ?? it.fixtures).find(q => q.id === x.on) : null;
    const y = k.ceiling ? yOf(x.floor) + hOf(x.floor) - 0.02 - k.h / 100 : yOf(x.floor) + (parent ? KINDS[parent.kind].h / 100 : k.mount ? k.mount / 100 : 0);
    furniture.push({ id: x.id, kind: x.kind, x: p.x, y, z: p.z, heading: headingOf(fr, x.rot), w: (x.w ?? k.w) / 100, broken: !!x.broken, open: !!x.open });
    // solid furniture (not seats and beds, which people sit and lie on, nor what stands on something else)
    if (!x.on && !k.flat && !k.mount && !k.ceiling && k.h >= 40 && !k.portable && !(k.uses ?? []).some(u => u === 'sit' || u === 'sleep')) {
      const [hw, hd] = (x.rot & 1) ? [(k.d) / 2, (x.w ?? k.w) / 2] : [(x.w ?? k.w) / 2, k.d / 2];
      col(x.x - hw + 4, x.x + hw - 4, x.z - hd + 4, x.z + hd - 4, yOf(x.floor), yOf(x.floor) + Math.min(k.h, 200) / 100, 'fixture');
    }
  }
  return { shell, glass, colliders, furniture, walks, leaves, yOf, hOf };
}

/** Facade openings (from buildings.mjs) that lie on this edge's plane: [{ a0, a1, y0, y1 }] in building cm along it. */
function openingsOn(b, fr, fixed, horiz, out, t0, t1, y0, y1) {
  const res = [];
  if (!b.openings) return res;
  // the edge's outward normal in world terms and its plane offset
  const p0 = toWorld(fr, horiz ? t0 : fixed, horiz ? fixed : t0), p1 = toWorld(fr, horiz ? t1 : fixed, horiz ? fixed : t1);
  const q = toWorld(fr, horiz ? (t0 + t1) / 2 : fixed + out * 50, horiz ? fixed + out * 50 : (t0 + t1) / 2), m = toWorld(fr, horiz ? (t0 + t1) / 2 : fixed, horiz ? fixed : (t0 + t1) / 2);
  const nx = Math.sign(Math.round((q.x - m.x) * 100)), nz = Math.sign(Math.round((q.z - m.z) * 100));
  const n0 = m.x * nx + m.z * nz;
  for (const o of b.openings) {
    if (Math.abs(o.nx - nx) > 0.01 || Math.abs(o.nz - nz) > 0.01 || Math.abs(o.n0 - n0) > 0.08) continue;
    for (const h of o.holes) {
      // the hole's ends in world, then back to building cm along this edge
      const ax = o.tx * (o.u0 + h.a0) + nx * n0, az = o.tz * (o.u0 + h.a0) + nz * n0;
      const bx = o.tx * (o.u0 + h.a1) + nx * n0, bz = o.tz * (o.u0 + h.a1) + nz * n0;
      const ta = along(fr, horiz, ax, az), tb = along(fr, horiz, bx, bz);
      const a0 = Math.min(ta, tb), a1 = Math.max(ta, tb);
      if (a1 <= t0 || a0 >= t1 || h.y1 <= y0 || h.y0 >= y1) continue;
      res.push({ a0: Math.max(t0, a0), a1: Math.min(t1, a1), y0: Math.max(y0, h.y0), y1: Math.min(y1, h.y1) });
    }
    void p0; void p1;
  }
  return res;
}
/** World point → building cm along an edge (x for horizontal edges, z for vertical ones). */
function along(fr, horiz, wx, wz) {
  const dx = wx - fr.ox, dz = wz - fr.oz;
  const a = (dx * fr.tx + dz * fr.tz) * 100, d = (dx * -fr.tz + dz * fr.tx) * 100;
  return horiz ? a : -d;
}
/** Building box faces (bits as in wbox, but -z = toward the street) → world box faces. */
function worldFaces(fr, f) {
  if (f === 63) return 63;
  // building +x runs along t; building +z runs against n (inward)
  const map = (bit) => {
    if (bit === 4 || bit === 8) return bit;
    const v = bit === 1 ? [-fr.tx, -fr.tz] : bit === 2 ? [fr.tx, fr.tz] : bit === 16 ? [-fr.tz, fr.tx] : [fr.tz, -fr.tx]; // -z is n (toward the street), +z is -n
    return v[0] < -0.5 ? 1 : v[0] > 0.5 ? 2 : v[1] < -0.5 ? 16 : 32;
  };
  let out = 0;
  for (const bit of [1, 2, 4, 8, 16, 32]) if (f & bit) out |= map(bit);
  return out;
}

/** Height to stand at for a point (building cm) and the walker's current height (m): the highest surface not far above. */
export function standHeight(walks, x, z, y) {
  let best = null, lowest = null;
  for (const w of walks) {
    if (x < w.x0 || x > w.x1 || z < w.z0 || z > w.z1) continue;
    let h;
    if (w.ramp) { const t = w.dir === '+z' ? (z - w.z0) / (w.z1 - w.z0) : (w.z1 - z) / (w.z1 - w.z0); h = w.y0 + (w.y1 - w.y0) * Math.max(0, Math.min(1, t)); }
    else h = w.y;
    if (h <= y + 0.45 && (best === null || h > best)) best = h;
    if (lowest === null || h < lowest) lowest = h;
  }
  return best ?? lowest;
}

/** Furniture shapes: boxes in the fixture's own frame (metres; x across, z toward its front, y up), with tints. */
const WOOD = [0.42, 0.28, 0.17], DARK = [0.16, 0.15, 0.15], STEEL = [0.55, 0.56, 0.58], WHITE = [0.88, 0.87, 0.84], FAB = [0.45, 0.3, 0.26], BEIGE = [0.78, 0.74, 0.64];
export const SHAPES = {
  // the counter: panelled front (customers stand on +z), a kick plinth, a dark top with a bullnose
  // the panelled face and the top's lip are on local -z, the customers' side (the serve spot is at +z)
  counter: w => [[-w / 2, w / 2, 0.1, 1.02, -0.33, 0.35, WOOD, 1], [-w / 2 + 0.02, w / 2 - 0.02, 0, 0.1, -0.3, 0.33, DARK, 0], [-w / 2 - 0.03, w / 2 + 0.03, 1.02, 1.07, -0.4, 0.38, [0.24, 0.15, 0.09], 1],
    ...((n) => Array.from({ length: n }, (_, i) => { const pw = w / n, x = -w / 2 + pw * i; return [x + 0.05, x + pw - 0.05, 0.22, 0.9, -0.345, -0.33, [0.36, 0.23, 0.14], 1]; }))(Math.max(2, Math.round(w / 0.6)))],
  // a cash register: drawer, keys sloping up, a pop-up price display
  till: () => [[-0.2, 0.2, 0, 0.1, -0.2, 0.18, [0.22, 0.22, 0.23], 0], [-0.19, 0.19, 0.1, 0.18, -0.2, 0.05, [0.3, 0.3, 0.31], 0], [-0.17, 0.17, 0.1, 0.16, 0.05, 0.17, [0.75, 0.72, 0.66], 0], [-0.08, 0.08, 0.18, 0.3, -0.18, -0.12, DARK, 0], [-0.07, 0.07, 0.22, 0.28, -0.12, -0.115, [0.25, 0.5, 0.3], 6]],
  // a two-group espresso machine: chrome body, cup rail on top, group heads and drip tray in front, portafilters
  espresso: () => [[-0.35, 0.35, 0.05, 0.42, -0.25, 0.15, [0.72, 0.72, 0.74], 0], [-0.36, 0.36, 0, 0.05, -0.27, 0.27, DARK, 0], [-0.34, 0.34, 0.42, 0.45, -0.25, 0.15, [0.85, 0.84, 0.8], 0],
    [-0.33, 0.33, 0.45, 0.47, -0.24, -0.22, STEEL, 0], [-0.33, 0.33, 0.45, 0.47, 0.13, 0.15, STEEL, 0], [-0.22, -0.12, 0.25, 0.32, 0.15, 0.22, STEEL, 0], [0.12, 0.22, 0.25, 0.32, 0.15, 0.22, STEEL, 0],
    [-0.2, -0.14, 0.2, 0.24, 0.15, 0.3, DARK, 0], [0.14, 0.2, 0.2, 0.24, 0.15, 0.3, DARK, 0], [-0.32, 0.32, 0.05, 0.08, 0.15, 0.27, STEEL, 0], [-0.3, -0.26, 0.47, 0.53, -0.2, -0.16, WHITE, 0], [-0.24, -0.2, 0.47, 0.53, -0.2, -0.16, WHITE, 0], [-0.18, -0.14, 0.47, 0.53, -0.2, -0.16, WHITE, 0]],
  // a burr grinder: black base, chrome body, a smoked bean hopper
  grinder: () => [[-0.11, 0.11, 0, 0.12, -0.14, 0.14, DARK, 0], [-0.07, 0.07, 0.12, 0.32, -0.1, 0.06, STEEL, 0], [-0.1, 0.1, 0.32, 0.46, -0.1, 0.1, [0.35, 0.22, 0.12], 0], [-0.04, 0.04, 0.1, 0.18, 0.06, 0.12, STEEL, 0]],
  backbar: w => [[-w / 2, w / 2, 0, 0.9, -0.3, 0.3, WOOD, 1], [-w / 2, w / 2, 0.9, 0.93, -0.3, 0.3, STEEL, 0], [-w / 2, w / 2, 1.22, 1.25, -0.3, -0.08, WOOD, 1], ...[-0.4, -0.3, -0.2, 0.25, 0.35].map((x, i) => [x, x + 0.08, 1.25, 1.36, -0.26, -0.14, [[0.85, 0.83, 0.78], [0.62, 0.42, 0.25], [0.85, 0.83, 0.78], [0.3, 0.2, 0.12], [0.85, 0.83, 0.78]][i], 0])],
  // a glass-fronted pastry case: wooden base, a lit shelf of pastries, chrome posts and a top (the glass is left out)
  'pastry-case': () => [[-0.6, 0.6, 0, 0.72, -0.35, 0.35, WOOD, 1], [-0.58, 0.58, 0.72, 0.75, -0.33, 0.33, [0.86, 0.84, 0.8], 0], [-0.58, 0.58, 0.72, 1.1, -0.35, -0.33, [0.3, 0.22, 0.15], 1],
    [-0.56, 0.56, 0.9, 0.915, -0.3, 0.05, [0.7, 0.72, 0.72], 0],
    ...[-0.62, 0.58].flatMap(x => [[x, x + 0.04, 0.72, 1.12, -0.35, -0.31, STEEL, 0], [x, x + 0.04, 0.72, 1.12, 0.31, 0.35, STEEL, 0]]),
    [-0.62, 0.62, 1.1, 1.13, -0.35, -0.31, STEEL, 0], [-0.62, 0.62, 1.1, 1.13, 0.31, 0.35, STEEL, 0], [-0.62, -0.58, 1.1, 1.13, -0.35, 0.35, STEEL, 0], [0.58, 0.62, 1.1, 1.13, -0.35, 0.35, STEEL, 0], [-0.56, 0.56, 1.08, 1.1, -0.33, -0.25, [1, 0.95, 0.85], 8],
    ...[-0.5, -0.32, -0.14, 0.04, 0.22, 0.4].map((x, i) => [x, x + 0.13, 0.75, 0.81, -0.18 + (i % 2) * 0.04, 0.2, [[0.78, 0.55, 0.28], [0.6, 0.36, 0.2], [0.85, 0.7, 0.45]][i % 3], 12]),
    ...[-0.45, -0.22, 0.01, 0.24].map((x, i) => [x, x + 0.16, 0.915, 0.97, -0.27, 0.0, [[0.55, 0.32, 0.18], [0.82, 0.62, 0.34], [0.9, 0.8, 0.6], [0.7, 0.42, 0.24]][i], 12])],
  // a chalk menu board in a wooden frame (the text is drawn by the view, on a decal)
  'menu-board': () => [[-0.92, 0.92, -0.02, 1.02, -0.03, 0.02, [0.3, 0.2, 0.12], 1], [-0.88, 0.88, 0.02, 0.98, 0.02, 0.03, [0.06, 0.07, 0.065], 0]],
  // café tables: a marble-ish top on a cast-iron pedestal with a cross foot
  table2: () => [[-0.35, 0.35, 0.72, 0.75, -0.35, 0.35, [0.34, 0.21, 0.12], 1], [-0.36, 0.36, 0.7, 0.72, -0.36, 0.36, DARK, 0], [-0.035, 0.035, 0.04, 0.7, -0.035, 0.035, DARK, 0], [-0.25, 0.25, 0, 0.04, -0.04, 0.04, DARK, 0], [-0.04, 0.04, 0, 0.04, -0.25, 0.25, DARK, 0]],
  table4: () => [[-0.45, 0.45, 0.72, 0.75, -0.45, 0.45, WOOD, 1], [-0.43, 0.43, 0.66, 0.72, -0.43, 0.43, WOOD, 1], [-0.04, 0.04, 0.04, 0.66, -0.04, 0.04, DARK, 0], [-0.3, 0.3, 0, 0.04, -0.05, 0.05, DARK, 0], [-0.05, 0.05, 0, 0.04, -0.3, 0.3, DARK, 0]],
  'window-bar': () => [[-1, 1, 1.02, 1.05, -0.2, 0.2, WOOD, 1]],
  chair: () => [[-0.21, 0.21, 0.44, 0.48, -0.21, 0.21, [0.3, 0.19, 0.11], 1], [-0.2, -0.17, 0.48, 0.9, -0.23, -0.2, [0.3, 0.19, 0.11], 1], [0.17, 0.2, 0.48, 0.9, -0.23, -0.2, [0.3, 0.19, 0.11], 1], [-0.2, 0.2, 0.8, 0.88, -0.235, -0.2, [0.3, 0.19, 0.11], 1], [-0.17, 0.17, 0.62, 0.66, -0.23, -0.21, [0.3, 0.19, 0.11], 1], ...legs(0.18, 0.44), [-0.18, 0.18, 0.16, 0.18, -0.165, -0.145, DARK, 0], [-0.18, 0.18, 0.16, 0.18, 0.145, 0.165, DARK, 0]],
  stool: () => [[-0.18, 0.18, 0.72, 0.76, -0.18, 0.18, WOOD, 1], ...legs(0.14, 0.72)],
  'news-rack': () => [[-0.3, 0.3, 0, 0.06, -0.15, 0.15, WOOD, 1], [-0.3, -0.27, 0, 1.2, -0.15, 0.1, WOOD, 1], [0.27, 0.3, 0, 1.2, -0.15, 0.1, WOOD, 1], [-0.3, 0.3, 0, 1.2, -0.15, -0.13, WOOD, 1],
    ...[0.3, 0.65, 1.0].flatMap((y, i) => [[-0.27, 0.27, y - 0.02, y, -0.13, 0.12, WOOD, 1], [-0.25, 0.25, y, y + 0.28, 0.0 + i * 0.01, 0.03 + i * 0.01, [[0.9, 0.88, 0.82], [0.82, 0.78, 0.7], [0.88, 0.8, 0.72]][i], 11]])],
  stove: () => [[-0.45, 0.45, 0, 0.9, -0.35, 0.35, WHITE, 0], [-0.45, 0.45, 0.9, 0.92, -0.35, 0.35, DARK, 0]],
  fridge: () => [[-0.37, 0.37, 0, 1.85, -0.35, 0.35, WHITE, 0]],
  sink: () => [[-0.4, 0.4, 0, 0.9, -0.3, 0.3, WHITE, 0], [-0.3, 0.3, 0.86, 0.91, -0.2, 0.2, STEEL, 0]],
  'prep-table': () => [[-0.75, 0.75, 0.86, 0.9, -0.35, 0.35, STEEL, 0], [-0.75, 0.75, 0.2, 0.23, -0.35, 0.35, STEEL, 0], ...legs(0.72, 0.86, 0.32)],
  'kitchen-counter': () => [[-0.9, 0.9, 0, 0.9, -0.3, 0.3, BEIGE, 1], [-0.9, 0.9, 0.9, 0.93, -0.3, 0.3, [0.6, 0.58, 0.52], 0], [-0.9, 0.9, 1.45, 2.05, -0.3, 0.0, BEIGE, 1]],
  'kitchen-table': () => [[-0.55, 0.55, 0.72, 0.75, -0.37, 0.37, WOOD, 1], ...legs(0.5, 0.72, 0.32)],
  shelving: () => [[-0.6, 0.6, 0, 2.0, -0.22, -0.2, STEEL, 0], ...[0.1, 0.55, 1.0, 1.45, 1.9].map(y => [-0.6, 0.6, y, y + 0.03, -0.22, 0.22, STEEL, 0]), [-0.55, 0.55, 0.58, 0.9, -0.15, 0.15, [0.6, 0.45, 0.3], 7], [-0.55, 0.55, 1.03, 1.35, -0.15, 0.15, [0.5, 0.52, 0.55], 7]],
  desk: w => [[-w / 2, w / 2, 0.72, 0.75, -0.37, 0.37, WOOD, 1], [-w / 2, -w / 2 + 0.04, 0, 0.72, -0.37, 0.37, WOOD, 1], [w / 2 - 0.04, w / 2, 0, 0.72, -0.37, 0.37, WOOD, 1], [w / 2 - 0.45, w / 2 - 0.04, 0.05, 0.72, -0.35, 0.3, WOOD, 1]],
  'office-chair': () => [[-0.24, 0.24, 0.45, 0.52, -0.24, 0.24, DARK, 3], [-0.22, 0.22, 0.55, 0.98, -0.27, -0.21, DARK, 3], [-0.03, 0.03, 0.05, 0.45, -0.03, 0.03, STEEL, 0], [-0.28, 0.28, 0, 0.05, -0.28, 0.28, DARK, 0]],
  crt: () => [[-0.19, 0.19, 0, 0.36, -0.21, 0.17, [0.8, 0.78, 0.7], 0], [-0.16, 0.16, 0.05, 0.32, 0.17, 0.18, [0.2, 0.3, 0.35], 6], [-0.22, 0.22, -0.01, 0.02, 0.18, 0.35, [0.8, 0.78, 0.7], 0]],
  filing: () => [[-0.24, 0.24, 0, 1.32, -0.32, 0.32, [0.55, 0.57, 0.55], 0], ...[0.3, 0.62, 0.94, 1.26].map(y => [-0.08, 0.08, y - 0.02, y, 0.32, 0.34, STEEL, 0])],
  bookshelf: () => [[-0.45, 0.45, 0, 2.0, -0.16, -0.14, WOOD, 1], [-0.45, -0.43, 0, 2.0, -0.16, 0.16, WOOD, 1], [0.43, 0.45, 0, 2.0, -0.16, 0.16, WOOD, 1], ...[0.05, 0.45, 0.85, 1.25, 1.65, 1.98].map(y => [-0.45, 0.45, y, y + 0.025, -0.16, 0.16, WOOD, 1]), ...[0.07, 0.47, 0.87, 1.27, 1.67].map(y => [-0.42, 0.42, y + 0.02, y + 0.3, -0.13, 0.1, [0.5, 0.3, 0.25], 7])],
  reception: () => [[-1, 1, 0, 1.05, -0.37, 0.37, [0.55, 0.42, 0.3], 1], [-1, 1, 0.72, 0.75, 0.1, 0.37, WOOD, 1]],
  'meeting-table': () => [[-1.2, 1.2, 0.72, 0.76, -0.55, 0.55, [0.35, 0.24, 0.16], 1], [-0.8, 0.8, 0, 0.72, -0.1, 0.1, DARK, 0]],
  whiteboard: () => [[-0.92, 0.92, -0.02, 1.12, -0.025, 0.015, [0.7, 0.71, 0.72], 0], [-0.89, 0.89, 0.01, 1.09, 0.015, 0.025, [0.95, 0.95, 0.94], 14], [-0.6, 0.6, -0.05, -0.02, -0.02, 0.08, [0.7, 0.71, 0.72], 0]],
  'server-rack': () => [[-0.3, 0.3, 0, 2.0, -0.45, 0.45, DARK, 0], [-0.27, 0.27, 0.2, 1.9, 0.45, 0.46, [0.25, 0.3, 0.28], 6]],
  'water-cooler': () => [[-0.16, 0.16, 0, 0.95, -0.16, 0.16, WHITE, 0], [-0.13, 0.13, 0.95, 1.3, -0.13, 0.13, [0.55, 0.7, 0.85], 0]],
  foosball: () => [[-0.7, 0.7, 0.6, 0.9, -0.37, 0.37, [0.3, 0.45, 0.3], 0], ...legs(0.62, 0.6, 0.3)],
  beanbag: () => [[-0.38, 0.38, 0, 0.18, -0.38, 0.38, [0.7, 0.2, 0.15], 3], [-0.33, 0.33, 0.18, 0.34, -0.33, 0.3, [0.68, 0.19, 0.14], 3], [-0.24, 0.24, 0.34, 0.42, -0.28, 0.12, [0.66, 0.18, 0.13], 3], [-0.3, 0.3, 0.18, 0.56, -0.38, -0.2, [0.64, 0.18, 0.13], 3]],
  copier: () => [[-0.4, 0.4, 0, 1.0, -0.3, 0.3, [0.82, 0.8, 0.74], 0], [-0.35, 0.35, 1.0, 1.08, -0.25, 0.25, DARK, 0]],
  safe: () => [[-0.3, 0.3, 0, 0.9, -0.3, 0.3, [0.25, 0.27, 0.26], 0]],
  bed: () => [[-0.7, 0.7, 0, 0.3, -1, 1, WOOD, 1], [-0.68, 0.68, 0.3, 0.52, -0.98, 0.98, [0.85, 0.83, 0.78], 3], [-0.7, 0.7, 0, 1.0, -1.02, -0.98, WOOD, 1], [-0.6, 0.6, 0.52, 0.6, -0.95, -0.55, WHITE, 3], [-0.69, 0.69, 0.4, 0.56, -0.5, 0.98, [0.35, 0.45, 0.6], 3]],
  'single-bed': () => [[-0.47, 0.47, 0, 0.3, -1, 1, WOOD, 1], [-0.45, 0.45, 0.3, 0.52, -0.98, 0.98, [0.85, 0.83, 0.78], 3], [-0.47, 0.47, 0, 0.9, -1.02, -0.98, WOOD, 1], [-0.35, 0.35, 0.52, 0.6, -0.95, -0.6, WHITE, 3], [-0.46, 0.46, 0.4, 0.56, -0.55, 0.98, [0.55, 0.3, 0.25], 3]],
  wardrobe: () => [[-0.55, 0.55, 0, 1.95, -0.3, 0.3, WOOD, 1]],
  dresser: () => [[-0.5, 0.5, 0, 0.85, -0.24, 0.24, WOOD, 1], [-0.3, 0.3, 0.85, 1.45, -0.24, -0.2, [0.7, 0.75, 0.78], 0]],
  nightstand: () => [[-0.22, 0.22, 0, 0.55, -0.2, 0.2, WOOD, 1]],
  sofa: () => [[-1, 1, 0, 0.42, -0.45, 0.45, FAB, 3], [-1, 1, 0.42, 0.85, -0.45, -0.25, FAB, 3], [-1, -0.85, 0.42, 0.62, -0.45, 0.45, FAB, 3], [0.85, 1, 0.42, 0.62, -0.45, 0.45, FAB, 3]],
  armchair: () => [[-0.42, 0.42, 0, 0.42, -0.42, 0.42, [0.38, 0.4, 0.3], 3], [-0.42, 0.42, 0.42, 0.95, -0.42, -0.22, [0.38, 0.4, 0.3], 3], [-0.42, -0.3, 0.42, 0.62, -0.42, 0.42, [0.38, 0.4, 0.3], 3], [0.3, 0.42, 0.42, 0.62, -0.42, 0.42, [0.38, 0.4, 0.3], 3]],
  'coffee-table': () => [[-0.55, 0.55, 0.38, 0.42, -0.27, 0.27, WOOD, 1], ...legs(0.5, 0.38, 0.22)],
  tv: () => [[-0.4, 0.4, 0, 0.55, -0.25, 0.25, WOOD, 1], [-0.32, 0.32, 0.55, 1.05, -0.22, 0.2, DARK, 0], [-0.26, 0.26, 0.6, 1.0, 0.2, 0.21, [0.15, 0.2, 0.22], 6]],
  'dining-table': () => [[-0.75, 0.75, 0.72, 0.75, -0.45, 0.45, WOOD, 1], ...legs(0.7, 0.72, 0.4)],
  lamp: () => [[-0.12, 0.12, 0, 0.03, -0.12, 0.12, DARK, 0], [-0.015, 0.015, 0, 1.4, -0.015, 0.015, DARK, 0], [-0.17, 0.17, 1.35, 1.6, -0.17, 0.17, [1, 0.92, 0.75], 8]],
  // a potted plant: terracotta pot, soil, a bushy crown of crossed leaf slabs
  plant: () => [[-0.17, 0.17, 0, 0.32, -0.17, 0.17, [0.62, 0.33, 0.2], 0], [-0.19, 0.19, 0.3, 0.36, -0.19, 0.19, [0.66, 0.36, 0.22], 0], [-0.02, 0.02, 0.36, 0.7, -0.02, 0.02, [0.3, 0.25, 0.12], 0],
    [-0.32, 0.32, 0.55, 0.75, -0.08, 0.08, [0.2, 0.42, 0.18], 13], [-0.08, 0.08, 0.6, 0.85, -0.3, 0.3, [0.17, 0.36, 0.15], 13], [-0.22, 0.22, 0.8, 1.05, -0.22, 0.22, [0.23, 0.45, 0.2], 13], [-0.12, 0.12, 1.02, 1.2, -0.12, 0.12, [0.26, 0.5, 0.22], 13]],
  rug: () => [[-1, 1, 0, 0.01, -0.7, 0.7, [0.42, 0.16, 0.14], 3], [-0.85, 0.85, 0.01, 0.013, -0.55, 0.55, [0.62, 0.3, 0.2], 3], [-0.55, 0.55, 0.013, 0.016, -0.3, 0.3, [0.32, 0.3, 0.42], 3]],
  bathtub: () => [[-0.37, 0.37, 0, 0.58, -0.82, 0.82, WHITE, 0]],
  toilet: () => [[-0.19, 0.19, 0, 0.42, -0.1, 0.3, WHITE, 0], [-0.2, 0.2, 0.42, 0.8, -0.32, -0.16, WHITE, 0]],
  basin: () => [[-0.27, 0.27, 0.78, 0.86, -0.22, 0.22, WHITE, 0], [-0.06, 0.06, 0, 0.78, -0.2, -0.08, WHITE, 0], [-0.22, 0.22, 1.2, 1.7, -0.23, -0.21, [0.7, 0.75, 0.78], 0]],
  workbench: () => [[-1, 1, 0.85, 0.9, -0.37, 0.37, WOOD, 1], ...legs(0.95, 0.85, 0.32), [-1, 1, 0.9, 1.6, -0.37, -0.35, [0.4, 0.38, 0.3], 1]],
  paper: () => [[-0.11, 0.11, 0, 0.006, -0.15, 0.15, [0.95, 0.94, 0.9], 0]],
  // ---- dressing (catalog decor kinds)
  pendant: () => [[-0.006, 0.006, 0.25, 0.7, -0.006, 0.006, DARK, 0], [-0.04, 0.04, 0.66, 0.7, -0.04, 0.04, [0.15, 0.25, 0.18], 0], [-0.2, 0.2, 0.08, 0.25, -0.2, 0.2, [0.15, 0.3, 0.2], 0], [-0.21, 0.21, 0.06, 0.08, -0.21, 0.21, [0.85, 0.75, 0.5], 0], [-0.12, 0.12, 0.0, 0.06, -0.12, 0.12, [1, 0.9, 0.7], 8]],
  'ceiling-lamp': () => [[-0.22, 0.22, 0.2, 0.22, -0.22, 0.22, [0.92, 0.9, 0.86], 0], [-0.03, 0.03, 0.12, 0.2, -0.03, 0.03, [0.7, 0.6, 0.4], 0], [-0.18, 0.18, 0.0, 0.12, -0.18, 0.18, [1, 0.94, 0.82], 8]],
  fluoro: () => [[-0.61, 0.61, 0.03, 0.08, -0.16, 0.16, [0.88, 0.88, 0.86], 0], [-0.58, 0.58, 0.0, 0.03, -0.13, 0.13, [0.95, 0.97, 1], 15]],
  radiator: () => [...Array.from({ length: 10 }, (_, i) => [-0.45 + i * 0.09, -0.45 + i * 0.09 + 0.06, 0.04, 0.6, -0.06, 0.06, [0.82, 0.8, 0.74], 0]), [-0.45, 0.44, 0.0, 0.05, -0.04, 0.04, [0.7, 0.68, 0.62], 0], [-0.45, 0.44, 0.55, 0.6, -0.04, 0.04, [0.7, 0.68, 0.62], 0], [-0.47, -0.43, -0.12, 0.05, -0.02, 0.02, STEEL, 0]],
  frame: () => [[-0.26, 0.26, 0, 0.4, -0.015, 0.0, [0.22, 0.15, 0.1], 1], [-0.22, 0.22, 0.04, 0.36, 0.0, 0.006, [0.9, 0.88, 0.82], 0]],
  clock: () => [[-0.16, 0.16, 0.01, 0.33, -0.02, 0.0, [0.17, 0.15, 0.13], 0]], // the face is a decal (interiors-view DECAL.clock)
  'coat-rack': () => [[-0.2, 0.2, 0, 0.03, -0.03, 0.03, DARK, 0], [-0.03, 0.03, 0, 0.03, -0.2, 0.2, DARK, 0], [-0.018, 0.018, 0, 1.78, -0.018, 0.018, [0.3, 0.2, 0.12], 1], [-0.16, 0.16, 1.62, 1.64, -0.01, 0.01, [0.3, 0.2, 0.12], 1], [-0.01, 0.01, 1.62, 1.64, -0.16, 0.16, [0.3, 0.2, 0.12], 1],
    [0.03, 0.18, 0.9, 1.62, -0.12, 0.08, [0.28, 0.3, 0.4], 3], [-0.06, 0.06, 1.66, 1.76, -0.13, -0.02, [0.35, 0.28, 0.2], 3], [-0.16, -0.04, 1.1, 1.62, 0.02, 0.14, [0.55, 0.45, 0.3], 3]],
  cups: () => [[-0.17, -0.03, 0, 0.01, -0.07, 0.07, WHITE, 0], [-0.13, -0.07, 0.01, 0.09, -0.03, 0.03, WHITE, 0], [0.03, 0.17, 0, 0.01, -0.07, 0.07, WHITE, 0], [0.07, 0.13, 0.01, 0.08, -0.03, 0.03, WHITE, 0], [0.075, 0.125, 0.075, 0.08, -0.025, 0.025, [0.25, 0.14, 0.07], 0]],
  napkins: () => [[-0.06, 0.06, 0, 0.02, -0.045, 0.045, STEEL, 0], [-0.055, 0.055, 0.02, 0.11, -0.03, 0.03, [0.96, 0.96, 0.94], 0], [-0.06, 0.06, 0.02, 0.1, -0.035, -0.03, STEEL, 0], [-0.06, 0.06, 0.02, 0.1, 0.03, 0.035, STEEL, 0]],
  boxes: () => [[-0.31, 0.05, 0, 0.3, -0.23, 0.23, [0.62, 0.48, 0.32], 0], [0.07, 0.31, 0, 0.24, -0.2, 0.15, [0.66, 0.52, 0.34], 0], [-0.26, 0.02, 0.3, 0.48, -0.18, 0.16, [0.58, 0.45, 0.3], 0], [-0.31, 0.05, 0.14, 0.16, 0.23, 0.231, [0.85, 0.82, 0.7], 0]],
  // an upholstered banquette: a plinth, a buttoned oxblood seat and back, a wooden cap rail
  banquette: w => [[-w / 2, w / 2, 0, 0.12, -0.27, 0.27, [0.2, 0.13, 0.08], 1], [-w / 2, w / 2, 0.12, 0.46, -0.3, 0.3, [0.42, 0.13, 0.11], 3], [-w / 2, w / 2, 0.46, 0.95, -0.3, -0.12, [0.4, 0.12, 0.1], 3],
    ...Array.from({ length: Math.max(1, Math.round(w / 0.5)) - 1 }, (_, i) => { const x = -w / 2 + (i + 1) * w / Math.max(1, Math.round(w / 0.5)); return [x - 0.008, x + 0.008, 0.5, 0.92, -0.125, -0.115, [0.28, 0.08, 0.07], 3]; }),
    [-w / 2, w / 2, 0.95, 0.99, -0.3, -0.08, [0.3, 0.19, 0.11], 1], [-w / 2, -w / 2 + 0.03, 0.12, 0.62, -0.3, 0.3, [0.3, 0.19, 0.11], 1], [w / 2 - 0.03, w / 2, 0.12, 0.62, -0.3, 0.3, [0.3, 0.19, 0.11], 1]],
  'frame-l': () => [[-0.46, 0.46, 0, 0.66, -0.02, 0.0, [0.55, 0.42, 0.18], 1], [-0.42, 0.42, 0.04, 0.62, 0.0, 0.004, [0.93, 0.91, 0.86], 0]],
  mirror: () => [[-0.6, 0.6, 0, 0.8, -0.025, 0.0, [0.5, 0.36, 0.14], 1], [-0.55, 0.55, 0.05, 0.75, 0.0, 0.006, [0.17, 0.2, 0.22], 19], [-0.3, -0.2, 0.05, 0.75, 0.0, 0.008, [0.46, 0.5, 0.52], 19], [-0.15, -0.12, 0.05, 0.75, 0.0, 0.008, [0.4, 0.44, 0.46], 19], [-0.58, 0.58, 0.0, 0.03, 0.0, 0.01, [0.5, 0.36, 0.14], 1], [-0.58, 0.58, 0.77, 0.8, 0.0, 0.01, [0.5, 0.36, 0.14], 1]],
  sconce: () => [[-0.05, 0.05, 0.08, 0.2, -0.016, 0.0, [0.55, 0.42, 0.2], 0], [-0.012, 0.012, 0.13, 0.16, 0.0, 0.08, [0.55, 0.42, 0.2], 0], [-0.07, 0.07, 0.12, 0.27, 0.05, 0.16, [1, 0.88, 0.66], 8]],
  'notice-board': () => [[-0.45, 0.45, 0, 0.62, -0.02, 0.0, [0.35, 0.24, 0.14], 1], [-0.42, 0.42, 0.03, 0.59, 0.0, 0.005, [0.62, 0.46, 0.3], 0]],
  specials: () => [[-0.3, 0.3, 0, 0.8, -0.02, 0.0, [0.3, 0.2, 0.12], 1], [-0.27, 0.27, 0.03, 0.77, 0.0, 0.005, [0.07, 0.08, 0.075], 0]],
  'sign-board': () => [[-1.2, 1.2, 0, 0.5, -0.03, 0.0, [0.22, 0.14, 0.08], 1], [-1.16, 1.16, 0.03, 0.47, 0.0, 0.004, [0.2, 0.13, 0.08], 1]],
  poster: () => [[-0.3, 0.3, 0, 0.86, -0.004, 0.0, [0.9, 0.9, 0.88], 0]],
  // a wall shelf of coffee: brackets, a plank, bean bags and glass jars, stacked cups
  'wall-shelf': w => [[-w / 2, w / 2, 0.0, 0.03, -0.13, 0.13, [0.36, 0.23, 0.13], 1], [-w / 2 + 0.1, -w / 2 + 0.13, -0.15, 0.0, -0.13, 0.0, DARK, 0], [w / 2 - 0.13, w / 2 - 0.1, -0.15, 0.0, -0.13, 0.0, DARK, 0],
    ...[-0.7, -0.52, -0.34].map((x, i) => [x, x + 0.14, 0.03, 0.3, -0.08, 0.06, [[0.55, 0.38, 0.22], [0.2, 0.15, 0.12], [0.62, 0.5, 0.3]][i], 11]),
    ...[-0.1, 0.06, 0.22].map((x, i) => [x, x + 0.11, 0.03, 0.22 + i * 0.03, -0.07, 0.05, [[0.42, 0.26, 0.14], [0.3, 0.18, 0.1], [0.55, 0.35, 0.18]][i], 0]),
    [0.42, 0.52, 0.03, 0.2, -0.06, 0.05, WHITE, 0], [0.56, 0.66, 0.03, 0.17, -0.06, 0.05, WHITE, 0], [0.42, 0.66, 0.2, 0.21, -0.06, 0.05, WHITE, 0]],
  // milk-and-sugar station: a cabinet with a marble top, carafes, a sugar caddy, lids and stirrers
  condiments: () => [[-0.45, 0.45, 0, 0.88, -0.22, 0.22, [0.32, 0.2, 0.12], 1], [-0.46, 0.46, 0.88, 0.91, -0.23, 0.23, [0.86, 0.84, 0.8], 0], [-0.42, 0.42, 0.3, 0.32, 0.22, 0.225, [0.2, 0.13, 0.08], 1],
    [-0.36, -0.26, 0.91, 1.12, -0.06, 0.04, STEEL, 0], [-0.22, -0.12, 0.91, 1.12, -0.06, 0.04, STEEL, 0], [-0.04, 0.12, 0.91, 0.99, -0.08, 0.06, [0.9, 0.88, 0.82], 0], [0.18, 0.28, 0.91, 1.06, -0.1, 0.0, WHITE, 0], [0.31, 0.4, 0.91, 1.0, -0.12, 0.02, [0.6, 0.6, 0.62], 0]],
  // on the counter: a stack of paper cups, a tip jar, a cake under a dome
  'counter-things': () => [[-0.4, -0.33, 0, 0.26, -0.04, 0.03, WHITE, 0], [-0.25, -0.17, 0, 0.13, -0.04, 0.04, [0.75, 0.82, 0.8], 0], [-0.24, -0.18, 0.02, 0.06, -0.03, 0.03, [0.45, 0.6, 0.35], 0],
    [0.17, 0.23, 0, 0.08, -0.03, 0.03, STEEL, 0], [0.06, 0.34, 0.08, 0.095, -0.14, 0.14, STEEL, 0], [0.1, 0.3, 0.095, 0.17, -0.1, 0.1, [0.5, 0.28, 0.16], 12], [0.1, 0.3, 0.17, 0.18, -0.1, 0.1, [0.92, 0.86, 0.76], 0]],
  // on a desk: a stack of papers, an in-tray, a mug, a phone, a mouse mat
  'desk-things': () => [[-0.5, -0.28, 0, 0.04, -0.15, 0.13, [0.95, 0.94, 0.9], 0], [-0.24, -0.02, 0, 0.07, -0.2, 0.1, [0.3, 0.3, 0.32], 0], [-0.22, -0.04, 0.02, 0.06, -0.18, 0.08, [0.93, 0.92, 0.88], 0],
    [0.04, 0.12, 0, 0.1, -0.12, -0.04, [0.6, 0.15, 0.12], 0], [-0.52, -0.32, 0, 0.06, 0.16, 0.28, [0.2, 0.2, 0.21], 0], [-0.5, -0.34, 0.06, 0.09, 0.18, 0.24, [0.25, 0.25, 0.26], 0]],
  // on a kitchen counter: a kettle, a toaster, a dish rack, a bread bin
  'kitchen-things': () => [[-0.62, -0.48, 0, 0.24, -0.08, 0.06, [0.75, 0.76, 0.78], 0], [-0.36, -0.1, 0, 0.18, -0.08, 0.06, [0.68, 0.68, 0.7], 0], [0.05, 0.45, 0, 0.1, -0.15, 0.15, [0.82, 0.82, 0.8], 0], [0.1, 0.4, 0.04, 0.2, -0.04, -0.02, WHITE, 0], [0.48, 0.7, 0, 0.18, -0.12, 0.08, [0.45, 0.3, 0.2], 1]],
  'table-lamp': () => [[-0.07, 0.07, 0, 0.03, -0.07, 0.07, [0.6, 0.48, 0.3], 0], [-0.015, 0.015, 0.03, 0.3, -0.015, 0.015, [0.6, 0.48, 0.3], 0], [-0.13, 0.13, 0.28, 0.48, -0.13, 0.13, [1, 0.9, 0.72], 8]],
  crates: () => [[-0.6, 0, 0, 0.45, -0.4, 0.4, [0.6, 0.45, 0.28], 1], [0, 0.6, 0, 0.9, -0.4, 0.4, [0.55, 0.42, 0.26], 1]],
};
function turnBy(lx, lz, rot) { switch (rot & 3) { case 0: return [lx, lz]; case 1: return [lz, -lx]; case 2: return [-lx, -lz]; default: return [-lz, lx]; } }
function legs(hx, h, hz = hx) { return [[-hx, -hx + 0.035, 0, h, -hz, -hz + 0.035], [hx - 0.035, hx, 0, h, -hz, -hz + 0.035], [-hx, -hx + 0.035, 0, h, hz - 0.035, hz], [hx - 0.035, hx, 0, h, hz - 0.035, hz]].map(b => [...b, DARK, 0]); }

const BOXES = new Map();
/** A furniture kind's boxes (fixture frame, metres): [x0, x1, y0, y1, z0, z1, colour, cell]. Cached per kind and width. */
export function shapeBoxes(kind, w) {
  const key = kind + '|' + (w ?? '');
  let b = BOXES.get(key);
  if (!b) {
    const f = SHAPES[kind] ?? (() => { const k = KINDS[kind] ?? { w: 40, h: 40, d: 40 }; return [[-k.w / 200, k.w / 200, 0, k.h / 100, -k.d / 200, k.d / 200, BEIGE, 0]]; });
    b = f(w ?? (KINDS[kind]?.w ?? 100) / 100);
    BOXES.set(key, b);
  }
  return b;
}
/** A furniture kind's geometry (one mesh per kind, shared by every instance): boxes → triangle arrays. */
export function shapeMesh(kind, w) {
  const m = mesh();
  const f = SHAPES[kind] ?? (() => { const k = KINDS[kind]; return [[-k.w / 200, k.w / 200, 0, k.h / 100, -k.d / 200, k.d / 200, BEIGE, 0]]; });
  for (const [x0, x1, y0, y1, z0, z1, c, cell] of f(w ?? (KINDS[kind]?.w ?? 100) / 100)) wbox(m, x0, x1, y0, y1, z0, z1, c, cell ?? 0, 63, y1 < 0.2 ? 0.8 : 1);
  return m;
}
export { turn };

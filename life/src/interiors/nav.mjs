// Indoor navigation for an interior: a walkable grid per floor (25 cm cells) built from the same data as the
// rooms (you cross from one room to another only through a door), furniture blocking its own footprint, and
// stairs joining floors. A* over it. Built on demand per interior, kept in a small cache (most recent first).
// Pure and integer: the same interior always gives the same paths, so any view (or the sim) can use it.
import { KINDS, footprint } from './catalog.mjs';

const CELL = 25, CAP = 8;
const CACHE = new Map();

function build(it, fixtures) {
  const nx = Math.ceil(it.w / CELL), nz = Math.ceil(it.d / CELL), nf = it.floors.length;
  const room = new Int16Array(nf * nx * nz).fill(-1);
  const block = new Uint8Array(nf * nx * nz);
  const idx = (f, x, z) => (f * nz + z) * nx + x;
  it.rooms.forEach((r, ri) => {
    for (let z = Math.floor(r.z0 / CELL); z < Math.ceil(r.z1 / CELL) && z < nz; z++) for (let x = Math.floor(r.x0 / CELL); x < Math.ceil(r.x1 / CELL) && x < nx; x++) {
      const cx = x * CELL + CELL / 2, cz = z * CELL + CELL / 2;
      if (cx < r.x0 || cx >= r.x1 || cz < r.z0 || cz >= r.z1) continue;
      if (r.notch && cx >= r.notch.x0 && cx < r.notch.x1 && cz >= r.notch.z0 && cz < r.notch.z1) continue;
      if (r.cut && cx >= r.cut.x0 && cx < r.cut.x1 && cz >= r.cut.z0 && cz < r.cut.z1) continue;
      room[idx(r.floor, x, z)] = ri;
    }
  });
  // stairwells: no floor to stand on
  for (const h of it.holes) for (let z = Math.floor(h.z0 / CELL); z < Math.ceil(h.z1 / CELL) && z < nz; z++) for (let x = Math.floor(h.x0 / CELL); x < Math.ceil(h.x1 / CELL) && x < nx; x++) {
    const cx = x * CELL + CELL / 2, cz = z * CELL + CELL / 2;
    if (cx >= h.x0 && cx < h.x1 && cz >= h.z0 && cz < h.z1) block[idx(h.floor, x, z)] = 1;
  }
  for (const f of fixtures) {
    const k = KINDS[f.kind];
    if (!k || k.flat || f.on || k.mount || k.ceiling || f.taken) continue;
    const fp = footprint(f);
    for (let z = Math.floor((fp.z0 + 8) / CELL); z <= Math.floor((fp.z1 - 8) / CELL) && z < nz; z++) for (let x = Math.floor((fp.x0 + 8) / CELL); x <= Math.floor((fp.x1 - 8) / CELL) && x < nx; x++) if (x >= 0 && z >= 0) block[idx(f.floor, x, z)] = 1;
  }
  // clearance: a step beside furniture or a wall costs more, so routes keep to the middle of an aisle where a body
  // (about 64 cm wide) fits, and squeeze past a chair only when there is no other way
  const tight = new Uint8Array(nf * nx * nz);
  for (let f = 0; f < nf; f++) for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
    const i = idx(f, x, z), r = room[i];
    if (r < 0 || block[i]) continue;
    let t = 0;
    for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) {
      if (!dx && !dz) continue;
      const X = x + dx, Z = z + dz, near = Math.max(Math.abs(dx), Math.abs(dz)) === 1;
      if (X < 0 || Z < 0 || X >= nx || Z >= nz) { if (near) t = Math.max(t, 6); continue; }
      const j = idx(f, X, Z);
      if (block[j]) t = Math.max(t, near ? 14 : 5);
      else if (near && room[j] !== r) t = Math.max(t, 6);
    }
    tight[i] = t;
  }
  // door spans: a crossing between two rooms is open only within a door's width
  const doorAt = new Map(); // "f|x|z|axis" of the boundary between cell and its +x/+z neighbour
  for (const d of it.doors) {
    if (d.b === 'outside') continue;
    const half = Math.trunc(d.w / 2) - 10;
    if (d.axis === 'x') { const z = Math.round(d.z / CELL) - 1; for (let x = Math.ceil((d.x - half) / CELL - 0.5); x <= Math.floor((d.x + half) / CELL - 0.5); x++) doorAt.set(d.floor + '|' + x + '|' + z + '|z', true); }
    else { const x = Math.round(d.x / CELL) - 1; for (let z = Math.ceil((d.z - half) / CELL - 0.5); z <= Math.floor((d.z + half) / CELL - 0.5); z++) doorAt.set(d.floor + '|' + x + '|' + z + '|x', true); }
  }
  // stairs: the bottom of the first flight on one floor joins the arrival point on the next
  const links = [];
  for (const s of it.stairs) {
    const a = s.flights[0], b = s.flights[s.flights.length - 1];
    const bottom = a.dir === '+z' ? { x: (a.x0 + a.x1) >> 1, z: a.z0 - 20 } : { x: (a.x0 + a.x1) >> 1, z: a.z1 + 20 };
    const top = b.dir === '+z' ? { x: (b.x0 + b.x1) >> 1, z: b.z1 + 20 } : { x: (b.x0 + b.x1) >> 1, z: b.z0 - 20 };
    links.push({ from: s.from, to: s.to, bottom, top, stair: s.id });
  }
  return { nx, nz, nf, room, block, tight, doorAt, links, idx };
}

/** The nav grid for an interior with its fixtures as they are now (moved, taken). Cached. */
export function navFor(it, fixtures = it.fixtures, version = '') {
  const key = it.key + '|' + it.v + '|' + version;
  let g = CACHE.get(key);
  if (g) { CACHE.delete(key); CACHE.set(key, g); return g; }
  g = build(it, fixtures);
  CACHE.set(key, g);
  if (CACHE.size > CAP) CACHE.delete(CACHE.keys().next().value);
  return g;
}
export const navCacheSize = () => CACHE.size;

function passable(g, f, x, z, x2, z2) {
  if (x2 < 0 || z2 < 0 || x2 >= g.nx || z2 >= g.nz) return false;
  const a = g.room[g.idx(f, x, z)], b = g.room[g.idx(f, x2, z2)];
  if (b < 0 || g.block[g.idx(f, x2, z2)]) return false;
  if (a === b) return true;
  if (x2 !== x && z2 !== z) return false;
  return z2 === z ? g.doorAt.has(f + '|' + Math.min(x, x2) + '|' + z + '|x') : g.doorAt.has(f + '|' + x + '|' + Math.min(z, z2) + '|z');
}
const cellOf = (g, p) => ({ x: Math.max(0, Math.min(g.nx - 1, Math.floor(p.x / CELL))), z: Math.max(0, Math.min(g.nz - 1, Math.floor(p.z / CELL))) });

/** Nearest walkable cell to a point on a floor (the start or goal may stand on a chair or in a doorway). */
function nearestFree(g, f, c) {
  for (let r = 0; r < 12; r++) for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
    if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
    const x = c.x + dx, z = c.z + dz;
    if (x < 0 || z < 0 || x >= g.nx || z >= g.nz) continue;
    if (g.room[g.idx(f, x, z)] >= 0 && !g.block[g.idx(f, x, z)]) return { x, z };
  }
  return null;
}

/** A path from (floor, x, z) to (floor, x, z), building centimetres: [{ x, z, floor }] (start and goal included), or null. */
export function findPath(g, from, to) {
  const s = nearestFree(g, from.floor, cellOf(g, from)), t = nearestFree(g, to.floor, cellOf(g, to));
  if (!s || !t) return null;
  const N = g.nx * g.nz, start = from.floor * N + s.z * g.nx + s.x, goal = to.floor * N + t.z * g.nx + t.x;
  const gs = new Map([[start, 0]]), prev = new Map(), via = new Map(), open = new Heap();
  open.push(0, start);
  const hx = id => { const f = Math.floor(id / N), r = id % N; return [f, r % g.nx, Math.floor(r / g.nx)]; };
  const H = id => { const [f, x, z] = hx(id); return (Math.abs(x - t.x) + Math.abs(z - t.z)) * 10 + Math.abs(f - to.floor) * 60; };
  const linkCells = g.links.map(l => ({ ...l, b: cellOf(g, l.bottom), tp: cellOf(g, l.top) }));
  let n = 0;
  const closed = new Set();
  while (open.size && n++ < 200000) {
    const cur = open.pop();
    if (closed.has(cur)) continue;
    closed.add(cur);
    if (cur === goal) break;
    const [f, x, z] = hx(cur), gc = gs.get(cur);
    const next = [];
    for (const [dx, dz, c] of [[1, 0, 10], [-1, 0, 10], [0, 1, 10], [0, -1, 10], [1, 1, 14], [1, -1, 14], [-1, 1, 14], [-1, -1, 14]]) {
      if (dx && dz && !(passable(g, f, x, z, x + dx, z) && passable(g, f, x, z, x, z + dz))) continue;
      if (passable(g, f, x, z, x + dx, z + dz)) next.push([f * N + (z + dz) * g.nx + x + dx, c]);
    }
    for (const l of linkCells) {
      if (l.from === f && l.b.x === x && l.b.z === z) { const c2 = nearestFree(g, l.to, l.tp); if (c2) next.push([l.to * N + c2.z * g.nx + c2.x, 120, l.stair]); }
      if (l.to === f) { const c2 = nearestFree(g, l.to, l.tp); if (c2 && c2.x === x && c2.z === z) next.push([l.from * N + l.b.z * g.nx + l.b.x, 120, l.stair]); }
    }
    for (const [nid, c, st] of next) {
      const ng = gc + c + (g.tight?.[nid] ?? 0);
      if (ng < (gs.get(nid) ?? Infinity)) { gs.set(nid, ng); prev.set(nid, cur); if (st) via.set(nid, st); else via.delete(nid); open.push(ng + H(nid), nid); }
    }
  }
  if (!prev.has(goal) && goal !== start) return null;
  const cells = [];
  for (let c = goal; c !== undefined; c = prev.get(c)) cells.unshift(c);
  // straighten: keep corners only (and every floor change)
  const pts = cells.map(id => { const [f, x, z] = hx(id); const p = { x: x * CELL + CELL / 2, z: z * CELL + CELL / 2, floor: f }; if (via.has(id)) p.stair = via.get(id); return p; });
  const out = [{ x: from.x, z: from.z, floor: from.floor }];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1];
    if (b.stair || c.stair || a.floor !== b.floor || b.floor !== c.floor || (b.x - a.x) * (c.z - b.z) !== (b.z - a.z) * (c.x - b.x)) out.push(b);
  }
  out.push({ x: to.x, z: to.z, floor: to.floor });
  return out;
}

/** Binary min-heap of (priority, id); ties broken by id, so the search is the same everywhere. */
class Heap {
  constructor() { this.p = []; this.v = []; }
  get size() { return this.v.length; }
  less(i, j) { return this.p[i] < this.p[j] || (this.p[i] === this.p[j] && this.v[i] < this.v[j]); }
  swap(i, j) { [this.p[i], this.p[j]] = [this.p[j], this.p[i]]; [this.v[i], this.v[j]] = [this.v[j], this.v[i]]; }
  push(pr, id) { this.p.push(pr); this.v.push(id); let i = this.v.length - 1; while (i > 0) { const q = (i - 1) >> 1; if (!this.less(i, q)) break; this.swap(i, q); i = q; } }
  pop() {
    const top = this.v[0], lp = this.p.pop(), lv = this.v.pop();
    if (this.v.length) { this.p[0] = lp; this.v[0] = lv; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < this.v.length && this.less(l, m)) m = l; if (r < this.v.length && this.less(r, m)) m = r; if (m === i) break; this.swap(i, m); i = m; } }
    return top;
  }
}

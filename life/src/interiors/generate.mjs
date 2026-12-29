// The interior generator: a plausible San Francisco interior of January 2000 for any building, from plain facts
// (footprint, floors, storey heights, style, purpose, occupants, period, seed), seeded and deterministic, so the same
// building always gives the same interior and nothing needs storing. Hand-made interiors are hints applied on top
// of what this produces (rename a room, pin or tag a fixture, give a bed or desk an owner, remove something); they
// never replace it. Everything is whole centimetres and integer maths, so every engine gets the same result.
//
// Coordinates are the building's own: x runs along the front facade from its left end as seen from the street
// (0..w), z runs from the facade into the building (0..d), floors count up from the first floor you walk in on.
// Rooms are rectangles that tile each floor; a room may lose one notch at the front (a shop's recessed entry).
// Output: { v, key, provenance, floors, rooms, doors, stairs, holes, fixtures, units }. See INTERIORS.md.
import { KINDS, footprint, spotsOf, turn } from './catalog.mjs';

export const GEN_VERSION = 1;
const STYLES = ['victorian', 'loft', 'shop', 'office', 'industrial'];
const TREAD = 26, RISER_MAX = 19, LANDING = 110, FLIGHT_W = 115;

// ---------------------------------------------------------------- seeded integers (mulberry32 on a 32-bit hash)
function hash32(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h >>> 0; }
function rngOf(seed, key) {
  let a = (hash32(String(key)) ^ (seed >>> 0)) >>> 0;
  const next = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return (t ^ (t >>> 14)) >>> 0; };
  return { next, int: n => next() % Math.max(1, n), pick: arr => arr[next() % arr.length], chance: (num, den) => next() % den < num };
}
const div = (a, b) => Math.trunc(a / b);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** Stair geometry for a storey height: risers, treads per flight (dog-leg = two flights). */
export function stairFor(h, dogleg) {
  const risers = Math.max(2, Math.ceil(h / RISER_MAX));
  if (!dogleg) return { risers, run: (risers - 1) * TREAD };
  const r1 = Math.ceil(risers / 2), r2 = risers - r1;
  return { risers, r1, r2, run: Math.max(r1 - 1, r2) * TREAD };
}

/** facts: { key, w, d, floors, style, purpose, storeys: [cm], base, entry: { a, w, recess }, seed, units, ground } */
export function generateInterior(facts, hints = {}) {
  const F = normalise(facts);
  const g = new Gen(F, hints);
  ({ victorian: genVictorian, loft: genLoft, shop: genShop, office: genShop, industrial: genIndustrial })[F.style](g);
  g.applyHints();
  g.finish();
  dress(g);
  g.fixtures.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return g.out();
}

function normalise(f) {
  if (!f || !Number.isInteger(f.w) || !Number.isInteger(f.d)) throw new Error('generateInterior: facts need whole-cm w and d');
  const style = STYLES.includes(f.style) ? f.style : 'shop';
  const floors = clamp(f.floors | 0 || 1, 1, 8);
  const def = style === 'victorian' ? 330 : style === 'loft' ? 400 : style === 'industrial' ? 600 : 340;
  const storeys = []; for (let i = 0; i < floors; i++) storeys.push(Number.isInteger(f.storeys?.[i]) ? f.storeys[i] : (i === 0 && style === 'shop' ? 440 : def));
  const ew = f.entry?.w ?? (style === 'victorian' ? 160 : 150);
  const a = clamp(f.entry?.a ?? div(f.w, 2), div(ew, 2) + 30, f.w - div(ew, 2) - 30);
  return { ...f, style, floors, storeys, base: f.base ?? 0, entry: { a, w: ew, recess: f.entry?.recess ?? (style === 'victorian' ? 190 : style === 'industrial' ? 0 : 110) }, seed: (f.seed ?? hash32(f.key ?? 'x')) >>> 0, purpose: f.purpose ?? 'shop', key: f.key ?? 'site' };
}

class Gen {
  constructor(F, hints) {
    this.F = F; this.hints = hints; this.r = rngOf(F.seed, F.key + '/v' + GEN_VERSION);
    this.rooms = []; this.doors = []; this.stairs = []; this.holes = []; this.fixtures = []; this.units = [];
    this.n = {};
    let y = F.base;
    this.floors = F.storeys.map((h, i) => { const fl = { i, y, h }; y += h; return fl; });
  }
  room(floor, name, kind, x0, z0, x1, z1, o = {}) {
    const r = { id: 'f' + floor + '.' + name, floor, kind, name: o.label ?? LABEL[kind] ?? kind, x0, z0, x1, z1, unit: o.unit ?? null, access: o.access ?? 'public', windows: [], light: o.light ?? LIGHT[kind] ?? 'warm' };
    if (o.notch) r.notch = o.notch;
    if (x1 - x0 < 60 || z1 - z0 < 60) return null;
    this.rooms.push(r);
    return r;
  }
  /** A door between two rooms that share an edge (or a room and the outside). kind: street|unit|interior|staff|back|open */
  connect(a, b, kind, prefer, o = {}) {
    if (!a || !b) return null;
    const e = sharedEdge(a, b);
    if (!e) return null;
    const len = e.t1 - e.t0;
    const w = kind === 'open' ? len : Math.min(o.w ?? (kind === 'street' ? this.F.entry.w - 20 : 90), len - 20);
    if (w < 70) return null;
    const half = div(w, 2);
    const t = kind === 'open' ? div(e.t0 + e.t1, 2) : clamp(prefer ?? div(e.t0 + e.t1, 2), e.t0 + half + 10, e.t1 - half - 10);
    const d = { id: o.id ?? ('d.' + a.id + '>' + b.id), a: a.id, b: b.id, floor: a.floor, axis: e.axis, x: e.axis === 'x' ? t : e.at, z: e.axis === 'x' ? e.at : t, w, kind, closed: !!o.closed };
    this.doors.push(d);
    return d;
  }
  /** A door through the building's skin: side front|back at position t along it. */
  outside(room, side, t, kind, o = {}) {
    const w = o.w ?? (kind === 'street' ? this.F.entry.w - 20 : 90);
    const z = side === 'front' ? (room.notch ? room.notch.z1 : room.z0) : room.z1;
    const d = { id: o.id ?? ('d.' + room.id + '>out'), a: room.id, b: 'outside', floor: room.floor, axis: 'x', x: t, z, w, kind, closed: true };
    this.doors.push(d);
    return d;
  }
  fixture(room, kind, x, z, rot, o = {}) {
    if (!room) return null;
    const k = KINDS[kind];
    const key = room.id + '.' + kind;
    this.n[key] = (this.n[key] ?? 0) + 1;
    const f = { id: o.id ?? (key + this.n[key]), kind, room: room.id, floor: room.floor, x, z, rot: rot & 3, tags: [...(k.tags ?? []), ...(o.tags ?? [])] };
    if (o.w) f.w = o.w;
    if (o.on) f.on = o.on;
    if (o.owner) f.owner = o.owner;
    this.fixtures.push(f);
    return f;
  }
  /** Room-local free test for a footprint (with a margin), against walls, fixtures, door swings and notches. */
  fits(room, fp, margin = 0, opts = {}) {
    if (fp.x0 < room.x0 || fp.x1 > room.x1 || fp.z0 < room.z0 || fp.z1 > room.z1) return false;
    if (room.cut && overlap(fp, room.cut)) return false;
    const grow = b => ({ x0: b.x0 - margin, x1: b.x1 + margin, z0: b.z0 - margin, z1: b.z1 + margin });
    const g2 = grow(fp);
    if (room.notch && overlap(g2, { x0: room.notch.x0 - 40, x1: room.notch.x1 + 40, z0: room.notch.z0, z1: room.notch.z1 + 60 })) return false;
    for (const f of this.fixtures) if (f.room === room.id && !f.on && !KINDS[f.kind].flat && !KINDS[f.kind].ceiling && overlap(g2, footprint(f))) return false;
    for (const d of this.doors) if ((d.a === room.id || d.b === room.id) && d.kind !== 'open' && overlap(fp, doorZone(d, opts.doorPad ?? 80))) return false;
    for (const s of this.stairs) for (const fl of [...s.flights, ...s.landings]) if (s.room === room.id && overlap(g2, fl)) return false;
    for (const h of this.holes) if (h.floor === room.floor && overlap(g2, h)) return false;
    if (opts.tall && room.windows.length) for (const w of windowBands(room)) if (overlap(fp, w)) return false;
    return true;
  }
  /** Put a fixture against a wall of the room (side: z0|z1|x0|x1), as near to position t (0..1 along it) as fits. */
  wall(room, kind, side, t = 0.5, o = {}) {
    if (!room) return null;
    const k = KINDS[kind], w = o.w ?? k.w, d = k.d;
    const rot = { z0: 0, x0: 1, z1: 2, x1: 3 }[side];
    const along = side === 'z0' || side === 'z1';
    const lo = (along ? room.x0 : room.z0) + div(w, 2) + 6, hi = (along ? room.x1 : room.z1) - div(w, 2) - 6;
    if (hi < lo) return null;
    const want = lo + div((hi - lo) * Math.round(t * 100), 100);
    const off = side === 'z0' ? room.z0 + div(d, 2) + 2 : side === 'z1' ? room.z1 - div(d, 2) - 2 : side === 'x0' ? room.x0 + div(d, 2) + 2 : room.x1 - div(d, 2) - 2;
    const tall = k.h > 120 && !k.mount;
    for (let s = 0; s <= hi - lo; s += 15) for (const sg of s ? [1, -1] : [1]) {
      const p = want + sg * s; if (p < lo || p > hi) continue;
      const x = along ? p : off, z = along ? off : p;
      const fp = footprint({ kind, x, z, rot, w });
      if (k.mount ? this.fitsMount(room, fp, k.decor ? k : null) : this.fits(room, fp, o.margin ?? 0, { tall })) return this.fixture(room, kind, x, z, rot, { ...o, w: o.w });
    }
    return null;
  }
  fitsMount(room, fp, k = null) { // wall-mounted boards: only doors matter (dressing also keeps off tall furniture and other dressing)
    if (k) for (const f of this.fixtures) {
      const q = KINDS[f.kind];
      if (f.room !== room.id || (f.on && !q.mount) || q.flat || q.ceiling) continue;
      const top = (q.mount ?? 0) + q.h, bottom = q.mount ?? 0;
      if (top > k.mount && bottom < k.mount + k.h && overlap(fp, footprint(f))) return false;
    }
    // a board hung above door height, or beside an open counter, does not get in anybody's way
    const high = (k?.mount ?? 0) >= 220;
    for (const d of this.doors) if ((d.a === room.id || d.b === room.id) && !high && d.kind !== 'open' && overlap(fp, doorZone(d, 20))) return false;
    return fp.x0 >= room.x0 && fp.x1 <= room.x1 && fp.z0 >= room.z0 && fp.z1 <= room.z1;
  }
  /** Put a fixture freely at (x, z) if it fits; else search a spiral nearby. */
  free(room, kind, x, z, rot, o = {}) {
    if (!room) return null;
    for (let s = 0; s <= (o.search ?? 120); s += 20) for (const [dx, dz] of s ? [[s, 0], [-s, 0], [0, s], [0, -s], [s, s], [-s, -s], [s, -s], [-s, s]] : [[0, 0]]) {
      const fp = footprint({ kind, x: x + dx, z: z + dz, rot, w: o.w });
      if (this.fits(room, fp, o.margin ?? 30)) return this.fixture(room, kind, x + dx, z + dz, rot, o);
    }
    return null;
  }
  /** A table with chairs round it (chairs face the table). seats: 2 | 4 */
  tableSet(room, x, z, seats, o = {}) {
    const kind = seats > 2 ? 'table4' : 'table2';
    const t = this.free(room, kind, x, z, 0, { margin: 70, search: o.search ?? 60, tags: o.tags });
    if (!t) return null;
    const k = KINDS[kind], gap = div(k.d, 2) + 22;
    const sides = seats > 2 ? [[0, -gap, 0], [0, gap, 2], [-gap, 0, 1], [gap, 0, 3]] : (o.pair === 'x' ? [[-gap, 0, 1], [gap, 0, 3]] : [[0, -gap, 0], [0, gap, 2]]);
    for (const [dx, dz, r] of sides) this.fixture(room, o.chair ?? 'chair', t.x + dx, t.z + dz, r, { tags: o.tags });
    return t;
  }
  /** A small thing standing on (or mounted behind) another, at its own offset (lx, lz), turned with it. */
  on(room, kind, parent, lx, lz, o = {}) {
    if (!parent) return null;
    const [dx, dz] = turn(lx, lz, parent.rot);
    return this.fixture(room, kind, parent.x + dx, parent.z + dz, (parent.rot + (o.turn ?? 0)) & 3, { ...o, on: parent.id });
  }
  /** A ceiling fixture at (x, z) if no stairwell is under it (lights hang free of everything else). */
  ceiling(room, kind, x, z) {
    const k = KINDS[kind], fp = footprint({ kind, x, z, rot: 0 });
    if (this.holes.some(h => h.floor === room.floor && overlap(fp, h))) return null;
    if (room.cut && overlap(fp, room.cut)) return null;
    for (const s of this.stairs) if (s.room === room.id) for (const fl of s.flights) if (overlap(fp, fl)) return null;
    void k;
    return this.fixture(room, kind, x, z, 0);
  }
  /** A chair at a desk's (or counter's) first spot, facing it. */
  seat(room, f, kind = 'office-chair') {
    const s = spotsOf(f)[0];
    return s ? this.fixture(room, kind, s.x, s.z, s.r, { tags: f.tags.includes('office-desk') ? ['desk-chair'] : [] }) : null;
  }
  /** Turn a floor rectangle into a dog-leg stair (two flights side by side, landing at the far end). */
  doglegStair(room, from, x0, z0, dirZ = 1) {
    const h = this.floors[from].h, st = stairFor(h, true), y0 = this.floors[from].y, y1 = this.floors[from + 1].y;
    const ym = y0 + div((y1 - y0) * st.r1, st.risers);
    const len = st.run;
    // flight A up along +z (or −z), landing, flight B back
    const zA0 = dirZ > 0 ? z0 : z0 - len, zA1 = dirZ > 0 ? z0 + len : z0;
    const land = dirZ > 0 ? { x0, z0: zA1, x1: x0 + 2 * FLIGHT_W, z1: zA1 + LANDING, y: ym } : { x0, z0: zA0 - LANDING, x1: x0 + 2 * FLIGHT_W, z1: zA0, y: ym };
    const s = {
      id: 's.' + room.id + '.' + from, room: room.id, from, to: from + 1,
      flights: [
        { x0, z0: zA0, x1: x0 + FLIGHT_W, z1: zA1, dir: dirZ > 0 ? '+z' : '-z', y0, y1: ym },
        { x0: x0 + FLIGHT_W, z0: zA0, x1: x0 + 2 * FLIGHT_W, z1: zA1, dir: dirZ > 0 ? '-z' : '+z', y0: ym, y1 },
      ],
      landings: [land],
    };
    this.stairs.push(s);
    // the floor above is open over both flights and the landing (a rail runs round the hole)
    this.holes.push({ floor: from + 1, x0, z0: Math.min(zA0, land.z0), x1: x0 + 2 * FLIGHT_W, z1: Math.max(zA1, land.z1), stair: s.id });
    return s;
  }
  straightStair(room, from, x0, x1, z0) {
    const h = this.floors[from].h, st = stairFor(h, false), y0 = this.floors[from].y, y1 = this.floors[from + 1].y;
    const s = { id: 's.' + room.id + '.' + from, room: room.id, from, to: from + 1, flights: [{ x0, z0, x1, z1: z0 + st.run, dir: '+z', y0, y1 }], landings: [] };
    this.stairs.push(s);
    this.holes.push({ floor: from + 1, x0, z0, x1, z1: z0 + st.run, stair: s.id });
    return s;
  }
  unit(id, kind, rooms, o = {}) { const u = { id, kind, rooms: rooms.filter(Boolean).map(r => r.id), ...o }; for (const r of rooms) if (r) r.unit = id; this.units.push(u); return u; }
  applyHints() {
    const H = this.hints;
    for (const [id, o] of Object.entries(H.rooms ?? {})) { const r = this.rooms.find(x => x.id === id); if (r) Object.assign(r, pickKeys(o, ['name', 'kind', 'access', 'light'])); }
    for (const id of H.remove ?? []) this.fixtures = this.fixtures.filter(f => f.id !== id);
    for (const p of H.fixtures ?? []) {
      // a pinned fixture: at given coordinates, or against a wall of a room, or (match) an existing generated one tagged
      if (p.match) {
        const f = this.fixtures.find(x => x.room === p.match.room && x.kind === p.match.kind && (p.match.n === undefined || x.id === p.match.room + '.' + p.match.kind + p.match.n));
        if (f) { f.tags = [...new Set([...f.tags, ...(p.tags ?? [])])]; if (p.owner) f.owner = p.owner; f.hinted = true; }
        continue;
      }
      const room = this.rooms.find(x => x.id === p.room);
      if (!room) continue;
      const f = p.side ? this.wall(room, p.kind, p.side, p.t ?? 0.5, { tags: p.tags, owner: p.owner, id: p.id }) : this.fixture(room, p.kind, p.x, p.z, p.rot ?? 0, { tags: p.tags, owner: p.owner, id: p.id });
      if (f) f.hinted = true;
    }
  }
  finish() {
    // windows: rooms touching the skin (the view cuts the real openings from the facade)
    const { w, d } = this.F;
    for (const r of this.rooms) {
      r.windows = [];
      if (r.z0 <= 0 || (r.notch && r.notch.z0 <= 0 && (r.x0 < r.notch.x0 || r.x1 > r.notch.x1))) r.windows.push('front');
      if (r.z1 >= d) r.windows.push('back');
      if (r.x0 <= 0 || r.x1 >= w) r.windows.push('side');
    }
    this.fixtures.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  out() {
    return { v: GEN_VERSION, key: this.F.key, style: this.F.style, purpose: this.F.purpose, w: this.F.w, d: this.F.d, provenance: (this.hints && Object.keys(this.hints).length) ? 'generated+hints' : 'generated', floors: this.floors, rooms: this.rooms, doors: this.doors, stairs: this.stairs, holes: this.holes, fixtures: this.fixtures, units: this.units, entry: this.F.entry };
  }
}

const LABEL = { 'cafe-front': 'the café', counter: 'behind the counter', kitchen: 'the kitchen', backroom: 'the back room', wc: 'the toilet', stair: 'the stairs', storage: 'the storeroom', hall: 'the hall', parlour: 'the front room', bedroom: 'the bedroom', 'home-kitchen': 'the kitchen', bath: 'the bathroom', reception: 'reception', office: 'an office', 'open-office': 'the office floor', meeting: 'the meeting room', kitchenette: 'the kitchenette', server: 'the server closet', lobby: 'the lobby', 'shop-floor': 'the shop', workshop: 'the workshop', garage: 'the garage', files: 'the file room' };
const LIGHT = { kitchen: 'fluoro', storage: 'fluoro', wc: 'fluoro', stair: 'fluoro', reception: 'fluoro', office: 'fluoro', 'open-office': 'crt', meeting: 'fluoro', kitchenette: 'fluoro', server: 'crt', lobby: 'fluoro', workshop: 'fluoro', garage: 'fluoro', files: 'fluoro', backroom: 'warm', bath: 'fluoro' };

// =====================================================================================================
// Dressing: lights, radiators, pictures, cups, coat racks. Runs last, after hints, with no random draws (positions
// follow the room's own size), so the working fixtures and their ids are exactly what they were before; dressing
// kinds are new ids of their own. Every generated building gets it, by room kind and style.
// =====================================================================================================
const LIVED = new Set(['cafe-front', 'parlour', 'bedroom', 'hall', 'reception', 'office', 'meeting', 'backroom', 'open-office', 'lobby', 'shop-floor']);
function dress(g) {
  const victorian = g.F.style === 'victorian';
  for (const r of [...g.rooms]) {
    const W = r.x1 - r.x0, D = r.z1 - r.z0, light = r.light ?? 'warm';
    // ceiling lights: strip lights in a grid for fluorescent rooms, pendants over a café's tables, one fitting elsewhere
    if (light === 'fluoro' || light === 'crt' || r.kind === 'open-office') {
      const nx = Math.max(1, div(W, 380)), nz = Math.max(1, div(D, 340));
      for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) g.ceiling(r, 'fluoro', r.x0 + div(W * (2 * i + 1), 2 * nx), r.z0 + div(D * (2 * j + 1), 2 * nz));
    } else if (r.kind === 'cafe-front') {
      const nx = Math.max(2, div(W, 300)), nz = Math.max(2, div(D, 300));
      for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) g.ceiling(r, 'pendant', r.x0 + div(W * (2 * i + 1), 2 * nx), r.z0 + div(D * (2 * j + 1), 2 * nz));
    } else if (r.kind !== 'stair' || W * D > 60000) {
      g.ceiling(r, victorian || r.kind === 'counter' ? 'ceiling-lamp' : 'pendant', r.x0 + div(W, 2), r.z0 + div(D, 2));
    }
    if (!LIVED.has(r.kind) && r.kind !== 'home-kitchen' && r.kind !== 'kitchen' && r.kind !== 'storage') { if (r.kind === 'counter') dressMore(g, r, W, D, victorian); continue; }
    // radiators under the windows (Victorian rooms, offices); not in front of a shop's glass
    if (r.kind !== 'cafe-front' && r.kind !== 'shop-floor' && r.kind !== 'lobby') {
      if (r.windows.includes('front')) g.wall(r, 'radiator', 'z0', 0.5);
      if (r.windows.includes('back')) g.wall(r, 'radiator', 'z1', 0.5);
      if (!r.windows.length && (r.kind === 'parlour' || r.kind === 'bedroom' || r.kind === 'office')) g.wall(r, 'radiator', 'x0', 0.5);
    }
    // pictures on the long walls, a clock where people wait or work
    if (r.kind !== 'storage' && r.kind !== 'kitchen') {
      const n = r.kind === 'cafe-front' ? 3 : r.kind === 'open-office' ? 2 : r.kind === 'home-kitchen' ? 1 : 2;
      const sides = D >= W || r.kind === 'cafe-front' ? ['x0', 'x1'] : ['z1', 'x0'];
      for (let i = 0; i < n; i++) g.wall(r, 'frame', sides[i % 2], [0.3, 0.62, 0.8][i]);
    }
    if (r.kind === 'cafe-front' || r.kind === 'reception' || r.kind === 'open-office' || r.kind === 'kitchen') g.wall(r, 'clock', D >= W || r.kind === 'cafe-front' ? 'x1' : 'z1', 0.45);
    // a café: a coat rack by the door, plants in the corners, napkins on every table and cups on some
    if (r.kind === 'cafe-front' || r.kind === 'reception' || r.kind === 'lobby') {
      g.wall(r, 'coat-rack', 'x0', 0.06) ?? g.wall(r, 'coat-rack', 'x1', 0.06);
      g.wall(r, 'plant', 'x1', 0.94); g.wall(r, 'plant', 'x0', 0.94);
    }
    if (r.kind === 'cafe-front') {
      let i = 0;
      for (const t of g.fixtures.filter(f => f.room === r.id && (f.kind === 'table2' || f.kind === 'table4'))) {
        g.on(r, 'napkins', t, -18, 0);
        if (i++ % 2 === 0) g.on(r, 'cups', t, 10, 8);
      }
    }
    if (r.kind === 'open-office' || r.kind === 'office' || r.kind === 'storage') { g.wall(r, 'boxes', 'z1', 0.06); if (W * D > 300000) g.wall(r, 'boxes', 'x0', 0.9); }
    if (r.kind === 'parlour' || r.kind === 'bedroom') g.wall(r, 'plant', 'z1', 0.06);
    dressMore(g, r, W, D, victorian);
  }
  // things that stand on working furniture: papers and a phone on every desk, a kettle on a kitchen counter,
  // cups and a tip jar on a café counter, a lamp on each nightstand
  for (const f of [...g.fixtures]) {
    const r = g.rooms.find(x => x.id === f.room);
    if (f.kind === 'desk') g.on(r, 'desk-things', f, -div((f.w ?? 150) - 40, 4), -6);
    else if (f.kind === 'kitchen-counter') g.on(r, 'kitchen-things', f, 0, -4);
    else if (f.kind === 'nightstand') g.on(r, 'table-lamp', f, 0, -4);
    else if (f.kind === 'counter') { const till = g.fixtures.find(t => t.on === f.id && t.kind === 'till'); const [lx] = till ? turn(till.x - f.x, till.z - f.z, (4 - f.rot) & 3) : [0]; g.on(r, 'counter-things', f, lx > 0 ? -div(f.w ?? 300, 5) : div(f.w ?? 300, 5), 6); }
  }
}
/** The second layer of dressing, by room purpose: what makes a café a café and an office an office (all decor). */
function dressMore(g, r, W, D, victorian) {
  // the long walls; a café's are always its side (party) walls: the front is glass and the back opens to the counter
  const long = D >= W || r.kind === 'cafe-front' ? ['x1', 'x0'] : ['z1', 'x0'];
  if (r.kind === 'cafe-front') {
    // a gallery of prints over the banquette, a big mirror opposite, wall lights between, a notice board by the
    // door, a specials board and the milk-and-sugar station toward the counter
    for (const t of [0.24, 0.33, 0.42]) g.wall(r, 'frame', long[0], t);
    g.wall(r, 'frame-l', long[0], 0.66);
    for (const t of [0.15, 0.53, 0.85]) g.wall(r, 'sconce', long[0], t);
    g.wall(r, 'mirror', long[1], 0.5);
    for (const t of [0.35, 0.68]) g.wall(r, 'sconce', long[1], t);
    g.wall(r, 'frame-l', long[1], 0.82);
    g.wall(r, 'notice-board', long[1], 0.16);
    for (const [side, t] of [[long[1], 0.86], [long[1], 0.45], [long[0], 0.95], [long[0], 0.05]]) if (g.wall(r, 'condiments', side, t)) break;
    g.wall(r, 'specials', long[1], 0.9);
  } else if (r.kind === 'counter') {
    if (g.floors[r.floor].h >= 360) g.wall(r, 'sign-board', 'z1', 0.5);
    g.wall(r, 'wall-shelf', 'z1', 0.85) ?? g.wall(r, 'wall-shelf', 'z1', 0.15);
    g.wall(r, 'wall-shelf', 'x1', 0.5); g.wall(r, 'wall-shelf', 'x0', 0.5);
  } else if (r.kind === 'parlour') {
    g.wall(r, 'frame-l', 'z1', 0.5);
    if (victorian) for (const t of [0.2, 0.8]) g.wall(r, 'sconce', long[0], t);
  } else if (r.kind === 'hall' && victorian) {
    g.wall(r, 'frame', long[0], 0.5); g.wall(r, 'sconce', long[0], 0.25);
  } else if (r.kind === 'bedroom') {
    g.wall(r, 'frame', 'z1', 0.75);
  } else if (r.kind === 'reception' || r.kind === 'office' || r.kind === 'open-office' || r.kind === 'meeting') {
    g.wall(r, 'poster', long[0], 0.4); if (W * D > 200000) g.wall(r, 'poster', long[1], 0.6);
    if (r.kind === 'open-office' || r.kind === 'office') g.wall(r, 'notice-board', long[1], 0.25);
    if (r.kind === 'reception') g.wall(r, 'frame-l', long[0], 0.7);
  } else if (r.kind === 'kitchenette' || r.kind === 'kitchen') {
    g.wall(r, 'notice-board', 'x1', 0.4);
  }
}

function pickKeys(o, keys) { const r = {}; for (const k of keys) if (o[k] !== undefined) r[k] = o[k]; return r; }
function overlap(a, b) { return a.x0 < b.x1 && b.x0 < a.x1 && a.z0 < b.z1 && b.z0 < a.z1; }
function sharedEdge(a, b) {
  if (a.floor !== b.floor) return null;
  const tx0 = Math.max(a.x0, b.x0), tx1 = Math.min(a.x1, b.x1), tz0 = Math.max(a.z0, b.z0), tz1 = Math.min(a.z1, b.z1);
  if ((a.z1 === b.z0 || a.z0 === b.z1) && tx1 - tx0 > 0) return { axis: 'x', at: a.z1 === b.z0 ? a.z1 : a.z0, t0: tx0, t1: tx1 };
  if ((a.x1 === b.x0 || a.x0 === b.x1) && tz1 - tz0 > 0) return { axis: 'z', at: a.x1 === b.x0 ? a.x1 : a.x0, t0: tz0, t1: tz1 };
  return null;
}
/** The floor area a door's leaf and its users need kept clear, on both sides of the wall. */
export function doorZone(d, pad = 80) {
  const hw = div(d.w, 2) + 10;
  return d.axis === 'x' ? { x0: d.x - hw, x1: d.x + hw, z0: d.z - pad, z1: d.z + pad } : { x0: d.x - pad, x1: d.x + pad, z0: d.z - hw, z1: d.z + hw };
}
function windowBands(room) {
  const out = [];
  if (room.windows.includes('front')) out.push({ x0: room.x0, x1: room.x1, z0: room.z0, z1: room.z0 + 50 });
  if (room.windows.includes('back')) out.push({ x0: room.x0, x1: room.x1, z0: room.z1 - 50, z1: room.z1 });
  return out;
}

// =====================================================================================================
// Templates
// =====================================================================================================

/** Shops, cafés and storefront offices (one or two storeys, commercial). */
function genShop(g) {
  const { w: W, d: D, entry: E, purpose, floors } = g.F;
  const rd = E.recess, ea = E.a, ew = E.w;
  const notch = rd > 0 ? { x0: ea - div(ew, 2) - 10, z0: 0, x1: ea + div(ew, 2) + 10, z1: rd } : null;
  const office = purpose === 'office' || purpose === 'startup';
  const cafe = purpose === 'cafe';
  // a café keeps a bigger back of house (kitchen, dry store, office) so the front reads as a café, not a hall
  const back = cafe ? clamp(div(D * 42, 100), 420, 860) : clamp(div(D * 33, 100), 420, 660);
  const Df = D - back;
  const unitRooms = [];
  let front, counter = null;
  if (cafe) {
    const cd = 240;
    front = g.room(0, 'front', 'cafe-front', 0, 0, W, Df - cd, { notch, unit: 'u0' });
    counter = g.room(0, 'counter', 'counter', 0, Df - cd, W, Df, { unit: 'u0', access: 'staff' });
    g.connect(front, counter, 'open');
  } else if (office) {
    front = g.room(0, 'reception', 'reception', 0, 0, W, Df, { notch, unit: 'u0', access: 'office' });
  } else {
    front = g.room(0, 'shop', 'shop-floor', 0, 0, W, Df, { notch, unit: 'u0' });
  }
  unitRooms.push(front, counter);
  g.outside(front, 'front', ea, 'street', { id: 'd.street' });
  // back of house: [kitchen or private office] [back room / second office] [toilet + stair]
  const stairW = floors > 1 ? 2 * FLIGHT_W + 20 : 0;
  const wcW = 150;
  const rest = W - stairW - wcW;
  const k1 = clamp(div(rest * 55, 100), 220, rest - 200);
  const kindA = cafe ? 'kitchen' : office ? 'office' : 'storage', kindB = office ? 'office' : 'backroom';
  const A = g.room(0, cafe ? 'kitchen' : office ? 'office-a' : 'stock', kindA, 0, Df, k1, D, { unit: 'u0', access: 'staff' });
  const Bk = g.room(0, office ? 'office-b' : 'back', kindB, k1, Df, k1 + Math.max(200, rest - k1), D, { unit: 'u0', access: 'staff', label: office ? 'the private office' : undefined });
  const xw = (Bk ? Bk.x1 : k1);
  const wcR = g.room(0, 'wc', 'wc', xw, Df + (D - Df > 420 ? div(D - Df, 2) : 0), xw + wcW, D, { unit: 'u0', access: 'staff' });
  const hallBack = D - Df > 420 ? g.room(0, 'passage', 'hall', xw, Df, xw + wcW, Df + div(D - Df, 2), { unit: 'u0', access: 'staff', label: 'the passage' }) : null;
  let stairR = null;
  if (floors > 1) stairR = g.room(0, 'stair', 'stair', xw + wcW, Df, W, D, { unit: 'u0', access: 'staff' });
  unitRooms.push(A, Bk, wcR, hallBack, stairR);
  const behind = counter ?? front;
  g.connect(behind, A, 'staff', div(A.x0 + A.x1, 2) + 40);
  g.connect(behind, Bk, 'staff', div(Bk.x0 + Bk.x1, 2), { closed: !cafe });
  if (hallBack) { g.connect(behind, hallBack, 'staff'); g.connect(hallBack, wcR, 'interior', undefined, { closed: true, w: 75 }); if (stairR) g.connect(hallBack, stairR, 'staff'); }
  else { g.connect(Bk, wcR, 'interior', undefined, { closed: true, w: 75 }); if (stairR) g.connect(behind, stairR, 'staff'); }
  g.outside(A, 'back', div(A.x0 + A.x1, 2), 'back', { id: 'd.back' });
  // ---- furniture: front of house
  if (cafe) {
    const clen = clamp(W - 260, 240, 560);
    const flapLeft = ea > div(W, 2); // the staff flap at the end away from the door
    const cx = flapLeft ? W - 60 - div(clen, 2) : 60 + div(clen, 2) + 50;
    // rot 0: the counter's serve side (catalog spot z +75) faces the back bar, its order side the room
    const ctr = g.fixture(counter, 'counter', cx, counter.z0 + 36, 0, { w: clen, tags: ['counter'] });
    g.on(counter, 'till', ctr, flapLeft ? div(clen, 3) : -div(clen, 3), 10);
    g.fixture(front, 'pastry-case', flapLeft ? cx - div(clen, 2) + 60 : cx + div(clen, 2) - 60, counter.z0 - 40, 2, { tags: ['pastry'] });
    const bb = g.wall(counter, 'backbar', 'z1', flapLeft ? 0.25 : 0.75, { w: 200 }) ?? g.wall(counter, 'backbar', 'x0', 0.5, { w: 160 });
    if (bb) {
      g.on(counter, 'espresso', bb, -40, 0, { tags: ['espresso'] });
      g.on(counter, 'grinder', bb, 35, 0);
      g.on(counter, 'menu-board', bb, 0, -27, { tags: ['menu'] });
    }
    // window seats along the glass, then tables in the room, keeping a path from the door to the counter
    const winL = ea - div(ew, 2) - 80, winR = W - (ea + div(ew, 2) + 80);
    for (const [x0, x1] of [[20, ea - div(ew, 2) - 40], [ea + div(ew, 2) + 40, W - 20]]) {
      const span = x1 - x0;
      if (span < 150) continue;
      const n = Math.max(1, div(span, 160));
      for (let i = 0; i < n; i++) g.tableSet(front, x0 + div(span * (2 * i + 1), 2 * n), 85, 2, { pair: 'x', tags: ['window'], search: 30 });
    }
    void winL; void winR;
    // a banquette along the long wall away from the newspaper rack, small tables in front of it, a chair opposite
    // each: the usual way a narrow storefront café seats more people without crowding the aisle
    if (front.z1 - front.z0 > 600) for (const t of [0.3, 0.55, 0.8]) {
      const b = g.wall(front, 'banquette', 'x1', t);
      if (!b) continue;
      const [tx, tz] = turn(0, 76, b.rot), [cx, cz] = turn(0, 76 + 35 + 26, b.rot);
      const tfp = footprint({ kind: 'table2', x: b.x + tx, z: b.z + tz, rot: 0 });
      if (g.fits(front, tfp, 0)) { g.fixture(front, 'table2', b.x + tx, b.z + tz, 0, { tags: ['banquette'] }); g.fixture(front, 'chair', b.x + cx, b.z + cz, (b.rot + 2) & 3, { tags: ['banquette'] }); }
    }
    // then rows of small tables (chairs front and back, the way a café packs them), sized to the floor, keeping a
    // clear aisle from the door to the counter; the banquette side keeps its own tables
    const big = g.r.chance(1, 3); // one draw, as before, so the café's later random choices stay where they were
    const banq = g.fixtures.some(f => f.room === front.id && f.kind === 'banquette');
    // (rows 2.4 m apart leave about 80 cm between chair backs, room for a person to pass)
    const aisle = 160, zones = [[40, ea - div(aisle, 2)], [ea + div(aisle, 2), W - (banq ? 270 : 40)]];
    let k2 = 0;
    for (let z = 270; z <= front.z1 - 150; z += 240) for (const [a, b] of zones) {
      const n = b - a >= 90 ? Math.max(1, div(b - a, 150)) : 0;
      for (let i = 0; i < n; i++) g.tableSet(front, a + div((b - a) * (2 * i + 1), 2 * n), z, big && (k2++ % 5) === 2 ? 4 : 2, { search: 20 }) ?? g.tableSet(front, a + div((b - a) * (2 * i + 1), 2 * n), z, 2, { search: 20 });
    }
    g.wall(front, 'news-rack', 'x0', 0.25);
    g.wall(front, 'plant', 'x1', 0.15);
    g.wall(front, 'lamp', 'x0', 0.7);
  } else if (office) {
    const rcp = g.free(front, 'reception', ea, div(front.z1 * 60, 100), 0, { tags: ['reception'], margin: 40 }); // rot 0: the worker's side away from the street door
    if (rcp) g.seat(front, rcp);
    for (const [s, t] of [['x0', 0.3], ['x0', 0.55], ['x1', 0.3]]) g.wall(front, 'chair', s, t, { tags: ['waiting'] });
    g.wall(front, 'plant', 'x1', 0.1);
    g.wall(front, 'filing', 'z1', 0.15); g.wall(front, 'filing', 'z1', 0.85);
    g.wall(front, 'copier', 'x1', 0.75);
    g.wall(front, 'lamp', 'x0', 0.1);
  } else {
    for (const t of [0.2, 0.5, 0.8]) g.wall(front, 'shelving', 'x0', t), g.wall(front, 'shelving', 'x1', t);
    const c = g.free(front, 'counter', ea, div(front.z1 * 70, 100), 0, { w: 220, tags: ['counter'] });
    if (c) g.on(front, 'till', c, -60, 10);
    for (let z = 260; z < front.z1 - 260; z += 220) g.free(front, 'shelving', div(W, 2), z, 1, { search: 60 });
  }
  // ---- back of house
  if (cafe) {
    g.wall(A, 'stove', 'z1', 0.3); g.wall(A, 'fridge', 'x0', 0.8); g.wall(A, 'sink', 'z1', 0.75);
    g.free(A, 'prep-table', div(A.x0 + A.x1, 2), div(A.z0 + A.z1, 2) + 20, 0, { margin: 50 });
    g.wall(A, 'shelving', 'x0', 0.25);
  } else if (office) {
    officeRoom(g, A);
  } else { g.wall(A, 'shelving', 'z1', 0.3); g.wall(A, 'shelving', 'z1', 0.7); g.free(A, 'crates', div(A.x0 + A.x1, 2), div(A.z0 + A.z1, 2), 0); }
  if (office) officeRoom(g, Bk);
  else {
    const desk = g.wall(Bk, 'desk', 'z1', 0.5, { tags: ['office-desk'] });
    if (desk) g.seat(Bk, desk);
    g.wall(Bk, 'filing', 'x1', 0.2); g.wall(Bk, 'safe', 'x0', 0.3); g.wall(Bk, 'shelving', 'x0', 0.75);
  }
  bathroomFit(g, wcR, false);
  if (stairR) g.doglegStair(stairR, 0, stairR.x0 + 10, stairR.z0 + 60, 1);
  const u = g.unit('u0', cafe ? 'business' : office ? 'office' : 'business', unitRooms);
  void u;
  // ---- upper floors: storage and an office over the shop (same tenant), stair at the back
  for (let f = 1; f < floors; f++) {
    const sx0 = stairR.x0;
    const up = g.room(f, 'upstairs', office ? 'office' : 'storage', 0, 0, sx0, D, { unit: 'u0', access: 'staff', label: office ? 'the upstairs office' : 'the upstairs storeroom' });
    const st = g.room(f, 'stair', 'stair', sx0, 0, W, D, { unit: 'u0', access: 'staff' });
    const hole = g.holes.find(h => h.floor === f);
    g.connect(up, st, 'staff', hole ? hole.z0 - 70 : D - 200);
    if (f + 1 < floors) g.doglegStair(st, f, st.x0 + 10, D - 60, -1);
    if (office) officeRoom(g, up);
    else { for (const t of [0.15, 0.4, 0.65, 0.9]) g.wall(up, 'shelving', 'x0', t); g.free(up, 'crates', div(up.x1, 2) + 40, div(D, 2), 0, { search: 200 }); g.free(up, 'crates', div(up.x1, 2) + 40, div(D, 4), 1, { search: 200 }); g.wall(up, 'desk', 'z0', 0.7); }
    g.units[0].rooms.push(up.id, st.id); up.unit = st.unit = 'u0';
  }
}

function officeRoom(g, r) {
  if (!r) return;
  const desk = g.wall(r, 'desk', r.z1 - r.z0 > r.x1 - r.x0 ? 'x1' : 'z1', 0.5, { tags: ['office-desk'] });
  if (desk) {
    g.seat(r, desk);
    g.on(r, 'crt', desk, 35, -5);
  }
  g.wall(r, 'filing', 'x0', 0.2); g.wall(r, 'bookshelf', 'z0', 0.3); g.wall(r, 'plant', 'z0', 0.85);
}

function bathroomFit(g, r, bath) {
  if (!r) return;
  const wide = r.x1 - r.x0 >= r.z1 - r.z0;
  g.wall(r, 'toilet', wide ? 'z1' : 'x1', 0.75);
  g.wall(r, 'basin', wide ? 'z1' : 'x1', 0.2);
  if (bath) g.wall(r, 'bathtub', wide ? 'z0' : 'x0', 0.5);
}

/** San Francisco Victorian flats: a side stair hall behind the entry porch, a railroad flat on each floor. */
function genVictorian(g) {
  const { w: W, d: D, entry: E, floors, purpose } = g.F;
  const sw = clamp(E.w, 120, 170);
  const leftHall = E.a < div(W, 2);
  // the stair hall runs from the party wall to just past the street door (the door opens into it)
  const hx0 = leftHall ? 0 : Math.min(W - sw, E.a - div(E.w, 2)), hx1 = leftHall ? Math.max(sw, E.a + div(E.w, 2)) : W;
  const fx0 = leftHall ? hx1 : 0, fx1 = leftHall ? W : hx0;
  const rd = E.recess;
  const single = purpose === 'home' || floors === 1;
  // stair flights stacked front to back along the hall, one per floor change
  let z = rd + 120;
  const flightRuns = [];
  for (let f = 0; f + 1 < floors; f++) { const st = stairFor(g.floors[f].h, false); flightRuns.push({ z0: z, z1: z + st.run }); z += st.run + 100; }
  for (let f = 0; f < floors; f++) {
    const unitId = single ? 'u0' : 'u' + f;
    // hall: floor 0 starts behind the porch; above, it starts where the flight from below starts (its stairwell)
    const hz0 = f === 0 ? rd : flightRuns[f - 1].z0;
    const top = f + 1 < floors ? flightRuns[f].z1 : flightRuns[f - 1] ? flightRuns[f - 1].z1 + 110 : rd + 400;
    const hallEnd = Math.min(D - 240, Math.max(top, hz0 + 300));
    const hall = g.room(f, 'hall', 'hall', hx0, hz0, hx1, hallEnd, { unit: single ? 'u0' : 'common', access: single ? 'private' : 'common', label: single ? 'the hall' : 'the stair hall' });
    // the flat's own door: behind the porch on the ground floor, on the landing above
    const doorZ = f === 0 ? hz0 + 60 : flightRuns[f - 1].z1 + 50;
    // the parlour at the front: full width above the porch where the hall starts close behind it
    let parlour, study = null;
    if (f === 0) parlour = g.room(f, 'parlour', 'parlour', fx0, 0, fx1, clamp(div(D * 26, 100), 380, 520), { unit: unitId, access: 'private' });
    else if (hz0 <= 560) parlour = g.room(f, 'parlour', 'parlour', 0, 0, W, hz0, { unit: unitId, access: 'private' });
    else {
      parlour = g.room(f, 'parlour', 'parlour', fx0, 0, fx1, 520, { unit: unitId, access: 'private' });
      study = g.room(f, 'study', 'bedroom', hx0, 0, hx1, hz0, { unit: unitId, access: 'private', label: 'the little front room' });
    }
    const bz = Math.min(Math.max(parlour.z1 + clamp(div((D - parlour.z1) * 40, 100), 300, 460), doorZ + 80), D - 440);
    const bed = g.room(f, 'bedroom', 'bedroom', fx0, parlour.z1, fx1, bz, { unit: unitId, access: 'private' });
    const bathZ = bz + 200;
    const kz = Math.max(bathZ, hallEnd);
    // the bathroom on the far side, a passage beside it through to the back (a railroad flat)
    const bw = clamp(fx1 - fx0 - 100, 150, 230);
    const bx0 = leftHall ? fx1 - bw : fx0, bx1 = leftHall ? fx1 : fx0 + bw;
    const bathR = g.room(f, 'bath', 'bath', bx0, bz, bx1, bathZ, { unit: unitId, access: 'private' });
    const passage = g.room(f, 'passage', 'hall', leftHall ? fx0 : bx1, bz, leftHall ? bx0 : fx1, bathZ, { unit: unitId, access: 'private', label: 'the passage' });
    const extra = kz - bathZ >= 220 ? g.room(f, 'back', 'bedroom', fx0, bathZ, fx1, kz, { unit: unitId, access: 'private', label: 'the back bedroom' }) : null;
    if (!extra && kz > bathZ) { if (bathR) bathR.z1 = kz; if (passage) passage.z1 = kz; }
    if (hall.z1 < kz) hall.z1 = kz;
    // a deep lot: the kitchen, then a back bedroom across the full width behind it (onto the yard)
    const kz1 = D - kz > 700 ? kz + clamp(div((D - kz) * 55, 100), 380, 480) : D;
    const kitchen = g.room(f, 'kitchen', 'home-kitchen', 0, kz, W, kz1, { unit: unitId, access: 'private' });
    const rear = kz1 < D ? g.room(f, 'rear', 'bedroom', 0, kz1, W, D, { unit: unitId, access: 'private', label: 'the back bedroom' }) : null;
    if (f === 0) g.outside(hall, 'front', E.a, 'street', { id: 'd.street' });
    const beside = [parlour, bed, passage, extra, kitchen].find(r => r && doorZ >= r.z0 + 50 && doorZ <= r.z1 - 50) ?? bed;
    g.connect(hall, beside, single ? 'interior' : 'unit', doorZ, { id: 'd.unit' + f });
    g.connect(parlour, bed, 'interior', div(fx0 + fx1, 2) + (leftHall ? 80 : -80));
    if (study) g.connect(parlour, study, 'interior');
    const via = passage ?? bed; // a narrow flat has no passage: the bathroom opens off the bedroom
    if (passage) { g.connect(bed, passage, 'interior'); g.connect(passage, bathR, 'interior', div(bz + bathR.z1, 2), { closed: true, w: 75 }); }
    else g.connect(bed, bathR, 'interior', undefined, { closed: true, w: 75 });
    if (extra) { g.connect(via, extra, 'interior'); g.connect(extra, kitchen, 'interior', leftHall ? fx0 + 70 : fx1 - 70); }
    else if (passage) g.connect(passage, kitchen, 'interior');
    if (!passage && !extra && kitchen) { const a = g.rooms.find(r => r.floor === f && r !== bathR && r.z1 === kitchen.z0 && r.x1 > kitchen.x0 && r.x0 < kitchen.x1 && r.unit === unitId); if (a) g.connect(a, kitchen, 'interior'); }
    if (rear) g.connect(kitchen, rear, 'interior', leftHall ? fx1 - 80 : fx0 + 80);
    if (kitchen && !g.doors.some(d => (d.a === kitchen.id || d.b === kitchen.id))) g.connect(hall, kitchen, single ? 'interior' : 'unit', undefined, { id: 'd.unit' + f + 'k' });
    if (f + 1 < floors) g.straightStair(hall, f, leftHall ? hx0 + 5 : hx1 - 145, leftHall ? hx0 + 145 : hx1 - 5, flightRuns[f].z0);
    g.unit(unitId, single ? 'house' : 'flat', [parlour, study, bed, bathR, passage, extra, kitchen, rear, ...(single ? [hall] : [])], { floor: f });
    if (!single) { const c = g.units.find(u => u.id === 'common'); if (c) { c.rooms.push(hall.id); hall.unit = 'common'; } else g.unit('common', 'common', [hall]); }
    // furniture
    homeParlour(g, parlour); homeBedroom(g, bed, true); homeKitchen(g, kitchen); bathroomFit(g, bathR, true);
    if (extra) homeBedroom(g, extra, false);
    if (rear) homeBedroom(g, rear, false);
    if (study) { g.wall(study, 'desk', 'z0', 0.5); g.wall(study, 'bookshelf', hx0 === 0 ? 'x0' : 'x1', 0.5); }
  }
}
function homeParlour(g, r) {
  g.wall(r, 'sofa', 'z1', 0.5); g.free(r, 'coffee-table', div(r.x0 + r.x1, 2), r.z1 - 170, 0, { margin: 20, search: 40 });
  g.free(r, 'rug', div(r.x0 + r.x1, 2), r.z1 - 170, 0, { margin: 0 });
  g.wall(r, 'tv', 'x0', 0.55); g.wall(r, 'armchair', 'x1', 0.4); g.wall(r, 'lamp', 'x1', 0.85); g.wall(r, 'bookshelf', 'x0', 0.15); g.wall(r, 'plant', 'z0', 0.1);
}
function homeBedroom(g, r, double) {
  const b = g.wall(r, double ? 'bed' : 'single-bed', r.x1 - r.x0 > r.z1 - r.z0 ? 'z1' : 'x1', 0.5, { tags: ['bed'] });
  if (b) { g.wall(r, 'nightstand', b.rot === 2 ? 'z1' : 'x1', b.rot === 2 ? 0.05 : 0.08); }
  g.wall(r, 'wardrobe', 'x0', 0.25); g.wall(r, 'dresser', 'z0', 0.7); g.wall(r, 'lamp', 'z0', 0.15);
}
function homeKitchen(g, r) {
  g.wall(r, 'kitchen-counter', 'z1', 0.35); g.wall(r, 'stove', 'z1', 0.85); g.wall(r, 'fridge', 'x1', 0.15); g.wall(r, 'sink', 'x0', 0.6);
  const t = g.free(r, 'kitchen-table', div(r.x0 + r.x1, 2), div(r.z0 + r.z1, 2) - 20, 0, { margin: 60, search: 60, tags: ['kitchen-table'] });
  if (t) { g.fixture(r, 'chair', t.x - 75, t.z, 1); g.fixture(r, 'chair', t.x + 75, t.z, 3); }
}

/** Brick warehouses converted to lofts and offices: a lobby and stair core at the entry, open floors above. */
function genLoft(g) {
  const { w: W, d: D, entry: E, floors, purpose } = g.F;
  const leftCore = E.a < div(W, 2);
  const coreW = 2 * FLIGHT_W + 40, lobbyW = Math.max(coreW, 320);
  const lx0 = clamp(E.a - div(lobbyW, 2), 0, W - lobbyW), lx1 = lx0 + lobbyW;
  const lobbyD = 520, st = stairFor(Math.max(...g.floors.map(f => f.h)) + 60, true), coreD = st.run + LANDING + 80;
  const startup = purpose === 'startup' || purpose === 'office';
  for (let f = 0; f < floors; f++) {
    const unitId = 'u' + f;
    const core = f === 0
      ? g.room(0, 'lobby', 'lobby', lx0, 0, lx1, lobbyD, { unit: 'common', access: 'common', notch: E.recess ? { x0: E.a - div(E.w, 2) - 10, z0: 0, x1: E.a + div(E.w, 2) + 10, z1: E.recess } : undefined })
      : g.room(f, 'landing', 'stair', lx0, 0, lx1, lobbyD, { unit: 'common', access: 'common', label: 'the landing' });
    const stairR = g.room(f, 'stair', 'stair', lx0, lobbyD, lx1, lobbyD + coreD, { unit: 'common', access: 'common' });
    g.connect(core, stairR, 'open');
    if (f === 0) g.outside(core, 'front', E.a, 'street', { id: 'd.street' });
    if (f + 1 < floors) g.doglegStair(stairR, f, stairR.x0 + 20, stairR.z0 + 40, 1);
    // the floor's tenancy: everything else, as one open floor with rooms cut from the back corners
    const sideL = lx0 >= 300, sideR = W - lx1 >= 300;
    const acc = startup ? 'office' : 'staff';
    const main = sideL && (!sideR || lx0 >= W - lx1) ? g.room(f, 'floor', startup ? 'open-office' : 'workshop', 0, 0, lx0, D, { unit: unitId, access: acc }) : sideR ? g.room(f, 'floor', startup ? 'open-office' : 'workshop', lx1, 0, W, D, { unit: unitId, access: acc }) : null;
    const other = main && main.x0 === 0 && sideR ? g.room(f, 'floor2', startup ? 'open-office' : 'storage', lx1, 0, W, lobbyD + coreD, { unit: unitId, access: acc, label: 'the front office' }) : main && main.x0 > 0 && sideL ? g.room(f, 'floor2', startup ? 'open-office' : 'storage', 0, 0, lx0, lobbyD + coreD, { unit: unitId, access: acc, label: 'the front office' }) : null;
    const backR = g.room(f, 'rear', startup ? 'kitchenette' : 'storage', lx0, lobbyD + coreD, lx1, D, { unit: unitId, access: 'staff' });
    if (main) g.connect(core, main, 'unit', div(lobbyD, 2), { id: 'd.unit' + f, w: 100 });
    if (other) g.connect(core, other, 'unit', div(lobbyD, 2), { id: 'd.unit' + f + 'b', w: 100 });
    if (main && backR) g.connect(main, backR, 'interior', D - 150);
    if (other && backR && !main) g.connect(other, backR, 'interior');
    g.unit(unitId, startup ? 'office' : 'business', [main, other, backR], { floor: f });
    if (f === 0) g.unit('common', 'common', [core, stairR]); else { core.unit = stairR.unit = 'common'; g.units.find(u => u.id === 'common').rooms.push(core.id, stairR.id); }
    // furniture
    g.wall(core, 'plant', leftCore ? 'x1' : 'x0', 0.2);
    if (f === 0) g.wall(core, 'news-rack', leftCore ? 'x0' : 'x1', 0.6);
    for (const r of [main, other]) if (r) startup ? openOffice(g, r, f) : workshop(g, r);
    if (backR) startup ? kitchenette(g, backR) : workshop(g, backR);
  }
}
function openOffice(g, r, f) {
  // a glass meeting room in the back corner, then pods of four desks with CRTs, whiteboards on the walls
  const W = r.x1 - r.x0, D = r.z1 - r.z0;
  let meeting = null;
  if (W >= 520 && D >= 900) {
    const mx0 = r.x0 === 0 ? r.x0 : r.x1 - 420, mx1 = mx0 + 420;
    // carve it off the back: shrink the open room, add a meeting room with a glass door
    meeting = g.room(r.floor, 'meeting' + (r.name === 'the front office' ? 'b' : ''), 'meeting', mx0, r.z1 - 380, mx1, r.z1, { unit: r.unit, access: 'staff', label: 'the meeting room' });
    // the open floor keeps the full rectangle in the data; the meeting room sits in its back corner as its own room
    r.cut = { x0: mx0, z0: r.z1 - 380, x1: mx1, z1: r.z1 };
    meeting.glass = true;
    g.doors.push({ id: 'd.' + r.id + '>' + meeting.id, a: r.id, b: meeting.id, floor: r.floor, axis: 'x', x: mx0 === r.x0 ? mx1 - 80 : mx0 + 80, z: r.z1 - 380, w: 90, kind: 'interior', closed: true });
    g.free(meeting, 'meeting-table', div(mx0 + mx1, 2), r.z1 - 190, 0, { margin: 0, search: 20 });
    for (const dx of [-80, 0, 80]) { g.fixture(meeting, 'office-chair', div(mx0 + mx1, 2) + dx, r.z1 - 190 - 85, 0); g.fixture(meeting, 'office-chair', div(mx0 + mx1, 2) + dx, r.z1 - 190 + 85, 2); }
    g.wall(meeting, 'whiteboard', mx0 === r.x0 ? 'x0' : 'x1', 0.5);
  }
  const zMax = meeting ? r.z1 - 380 - 120 : r.z1 - 150;
  let pod = 0;
  for (let z = r.z0 + 280; z + 160 <= zMax; z += 380) {
    for (let x = r.x0 + 240; x + 200 <= r.x1; x += 460) {
      const keep = (pod++ % 7) !== 5;
      if (!keep) { g.free(r, pod % 2 ? 'foosball' : 'beanbag', x, z, 0, { search: 40 }); continue; }
      for (const [dx, dz, rot] of [[-80, -45, 2], [80, -45, 2], [-80, 45, 0], [80, 45, 0]]) {
        const d = g.free(r, 'desk', x + dx, z + dz, rot, { margin: 0, search: 0, w: 150 });
        if (!d) continue;
        g.on(r, 'crt', d, 30, -5);
        g.seat(r, d);
      }
    }
  }
  g.wall(r, 'whiteboard', 'z0', 0.3); g.wall(r, 'server-rack', 'z1', meeting && r.x0 === 0 ? 0.85 : 0.15);
  g.wall(r, 'water-cooler', r.x0 === 0 ? 'x0' : 'x1', 0.3); g.wall(r, 'plant', r.x0 === 0 ? 'x0' : 'x1', 0.08);
  g.wall(r, 'copier', 'z1', 0.5);
  void f;
}
function kitchenette(g, r) {
  g.wall(r, 'kitchen-counter', 'z1', 0.5); g.wall(r, 'fridge', 'x0', 0.85); g.wall(r, 'water-cooler', 'x1', 0.8);
  const t = g.free(r, 'table4', div(r.x0 + r.x1, 2), div(r.z0 + r.z1, 2), 0, { margin: 60, search: 80 });
  if (t) for (const [dx, dz, ro] of [[0, -67, 0], [0, 67, 2]]) g.fixture(r, 'chair', t.x + dx, t.z + dz, ro);
}
function workshop(g, r) {
  for (const t of [0.2, 0.5, 0.8]) g.wall(r, 'shelving', 'z1', t);
  g.wall(r, 'workbench', 'x0', 0.5); g.wall(r, 'workbench', 'x1', 0.4);
  for (let i = 0; i < 3; i++) g.free(r, 'crates', div(r.x0 + r.x1, 2) + (i - 1) * 180, div(r.z0 + r.z1, 2), i & 1, { search: 120 });
}

/** Single-storey industrial buildings: an open workshop or garage with a small office and toilet at the front. */
function genIndustrial(g) {
  const { w: W, d: D, entry: E } = g.F;
  const ox0 = clamp(E.a - 200, 0, W - 400), ox1 = ox0 + 400;
  const office = g.room(0, 'office', 'office', ox0, 0, ox1, 380, { unit: 'u0', access: 'office', label: 'the shop office' });
  const shop = g.room(0, 'floor', g.F.purpose === 'garage' ? 'garage' : 'workshop', 0, 380, W, D, { unit: 'u0', access: 'staff' });
  const fl = ox0 >= 200 ? g.room(0, 'bay-l', 'workshop', 0, 0, ox0, 380, { unit: 'u0', label: 'the front bay' }) : null;
  const fr = W - ox1 >= 200 ? g.room(0, 'bay-r', 'workshop', ox1, 0, W, 380, { unit: 'u0', label: 'the front bay' }) : null;
  g.outside(office, 'front', E.a, 'street', { id: 'd.street' });
  g.connect(office, shop, 'interior');
  if (fl) g.connect(fl, shop, 'open'); if (fr) g.connect(fr, shop, 'open');
  g.unit('u0', 'business', [office, shop, fl, fr]);
  officeRoom(g, office);
  workshop(g, shop);
}

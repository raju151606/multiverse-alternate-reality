// Building facts for the interior generator (life/src/interiors), read off the street layout: footprint, floors,
// nominal storey heights, style, purpose, where the street door is and how deep its recess. Plain data, no
// three.js, no DOM, so the life simulation, the view and the tools all read the same facts for a building.
// Also the frame that maps a building's own coordinates (x along the facade from its left end seen from the
// street, z into the building, centimetres) to world metres, matching buildings.mjs's facade frames.
import { namedLots } from './landmarks.mjs';
import { names } from './names.mjs';
import { H } from './layout.mjs';

// storey heights and door sizes as buildings.mjs draws them (metres there, centimetres here)
const VIC = { storey: 330, base: 120, garageBase: 260, recess: 190, garageRecess: 350, door: 160 };
const COM = { ground: 440, upper: 340, recess: 110 };
const LOFT = { ground: 420, upper: 380 };

/** A lot's facade frame: origin at the left end of the front seen from the street, t along it, n outward. */
export function lotFrame(lot) {
  switch (lot.front) {
    case '+z': return { ox: lot.x0, oz: lot.z1, tx: 1, tz: 0, W: lot.x1 - lot.x0, D: lot.z1 - lot.z0 };
    case '-z': return { ox: lot.x1, oz: lot.z0, tx: -1, tz: 0, W: lot.x1 - lot.x0, D: lot.z1 - lot.z0 };
    case '+x': return { ox: lot.x1, oz: lot.z1, tx: 0, tz: -1, W: lot.z1 - lot.z0, D: lot.x1 - lot.x0 };
    default: return { ox: lot.x0, oz: lot.z0, tx: 0, tz: 1, W: lot.z1 - lot.z0, D: lot.x1 - lot.x0 };
  }
}
/** Building coordinates (cm) → world (m). The outward normal is (−tz, tx); z runs inward, against it. */
export function toWorld(fr, x, z) { const a = x / 100, d = -z / 100; return { x: fr.ox + fr.tx * a - fr.tz * d, z: fr.oz + fr.tz * a + fr.tx * d }; }
/** World (m) → building coordinates (cm, not rounded). */
export function toLocal(fr, wx, wz) { const dx = wx - fr.ox, dz = wz - fr.oz; return { x: (dx * fr.tx + dz * fr.tz) * 100, z: -(dx * -fr.tz + dz * fr.tx) * 100 }; }
/** A heading (radians, direction (sin h, cos h)) for a building quarter turn r (0 = facing +z inward). */
export function headingOf(fr, r) { const dirs = [[0, 1], [1, 0], [0, -1], [-1, 0]]; const [lx, lz] = dirs[r & 3]; const wx = fr.tx * lx + fr.tz * lz, wz = fr.tz * lx - fr.tx * lz; return Math.atan2(wx, wz); }

function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h >>> 0; }

/** Does this Victorian have a garage under its first floor? (buildings.mjs asks the same question.) */
export function victorianGarage(lot) { return lot.arch === 'victorian' && lotFrame(lot).W >= 7 && hash('garage:' + lot.seed) % 100 < 32; }

const PURPOSE = { cafe: 'cafe', cafe2: 'cafe', deli: 'shop', market: 'shop', lunch: 'cafe', print: 'shop', auto: 'garage', stA: 'startup', stB: 'startup', stC: 'startup' };
const NAME_KEY = { print: 'printshop', auto: 'autobody', stA: 'startupA', stB: 'startupB', stC: 'startupC' };

/** Facts for one lot: what the interior generator needs. `named` is namedLots(layout). */
export function siteFacts(lot, named) {
  if (lot.arch === 'parking') return null;
  const fr = lotFrame(lot), W = Math.round(fr.W * 100), D = Math.round(fr.D * 100);
  const key = named?.get(lot.id) ?? null;
  const ea = lot.entry ? Math.round(((lot.entry.x - fr.ox) * fr.tx + (lot.entry.z - fr.oz) * fr.tz) * 100) : W >> 1;
  const h = hash('site:' + lot.seed);
  const n = Math.max(1, lot.stories | 0);
  const f = { key: 'lot:' + lot.id, w: W, d: D, floors: n, seed: hash('interior:' + lot.id + ':' + lot.seed), period: 2000 };
  if (lot.arch === 'victorian') {
    const garage = victorianGarage(lot);
    Object.assign(f, { style: 'victorian', purpose: n === 1 || h % 7 === 0 ? 'home' : 'flats', storeys: Array(n).fill(VIC.storey), base: garage ? VIC.garageBase : VIC.base, garage, entry: { a: ea, w: VIC.door, recess: garage ? VIC.garageRecess : VIC.recess } });
  } else if (lot.arch === 'loft') {
    Object.assign(f, { style: 'loft', purpose: key && PURPOSE[key] ? PURPOSE[key] : h % 4 === 0 ? 'workshop' : 'startup', storeys: [LOFT.ground, ...Array(n - 1).fill(LOFT.upper)], base: 0, entry: { a: ea, w: W > 1400 ? 180 : 110, recess: 0 } });
  } else if (lot.arch === 'commercial') {
    const p = key && PURPOSE[key] ? PURPOSE[key] : ['shop', 'office', 'shop', 'office', 'cafe'][h % 5];
    Object.assign(f, { style: p === 'office' ? 'office' : 'shop', purpose: p, storeys: [COM.ground, ...Array(n - 1).fill(COM.upper)], base: 0, entry: { a: ea, w: W > 500 ? 180 : 115, recess: COM.recess } });
  } else {
    Object.assign(f, { style: 'industrial', purpose: key === 'auto' ? 'garage' : 'workshop', floors: 1, storeys: [Math.round(Math.min(n, 2) * 450)], base: 0, entry: { a: ea, w: 110, recess: 0 } });
  }
  // a business that really traded here in January 2000 keeps its doors shut: no invented inside for a real firm
  const nk = key ? (NAME_KEY[key] ?? key) : null;
  if (nk && names[nk]?.real && !names[nk].story) f.real = names[nk].real;
  if (key) f.named = key;
  if (lot.context) f.context = true;
  return f;
}

/** Facts for every building in the layout: Map lot id → facts. */
export function allSites(layout) {
  const named = namedLots(layout);
  const out = new Map();
  for (const l of layout.lots) { const f = siteFacts(l, named); if (f) out.set(l.id, f); }
  return out;
}
export const LOT_FLOOR_Y = H.lot;

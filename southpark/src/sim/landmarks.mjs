// Landmarks: which lots hold the named businesses, and where their doors are. Deterministic from the
// layout (no lot ids hard-coded). Shared by buildings.mjs (signs) and the game layer (where people go).
// Plain data, no three.js, no DOM.

/** Map lot id → business key ('cafe', 'deli', 'stA', ...). */
export function namedLots(layout) {
  const built = layout.lots.filter(l => l.arch !== 'parking');
  const named = new Map();
  const blockCom = built.filter(l => !l.context && l.arch === 'commercial');
  const cxz = l => [(l.x0 + l.x1) / 2, (l.z0 + l.z1) / 2];
  const corners = blockCom.filter(l => l.corner);
  const take = (l, k) => { if (l && !named.has(l.id)) named.set(l.id, k); };
  const cornerAt = (sx, sz) => corners.filter(l => Math.sign(cxz(l)[0]) === sx && Math.sign(cxz(l)[1]) === sz)[0];
  take(cornerAt(1, 1), 'deli');           // liquor & deli on the 2nd St corner of Bryant
  take(cornerAt(-1, -1), 'cafe2');        // café on the 3rd St corner of Brannan
  take(cornerAt(1, -1), 'market');
  take(cornerAt(-1, 1), 'lunch');
  const park = blockCom.filter(l => l.street === 'southpark' && !named.has(l.id));
  const parkN = park.filter(l => cxz(l)[1] < 0)[0];
  take(parkN, 'cafe');                    // the café facing the park on the north side
  const brannanCom = blockCom.filter(l => l.street === 'brannan' && !named.has(l.id));
  take(brannanCom[Math.floor(brannanCom.length / 2)], 'print');
  const ind = built.filter(l => !l.context && l.arch === 'industrial');
  const indB = ind.filter(l => l.street === 'bryant')[0] || ind[0];
  take(indB, 'auto');
  const lofts = built.filter(l => !l.context && l.arch === 'loft' && l.stories >= 3);
  const ban = ['stA', 'stB', 'stC'];
  // spread the startups: one park-facing loft, one on an outer street, one more
  const parkL = lofts.filter(l => l.street === 'southpark'), outerL = lofts.filter(l => l.street !== 'southpark');
  [parkL[0], outerL[Math.floor(outerL.length / 2)], parkL[parkL.length - 1]].forEach((l, i) => { if (l && !named.has(l.id)) named.set(l.id, ban[i]); });
  return named;
}

/** The sidewalk point just outside a lot's main door (as pedestrians.mjs places its door nodes). */
export function lotDoor(lot) {
  const cx = (lot.x0 + lot.x1) / 2, cz = (lot.z0 + lot.z1) / 2, off = 0.35;
  const ex = lot.entry ? lot.entry.x : cx, ez = lot.entry ? lot.entry.z : cz;
  if (lot.front === '+x') return { x: lot.x1 + off, z: ez, nx: 1, nz: 0 };
  if (lot.front === '-x') return { x: lot.x0 - off, z: ez, nx: -1, nz: 0 };
  if (lot.front === '+z') return { x: ex, z: lot.z1 + off, nx: 0, nz: 1 };
  return { x: ex, z: lot.z0 - off, nx: 0, nz: -1 };
}

/** A lot by description: { lotKey } for a named business, or { lot: { arch, street, side, pick } } for an
 *  ordinary building (side '+z' / '-z' = south / north half of the block; pick = index along x). */
export function findLot(layout, view, named = namedLots(layout)) {
  if (!view) return null;
  if (view.lotKey) { for (const [id, k] of named) if (k === view.lotKey) return layout.lots.find(l => l.id === id) ?? null; return null; }
  const d = view.lot;
  if (!d) return null;
  const side = l => Math.sign((l.z0 + l.z1) / 2) === (d.side === '-z' ? -1 : 1);
  const cands = layout.lots.filter(l => !l.context && l.arch === d.arch && (!d.street || l.street === d.street) && (!d.side || side(l)) && !named.has(l.id) && l.entry)
    .sort((a, b) => (a.x0 + a.x1) - (b.x0 + b.x1));
  return cands.length ? cands[Math.min(d.pick ?? 0, cands.length - 1)] : null;
}

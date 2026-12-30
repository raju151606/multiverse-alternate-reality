// Which building insides are drawn right now. Pure: the view asks this every half second and loads or drops
// what it says. Drawing scales with this pool, never with the number of buildings: at most `slots` insides at
// once (the facade shader can hide the painted rooms of that many), within a triangle budget, nearest first,
// with hysteresis so walking along a doorway doesn't load and drop the same building over and over.
// The building the player is inside is always kept. At most one build per call, so a frame never pays for two.

export const STREAM = { slots: 3, loadR: 24, dropR: 34, tris: 120000 };

/**
 * cands: [{ id, d (metres to the street door), inside (player is in it), tris (estimate, 0 if unknown) }]
 * live: Map id → { tris, used (last time it was wanted) }
 * → { load: id | null, drop: [id] }
 */
export function planStream(cands, live, caps = STREAM) {
  const want = cands.filter(c => c.inside || c.d <= caps.loadR || (live.has(c.id) && c.d <= caps.dropR))
    .sort((a, b) => (b.inside - a.inside) || (a.d - b.d) || (a.id < b.id ? -1 : 1));
  const keep = [];
  let tris = 0;
  for (const c of want) {
    const t = live.get(c.id)?.tris ?? c.tris ?? 0;
    if (keep.length >= caps.slots) break;
    if (!c.inside && keep.length && tris + t > caps.tris) continue;
    keep.push(c.id); tris += t;
  }
  const keepSet = new Set(keep);
  const drop = [...live.keys()].filter(id => !keepSet.has(id)).sort();
  // a slot only frees once its building is dropped, so load after dropping
  const load = keep.find(id => !live.has(id)) ?? null;
  return { load: live.size - drop.length < caps.slots ? load : null, drop, keep };
}

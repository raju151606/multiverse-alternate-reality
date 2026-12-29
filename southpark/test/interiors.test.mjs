// Building insides on the real street layout (phase2 interiors): every building gets a generated inside within a
// time budget, the story's buildings in the life scenario match the street's facts, the drawing pool keeps to its
// caps, the geometry is sane (walls have the facade's holes, floors to stand on, stairs that climb), and the
// street simulation opens a building up and closes it again. No DOM, no three.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createLayout } from '../src/sim/layout.mjs';
import { allSites, lotFrame, toWorld, toLocal, headingOf } from '../src/sim/sites.mjs';
import { createWorld } from '../src/sim/world.mjs';
import { generateInterior } from '../../life/src/interiors/generate.mjs';
import { navFor, findPath } from '../../life/src/interiors/nav.mjs';
import { buildInterior, standHeight } from '../src/game/interiors-geo.mjs';
import { planStream, STREAM } from '../src/game/interiors-stream.mjs';
import { syncText } from '../tools/sync-sites.mjs';

const scenarioText = readFileSync(new URL('../../life/scenarios/cafe-lease.json', import.meta.url), 'utf8');
const scenario = JSON.parse(scenarioText);
const layout = createLayout(2000); // the street's seed (sim/world.mjs default)

const floorsOf = f => { const y = [layout.H.lot + (f.base ?? 0) / 100]; for (let i = 1; i < f.storeys.length; i++) y.push(y[i - 1] + f.storeys[i - 1] / 100); return y; };

test('every building in the layout gets a generated inside, quickly and the same every time', () => {
  const sites = allSites(layout), lots = new Map(layout.lots.map(l => [l.id, l]));
  assert.ok(sites.size > 100, 'all built lots have facts: ' + sites.size);
  const t0 = performance.now();
  let worst = 0, rooms = 0;
  for (const [id, f] of sites) {
    const a = performance.now();
    const it = generateInterior(f);
    const fl = floorsOf(f);
    const g = buildInterior(it, { fr: lotFrame(lots.get(id)), floors: fl, roofY: fl[fl.length - 1] + f.storeys[f.storeys.length - 1] / 100, openings: [] });
    worst = Math.max(worst, performance.now() - a);
    rooms += it.rooms.length;
    assert.ok(it.rooms.length >= 1 && it.doors.some(d => d.b === 'outside'), id + ' has rooms and a way in');
    assert.ok(g.shell.n > 0 && g.walks.length > 0 && g.colliders.length > 0, id + ' has walls, floors and colliders');
    assert.ok(it.provenance.startsWith('generated'), id + ' is marked generated, never historical');
    if (f.real) assert.ok(f.real.length > 0); // real businesses are flagged (their doors stay shut in the game)
  }
  const total = performance.now() - t0;
  assert.ok(total < 4000, `all ${sites.size} insides in ${total.toFixed(0)} ms`);
  assert.ok(worst < 250, `slowest single inside ${worst.toFixed(1)} ms`);
  assert.ok(rooms > sites.size * 3);
  // determinism: the same facts give the same inside
  const [id, f] = [...sites][7];
  assert.equal(JSON.stringify(generateInterior(f)), JSON.stringify(generateInterior(structuredClone(f))), id);
});

test('the scenario\'s story buildings carry the street\'s own facts (tools/sync-sites.mjs --check)', () => {
  assert.equal(syncText(scenarioText), scenarioText, 'run node tools/sync-sites.mjs to update the scenario');
  const sites = allSites(layout);
  for (const p of scenario.places.filter(p => p.site)) {
    const id = p.site.building.slice(4);
    const phys = f => { const { purpose, style, ...rest } = f; void purpose; void style; return rest; }; // the story may say what a building is used for
    assert.deepEqual(phys(p.site.facts), phys(sites.get(id)), p.id);
    assert.ok(!p.site.facts.real, p.id + ' is not a real business');
  }
});

test('frames: building coordinates and world metres round-trip, headings face inward at rot 0', () => {
  for (const l of layout.lots.slice(0, 40)) {
    const fr = lotFrame(l), w = toWorld(fr, 123, 456), b = toLocal(fr, w.x, w.z);
    assert.ok(Math.abs(b.x - 123) < 1e-6 && Math.abs(b.z - 456) < 1e-6, l.id);
    const inward = toWorld(fr, 0, 100), o = toWorld(fr, 0, 0), h = headingOf(fr, 0);
    assert.ok(Math.abs(Math.sin(h) - (inward.x - o.x)) < 1e-9 && Math.abs(Math.cos(h) - (inward.z - o.z)) < 1e-9, l.id);
  }
});

test('the drawing pool: nearest first, capped in number and triangles, hysteresis, one build at a time', () => {
  const live = new Map();
  const cands = [{ id: 'a', d: 30, inside: false, tris: 5000 }, { id: 'b', d: 5, inside: false, tris: 5000 }, { id: 'c', d: 10, inside: false, tris: 5000 }, { id: 'd', d: 12, inside: false, tris: 5000 }, { id: 'e', d: 15, inside: false, tris: 5000 }];
  let p = planStream(cands, live);
  assert.equal(p.load, 'b'); assert.deepEqual(p.drop, []);
  for (const id of ['b', 'c', 'd']) live.set(id, { tris: 5000 });
  p = planStream(cands, live);
  assert.equal(p.load, null, 'all slots used');
  assert.deepEqual(p.keep, ['b', 'c', 'd']);
  // the player walks into 'e': it is kept first, the farthest is dropped to make room
  p = planStream(cands.map(c => c.id === 'e' ? { ...c, inside: true } : c), live);
  assert.deepEqual(p.drop, ['d']); assert.equal(p.load, 'e', 'the drop frees the slot for the build in the same call');
  // hysteresis: a live building between loadR and dropR stays; a new one there is not loaded
  const far = [{ id: 'x', d: STREAM.loadR + 4, inside: false, tris: 1 }, { id: 'y', d: STREAM.loadR + 4, inside: false, tris: 1 }];
  p = planStream(far, new Map([['x', { tris: 1 }]]));
  assert.deepEqual(p.keep, ['x']); assert.equal(p.load, null);
  // triangle budget
  p = planStream([{ id: 'big1', d: 1, inside: false, tris: STREAM.tris * 0.7 }, { id: 'big2', d: 2, inside: false, tris: STREAM.tris * 0.7 }], new Map());
  assert.deepEqual(p.keep, ['big1']);
  // memory does not grow with the number of buildings: never more than the slot count, whatever the candidates
  const many = Array.from({ length: 400 }, (_, i) => ({ id: 'l' + i, d: i % 20, inside: false, tris: 3000 }));
  const lv = new Map();
  for (let k = 0; k < 50; k++) { const q = planStream(many, lv); for (const id of q.drop) lv.delete(id); if (q.load) lv.set(q.load, { tris: 3000 }); assert.ok(lv.size <= STREAM.slots); }
});

test('the café\'s geometry: facade holes cut, standing heights, stairs that climb, solid where there is no room', () => {
  const p = scenario.places.find(q => q.id === 'place:cafe');
  const it = generateInterior(p.site.facts, p.site.hints);
  const lot = layout.lots.find(l => 'lot:' + l.id === p.site.building), fr = lotFrame(lot), fl = floorsOf(p.site.facts);
  // a storefront hole across the front, as buildings.mjs records it
  const openings = [{ nx: -fr.tz, nz: fr.tx, n0: fr.ox * -fr.tz + fr.oz * fr.tx, u0: fr.ox * fr.tx + fr.oz * fr.tz, tx: fr.tx, tz: fr.tz, holes: [{ a0: 0.45, a1: it.w / 100 - 0.45, y0: fl[0], y1: fl[0] + 3.5 }] }];
  const g = buildInterior(it, { fr, floors: fl, roofY: fl[1] + 3.4, openings }, {});
  // no wall quad covers the middle of the storefront at eye height
  const mid = toWorld(fr, 150, 0), P = g.shell.P;
  let covered = 0;
  for (let i = 0; i < P.length; i += 12) {
    const xs = [P[i], P[i + 3], P[i + 6]], ys = [P[i + 1], P[i + 4], P[i + 7]], zs = [P[i + 2], P[i + 5], P[i + 8]];
    if (Math.max(...zs) - Math.min(...zs) > 0.01 && Math.max(...xs) - Math.min(...xs) > 0.01) continue;
    const onPlane = Math.abs(zs[0] - mid.z) < 0.12 || Math.abs(xs[0] - mid.x) < 0.12;
    if (onPlane && Math.min(...ys) < fl[0] + 1.5 && Math.max(...ys) > fl[0] + 1.5 && Math.min(...xs) <= mid.x && Math.max(...xs) >= mid.x && Math.min(...zs) <= mid.z + 0.12 && Math.max(...zs) >= mid.z - 0.12) covered++;
  }
  assert.equal(covered, 0, 'the storefront is open glass, not wall');
  assert.ok(g.glass.n > 0, 'panes in the holes');
  // standing: the front room floor; the stairs climb to the upper floor
  const front = it.rooms.find(r => r.id === 'f0.front');
  assert.equal(standHeight(g.walks, (front.x0 + front.x1) / 2, (front.z0 + front.z1) / 2, fl[0]), fl[0]);
  const s = it.stairs[0], f0 = s.flights[0], last = s.flights[s.flights.length - 1];
  let y = fl[0];
  const pts = [];
  for (const fl_ of s.flights) for (let k = 0; k <= 20; k++) { const t = k / 20; pts.push({ x: (fl_.x0 + fl_.x1) / 2, z: fl_.dir === '+z' ? fl_.z0 + (fl_.z1 - fl_.z0) * t : fl_.z1 - (fl_.z1 - fl_.z0) * t }); }
  for (const q of pts) { const h = standHeight(g.walks, q.x, q.z, y); assert.ok(h !== null && h >= y - 0.05 && h - y < 0.45, `step at ${q.x},${q.z}: ${y} → ${h}`); y = h; }
  assert.ok(Math.abs(y - fl[1]) < 0.05, `the stairs arrive upstairs (${y} vs ${fl[1]})`);
  void f0; void last;
  // nav: every room of the café's own unit can be walked to from the street door, upstairs included
  const nav = navFor(it), sd = it.doors.find(d => d.kind === 'street');
  for (const r of it.rooms.filter(q => q.unit === 'u0')) assert.ok(findPath(nav, { x: sd.x, z: sd.z + 40, floor: 0 }, { x: (r.x0 + r.x1) >> 1, z: (r.z0 + r.z1) >> 1, floor: r.floor }), r.id);
  // locked street door: a collider in its gap
  const g2 = buildInterior(it, { fr, floors: fl, roofY: fl[1] + 3.4, openings }, { doorState: d => ({ locked: d.kind === 'street', open: false }) });
  assert.ok(g2.colliders.some(c => c.kind === 'locked:' + sd.id));
  assert.ok(!g.colliders.some(c => c.kind === 'locked:' + sd.id));
});

test('the street sim opens a building up for its inside and closes it again', async () => {
  const w = await createWorld({});
  const lot = layout.lots.find(l => l.id === 'sp-n-7'), cx = (lot.x0 + lot.x1) / 2, cz = (lot.z0 + lot.z1) / 2;
  const down = () => { w.step(1 / 60); return w.raycast(cx, 25, cz, 0, -1, 0, 30); }; // queries see changes after a step
  assert.ok(Math.abs(down() - 5) < 0.01, 'the lot box is solid: a ray from above stops on its 20 m top');
  w.setLotSolid('sp-n-7', false);
  assert.ok(Math.abs(down() - 25) < 0.01, 'open: the ray falls through to the ground');
  const cols = w.addBoxes([{ x0: cx - 1, x1: cx + 1, y0: 0, y1: 3, z0: cz - 1, z1: cz + 1, kind: 'outer' }]);
  assert.ok(Math.abs(down() - 22) < 0.01, 'an interior wall is solid');
  w.removeBoxes(cols);
  assert.ok(Math.abs(down() - 25) < 0.01, 'and goes away again');
  w.setGroundOverride((x, z) => (Math.abs(x - cx) < 3 && Math.abs(z - cz) < 3 ? 4.55 : null));
  w.placePlayer(cx, cz, 0, 4.6);
  assert.equal(w.state.player.y, 4.55, 'standing on an upper floor');
  w.setGroundOverride(null);
  w.setLotSolid('sp-n-7', true);
  assert.ok(Math.abs(down() - 5) < 0.01, 'closed again');
});

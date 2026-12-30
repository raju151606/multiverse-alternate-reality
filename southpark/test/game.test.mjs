// The game layer's plain-data parts (src/game/places.mjs, walkers.mjs, sim/landmarks.mjs) with the real
// layout and pedestrian graph, and the street clock's calendar. No DOM, no three.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createWorld, dateOfDay, dayOfDate } from '../src/sim/world.mjs';
import { namedLots, findLot } from '../src/sim/landmarks.mjs';
import { placeAnchors, outdoorZone, doorsNear, route } from '../src/game/places.mjs';
import { createWalkers } from '../src/game/walkers.mjs';
import { createWorld as createLife, advance } from '../../life/src/world.mjs';

const scenario = JSON.parse(readFileSync(new URL('../../life/scenarios/cafe-lease.json', import.meta.url), 'utf8'));

test('street calendar: month rollover, weekdays, and the life clock agree', async () => {
  assert.deepEqual(dateOfDay(13), { day: 14, month: 1, year: 2000, weekday: 'Fri' });
  assert.deepEqual(dateOfDay(31), { day: 1, month: 2, year: 2000, weekday: 'Tue' });
  assert.equal(dayOfDate({ day: 29, month: 2, year: 2000 }), 59);
  const w = await createWorld({});
  assert.equal(w.clockMinutes(), 19710); // Fri 14 Jan 2000, 16:30 = the life simulation's start minute
  w.setClock(19710 + 18 * 1440 + 60);
  assert.equal(w.state.time.month, 2);
  assert.equal(w.state.time.weekday, 'Tue');
});

test('every on-block life place has a door, park bench or gateway on the map', async () => {
  const w = await createWorld({});
  const life = createLife(structuredClone(scenario), 1);
  const places = Object.values(life.state.records).filter(r => r.type === 'place');
  const anchors = placeAnchors(w.layout, w.pedGraph, places);
  for (const p of places) assert.ok(anchors.has(p.id), 'no anchor for ' + p.id);
  assert.equal(anchors.get('place:cafe').kind, 'door');
  assert.equal(anchors.get('place:mission-space').kind, 'gateway');
  // the café is the named café lot from the buildings' signs
  const lot = findLot(w.layout, { lotKey: 'cafe' });
  assert.equal(namedLots(w.layout).get(lot.id), 'cafe');
  assert.equal(anchors.get('place:cafe').lot, lot.id);
  // homes and offices are on different lots
  const lots = new Set([...anchors.values()].filter(a => a.kind === 'door').map(a => a.lot));
  assert.equal(lots.size, [...anchors.values()].filter(a => a.kind === 'door').length);
  // zones and doors
  assert.equal(outdoorZone(w.layout, 0, 0), 'place:park');
  assert.equal(outdoorZone(w.layout, w.layout.spawn.x, w.layout.spawn.z), 'place:street');
  const c = anchors.get('place:cafe');
  assert.equal(doorsNear(anchors, c.x + 1, c.z + 1, 4)[0].place, 'place:cafe');
  // a walking route exists from the café to every other door
  for (const a of anchors.values()) assert.ok(route(w.pedGraph, c.node, a.node).length >= 1);
});

test('named bodies follow the life simulation: in at doors, out by the gateway, snapped after a skip', async () => {
  const w = await createWorld({});
  const life = createLife(structuredClone(scenario), 4, { snapshotEvery: 0 });
  const anchors = placeAnchors(w.layout, w.pedGraph, Object.values(life.state.records).filter(r => r.type === 'place'));
  const walkers = createWalkers(w.layout, w.pedGraph, anchors);
  let drawn = walkers.update(life, 0.016, true);
  assert.ok(!drawn.some(d => d.named === 'person:rosa'), 'Rosa is inside the café at 16:30');
  // Sunday late morning: Rosa sits in the park
  advance(life, (19710 - 990 + 2 * 1440 + 11 * 60) - life.state.t);
  drawn = walkers.update(life, 0.016, true);
  const rosa = drawn.find(d => d.named === 'person:rosa');
  assert.ok(rosa && rosa.pose === 'sit', 'Rosa on a bench on Sunday morning');
  // at half past twelve she walks home at walking pace, not in one jump
  advance(life, (19710 - 990 + 2 * 1440 + 12 * 60 + 25) - life.state.t);
  walkers.update(life, 0.016, true);
  advance(life, 10);
  walkers.update(life, 0.016, false);
  const b0 = { ...walkers.bodies.get('person:rosa') };
  walkers.update(life, 0.5, false);
  const b1 = walkers.bodies.get('person:rosa');
  const moved = Math.hypot(b1.x - b0.x, b1.z - b0.z);
  assert.ok(moved > 0.3 && moved < 1.5, 'walked ' + moved + ' m in half a second');
  assert.ok(drawn.length <= 10);
});

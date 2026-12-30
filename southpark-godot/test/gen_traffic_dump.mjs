// CARS builder: regenerates test/traffic_2000.json from the JS build (reference for the Godot traffic parity test).
//   node southpark-godot/test/gen_traffic_dump.mjs
import { writeFileSync } from 'node:fs';
import { createLayout } from '../../southpark/src/sim/layout.mjs';
import { makeRng } from '../../southpark/src/sim/rng.mjs';
import { signalPhase } from '../../southpark/src/sim/world.mjs';
import { createTraffic } from '../../southpark/src/sim/traffic.mjs';

const L = createLayout(2000);
const world = createTraffic(L, makeRng(2000 * 7 + 1).fork('traffic'));   // as world.mjs forks it
const tr = createTraffic(L, makeRng(11));
const state = { t: 0, time: { minutes: 990 }, player: { x: 1e4, z: 1e4 }, peds: [], signals: L.signals.map(() => ({ phase: 'all-red' })) };
const frames = [];
for (let i = 0; i < 20 * 60; i++) {
  state.t += 1 / 60;
  L.signals.forEach((s, j) => { state.signals[j].phase = signalPhase(state.t, s.offset).phase; });
  tr.step(1 / 60, { state });
  if (i % 60 === 59) frames.push(tr.cars.map(c => ({ ...c })));
}
const out = { parked: world.parked, cars0: world.cars, edges: tr.net.edges.length, junctions: tr.net.junctions.length, entries: tr.net.entries.length, frames };
writeFileSync(new URL('./traffic_2000.json', import.meta.url), JSON.stringify(out));
console.log('parked', world.parked.length, 'edges', out.edges, 'entries', out.entries);

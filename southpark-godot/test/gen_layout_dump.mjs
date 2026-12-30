// Regenerates test/layout_2000.json from the JS build (the reference for the Godot parity test).
//   node southpark-godot/test/gen_layout_dump.mjs
import { writeFileSync } from 'node:fs';
import * as LY from '../../southpark/src/sim/layout.mjs';
import { makeRng, hashString } from '../../southpark/src/sim/rng.mjs';
import { signalPhase } from '../../southpark/src/sim/world.mjs';

const L = LY.createLayout(2000);
// as the exact 32-bit integers behind next() (= u32 / 2^32): Godot's JSON parser does not round-trip every double
const seq = (r, n = 20) => Array.from({ length: n }, () => r.next() * 4294967296);
const r = makeRng(2000);
const rng = {
  makeRng2000: seq(makeRng(2000)),
  forkPeds: seq(makeRng(2000).fork('peds')),
  worldTraffic: seq(makeRng(2000 * 7 + 1).fork('traffic')),
  stringSeed: seq(makeRng('south park')),
  helpers: { range: r.range(-3, 7), int: r.int(2, 9), pick: r.pick(['a', 'b', 'c', 'd']), chance: r.chance(0.5),
    weighted: r.weighted({ x: 1, y: 2, z: 0.5 }), hash: hashString('traffic') },
};
const probes = [];
for (let x = -150; x <= 150; x += 2.7) for (let z = -105; z <= 105; z += 2.3)
  probes.push({ x, z, surface: L.surfaceAt(x, z), ground: L.groundHeight(x, z), dist: L.stadiumDist(x, z) });
const stadium = [];
for (const rr of [15, 21, 24, 28.65]) for (let t = -0.25; t < 1.25; t += 0.0371) stadium.push({ r: rr, t, p: L.stadiumPoint(rr, t), len: L.stadiumLength(rr) });
const signalPhases = [];
for (let t = 0; t < 200; t += 1.37) for (const s of L.signals) signalPhases.push({ t, offset: s.offset, ...signalPhase(t, s.offset) });
const out = {
  lots: L.lots, furniture: L.furniture, parking: L.parking, curbs: L.curbs, signals: L.signals, spawn: L.spawn, park: L.park, lanes: L.lanes,
  consts: { H: L.H, STREET: L.STREET, SP: L.SP, BLOCK: L.BLOCK, MARKINGS: L.MARKINGS, streets: L.streets, STREET_EXTENT: L.STREET_EXTENT, SIGNAL_CYCLE: LY.SIGNAL_CYCLE, seed: L.seed },
  rng, probes, stadium, signalPhases,
};
writeFileSync(new URL('./layout_2000.json', import.meta.url), JSON.stringify(out));
console.log('wrote layout_2000.json:', Object.keys(out).join(', '));

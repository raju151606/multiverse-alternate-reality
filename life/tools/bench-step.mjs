// Step cost of the life simulation (no view): two game days of 5-minute ticks from the slice's start, seed 7.
// Runs the scenario as shipped and, for comparison, the same scenario with every building interior removed
// (places lose their `site`), so the cost of the interior rules shows on its own. Best of three runs each.
// Usage: node life/tools/bench-step.mjs [--json]
import { readFileSync } from 'node:fs';
import { createWorld, advance } from '../src/world.mjs';

const scenario = JSON.parse(readFileSync(new URL('../scenarios/cafe-lease.json', import.meta.url), 'utf8'));
const strip = s => { const c = JSON.parse(JSON.stringify(s)); for (const p of c.places) { delete p.site; } return c; };
const TICKS = 2 * 288;

function run(data) {
  let best = Infinity, events = 0, worst = 0;
  for (let k = 0; k < 3; k++) {
    const w = createWorld(JSON.parse(JSON.stringify(data)), 7, { snapshotEvery: 0 });
    const t0 = performance.now();
    let slow = 0;
    for (let i = 0; i < TICKS; i++) { const a = performance.now(); advance(w, 5); slow = Math.max(slow, performance.now() - a); }
    const ms = performance.now() - t0;
    if (ms < best) { best = ms; worst = slow; events = w.log.length; }
  }
  return { ticks: TICKS, totalMs: +best.toFixed(1), msPerTick: +(best / TICKS).toFixed(3), worstTickMs: +worst.toFixed(2), events };
}

const out = { node: process.version, shipped: run(scenario), withoutInteriors: run(strip(scenario)), sites: scenario.places.filter(p => p.site).length };
if (process.argv.includes('--json')) console.log(JSON.stringify(out));
else console.log(out);

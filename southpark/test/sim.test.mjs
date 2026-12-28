import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorld, FIXED_DT } from '../src/sim/world.mjs';
import { readdirSync, readFileSync } from 'node:fs';

const run = async (seed, steps) => {
  const w = await createWorld({ seed });
  for (let i = 0; i < steps; i++) w.step(FIXED_DT, { moveX: Math.sin(i / 200), moveZ: Math.cos(i / 300), run: i % 500 < 200 });
  return w.state;
};
test('deterministic for same seed and inputs', async () => {
  assert.deepEqual(JSON.parse(JSON.stringify(await run(2000, 1200))), JSON.parse(JSON.stringify(await run(2000, 1200))));
});
test('player stays out of buildings', async () => {
  const w = await createWorld({});
  for (let i = 0; i < 3000; i++) {
    w.step(FIXED_DT, { moveX: 0, moveZ: -1, run: true });
  }
  const p = w.state.player;
  for (const l of w.layout.lots) if (l.arch !== 'parking') assert.ok(!(p.x > l.x0 + 0.01 && p.x < l.x1 - 0.01 && p.z > l.z0 + 0.01 && p.z < l.z1 - 0.01), 'inside lot ' + l.id);
});
test('clock advances', async () => {
  const w = await createWorld({});
  const m0 = w.state.time.minutes;
  for (let i = 0; i < 120; i++) w.step(FIXED_DT, {});
  assert.ok(Math.abs(w.state.time.minutes - m0 - 1) < 1e-6);
});
test('player walks and is blocked by a building wall', async () => {
  const w = await createWorld({});
  const p = w.state.player; const z0 = p.z;
  for (let i = 0; i < 600; i++) w.step(FIXED_DT, { moveX: 0, moveZ: -1 });   // walk north into the lots
  assert.ok(p.z < z0 - 0.5, 'moved');
  const front = Math.max(...w.layout.lots.filter(l => !l.context && l.arch !== 'parking' && l.x0 < p.x && l.x1 > p.x && l.z1 < 0 && l.z1 > -40).map(l => l.z1));
  assert.ok(p.z >= front + 0.2, `stopped at the wall (${p.z} vs ${front})`);
});
test('sim code never imports three.js or touches the DOM', () => {
  const dir = new URL('../src/sim/', import.meta.url);
  for (const f of readdirSync(dir)) {
    const src = readFileSync(new URL(f, dir), 'utf8');
    assert.ok(!/from ['"]three/.test(src), f + ' imports three');
    assert.ok(!/\b(window|document|performance\.now|Date\.now|Math\.random)\b/.test(src), f + ' uses DOM/wall clock/unseeded random');
  }
});

// ======================================================================================================
// traffic (CARS builder): cars stop at red; no two cars overlap; cars stay on lanes; yield to the player;
// deterministic; parked cars fill the curbs without overlapping; step cost.
// ======================================================================================================
import { createTraffic, KINDS } from '../src/sim/traffic.mjs';
import { createLayout, stadiumPoint } from '../src/sim/layout.mjs';
import { makeRng } from '../src/sim/rng.mjs';
import { signalPhase } from '../src/sim/world.mjs';

const carCorners = (c) => {
  const k = KINDS[c.kind], fx = Math.sin(c.heading), fz = Math.cos(c.heading), rx = fz, rz = -fx;
  return [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([a, b]) => [c.x + fx * k.L / 2 * a + rx * k.W / 2 * b, c.z + fz * k.L / 2 * a + rz * k.W / 2 * b]);
};
const separated = (A, B) => {
  for (const P of [A, B]) for (let i = 0; i < 4; i++) {
    const p = P[i], q = P[(i + 1) % 4], nx = q[1] - p[1], nz = p[0] - q[0];
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const v of A) { const d = v[0] * nx + v[1] * nz; a0 = Math.min(a0, d); a1 = Math.max(a1, d); }
    for (const v of B) { const d = v[0] * nx + v[1] * nz; b0 = Math.min(b0, d); b1 = Math.max(b1, d); }
    if (a1 < b0 || b1 < a0) return true;
  }
  return false;
};
/** A headless stand-in for world.mjs: only the state fields traffic reads. phaseFn(t, signal) → phase. */
function fakeWorld(layout, phaseFn, player = { x: 1e4, z: 1e4 }) {
  const state = { t: 0, time: { minutes: 990 }, player, peds: [], signals: layout.signals.map(s => ({ id: s.id, x: s.x, z: s.z, phase: 'all-red' })) };
  return { layout, state, tick(dt) { state.t += dt; state.signals.forEach((s, i) => { s.phase = phaseFn(state.t, layout.signals[i]); }); } };
}
const runTraffic = (seed, secs, phaseFn, player) => {
  const layout = createLayout(2000), tr = createTraffic(layout, makeRng(seed)), w = fakeWorld(layout, phaseFn, player);
  const frames = [];
  for (let i = 0; i < secs * 60; i++) { w.tick(FIXED_DT); tr.step(FIXED_DT, w); if (i % 15 === 0) frames.push(tr.cars.map(c => ({ ...c }))); }
  return { layout, tr, frames };
};

test('traffic: cars stop at red (ns held red) and queue at the stop bars', () => {
  const { layout, frames } = runTraffic(11, 90, () => 'ew-green');
  const bar = layout.STREET.halfWidth + layout.MARKINGS.signalBarFromBox; // the painted stop bar (roads.mjs)
  let violations = 0, queued = 0;
  for (let f = 1; f < frames.length; f++) for (const c of frames[f]) {
    const p = frames[f - 1][c.id];
    if (Math.hypot(p.x - c.x, p.z - c.z) > 5) continue; // respawned
    const fz = Math.cos(c.heading);
    if (Math.abs(fz) < 0.95) continue;                   // only cars driving along Z (2nd / 3rd)
    for (const s of layout.signals) {
      if (Math.abs(c.x - s.x) > layout.STREET.halfWidth) continue;
      const hl = KINDS[c.kind].L / 2, b = s.z - Math.sign(fz) * bar;
      const fr = c.z + fz * hl - b, pfr = p.z + Math.cos(p.heading) * hl - b;
      if (pfr * Math.sign(fz) < -0.3 && fr * Math.sign(fz) > 0.3) violations++;
      if (f === frames.length - 1 && c.speed < 0.1 && Math.abs(fr) < 30) queued++;
    }
  }
  assert.equal(violations, 0, 'cars crossed a red stop bar');
  assert.ok(queued >= 4, `cars queue at red (${queued})`);
});

test('traffic: no two cars overlap, moving or parked (real world, 120 s)', async () => {
  const w = await createWorld({ seed: 2000 });
  const pc = w.state.parked.map(carCorners);
  for (let i = 0; i < pc.length; i++) for (let j = i + 1; j < pc.length; j++) {
    const a = w.state.parked[i], b = w.state.parked[j];
    if (Math.hypot(a.x - b.x, a.z - b.z) < 7) assert.ok(separated(pc[i], pc[j]), `parked ${i}/${j} overlap`);
  }
  for (let i = 0; i < 120 * 60; i++) {
    w.step(FIXED_DT, {});
    if (i % 20) continue;
    const cs = w.state.cars, cc = cs.map(carCorners);
    for (let a = 0; a < cs.length; a++) {
      for (let b = a + 1; b < cs.length; b++) if (Math.hypot(cs[a].x - cs[b].x, cs[a].z - cs[b].z) < 7) assert.ok(separated(cc[a], cc[b]), `cars ${a}/${b} overlap at t=${i / 60}`);
      for (let p = 0; p < pc.length; p++) { const q = w.state.parked[p]; if (Math.hypot(cs[a].x - q.x, cs[a].z - q.z) < 6) assert.ok(separated(cc[a], pc[p]), `car ${a} hits parked ${p}`); }
    }
  }
});

test('traffic: cars stay on lanes (road surface, smooth headings, one-way respected)', () => {
  const { layout, frames } = runTraffic(5, 120, (t, s) => signalPhase(t, s.offset).phase);
  const { SP } = layout;
  for (let f = 0; f < frames.length; f++) for (const c of frames[f]) {
    const inStubMouth = Math.abs(c.z) < SP.stub.roadHalf; // surfaceAt calls the stub crossing of the outer sidewalk 'sidewalk'
    assert.ok(layout.surfaceAt(c.x, c.z) === 'road' || inStubMouth, `car ${c.id} off road at ${c.x.toFixed(1)},${c.z.toFixed(1)}`);
    for (const s of layout.streets) if (s.oneWay) {
      const lat = s.axis === 'z' ? c.x - s.at : c.z - s.at, dirAlong = s.axis === 'z' ? Math.cos(c.heading) : Math.sin(c.heading);
      if (Math.abs(lat) < layout.STREET.halfWidth && Math.abs(dirAlong) > 0.9) assert.ok(Math.sign(dirAlong) === s.flow, `car ${c.id} against one-way ${s.id}`);
    }
    if (f > 0) {
      const p = frames[f - 1][c.id];
      if (Math.hypot(p.x - c.x, p.z - c.z) < 5) { const dh = Math.abs(Math.atan2(Math.sin(c.heading - p.heading), Math.cos(c.heading - p.heading))); assert.ok(dh < 0.6, `car ${c.id} heading jump ${dh}`); }
    }
  }
});

test('traffic: cars brake for the player standing in a lane, never pass through', () => {
  const layout = createLayout(2000);
  const lane = layout.lanes.find(l => l.street === 'second' && l.dir === 1 && l.curbSide); // southbound curb lane
  const player = { x: lane.p0.x, z: 40 };
  const { frames } = runTraffic(3, 120, () => 'ns-green', player);
  let waiting = 0;
  for (const fr of frames) for (const c of fr) {
    const k = KINDS[c.kind], fx = Math.sin(c.heading), fz = Math.cos(c.heading);
    const dx = player.x - c.x, dz = player.z - c.z, along = dx * fx + dz * fz, lat = dx * fz - dz * fx;
    assert.ok(!(Math.abs(along) < k.L / 2 + 0.3 && Math.abs(lat) < k.W / 2 + 0.3), `car ${c.id} drove into the player`);
  }
  for (const c of frames[frames.length - 1]) if (Math.abs(c.x - player.x) < 1 && c.z < player.z && player.z - c.z < 8 && c.speed < 0.2) waiting++;
  assert.ok(waiting >= 1, 'a car waits behind the player');
});

test('traffic: a player standing in a lane stops the approaching car short of them; one beside a car\'s front holds it', () => {
  const layout = createLayout(2000);
  const lane = layout.lanes.find(l => l.street === 'second' && l.dir === 1 && l.curbSide);
  // 1. standing in the lane: the first car to reach the player stops 0.3–6 m short (front bumper to the player's body)
  const player = { x: lane.p0.x, z: 50 };
  const { frames } = runTraffic(5, 90, () => 'ns-green', player);
  let stopped = null;
  for (const fr of frames) for (const c of fr) {
    const k = KINDS[c.kind], fx = Math.sin(c.heading), fz = Math.cos(c.heading);
    const dx = player.x - c.x, dz = player.z - c.z, along = dx * fx + dz * fz, lat = dx * fz - dz * fx;
    assert.ok(!(Math.abs(along) < k.L / 2 + 0.32 && Math.abs(lat) < k.W / 2 + 0.32), `car ${c.id} reached the player`);
    if (!stopped && Math.abs(lat) < 0.5 && along > 0 && along < 12 && c.speed < 0.05) stopped = along - k.L / 2 - 0.32;
  }
  assert.ok(stopped !== null, 'a car stopped behind the player');
  assert.ok(stopped > 0.3 && stopped < 6, `stopped ${stopped.toFixed(2)} m short of the player`);
  // 2. stepping in beside the front half of a moving car (behind its bumper, where the look-ahead starts): it holds
  const far = { x: 1e4, z: 1e4 };
  const tr = createTraffic(layout, makeRng(5)), w = fakeWorld(layout, () => 'ns-green', far);
  let held = null, x0 = 0, z0 = 0;
  for (let i = 0; i < 90 * 60; i++) {
    w.tick(FIXED_DT); tr.step(FIXED_DT, w);
    if (held === null) {
      const c = tr.cars.find(c => Math.abs(c.x - lane.p0.x) < 0.3 && Math.abs(c.z) < 40 && c.speed > 4);
      if (!c) continue;
      const k = KINDS[c.kind], fx = Math.sin(c.heading), fz = Math.cos(c.heading), side = k.W / 2 + 0.4;
      far.x = c.x + fx * k.L / 4 - fz * side; far.z = c.z + fz * k.L / 4 + fx * side;   // street side of the car
      held = c.id;
      tr.step(FIXED_DT, w);
      x0 = tr.cars[held].x; z0 = tr.cars[held].z;
      for (let j = 0; j < 10 * 60; j++) { w.tick(FIXED_DT); tr.step(FIXED_DT, w); }
      break;
    }
  }
  assert.ok(held !== null, 'found a moving car in the lane');
  const moved = Math.hypot(tr.cars[held].x - x0, tr.cars[held].z - z0);
  assert.ok(moved < 0.3, `car ${held} moved ${moved.toFixed(2)} m with the player at its front wheel`);
});

test('traffic: deterministic for the same seed and inputs', () => {
  const ph = (t, s) => signalPhase(t, s.offset).phase;
  const a = runTraffic(42, 40, ph), b = runTraffic(42, 40, ph);
  assert.deepEqual(a.frames, b.frames);
  assert.deepEqual(a.tr.parked, b.tr.parked);
  const c = runTraffic(43, 5, ph);
  assert.notDeepEqual(a.frames[10], c.frames[10]);
});

test('traffic: parked cars fill the curbs with a period mix; state shape', async () => {
  const w = await createWorld({ seed: 2000 });
  const { parked, cars } = w.state;
  assert.ok(parked.length >= 0.45 * w.layout.parking.length, `parked ${parked.length}/${w.layout.parking.length}`);
  const kinds = new Set(parked.map(p => p.kind));
  for (const k of ['sedan', 'compact', 'pickup', 'van', 'boxy']) assert.ok(kinds.has(k), 'parked kind ' + k);
  assert.ok(cars.length >= 24 && cars.length <= 36, 'pool size');
  for (const c of cars) for (const f of ['id', 'x', 'z', 'heading', 'speed', 'kind', 'color', 'braking', 'signalLeft', 'signalRight', 'lights']) assert.ok(f in c, 'car field ' + f);
  assert.ok(cars.some(c => c.kind === 'cab'), 'a yellow cab drives');
});

test('traffic: step cost for the pool stays under budget', () => {
  const layout = createLayout(2000), tr = createTraffic(layout, makeRng(9)), w = fakeWorld(layout, (t, s) => signalPhase(t, s.offset).phase);
  w.state.peds = Array.from({ length: 120 }, (_, i) => ({ x: (i % 12) * 20 - 120, z: Math.floor(i / 12) * 18 - 90 }));
  for (let i = 0; i < 600; i++) { w.tick(FIXED_DT); tr.step(FIXED_DT, w); }
  const t0 = performance.now(), N = 1800;
  for (let i = 0; i < N; i++) { w.tick(FIXED_DT); tr.step(FIXED_DT, w); }
  const ms = (performance.now() - t0) / N;
  console.log(`# traffic step: ${ms.toFixed(3)} ms for ${tr.cars.length} cars + 120 peds`);
  assert.ok(ms < 1.0, `traffic step ${ms} ms`);
});

/** Step traffic one frame at a time; onFrame(tr, w, dbg) sees the sim internals after every step. */
function stepTraffic(seed, secs, phaseFn, peds, onFrame) {
  const layout = createLayout(2000), tr = createTraffic(layout, makeRng(seed)), w = fakeWorld(layout, phaseFn);
  if (peds) w.state.peds = peds;
  for (let i = 0; i < secs * 60; i++) { w.tick(FIXED_DT); tr.step(FIXED_DT, w); onFrame(tr, w, tr.debug()); }
  return { layout, tr };
}

test('traffic: cycled signals — no car crosses a red stop bar on either axis; yellow commits are honoured', () => {
  const layout = createLayout(2000);
  const phaseFn = (t, s) => signalPhase(t, s.offset).phase;
  const prev = [];
  const n = { ns: { green: 0, yellow: 0, red: 0 }, ew: { green: 0, yellow: 0, red: 0 } };
  let committedSeen = 0;
  stepTraffic(21, 300, phaseFn, null, (tr, w, dbg) => {
    dbg.forEach((d, i) => {
      const e = tr.net.edges[d.edge], p = prev[i];
      if (d.committed >= 0) committedSeen++;
      if (e.control === 'signal' && p && p.edge === d.edge) {
        const bar = e.barS + 0.2, f0 = p.s + d.hl, f1 = d.s + d.hl;     // front bumper vs the painted bar
        if (f0 < bar && f1 >= bar) {
          const sig = layout.signals[e.sig];
          const now = phaseFn(w.state.t, sig), before = phaseFn(w.state.t - 0.5, sig); // red for > 0.5 s counts
          const isGo = ph => ph === e.axis + '-green' || ph === e.axis + '-yellow';
          if (now === e.axis + '-green') n[e.axis].green++;
          else if (isGo(now) || isGo(before)) n[e.axis].yellow++;
          else n[e.axis].red++;
        }
      }
      prev[i] = d;
    });
  });
  console.log(`# signal bar crossings: ${JSON.stringify(n)}, committed frames ${committedSeen}`);
  for (const ax of ['ns', 'ew']) {
    assert.equal(n[ax].red, 0, `${ax}: ${n[ax].red} cars crossed a red stop bar`);
    assert.ok(n[ax].green >= 10, `${ax}: cars cross on green (${n[ax].green})`);
  }
  assert.ok(n.ns.yellow + n.ew.yellow >= 1, 'some cars cross on yellow (committed)');
  assert.ok(committedSeen > 0, 'the yellow-commit state is exercised');
});

test('traffic: stub stop signs — every car stops for stopWait before its bar, none runs it', () => {
  let stops = 0, runs = 0;
  const prev = [];
  stepTraffic(8, 300, (t, s) => signalPhase(t, s.offset).phase, null, (tr, w, dbg) => {
    dbg.forEach((d, i) => {
      const e = tr.net.edges[d.edge], p = prev[i];
      if (e.control === 'stop' && p && p.edge === d.edge) {
        const bar = e.barS + 0.2, f0 = p.s + d.hl, f1 = d.s + d.hl;
        if (f0 < bar && f1 >= bar) { if (p.stopT >= tr.stopWait - 1e-9) stops++; else runs++; }
      }
      prev[i] = d;
    });
  });
  console.log(`# stop signs: ${stops} stops, ${runs} runs`);
  assert.equal(runs, 0, `${runs} cars ran a stop sign`);
  assert.ok(stops >= 3, `cars stop at the stub stop signs (${stops})`);
});

test('traffic: pedestrians standing in lanes are never hit (after t > 1 s)', () => {
  const layout = createLayout(2000);
  const peds = [];
  for (const l of layout.lanes.filter(l => l.kind === 'line')) {
    const st = layout.streetById[l.street];
    const a = (peds.length % 2 ? -1 : 1) * 40;                       // mid-block, clear of junctions
    peds.push(st.axis === 'z' ? { x: l.p0.x, z: a } : { x: a, z: l.p0.z });
  }
  for (const l of layout.lanes.filter(l => l.kind === 'loop')) { const p = stadiumPoint(l.r, 0.1); peds.push({ x: p.x, z: p.z }); }
  let hits = 0, waiting = 0;
  stepTraffic(4, 120, (t, s) => signalPhase(t, s.offset).phase, peds, (tr, w) => {
    if (w.state.t <= 1) return;
    for (const c of tr.cars) {
      const k = KINDS[c.kind], fx = Math.sin(c.heading), fz = Math.cos(c.heading);
      for (const p of peds) {
        const dx = p.x - c.x, dz = p.z - c.z, along = dx * fx + dz * fz, lat = dx * fz - dz * fx;
        if (Math.abs(along) < k.L / 2 + 0.3 && Math.abs(lat) < k.W / 2 + 0.3) hits++;
        if (Math.abs(lat) < 1 && along > 0 && along < k.L / 2 + 4 && c.speed < 0.2) waiting++;
      }
    }
  });
  console.log(`# peds in lanes: ${peds.length} peds, ${hits} hits, ${waiting} car-frames waiting`);
  assert.equal(hits, 0, `cars overlapped a pedestrian ${hits} times`);
  assert.ok(waiting > 0, 'cars wait for pedestrians in their lane');
});

// ======================================================================================================
// pedestrians (PEOPLE builder): deterministic; never inside a lot or furniture after 120 s; never step onto a
// signalled crosswalk on red; never overlap a car; the crowd thins after dark; step cost.
// ======================================================================================================
import { PED, crowdFraction, createPedestrians } from '../src/sim/pedestrians.mjs';

const pedRun = async (seed, steps, check) => {
  const w = await createWorld({ seed });
  for (let i = 0; i < steps; i++) { w.step(FIXED_DT, {}); check?.(w, i); }
  return w;
};
const carHit = (c, p, r) => {
  const k = KINDS[c.kind], fx = Math.sin(c.heading), fz = Math.cos(c.heading), dx = p.x - c.x, dz = p.z - c.z;
  return Math.abs(dx * fz - dz * fx) < k.W / 2 + r && Math.abs(dx * fx + dz * fz) < k.L / 2 + r;
};
test('peds: same seed gives the same crowd', async () => {
  const a = (await pedRun(7, 1500)).state.peds, b = (await pedRun(7, 1500)).state.peds;
  assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)));
  assert.ok(a.filter(p => p.active).length >= 80, 'about 80–150 peds at 16:30');
});
test('peds: 120 s without entering lots or furniture, crossing on red or touching a car', async () => {
  const prevRoad = new Map();
  let crossings = 0, carOverlaps = 0;
  const w = await pedRun(2000, 7200, (w) => {
    const L = w.layout;
    for (const p of w.state.peds) {
      if (!p.active) continue;
      for (const c of w.state.cars) if (carHit(c, p, 0.1)) carOverlaps++;
      // stepping off the curb into a signalled junction's crosswalk: the matching green must be on
      const road = L.surfaceAt(p.x, p.z) === 'road';
      const was = prevRoad.get(p.id); prevRoad.set(p.id, road);
      if (!road || was !== false) continue;
      const si = L.signals.findIndex(s => Math.abs(p.x - s.x) < 14 && Math.abs(p.z - s.z) < 14);
      if (si < 0) continue;
      const s = L.signals[si], acrossZStreet = Math.abs(p.z - s.z) > 9; // on the crosswalk across the street along Z (2nd/3rd)
      assert.equal(w.state.signals[si].phase, acrossZStreet ? 'ew-green' : 'ns-green', `ped ${p.id} stepped onto the crosswalk at ${s.id} on ${w.state.signals[si].phase}`);
      crossings++;
    }
  });
  assert.equal(carOverlaps, 0, 'ped–car overlaps');
  assert.ok(crossings > 5, 'peds use the crosswalks: ' + crossings);
  const fr = { streetlight: 0.2, parklamp: 0.15, hydrant: 0.25, streettree: 0.35, trashcan: 0.35, mailbox: 0.35, payphone: 0.4, newsbox: 0.3, stopsign: 0.08 };
  for (const p of w.state.peds) {
    if (!p.active) continue;
    for (const l of w.layout.lots) if (l.arch !== 'parking') assert.ok(!(p.x > l.x0 + 0.01 && p.x < l.x1 - 0.01 && p.z > l.z0 + 0.01 && p.z < l.z1 - 0.01), `ped ${p.id} inside lot ${l.id}`);
    for (const f of w.layout.furniture) if (fr[f.kind]) assert.ok(Math.hypot(p.x - f.x, p.z - f.z) > fr[f.kind], `ped ${p.id} inside ${f.kind}`);
    for (const t of w.layout.park.trees) assert.ok(Math.hypot(p.x - t.x, p.z - t.z) > 0.45, `ped ${p.id} inside a tree`);
    for (const c of w.state.parked) assert.ok(!carHit(c, p, 0), `ped ${p.id} inside a parked car`);
  }
});
test('peds: crowd thins after dark', async () => {
  assert.ok(crowdFraction(16.5 * 60) === 1 && crowdFraction(20 * 60) < 0.5 && crowdFraction(23.5 * 60) < 0.2);
  const w = await createWorld({ startMinutes: 19 * 60 + 30, timeScale: 120 }); // 2 game minutes per real second
  for (let i = 0; i < 60 * 90; i++) w.step(FIXED_DT, {});
  const n = w.state.peds.filter(p => p.active).length;
  assert.ok(n < PED.count * 0.6, 'active after dark: ' + n);
});
test('peds: step cost', async () => {
  const w = await createWorld({});
  const ped = createPedestrians(w.layout, makeRng(5));
  const st = { ...w.state, peds: ped.peds };
  const fake = { ...w, state: st };
  for (let i = 0; i < 300; i++) { w.step(FIXED_DT, {}); ped.step(FIXED_DT, fake); }
  const t0 = performance.now();
  for (let i = 0; i < 1200; i++) ped.step(FIXED_DT, fake);
  const ms = (performance.now() - t0) / 1200;
  assert.ok(ms < 0.5, `pedestrian step ${ms.toFixed(3)} ms`);
  console.log(`# pedestrian step: ${ms.toFixed(3)} ms for ${ped.activeCount} peds`);
});
test('peds: no ped–car deadlock — over 600 s no ped waits > 90 s, no car stays stopped > 90 s, no moving car overlaps a ped (0.28 m), pool never stalls (2 seeds)', async () => {
  for (const seed of [2000, 77]) {
    const w = await createWorld({ seed });
    const waitT = new Float64Array(w.state.peds.length), look = new Float64Array(w.state.peds.length);
    let maxWait = 0, stalledRun = 0, maxStalled = 0, maxCarStop = 0, maxSink = 0;
    const carStop = new Map();
    const bus = w.layout.furniture.find(f => f.kind === 'busstop');
    for (let i = 0; i < 600 * 60; i++) {
      w.step(FIXED_DT, {});
      w.state.peds.forEach((p, k) => {
        if (look[k] !== p.look) { look[k] = p.look; waitT[k] = 0; }
        const atBus = Math.hypot(p.x - bus.x, p.z - bus.z) < 5; // waiting for the bus is not a crossing wait
        waitT[k] = p.active && p.pose === 'wait' && !atBus ? waitT[k] + FIXED_DT : 0; if (waitT[k] > maxWait) maxWait = waitT[k];
      });
      const cars = w.state.cars, stopped = cars.filter(c => c.speed < 0.05).length;
      for (const c of cars) { const t = c.speed < 0.05 ? (carStop.get(c.id) || 0) + FIXED_DT : 0; carStop.set(c.id, t); if (t > maxCarStop) maxCarStop = t; }
      for (const p of w.state.peds) if (p.active) for (const c of cars) if (c.speed > 0.3 && carHit(c, p, PED.radius - 0.02)) maxSink = 1;
      stalledRun = cars.length && stopped === cars.length ? stalledRun + FIXED_DT : 0; maxStalled = Math.max(maxStalled, stalledRun);
    }
    assert.ok(maxWait <= 90, `seed ${seed}: a ped waited ${maxWait.toFixed(0)} s`);
    assert.ok(maxCarStop <= 90, `seed ${seed}: a car stayed stopped ${maxCarStop.toFixed(0)} s`);
    assert.equal(maxSink, 0, `seed ${seed}: a moving car overlapped a ped (radius ${PED.radius} m)`);
    assert.ok(maxStalled < 20, `seed ${seed}: every car stopped for ${maxStalled.toFixed(0)} s`);
  }
});

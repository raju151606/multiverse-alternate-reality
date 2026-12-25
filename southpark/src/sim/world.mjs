// The world simulation. Deterministic, headless, no three.js / DOM. See RULEBOOK.md §5.
import { makeRng } from './rng.mjs';
import { createLayout, SIGNAL_CYCLE } from './layout.mjs';
import { createColliders } from './collide.mjs';
import { createTraffic } from './traffic.mjs';
import { createPedestrians } from './pedestrians.mjs';

export const FIXED_DT = 1 / 60;
const WEEKDAYS = ['Sat', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri']; // Jan 1 2000 was a Saturday
const CYCLE_LEN = SIGNAL_CYCLE.reduce((a, [, s]) => a + s, 0);

export function signalPhase(t, offset) {
  let s = ((t + offset) % CYCLE_LEN + CYCLE_LEN) % CYCLE_LEN;
  for (const [ph, d] of SIGNAL_CYCLE) { if (s < d) return { phase: ph, remaining: d - s }; s -= d; }
  return { phase: 'all-red', remaining: 0 };
}

/**
 * opts: { seed, startMinutes, timeScale } — timeScale = game seconds per real second (default 30: 1 game min = 2 s).
 */
export function createWorld(opts = {}) {
  const seed = opts.seed ?? 2000;
  const layout = createLayout(seed);
  const rng = makeRng(seed * 7 + 1);
  const colliders = createColliders();
  for (const l of layout.lots) if (l.arch !== 'parking') colliders.addBox(l.x0, l.z0, l.x1, l.z1, 'lot:' + l.id);
  const R = { streetlight: 0.2, parklamp: 0.15, hydrant: 0.25, streettree: 0.35, trashcan: 0.35, mailbox: 0.35, payphone: 0.4, newsbox: 0.3, busstop: 0.6, stopsign: 0.08, meter: 0.08 };
  for (const f of layout.furniture) if (R[f.kind]) colliders.addCircle(f.x, f.z, R[f.kind], f.kind);
  for (const t of layout.park.trees) colliders.addCircle(t.x, t.z, 0.45, 'tree');

  const traffic = createTraffic(layout, rng.fork('traffic'));
  traffic.colliders?.(colliders);
  const pedsSim = createPedestrians(layout, rng.fork('peds'));

  const startMin = opts.startMinutes ?? 16 * 60 + 30;
  const state = {
    t: 0,                         // sim seconds since start (real-time seconds, not game time)
    time: { day: 14, month: 1, year: 2000, minutes: startMin, weekday: WEEKDAYS[(14 - 1) % 7] },
    timeScale: opts.timeScale ?? 30,
    player: { x: layout.spawn.x, z: layout.spawn.z, y: layout.groundHeight(layout.spawn.x, layout.spawn.z), heading: layout.spawn.heading, speed: 0, moving: false, running: false, radius: 0.32 },
    cars: traffic.cars,
    parked: traffic.parked,
    signals: layout.signals.map(s => ({ id: s.id, x: s.x, z: s.z, phase: 'ns-green', remaining: 0 })),
    peds: pedsSim.peds,
  };
  const world = { layout, colliders, state, rng };

  function stepPlayer(dt, input) {
    const p = state.player;
    let dx = input?.moveX ?? 0, dz = input?.moveZ ?? 0;
    const len = Math.hypot(dx, dz);
    const running = !!input?.run;
    const target = len > 0.01 ? (running ? 4.6 : 1.55) * Math.min(1, len) : 0;
    if (len > 0.01) { dx /= len; dz /= len; }
    // accelerate toward target speed, turn smoothly toward input direction
    p.speed += (target - p.speed) * Math.min(1, dt * (target > p.speed ? 6 : 10));
    if (len > 0.01) {
      const want = Math.atan2(dx, dz);
      let d = want - p.heading; d = Math.atan2(Math.sin(d), Math.cos(d));
      p.heading += d * Math.min(1, dt * 12);
    }
    const vx = Math.sin(p.heading) * p.speed, vz = Math.cos(p.heading) * p.speed;
    let nx = p.x + vx * dt, nz = p.z + vz * dt;
    let r = colliders.resolve(nx, nz, p.radius);
    nx = r.x; nz = r.z;
    // moving cars push the player aside (cars should also brake for the player — traffic.mjs)
    for (const c of state.cars) {
      const ddx = nx - c.x, ddz = nz - c.z, d = Math.hypot(ddx, ddz);
      if (d < 1.6 && d > 1e-4) { nx = c.x + ddx / d * 1.6; nz = c.z + ddz / d * 1.6; }
    }
    p.x = nx; p.z = nz;
    const gy = layout.groundHeight(p.x, p.z);
    p.y += (gy - p.y) * Math.min(1, dt * 20); // step up/down curbs smoothly
    p.moving = p.speed > 0.15; p.running = running && p.moving;
  }

  world.step = function step(dt, input = {}) {
    state.t += dt;
    state.time.minutes += dt * state.timeScale * (input.fastTime ? 20 : 1) / 60;
    if (state.time.minutes >= 1440) { state.time.minutes -= 1440; state.time.day += 1; state.time.weekday = WEEKDAYS[(state.time.day - 1) % 7]; }
    layout.signals.forEach((s, i) => { const r = signalPhase(state.t, s.offset); state.signals[i].phase = r.phase; state.signals[i].remaining = r.remaining; });
    stepPlayer(dt, input);
    traffic.step(dt, world);
    pedsSim.step(dt, world);
  };
  return world;
}

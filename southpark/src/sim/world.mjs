// The world simulation. Deterministic, headless, no three.js / DOM. See RULEBOOK.md §5.
import { makeRng } from './rng.mjs';
import { createLayout, SIGNAL_CYCLE, STREET } from './layout.mjs';
import RAPIER from '@dimforge/rapier3d-compat';
import { createColliders } from './collide.mjs';
import { createTraffic, KINDS } from './traffic.mjs';
import { createPedestrians } from './pedestrians.mjs';

export const FIXED_DT = 1 / 60;
const WEEKDAYS = ['Sat', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri']; // Jan 1 2000 was a Saturday
const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]; // 2000 is a leap year

/** Calendar date for a whole day count since 1 Jan 2000 (day 0). */
export function dateOfDay(d) {
  let m = 0, left = d, year = 2000;
  while (left >= MONTH_DAYS[m]) { left -= MONTH_DAYS[m]; m++; if (m === 12) { m = 0; year++; } }
  return { day: left + 1, month: m + 1, year, weekday: WEEKDAYS[((d % 7) + 7) % 7] };
}
/** Whole days since 1 Jan 2000 for a calendar date in the clock. */
export function dayOfDate(t) {
  let d = t.day - 1;
  for (let m = 0; m < (t.month ?? 1) - 1; m++) d += MONTH_DAYS[m];
  return d + ((t.year ?? 2000) - 2000) * 366;
}
const CYCLE_LEN = SIGNAL_CYCLE.reduce((a, [, s]) => a + s, 0);

export function signalPhase(t, offset) {
  let s = ((t + offset) % CYCLE_LEN + CYCLE_LEN) % CYCLE_LEN;
  for (const [ph, d] of SIGNAL_CYCLE) { if (s < d) return { phase: ph, remaining: d - s }; s -= d; }
  return { phase: 'all-red', remaining: 0 };
}

let rapierReady = null;
export function initPhysics() { return (rapierReady ||= RAPIER.init()); }

/**
 * Async: physics (Rapier, WebAssembly) must initialise first.
 * opts: { seed, startMinutes, timeScale } — timeScale = game seconds per real second (default 30: 1 game min = 2 s).
 */
export async function createWorld(opts = {}) {
  await initPhysics();
  const seed = opts.seed ?? 2000;
  const layout = createLayout(seed);
  const rng = makeRng(seed * 7 + 1);
  // Physics: Rapier world with simple invisible shapes (boxes for buildings, cylinders for poles/trees).
  const phys = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  phys.timestep = FIXED_DT;
  const ground = phys.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  phys.createCollider(RAPIER.ColliderDesc.cuboid(600, 0.5, 600).setTranslation(0, -0.5, 0), ground);
  // curbs/sidewalks are handled as smooth height in groundHeight(); the controller uses autostep for them.
  const BOUND = { x: 125 + STREET.propertyOffset, z: 84 + STREET.propertyOffset }; // far property lines of the outer streets
  const grid = createColliders(); // cheap 2D mirror for sim-internal queries (traffic, peds)
  const solidOf = new Map(); let lastLot = null; // lot and stoop colliders, so a building whose inside is drawn can open up
  const colliders = {
    get count() { return grid.count; },
    addBox(x0, z0, x1, z1, tag, height = 20) {
      const c = phys.createCollider(RAPIER.ColliderDesc.cuboid((x1 - x0) / 2, height / 2, (z1 - z0) / 2).setTranslation((x0 + x1) / 2, height / 2, (z0 + z1) / 2), ground);
      if (tag && (tag.startsWith('lot:') || tag === 'stoop')) solidOf.set(tag === 'stoop' ? 'stoop:' + lastLot : tag, c);
      return grid.addBox(x0, z0, x1, z1, tag);
    },
    addCircle(x, z, r, tag, height = 3) {
      phys.createCollider(RAPIER.ColliderDesc.cylinder(height / 2, r).setTranslation(x, height / 2, z), ground);
      return grid.addCircle(x, z, r, tag);
    },
    /** Oriented box (e.g. a parked car). heading per RULEBOOK §10. */
    addOrientedBox(x, z, halfW, halfL, heading, height, tag) {
      const q = { x: 0, y: Math.sin(heading / 2), z: 0, w: Math.cos(heading / 2) };
      phys.createCollider(RAPIER.ColliderDesc.cuboid(halfW, height / 2, halfL).setTranslation(x, height / 2, z).setRotation(q), ground);
      // grid: a row of circles along the length, so the long sides are covered too
      const n = Math.max(1, Math.ceil(halfL / halfW)), sx = Math.sin(heading), cz = Math.cos(heading);
      let last;
      for (let i = 0; i < n; i++) {
        const o = n === 1 ? 0 : -halfL + halfW + (i * (2 * halfL - 2 * halfW)) / (n - 1);
        last = grid.addCircle(x + sx * o, z + cz * o, halfW, tag);
      }
      return last;
    },
    resolve: (x, z, r) => grid.resolve(x, z, r),
  };
  for (const l of layout.lots) if (l.arch !== 'parking') colliders.addBox(l.x0, l.z0, l.x1, l.z1, 'lot:' + l.id);
  const R = { streetlight: 0.2, parklamp: 0.15, hydrant: 0.25, streettree: 0.35, trashcan: 0.35, mailbox: 0.35, payphone: 0.4, newsbox: 0.3, busstop: 0.6, stopsign: 0.08, meter: 0.08 };
  // poles and trees stand 7 m tall so the camera ray meets them too (the camera rides at ~3 m)
  for (const f of layout.furniture) if (R[f.kind]) colliders.addCircle(f.x, f.z, R[f.kind], f.kind, 7);
  for (const t of layout.park.trees) colliders.addCircle(t.x, t.z, 0.45, 'tree', 7);
  // Victorian stoops stand 0.58 m out past the property line, 1.56 m wide, centred on lot.entry (buildings draws them there)
  for (const l of layout.lots) if (l.arch === 'victorian' && l.entry) {
    const out = 0.58, hw = 0.78, e = l.entry; lastLot = l.id;
    if (l.front === '+z') colliders.addBox(e.x - hw, e.z, e.x + hw, e.z + out, 'stoop', 1.5);
    else if (l.front === '-z') colliders.addBox(e.x - hw, e.z - out, e.x + hw, e.z, 'stoop', 1.5);
    else if (l.front === '+x') colliders.addBox(e.x, e.z - hw, e.x + out, e.z + hw, 'stoop', 1.5);
    else colliders.addBox(e.x - out, e.z - hw, e.x, e.z + hw, 'stoop', 1.5);
  }
  // park benches: 1.8 m × 0.6 m seat, knee high (the player could walk through them)
  for (const b of layout.park.benches) colliders.addOrientedBox(b.x, b.z, 0.3, 0.9, (b.heading ?? 0) + Math.PI / 2, 0.9, 'bench');

  const traffic = createTraffic(layout, rng.fork('traffic'));
  traffic.colliders?.(colliders);
  const pedsSim = createPedestrians(layout, rng.fork('peds'), { minutes: opts.startMinutes ?? 16 * 60 + 30 });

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
  const world = { layout, colliders, state, rng, physics: phys, RAPIER };
  // Player: kinematic capsule driven by Rapier's character controller.
  const P = state.player;
  const pBody = phys.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(P.x, P.y + 0.9, P.z));
  const pCol = phys.createCollider(RAPIER.ColliderDesc.capsule(0.58, P.radius), pBody);
  const controller = phys.createCharacterController(0.02);
  controller.enableAutostep(0.3, 0.2, true);
  controller.enableSnapToGround(0.3);
  controller.setApplyImpulsesToDynamicBodies(true);
  // Moving cars: kinematic bodies the traffic sim positions each step (pool grows as needed).
  const carBodies = [], carCols = [], carKinds = [];
  function syncCars() {
    for (let i = 0; i < state.cars.length; i++) {
      let b = carBodies[i];
      if (!b) { b = phys.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased()); carBodies[i] = b; }
      const c = state.cars[i];
      if (carKinds[i] !== c.kind) { // pooled car respawned as another kind: resize its collider to that kind
        if (carCols[i]) phys.removeCollider(carCols[i], false);
        const k = KINDS[c.kind] ?? KINDS.sedan;
        carCols[i] = phys.createCollider(RAPIER.ColliderDesc.cuboid(k.W / 2, k.H / 2, k.L / 2).setTranslation(0, k.H / 2, 0), b);
        carKinds[i] = c.kind;
      }
      b.setNextKinematicTranslation({ x: c.x, y: 0, z: c.z });
      b.setNextKinematicRotation({ x: 0, y: Math.sin(c.heading / 2), z: 0, w: Math.cos(c.heading / 2) });
    }
    for (let i = state.cars.length; i < carBodies.length; i++) carBodies[i].setNextKinematicTranslation({ x: 0, y: -50, z: 0 });
  }
  /** Ray cast against static + dynamic shapes. Returns hit distance or null. Indoor furniture and rails don't stop it. */
  const camSkip = new Set();
  const notSkipped = c => !camSkip.has(c.handle);
  world.raycast = (ox, oy, oz, dx, dy, dz, max) => {
    const hit = phys.castRay(new RAPIER.Ray({ x: ox, y: oy, z: oz }, { x: dx, y: dy, z: dz }), max, true, undefined, undefined, pCol, undefined, camSkip.size ? notSkipped : undefined);
    return hit ? hit.timeOfImpact : null;
  };

  // ---- interiors (game layer): a building whose inside is drawn swaps its solid lot box for its own walls,
  // floors and stairs. The view-side game code supplies boxes and a standing height; the street sim is unchanged.
  /** Make a lot's box (and its stoop) solid again, or not. */
  world.setLotSolid = (lotId, on) => { for (const k of ['lot:' + lotId, 'stoop:' + lotId]) solidOf.get(k)?.setEnabled(on); };
  /** Add world AABBs { x0, x1, y0, y1, z0, z1, kind } as fixed colliders; returns a handle list for removeBoxes. */
  world.addBoxes = (boxes) => boxes.map(b => {
    const c = phys.createCollider(RAPIER.ColliderDesc.cuboid(Math.max(0.01, (b.x1 - b.x0) / 2), Math.max(0.01, (b.y1 - b.y0) / 2), Math.max(0.01, (b.z1 - b.z0) / 2)).setTranslation((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, (b.z0 + b.z1) / 2), ground);
    if (b.kind === 'fixture' || b.kind === 'rail') camSkip.add(c.handle);
    return c;
  });
  world.removeBoxes = (cols) => { for (const c of cols) { camSkip.delete(c.handle); phys.removeCollider(c, false); } };
  /** A standing-height override: fn(x, z, y) → metres, or null where the street's own ground applies. */
  let groundOver = null;
  world.setGroundOverride = fn => { groundOver = fn; };
  const groundAt = (x, z, y) => (groundOver && groundOver(x, z, y)) ?? layout.groundHeight(x, z);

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
    // desired motion incl. following the ground height (curbs, lawn) and a little gravity
    const gy = groundAt(p.x + vx * dt, p.z + vz * dt, p.y);
    const dy = (gy - p.y) * Math.min(1, dt * 20) - 0.002;
    controller.computeColliderMovement(pCol, { x: vx * dt, y: dy, z: vz * dt });
    const m = controller.computedMovement();
    const t = pBody.translation();
    // play area: the block and its four outer streets, out to the far property lines (beyond is context only)
    let nx = Math.max(-BOUND.x, Math.min(BOUND.x, t.x + m.x)), nz = Math.max(-BOUND.z, Math.min(BOUND.z, t.z + m.z));
    // inside a drawn building across the outer street (a context building the story uses) the bound gives way
    if ((nx !== t.x + m.x || nz !== t.z + m.z) && groundOver && groundOver(t.x + m.x, t.z + m.z, p.y) !== null) { nx = t.x + m.x; nz = t.z + m.z; }
    const ny = Math.max(gy, t.y - 0.9 + m.y);
    pBody.setNextKinematicTranslation({ x: nx, y: ny + 0.9, z: nz });
    p.x = nx; p.z = nz; p.y = ny;
    p.moving = p.speed > 0.15; p.running = running && p.moving;
  }

  /** Put the player somewhere (quality reload keeps the player's place). */
  world.placePlayer = function (x, z, heading, y) {
    const p = state.player;
    p.x = Math.max(-BOUND.x, Math.min(BOUND.x, x)); p.z = Math.max(-BOUND.z, Math.min(BOUND.z, z));
    if ((p.x !== x || p.z !== z) && groundOver && groundOver(x, z, y ?? p.y) !== null) { p.x = x; p.z = z; }
    p.y = groundAt(p.x, p.z, y ?? p.y); if (heading !== undefined) p.heading = heading;
    pBody.setTranslation({ x: p.x, y: p.y + 0.9, z: p.z }, true); pBody.setNextKinematicTranslation({ x: p.x, y: p.y + 0.9, z: p.z });
  };

  /** Game minutes since 1 Jan 2000 00:00 (the life simulation's clock), as a float. */
  world.clockMinutes = () => dayOfDate(state.time) * 1440 + state.time.minutes;
  /** Jump the clock (a time skip): the street catches up by itself (crowd size and lights follow the clock). */
  world.setClock = function (abs) {
    const d = Math.floor(abs / 1440);
    Object.assign(state.time, dateOfDay(d), { minutes: abs - d * 1440 });
  };
  world.pedGraph = pedsSim.graph;

  world.step = function step(dt, input = {}) {
    state.t += dt;
    state.time.minutes += dt * state.timeScale * (input.fastTime ? 20 : 1) / 60;
    if (state.time.minutes >= 1440) { state.time.minutes -= 1440; Object.assign(state.time, dateOfDay(dayOfDate(state.time) + 1)); }
    layout.signals.forEach((s, i) => { const r = signalPhase(state.t, s.offset); state.signals[i].phase = r.phase; state.signals[i].remaining = r.remaining; });
    stepPlayer(dt, input);
    traffic.step(dt, world);
    pedsSim.step(dt, world);
    syncCars();
    phys.step();
  };
  return world;
}

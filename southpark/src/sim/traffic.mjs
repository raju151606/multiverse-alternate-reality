// CARS builder owns this file. Placeholder: fills parking slots, no moving cars yet.
export function createTraffic(layout, rng) {
  const parked = layout.parking.filter(() => rng.chance(0.7)).map((s, i) => ({
    id: i, x: s.x, z: s.z, heading: s.heading, kind: 'sedan', color: 0,
  }));
  return {
    parked,
    cars: [],
    colliders(add) { for (const p of parked) add.addOrientedBox(p.x, p.z, 0.9, 2.35, p.heading, 1.4, 'parked'); },
    step(dt, world) {},
  };
}

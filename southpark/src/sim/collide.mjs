// Static colliders for the sim: axis-aligned boxes (buildings) and circles (poles, trees).
// A simple uniform grid keeps queries cheap.
const CELL = 16;
export function createColliders() {
  const grid = new Map();
  const key = (i, j) => i * 100003 + j;
  const insert = (c, x0, z0, x1, z1) => {
    for (let i = Math.floor(x0 / CELL); i <= Math.floor(x1 / CELL); i++)
      for (let j = Math.floor(z0 / CELL); j <= Math.floor(z1 / CELL); j++) {
        const k = key(i, j); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(c);
      }
  };
  const api = {
    count: 0,
    addBox(x0, z0, x1, z1, tag) { const c = { type: 'box', x0, z0, x1, z1, tag }; insert(c, x0, z0, x1, z1); api.count++; return c; },
    addCircle(x, z, r, tag) { const c = { type: 'circle', x, z, r, tag }; insert(c, x - r, z - r, x + r, z + r); api.count++; return c; },
    /** Push a circle (x,z,r) out of all static colliders. Returns {x,z,hit}. */
    resolve(x, z, r) {
      let hit = false;
      for (let iter = 0; iter < 3; iter++) {
        const seen = new Set(); let moved = false;
        for (let i = Math.floor((x - r) / CELL); i <= Math.floor((x + r) / CELL); i++)
          for (let j = Math.floor((z - r) / CELL); j <= Math.floor((z + r) / CELL); j++) {
            for (const c of grid.get(key(i, j)) || []) {
              if (seen.has(c)) continue; seen.add(c);
              if (c.type === 'box') {
                const px = Math.max(c.x0, Math.min(x, c.x1)), pz = Math.max(c.z0, Math.min(z, c.z1));
                let dx = x - px, dz = z - pz, d = Math.hypot(dx, dz);
                if (d < r) {
                  if (d < 1e-6) { // centre inside box: push out the nearest face
                    const opts = [[c.x0 - r - x, 0], [c.x1 + r - x, 0], [0, c.z0 - r - z], [0, c.z1 + r - z]];
                    opts.sort((a, b) => Math.abs(a[0] + a[1]) - Math.abs(b[0] + b[1]));
                    x += opts[0][0]; z += opts[0][1];
                  } else { x = px + dx / d * r; z = pz + dz / d * r; }
                  hit = moved = true;
                }
              } else {
                const dx = x - c.x, dz = z - c.z, d = Math.hypot(dx, dz), m = r + c.r;
                if (d < m && d > 1e-6) { x = c.x + dx / d * m; z = c.z + dz / d * m; hit = moved = true; }
              }
            }
          }
        if (!moved) break;
      }
      return { x, z, hit };
    },
  };
  return api;
}

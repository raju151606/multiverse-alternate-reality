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

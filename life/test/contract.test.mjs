import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runContract } from '../src/contract.mjs';
import { readJSON } from './helpers.mjs';

// life/test/contract/*.json are shared contracts: every engine that hosts the core must reproduce them.
test('contract replay m0-replay reproduces the expected hash and event count', () => {
  const contract = readJSON('./contract/m0-replay.json');
  const initial = readJSON(new URL(contract.initial, new URL('./contract/', import.meta.url)).href);
  const got = runContract(contract, initial);
  assert.deepEqual(got, contract.expected);
});

test('the contract exercises the whole M0 pipeline', async () => {
  const { createWorld, applyInput } = await import('../src/world.mjs');
  const contract = readJSON('./contract/m0-replay.json');
  const w = createWorld(readJSON('../fixtures/m0-tiny.json'), contract.seed);
  for (const i of contract.inputs) applyInput(w, i);
  const types = new Set(w.log.map(e => e.type));
  for (const t of ['action', 'refusal', 'advance', 'report', 'history']) assert.ok(types.has(t), t);
  const verbs = new Set(w.log.filter(e => e.type === 'action').map(e => e.verb));
  for (const v of ['wait', 'move', 'pay', 'talk', 'take']) assert.ok(verbs.has(v), v);
  assert.ok(Object.values(w.state.records).some(r => r.type === 'memory' && r.kind === 'saw-theft'));
});

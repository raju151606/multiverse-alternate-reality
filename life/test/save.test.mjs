import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hash, applyInput } from '../src/world.mjs';
import { save, load, replay, branch } from '../src/save.mjs';
import { run, fixture, SCRIPT, SEED, INES, TEODOR } from './helpers.mjs';

const roundTrip = w => JSON.parse(JSON.stringify(save(w)));
const half = Math.floor(SCRIPT.length / 2);

test('save, load and continue equals an uninterrupted run', () => {
  const whole = run(SCRIPT);
  const first = run(SCRIPT.slice(0, half), SEED, fixture(), { snapshotEvery: 3 });
  assert.ok(first.snapshots.length > 0, 'periodic snapshots were taken');
  const loaded = load(roundTrip(first));
  assert.equal(hash(loaded), hash(first));
  for (const i of SCRIPT.slice(half)) applyInput(loaded, structuredClone(i));
  assert.equal(hash(loaded), hash(whole));
});

test('loading from a snapshot and loading by full replay agree', () => {
  const w = run(SCRIPT, SEED, fixture(), { snapshotEvery: 4 });
  const data = roundTrip(w);
  assert.equal(hash(load(data)), hash(w));
  assert.equal(hash(load(data, { useSnapshots: false })), hash(w));
});

test('replay of the logged inputs gives the same world', () => {
  const w = run(SCRIPT);
  const inputs = w.log.filter(e => e.input).map(e => e.input);
  assert.equal(hash(replay(w.initial, w.seed, inputs)), hash(w));
});

test('a tampered save is caught on load', () => {
  const data = roundTrip(run(SCRIPT));
  data.snapshots = [];
  const take = data.events.find(e => e.verb === 'take');
  take.outcome.cents = 1;
  assert.throws(() => load(data), /replay diverged/);
});

test('a save from another version is refused', () => {
  const data = roundTrip(run([]));
  data.version = 2;
  assert.throws(() => load(data), /version/);
});

test('branch keeps the parent intact and diverges only after the branch point', () => {
  const parent = run(SCRIPT);
  const parentSave = roundTrip(parent);
  const parentHash = hash(parent);
  const at = 5; // event index inside the script
  const child = branch(parent, at, 'tl:what-if');
  assert.equal(child.timeline.parent, 'tl:main');
  assert.equal(child.timeline.id, 'tl:what-if');
  const end = child.log.length;
  assert.ok(end > at && end < parent.log.length);
  // shared history is identical
  assert.deepEqual(child.log, parent.log.slice(0, end));
  // the child equals the parent's world as it was at that point
  const inputsBefore = parent.log.slice(0, end).filter(e => e.input).map(e => e.input);
  assert.equal(hash(child), hash(replay(parent.initial, parent.seed, inputsBefore)));
  // now do something different in the child
  applyInput(child, { action: { verb: 'wait', actor: TEODOR, minutes: 5 } });
  applyInput(child, { action: { verb: 'move', actor: INES, to: 'place:rufus-flat' } });
  assert.notEqual(hash(child), parentHash);
  assert.notDeepEqual(child.log[end], parent.log[end]);
  // the parent is untouched, in memory and as a save
  assert.equal(hash(parent), parentHash);
  assert.deepEqual(roundTrip(parent), parentSave);
  // and the child saves and loads as its own timeline
  const again = load(roundTrip(child));
  assert.equal(hash(again), hash(child));
  assert.equal(again.timeline.branchedAt, end);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hash } from '../src/world.mjs';
import { fnv1a32, fnv1a64, canonicalJSON } from '../src/canon.mjs';
import { mulberry32Step, nextU32 } from '../src/rng.mjs';
import { toMinutes, fromMinutes, formatLong, parseISO, BASELINE_START, PROTOTYPE_START } from '../src/clock.mjs';
import { run, SCRIPT } from './helpers.mjs';

test('same seed and same actions give the same hash, twice', () => {
  const a = run(SCRIPT), b = run(SCRIPT);
  assert.equal(hash(a), hash(b));
  assert.equal(a.log.length, b.log.length);
  assert.equal(canonicalJSON(a.state), canonicalJSON(b.state));
});

test('a different seed changes the chance outcomes (and so the hash)', () => {
  const hashes = new Set([1, 2, 3, 4, 5, 6].map(s => hash(run(SCRIPT, s))));
  assert.ok(hashes.size > 1);
});

test('FNV-1a test vectors', () => {
  assert.equal(fnv1a32('a'), 0xe40c292c);
  assert.equal(fnv1a64(''), 'cbf29ce484222325');
  assert.equal(fnv1a64('a'), 'af63dc4c8601ec8c');
  assert.equal(fnv1a64('foobar'), '85944171f73967e8');
  assert.equal(fnv1a64('é'), fnv1a64('\u00e9')); // UTF-8 encoded, not UTF-16
});

test('mulberry32 matches the street sim generator, and sub-streams are independent', () => {
  // southpark/src/sim/rng.mjs with seed 1: first value * 2^32
  const [, first] = mulberry32Step(1);
  assert.equal(first, 2693262067);
  const s1 = { seed: 9, rng: {} }, s2 = { seed: 9, rng: {} };
  nextU32(s1, 'other'); nextU32(s1, 'other');
  assert.equal(nextU32(s1, 'witness'), nextU32(s2, 'witness'));
});

test('canonical JSON sorts keys and refuses floats', () => {
  assert.equal(canonicalJSON({ b: 1, a: [true, null, 'x'] }), '{"a":[true,null,"x"],"b":1}');
  assert.throws(() => canonicalJSON({ cash: 1.5 }));
});

test('clock: integer minutes since 2000-01-01 00:00, both starts', () => {
  assert.equal(BASELINE_START, 0);
  assert.equal(formatLong(BASELINE_START), 'Sat 1 Jan 2000, 00:00');
  assert.equal(PROTOTYPE_START, 13 * 1440 + 16 * 60 + 30);
  assert.equal(formatLong(PROTOTYPE_START), 'Fri 14 Jan 2000, 16:30');
  assert.equal(parseISO('2000-03-01T00:00'), toMinutes(2000, 2, 29) + 1440); // 2000 is a leap year
  assert.deepEqual(fromMinutes(-1).year, 1999);
  assert.throws(() => toMinutes(2001, 2, 29));
  assert.equal(run([], 1, { ...run([]).initial, start: '2000-01-01T00:00' }).state.t, 0);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorld, propose, advance } from '../src/world.mjs';
import { get } from '../src/store.mjs';
import { parseISO } from '../src/clock.mjs';
import { fixture, INES, MARLA, DOT } from './helpers.mjs';

const HIST = 'hist:2000-01-16-titans-colts';
const KICKOFF = parseISO('2000-01-16T10:00');

test('the historical event fires when its preconditions hold', () => {
  const w = createWorld(fixture(), 11);
  const fired = advance(w, KICKOFF - w.state.t + 60);
  const ev = fired.find(e => e.type === 'history');
  assert.ok(ev);
  assert.equal(ev.t, KICKOFF);
  assert.deepEqual(ev.provenance, get(w.state, HIST).provenance);
  assert.equal(ev.provenance.kind, 'verified');
  assert.equal(get(w.state, HIST).status, 'fired');
  // the people at the café saw it
  assert.deepEqual(get(w.state, 'kn:titans-beat-colts').knownBy, [DOT, MARLA]);
  assert.equal(w.state.t, KICKOFF + 60);
  assert.equal(w.state.divergedAt, null);
});

test('it does not fire once a consequence broke a precondition, and says why', () => {
  const w = createWorld(fixture(), 11);
  propose(w, { verb: 'move', actor: INES, to: 'place:cafe' });
  advance(w, 1);
  const take = propose(w, { verb: 'take', actor: INES, item: 'item:cafe-tv' }).event;
  propose(w, { verb: 'move', actor: INES, to: 'place:park' }); // refused: busy; logged
  advance(w, 10);
  propose(w, { verb: 'move', actor: INES, to: 'place:park' });
  const out = advance(w, KICKOFF - w.state.t + 60);
  assert.equal(out.some(e => e.type === 'history'), false);
  const broken = out.find(e => e.type === 'history-broken');
  assert.ok(broken);
  assert.deepEqual(broken.causes, [take.id], 'the take is named as the cause');
  assert.equal(broken.provenance.kind, 'alternate');
  assert.equal(get(w.state, HIST).status, 'broken');
  assert.deepEqual(get(w.state, 'kn:titans-beat-colts').knownBy, []);
  assert.equal(w.state.divergedAt, broken.seq);
  // from here on, what the sim generates is marked alternate
  advance(w, 5);
  assert.equal(w.log[w.log.length - 1].provenance.kind, 'alternate');
});

test('scheduled events never fire twice and wait for the clock', () => {
  const w = createWorld(fixture(), 11);
  assert.equal(advance(w, KICKOFF - w.state.t - 1).some(e => e.type === 'history'), false);
  assert.equal(advance(w, 1).filter(e => e.type === 'history').length, 1);
  assert.equal(advance(w, 3000).filter(e => e.type === 'history').length, 0);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorld, propose, advance, view } from '../src/world.mjs';
import { totalCents, get, list } from '../src/store.mjs';
import { M0_RULES } from '../src/rules-m0.mjs';
import { run, fixture, SCRIPT, SEED, INES, MARLA, DOT, TEODOR, RUFUS, CAFE } from './helpers.mjs';

/** Fixture with the take rule's chances overridden (to make witnesses certain or blind). */
function withTakeChances(params) {
  const data = fixture();
  data.rules = M0_RULES.map(r => r.verb === 'take' ? { ...r, params: { ...r.params, ...params } } : r);
  return data;
}

test('refusals are logged with a reason and change nothing else', () => {
  const w = createWorld(fixture(), 7);
  const before = JSON.stringify(w.state.records);
  const r = propose(w, { verb: 'pay', actor: INES, to: MARLA, cents: 100 }); // Marla is at the café, Ines in the park
  assert.equal(r.ok, false);
  assert.equal(r.refusal.code, 'not-here');
  assert.match(r.refusal.reason, /Marla Quint is not here/);
  assert.equal(w.log.length, 1);
  assert.equal(w.log[0].type, 'refusal');
  assert.deepEqual(w.log[0].refusal, r.refusal);
  assert.deepEqual(w.log[0].input.action, { verb: 'pay', actor: INES, to: MARLA, cents: 100 });
  assert.equal(JSON.stringify(w.state.records), before);
  for (const [action, code] of [
    [{ verb: 'fly', actor: INES }, 'unknown-verb'],
    [{ verb: 'move', actor: INES, to: 'place:moon' }, 'no-place'],
    [{ verb: 'pay', actor: INES, to: TEODOR, cents: 1.5 }, 'bad-action'],
    [{ verb: 'pay', actor: INES, to: TEODOR, cents: 999999 }, 'no-money'],
    [{ verb: 'wait', actor: INES, minutes: 0 }, 'bad-minutes'],
    [{ verb: 'talk', actor: INES, to: TEODOR, knowledge: 'kn:cafe-hiring' }, 'not-known'],
    [{ verb: 'take', actor: INES, item: 'item:rufus-radio' }, 'not-here'],
    [{ verb: 'wait', actor: INES, minutes: 5, teleport: true }, 'bad-action'],
  ]) assert.equal(propose(w, action).refusal?.code, code, JSON.stringify(action));
  assert.equal(propose(w, { verb: 'wait', actor: INES, minutes: 30 }).ok, true);
  assert.equal(propose(w, { verb: 'wait', actor: INES, minutes: 5 }).refusal.code, 'busy');
});

test('authority: only a signatory can pay from the business', () => {
  const w = createWorld(fixture(), 7);
  assert.equal(propose(w, { verb: 'pay', actor: DOT, from: CAFE, to: MARLA, cents: 100 }).refusal.code, 'no-authority');
  const ok = propose(w, { verb: 'pay', actor: MARLA, from: CAFE, to: DOT, cents: 100 });
  assert.equal(ok.ok, true);
  assert.equal(get(w.state, CAFE).cents, 52000 - 100);
});

test('talk creates memories for both and passes one knowledge item', () => {
  const w = createWorld(fixture(), 7);
  propose(w, { verb: 'move', actor: INES, to: 'place:cafe' });
  advance(w, 1);
  const r = propose(w, { verb: 'talk', actor: DOT, to: INES });
  assert.equal(r.ok, true);
  assert.equal(r.event.outcome.knowledge, 'kn:cafe-hiring');
  assert.ok(get(w.state, 'kn:cafe-hiring').knownBy.includes(INES));
  for (const who of [INES, DOT]) {
    const m = view.memoriesOf(w, who);
    assert.equal(m.length, 1);
    assert.equal(m[0].event, r.event.id);
  }
  assert.equal(get(w.state, 'rel:dot-okafor-lind--ines-calder').tie, 1);
});

test('unlawful take is not refused: it is recorded as a breach and witnesses remember it', () => {
  const w = createWorld(withTakeChances({ bystanderNotices: [1, 1], bystanderReports: [1, 1] }), 7);
  propose(w, { verb: 'move', actor: INES, to: 'place:cafe' });
  advance(w, 1);
  const r = propose(w, { verb: 'take', actor: INES, item: 'item:cafe-tv' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.event.legality, { lawful: false, breaches: ['law:theft'] });
  assert.equal(get(w.state, 'item:cafe-tv').holder, INES);
  assert.equal(get(w.state, 'item:cafe-tv').owner, CAFE, 'theft changes the holder, not the owner');
  assert.deepEqual(r.event.outcome.witnesses.map(x => x.id), [DOT, MARLA]);
  for (const who of [DOT, MARLA]) {
    const m = view.memoriesOf(w, who).find(x => x.event === r.event.id);
    assert.equal(m.kind, 'saw-theft');
  }
  assert.equal(view.memoriesOf(w, INES).find(x => x.event === r.event.id).kind, 'took');
  const evidence = list(w.state, 'knowledge', k => k.evidenceOf === r.event.id)[0];
  assert.ok(evidence);
  // a witness reported it: a report event caused by the take, and the police now hold the evidence
  const report = w.log.find(e => e.type === 'report');
  assert.deepEqual(report.causes, [r.event.id]);
  assert.equal(report.actor, DOT);
  assert.ok(evidence.knownBy.includes('org:police-southern'));
});

test('with no one noticing there are no witness memories and no report', () => {
  const w = createWorld(withTakeChances({ bystanderNotices: [0, 1], victimNotices: [0, 1] }), 7);
  propose(w, { verb: 'move', actor: INES, to: 'place:cafe' });
  advance(w, 1);
  const r = propose(w, { verb: 'take', actor: INES, from: DOT, cents: 300 });
  assert.equal(r.ok, true);
  assert.equal(r.event.legality.lawful, false);
  assert.equal(view.memoriesOf(w, DOT).length, 0);
  assert.equal(view.memoriesOf(w, MARLA).length, 0);
  assert.equal(w.log.filter(e => e.type === 'report').length, 0);
});

test('whether a report is made depends on the witnesses (and the seed)', () => {
  const outcomes = new Set();
  for (let seed = 1; seed <= 40; seed++) {
    const w = createWorld(fixture(), seed);
    propose(w, { verb: 'move', actor: INES, to: 'place:cafe' });
    advance(w, 1);
    propose(w, { verb: 'take', actor: INES, item: 'item:cafe-tv' });
    outcomes.add(w.log.some(e => e.type === 'report'));
  }
  assert.deepEqual([...outcomes].sort(), [false, true]);
});

test('taking your own thing back is lawful', () => {
  const w = createWorld(fixture(), 7);
  get(w.state, 'item:teodor-laptop').holder = RUFUS;
  get(w.state, RUFUS).place = 'place:park';
  const r = propose(w, { verb: 'take', actor: TEODOR, item: 'item:teodor-laptop' });
  assert.equal(r.event.legality.lawful, true);
});

test('money is conserved across pay and take', () => {
  const w0 = createWorld(fixture(), SEED);
  const total = totalCents(w0.state);
  const w = run(SCRIPT);
  assert.equal(totalCents(w.state), total);
  const moved = w.log.filter(e => e.ok && (e.verb === 'pay' || e.verb === 'take')).length;
  assert.ok(moved >= 3, 'the script moved money several times');
  assert.equal(get(w.state, INES).cents, 6200 - 125 + 500);
});

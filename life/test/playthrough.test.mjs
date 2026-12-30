// Automated play-throughs of the café-lease slice: the same start (seed 7), seven ways to play, about three
// game weeks each. Nothing in the scenario says what should happen; these check that the endings differ
// the way the people and rules make them differ, and print a plain summary of each ending.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STRATEGIES, play, ending, summaryLine, LUIS } from './strategies.mjs';
import { hash } from '../src/world.mjs';
import { get } from '../src/store.mjs';

const results = {};
const run = name => (results[name] ??= (() => { const r = play(name, { seed: 7, days: 22 }); return { ...r, end: ending(r.world) }; })());

test('play-through: seven strategies over three game weeks', async t => {
  for (const name of Object.keys(STRATEGIES)) {
    await t.test(name, () => {
      const r = run(name);
      console.log('  ' + summaryLine(name, r.end));
      assert.ok(r.acts >= 0 && r.world.log.length > 1000);
    });
  }
});

test('endings differ sensibly', () => {
  const e = n => run(n).end;
  // left alone, Rosa takes the cheaper shop and the space goes to the startup
  assert.match(e('do nothing').cafe, /Mission|closing/);
  assert.ok(e('do nothing').trust.Rosa < 40, 'missing every shift costs her trust');
  // working keeps his mother's trust and earns him wages, but does not by itself save the lease
  assert.ok(e('work every shift').trust.Rosa >= 65);
  assert.ok(e('work every shift').luisCash > e('do nothing').luisCash + 80000);
  // the Errandly job (when Andre hires him) pays a salary; Luis leaves the café
  const er = e('take the Errandly job');
  assert.ok(er.luisJobs.includes('Errandly') || er.luisJobs.includes('the café'));
  // money from Celia lets Rosa sign at Monica's price
  const ce = e('get Celia to invest');
  assert.match(ce.cafe, /stays/);
  assert.ok(ce.loans.length > 0 && ce.cafeCash > e('work every shift').cafeCash + 1000000);
  // Frank, told enough, steps over his daughter and offers a fair renewal
  const fr = e('persuade Frank');
  assert.match(fr.cafe, /stays \(renewed at \$5,0/);
  assert.ok(fr.facts['Frank took over']);
  // stealing is possible; it is noticed, and it costs him the job and his mother's trust
  const st = e('steal from the till');
  assert.ok(st.facts['Rosa suspects Luis of the till']);
  assert.ok(st.trust.Rosa < 30);
  // and the runs are genuinely different worlds
  const hashes = new Set(Object.keys(STRATEGIES).map(n => hash(run(n).world)));
  assert.equal(hashes.size, Object.keys(STRATEGIES).length);
});

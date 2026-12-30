// Trade one customer at a time: one ledger for the till, the takings, the HUD and the books; customers who queue
// and are served by whoever is at the counter; the day before the game starts made with the same rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorld, advance, propose, hash } from '../src/world.mjs';
import { get, list } from '../src/store.mjs';
import { clone } from '../src/canon.mjs';
import { saveCompact, loadCompact } from '../src/save.mjs';
import { businessNow } from '../src/play.mjs';
import { monthlyBooks } from '../src/business.mjs';
import { ledgerAt, queueAt, visitLines, serverDoing } from '../src/trade.mjs';
import { DAY, hm } from '../src/calendar.mjs';
import { SCENARIO, LUIS } from './strategies.mjs';

const fresh = (seed = 5) => createWorld(clone(SCENARIO), seed);
const P = { kind: 'player' };
const act = (w, verb, f = {}) => propose(w, { verb, actor: LUIS, by: P, ...f });
const sum = (xs, k) => xs.reduce((s, x) => s + x[k], 0);

test('one ledger: every sale, simulated or in person, is one record; till, takings, HUD and books all come from it', () => {
  const w = fresh();
  const org = get(w.state, 'org:cafe');
  // the player buys before the first tick of the world (this used to reach the till but not the takings)
  act(w, 'go', { to: 'place:cafe' });
  const before = ledgerAt(w, org);
  assert.ok(act(w, 'buy', { ware: 'latte' }).ok);
  const after = ledgerAt(w, org);
  assert.equal(after.takings - before.takings, 250);
  assert.equal(after.till - before.till, 250);
  assert.equal(after.customers - before.customers, 1);
  const mine = org.ledger.sales.at(-1);
  assert.equal(mine.how, 'buy'); assert.equal(mine.who, LUIS); assert.equal(mine.cents, 250);
  // through Monday: Luis works a shift behind the counter, serving by hand some of the time
  advance(w, (Math.floor(w.state.t / DAY) + 3) * DAY + hm('06:59') - w.state.t);
  act(w, 'go', { to: 'place:cafe', room: 'f0.counter' });
  advance(w, 1);
  assert.ok(act(w, 'work', { to: 'org:cafe', until: w.state.t + 300 }).ok);
  let served = 0;
  for (let i = 0; i < 120 && served < 5; i++) { const r = act(w, 'serve'); if (r.ok) { served++; advance(w, r.event.minutes); } else advance(w, 1); }
  assert.equal(served, 5);
  assert.ok(act(w, 'serve', { until: get(w.state, LUIS).shift.until }).ok);
  // at any minute, the ledger's sales so far are the day's takings; the HUD says the same
  for (const at of [w.state.t, w.state.t + 37, w.state.t + 120]) {
    advance(w, at - w.state.t);
    const L = ledgerAt(w, org, at), sales = org.ledger.sales.filter(s => s.t <= at);
    assert.equal(L.takings, sum(sales, 'cents'));
    assert.equal(L.customers, sales.length);
    const hud = businessNow(w, 'org:cafe', at);
    assert.equal(hud.takings, L.takings); assert.equal(hud.till, L.till); assert.equal(hud.customers, L.customers);
    // nothing has been taken out today, and the till was emptied last night: till = takings
    assert.equal(L.till, L.takings);
    assert.ok(sales.some(s => s.by === LUIS && s.how === 'counter'), 'his customers are in the same ledger');
    assert.ok(sales.some(s => s.by === 'person:rosa'), 'and Rosa\'s');
  }
  // the day closes: what is banked at cash-up is the day's takings, and the books keep the same number
  const d = Math.floor(w.state.t / DAY), dayTakings = () => sum(org.ledger.sales, 'cents');
  advance(w, d * DAY + hm('17:00') - w.state.t);
  const total = dayTakings();
  advance(w, 60);
  const cash = w.log.filter(e => e.verb === 'cash-up').at(-1);
  assert.equal(cash.outcome.banked, total);
  assert.equal(cash.outcome.takings, total);
  assert.equal(cash.outcome.short, 0);
  advance(w, DAY);
  const book = org.books.days.find(x => x.d === d);
  assert.equal(book.takings, total);
  assert.ok(Number.isSafeInteger(org.cents));
});

test('serving in person takes a customer who came in; it never adds one the simulation did not send', () => {
  const w = fresh(11);
  const org = get(w.state, 'org:cafe');
  advance(w, (Math.floor(w.state.t / DAY) + 3) * DAY + hm('08:30') - w.state.t);
  act(w, 'go', { to: 'place:cafe', room: 'f0.counter' });
  assert.ok(act(w, 'work', { to: 'org:cafe' }).ok);
  for (let i = 0; i < 60; i++) { const r = act(w, 'serve'); advance(w, r.ok ? r.event.minutes : 1); }
  const sales = org.ledger.sales.filter(s => s.how === 'counter');
  const visits = new Set(sales.map(s => s.visit));
  assert.equal(visits.size, sales.length, 'one sale per visit');
  for (const v of org.trade.visits) if (v.sale) assert.ok(org.ledger.sales.some(s => s.id === v.sale), 'every served visit has its sale');
});

test('customers queue, are served in order, and say things a view can show', () => {
  const w = fresh(3);
  const org = get(w.state, 'org:cafe');
  advance(w, (Math.floor(w.state.t / DAY) + 3) * DAY + hm('08:00') - w.state.t);
  let q = [], most = 0;
  for (let i = 0; i < 30; i++) { advance(w, 1); const x = queueAt(w, org, w.state.t); if (x.length > most) { most = x.length; q = x; } }
  assert.ok(most >= 2, 'a queue in the morning rush: ' + most);
  for (let i = 1; i < q.length; i++) assert.ok(q[i - 1].q <= q[i].q, 'front first');
  const v = org.trade.visits.find(x => x.s !== null && !x.balk);
  const lines = visitLines(w, org, v);
  assert.ok(lines.some(l => l.who === 'server') && lines.some(l => l.who === 'customer'));
  assert.ok(lines.every(l => typeof l.text === 'string' && l.text.length > 0 && l.t >= v.s - 1));
  const doing = serverDoing(org, v.by, v.s + 0.1);
  assert.equal(doing?.visit.id, v.id);
  // customers with a seat sit in a free public seat; nobody shares a seat
  const now = w.state.t, seated = org.trade.visits.filter(x => x.sit && x.sitAt <= now && x.out > now);
  assert.equal(new Set(seated.map(x => x.sit)).size, seated.length);
});

test('the day before the start is made with the same rules; the books, the staff and the player agree', () => {
  const w = fresh(7);
  const org = get(w.state, 'org:cafe');
  const L = ledgerAt(w, org), hud = businessNow(w, 'org:cafe');
  assert.ok(L.customers > 250 && L.takings > 100000, 'a Friday\'s trade by 4.30pm: ' + L.customers + ' customers, ' + L.takings);
  assert.equal(hud.takings, L.takings); assert.equal(hud.till, L.till); assert.equal(L.till, L.takings);
  assert.equal(org.books.today.partial, 0);
  assert.ok(org.books.today.staffMin['person:rosa'] >= 540 && org.books.today.staffMin[LUIS] >= 300, 'Rosa since dawn, Luis his morning shift');
  // four weeks of summarised days, close to the café's own figure for a month
  assert.equal(org.books.days.length, 28);
  const B = monthlyBooks(w, org);
  assert.ok(B.days === 28 && Math.abs(B.takings - org.business.typicalMonthTakingsCents) < 500000, 'month ' + B.takings);
  // staff remember the day with the ledger's numbers
  for (const id of ['person:rosa', 'person:tomasz']) {
    const m = list(w.state, 'memory', m => m.owner === id && m.kind === 'workday')[0];
    assert.ok(m && m.summary.includes(String(L.customers)), id + ' remembers ' + (m?.summary ?? 'nothing'));
  }
  // the player is exactly as authored: where he stands, what he knows, his money (his morning is owed to him)
  const p = get(w.state, LUIS), a = SCENARIO.people.find(x => x.id === LUIS);
  assert.equal(p.place, a.place); assert.equal(p.cents, a.cents); assert.equal(p.mood, a.mood); assert.equal(p.energy, a.energy);
  const knows = list(w.state, 'knowledge', k => k.knownBy.includes(LUIS)).map(k => k.id).sort();
  assert.deepEqual(knows, SCENARIO.knowledge.filter(k => k.knownBy.includes(LUIS)).map(k => k.id).sort());
  assert.equal(p.jobs[0].unpaidMin, org.books.today.staffMin[LUIS], 'paid on Friday for the hours he worked');
  // the story is untouched: no decisions, conversations or letters ran before the start
  assert.ok(!w.log.some(e => ['converse', 'weigh', 'deliver'].includes(e.verb)));
  // deterministic, and rebuilt by a save
  assert.equal(hash(fresh(7)), hash(w));
  act(w, 'go', { to: 'place:cafe' }); advance(w, 30);
  const back = loadCompact(JSON.parse(JSON.stringify(saveCompact(w))));
  assert.equal(hash(back), hash(w));
});

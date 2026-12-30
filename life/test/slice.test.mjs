// Unit tests for the general life modules the café-lease slice is built from (calendar, routines,
// business, mail, knowledge and belief, offers, conversations, minds, the player's acts and journal, saves).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorld, advance, propose, hash } from '../src/world.mjs';
import { get, list } from '../src/store.mjs';
import { parseISO } from '../src/clock.mjs';
import { DAY, hm, weekday, daysMatch, minuteOfDay, dollars, relDay, clockText } from '../src/calendar.mjs';
import { intended, asleep } from '../src/routines.mjs';
import { staffingPct, isOpen, monthlyBooks } from '../src/business.mjs';
import { deliveryTime } from '../src/mail.mjs';
import { feel, knows, hear, newKnowledge, feelWords } from '../src/people.mjs';
import { tenantOptions, landlordOptions, deciderFor } from '../src/offers.mjs';
import { line, LINES } from '../src/lines.mjs';
import { builtinAdviser } from '../src/adviser.mjs';
import { talkActs, contextActs, journal, reachable, perform, goTo } from '../src/play.mjs';
import { saveCompact, loadCompact } from '../src/save.mjs';
import { runContract } from '../src/contract.mjs';
import { clone } from '../src/canon.mjs';
import { SCENARIO, LUIS } from './strategies.mjs';
import { readJSON } from './helpers.mjs';

const fresh = (seed = 5) => createWorld(clone(SCENARIO), seed);
const player = { kind: 'player' };
const say = (w, to, f) => propose(w, { verb: 'converse', actor: LUIS, to, by: player, ...f });

test('calendar: weekdays, day specs, money text', () => {
  const t = parseISO('2000-01-14T16:30');
  assert.equal(weekday(t), 5); // Friday
  assert.equal(minuteOfDay(t), hm('16:30'));
  assert.ok(daysMatch('Mon-Fri', 1) && daysMatch('Mon-Fri', 5) && !daysMatch('Mon-Fri', 6));
  assert.ok(daysMatch('Tue,Thu', 4) && !daysMatch('Tue,Thu', 3) && daysMatch('daily', 0));
  assert.equal(dollars(850000, true), '$8,500');
  assert.equal(dollars(123456), '$1,234.56');
  assert.equal(clockText(t), '16:30');
  assert.equal(relDay(t, t + DAY), 'tomorrow');
});

test('routines: people go where their week says, and sleep at night', () => {
  const w = fresh();
  const rosa = get(w.state, 'person:rosa'), celia = get(w.state, 'person:celia');
  const mon8 = parseISO('2000-01-17T08:00');
  assert.equal(intended(w, rosa, mon8).place, 'place:cafe');
  assert.equal(intended(w, celia, mon8).place, 'place:cafe');
  assert.equal(intended(w, celia, parseISO('2000-01-16T08:00')).place, 'place:celia-home'); // Sunday
  advance(w, parseISO('2000-01-15T02:00') - w.state.t);
  assert.equal(get(w.state, 'person:rosa').place, 'place:delgado-flat');
  assert.ok(asleep(w, get(w.state, 'person:rosa')));
  // she sets off for the café in time (Saturday opening 08:00)
  advance(w, parseISO('2000-01-15T07:55') - w.state.t);
  assert.equal(get(w.state, 'person:rosa').place, 'place:cafe');
});

test('business: takings depend on staff; wages, tips and the till are whole cents', () => {
  const w = fresh();
  const cafe = get(w.state, 'org:cafe');
  assert.ok(isOpen(cafe, parseISO('2000-01-17T07:00')) && !isOpen(cafe, parseISO('2000-01-16T10:00')) && !isOpen(cafe, parseISO('2000-01-15T15:30')));
  const t9 = parseISO('2000-01-17T09:00');
  const full = staffingPct(cafe, [{ role: 'front' }, { role: 'front' }, { role: 'kitchen' }], t9);
  const short = staffingPct(cafe, [{ role: 'front' }, { role: 'kitchen' }], t9);
  const noCook = staffingPct(cafe, [{ role: 'front' }, { role: 'front' }], t9);
  assert.ok(full > short && short > noCook, `${full} > ${short} > ${noCook}`);
  assert.equal(staffingPct(cafe, [], t9), 0);
  // a week of trade with and without Luis
  const takings = works => {
    const x = fresh(9);
    const L = get(x.state, LUIS);
    for (let d = 0; d < 7; d++) {
      if (works) {
        const t = x.state.t, wd = weekday(t + DAY);
        if (wd >= 1 && wd <= 6) {
          advance(x, (Math.floor(t / DAY) + 1) * DAY + (wd === 6 ? hm('08:00') : hm('07:00')) - t);
          propose(x, { verb: 'go', actor: LUIS, to: 'place:cafe', room: 'f0.counter', by: player });
          propose(x, { verb: 'work', actor: LUIS, to: 'org:cafe', by: player });
          propose(x, { verb: 'serve', actor: LUIS, until: L.shift.until, by: player });
        }
      }
      advance(x, (Math.floor(x.state.t / DAY) + 1) * DAY + hm('20:00') - x.state.t);
    }
    return { books: get(x.state, 'org:cafe').books.days.filter(d => !d.summary).reduce((s, d) => s + d.takings, 0), luis: L.cents, hired: get(x.state, 'org:cafe').extraStaff };
  };
  const a = takings(false), b = takings(true);
  assert.ok(b.books > a.books, 'more staff, more takings: ' + JSON.stringify([a, b]));
  assert.ok(b.luis > a.luis, 'Luis is paid for his shifts');
  assert.ok(Number.isSafeInteger(get(w.state, 'org:cafe').cents));
  const B = monthlyBooks(w, cafe);
  assert.ok(B.takings > 4000000 && B.takings < 5200000);
});

test('mail: letters come with the next morning post', () => {
  const fri5pm = parseISO('2000-01-14T17:00');
  assert.equal(deliveryTime(fri5pm, 'post'), parseISO('2000-01-15T10:30'));
  assert.equal(deliveryTime(parseISO('2000-01-15T09:00'), 'post'), parseISO('2000-01-16T10:30'));
  assert.equal(deliveryTime(fri5pm, 90), fri5pm + 90);
});

test('belief: news spreads by being told; a lie is believed by trust and plausibility, and exposed by evidence', () => {
  const w = fresh();
  assert.ok(!knows(w, 'person:celia', 'kn:renewal-terms'));
  const k = newKnowledge(w, { topic: 'lease', claim: 'Luis is not looking for another job.', about: [LUIS], knownBy: [LUIS], lie: true, liar: LUIS, plausible: 65, exposedBy: ['kn:luis-applied'] });
  const r = hear(w, 'person:rosa', k.id, LUIS, 'told', null);
  assert.ok(r.believed, 'Rosa trusts her son');
  const r2 = hear(w, 'person:monica', k.id, LUIS, 'told', null);
  assert.ok(!r2.believed, 'Monica does not');
  assert.ok(feelWords(feel(w, 'person:rosa', LUIS)).warmth.length > 0);
});

test('offers: Rosa weighs the renewal against the Mission; money changes her mind', () => {
  const w = fresh();
  const opts = tenantOptions(w, 'person:rosa', 'org:cafe');
  const v = id => opts.find(o => o.offer === id && o.do === 'accept').value;
  assert.ok(v('offer:mission') > v('offer:renewal'), 'at $8,500 the Mission looks safer');
  get(w.state, 'org:cafe').cents += 4500000;
  const rich = tenantOptions(w, 'person:rosa', 'org:cafe');
  assert.ok(rich.find(o => o.offer === 'offer:renewal' && o.do === 'accept').value > rich.find(o => o.offer === 'offer:mission').value);
  // Monica would rather wait on her renewal than settle for the old tenant at a fair rent
  const lo = landlordOptions(w, 'person:monica', 'org:halloran', 'place:cafe');
  assert.equal(lo[0].do, 'wait');
  assert.equal(deciderFor(w, 'org:halloran'), 'person:monica');
});

test('conversation: asking, telling, lying and requests change knowledge and trust, with visible changes', () => {
  const w = fresh();
  propose(w, { verb: 'go', actor: LUIS, to: 'place:cafe', by: player });
  const ask = say(w, 'person:rosa', { act: 'ask', topic: 'lease' });
  assert.ok(ask.ok);
  assert.ok(knows(w, LUIS, 'kn:renewal-terms'), 'his mother tells him about the letter');
  assert.ok(typeof ask.event.outcome.say === 'string' && ask.event.outcome.say.length > 0);
  advance(w, 15);
  const before = feel(w, 'person:rosa', LUIS).trust;
  const lie = say(w, 'person:rosa', { act: 'lie', claim: 'claim:not-looking' });
  assert.ok(lie.ok);
  advance(w, 15);
  const thr = say(w, 'person:tomasz', { act: 'threaten', knowledge: 'kn:renewal-terms', party: 'stay:place:cafe', sign: 1 });
  assert.ok(thr.ok || thr.refusal);
  assert.ok(feel(w, 'person:rosa', LUIS).trust <= before + 5);
  const changes = w.log.filter(e => e.type === 'action' && e.verb === 'converse' && e.outcome.changes?.length);
  for (const e of changes) for (const c of e.outcome.changes) assert.ok(Number.isInteger(c.trust) && c.now && Number.isInteger(c.now.trust));
});

test('lines: every template key has warm, neutral and cold wording', () => {
  for (const [key, v] of Object.entries(LINES)) for (const tone of ['warm', 'neutral', 'cold']) assert.ok(v[tone]?.length, key + ' ' + tone);
  const w = fresh();
  const a = line(w.state, 'greet', 'warm', { me: 'Luis', addr: 'mijo' });
  assert.ok(!/\{/.test(a), a);
});

test('adviser: the built-in adviser picks the candidate furthest over its bar, or nothing', () => {
  const pick = builtinAdviser.choose(null, 'person:x', [{ kind: 'a', score: 10, bar: 20 }, { kind: 'b', score: 40, bar: 20 }, { kind: 'c', score: 30, bar: 5 }]);
  assert.equal(pick, 2);
  assert.equal(builtinAdviser.choose(null, 'person:x', [{ kind: 'a', score: 1, bar: 20 }]), null);
});

test('play: the acts offered come from what Luis knows, and the journal shows deadlines and feelings', () => {
  const w = fresh();
  propose(w, { verb: 'go', actor: LUIS, to: 'place:cafe', by: player });
  assert.ok(reachable(w).some(p => p.id === 'person:rosa'));
  const acts = talkActs(w, 'person:rosa');
  assert.ok(acts.some(a => a.group === 'ask'));
  assert.ok(!acts.some(a => a.action.knowledge === 'kn:pixelvault-offer'), 'cannot tell what he does not know');
  const ctx = contextActs(w);
  assert.ok(ctx.some(a => a.action?.verb === 'take-till') || get(w.state, 'org:cafe').till < 2000);
  assert.ok(!contextActs(w).some(a => a.action?.verb === 'read'), 'the letter is in the back room, not out front');
  perform(w, goTo(w, 'place:cafe', LUIS, 'f0.back'));
  const read = contextActs(w).find(a => a.action?.verb === 'read');
  assert.ok(read, 'the letter on the back-room desk can be read');
  perform(w, read);
  perform(w, goTo(w, 'place:delgado-flat'));
  const j = journal(w);
  assert.ok(j.situations.some(s => s.facts.some(f => f.id === 'kn:renewal-terms')));
  assert.ok(j.deadlines.some(d => /31 Jan/.test(d.text)));
  assert.ok(j.people.find(p => p.id === 'person:rosa').trust > 50);
  assert.ok(contextActs(w).some(a => a.action?.verb === 'sleep'));
});

test('minds: left alone, people decide; the same seed gives the same week', () => {
  const run = () => { const w = fresh(42); advance(w, 7 * DAY); return w; };
  const a = run(), b = run();
  assert.equal(hash(a), hash(b));
  assert.ok(a.log.some(e => e.type === 'decision'));
  assert.ok(a.log.some(e => e.type === 'action' && e.verb === 'converse' && e.actor !== LUIS), 'people talk to each other');
  assert.ok(a.log.some(e => e.type === 'business' && e.verb === 'cash-up'));
  const c = fresh(43); advance(c, 7 * DAY);
  assert.notEqual(hash(a), hash(c), 'another seed, another week');
});

test('compact save: inputs + hash round-trip; a tampered save is rejected', () => {
  const w = fresh(3);
  propose(w, { verb: 'go', actor: LUIS, to: 'place:cafe', by: player });
  say(w, 'person:rosa', { act: 'chat' });
  advance(w, 2 * DAY);
  const s = JSON.parse(JSON.stringify(saveCompact(w)));
  const back = loadCompact(s);
  assert.equal(hash(back), hash(w));
  assert.equal(back.state.t, w.state.t);
  s.inputs[s.inputs.length - 1].advance += 1;
  assert.throws(() => loadCompact(s));
});

test('contract replay cafe-lease-replay reproduces the expected hash and event count', () => {
  const contract = readJSON('./contract/cafe-lease-replay.json');
  const initial = readJSON(new URL(contract.initial, new URL('./contract/', import.meta.url)).href);
  assert.deepEqual(runContract(contract, initial), contract.expected);
});

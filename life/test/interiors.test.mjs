// Interiors in the life core: the generator (every style, deterministic, well formed), access rules, buying,
// serving, furniture and doors that persist through saves, room-based witnessing, and where people put themselves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorld, advance, propose, hash } from '../src/world.mjs';
import { get } from '../src/store.mjs';
import { clone, canonicalJSON } from '../src/canon.mjs';
import { saveCompact, loadCompact } from '../src/save.mjs';
import { contextActs, doorActs, fixtureActs, perform, goTo } from '../src/play.mjs';
import { generateInterior, stairFor } from '../src/interiors/generate.mjs';
import { KINDS, footprint } from '../src/interiors/catalog.mjs';
import { access, siteOf, roomOf, placements, sightOf, holdingSpot, interiorFor, cacheSize, movedFixtures } from '../src/interiors/index.mjs';
import { staffPresent } from '../src/business.mjs';
import { frontWaiting, ledgerAt } from '../src/trade.mjs';
import { SCENARIO, LUIS } from './strategies.mjs';

const fresh = (seed = 5) => createWorld(clone(SCENARIO), seed);
const P = { kind: 'player' };
const act = (w, verb, f = {}) => propose(w, { verb, actor: LUIS, by: P, ...f });
const until = (w, hhmm, dayOffset = 0) => { const [h, m] = hhmm.split(':').map(Number); const t = Math.floor(w.state.t / 1440 + dayOffset) * 1440 + h * 60 + m; advance(w, t - w.state.t); };

// ---------------------------------------------------------------- the generator
const STYLES = [
  { style: 'shop', purpose: 'cafe' }, { style: 'shop', purpose: 'shop' }, { style: 'office', purpose: 'office' },
  { style: 'victorian', purpose: 'flats' }, { style: 'victorian', purpose: 'home' }, { style: 'loft', purpose: 'startup' },
  { style: 'loft', purpose: 'workshop' }, { style: 'industrial', purpose: 'garage' },
];
function sampleFacts(i) {
  const s = STYLES[i % STYLES.length];
  const w = s.style === 'victorian' ? 640 + (i * 37) % 500 : 800 + (i * 211) % 2400, d = 1500 + (i * 97) % 900;
  const floors = s.style === 'industrial' ? 1 : 1 + (i * 7) % (s.style === 'loft' ? 5 : 3);
  return { key: 'test:' + i, w, d, floors, style: s.style, purpose: s.purpose, seed: 1000 + i * 7919, entry: { a: 120 + (i * 53) % (w - 240), recess: s.style === 'victorian' ? (i % 3 ? 190 : 350) : undefined } };
}
const inside = (r, x, z, m = 0) => x >= r.x0 - m && x <= r.x1 + m && z >= r.z0 - m && z <= r.z1 + m;

test('generator: every style gives a well-formed interior, the same one every time', () => {
  for (let i = 0; i < 120; i++) {
    const f = sampleFacts(i);
    const a = generateInterior(f), b = generateInterior(clone(f));
    assert.equal(canonicalJSON(a), canonicalJSON(b), 'deterministic ' + f.key);
    assert.equal(a.provenance, 'generated');
    const ids = new Set();
    for (const r of a.rooms) {
      assert.ok(!ids.has(r.id), 'room ids unique'); ids.add(r.id);
      assert.ok(r.x0 >= 0 && r.z0 >= 0 && r.x1 <= f.w && r.z1 <= f.d && r.x1 > r.x0 && r.z1 > r.z0, 'room inside the footprint ' + r.id);
    }
    // rooms on a floor do not overlap
    for (const r of a.rooms) for (const q of a.rooms) if (r !== q && r.floor === q.floor && !r.cut && !q.cut && !(r.kind === 'meeting' || q.kind === 'meeting'))
      assert.ok(!(r.x0 < q.x1 && q.x0 < r.x1 && r.z0 < q.z1 && q.z0 < r.z1), f.key + ': ' + r.id + ' overlaps ' + q.id);
    // one street door, and every room can be reached from it through doors
    assert.equal(a.doors.filter(d => d.kind === 'street').length, 1, f.key);
    const seen = new Set(['outside']), q = ['outside'];
    while (q.length) { const r = q.shift(); for (const d of a.doors) { const o = d.a === r ? d.b : d.b === r ? d.a : null; if (o && !seen.has(o)) { seen.add(o); q.push(o); } } for (const s of a.stairs) { const room = s.room; const top = a.rooms.find(x => x.floor === s.to && inside(x, s.flights.at(-1).x0 + 2, s.flights.at(-1).z0 + 2)); if (seen.has(room) && top && !seen.has(top.id)) { seen.add(top.id); q.push(top.id); } } }
    for (const r of a.rooms) assert.ok(seen.has(r.id), f.key + ': ' + r.id + ' cannot be reached');
    // every fixture sits inside its room (wall-mounted boards may touch the wall) and on its floor
    for (const x of a.fixtures) {
      const r = a.rooms.find(y => y.id === x.room), fp = footprint(x);
      assert.ok(KINDS[x.kind], 'known kind ' + x.kind);
      assert.ok(inside(r, fp.x0, fp.z0, 1) && inside(r, fp.x1, fp.z1, 1), f.key + ': ' + x.id + ' outside ' + r.id);
    }
    // stairs climb one storey at a comfortable pitch
    for (const s of a.stairs) {
      assert.equal(s.to, s.from + 1);
      const h = a.floors[s.from].h, st = stairFor(h, s.flights.length > 1);
      assert.ok(h / st.risers <= 19, 'risers at most 19 cm');
      assert.ok(a.holes.some(hl => hl.stair === s.id && hl.floor === s.to), 'a stairwell in the floor above');
    }
  }
});

test('generator: hints rename, tag and pin on top of the generated interior, never replace it', () => {
  const f = sampleFacts(0);
  const base = generateInterior(f);
  const desk = base.fixtures.find(x => x.kind === 'desk');
  const h = generateInterior(f, { rooms: { [desk.room]: { name: 'the manager\'s room' } }, fixtures: [{ match: { room: desk.room, kind: 'desk' }, tags: ['pinned'], owner: 'person:x' }, { room: desk.room, kind: 'plant', x: desk.x, z: desk.z - 100 }] });
  assert.equal(h.provenance, 'generated+hints');
  assert.equal(h.rooms.find(r => r.id === desk.room).name, 'the manager\'s room');
  const hd = h.fixtures.find(x => x.id === desk.id);
  assert.ok(hd.tags.includes('pinned') && hd.owner === 'person:x');
  assert.equal(h.rooms.length, base.rooms.length);
});

test('generator: interiors are cached by their facts, and the cache is capped', () => {
  for (let i = 0; i < 80; i++) interiorFor(sampleFacts(i));
  assert.ok(cacheSize() <= 48);
  assert.equal(interiorFor(sampleFacts(3)), interiorFor(sampleFacts(3)));
});

// ---------------------------------------------------------------- access
test('access: hours, keys, homes and invitations decide who may go in; trespass is possible but unlawful', () => {
  const w = fresh();
  // Friday 16:30, the café is open
  assert.ok(access(w, 'person:celia', 'place:cafe').lawful);
  assert.equal(access(w, 'person:celia', 'place:cafe', 'f0.back').lawful, false, 'the back room is staff only');
  assert.ok(access(w, LUIS, 'place:cafe', 'f0.back').lawful, 'Luis works there');
  // a private home: locked to strangers, open to the family
  const el = access(w, LUIS, 'place:eleanor-flat');
  assert.ok(el.enter || /private home/.test(el.reason));
  assert.ok(access(w, LUIS, 'place:delgado-flat').lawful);
  // closed: after hours the café door is locked to customers, with a plain reason, not to its staff
  until(w, '19:00');
  const c = access(w, 'person:celia', 'place:cafe');
  assert.equal(c.enter, false);
  assert.match(c.reason, /closed\. It opens at 08:00 tomorrow/);
  assert.ok(access(w, LUIS, 'place:cafe').enter);
  const r = act(w, 'go', { to: 'place:halloran-office' });
  assert.equal(r.ok, false);
  assert.match(r.refusal.reason, /locked/);
  // doorActs shows the reason and offers to force it; forcing is unlawful and persists
  const da = doorActs(w, 'place:halloran-office', 'd.street');
  assert.ok(da.locked && da.reason && da.acts.some(a => a.action.verb === 'force'));
  const f = act(w, 'force', { to: 'place:halloran-office', door: 'd.street' });
  assert.ok(f.ok && f.event.legality.lawful === false);
  advance(w, 5);
  const g = act(w, 'go', { to: 'place:halloran-office' });
  assert.ok(g.ok, 'a broken lock lets anyone in');
  assert.equal(g.event.legality.lawful, false);
  assert.deepEqual(g.event.legality.breaches, ['law:trespass']);
});

// ---------------------------------------------------------------- buying and serving
test('buy: money moves from buyer to seller (till, register, the day\'s takings); no place is special', () => {
  const w = fresh();
  act(w, 'go', { to: 'place:cafe' });
  advance(w, 2);
  const p = get(w.state, LUIS), org = get(w.state, 'org:cafe');
  const c0 = p.cents, till0 = org.till, reg0 = org.register ?? 0;
  const acts = contextActs(w).filter(a => a.group === 'buy');
  assert.ok(acts.some(a => a.action.ware === 'coffee'));
  const r = act(w, 'buy', { ware: 'latte' });
  assert.ok(r.ok);
  assert.equal(p.cents, c0 - 250);
  assert.equal(org.till, till0 + 250);
  assert.equal(org.register, reg0 + 250);
  advance(w, 3);
  assert.equal(act(w, 'buy', { ware: 'caviar' }).refusal.code, 'no-ware');
  // a person with a price list sells too, with no business behind them
  const w2 = fresh();
  get(w2.state, 'person:eleanor').sells = [{ id: 'lemonade', name: 'a glass of lemonade', cents: 50 }];
  get(w2.state, 'person:eleanor').place = 'place:street';
  const e0 = get(w2.state, 'person:eleanor').cents;
  assert.ok(propose(w2, { verb: 'buy', actor: LUIS, by: P, ware: 'lemonade' }).ok);
  assert.equal(get(w2.state, 'person:eleanor').cents, e0 + 50);
  // closed shops do not sell
  const w3 = fresh(); act(w3, 'go', { to: 'place:cafe' }); until(w3, '17:30');
  assert.equal(act(w3, 'buy', { ware: 'coffee' }).refusal.code, 'closed');
});

test('work happens at the post: a shift cannot start from the seating area; serving takes the customer at the front of the queue', () => {
  const w = fresh();
  until(w, '07:50', 3); // Monday
  act(w, 'go', { to: 'place:cafe' });
  until(w, '08:02');
  assert.equal(act(w, 'serve').refusal.code, 'not-working');
  // from the seating area: refused, with the way to fix it
  const r0 = act(w, 'work', { to: 'org:cafe' });
  assert.equal(r0.refusal.code, 'not-at-station');
  assert.match(r0.refusal.reason, /behind the counter/);
  // the context act walks him there first
  const start = contextActs(w).find(a => a.group === 'work' && a.action?.verb === 'work');
  assert.equal(start.first.room, 'f0.counter');
  assert.ok(perform(w, start).ok);
  assert.equal(roomOf(w, LUIS), 'f0.counter');
  advance(w, 1);
  // walking away from the counter: no longer at his post, not counted as staff, cannot serve
  act(w, 'go', { to: 'place:cafe', room: 'f0.front' });
  assert.equal(act(w, 'serve').refusal.code, 'not-behind');
  assert.ok(!staffPresent(w, get(w.state, 'org:cafe'), w.state.t).some(s => s.id === LUIS));
  act(w, 'go', { to: 'place:cafe', room: 'f0.counter' });
  assert.ok(staffPresent(w, get(w.state, 'org:cafe'), w.state.t).some(s => s.id === LUIS));
  const org = get(w.state, 'org:cafe'), p = get(w.state, LUIS);
  for (let i = 0; i < 10 && !frontWaiting(w, org, LUIS); i++) advance(w, 1);
  const v = frontWaiting(w, org, LUIS);
  assert.ok(v, 'someone is queuing at 8am');
  const L0 = ledgerAt(w, org), c0 = p.cents, t0 = w.state.t;
  const r = act(w, 'serve');
  assert.ok(r.ok, JSON.stringify(r.refusal));
  assert.equal(r.event.outcome.visit, v.id);
  assert.equal(r.event.minutes, 1 + v.make, 'serving takes a minute for the order and as long as it takes to make');
  advance(w, r.event.minutes);
  const mine = org.ledger.sales.find(s => s.id === v.sale);
  assert.ok(mine.t === w.state.t && mine.by === LUIS && mine.cents === v.cents, 'paid when it is handed over');
  const paid = org.ledger.sales.filter(s => s.t > t0 && s.t <= w.state.t);
  const L1 = ledgerAt(w, org);
  assert.equal(L1.till, L0.till + paid.reduce((a, s) => a + s.cents, 0), 'the till moved by exactly the sales in the ledger');
  assert.equal(L1.customers, L0.customers + paid.length);
  advance(w, 5); // settled at the next tick: his tip is in his pocket
  assert.equal(p.cents, c0 + org.ledger.sales.filter(s => s.t > t0 && s.t <= w.state.t && s.by === LUIS).reduce((a, s) => a + s.tip, 0), 'his tips');
  assert.equal(v.by, LUIS);
});

test('a customer left waiting for the player on shift is served by someone else, and the owner notices', () => {
  const w = fresh();
  until(w, '07:55', 3);
  act(w, 'go', { to: 'place:cafe', room: 'f0.counter' });
  assert.ok(act(w, 'work', { to: 'org:cafe' }).ok);
  advance(w, 90); // stands there serving nobody
  const org = get(w.state, 'org:cafe');
  const covered = w.log.filter(e => e.verb === 'cover');
  assert.ok(covered.length > 0, 'Rosa covered for him');
  assert.ok(org.trade.visits.every(v => v.balk || v.s !== null || v.q > w.state.t - 5), 'nobody waits for ever');
});

// ---------------------------------------------------------------- persistence
test('persistent changes: furniture moved or taken, doors forced, seats taken survive save and reload; nothing stored for untouched buildings', () => {
  const w = fresh();
  assert.equal(w.state.interiors, undefined, 'nothing stored before anything changes');
  act(w, 'go', { to: 'place:cafe' }); advance(w, 1);
  assert.ok(act(w, 'take-item', { fixture: 'f0.front.chair1' }).ok);
  advance(w, 3);
  assert.ok(act(w, 'put', { item: 'holding:fx-lot-sp-n-7-f0.front.chair1', x: 300, z: 500 }).ok);
  advance(w, 1);
  assert.ok(act(w, 'sit', { fixture: 'f0.front.chair1' }).ok);
  until(w, '20:00');
  act(w, 'go', { to: 'place:street' });
  assert.ok(act(w, 'force', { to: 'place:halloran-office', door: 'd.street' }).ok);
  const saved = JSON.parse(JSON.stringify(saveCompact(w)));
  const w2 = loadCompact(saved);
  assert.equal(hash(w2), hash(w));
  const s = siteOf(w2, 'place:cafe');
  const chair = movedFixtures(w2, s).find(f => f.id === 'f0.front.chair1');
  assert.equal(chair.x, 300); assert.equal(chair.z, 500);
  assert.ok(w2.state.interiors['lot:sp-s-5'].doors['d.street'].forced);
  assert.deepEqual(Object.keys(w2.state.interiors).sort(), ['lot:sp-n-7', 'lot:sp-s-5'], 'only changed buildings are stored');
});

// ---------------------------------------------------------------- witnessing
test('witnessing: by room; through an open doorway; from the street through a shop window; not through walls', () => {
  const w = fresh();
  act(w, 'go', { to: 'place:cafe', room: 'f0.back' });
  const rosaRoom = roomOf(w, 'person:rosa');
  assert.ok(['f0.counter', 'f0.front'].includes(rosaRoom), 'Rosa is out front: ' + rosaRoom);
  // the back room's door to the counter stands open in a café: Rosa can see in from the counter
  assert.equal(sightOf(w, 'person:rosa', 'place:cafe', 'f0.back'), rosaRoom === 'f0.counter' ? 'door' : null);
  // closing it hides the back room
  get(w.state, LUIS).busyUntil = 0;
  const d = 'd.f0.counter>f0.back';
  w.state.interiors = { 'lot:sp-n-7': { doors: { [d]: { open: false } }, fx: {} } };
  assert.equal(sightOf(w, 'person:rosa', 'place:cafe', 'f0.back'), null);
  // someone out on the street sees into the café's front room, not into the kitchen
  get(w.state, 'person:eleanor').place = 'place:street';
  get(w.state, 'person:eleanor').sleepUntil = 0;
  assert.equal(sightOf(w, 'person:eleanor', 'place:cafe', 'f0.front'), 'window');
  assert.equal(sightOf(w, 'person:eleanor', 'place:cafe', 'f0.kitchen'), null);
  // nobody sees into a Victorian flat from the street
  assert.equal(sightOf(w, 'person:eleanor', 'place:delgado-flat', 'f1.parlour'), null);
});

test('placements: staff behind the counter, the cook in the kitchen, Celia at a window table, sleepers in their own beds', () => {
  const w = fresh();
  until(w, '08:10', 1); // Saturday morning
  const pl = placements(w, 'place:cafe');
  const s = siteOf(w, 'place:cafe');
  const roomKind = id => s.interior.rooms.find(r => r.id === pl.get(id)?.room)?.kind;
  if (pl.has('person:rosa')) assert.equal(roomKind('person:rosa'), 'counter');
  if (pl.has('person:tomasz')) assert.equal(roomKind('person:tomasz'), 'kitchen');
  if (pl.has('person:celia')) { const sp = pl.get('person:celia').spot; assert.ok(sp && sp.tags.includes('window'), 'Celia at a window table'); assert.equal(pl.get('person:celia').pose, 'sit'); }
  assert.ok(pl.has('person:celia') || pl.has('person:rosa'), 'someone is at the café on a Saturday morning');
  // at night the Delgados are in their own beds
  until(w, '03:00', 1);
  const home = placements(w, 'place:delgado-flat');
  assert.equal(home.get('person:rosa')?.spot?.owner, 'person:rosa');
  assert.equal(home.get('person:rosa')?.pose, 'sleep');
});

test('items inside: the renewal letter lies on Rosa\'s back-room desk and is read there; furniture acts come from the catalogue', () => {
  const w = fresh();
  const spot = holdingSpot(w, get(w.state, 'holding:renewal-letter'));
  assert.equal(spot.room, 'f0.back');
  act(w, 'go', { to: 'place:cafe' });
  assert.equal(act(w, 'read', { item: 'holding:renewal-letter' }).refusal.code, 'not-near');
  perform(w, goTo(w, 'place:cafe', LUIS, 'f0.back'));
  const fa = fixtureActs(w, spot.fixture);
  assert.ok(fa.some(a => a.action?.verb === 'read'));
  assert.ok(act(w, 'read', { item: 'holding:renewal-letter' }).ok);
  // Luis's own bed at home: sleep there
  until(w, '22:30');
  perform(w, goTo(w, 'place:delgado-flat', LUIS, 'f1.rear'));
  const bed = siteOf(w, 'place:delgado-flat').interior.fixtures.find(f => f.owner === LUIS);
  const sl = fixtureActs(w, bed.id).find(a => a.action?.verb === 'sleep');
  assert.ok(sl);
  const r = perform(w, sl);
  assert.ok(r.ok && r.event.outcome.home, 'slept at home');
  assert.equal(w.state.t % 1440, 6 * 60 + 30, 'until the morning');
});

test('nav: indoor paths reach every room of each story building from its street door, through doors and up stairs', async () => {
  const { navFor, findPath, navCacheSize } = await import('../src/interiors/nav.mjs');
  const { strangerDoor } = await import('../src/interiors/index.mjs');
  for (const p of SCENARIO.places.filter(q => q.site)) {
    const it = interiorFor(p.site.facts, p.site.hints), nav = navFor(it), sd = it.doors.find(d => d.kind === 'street');
    for (const r of it.rooms.filter(q => q.unit === (p.site.unit ?? 'u0') || q.unit === 'common')) {
      const path = findPath(nav, { x: sd.x, z: sd.z + 40, floor: 0 }, { x: (r.x0 + r.x1) >> 1, z: (r.z0 + r.z1) >> 1, floor: r.floor });
      assert.ok(path, p.id + ' → ' + r.id);
      if (r.floor > 0) assert.ok(path.some(q => q.stair), p.id + ' → ' + r.id + ' climbs a stair');
      assert.deepEqual(path, findPath(nav, { x: sd.x, z: sd.z + 40, floor: 0 }, { x: (r.x0 + r.x1) >> 1, z: (r.z0 + r.z1) >> 1, floor: r.floor }), 'deterministic');
    }
  }
  assert.ok(navCacheSize() <= 8, 'the nav cache is capped');
  // a building with no story place: the general rule says why its door stays shut
  assert.match(strangerDoor({ purpose: 'flats' }).reason, /private home/);
  assert.match(strangerDoor({ purpose: 'shop', real: 'Caffe Centro' }).reason, /Caffe Centro/);
  assert.equal(strangerDoor({ purpose: 'office' }).enter, false);
});

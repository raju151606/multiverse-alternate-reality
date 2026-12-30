// The player's side of a life world, for any view (the 3D street, a text console, automated play-throughs):
// what the player can do now (context actions and conversation acts, each a ready action to propose and
// how long to let the clock run after it), and the journal (what they know, deadlines, people, recent events).
// It only reads the world. Every act it offers goes through propose() like any other input.
import { get, list } from './store.mjs';
import { DAY, minuteOfDay, hm, whenText, dayText, clockText, relDay, dollars, weekday } from './calendar.mjs';
import { feel, feelWords, knownItems, relevance, shortName, nameOf, careFor, trait } from './people.mjs';
import { deciderFor, openOffers } from './offers.mjs';
import { activeJobs, shiftAt, asleep, intended } from './routines.mjs';
import { isOpen, openBlock, monthlyBooks } from './business.mjs';
import { stanceText, topicTitle, requestText } from './talk.mjs';
import { formatLong } from './clock.mjs';
import { propose, advance } from './world.mjs';
import { siteOf, roomOf, roomById, holdingSpot, fixtureById, movedFixtures, doorState, access, isMember, orgAt, placements, entryRoom, stationOf, atStation, busySpots } from './interiors/index.mjs';
import { ledgerAt, queueAt, frontWaiting, wareList } from './trade.mjs';
import { sellerAt } from './interiors/verbs.mjs';
import { KINDS, spotsOf } from './interiors/catalog.mjs';

const div = (a, b) => Math.trunc(a / b);
const me = world => get(world.state, world.state.player);

/** People the player could talk to now. Outdoors, everyone out on the block counts; the view narrows it by distance. */
export function reachable(world, who = world.state.player) {
  const p = get(world.state, who), t = world.state.t;
  const here = get(world.state, p.place);
  return list(world.state, 'person', q => {
    if (q.id === who || q.alive === false) return false;
    const moving = q.transit && q.transit.dep <= t && q.transit.arr > t;
    if (!moving && q.place === p.place) return true;
    if (!here?.outdoor) return false;
    if (moving) return !get(world.state, q.transit.from)?.offstage || !get(world.state, q.transit.to)?.offstage;
    return !!get(world.state, q.place)?.outdoor;
  });
}

/** What a person is doing, in a few words (for labels and the journal). */
export function doingText(world, q) {
  const t = world.state.t;
  if (asleep(world, q)) return 'asleep';
  if (q.transit && q.transit.arr > t) return 'heading to ' + (get(world.state, q.transit.to)?.short ?? nameOf(world, q.transit.to));
  if (q.shift && q.shift.until > t) return 'working';
  const pl = get(world.state, q.place);
  if (q.doing === 'work') return pl?.kind === 'shop' ? 'behind the counter' : 'at work';
  if (q.doing === 'customer') return 'having a coffee';
  if (q.place === 'place:park' || pl?.kind === 'park') return 'in the park';
  return pl?.short ?? pl?.name ?? '';
}

// ---------------------------------------------------------------- conversation acts
export function talkActs(world, target, who = world.state.player) {
  const t = world.state.t, p = get(world.state, who), q = get(world.state, target);
  const acts = [];
  const add = (group, label, action, extra = {}) => acts.push({ id: group + ':' + acts.length, group, label, action: { verb: 'converse', actor: who, to: target, by: { kind: 'player' }, ...action }, ...extra });
  add('chat', 'How are you doing?', { act: 'chat' });
  // ask about topics this person is part of, or that the player already knows something about
  const topics = world.initial.topics ?? {};
  for (const key of Object.keys(topics).sort()) {
    const tp = topics[key];
    if (!(tp.involves ?? []).includes(target) && !knownItems(world, who, k => k.topic === key).length) continue;
    add('ask', 'Ask about ' + tp.title, { act: 'ask', topic: key });
  }
  // tell what they might not know and would care about (not what they told you, not what you made up for someone else)
  const tellable = knownItems(world, who, k => k.via?.[who] !== target && k.shareable !== false && !(k.lie && k.liar !== who) && k.owner !== target && !(k.toldTo ?? []).includes(target))
    .filter(k => relevance(world, target, k) >= 30 || (topics[k.topic]?.involves ?? []).includes(target))
    .filter(k => k.lie || !(k.about ?? []).includes(target)) // not news to them about themselves
    .sort((a, b) => (b.weight ?? 10) - (a.weight ?? 10) || b.t - a.t || (a.id < b.id ? -1 : 1)).slice(0, 7);
  for (const k of tellable) add('tell', 'Tell: ' + k.claim, { act: 'tell', knowledge: k.id });
  // persuade toward stances on the matters this person decides or oversees
  for (const s of stancesFor(world, who, target)) add('persuade', 'Persuade ' + q.short + ' to ' + stanceText(world, s.key, s.sign), { act: 'persuade', party: s.key, sign: s.sign });
  // requests
  for (const r of requestsFor(world, who, target)) add('request', r.label, { act: 'request', ...r.args });
  // money for the business they run, if the player cares about it
  for (const org of list(world.state, 'organisation', o => o.business && deciderFor(world, o.id) === target && careFor(world, who, o.id) >= 50)) {
    for (const c of [50000, 150000].filter(c => p.cents >= c)) add('give', 'Offer ' + dollars(c, true) + ' of your savings for ' + (org.short ?? org.name), { act: 'give', cents: c, party: org.id });
  }
  // stories (lies) this person could be told
  for (const c of (world.initial.claims ?? []).filter(c => (c.to ?? []).includes(target))) add('lie', 'Lie: "' + c.text + '"', { act: 'lie', claim: c.id });
  // leverage: their own secrets the player has found out
  for (const k of knownItems(world, who, k => k.owner === target && (k.sens ?? 0) >= 50 && !k.lie)) {
    const key = threatStance(world, who, target);
    if (key) add('threaten', 'Threaten to spread it ("' + k.claim + '") unless ' + q.short + ' will ' + stanceText(world, key, 1), { act: 'threaten', knowledge: k.id, party: key, sign: 1 });
  }
  // show something the player holds
  for (const it of list(world.state, 'holding', h => h.holder === who && (h.contains ?? []).length)) add('show', 'Show ' + q.short + ' ' + it.name, { act: 'show', item: it.id });
  // a job interview, at its time and place
  const org = list(world.state, 'organisation', o => o.opening && o.opening.manager === target)[0];
  const ap = org?.opening.applicants.find(a => a.who === who);
  if (ap && ap.stage === 'invited' && t >= ap.at - 30 && t <= ap.at + 60 && p.place === org.place) {
    add('interview', 'Do the interview, straight', { act: 'interview', approach: 'honest' });
    add('interview', 'Do the interview, and oversell yourself', { act: 'interview', approach: 'oversell' });
  }
  return acts;
}

function stancesFor(world, who, target) {
  const out = [], seen = new Set();
  const push = (key, sign) => { if (!seen.has(key + sign)) { seen.add(key + sign); out.push({ key, sign }); } };
  for (const o of openOffers(world, o => o.kind === 'lease' && o.knowledge && knownItems(world, who, k => k.offer === o.id || k.id === o.knowledge).length)) {
    const landlord = get(world.state, o.landlord ?? o.from), tenant = o.tenant ?? o.to;
    const judge = deciderFor(world, landlord.id) === target || (landlord.authority?.[target] ?? 0) > 0;
    if (judge && careFor(world, who, tenant) >= 50) { push('tenant:' + tenant, 1); push('fair:' + o.premises, 1); }
    if (judge && careFor(world, who, tenant) < 50) push('tenant:' + tenant, -1);
    if (deciderFor(world, tenant) === target) push('stay:' + o.premises, 1);
  }
  if (trait(world, target, 'investor') >= 50) for (const org of list(world.state, 'organisation', o => o.business && careFor(world, who, o.id) >= 50)) push('invest:' + org.id, 1);
  return out.slice(0, 5);
}

function threatStance(world, who, target) {
  return stancesFor(world, who, target)[0]?.key ?? null;
}

function requestsFor(world, who, target) {
  const out = [], p = get(world.state, who), q = get(world.state, target);
  if (trait(world, target, 'investor') >= 50) for (const org of list(world.state, 'organisation', o => o.business && careFor(world, who, o.id) >= 50)) out.push({ label: 'Ask ' + q.short + ' to put money into ' + (org.short ?? org.name), args: { request: 'invest', party: org.id } });
  if (feel(world, target, who).like >= 50 && q.cents >= 300000) out.push({ label: 'Ask ' + q.short + ' to lend you some money', args: { request: 'loan' } });
  for (const it of list(world.state, 'holding', h => h.holder === target && h.guard !== undefined)) out.push({ label: 'Ask to borrow ' + it.name, args: { request: 'lend-item', item: it.id } });
  // ask them to write to an authority the player knows of, for a business the player cares about
  for (const org of list(world.state, 'organisation', o => o.authority)) {
    for (const auth of Object.keys(org.authority).sort()) {
      if (auth === target || auth === who || org.authority[auth] <= 1) continue;
      if (!knownItems(world, who, k => (k.about ?? []).includes(auth)).length) continue;
      for (const biz of list(world.state, 'organisation', o => o.business && careFor(world, who, o.id) >= 50 && o.owner !== target)) {
        if (feel(world, target, who).like < 30) continue;
        out.push({ label: 'Ask ' + q.short + ' to write to ' + shortName(world, auth) + ' asking to keep ' + (biz.short ?? biz.name), args: { request: 'appeal', item: auth, party: 'tenant:' + biz.id } });
      }
    }
  }
  // the player's employer
  for (const j of activeJobs(p)) {
    const org = get(world.state, j.org);
    if (org.owner !== target) continue;
    out.push({ label: 'Tell ' + q.short + ' you are quitting ' + (org.short ?? org.name), args: { request: 'quit', party: org.id } });
    out.push({ label: 'Ask for tomorrow off', args: { request: 'excuse', party: org.id } });
    out.push({ label: 'Ask for a raise', args: { request: 'raise', party: org.id } });
  }
  return out;
}

// ---------------------------------------------------------------- context actions
/** Things to do here that are not conversations: work, rest, sleep, read, take, travel, answer offers. */
export function contextActs(world, who = world.state.player) {
  const t = world.state.t, p = get(world.state, who), place = get(world.state, p.place);
  const acts = [];
  const add = (group, label, action, advance = 0, extra = {}) => acts.push({ id: group + ':' + acts.length, group, label, action: action ? { by: { kind: 'player' }, actor: who, ...action } : null, advance, ...extra });
  // work
  for (const j of activeJobs(p)) {
    const org = get(world.state, j.org);
    if (org.place !== p.place || (j.starts && t < j.starts)) continue;
    const st = stationOf(world, who, org.id);
    const atPost = !st || st.rooms.includes(roomOf(world, who));
    const toPost = st && !atPost ? { verb: 'go', to: org.place, room: st.room } : null;
    if (p.shift && p.shift.org === org.id && p.shift.until > t) {
      if (!atPost) add('work', 'Go back ' + st.words, toPost, 1, { station: st.room });
      else {
        // the hours go by with him serving whoever comes (trade.mjs gives him customers like any other server)
        // (a job with customers: serving whoever comes; any other job: the hours just go by)
        const h = Math.min(t + 60, p.shift.until), serves = org.business && st?.kind === 'serve';
        add('work', 'Work for an hour', serves ? { verb: 'serve', until: h } : null, h - t, { station: st?.room ?? null });
        add('work', 'Work to the end of the shift (' + clockText(p.shift.until) + ')', serves ? { verb: 'serve', until: p.shift.until } : null, p.shift.until - t, { station: st?.room ?? null });
      }
      add('work', 'Stop working', { verb: 'stop-work' });
      continue;
    }
    if (org.business && !isOpen(org, t)) {
      // before opening, with a shift about to start: wait for the door to open, then start
      const sh = shiftAt(world, j, t + 30), opens = sh ? openBlock(org, t + 30)?.from : null;
      if (sh && opens > t && opens <= t + 30) add('work', 'Wait until ' + clockText(opens) + ' and start your shift (until ' + clockText(sh.to) + ')', { verb: 'work', to: org.id, until: sh.to }, 0, { waitFirst: opens - t, waitUntil: opens, first: toPost, station: st?.room ?? null });
      continue;
    }
    const sh = shiftAt(world, j, t) ?? shiftAt(world, j, t + 30);
    const until = sh ? sh.to : org.business ? openBlock(org, t).to : t + 9 * 60;
    // work is done at the post: the act walks there first (a view that walks does it on foot)
    add('work', (sh ? 'Start your shift' : 'Help out') + (toPost ? ' ' + st.words : '') + ' (until ' + clockText(until) + ')', { verb: 'work', to: org.id, until }, 0, { first: toPost, station: st?.room ?? null });
  }
  // the till
  for (const org of list(world.state, 'organisation', o => o.place === p.place && o.till !== undefined && o.owner !== who)) {
    for (const c of [2000, 5000, 10000]) if (org.till >= c) add('till', 'Take ' + dollars(c, true) + ' from the till', { verb: 'take-till', from: org.id, cents: c });
  }
  // things lying here
  const myRoom = roomOf(world, who);
  for (const it of list(world.state, 'holding', h => h.holder === p.place && (!holdingSpot(world, h) || holdingSpot(world, h).room === myRoom))) {
    if ((it.contains ?? []).some(k => !knownItems(world, who, x => x.id === k).length)) add('item', 'Read ' + it.name, { verb: 'read', item: it.id }, 0, { notice: it.notice });
    if (it.owner !== who) add('item', 'Take ' + it.name, { verb: 'take-item', item: it.id }, 0, { notice: it.notice });
  }
  for (const it of list(world.state, 'holding', h => h.holder === who && (h.contains ?? []).some(k => !knownItems(world, who, x => x.id === k).length))) add('item', 'Read ' + it.name, { verb: 'read', item: it.id });
  // buying: whoever sells here, if they are open and someone is there to serve
  const seller = sellerAt(world, p.place);
  if (seller && (!seller.business || isOpen(seller, t)) && !(p.shift && p.shift.org === seller.id && p.shift.until > t)) {
    for (const w of seller.sells) if (p.cents >= w.cents) add('buy', 'Buy ' + w.name + ' (' + dollars(w.cents) + ')', { verb: 'buy', ware: w.id }, 0);
  }
  // on a shift behind a counter: serve the next customer yourself
  if (p.shift && p.shift.until > t && get(world.state, p.shift.org)?.business && get(world.state, p.shift.org).place === p.place && siteOf(world, p.place) && atStation(world, who, p.shift.org)) {
    const org = get(world.state, p.shift.org), v = frontWaiting(world, org, who);
    if (v) add('work', 'Serve the next customer (' + wareList(org, v.wares) + ')', { verb: 'serve' }, 0, { visit: v.id });
  }
  // furniture in the room: sit down, get up
  if (p.seat) add('rest', 'Get up', { verb: 'stand' }, 0);
  else if (myRoom) {
    const busy = busySpots(world, p.place, who);
    const seat = movedFixtures(world, siteOf(world, p.place)).find(f => f.room === myRoom && !f.broken && spotsOf(f).some(s => s.k === 'sit' && !busy.has(s.id)));
    if (seat) add('rest', 'Sit down (' + KINDS[seat.kind].name + ')', { verb: 'sit', fixture: seat.id }, 0);
  }
  // offers waiting for the player's answer
  for (const o of openOffers(world, o => deciderFor(world, o.to) === who && knownItems(world, who, k => k.id === o.knowledge).length)) {
    add('offer', 'Accept: ' + o.gives, { verb: 'respond', offer: o.id, answer: 'accept' });
    add('offer', 'Turn down: ' + o.gives, { verb: 'respond', offer: o.id, answer: 'decline' });
  }
  // rest and sleep
  const nextMorning = (() => { let m = t - minuteOfDay(t) + hm('06:30'); if (m <= t + 60) m += DAY; return m; })();
  if (p.place === p.home) add('rest', 'Sleep until ' + clockText(nextMorning) + ' (' + dayText(nextMorning) + ')', { verb: 'sleep', until: nextMorning }, nextMorning - t);
  if (place?.kind === 'park') add('rest', 'Sit on a bench for an hour', null, 60);
  add('rest', 'Wait 15 minutes', null, 15);
  add('rest', 'Wait an hour', null, 60);
  // travel beyond the block (and back)
  if (place?.offstage) add('travel', 'Head back to South Park', { verb: 'travel', to: 'place:street' }, 'travel');
  else if (place?.outdoor) {
    const known = new Set(knownItems(world, who, k => k.unlocks).flatMap(k => k.unlocks));
    for (const pl of list(world.state, 'place', x => x.offstage && (known.has(x.id) || (x.residents ?? []).includes(who)))) {
      add('travel', (pl.gateway === 'bus' ? 'Take the bus to ' : 'Walk to ') + (pl.name) + ' (' + ((pl.walk ?? 0) + (place.walk ?? 0)) + ' min)', { verb: 'travel', to: pl.id }, 'travel', { gateway: pl.gateway });
    }
    for (const j of activeJobs(p)) {
      const org = get(world.state, j.org);
      if (!get(world.state, org.place)?.offstage || (j.starts && t < j.starts)) continue;
      const sh = shiftAt(world, j, t + 20);
      if (sh) add('travel', 'Go to work at ' + (org.short ?? org.name), { verb: 'travel', to: org.place }, 'travel');
    }
  }
  return acts;
}

// ---------------------------------------------------------------- the journal
export function journal(world, who = world.state.player) {
  const t = world.state.t, p = get(world.state, who);
  const topics = world.initial.topics ?? {};
  const known = knownItems(world, who, k => !(k.lie && k.liar !== who));
  // situations: what the player knows, by topic
  const byTopic = {};
  for (const k of known) (byTopic[k.topic ?? 'other'] ??= []).push(k);
  const situations = Object.keys(byTopic).sort((a, b) => Math.max(...byTopic[b].map(k => k.weight ?? 10)) - Math.max(...byTopic[a].map(k => k.weight ?? 10)) || (a < b ? -1 : 1))
    .map(key => ({ topic: key, title: topicTitle(world, key), facts: byTopic[key].sort((a, b) => (a.t ?? 0) - (b.t ?? 0) || (a.id < b.id ? -1 : 1)).map(k => ({ id: k.id, text: k.claim, lie: !!k.lie, when: k.t ?? null, via: k.via?.[who] ? shortName(world, k.via[who]) : null })) }));
  // deadlines and appointments the player knows of
  const deadlines = [];
  for (const o of list(world.state, 'offer', o => known.some(k => k.offer === o.id || k.id === o.knowledge))) {
    if (o.status !== 'open') continue;
    if (o.deadline !== undefined) deadlines.push({ at: o.deadline, text: deciderLine(world, o, who), rel: relDay(t, o.deadline) });
  }
  for (const k of known.filter(k => k.appointment && k.appointment.at > t - 60)) deadlines.push({ at: k.appointment.at, text: 'Interview with ' + shortName(world, k.appointment.with) + ' at ' + nameOf(world, k.appointment.place), rel: relDay(t, k.appointment.at) });
  for (const j of activeJobs(p)) {
    const sh = shiftNext(world, j, t);
    if (sh) deadlines.push({ at: sh.from, text: 'Your shift at ' + shortName(world, j.org) + ', ' + clockText(sh.from) + '–' + clockText(sh.to), rel: relDay(t, sh.from), shift: true });
  }
  deadlines.sort((a, b) => a.at - b.at);
  // people and how they feel about the player
  const people = list(world.state, 'person', q => q.id !== who).map(q => {
    const f = feel(world, q.id, who), w = feelWords(f);
    return { id: q.id, name: q.name, short: q.short, role: q.role, trust: f.trust, like: f.like, words: w.warmth + '; ' + w.faith, doing: doingText(world, q), close: feel(world, who, q.id).like };
  }).sort((a, b) => b.close - a.close || (a.name < b.name ? -1 : 1)); // the people closest to the player first
  // recent things the player saw, heard or did
  const recent = list(world.state, 'memory', m => m.owner === who).sort((a, b) => b.t - a.t || (a.id < b.id ? 1 : -1)).slice(0, 14).map(m => ({ t: m.t, when: whenText(m.t), text: m.summary, kind: m.kind }));
  const jobs = activeJobs(p).map(j => ({ org: nameOf(world, j.org), role: j.role, pay: j.wageCents ? dollars(j.wageCents) + ' an hour' : dollars(j.salaryCents * 12, true) + ' a year', starts: j.starts && j.starts > t ? dayText(j.starts) : null }));
  return { now: formatLong(t), money: p.cents, moneyText: dollars(p.cents), energy: p.energy, mood: p.mood ?? 60, place: nameOf(world, p.place), situations, deadlines, people, recent, jobs };
}

function shiftNext(world, j, from) {
  for (let m = from - (from % 30); m < from + 3 * DAY; m += 30) { const s = shiftAt(world, j, m); if (s && s.to > from) return s; }
  return null;
}

function deciderLine(world, o, who) {
  const d = deciderFor(world, o.to);
  const dn = d === who ? 'You' : shortName(world, d);
  const verb = d === who ? 'must answer' : 'must answer';
  return dn + ' ' + verb + ' ' + shortName(world, o.by ?? o.from) + ' about ' + o.gives + ' by ' + whenText(o.deadline);
}

/** The café (or any business) as the player sees it while there: today's trade so far. */
export function businessNow(world, orgId, at = world.state.t) {
  const org = get(world.state, orgId);
  if (!org?.business) return null;
  // one ledger: the till, the day's takings and customers as of minute `at` (a view's clock may run a little ahead)
  const L = ledgerAt(world, org, at);
  return { name: org.name, open: isOpen(org, world.state.t), customers: L.customers, takings: L.takings, till: L.till, tips: L.tips, reputation: org.reputation ?? 0, queue: queueAt(world, org, at).length };
}

// ---------------------------------------------------------------- doing things
/** Proposes an act's action (if any) and lets the clock run for as long as it takes. Returns the result. */
export function perform(world, act) {
  if (act.waitFirst > 0) advance(world, act.waitFirst);
  if (act.first) { const g = propose(world, { by: { kind: 'player' }, actor: act.action?.actor ?? world.state.player, ...act.first }); if (!g.ok) return g; }
  const r = act.action ? propose(world, act.action) : null;
  const took = r?.ok ? r.event.minutes ?? 0 : 0;
  const run = act.advance === 'travel' ? took : Math.max(act.advance ?? 0, took);
  if (run > 0) advance(world, run);
  return r;
}

/** The act that takes the player to a place: a few steps on the block, or a journey off it. */
export function goTo(world, place, who = world.state.player, room) {
  const p = get(world.state, who);
  if (p.place === place && (!room || roomOf(world, who) === room)) return null;
  if (room && !get(world.state, place)?.offstage) return { id: 'go', group: 'move', label: 'Go to ' + (roomById(siteOf(world, place), room)?.name ?? nameOf(world, place)), action: { verb: 'go', actor: who, to: place, room, by: { kind: 'player' } }, advance: 1 };
  const off = get(world.state, place)?.offstage || get(world.state, p.place)?.offstage;
  if (!off) return { id: 'go', group: 'move', label: 'Go to ' + nameOf(world, place), action: { verb: 'go', actor: who, to: place, by: { kind: 'player' } }, advance: 1 };
  return { id: 'travel', group: 'travel', label: 'Travel to ' + nameOf(world, place), action: { verb: 'travel', actor: who, to: place, by: { kind: 'player' } }, advance: 'travel' };
}

/** Steps within the block a text interface can offer (the 3D view walks instead). */
export function moveActs(world, who = world.state.player) {
  const p = get(world.state, who);
  const site = siteOf(world, p.place), here = roomOf(world, who);
  const rooms = [];
  if (site && here) for (const d of site.interior.doors) {
    const o = d.a === here ? d.b : d.b === here ? d.a : null;
    if (o && o !== 'outside' && site.rooms.has(o) && !rooms.some(r => r.action.room === o)) rooms.push(goTo(world, p.place, who, o));
  }
  if (get(world.state, p.place)?.offstage) return rooms;
  return [...rooms, ...outsideMoves(world, who)];
}
function outsideMoves(world, who) {
  const p = get(world.state, who);
  return list(world.state, 'place', pl => !pl.offstage && pl.id !== p.place && (!pl.private || (pl.residents ?? []).includes(who) || (pl.residents ?? []).some(r => feel(world, r, who).like >= 40)))
    .map(pl => goTo(world, pl.id, who));
}

// ---------------------------------------------------------------- things in a room (for views that walk)
/** What can be done with one fixture by someone standing at it: acts like contextActs gives. */
export function fixtureActs(world, fixtureId, who = world.state.player) {
  const t = world.state.t, p = get(world.state, who), site = siteOf(world, p.place);
  const f = site && fixtureById(world, site, fixtureId);
  if (!f) return [];
  const k = KINDS[f.kind], acts = [];
  const add = (group, label, action, adv = 0, extra = {}) => acts.push({ id: group + ':' + acts.length, group, label, action: action ? { by: { kind: 'player' }, actor: who, ...action } : null, advance: adv, ...extra });
  const uses = k.uses ?? [];
  if (uses.includes('sleep') && p.place === p.home) {
    let m = t - minuteOfDay(t) + hm('06:30'); if (m <= t + 60) m += DAY;
    add('rest', 'Sleep until ' + clockText(m) + ' (' + dayText(m) + ')', { verb: 'sleep', until: m, fixture: f.id }, m - t, { sit: f.id });
  }
  if (uses.includes('sit') || uses.includes('sleep')) add('rest', (uses.includes('sleep') ? 'Sit on ' : 'Sit on ') + k.name, { verb: 'sit', fixture: f.id });
  if (uses.includes('use')) add('use', useLabel(f.kind), { verb: 'use', fixture: f.id });
  if (uses.includes('open')) {
    const open = (world.state.interiors?.[site.building]?.fx?.[f.id]?.open) ?? false;
    add('use', (open ? 'Close ' : 'Open ') + k.name, { verb: open ? 'close' : 'open', fixture: f.id });
  }
  if (k.portable) add('item', 'Pick up ' + k.name, { verb: 'take-item', fixture: f.id });
  for (const it of list(world.state, 'holding', h => h.holder === p.place && holdingSpot(world, h)?.fixture === f.id)) {
    if ((it.contains ?? []).some(x => !knownItems(world, who, y => y.id === x).length)) add('item', 'Read ' + it.name, { verb: 'read', item: it.id }, 0, { notice: it.notice });
    if (it.owner !== who) add('item', 'Take ' + it.name, { verb: 'take-item', item: it.id }, 0, { notice: it.notice });
  }
  for (const it of list(world.state, 'holding', h => h.holder === who && !h.fixture)) add('item', 'Put ' + it.name + ' down here', { verb: 'put', item: it.id, fixture: f.id });
  if (f.tags.includes('counter') || f.tags.includes('till')) for (const a of contextActs(world, who).filter(a => a.group === 'buy' || a.group === 'till' || (a.group === 'work' && a.action?.verb === 'serve'))) acts.push(a);
  return acts;
}
const useLabel = kind => ({ espresso: 'Pull yourself an espresso', tv: 'Watch television for half an hour', sink: 'Wash your hands', basin: 'Wash your hands', toilet: 'Use the toilet', 'water-cooler': 'Have a cup of water', crt: 'Use the computer', desk: 'Sit and work at the desk', copier: 'Make a copy', foosball: 'Play a game of foosball' })[kind] ?? 'Use it';

/** A door as a person standing at it sees it: { locked, reason, acts } (locked doors say why, and offer force). */
export function doorActs(world, placeId, doorId, who = world.state.player) {
  const site = siteOf(world, placeId), p = get(world.state, who);
  const d = site?.interior.doors.find(x => x.id === doorId);
  if (!d) return null;
  const ds = doorState(world, site, d);
  const acts = [];
  const add = (group, label, action, extra = {}) => acts.push({ id: group + ':' + acts.length, group, label, action: { by: { kind: 'player' }, actor: who, ...action }, advance: 0, ...extra });
  const inside = p.place === placeId;
  const target = inside ? (d.a === roomOf(world, who) ? d.b : d.a) : d.a;
  const acc = target === 'outside' ? { enter: true, lawful: true } : access(world, who, placeId, target, inside ? roomOf(world, who) : 'outside');
  // a key opens this place's own doors, not a neighbour's in the same building
  const own = r => r === 'outside' || site.rooms.has(r);
  const key = isMember(world, who, placeId) && own(d.a) && own(d.b);
  if (target === 'outside') add('move', 'Go out', { verb: 'go', to: get(world.state, placeId)?.offstage ? placeId : 'place:street' }, { leave: true });
  else if (acc.enter) add('move', 'Go into ' + roomById(site, target).name + (acc.lawful === false ? ' (you have no business there)' : ''), { verb: 'go', to: placeId, room: target }, { unlawful: acc.lawful === false });
  if (ds.locked && key) add('door', 'Unlock the door', { verb: 'unlock', to: placeId, door: d.id });
  if (!ds.locked && key && !ds.forced && d.kind !== 'open') add('door', 'Lock the door', { verb: 'lock', to: placeId, door: d.id });
  if (ds.locked && !key && !acc.enter) add('door', 'Force the lock', { verb: 'force', to: placeId, door: d.id }, { unlawful: true });
  return { locked: ds.locked && !acc.enter, forced: ds.forced, reason: acc.enter ? null : acc.reason, lawful: acc.lawful !== false, to: target, acts };
}

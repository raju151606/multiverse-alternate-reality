// Outcomes of the life verbs (rules in rules-life.mjs): go, travel, sleep, work, stop-work, converse,
// take-till, take-item, read, respond. Same contract as actions.mjs: { outcome, after(event) }.
import { get, list, sortedSet } from './store.mjs';
import { chance } from './rng.mjs';
import { converse } from './talk.mjs';
import { accept, decline, deciderFor } from './offers.mjs';
import { activeJobs } from './routines.mjs';
import { openBlock } from './business.mjs';
import { newKnowledge, hear, memory, nameOf, P, moodShift } from './people.mjs';
import { dollars, dayText } from './calendar.mjs';
import { siteOf, entryRoom, access, witnessesOf, roomOf } from './interiors/index.mjs';
import { takeFixture, discoverChanges } from './interiors/verbs.mjs';

function arrive(world, p, to) {
  const from = p.place;
  p.place = to;
  delete p.seat; delete p.room;
  discoverChanges(world, p.id, to);
  if (p.shift && get(world.state, p.shift.org)?.place !== to) p.shift = null;
  const pl = get(world.state, to);
  if (pl?.private) { pl.visitors = [...(pl.visitors ?? []), { who: p.id, t: world.state.t }].slice(-12); }
  return from;
}

/** People who could see `p` where they stand: the same room, through an open doorway or a shop window
 *  (interiors), or simply the same place where there is no interior. */
function seers(world, p) {
  if (!siteOf(world, p.place)) return list(world.state, 'person', q => q.place === p.place && q.id !== p.id && q.alive !== false);
  return witnessesOf(world, p.id).map(x => get(world.state, x.id));
}

export const LIFE_OUTCOMES = {
  go(world, a, rule) {
    const p = get(world.state, a.actor);
    const site = siteOf(world, a.to);
    // permission is decided before moving (locks were checked by canEnterRoom; this is whether it is lawful)
    const acc = site ? access(world, a.actor, a.to, a.room) : { lawful: true };
    const fromRoom = p.place === a.to ? roomOf(world, p.id) : null;
    const from = p.place === a.to ? p.place : arrive(world, p, a.to);
    p.transit = null;
    delete p.seat;
    if (!site) return { outcome: { from, to: a.to } };
    p.room = a.room ?? entryRoom(site);
    const R = rule.params ?? {};
    const lawful = acc.lawful !== false;
    const witnesses = lawful ? [] : witnessesOf(world, p.id, p.room).map(x => {
      const pl = get(world.state, a.to), staff = (pl.residents ?? []).includes(x.id) ? R.residentNotices : activeJobs(get(world.state, x.id)).some(j => get(world.state, j.org)?.place === a.to) ? R.staffNotices : R.otherNotices;
      return { id: x.id, through: x.through, noticed: chance(world.state, 'witness', ...(staff ?? [1, 3])) };
    });
    return {
      outcome: { from, to: a.to, room: p.room, fromRoom, lawful, ...(lawful ? {} : { witnesses }) },
      after(ev) {
        if (lawful) return;
        const pl = get(world.state, a.to);
        const s = p.name + ' was somewhere they had no business: ' + (site.interior.rooms.find(r => r.id === p.room)?.name ?? 'a room') + ' at ' + nameOf(world, a.to) + '.';
        const noticed = witnesses.filter(w => w.noticed);
        if (!noticed.length) return;
        const k = newKnowledge(world, { topic: 'things', claim: s, evidenceOf: ev.id, about: [a.actor, a.to], knownBy: [], sens: 20, impact: { blame: a.actor, victims: sortedSet([...(pl.residents ?? []), ...list(world.state, 'organisation', o => o.place === a.to).map(o => o.owner).filter(Boolean)]), severity: 10, confessedPct: 60 }, worry: 20 });
        for (const w of noticed) { hear(world, w.id, k.id, null, 'saw', ev); memory(world, w.id, ev, 'saw-trespass', s, [a.actor, a.to], 4); }
        ev.outcome.evidence = k.id;
      },
    };
  },

  travel(world, a, rule) {
    const p = get(world.state, a.actor);
    const minutes = p.busyUntil - world.state.t;
    const from = arrive(world, p, a.to);
    p.transit = { from, to: a.to, dep: world.state.t, arr: world.state.t + minutes };
    return { outcome: { from, to: a.to, minutes } };
  },

  sleep(world, a) {
    const p = get(world.state, a.actor);
    p.sleepUntil = p.busyUntil;
    p.shift = null;
    if (a.fixture && siteOf(world, p.place)) p.seat = { place: p.place, spot: a.fixture + '#0', fixture: a.fixture };
    return { outcome: { until: p.sleepUntil, at: p.place, home: p.place === p.home } };
  },

  work(world, a) {
    const p = get(world.state, a.actor);
    const org = get(world.state, a.to);
    const job = activeJobs(p).find(j => j.org === a.to);
    const close = org.business ? openBlock(org, world.state.t).to : world.state.t + 9 * 60;
    const until = Math.min(a.until ?? close, close);
    p.shift = { org: a.to, from: world.state.t, until, salaried: !!job.dayCents };
    return { outcome: { org: a.to, until } };
  },

  'stop-work'(world, a) {
    const p = get(world.state, a.actor);
    const was = p.shift;
    p.shift = null;
    return { outcome: { org: was?.org ?? null } };
  },

  converse(world, a) { return converse(world, a); },

  'take-till'(world, a, rule) {
    const taker = get(world.state, a.actor), org = get(world.state, a.from);
    org.till -= a.cents; taker.cents += a.cents;
    const R = rule.params;
    const witnesses = seers(world, taker).map(p => {
      const staff = p.id === org.owner ? R.ownerNotices : activeJobs(p).some(j => j.org === org.id) ? R.staffNotices : R.customerNotices;
      // on a shift you are behind the counter anyway; reaching over it is more conspicuous
      const extra = taker.shift && taker.shift.org === org.id ? 0 : R.offShiftExtra;
      return { id: p.id, owner: p.id === org.owner, noticed: chance(world.state, 'witness', staff[0] + extra, staff[1] + extra) };
    });
    return {
      outcome: { from: org.id, cents: a.cents, witnesses },
      after(ev) {
        const s = taker.name + ' took ' + dollars(a.cents) + ' from the till at ' + org.name + ' (' + dayText(world.state.t) + ').';
        memory(world, a.actor, ev, 'took', s, [org.id], 5);
        const noticed = witnesses.filter(w => w.noticed);
        if (!noticed.length) return;
        const sev = Math.min(60, R.severityBase + Math.trunc(a.cents / R.severityPerCents));
        const k = newKnowledge(world, { topic: 'till', claim: s, evidenceOf: ev.id, about: [a.actor, org.id], knownBy: [], sens: 35, impact: { blame: a.actor, victims: sortedSet([org.id, org.owner]), severity: sev, confessedPct: 40 }, worry: 40 });
        for (const w of noticed) { hear(world, w.id, k.id, null, 'saw', ev); memory(world, w.id, ev, w.owner ? 'was-robbed' : 'saw-theft', s, [a.actor, org.id], w.owner ? 8 : 6); if (w.owner) moodShift(world, w.id, -15); }
        ev.outcome.evidence = k.id;
      },
    };
  },

  'take-item'(world, a, rule) {
    if (a.fixture && !a.item) return takeFixture(world, a, rule);
    const taker = get(world.state, a.actor), it = get(world.state, a.item);
    const from = it.holder, owner = it.owner;
    it.holder = a.actor;
    const R = rule.params;
    const witnesses = seers(world, taker)
      .map(p => ({ id: p.id, owner: p.id === owner, noticed: chance(world.state, 'witness', ...(p.id === owner ? R.ownerNotices : R.bystanderNotices)) }));
    return {
      outcome: { item: it.id, from, owner, witnesses },
      after(ev) {
        it.lastEvent = ev.id; it.takenAt = world.state.t; it.takenBy = a.actor;
        const s = taker.name + ' took ' + it.name + ' from ' + nameOf(world, taker.place) + '.';
        memory(world, a.actor, ev, 'took', s, [owner, it.id], 5);
        const noticed = witnesses.filter(w => w.noticed);
        if (!noticed.length) return;
        const k = newKnowledge(world, { topic: it.topic ?? 'things', claim: s, evidenceOf: ev.id, about: [a.actor, owner, it.id], knownBy: [], sens: 30, impact: { blame: a.actor, victims: [owner], severity: R.severity, confessedPct: 50 }, worry: 40 });
        for (const w of noticed) { hear(world, w.id, k.id, null, 'saw', ev); memory(world, w.id, ev, w.owner ? 'was-robbed' : 'saw-theft', s, [a.actor, owner], 7); }
        ev.outcome.evidence = k.id;
      },
    };
  },

  read(world, a) {
    const p = get(world.state, a.actor), it = get(world.state, a.item);
    const learned = [];
    for (const kid of it.contains ?? []) if (hear(world, p.id, kid, it.owner, 'read').learned) learned.push(kid);
    return {
      outcome: { item: it.id, learned },
      after(ev) { if (learned.length) memory(world, p.id, ev, 'read', 'Read ' + it.name + ': ' + learned.map(k => get(world.state, k).claim).join(' '), [it.id, ...learned], 5); },
    };
  },

  respond(world, a) {
    const o = get(world.state, a.offer);
    return {
      outcome: { offer: o.id, answer: a.answer },
      after(ev) { if (a.answer === 'accept') accept(world, o, a.actor, [ev.id]); else decline(world, o, a.actor, [ev.id]); },
    };
  },
};

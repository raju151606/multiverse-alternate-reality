// Checks and outcomes for the interior verbs (rules in rules-life.mjs): moving between rooms (go with a room),
// buy, serve, sit, stand, use, open, close, lock, unlock, force, put, and taking portable furniture.
// None of them names a place: a seller is any organisation or person with a price list (`sells`), a door is any
// door the generator made, a chair any fixture with a sitting spot. Changes to a building are saved under
// state.interiors[building] and nowhere else, so an unchanged building costs nothing to save.
import { get, list, put, sortedSet } from '../store.mjs';
import { nextId } from '../ids.mjs';
import { chance } from '../rng.mjs';
import { append } from '../log.mjs';
import { activeJobs } from '../routines.mjs';
import { isOpen } from '../business.mjs';
import { newKnowledge, hear, memory, nameOf, adjust, moodShift, clamp } from '../people.mjs';
import { dollars, DAY } from '../calendar.mjs';
import { KINDS, spotsOf } from './catalog.mjs';
import {
  siteOf, roomById, entryRoom, access, roomOf, changes, changesOf, doorState, fixtureById, movedFixtures,
  isMember, orgAt, witnessesOf, sightOf, placements,
} from './index.mjs';

const refuse = (code, reason) => ({ code, reason });
const me = (w, a) => get(w.state, a.actor);
const hereSite = (w, a) => siteOf(w, a.to ?? me(w, a).place);
/** Who sells here: an organisation at this place with a price list, or a person standing here with one. */
export function sellerAt(world, placeId) {
  return list(world.state, 'organisation', o => o.place === placeId && o.sells)[0] ?? list(world.state, 'person', p => p.place === placeId && p.sells)[0] ?? null;
}
export const wareOf = (seller, id) => (seller?.sells ?? []).find(x => x.id === id) ?? null;

/** The door a person is next to: one of their room's doors, or (outdoors) a building's street or back door. */
function doorFor(w, a) {
  const site = siteOf(w, a.to), p = me(w, a);
  if (!site) return null;
  const d = site.interior.doors.find(x => x.id === a.door);
  if (!d) return null;
  if (p.place === a.to) { const r = roomOf(w, p.id); return d.a === r || d.b === r ? { site, d } : null; }
  return d.b === 'outside' && get(w.state, p.place)?.outdoor ? { site, d } : null;
}

export const INTERIOR_CHECKS = {
  notAlreadyInRoom(w, a) {
    const p = me(w, a);
    if (p.place !== a.to) return null;
    if (a.room && siteOf(w, a.to) && a.room !== roomOf(w, p.id)) return null;
    return refuse('already-there', 'Already there.');
  },
  canEnterRoom(w, a) {
    const r = access(w, a.actor, a.to, a.room);
    return r.enter ? null : refuse(r.code, r.reason);
  },
  sellerHere(w, a) {
    const s = sellerAt(w, me(w, a).place);
    if (!s) return refuse('no-seller', 'Nobody sells anything here.');
    if (s.business && !isOpen(s, w.state.t)) return refuse('closed', (s.short ?? s.name) + ' is closed.');
    // someone has to be there to take the money: staff of the business, or the seller in person
    if (s.type === 'organisation' && !list(w.state, 'person', p => p.place === s.place && p.id !== a.actor && activeJobs(p).some(j => j.org === s.id) && !p.sleepUntil).length && !(s.extraStaff > 0)) return refuse('no-staff', 'There is nobody to serve you.');
    return null;
  },
  wareListed(w, a) { return wareOf(sellerAt(w, me(w, a).place), a.ware) ? null : refuse('no-ware', 'They do not sell that here.'); },
  buyerHasCents(w, a) { const x = wareOf(sellerAt(w, me(w, a).place), a.ware); return me(w, a).cents >= x.cents ? null : refuse('no-money', 'You do not have ' + dollars(x.cents) + '.'); },
  servingHere(w, a) {
    const p = me(w, a), org = get(w.state, p.shift?.org);
    if (!org?.business || org.place !== p.place) return refuse('no-business', 'There is nobody to serve here.');
    const site = siteOf(w, p.place);
    if (site && !movedFixtures(w, site).some(f => f.room === roomOf(w, p.id) && spotsOf(f).some(s => s.k === 'serve'))) return refuse('not-behind', 'You need to be behind the counter.');
    const left = (w.state.t % 60 === 0 ? 0 : 1) && expectedThisHour(w, org) - (org.hourServed ?? 0);
    return left > 0 ? null : refuse('no-customer', 'Nobody is waiting to be served just now.');
  },
  fixtureHere(w, a) {
    const p = me(w, a), site = siteOf(w, p.place);
    const f = site && fixtureById(w, site, a.fixture);
    if (!f) return refuse('no-fixture', 'There is nothing like that here.');
    if (f.room !== roomOf(w, p.id)) return refuse('not-near', 'It is in ' + roomById(site, f.room).name + '.');
    if (f.broken) return refuse('broken', KINDS[f.kind].name + ' is broken.');
    return null;
  },
  spotFree(w, a) {
    const p = me(w, a), site = siteOf(w, p.place), f = fixtureById(w, site, a.fixture);
    const spots = spotsOf(f).filter(s => s.k === 'sit' || s.k === 'sleep');
    if (!spots.length) return refuse('no-seat', 'You cannot sit there.');
    const busy = new Set([...placements(w, p.place).entries()].filter(([id]) => id !== a.actor).map(([, v]) => v.spot?.id).filter(Boolean));
    return spots.some(s => !busy.has(s.id)) ? null : refuse('taken', 'Someone is sitting there.');
  },
  fixtureUsable(w, a) { const f = fixtureById(w, siteOf(w, me(w, a).place), a.fixture); return (KINDS[f.kind].uses ?? []).includes('use') ? null : refuse('not-usable', 'There is nothing to do with ' + KINDS[f.kind].name + '.'); },
  openableHere(w, a) {
    if (a.door) return doorFor(w, a) ? null : refuse('no-door', 'There is no such door here.');
    const err = INTERIOR_CHECKS.fixtureHere(w, a);
    if (err) return err;
    const f = fixtureById(w, siteOf(w, me(w, a).place), a.fixture);
    return (KINDS[f.kind].uses ?? []).includes('open') ? null : refuse('not-openable', 'That does not open.');
  },
  doorHere(w, a) { return doorFor(w, a) ? null : refuse('no-door', 'There is no such door here.'); },
  keyHolder(w, a) { return isMember(w, a.actor, a.to) ? null : refuse('no-key', 'You do not have a key.'); },
  notForced(w, a) { const x = doorFor(w, a); return doorState(w, x.site, x.d).forced ? refuse('forced', 'The lock is broken.') : null; },
  doorLocked(w, a) { const x = doorFor(w, a); return doorState(w, x.site, x.d).locked ? null : refuse('not-locked', 'The door is not locked.'); },
  holdsItem(w, a) { const it = get(w.state, a.item); return it && it.holder === a.actor ? null : refuse('not-held', 'You are not holding that.'); },
  putTargetHere(w, a) {
    const p = me(w, a), site = siteOf(w, p.place);
    if (!a.fixture) return null;
    if (!site) return refuse('no-fixture', 'There is nothing like that here.');
    const f = fixtureById(w, site, a.fixture);
    return f && f.room === roomOf(w, p.id) ? null : refuse('not-near', 'You are not near that.');
  },
  /** take-item for a piece of furniture: a portable fixture in the room you are in. */
  portableHere(w, a) {
    if (!a.fixture) return null;
    const err = INTERIOR_CHECKS.fixtureHere(w, a);
    if (err) return err;
    const f = fixtureById(w, siteOf(w, me(w, a).place), a.fixture);
    return KINDS[f.kind].portable ? null : refuse('too-big', 'You cannot carry ' + KINDS[f.kind].name + '.');
  },
};

/** The hour's customers the simulation expects (so serving in person takes one of them, not an extra one). */
export function expectedThisHour(world, org) {
  const ob = org.business, h = Math.floor((world.state.t % DAY) / 60), wd = Math.floor(world.state.t / DAY + 6) % 7;
  const table = (wd === 6 && ob.satCustomers) ? ob.satCustomers : ob.customers;
  return Math.trunc((table[String(h)] ?? 0) * 3 / 4);
}

/** Sees: who could see the actor do this, and whether each noticed (chances by who they are). */
function noticers(world, actorId, room, odds) {
  return witnessesOf(world, actorId, room).map(x => {
    const [n, d] = odds(x);
    const far = x.through === 'window' ? 2 : x.through === 'door' ? 1 : 0;
    return { id: x.id, through: x.through, noticed: chance(world.state, 'witness', n, d + far) };
  });
}

/** Everyone who knows or sees: write down what happened (and who did it, for those who noticed). */
function seenWrong(world, ev, actor, s, about, witnesses, victims, severity, kind) {
  const noticed = witnesses.filter(x => x.noticed);
  if (!noticed.length) return null;
  const k = newKnowledge(world, { topic: 'things', claim: s, evidenceOf: ev.id, about: [actor, ...about], knownBy: [], sens: 30, impact: { blame: actor, victims: sortedSet(victims), severity, confessedPct: 50 }, worry: 35 });
  for (const x of noticed) {
    hear(world, x.id, k.id, null, 'saw', ev);
    const victim = victims.includes(x.id);
    memory(world, x.id, ev, victim ? 'was-wronged' : kind, s, [actor, ...about], victim ? 7 : 5);
    adjust(world, x.id, actor, victim ? -12 : -4, victim ? -10 : -3);
    if (victim) moodShift(world, x.id, -8);
  }
  ev.outcome.evidence = k.id;
  return k;
}

/** People who belong to a place (residents, owner, staff, key holders): the victims of a break-in there. */
function owners(world, placeId) {
  const pl = get(world.state, placeId), org = orgAt(world, placeId);
  const ids = new Set([...(pl?.residents ?? []), ...(pl?.keys ?? [])]);
  if (org) { if (org.owner) ids.add(org.owner); for (const s of org.signatories ?? []) ids.add(s); }
  return [...ids].sort();
}

export const INTERIOR_OUTCOMES = {
  buy(world, a) {
    const p = me(world, a), seller = sellerAt(world, p.place), ware = wareOf(seller, a.ware);
    p.cents -= ware.cents;
    if (seller.type === 'organisation' && seller.business) {
      seller.till = (seller.till ?? 0) + ware.cents; seller.register = (seller.register ?? 0) + ware.cents;
      seller.books ??= { days: [], today: null };
      const d = Math.floor(world.state.t / DAY);
      if (seller.books.today?.d === d) { seller.books.today.takings += ware.cents; seller.books.today.customers += 1; }
    } else seller.cents = (seller.cents ?? 0) + ware.cents;
    p.energy = clamp(p.energy + (ware.energy ?? 0), 0, 100);
    if (ware.mood) moodShift(world, p.id, ware.mood);
    let item = null;
    if (ware.keep) item = put(world.state, { id: nextId(world.state, 'holding'), type: 'holding', name: ware.name, holder: p.id, owner: p.id, boughtAt: world.state.t, from: seller.id });
    return { outcome: { seller: seller.id, ware: ware.id, cents: ware.cents, item: item?.id ?? null, energy: ware.energy ?? 0 } };
  },

  serve(world, a, rule) {
    const p = me(world, a), org = get(world.state, p.shift.org), ob = org.business;
    org.hourServed = (org.hourServed ?? 0) + 1;
    const cents = ob.ticketCents, tip = Math.trunc((ob.tipCents ?? 0) * rule.params.tipPct / 100) * 5;
    org.till += cents; org.register = (org.register ?? 0) + cents;
    org.servedCents = (org.servedCents ?? 0) + cents;
    if (p.id !== org.owner) p.cents += tip;
    return { outcome: { org: org.id, cents, tip } };
  },

  sit(world, a) {
    const p = me(world, a), site = siteOf(world, p.place), f = fixtureById(world, site, a.fixture);
    const busy = new Set([...placements(world, p.place).entries()].filter(([id]) => id !== a.actor).map(([, v]) => v.spot?.id).filter(Boolean));
    const spot = spotsOf(f).find(s => (s.k === 'sit' || s.k === 'sleep') && !busy.has(s.id));
    p.seat = { place: p.place, spot: spot.id, fixture: f.id };
    return { outcome: { fixture: f.id, spot: spot.id } };
  },
  stand(world, a) { const p = me(world, a); const was = p.seat?.fixture ?? null; p.seat = null; return { outcome: { fixture: was } }; },

  use(world, a, rule) {
    const p = me(world, a), f = fixtureById(world, siteOf(world, p.place), a.fixture);
    const fx = rule.params[f.kind] ?? {};
    if (fx.energy) p.energy = clamp(p.energy + fx.energy, 0, 100);
    if (fx.mood) moodShift(world, p.id, fx.mood);
    return { outcome: { fixture: f.id, kind: f.kind, energy: fx.energy ?? 0 } };
  },

  open(world, a, rule) {
    const p = me(world, a), site = siteOf(world, a.door ? a.to : p.place);
    const ch = changes(world, site.building);
    if (a.door) { (ch.doors[a.door] ??= {}).open = true; return { outcome: { door: a.door } }; }
    const f = fixtureById(world, site, a.fixture);
    (ch.fx[f.id] ??= {}).open = true;
    // opening someone else's till, safe or drawers is noticed by whoever can see you
    const member = isMember(world, p.id, p.place), R = rule.params;
    const own = owners(world, p.place);
    const witnesses = member ? [] : noticers(world, p.id, f.room, x => own.includes(x.id) ? R.ownerNotices : isMember(world, x.id, p.place) ? R.staffNotices : R.otherNotices);
    let shows = null;
    if (f.tags.includes('till')) { const org = orgAt(world, p.place); shows = org?.till ?? null; }
    return {
      outcome: { fixture: f.id, kind: f.kind, lawful: member, till: shows, witnesses },
      after(ev) { if (!member) seenWrong(world, ev, p.id, p.name + ' opened ' + KINDS[f.kind].name + ' at ' + nameOf(world, p.place) + '.', [p.place], witnesses, own, 15, 'saw-snooping'); },
    };
  },
  close(world, a) {
    const p = me(world, a), site = siteOf(world, a.door ? a.to : p.place);
    const ch = changes(world, site.building);
    if (a.door) { (ch.doors[a.door] ??= {}).open = false; return { outcome: { door: a.door } }; }
    (ch.fx[a.fixture] ??= {}).open = false;
    return { outcome: { fixture: a.fixture } };
  },
  lock(world, a) { const x = doorFor(world, a); const c = changes(world, x.site.building).doors[a.door] ??= {}; c.locked = true; c.open = false; return { outcome: { door: a.door } }; },
  unlock(world, a) { const x = doorFor(world, a); (changes(world, x.site.building).doors[a.door] ??= {}).locked = false; return { outcome: { door: a.door } }; },

  force(world, a, rule) {
    const p = me(world, a), x = doorFor(world, a), R = rule.params;
    const c = changes(world, x.site.building).doors[a.door] ??= {};
    c.forced = true; c.open = true; c.by = p.id; c.t = world.state.t; c.found = [];
    const member = isMember(world, p.id, a.to);
    const own = owners(world, a.to);
    // who sees: people out on the street (at a front door), anyone inside the building who could see the door
    const room = x.d.a;
    const witnesses = list(world.state, 'person', q => q.id !== p.id && q.alive !== false).map(q => {
      const inside = q.place === a.to ? sightOf(world, q.id, a.to, room) : null;
      const out = !inside && x.d.b === 'outside' && x.d.kind === 'street' && get(world.state, q.place)?.outdoor && !(q.transit && q.transit.arr > world.state.t) ? 'street' : null;
      const through = inside ?? out;
      if (!through) return null;
      const [n, d] = inside ? R.insideNotices : R.neighbourNotices;
      return { id: q.id, through, noticed: chance(world.state, 'witness', n, d) };
    }).filter(Boolean);
    return {
      outcome: { place: a.to, door: a.door, lawful: member, witnesses },
      after(ev) {
        c.event = ev.id;
        const s = p.name + ' broke the lock on ' + nameOf(world, a.to) + (x.d.kind === 'street' ? '' : ' (' + roomById(x.site, x.d.a).name + ')') + '.';
        memory(world, p.id, ev, 'broke-in', s, [a.to], 6);
        if (!member) seenWrong(world, ev, p.id, s, [a.to], witnesses, own, R.severity, 'saw-break-in');
      },
    };
  },

  put(world, a) {
    const p = me(world, a), it = get(world.state, a.item);
    it.holder = p.place;
    const site = siteOf(world, p.place);
    if (site) it.at = a.fixture ? { fixture: a.fixture } : { room: roomOf(world, p.id), x: a.x, z: a.z };
    if (it.fixture && it.building && site?.building === it.building) { const c = changes(world, it.building).fx[it.fixture] ??= {}; delete c.taken; if (a.x !== undefined) { c.x = a.x; c.z = a.z; c.rot = a.rot ?? 0; c.room = roomOf(world, p.id); } }
    return { outcome: { item: it.id, at: it.at ?? null } };
  },
};

/** take-item for portable furniture: the chair becomes a holding (owner: whoever owns the place) held by the taker. */
export function takeFixture(world, a, rule) {
  const p = me(world, a), site = siteOf(world, p.place), f = fixtureById(world, site, a.fixture);
  const owner = owners(world, p.place)[0] ?? null;
  const id = 'holding:fx-' + (site.building + '-' + f.id).replace(/[^a-z0-9._-]/g, '-');
  const it = get(world.state, id) ?? put(world.state, { id, type: 'holding', name: KINDS[f.kind].name.replace(/^(a|an|the) /, 'the '), owner, building: site.building, fixture: f.id, kind: f.kind });
  it.holder = p.id; it.at = null;
  (changes(world, site.building).fx[f.id] ??= {}).taken = id;
  const member = isMember(world, p.id, p.place);
  const witnesses = member ? [] : noticers(world, p.id, f.room, x => x.id === owner ? rule.params.ownerNotices : rule.params.bystanderNotices);
  return {
    outcome: { item: id, fixture: f.id, from: p.place, owner, witnesses },
    after(ev) { if (!member) seenWrong(world, ev, p.id, p.name + ' walked off with ' + it.name + ' from ' + nameOf(world, p.place) + '.', [p.place], witnesses, owner ? [owner] : [], 10, 'saw-theft'); },
  };
}

/** When someone who belongs to a place arrives and finds its lock broken, they learn of it (and who, if anyone saw). */
export function discoverChanges(world, who, placeId) {
  const site = siteOf(world, placeId);
  if (!site || !owners(world, placeId).includes(who)) return;
  const ch = changesOf(world, site.building);
  for (const id of Object.keys(ch?.doors ?? {}).sort()) {
    const c = ch.doors[id];
    if (!c.forced || c.by === who || (c.found ?? []).includes(who)) continue;
    c.found = sortedSet([...(c.found ?? []), who]);
    const ev = append(world, { type: 'notice', ok: true, verb: 'discover', actor: who, outcome: { place: placeId, door: id, by: null }, causes: c.event ? [c.event] : [] });
    memory(world, who, ev, 'was-burgled', 'Someone broke the lock at ' + nameOf(world, placeId) + '.', [placeId], 6);
    moodShift(world, who, -10);
  }
}
void entryRoom; void access;

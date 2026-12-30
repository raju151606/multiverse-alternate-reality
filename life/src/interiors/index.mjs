// Interiors in the life simulation: places become building → floor → room, with general rules for who may go
// where (owner, tenant, employee, opening hours, locked or unlocked, invited; trespass is unlawful but possible),
// who can see whom (the same room, an open doorway, a shop window), and where people put themselves (staff behind
// the counter, a regular at her window table, a sleeper in their own bed). Interiors come from the generator
// (generate.mjs) and are rebuilt on demand from the place's `site` facts, so the state holds nothing per building
// except what has changed (state.interiors[building]: doors forced, locked or opened, fixtures moved, taken or broken).
// Plain data and integer maths; no view involved, so the simulation never depends on what a view has loaded.
import { get, list } from '../store.mjs';
import { canonicalJSON } from '../canon.mjs';
import { generateInterior, GEN_VERSION } from './generate.mjs';
import { KINDS, footprint, spotsOf } from './catalog.mjs';
import { isOpen, openBlock } from '../business.mjs';
import { asleep, activeJobs, intended } from '../routines.mjs';
import { feel } from '../people.mjs';
import { clockText, relDay, minuteOfDay } from '../calendar.mjs';

// ---------------------------------------------------------------- interiors, cached (pure: same facts, same interior)
const CACHE = new Map(), CAP = 48;
export function interiorFor(facts, hints) {
  const key = GEN_VERSION + '|' + canonicalJSON({ f: facts, h: hints ?? {} });
  let it = CACHE.get(key);
  if (it) { CACHE.delete(key); CACHE.set(key, it); return it; }
  it = generateInterior(facts, hints ?? {});
  CACHE.set(key, it);
  if (CACHE.size > CAP) CACHE.delete(CACHE.keys().next().value);
  return it;
}
export const cacheSize = () => CACHE.size;

/** The interior side of a place: { place, building, interior, unit, rooms: Set of room ids it covers } or null. */
export function siteOf(world, placeId) {
  const pl = get(world.state, placeId);
  if (!pl?.site) return null;
  const interior = interiorFor(pl.site.facts, pl.site.hints);
  const unit = pl.site.unit ?? 'u0';
  const rooms = new Set(interior.rooms.filter(r => r.unit === unit || r.unit === 'common').map(r => r.id));
  return { place: pl, building: pl.site.building, interior, unit, rooms };
}
export const roomById = (site, id) => site?.interior.rooms.find(r => r.id === id) ?? null;
/** The room you are in when you step through the street door. */
export function entryRoom(site) { const d = site.interior.doors.find(d => d.kind === 'street'); return d ? d.a : site.interior.rooms[0]?.id ?? null; }
/** The changes saved for a building (or an empty view of none). */
export const changesOf = (world, building) => world.state.interiors?.[building] ?? null;
export function changes(world, building) { world.state.interiors ??= {}; return (world.state.interiors[building] ??= { doors: {}, fx: {} }); }

// ---------------------------------------------------------------- who belongs where
export const orgAt = (world, placeId) => list(world.state, 'organisation', o => o.place === placeId)[0] ?? null;
export function isMember(world, who, placeId) {
  const pl = get(world.state, placeId);
  if ((pl?.residents ?? []).includes(who) || (pl?.keys ?? []).includes(who)) return true;
  const org = orgAt(world, placeId);
  if (!org) return false;
  if (org.owner === who || (org.signatories ?? []).includes(who)) return true;
  const p = get(world.state, who);
  return activeJobs(p ?? {}).some(j => j.org === org.id && (!j.starts || j.starts <= world.state.t));
}
export const hasKey = isMember;
const present = (world, placeId, pred) => list(world.state, 'person', p => p.place === placeId && p.alive !== false && !(p.transit && p.transit.arr > world.state.t) && pred(p));
const memberIn = (world, placeId, except) => present(world, placeId, p => p.id !== except && isMember(world, p.id, placeId) && !asleep(world, p)).length > 0;
/** A resident or member there, awake, who likes the visitor enough to let them in (an invitation). */
export function host(world, placeId, who) {
  return present(world, placeId, p => p.id !== who && isMember(world, p.id, placeId) && !asleep(world, p)).find(p => feel(world, p.id, who).like >= 40) ?? null;
}

/** When a business next opens, as plain words ("at 07:00 tomorrow"). */
function opensText(world, org) {
  const t = world.state.t;
  for (let m = t - (t % 30) + 30; m < t + 8 * 1440; m += 30) if (isOpen(org, m)) { const ob = openBlock(org, m); return 'at ' + clockText(ob.from) + (relDay(t, ob.from) === 'today' ? '' : ' ' + relDay(t, ob.from)); }
  return 'some other day';
}

// ---------------------------------------------------------------- doors
/** The state of a door now: { locked, open, forced, why } — saved changes over the general rules. */
export function doorState(world, site, door) {
  const ch = changesOf(world, site.building)?.doors?.[door.id] ?? {};
  const pl = site.place, org = orgAt(world, pl.id), t = world.state.t;
  let locked = false, why = null;
  if (door.kind === 'back') { locked = true; why = 'back'; }
  else if (door.kind === 'street' || door.kind === 'unit') {
    if (pl.private || pl.kind === 'home') { locked = true; why = 'home'; }
    else if (org?.business) { locked = !isOpen(org, t); why = 'closed'; }
    else { locked = !memberIn(world, pl.id); why = 'nobody'; }
  }
  if (ch.locked !== undefined && !ch.forced) locked = ch.locked;
  if (ch.forced) locked = false;
  return { locked, open: ch.open ?? !door.closed, forced: !!ch.forced, why };
}
function lockedReason(world, site, ds) {
  const pl = site.place, org = orgAt(world, pl.id), name = pl.name;
  if (ds.why === 'closed' && org) return name + ' is closed. It opens ' + opensText(world, org) + '.';
  if (ds.why === 'home') return name + ' is a private home. The door is locked.';
  if (ds.why === 'nobody') return 'The door of ' + name + ' is locked: nobody from ' + (org?.short ?? org?.name ?? 'there') + ' is in.';
  return 'The door is locked.';
}

/**
 * A building no story place covers: its street door, as a stranger finds it. The same general rule for any
 * building, read off its facts: homes and flats are private; a business that really traded here in 2000 is not
 * invented inside, so its door stays shut; anything else is locked to someone with no business there.
 */
export function strangerDoor(facts, name) {
  const what = name ?? (facts.purpose === 'home' || facts.purpose === 'flats' ? 'This house' : 'This building');
  if (facts.purpose === 'home' || facts.purpose === 'flats') return { enter: false, lawful: false, code: 'home', reason: what + ' is a private home. The door is locked.' };
  if (facts.real) return { enter: false, lawful: false, code: 'real', reason: (name ?? facts.real) + ': the door is shut. You have no business inside.' };
  return { enter: false, lawful: false, code: 'locked', reason: what + ' is locked. You have no business inside.' };
}

/** Rooms reachable from `from` ('outside' or a room id) to `to`, through the building's doors: the doors on the way. */
export function doorPath(site, from, to) {
  const doors = site.interior.doors;
  const prev = new Map([[from, null]]), q = [from];
  while (q.length) {
    const r = q.shift();
    if (r === to) break;
    for (const d of doors) {
      const o = d.a === r ? d.b : d.b === r ? d.a : null;
      if (o === null || prev.has(o)) continue;
      if (o !== 'outside' && !site.rooms.has(o)) continue;
      prev.set(o, d); q.push(o);
    }
  }
  if (!prev.has(to)) return null;
  const path = [];
  for (let r = to; prev.get(r); ) { const d = prev.get(r); path.unshift(d); r = d.a === r ? d.b : d.a; }
  return path;
}

/** May `who` be in room `roomId` of place `placeId`? { enter, lawful, code, reason, door } — locks decide `enter`,
 *  permission decides `lawful` (staff-only rooms, private homes, closed premises). Unlawful is never impossible. */
export function access(world, who, placeId, roomId, fromRoom) {
  const site = siteOf(world, placeId);
  const pl = get(world.state, placeId);
  if (!site) {
    // a place with no interior: the old rule (a private home needs a host)
    if (!pl?.private || (pl.residents ?? []).includes(who)) return { enter: true, lawful: true };
    return host(world, placeId, who) ? { enter: true, lawful: true, invited: true } : { enter: false, lawful: false, code: 'private', reason: pl.name + ' is a private home and nobody there will let you in.' };
  }
  const p = get(world.state, who);
  const target = roomId ?? entryRoom(site);
  const room = roomById(site, target);
  if (!room) return { enter: false, lawful: false, code: 'no-room', reason: 'There is no such room.' };
  if (!site.rooms.has(target)) return { enter: false, lawful: false, code: 'other-unit', reason: room.unit && room.access === 'private' ? 'That is someone else\'s home. The door is locked.' : 'That belongs to someone else. The door is locked.' };
  const start = p?.place === placeId ? (fromRoom ?? roomOf(world, who) ?? 'outside') : 'outside';
  const path = doorPath(site, start, target) ?? [];
  const member = isMember(world, who, placeId), h = member ? null : host(world, placeId, who);
  for (const d of path) {
    const ds = doorState(world, site, d);
    if (ds.locked && !member && !h) return { enter: false, lawful: false, code: 'locked', reason: lockedReason(world, site, ds), door: d.id };
  }
  return { enter: true, ...permission(world, who, site, room, member, h) };
}
function permission(world, who, site, room, member, h) {
  if (member) return { lawful: true };
  const org = orgAt(world, site.place.id), t = world.state.t;
  const openShop = org?.business ? isOpen(org, t) : false;
  const officeOpen = memberIn(world, site.place.id, who);
  switch (room.access) {
    case 'public': if (openShop || (!org?.business && officeOpen)) return { lawful: true }; break;
    case 'office': if (officeOpen || openShop) return { lawful: true }; break;
    case 'common': if (h || openShop || officeOpen) return { lawful: true }; break;
    case 'private': if (h) return { lawful: true, invited: true }; break;
    default: break; // staff
  }
  const why = room.access === 'staff' ? 'staff only' : room.access === 'private' ? 'a private home' : 'closed';
  return { lawful: false, code: 'trespass', reason: 'You have no business in ' + room.name + ' (' + why + ').' };
}

// ---------------------------------------------------------------- where people are inside
/** The room a person is in: the one they walked to (player), else where their activity puts them. */
export function roomOf(world, who) {
  const p = get(world.state, who);
  if (!p) return null;
  const site = siteOf(world, p.place);
  if (!site) return null;
  if (p.room && site.rooms.has(p.room)) return p.room;
  return placements(world, p.place).get(who)?.room ?? entryRoom(site);
}

/** Where everyone at a place puts themselves, from the same data: Map id → { room, spot, pose }. Deterministic. */
export function placements(world, placeId) {
  const site = siteOf(world, placeId);
  const out = new Map();
  if (!site) return out;
  const it = site.interior, t = world.state.t;
  const fx = movedFixtures(world, site);
  const spots = [];
  for (const f of fx) { if (!site.rooms.has(f.room) || f.broken) continue; for (const s of spotsOf(f)) spots.push({ ...s, room: f.room, tags: f.tags, owner: f.owner ?? null }); }
  // seats customers of the business are sitting in now (trade.mjs visits) are taken
  const taken = visitSeatsNow(world, placeId, t);
  const people = present(world, placeId, () => true);
  const org = orgAt(world, placeId);
  const roleOf = p => { const j = activeJobs(p).find(j => j.org === org?.id); return j ? (j.role ?? 'front') : null; };
  const rank = p => (p.id === world.state.player ? 0 : (p.shift || (p.doing ?? intended(world, p, t).doing) === 'work') ? 1 : 2);
  const ordered = [...people].sort((a, b) => rank(a) - rank(b) || (a.id < b.id ? -1 : 1));
  const roomOk = (s, access) => !access || access.includes(roomById(site, s.room)?.access);
  const pick = (pred, prefer) => {
    const c = spots.filter(s => !taken.has(s.id) && pred(s));
    if (!c.length) return null;
    const best = prefer ? (c.find(prefer) ?? c[0]) : c[0];
    taken.add(best.id);
    return best;
  };
  for (const p of ordered) {
    let spot = null, room = null;
    if (p.seat && p.seat.place === placeId) { spot = spots.find(s => s.id === p.seat.spot) ?? null; if (spot) taken.add(spot.id); room = spot?.room ?? null; }
    if (!spot && p.id === world.state.player) { out.set(p.id, { room: p.room && site.rooms.has(p.room) ? p.room : entryRoom(site), spot: null, pose: 'stand' }); continue; }
    if (!spot) {
      const doing = p.doing ?? intended(world, p, t).doing; // before the first tick, what they mean to be doing
      const working = (p.shift && p.shift.until > t) || doing === 'work';
      const role = roleOf(p);
      if (asleep(world, p)) spot = pick(s => s.k === 'sleep', s => s.owner === p.id);
      else if (working && role === 'kitchen') spot = pick(s => s.k === 'cook');
      else if (working && role === 'front') spot = pick(s => s.k === 'serve', s => (s.tags ?? []).includes('counter'));
      else if (working) spot = pick(s => s.k === 'work', s => s.owner === p.id);
      else if (doing === 'customer') spot = pick(s => s.k === 'sit' && roomOk(s, ['public', 'office']), s => (p.prefers ?? []).some(tag => (s.tags ?? []).includes(tag)));
      else spot = pick(s => s.k === 'sit' && roomOk(s, ['private', 'public', 'office']), s => s.owner === p.id || ['parlour', 'home-kitchen'].includes(roomById(site, s.room)?.kind));
      room = spot?.room ?? null;
    }
    if (!room) room = entryRoom(site);
    out.set(p.id, { room, spot, pose: spot ? (spot.k === 'sit' ? 'sit' : spot.k === 'sleep' ? 'sleep' : 'stand') : 'stand' });
  }
  void it; void minuteOfDay;
  return out;
}

/** Seats the business's customers sit in at minute t (their visits: trade.mjs), as a Set of spot ids. */
export function visitSeatsNow(world, placeId, t = world.state.t) {
  const out = new Set();
  for (const o of list(world.state, 'organisation', o => o.place === placeId && o.trade)) for (const v of o.trade.visits) if (v.sit && v.sitAt !== null && v.sitAt - 2 <= t && t < v.out) out.add(v.sit);
  return out;
}
/** Spots in use at a place by anyone but `except`: people where their day puts them, and seated customers. */
export function busySpots(world, placeId, except) {
  const busy = visitSeatsNow(world, placeId);
  for (const [id, v] of placements(world, placeId)) if (id !== except && v.spot) busy.add(v.spot.id);
  return busy;
}

// ---------------------------------------------------------------- where people work
/** The kind of spot a role works from: front of house serves from behind a counter, a kitchen cooks, others sit at a desk. */
export const stationKind = role => role === 'kitchen' ? 'cook' : role === 'front' ? 'serve' : 'work';
/**
 * Where `who` works for `orgId`: { kind, room, spot, rooms (every room with such a spot), words } or null when the
 * workplace has no interior. Read off the generated fixtures (a counter's serve spot, a stove, a desk), so any business
 * in any building has one without being configured.
 */
export function stationOf(world, who, orgId) {
  const org = get(world.state, orgId), p = get(world.state, who);
  // (somewhere off the block is not walked room by room: no post to go to)
  const site = org && !get(world.state, org.place)?.offstage && siteOf(world, org.place);
  if (!site) return null;
  const job = activeJobs(p ?? {}).find(j => j.org === orgId);
  const kind = stationKind(job?.role ?? 'front');
  const spots = [];
  for (const f of movedFixtures(world, site)) if (site.rooms.has(f.room) && !f.broken) for (const s of spotsOf(f)) if (s.k === kind) spots.push({ ...s, room: f.room, owner: f.owner ?? null, tags: f.tags });
  if (!spots.length) return null;
  const best = spots.find(s => s.owner === who) ?? spots.find(s => (s.tags ?? []).includes('counter')) ?? spots[0];
  const words = kind === 'serve' ? 'behind the counter' : kind === 'cook' ? 'in the kitchen' : 'at a desk';
  return { kind, room: best.room, roomName: roomById(site, best.room)?.name ?? best.room, spot: best, rooms: [...new Set(spots.map(s => s.room))].sort(), words };
}
/** Is `who` at their post (in a room with their kind of station)? True where the workplace has no interior. */
export function atStation(world, who, orgId) {
  const st = stationOf(world, who, orgId);
  return !st || st.rooms.includes(roomOf(world, who));
}

/** The building's fixtures with saved changes applied (moved, broken, opened; taken ones are gone). */
export function movedFixtures(world, site) {
  const ch = changesOf(world, site.building)?.fx ?? {};
  const out = [];
  for (const f of site.interior.fixtures) {
    const c = ch[f.id];
    if (!c) { out.push(f); continue; }
    if (c.taken) continue;
    out.push({ ...f, ...(c.x !== undefined ? { x: c.x, z: c.z, rot: c.rot ?? f.rot } : {}), broken: !!c.broken, open: !!c.open, room: c.room ?? f.room });
  }
  return out;
}
export function fixtureById(world, site, id) { return movedFixtures(world, site).find(f => f.id === id) ?? null; }
export function fixturesTagged(world, site, tag) { return movedFixtures(world, site).filter(f => f.tags.includes(tag) && site.rooms.has(f.room)); }

/** Where a holding lies inside, if it lies in a building with an interior: { room, fixture, x, z, y } or null. */
export function holdingSpot(world, h) {
  if (!h || get(world.state, h.holder)?.type !== 'place') return null;
  const site = siteOf(world, h.holder);
  if (!site) return null;
  const at = h.at ?? {};
  const f = at.fixture ? fixtureById(world, site, at.fixture) : at.tag ? fixturesTagged(world, site, at.tag)[0] : null;
  if (f) return { room: f.room, fixture: f.id, x: f.x, z: f.z, on: KINDS[f.kind].h };
  if (at.room && site.rooms.has(at.room)) { const r = roomById(site, at.room); return { room: r.id, fixture: null, x: at.x ?? ((r.x0 + r.x1) >> 1), z: at.z ?? ((r.z0 + r.z1) >> 1), on: 0 }; }
  const r = roomById(site, entryRoom(site));
  return { room: r.id, fixture: null, x: (r.x0 + r.x1) >> 1, z: (r.z0 + r.z1) >> 1, on: 0 };
}

// ---------------------------------------------------------------- who can see whom
/** Can `observer` see something happening in `room` of `placeId`? 'room' | 'door' | 'window' | null. */
export function sightOf(world, observer, placeId, room) {
  const o = get(world.state, observer);
  if (!o || o.alive === false || asleep(world, o) || (o.transit && o.transit.arr > world.state.t)) return null;
  const site = siteOf(world, placeId);
  if (!site) return o.place === placeId ? 'room' : null;
  if (o.place === placeId) {
    const ro = roomOf(world, observer);
    if (ro === room) return 'room';
    return seesInto(world, site, ro, room) ? 'door' : null;
  }
  // from the street or the park, through the shop window of a ground-floor front room
  const op = get(world.state, o.place);
  const r = roomById(site, room);
  if (op?.outdoor && r && r.floor === 0 && r.windows.includes('front') && !site.place.private && site.interior.style !== 'victorian') return 'window';
  return null;
}
/** Is room b visible from room a: same floor and an open way between them (an open doorway, or glass)? */
export function seesInto(world, site, a, b) {
  if (!a || !b) return false;
  const ra = roomById(site, a), rb = roomById(site, b);
  if (!ra || !rb || ra.floor !== rb.floor) return false;
  if (ra.glass || rb.glass) { if (site.interior.doors.some(d => (d.a === a && d.b === b) || (d.a === b && d.b === a))) return true; }
  return site.interior.doors.some(d => ((d.a === a && d.b === b) || (d.a === b && d.b === a)) && (d.kind === 'open' || doorState(world, site, d).open));
}
/** Everyone who could see `actor` doing something where they stand (or in `room`): [{ id, through }]. */
export function witnessesOf(world, actorId, room) {
  const a = get(world.state, actorId);
  const r = room ?? roomOf(world, actorId);
  const out = [];
  for (const p of list(world.state, 'person', q => q.id !== actorId && q.alive !== false)) {
    const through = r ? sightOf(world, p.id, a.place, r) : (p.place === a.place ? 'room' : null);
    if (through) out.push({ id: p.id, through });
  }
  return out;
}

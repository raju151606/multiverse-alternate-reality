// Trade, one customer at a time. Any organisation with a `business` block trades this way; nothing here names a
// place, a person or a story. Two parts:
//
// The ledger. Every sale is one record in `org.ledger.sales` (a customer the simulation sends in, a named regular,
// the player buying a coffee, the player serving someone): { id, t, cents, tip, by, who, wares, how, visit, settled }.
// A sale is settled when the clock reaches its minute, and settling is the only way trade money reaches the till,
// the register, the day's takings and customers, and a server's tips. `ledgerAt()` reads the same records as of any
// minute (a view's clock runs a few minutes ahead of the last tick), so the HUD, the till and the books agree.
//
// Visits. Each tick (5 minutes) the business plans the customers who walk in during the next 5 minutes: when each
// comes through the door, joins the queue, is served (by whom, from when to when), what they order and pay, whether
// they sit (and where) or leave with it, and when they go. The hour's number of customers comes from the business
// block (the hour's table × reputation × the day's weather, as before); staffing decides how many give up at a
// long queue. Visits are plain records in `org.trade.visits` (only the ones still in the shop), so saves, replays
// and every view read the same customers. A view draws them; it never decides anything.
import { get, list, sortedSet } from './store.mjs';
import { nextInt, chance } from './rng.mjs';
import { append } from './log.mjs';
import { fnv1a32 } from './canon.mjs';
import { DAY, minuteOfDay, hm, weekday, dollars, daysMatch as daysOk } from './calendar.mjs';
import { isOpen, staffingPct, staffPresent } from './business.mjs';
import { activeJobs } from './routines.mjs';
import { adjust, memory, moodShift, nameOf, shortName, P, clamp, feel, hear, newKnowledge } from './people.mjs';
import { siteOf, roomById, roomOf, placements, movedFixtures, orgAt, sightOf, stationOf } from './interiors/index.mjs';
import { spotsOf } from './interiors/catalog.mjs';

const div = (a, b) => Math.trunc(a / b);
const R = 'trade'; // the random stream of this system (a new stream: drawing here never shifts another system)
const hashOf = s => fnv1a32(String(s));
const isPerson = id => typeof id === 'string' && id.startsWith('person:');

// ---------------------------------------------------------------- the ledger
/** The day's record in the books (created on first use; yesterday's goes into the history of days). */
export function dayRecord(org, t) {
  const d = Math.floor(t / DAY);
  org.books ??= { days: [], today: null };
  const b = org.books;
  if (!b.today || b.today.d !== d) {
    if (b.today) { b.days.push(b.today); if (b.days.length > 35) b.days.shift(); }
    // a day the books started part-way through is not a fair sample of trade
    const partial = !b.today && !b.history && minuteOfDay(t) > hm('06:00') ? 1 : 0;
    b.today = { d, customers: 0, takings: 0, tips: 0, food: 0, overhead: 0, wages: 0, short: 0, closedHours: 0, staffMin: {}, partial };
  }
  if (!org.ledger || org.ledger.d !== d) org.ledger = { d, n: org.ledger?.n ?? 0, sales: [] };
  return b.today;
}

/** Writes a sale into the ledger. It settles now if its minute has come, else when the clock gets there. */
export function recordSale(world, org, sale) {
  dayRecord(org, sale.t);
  const L = org.ledger;
  L.n += 1;
  const s = { id: 's' + L.n, t: sale.t, cents: sale.cents, tip: sale.tip ?? 0, by: sale.by ?? null, who: sale.who ?? null, wares: sale.wares ?? [], how: sale.how ?? 'counter', visit: sale.visit ?? null, settled: false };
  L.sales.push(s);
  if (s.t <= world.state.t) settle(world, org, s);
  return s;
}

/** Money changes hands: into the till and the register, the day's takings and customers, a tip to the server. */
function settle(world, org, s) {
  const rec = dayRecord(org, s.t);
  s.settled = true;
  org.till = (org.till ?? 0) + s.cents; org.register = (org.register ?? 0) + s.cents;
  rec.takings += s.cents; rec.customers += 1;
  const buyer = s.who && get(world.state, s.who);
  // a named customer pays for what the simulation served them from their own pocket (the player's own purchases
  // were paid by the buy rule already, how === 'buy')
  if (buyer?.type === 'person' && s.how !== 'buy') buyer.cents -= Math.min(buyer.cents, s.cents + s.tip);
  const server = s.by && get(world.state, s.by);
  if (s.tip > 0 && server?.type === 'person' && server.id !== org.owner) { server.cents += s.tip; rec.tips += s.tip; }
}

/** Settles every sale whose minute has come (called each tick, before anything reads the till). */
export function settleDue(world, org, T) {
  for (const s of org.ledger?.sales ?? []) if (!s.settled && s.t <= T) settle(world, org, s);
}

/**
 * The business's money as of minute `at` (default: now), from the ledger alone: { till, takings, customers, tips, sales }.
 * Settled sales are already in the till and the day's books; sales planned for a minute up to `at` are added.
 */
export function ledgerAt(world, org, at = world.state.t) {
  const d = Math.floor(at / DAY);
  const rec = org.books?.today?.d === d ? org.books.today : null;
  let till = org.till ?? 0, takings = rec?.takings ?? 0, customers = rec?.customers ?? 0, tips = rec?.tips ?? 0, n = 0;
  const sales = org.ledger?.d === d ? org.ledger.sales : [];
  for (const s of sales) {
    if (s.t > at) continue;
    n++;
    if (s.settled) continue;
    till += s.cents; takings += s.cents; customers += 1;
    const server = s.by && get(world.state, s.by);
    if (s.tip > 0 && server?.type === 'person' && server.id !== org.owner) tips += s.tip;
  }
  return { till, takings, customers, tips, sales: n };
}

// ---------------------------------------------------------------- what customers order
const wareOf = (org, id) => (org.sells ?? []).find(w => w.id === id) ?? null;
/** Orders the business block lists for this hour (weights); a business with none sells one ticket at its average. */
function ordersFor(org, h) {
  const all = org.business.orders ?? [];
  return all.filter(o => !o.hours || (h >= o.hours[0] && h < o.hours[1]));
}
/** An order's price and how many minutes it takes to make (each ware's `make`; at least one, at most six). */
function priced(org, wares) {
  let cents = 0, make = 0;
  for (const id of wares) { const w = wareOf(org, id); cents += w?.cents ?? 0; make += w?.make ?? 1; }
  return { wares, cents, make: clamp(make, 1, 6) };
}
function pickOrder(world, org, h) {
  const opts = ordersFor(org, h);
  if (!opts.length) {
    const ob = org.business, c = ob.ticketCents + nextInt(world.state, R, 2 * ob.ticketSpread + 1) - ob.ticketSpread;
    return { wares: [], cents: Math.max(0, c), make: 2 };
  }
  const total = opts.reduce((s, o) => s + o.weight, 0);
  let x = nextInt(world.state, R, total);
  for (const o of opts) { if (x < o.weight) return priced(org, o.wares); x -= o.weight; }
  return priced(org, opts[0].wares);
}
/** An order for a named customer: their usual if they have one, else what the hour brings. */
function orderOf(world, org, p, h) {
  if (p.usual?.length) return priced(org, p.usual.filter(id => wareOf(org, id)));
  return pickOrder(world, org, h);
}

// ---------------------------------------------------------------- who serves
const EXTRA = org => 'staff:' + org.id.slice(org.id.indexOf(':') + 1);
/**
 * Everyone who can serve at the counter now: front staff at their post (simulated people, the player on a steady
 * shift), the player on a shift serving by hand ('manual': customers come to him and wait), the business's unnamed
 * extra staff, and kitchen staff, who come out to the counter only when the others are busy (`lag` minutes).
 */
export function serversAt(world, org, staff) {
  const out = [], player = world.state.player, T = world.state.t;
  for (const s of staff) {
    const p = get(world.state, s.id);
    if (s.role === 'kitchen') { out.push({ id: s.id, mode: 'auto', lag: 4 }); continue; }
    if (s.role !== 'front') continue;
    if (p.id === player) out.push({ id: p.id, mode: p.shift?.steady > T ? 'auto' : 'manual', lag: 0 });
    else out.push({ id: p.id, mode: 'auto', lag: 0 });
  }
  for (let i = 0; i < (org.extraStaff ?? 0); i++) out.push({ id: EXTRA(org) + '-' + (i + 1), mode: 'auto', lag: 1 });
  return out;
}

// ---------------------------------------------------------------- seats
/** Seats taken by visits from minute a to minute b (spot ids). */
function visitSeats(org, a, b) {
  const out = new Set();
  for (const v of org.trade?.visits ?? []) if (v.sit && v.sitAt - 2 < b && v.out > a) out.add(v.sit);
  return out;
}
/** Free public seats for a customer sitting from `a` to `b`, in a fixed order (deterministic). */
function freeSeats(world, org, a, b) {
  const site = siteOf(world, org.place);
  if (!site) return [];
  const busy = visitSeats(org, a, b);
  for (const v of placements(world, org.place).values()) if (v.spot) busy.add(v.spot.id);
  const out = [];
  for (const f of movedFixtures(world, site)) {
    if (!site.rooms.has(f.room) || roomById(site, f.room)?.access !== 'public' || f.broken) continue;
    for (const s of spotsOf(f)) if (s.k === 'sit' && !busy.has(s.id)) out.push({ id: s.id, x: s.x, z: s.z, f: f.id, tags: f.tags });
  }
  return out;
}
/** Where a spot is (cm), by id. */
function spotAt(world, org, id) {
  const site = siteOf(world, org.place);
  for (const f of movedFixtures(world, site)) for (const s of spotsOf(f)) if (s.id === id) return s;
  return { x: -1e6, z: -1e6, id };
}
/** The free seat nearest another one (a companion sits at the same table). */
function seatBeside(seats, s) {
  let best = null, bd = 1e9;
  for (const c of seats) { const d = Math.abs(c.x - s.x) + Math.abs(c.z - s.z); if (c.id !== s.id && d < bd) { bd = d; best = c; } }
  return bd <= 170 ? best : null;
}

// ---------------------------------------------------------------- the tick
const WALK_IN = 3;     // minutes from the street door to the end of the queue
const WALK_SEAT = 2;   // from the counter to a seat
const PATIENCE = 4;    // minutes a customer waits for the player on shift before another server takes them
const ORDER_MIN = 1;  // minutes to take the order and the money

/** One tick of trade at a business: settle what was paid, tidy up, hand on neglected customers, plan the next 5 minutes. */
export function runTrade(world, org, T, staff, pct) {
  const tr = org.trade ??= { n: 0, visits: [], free: {}, hour: null, named: {} };
  settleDue(world, org, T);
  tr.visits = tr.visits.filter(v => v.out > T - 1 || (v.s === null && !v.balk));
  reassign(world, org, T, staff);
  smallTalk(world, org, T);
  namedVisits(world, org, T, staff);
  const tick = P(world).tick;
  const open = [];
  for (let m = T + 1; m <= T + tick; m++) if (isOpenAt(org, m)) open.push(m);
  hourBook(world, org, T, open.length ? pct : null);
  if (!open.length) return;
  const H = tr.hour;
  const k = div(minuteOfDay(T) % 60, tick), per = div(60, tick);
  const n = div(H.demand * (k + 1), per) - div(H.demand * k, per);
  const arrivals = [];
  for (let i = 0; i < n; i++) arrivals.push(open[nextInt(world.state, R, open.length)]);
  arrivals.sort((a, b) => a - b);
  const servers = serversAt(world, org, staff);
  // (a pair who come in together are two of the hour's customers)
  for (let i = 0; i < arrivals.length; i++) { const v = plan(world, org, T, arrivals[i], pct, servers, null, false, i + 1 < arrivals.length); if (v.pair) i++; }
}

const isOpenAt = (org, m) => isOpen(org, m);

/** The hour's numbers: demand when an hour starts; when it ends, a trade event with what came of it. */
function hourBook(world, org, T, pct) {
  const tr = org.trade, h = Math.floor(T / 60);
  if (tr.hour && tr.hour.h !== h) {
    const H = tr.hour;
    const staffPct = div(H.pctMin, Math.max(1, H.min));
    if (H.min > 0) {
      if (staffPct === 0) { dayRecord(org, H.h * 60).closedHours++; org.reputation = clamp((org.reputation ?? 60) - 1, 0, 100); }
      append(world, { type: 'business', ok: true, verb: 'trade', actor: org.id, outcome: { hour: minuteOfDay(H.h * 60) / 60, customers: H.served, walkedOut: H.balked, takings: H.takings, staffPct, demand: H.demand }, causes: [] });
    }
    tr.hour = null;
  }
  if (pct === null) return;
  if (!tr.hour) {
    const ob = org.business, hh = minuteOfDay(T) / 60 | 0, wd = weekday(T);
    const table = (wd === 6 && ob.satCustomers) ? ob.satCustomers : ob.customers;
    let N = Math.trunc((table[String(hh)] ?? 0) * (50 + (org.reputation ?? 60)) / 110 * dayFactor(world, org, T) / 100);
    if (N > 0) N = Math.max(0, N + nextInt(world.state, R, Math.max(1, (N >> 3) * 2 + 1)) - (N >> 3));
    tr.hour = { h, demand: N, served: 0, balked: 0, takings: 0, pctMin: 0, min: 0 };
  }
  tr.hour.pctMin += pct * P(world).tick; tr.hour.min += P(world).tick;
}

/** The day's weather and mood of the city, as a percentage of normal custom (seeded per day). */
export function dayFactor(world, org, t) {
  const d = Math.floor(t / DAY);
  org.books ??= { days: [], today: null };
  org.books.weather ??= {};
  if (org.books.weather.d !== d) org.books.weather = { d, pct: 84 + nextInt(world.state, 'weather', 27) };
  return org.books.weather.pct;
}

/** Plans one customer: queue, server, order, seat. `named` is a person (a regular), or null for an unnamed customer. */
function plan(world, org, T, at, pct, servers, named, friend = false, pairOk = false) {
  const tr = org.trade, ob = org.business;
  const h = minuteOfDay(at) / 60 | 0;
  tr.n += 1;
  const v = { id: 'v' + tr.n, who: named ? named.id : 'patron:' + nextInt(world.state, R, ob.patrons ?? 400), at, q: at + WALK_IN, s: null, r: null, by: null, wares: [], cents: 0, tip: 0, make: 0, sit: null, sitAt: null, out: at + WALK_IN + 2, balk: false, m: null, with: null, talk: null, passed: null, sale: null };
  tr.visits.push(v);
  // too few staff for the hour: some look at the queue and walk out again
  if (!named && !chance(world.state, R, pct, 100)) { v.balk = true; v.out = v.q; tr.hour.balked += 1; return v; }
  const o = named ? orderOf(world, org, named, h) : pickOrder(world, org, h);
  v.wares = o.wares; v.cents = o.cents; v.make = o.make;
  v.tip = (ob.tipCents ?? 0) > 0 ? 5 * nextInt(world.state, R, div(2 * ob.tipCents, 5) + 1) : 0;
  const sitPct = ob.sitPct?.[String(h)] ?? ob.sitPct?.any ?? 50;
  v.wantsSeat = named ? !!named.seatSpot : friend || chance(world.state, R, sitPct, 100);
  v.stay = named ? null : (ob.stay?.[0] ?? 10) + nextInt(world.state, R, (ob.stay?.[1] ?? 40) - (ob.stay?.[0] ?? 10) + 1);
  v.group = pairOk && !named && !friend && v.wantsSeat && chance(world.state, R, ob.groupPct ?? 0, 100);
  assign(world, org, T, v, servers);
  if (named) { v.sit = named.seatSpot ?? null; v.sitAt = v.r !== null ? v.r + WALK_SEAT : null; v.out = 1e9; }
  // a pair: the friend comes in with them, orders after them and sits at the same table
  if (v.group && v.sit) {
    const f = plan(world, org, T, at, 100, servers, null, true);
    v.pair = f.id;
    if (f.r !== null) {
      const own = f.sit; f.sit = null; // their own pick is given up for a seat at the friend's table
      const seats = freeSeats(world, org, v.sitAt ?? at, v.out);
      const near = seatBeside(seats, spotAt(world, org, v.sit));
      f.sit = near ? near.id : own;
      if (near) { f.sitAt = f.r + WALK_SEAT; f.out = Math.max(f.sitAt + 5, v.out); v.out = f.out; f.with = v.id; v.with = f.id; planTalk(world, org, v, f); }
    }
  }
  return v;
}

/** Who takes a customer: the server who can start soonest (the player first among equals, so customers come to him). */
function assign(world, org, T, v, servers) {
  const tr = org.trade;
  let best = null, bs = 1e9;
  for (const sv of servers) {
    const free = Math.max(v.q, tr.free[sv.id] ?? 0);
    const sc = free + sv.lag + (sv.mode === 'manual' ? 0 : 0.5);
    if (sc < bs) { bs = sc; best = sv; }
  }
  // a queue longer than anyone will wait: they look at it and leave
  const maxWait = org.business.maxWait ?? 1e9;
  if (!best || (bs - v.q > maxWait && !v.who.startsWith('person:'))) { v.balk = true; v.out = v.q; tr.hour && (tr.hour.balked += 1); return; }
  if (best.mode === 'manual') {
    // waits at the counter for the player; keeps his estimated time busy so the next customer goes elsewhere
    v.by = best.id; v.s = null;
    tr.free[best.id] = Math.max(v.q, tr.free[best.id] ?? 0) + ORDER_MIN + v.make;
    return;
  }
  start(world, org, v, best.id, Math.max(v.q, tr.free[best.id] ?? 0));
}


/** A server starts on a customer: order, make, hand over and take the money at r. */
function start(world, org, v, who, s) {
  const tr = org.trade, p = get(world.state, who);
  const mood = p?.mood ?? 60;
  v.by = who; v.s = s; v.m = p ? mood : null;
  // a minute to take the order and the money, then the making (someone in a bad way works slower)
  v.r = s + ORDER_MIN + v.make + (p && mood < 35 ? 1 : 0);
  tr.free[who] = v.r;
  const sale = recordSale(world, org, { t: v.r, cents: v.cents, tip: v.tip, by: who, who: v.who, wares: v.wares, how: 'counter', visit: v.id });
  v.sale = sale.id;
  if (tr.hour) { tr.hour.served += 1; tr.hour.takings += v.cents; }
  seat(world, org, v);
}

/** After being served: a seat if they want one and there is one, else out of the door with it. */
function seat(world, org, v) {
  if (v.who.startsWith('person:')) return; // named people sit where their day puts them (placements)
  if (v.wantsSeat && !v.sit) {
    const from = v.r + WALK_SEAT, to = from + (v.stay ?? 20);
    const seats = freeSeats(world, org, from, to);
    if (seats.length) { const pick = seats[hashOf(v.id) % seats.length]; v.sit = pick.id; v.sitAt = from; v.out = to; return; }
  }
  if (!v.sit) v.out = v.r + WALK_SEAT;
}

/** Customers left waiting for the player go to another server (and the owner, covering for him, minds). */
function reassign(world, org, T, staff) {
  const tr = org.trade, player = world.state.player;
  const servers = serversAt(world, org, staff).filter(s => s.mode === 'auto');
  const manual = serversAt(world, org, staff).some(s => s.mode === 'manual');
  for (const v of tr.visits) {
    if (v.s !== null || v.balk || v.by === null || v.r !== null) continue;
    const stillHis = manual && v.by === player && T < v.q + PATIENCE;
    if (stillHis) continue;
    const was = v.by;
    let best = null, bs = 1e9;
    for (const sv of servers) { const f = Math.max(T, tr.free[sv.id] ?? 0) + sv.lag; if (f < bs) { bs = f; best = sv; } }
    if (!best) { v.balk = true; v.out = T + 1; continue; }
    v.passed = was;
    start(world, org, v, best.id, Math.max(T, tr.free[best.id] ?? 0));
    if (was === player && best.id === org.owner && manual) cover(world, org, v, T);
  }
}

/** The owner takes a customer the worker on shift left standing: a word, and a little less faith in him. */
function cover(world, org, v, T) {
  const tr = org.trade, owner = org.owner, player = world.state.player;
  const ev = append(world, { type: 'notice', ok: true, verb: 'cover', actor: owner, outcome: { for: player, visit: v.id, org: org.id }, causes: [] });
  if ((tr.lastCover ?? -1e9) > T - 60) return ev;
  tr.lastCover = T;
  const c = adjust(world, owner, player, -1, 0);
  if (c) ev.outcome.change = c;
  memory(world, owner, ev, 'covered', shortName(world, player) + ' left a customer standing at the counter, and I had to serve them.', [player, org.id], 2);
  return ev;
}

/** The player (or anyone serving by hand) takes the customer at the front of the queue. Returns the visit or null. */
export function frontWaiting(world, org, who, t = world.state.t) {
  const vs = (org.trade?.visits ?? []).filter(v => !v.balk && v.q <= t && (v.s === null || v.s > t) && v.who !== who);
  vs.sort((a, b) => a.q - b.q || (a.id < b.id ? -1 : 1));
  return vs[0] ?? null;
}
/** Everyone queuing now, front first (for views: who stands where). */
export function queueAt(world, org, t) {
  return (org.trade?.visits ?? []).filter(v => !v.balk && v.q <= t && (v.s === null || v.s > t)).sort((a, b) => a.q - b.q || (a.id < b.id ? -1 : 1));
}
export function serveByHand(world, org, who, v) {
  const tr = org.trade, t = world.state.t;
  // a customer another server had lined up for later: that plan (and its sale, not yet paid) is dropped
  if (v.r !== null) {
    org.ledger.sales = org.ledger.sales.filter(s => s.id !== v.sale || s.settled);
    if (tr.hour) { tr.hour.served -= 1; tr.hour.takings -= v.cents; }
    v.r = null; v.s = null; v.sale = null; v.sit = null; v.sitAt = null;
  }
  v.passed = v.by && v.by !== who ? v.by : null;
  start(world, org, v, who, t);
  return v;
}

/** Someone buys at the counter in person (the buy rule): served on the spot by a free server; paid now. */
export function buyAtCounter(world, org, buyerId, ware) {
  const T = world.state.t;
  const tr = org.trade ??= { n: 0, visits: [], free: {}, hour: null, named: {} };
  const servers = serversAt(world, org, staffPresent(world, org, T)).filter(s => s.mode === 'auto' && s.id !== buyerId);
  const o = priced(org, [ware.id]);
  tr.n += 1;
  const v = { id: 'v' + tr.n, who: buyerId, at: T, q: T, s: T, r: T + o.make, by: null, wares: [ware.id], cents: ware.cents, tip: 0, make: o.make, sit: null, sitAt: null, out: T + o.make + 2, balk: false, m: null, with: null, talk: null, passed: null, sale: null, own: true };
  let best = null, bs = 1e9;
  for (const sv of servers) { const f = (tr.free[sv.id] ?? 0) + sv.lag; if (f < bs) { bs = f; best = sv; } }
  if (best) { const p = get(world.state, best.id); v.by = best.id; v.m = p ? (p.mood ?? 60) : null; tr.free[best.id] = Math.max(tr.free[best.id] ?? 0, v.r); }
  tr.visits.push(v);
  v.sale = recordSale(world, org, { t: T, cents: ware.cents, tip: 0, by: v.by, who: buyerId, wares: [ware.id], how: 'buy', visit: v.id }).id;
  if (tr.hour) { tr.hour.served += 1; tr.hour.takings += ware.cents; }
  return v;
}

/** Named customers: someone whose day brings them in for a coffee queues and is served like anyone else. */
function namedVisits(world, org, T, staff) {
  const tr = org.trade;
  tr.named ??= {};
  for (const id of Object.keys(tr.named).sort()) {
    const p = get(world.state, id);
    const v = tr.visits.find(x => x.id === tr.named[id]);
    if (!p || p.place !== org.place) { if (v) v.out = Math.min(v.out, T); delete tr.named[id]; }
  }
  if (!isOpenAt(org, T + 1)) return;
  const servers = serversAt(world, org, staff);
  for (const p of list(world.state, 'person', x => x.place === org.place && x.id !== world.state.player && x.alive !== false && x.doing === 'customer' && !(x.transit && x.transit.arr > T))) {
    if (tr.named[p.id]) continue;
    const spot = placements(world, org.place).get(p.id)?.spot;
    const v = plan(world, org, T, T + 1, 100, servers, { ...p, seatSpot: spot?.id ?? null });
    tr.named[p.id] = v.id;
    const ev = append(world, { type: 'business', ok: true, verb: 'order', actor: p.id, outcome: { org: org.id, visit: v.id, wares: v.wares, cents: v.cents, by: v.by }, causes: [] });
    if (v.by && v.by.startsWith('person:')) {
      const server = get(world.state, v.by);
      const how = (server.mood ?? 60) >= 60 ? 'cheerful as ever' : (server.mood ?? 60) >= 40 ? 'busy' : 'worried, and short with people';
      memory(world, p.id, ev, 'visit', 'Had ' + wareList(org, v.wares) + ' at ' + nameOf(world, org.id) + ', served by ' + shortName(world, v.by) + ' (' + how + ').', [org.id, v.by], 1);
    }
  }
}
export function wareList(org, wares) {
  const names = wares.map(id => wareOf(org, id)?.name ?? id);
  const counts = new Map(); for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
  const parts = [...counts].map(([n, c]) => c === 1 ? n : c + ' × ' + n.replace(/^(a|an) /, ''));
  return parts.length <= 1 ? (parts[0] ?? 'a coffee') : parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1];
}

// ---------------------------------------------------------------- talk at the tables
/**
 * Two customers at a table talk. What they say comes from what such people know (talk of the town: knowledge
 * flagged `gossip`) and from what they saw (the wait, the server's mood, the weather). Anyone in the room may
 * overhear a piece of gossip by the same rule as overhearing any conversation (less private, more likely).
 */
function planTalk(world, org, a, b) {
  const gossip = list(world.state, 'knowledge', k => k.gossip && !k.lie);
  const pick = nextInt(world.state, R, gossip.length + 3);
  const at = Math.max(a.sitAt ?? 0, b.sitAt ?? 0) + 2 + nextInt(world.state, R, 6);
  a.talk = { t: at, k: pick < gossip.length ? gossip[pick].id : null, key: pick < gossip.length ? 'gossip' : ['wait', 'weather', 'server'][pick - gossip.length], with: b.id };
}
function smallTalk(world, org, T) {
  const tick = P(world).tick;
  for (const v of org.trade.visits) {
    const tk = v.talk;
    if (!tk || tk.done || tk.t > T || tk.t <= T - tick * 3) continue;
    tk.done = true;
    if (!tk.k) continue;
    const k = get(world.state, tk.k);
    const ev = append(world, { type: 'talk', ok: true, verb: 'small-talk', actor: org.id, outcome: { visit: v.id, with: tk.with, knowledge: tk.k }, causes: [] });
    // the existing overhearing rule: (100 - sensitivity) / overhearDiv percent, for each person who could hear
    const site = siteOf(world, org.place), seat = v.sit && movedFixtures(world, site).find(f => spotsOf(f).some(s => s.id === v.sit));
    const room = seat?.room ?? null;
    for (const p of list(world.state, 'person', x => x.place === org.place && x.alive !== false && !k.knownBy.includes(x.id))) {
      if (room && sightOf(world, p.id, org.place, room) !== 'room') continue;
      const pct = div(100 - (k.sens ?? 0), P(world).overhearDiv);
      if (nextInt(world.state, 'overhear-tables', 100) >= pct) continue;
      hear(world, p.id, k.id, null, 'overheard', ev);
      memory(world, p.id, ev, 'overheard', 'Overheard two customers at ' + nameOf(world, org.id) + ': ' + k.claim, [org.id, k.id], 3);
      (ev.outcome.overheard ??= []).push({ who: p.id, knowledge: k.id });
    }
  }
}

// ---------------------------------------------------------------- lines (deterministic, no random draws)
const pick = (arr, salt) => arr[hashOf(salt) % arr.length];
const TONE = m => (m ?? 60) >= 58 ? 'warm' : (m ?? 60) >= 38 ? 'neutral' : 'cold';
const ORDER = {
  coffee: ['Just a coffee, please.', 'Coffee, black.', 'A small coffee.', 'Coffee to go, thanks.'],
  latte: ['A latte, please.', 'Can I get a latte?', 'Latte, extra hot.', 'One latte.'],
  muffin: ['A blueberry muffin, please.', 'Just a muffin.'],
  sandwich: ['The turkey sandwich.', 'A turkey sandwich, please.'],
  many: ['It\'s an office run: two lattes, a coffee and two muffins.', 'Big order, sorry. It\'s for the whole team.', 'Okay, I\'ve got a list…'],
};
const ALSO = { // the second thing in an order
  coffee: ['And a coffee.', 'Plus a coffee.'], latte: ['And a latte.', 'And a latte, please.'],
  muffin: ['And a blueberry muffin.', 'Muffin too.'], sandwich: ['And the turkey sandwich.', 'And a sandwich.'],
};
const GREET = {
  warm: ['Hi there! What can I get you?', '{hello}! What\'ll it be?', 'Hello, love. What\'ll it be?', 'What can I get you, sweetheart?'],
  neutral: ['What can I get you?', 'Hi. What\'ll it be?', 'Next, please.'],
  cold: ['Next.', 'Yes?', 'What do you want?'],
};
const HAND = {
  warm: ['Here you go. Enjoy!', 'There you are, {price}. Have a good one!', 'Careful, it\'s hot.'],
  neutral: ['{price}, please.', 'That\'s {price}.', 'Here you go.'],
  cold: ['{price}.', 'Here.', '{price}. Next.'],
};
const THANKS = ['Thanks.', 'Thank you!', 'Cheers.', 'Keep the change.'];
const WAITED = ['Finally.', 'Busy today, huh?', 'Took a while…', 'I\'m going to be late.'];
const BALK = ['Forget it, the line\'s too long.', 'No time for this.', '…I\'ll go to Starbucks.'];
const TALK = {
  gossip: ['Did you hear? {claim}', 'Somebody told me: {claim}', 'You know what I heard? {claim}'],
  wait: ['That line was long today.', 'Twenty minutes for a latte. Worth it, though.', 'They need more people behind that counter.'],
  weather: ['Cold out there.', 'The fog came in early.', 'At least it\'s not raining.'],
  server: ['{name} looks tired today, doesn\'t {she}?', '{name} is always so nice.', 'Something\'s up with {name}. {She} barely said a word.'],
  reply: ['Huh. Really?', 'No kidding.', 'That figures.', 'Everything\'s changing round here.', 'Mm.'],
};

/**
 * What is said during a visit, in order: [{ t, who: 'customer' | 'server' | 'friend', text }]. Times are minutes
 * (fractions allowed: views animate between them). Built from the visit record and the world only, so every view
 * shows the same words.
 */
export function visitLines(world, org, v) {
  if (v.balk) return [{ t: v.q - 0.5, who: 'customer', text: pick(BALK, v.id) }];
  const out = [];
  if (v.s !== null) {
    const tone = TONE(v.m);
    const price = dollars(v.cents);
    const hello = minuteOfDay(v.s) < 11 * 60 ? 'Morning' : minuteOfDay(v.s) < 17 * 60 ? 'Afternoon' : 'Evening';
    out.push({ t: v.s, who: 'server', text: pick(GREET[tone], v.id + 'g').replace('{hello}', hello) });
    const ws = v.wares;
    const say = ws.length > 3 ? pick(ORDER.many, v.id) : ws.slice(0, 2).map((w, i) => pick((i ? ALSO : ORDER)[w] ?? ORDER.coffee, v.id + i)).join(' ');
    out.push({ t: v.s + 0.3, who: 'customer', text: say });
    if (v.s - v.q >= 4) out.push({ t: v.s + 0.15, who: 'customer', text: pick(WAITED, v.id + 'w') });
    out.push({ t: v.r - 0.4, who: 'server', text: pick(HAND[tone], v.id + 'h').replace('{price}', price) });
    out.push({ t: v.r - 0.1, who: 'customer', text: pick(THANKS, v.id + 't') });
  }
  if (v.talk) {
    const k = v.talk.k && get(world.state, v.talk.k);
    const server = v.by && get(world.state, v.by);
    let key = v.talk.key;
    if (key === 'server' && !server) key = 'weather';
    let text = pick(TALK[key], v.id + 'k').replace('{claim}', k?.claim ?? '');
    if (key === 'server') {
      const she = server.body?.sex === 'm' ? 'he' : 'she';
      text = ((server.mood ?? 60) < 45 ? pick([TALK.server[0], TALK.server[2]], v.id) : TALK.server[1])
        .replace('{name}', shortName(world, server.id)).replace('{she}', she).replace('{She}', she[0].toUpperCase() + she.slice(1));
    }
    out.push({ t: v.talk.t, who: 'customer', text });
    out.push({ t: v.talk.t + 0.6, who: 'friend', text: pick(TALK.reply, v.id + 'r') });
  }
  return out;
}

/** What a server is doing at minute m (fractional): { visit, phase: 'order' | 'make' | 'hand' } or null. */
export function serverDoing(org, who, m) {
  for (const v of org.trade?.visits ?? []) {
    if (v.by !== who || v.s === null || v.balk || m < v.s || m >= v.r + 0.2) continue;
    const phase = m < v.s + 0.6 ? 'order' : m < v.r - 0.5 ? 'make' : 'hand';
    return { visit: v, phase };
  }
  return null;
}

// ---------------------------------------------------------------- the weeks before the game starts
/**
 * The books of the weeks before a world starts, summarised day by day with the same numbers trade runs on (the hour's
 * table, reputation, a day's weather, the staffing the rota gives, the average order). No customer is simulated one by
 * one here and no money moves: the café's account at the start already holds the result. Seeded (stream 'history').
 */
export function summariseDays(world, org, fromDay, toDay) {
  const ob = org.business, out = [];
  const avg = averageTicket(org);
  for (let d = fromDay; d < toDay; d++) {
    const t0 = d * DAY, wd = weekday(t0);
    const rec = { d, customers: 0, takings: 0, tips: 0, food: 0, overhead: 0, wages: 0, short: 0, closedHours: 0, staffMin: {}, partial: 0, summary: 1 };
    const weather = 84 + nextInt(world.state, 'history', 27);
    for (const hb of ob.hours.filter(h => daysOk(h.days, wd))) {
      for (let m = hm(hb.from); m < hm(hb.to); m += 60) {
        const hh = div(m, 60), t = t0 + m;
        const staff = rotaAt(world, org, t);
        for (const s of staff) rec.staffMin[s.id] = (rec.staffMin[s.id] ?? 0) + 60;
        const table = (wd === 6 && ob.satCustomers) ? ob.satCustomers : ob.customers;
        let N = Math.trunc((table[String(hh)] ?? 0) * (50 + (org.reputation ?? 60)) / 110 * weather / 100 * staffingPct(org, staff, t) / 100);
        if (N > 0) N = Math.max(0, N + nextInt(world.state, 'history', Math.max(1, (N >> 3) * 2 + 1)) - (N >> 3));
        rec.customers += N;
        rec.takings += N * avg + (nextInt(world.state, 'history', 2 * (ob.ticketSpread ?? 0) + 1) - (ob.ticketSpread ?? 0)) * N;
        rec.tips += N * (ob.tipCents ?? 0);
      }
    }
    rec.takings = Math.max(0, rec.takings);
    rec.food = div(rec.takings * ob.foodPct, 100);
    rec.overhead = rec.takings > 0 ? ob.dailyOverheadCents : 0;
    out.push(rec);
  }
  return out;
}
/** The average order at the business (weights over the day's hours, by the hour's customers). */
export function averageTicket(org) {
  const ob = org.business;
  if (!ob.orders?.length) return ob.ticketCents;
  let num = 0, den = 0;
  for (const [h, n] of Object.entries(ob.customers)) {
    const opts = ordersFor(org, +h); if (!opts.length) continue;
    const w = opts.reduce((s, o) => s + o.weight, 0);
    const c = opts.reduce((s, o) => s + o.weight * priced(org, o.wares).cents, 0);
    num += n * div(c, w); den += n;
  }
  return den ? div(num, den) : ob.ticketCents;
}
/** Who the rota has at work at minute t (their shift blocks), with their role. */
function rotaAt(world, org, t) {
  const out = [];
  const m = minuteOfDay(t), wd = weekday(t);
  for (const p of list(world.state, 'person', x => (x.jobs ?? []).some(j => j.org === org.id && j.active))) {
    const j = activeJobs(p).find(j => j.org === org.id);
    if ((j.shifts ?? []).some(b => daysOk(b.days, wd) && m >= hm(b.from) && m < hm(b.to))) out.push({ id: p.id, role: j.role ?? 'front' });
  }
  return out;
}

void sortedSet; void moodShift; void feel; void newKnowledge; void roomOf; void orgAt; void stationOf;

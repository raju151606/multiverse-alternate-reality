// Offers and decisions. An offer is a record with terms, a deadline and a status. Whoever decides for the
// party it is addressed to weighs it with built-in scoring: their goals and character (traits), what they
// know (knowledge items carry "sway" on stances and "odds" on how others will answer), how they feel
// about the people involved, and the pressure others have put on them. They accept, decline, counter,
// withdraw or wait. A higher authority in an organisation can take a decision over when they know of it
// and care enough. Nothing here names a person or a story: the scenario supplies the data.
import { get, put, list, sortedSet } from './store.mjs';
import { nextId } from './ids.mjs';
import { nextInt } from './rng.mjs';
import { append } from './log.mjs';
import { DAY, dollars, whenText, dayText, hm, minuteOfDay } from './calendar.mjs';
import { monthlyBooks } from './business.mjs';
import { feel, adjust, pressureOf, knows, knownItems, newKnowledge, hear, memory, nameOf, P, trait, clamp, moodShift } from './people.mjs';
import { sendLetter } from './mail.mjs';

const prov = world => ({ kind: world.state.divergedAt === null ? 'generated' : 'alternate' });
const div = (a, b) => Math.trunc(a / b);

/** Who decides for a party: a person decides for themselves; an organisation's overseer (a higher authority
 *  who has taken a matter over), else its manager, else its first signatory. */
export function deciderFor(world, partyId) {
  const r = get(world.state, partyId);
  if (!r) return null;
  if (r.type === 'person') return r.id;
  return r.overseer ?? r.decider ?? r.signatories?.[0] ?? null;
}
const repOf = (world, partyId) => { const r = get(world.state, partyId); return r?.type === 'person' ? r.id : (r?.owner ?? r?.decider ?? r?.signatories?.[0]); };

export const openOffers = (world, f) => list(world.state, 'offer', o => o.status === 'open' && (!f || f(o)));
/** People weigh only the offers they know about. */
export const knownOffer = (world, who, o) => !o.knowledge || knows(world, who, o.knowledge);
/** Offers someone believes are still open: open ones they know of, and ones that ended without their hearing. */
export function believedOpen(world, who, f) {
  return list(world.state, 'offer', o => (o.status === 'open' || (o.status !== 'accepted' && !knownItems(world, who, k => k.claimKey === 'decided:' + o.id).length)) && knownOffer(world, who, o) && (!f || f(o)));
}
const goalWeight = (world, who, kind, target) => list(world.state, 'goal', g => g.owner === who && g.kind === kind && (!target || g.target === target)).reduce((m, g) => Math.max(m, g.weight), 0);

/** Sum of the sway that knowledge held by `who` puts on a stance key ("stay:place:cafe", "tenant:org:cafe"). */
export function sway(world, who, key) {
  let s = 0;
  for (const k of knownItems(world, who, k => k.sway)) for (const w of k.sway) if (w.key === key && (!w.who || w.who === who)) s += w.v;
  return s;
}

/** What `who` believes the odds are (0..100) that a matter goes a given way ("accept:offer:renewal"),
 *  from the most recent knowledge they hold about it, else the default. */
export function odds(world, who, key, dflt = P(world).defaultOdds) {
  let best = null;
  for (const k of knownItems(world, who, k => k.odds && k.odds[key] !== undefined && (!k.oddsFor || k.oddsFor === who))) if (!best || k.t > best.t || (k.t === best.t && k.id > best.id)) best = k;
  return best ? best.odds[key] : dflt;
}

const stanceVal = (world, who, key) => pressureOf(world, who, key) + sway(world, who, key);

export function currentLease(world, premises) {
  return list(world.state, 'contract', c => c.kind === 'lease' && c.premises === premises && c.status === 'active')[0] ?? null;
}

/** Money and pledges an organisation's decider counts on: its account, accepted loans not yet spent,
 *  and part of the owner's own savings (less, the prouder they are). */
function reserveOf(world, d, org) {
  const owner = get(world.state, d);
  return org.cents + (org.till ?? 0) + Math.trunc((owner?.cents ?? 0) * (100 - trait(world, d, 'pride')) / 200);
}

// ---------------------------------------------------------------- lease values
/** Value to a tenant's decider of renting `premises` at `rent` (cents/month). Higher is better. */
export function tenantValue(world, d, tenantId, o) {
  const org = get(world.state, tenantId);
  const B = monthlyBooks(world, org);
  const pct = o.takingsPct ?? 100, fixedPct = o.fixedPct ?? 100;
  const gross = div(div(B.takings * pct, 100) * (100 - B.foodPct), 100);
  const net = gross - div(B.fixed * fixedPct, 100) - o.rentCents - (o.extraMonthlyCents ?? 0);
  const here = o.premises === org.place;
  const keep = goalWeight(world, d, 'keep-business', tenantId);
  const attach = here ? div(keep, 2) : div(keep, 10);
  const money = div(net, 15000);
  const cur = currentLease(world, org.place);
  const increase = Math.max(0, o.rentCents - (cur?.rentCents ?? o.rentCents));
  const reserve = reserveOf(world, d, org);
  // can the reserve carry a year of the increase while trade catches up?
  const cover = increase > 0 ? clamp(div(reserve * 100, increase * 12), 0, 100) : 100;
  const risk = div(div(increase, 5000) * trait(world, d, 'caution') * (100 - cover), 10000);
  const moving = here ? 0 : P(world).movingCost;
  const stance = stanceVal(world, d, 'stay:' + o.premises);
  return { value: attach + money - risk - moving + stance, parts: { attach, money, risk, moving, stance, net, cover } };
}

/** Value to a landlord's decider of letting `premises` to `tenant` at `rent`. */
export function landlordValue(world, d, premises, tenant, rent) {
  const cur = currentLease(world, premises);
  const curRent = cur?.rentCents ?? rent;
  const money = div(div(rent - curRent, 10000) * trait(world, d, 'greed'), 100);
  const repW = goalWeight(world, d, 'reputation');
  const sitting = cur && cur.tenant === tenant ? div(repW, 2) : -div(repW, 2);
  const rep = repOf(world, tenant);
  const like = rep ? div(feel(world, d, rep).like - 50, 3) : 0;
  const maxR = Math.max(rent, ...openOffers(world, o => o.kind === 'lease' && o.premises === premises).map(o => o.rentCents));
  const fairP = stanceVal(world, d, 'fair:' + premises);
  const fair = maxR > curRent ? div(fairP * (maxR - rent), maxR - curRent) : 0;
  const stance = stanceVal(world, d, 'tenant:' + tenant);
  return { value: money + sitting + like + fair + stance, parts: { money, sitting, like, fair, stance } };
}

function noise(world, d) { const n = P(world).decisionNoise; return nextInt(world.state, 'minds', 2 * n + 1) - n; }

// ---------------------------------------------------------------- the decision procedures
/** The options a decider has about the lease offers addressed to `tenantId`, scored. */
export function tenantOptions(world, d, tenantId) {
  const org = get(world.state, tenantId);
  const offers = believedOpen(world, d, o => o.kind === 'lease' && o.to === tenantId);
  const opts = offers.map(o => ({ do: 'accept', offer: o.id, ...tenantValue(world, d, tenantId, o) }));
  const close = { do: 'decline-all', value: -div(goalWeight(world, d, 'keep-business', tenantId), 3) + P(world).closeRelief, parts: {} };
  opts.push(close);
  const fromLandlord = offers.find(o => o.premises === org.place && !o.counterOf);
  const countered = openOffers(world, o => o.counterOf && o.from === tenantId).length > 0 || (org.countered ?? []).includes(fromLandlord?.id);
  if (fromLandlord && !countered && !fromLandlord.final) {
    const cur = currentLease(world, org.place);
    const rent = div((cur?.rentCents ?? fromLandlord.rentCents) * (100 + trait(world, d, 'counterRaise')), 100);
    if (rent < fromLandlord.rentCents) {
      const v = tenantValue(world, d, tenantId, { ...fromLandlord, rentCents: rent });
      const p = odds(world, d, 'counter:' + org.place, P(world).counterOdds);
      const fallback = Math.max(close.value, ...opts.filter(x => x.offer && x.offer !== fromLandlord.id).map(x => x.value));
      opts.push({ do: 'counter', offer: fromLandlord.id, rent, value: div(p * v.value + (100 - p) * fallback, 100) - 2, parts: { odds: p, ...v.parts } });
    }
  }
  return opts.sort((a, b) => b.value - a.value || (a.do < b.do ? -1 : 1));
}

/** Options for a landlord's decider about one premises. */
export function landlordOptions(world, d, landlordId, premises) {
  const cur = currentLease(world, premises);
  const mine = openOffers(world, o => o.kind === 'lease' && o.from === landlordId && o.premises === premises && knownOffer(world, d, o));
  const incoming = openOffers(world, o => o.kind === 'lease' && o.to === landlordId && o.premises === premises && knownOffer(world, d, o));
  const opts = [];
  const valueOf = (tenant, rent) => landlordValue(world, d, premises, tenant, rent);
  const bestIn = incoming.map(o => ({ o, v: valueOf(o.from, o.rentCents) })).sort((a, b) => b.v.value - a.v.value)[0];
  const vacant = { value: P(world).vacantValue };
  const alt = bestIn ? Math.max(bestIn.v.value, vacant.value) : vacant.value;
  for (const m of mine) {
    const p = odds(world, d, 'accept:' + m.id);
    const v = valueOf(m.to, m.rentCents);
    opts.push({ do: 'wait', offer: m.id, value: div(p * v.value + (100 - p) * alt, 100), parts: { odds: p, ...v.parts } });
    if (bestIn) opts.push({ do: 'withdraw-accept', offer: m.id, accept: bestIn.o.id, value: bestIn.v.value - div(P(world).withdrawCost * trait(world, d, 'caution'), 50), parts: bestIn.v.parts });
  }
  for (const i of incoming) {
    // cannot let the same space twice: an open offer of our own comes first, unless this answers it
    if (mine.length && !mine.some(m => m.id === i.counterOf)) continue;
    opts.push({ do: 'accept', offer: i.id, ...valueOf(i.from, i.rentCents) });
  }
  if (!mine.length && incoming.length) opts.push({ do: 'wait', value: div(alt * 3, 4), parts: {} });
  // amend: offer the sitting tenant a fair renewal instead (the decider's own idea of fair)
  if (cur && (mine.length || incoming.length)) {
    const rent = div(cur.rentCents * (100 + trait(world, d, 'fairRaise')), 100);
    const already = mine.find(m => m.to === cur.tenant && m.rentCents <= rent);
    if (!already) opts.push({ do: 'amend', tenant: cur.tenant, rent, value: valueOf(cur.tenant, rent).value - div(P(world).amendCost * trait(world, d, 'stubborn'), 50), parts: valueOf(cur.tenant, rent).parts });
  }
  return opts.sort((a, b) => b.value - a.value || (a.do < b.do ? -1 : 1));
}

// ---------------------------------------------------------------- acting on decisions
function offerEvent(world, verb, actor, o, extra = {}, causes = []) {
  return append(world, { type: 'offer', ok: true, verb, actor, outcome: { offer: o.id, kind: o.kind, from: o.from, to: o.to, status: o.status, ...extra }, causes });
}

/** Creates an offer and the knowledge of it (known to the maker and, by letter or in person, the recipient). */
export function makeOffer(world, fields, how = 'letter', causes = []) {
  const o = put(world.state, { id: nextId(world.state, 'offer'), type: 'offer', status: 'open', made: world.state.t, provenance: prov(world), ...fields });
  const by = fields.by ?? deciderFor(world, fields.from);
  const k = newKnowledge(world, { topic: fields.topic ?? 'offers', claim: fields.claim, about: sortedSet([fields.from, fields.to, ...(fields.premises ? [fields.premises] : [])]), knownBy: [by], offer: o.id, sens: fields.sens ?? 30, owner: by, sway: fields.sway, odds: fields.odds });
  o.knowledge = k.id;
  const ev = offerEvent(world, 'make', by, o, { claim: fields.claim, terms: termsOf(o) }, causes);
  const rcpt = deciderFor(world, fields.to);
  if (how === 'letter') sendLetter(world, by, rcpt, [k.id], ev.id, P(world).postDelay);
  else if (rcpt) { hear(world, rcpt, k.id, by, 'told', ev); memory(world, rcpt, ev, 'offer', fields.claim, [fields.from], 5); }
  memory(world, by, ev, 'made-offer', fields.claim, [fields.to], 4);
  return { offer: o, event: ev };
}

export function termsOf(o) {
  if (o.kind === 'lease') return { rentCents: o.rentCents, premises: o.premises, starts: o.starts ?? null, deadline: o.deadline };
  if (o.kind === 'job') return { salaryCents: o.salaryCents, starts: o.starts, deadline: o.deadline };
  if (o.kind === 'loan') return { cents: o.cents, monthlyCents: o.monthlyCents, deadline: o.deadline };
  return {};
}

function announce(world, o, ev, text, to = [], d = null) {
  // a signed deal is soon common knowledge; one that fell through stays as private as the offer was
  const orig = get(world.state, o.knowledge);
  const quiet = o.status !== 'accepted' && orig ? { sens: orig.sens ?? 10, owner: orig.owner } : { sens: 10 };
  const k = newKnowledge(world, { topic: o.topic ?? 'offers', claim: text, about: sortedSet([o.from, o.to, ...(o.premises ? [o.premises] : [])]), // the one who decided knows at once; the other side hears by letter (a lapse is plain to both)
    knownBy: d ? [d] : sortedSet([deciderFor(world, o.from), deciderFor(world, o.to)].filter(Boolean)), offer: o.id, ...quiet, decided: o.status, claimKey: 'decided:' + o.id, worry: o.kind === 'lease' ? 35 : 15, odds: { ['accept:' + o.id]: o.status === 'accepted' ? 100 : 0 } });
  for (const who of to) if (who && !k.knownBy.includes(who)) sendLetter(world, deciderFor(world, o.to), who, [k.id], ev.id, P(world).postDelay);
  return k;
}

/** Accepts an offer on behalf of its recipient: contracts, money and the knock-on declines. */
export function accept(world, o, d, causes = []) {
  o.status = 'accepted'; o.decided = world.state.t; o.decidedBy = d;
  const ev = offerEvent(world, 'accept', d, o, { terms: termsOf(o) }, causes);
  const text = nameOf(world, o.to) + ' accepted ' + nameOf(world, o.from) + '\'s offer: ' + o.gives + '.';
  if (o.kind === 'lease') {
    const tenant = o.tenant ?? (get(world.state, o.to)?.business ? o.to : o.from);
    const landlord = tenant === o.to ? o.from : o.to;
    put(world.state, { id: nextId(world.state, 'contract'), type: 'contract', kind: 'lease', status: 'active', tenant, landlord, premises: o.premises, rentCents: o.rentCents, starts: o.starts, ends: o.ends ?? null, payDay: 1, fromOffer: o.id, provenance: prov(world) });
    // the same space cannot be let twice; the tenant needs only one new home
    for (const x of openOffers(world, x => x.kind === 'lease' && x.id !== o.id && ((x.premises === o.premises && (x.starts ?? 0) === (o.starts ?? 0)) || x.to === tenant || x.from === tenant))) decline(world, x, deciderFor(world, x.to), [ev.id], 'superseded');
    const curLease = currentLease(world, get(world.state, tenant).place);
    if (o.premises !== get(world.state, tenant).place && curLease) { curLease.leaving = true; get(world.state, tenant).moving = { to: o.premises, from: curLease.ends }; }
  } else if (o.kind === 'job') {
    const worker = get(world.state, o.to);
    worker.jobs = [...(worker.jobs ?? []), { org: o.from, role: o.role, salaryCents: o.salaryCents, dayCents: o.dayCents, starts: o.starts, shifts: o.shifts, active: true, since: world.state.t }];
    worker.orgs = sortedSet([...(worker.orgs ?? []), o.from]);
  } else if (o.kind === 'loan') {
    const lender = get(world.state, o.from), borrower = get(world.state, o.to);
    const c = Math.min(o.cents, lender.cents);
    lender.cents -= c; borrower.cents += c;
    put(world.state, { id: nextId(world.state, 'contract'), type: 'contract', kind: 'loan', status: 'active', lender: o.from, borrower: o.to, balanceCents: c, monthlyCents: o.monthlyCents, repayFrom: o.repayFrom, payDay: 15, fromOffer: o.id, provenance: prov(world) });
    ev.outcome.cents = c;
  }
  const k = announce(world, o, ev, text, o.notify ?? [], d);
  ev.outcome.knowledge = k.id;
  for (const who of d ? [d] : [deciderFor(world, o.to), deciderFor(world, o.from)]) if (who) memory(world, who, ev, 'deal', text, [o.from, o.to], 6);
  const maker = deciderFor(world, o.from);
  if (maker && maker !== d) sendLetter(world, d, maker, [k.id], ev.id, o.kind === 'loan' ? 0 : P(world).postDelay);
  return ev;
}

export function decline(world, o, d, causes = [], why = 'declined') {
  o.status = why === 'expired' ? 'expired' : why === 'withdrawn' ? 'withdrawn' : 'declined';
  o.decided = world.state.t; o.decidedBy = d;
  const ev = offerEvent(world, why === 'withdrawn' ? 'withdraw' : why === 'expired' ? 'expire' : 'decline', d ?? o.to, o, { why }, causes);
  const text = why === 'withdrawn' ? nameOf(world, o.from) + ' withdrew the offer: ' + o.gives + '.'
    : why === 'expired' ? 'The offer lapsed without an answer: ' + o.gives + '.'
      : nameOf(world, o.to) + ' turned down the offer: ' + o.gives + '.';
  const k = announce(world, o, ev, text, [], d);
  ev.outcome.knowledge = k.id;
  const other = why === 'withdrawn' ? deciderFor(world, o.to) : deciderFor(world, o.from);
  if (other && other !== d) sendLetter(world, d ?? other, other, [k.id], ev.id, why === 'superseded' ? P(world).postDelay : P(world).postDelay);
  for (const who of d ? [d] : [deciderFor(world, o.to), deciderFor(world, o.from)]) if (who) memory(world, who, ev, 'deal-off', text, [o.from, o.to], 4);
  return ev;
}

/** Deadlines: an open offer past its deadline lapses. */
export function runDeadlines(world, t) {
  for (const o of openOffers(world, o => o.deadline !== undefined && o.deadline <= t)) decline(world, o, null, [], 'expired');
}

/** The daily decision a decider makes about the offers in front of them (tenant side and landlord side). */
export function decideOffers(world, d, t, force = false) {
  const acts = [];
  const me = get(world.state, d);
  const parties = [d, ...(list(world.state, 'organisation', o => deciderFor(world, o.id) === d).map(o => o.id))];
  for (const party of parties) {
    const org = get(world.state, party);
    // tenant side
    const incomingLease = org.business ? believedOpen(world, d, o => o.kind === 'lease' && o.to === party) : [];
    if (incomingLease.length) {
      const opts = tenantOptions(world, d, party);
      const nz = noise(world, d);
      const best = opts[0], second = opts[1];
      const deadline = Math.min(...incomingLease.map(o => o.deadline ?? t + 30 * DAY));
      const daysLeft = div(deadline - t, DAY);
      const urgent = force || daysLeft < 1;
      // the more time is left, the clearer the lead must be before committing (or the option simply very good)
      const commit = urgent || best.value + nz - (second?.value ?? 0) >= P(world).commitMargin + daysLeft * P(world).commitPerDay || best.value + nz >= P(world).sureThing;
      acts.push({ party, side: 'tenant', opts: opts.map(o => ({ do: o.do, offer: o.offer, value: o.value })), noise: nz, commit });
      if (best.do === 'counter') counter(world, d, party, best);
      // (an offer that ended without their hearing cannot be taken up: they find that out when they try)
      else if (commit && best.do === 'accept' && get(world.state, best.offer).status === 'open') accept(world, get(world.state, best.offer), d);
      else if (commit && best.do === 'decline-all' && urgent) for (const o of incomingLease.filter(o => o.status === 'open')) decline(world, o, d);
    }
    // landlord side, per premises with something open
    const premisesSet = incomingLease.length ? [] : sortedSet(openOffers(world, o => o.kind === 'lease' && (o.from === party || o.to === party) && !(org.business && o.to === party) && knownOffer(world, d, o)).map(o => o.premises));
    for (const premises of premisesSet) {
      const opts = landlordOptions(world, d, party, premises);
      if (!opts.length) continue;
      const nz = noise(world, d);
      const best = opts[0];
      const wait = opts.find(o => o.do === 'wait');
      acts.push({ party, side: 'landlord', premises, opts: opts.map(o => ({ do: o.do, offer: o.offer, value: o.value })), noise: nz });
      // a counter-offer gets a prompt answer: taken if it is the best course, otherwise turned down
      for (const c of openOffers(world, o => o.counterOf && o.to === party && o.premises === premises)) if (!(best.do === 'accept' && best.offer === c.id)) decline(world, c, d);
      if (best.do === 'accept') accept(world, get(world.state, best.offer), d);
      else if (best.do === 'withdraw-accept') { decline(world, get(world.state, best.offer), d, [], 'withdrawn'); accept(world, get(world.state, best.accept), d); }
      else if (best.do === 'amend' && (!wait || best.value + nz - wait.value >= 0)) amend(world, d, party, premises, best);
    }
    // loans and investments offered to this party
    for (const o of openOffers(world, o => o.kind === 'loan' && o.to === party && knownOffer(world, d, o))) {
      const v = loanValue(world, d, party, o);
      acts.push({ party, side: 'borrower', offer: o.id, value: v });
      if (v + noise(world, d) >= 0) accept(world, o, d);
      else if (force || (o.deadline - t) < DAY) decline(world, o, d);
    }
  }
  return acts;
}

/** A loan is worth taking if it lifts the borrower's best option by more than it costs their pride. */
export function loanValue(world, d, party, o) {
  const org = get(world.state, party);
  if (!org.business) return div(o.cents, 10000) - div(trait(world, d, 'pride'), 2);
  const before = tenantOptions(world, d, party)[0]?.value ?? 0;
  org.cents += o.cents;
  const after = tenantOptions(world, d, party)[0]?.value ?? 0;
  org.cents -= o.cents;
  const lowCash = org.cents < org.business.minCashCents ? 20 : 0;
  return after - before + lowCash - div(trait(world, d, 'pride'), 5) + stanceVal(world, d, 'lender:' + o.from);
}

function counter(world, d, party, opt) {
  const orig = get(world.state, opt.offer);
  const org = get(world.state, party);
  org.countered = sortedSet([...(org.countered ?? []), orig.id]);
  const claim = nameOf(world, d) + ' answered ' + nameOf(world, orig.from) + ' with a counter-offer: ' + dollars(opt.rent, true) + ' a month instead of ' + dollars(orig.rentCents, true) + '.';
  makeOffer(world, {
    kind: 'lease', from: party, to: orig.from, by: d, premises: orig.premises, rentCents: opt.rent, starts: orig.starts, ends: orig.ends, tenant: party, landlord: orig.from,
    deadline: Math.max(orig.deadline, world.state.t + 3 * DAY), counterOf: orig.id, topic: orig.topic, gives: 'rent the premises at ' + dollars(opt.rent, true) + ' a month', wants: 'a renewal', claim,
  }, 'letter');
}

function amend(world, d, landlord, premises, opt) {
  const cur = currentLease(world, premises);
  for (const m of openOffers(world, o => o.kind === 'lease' && o.from === landlord && o.premises === premises)) decline(world, m, d, [], 'withdrawn');
  for (const i of openOffers(world, o => o.kind === 'lease' && o.to === landlord && o.premises === premises && o.from !== cur.tenant)) decline(world, i, d);
  const old = list(world.state, 'offer', o => o.kind === 'lease' && o.from === landlord && o.premises === premises).sort((a, b) => b.made - a.made)[0];
  const claim = nameOf(world, d) + ' offers ' + nameOf(world, cur.tenant) + ' a renewal at ' + dollars(opt.rent, true) + ' a month.';
  return makeOffer(world, {
    kind: 'lease', from: landlord, to: cur.tenant, by: d, premises, rentCents: opt.rent, starts: old?.starts ?? cur.ends, ends: old?.ends ?? null, tenant: cur.tenant, landlord,
    deadline: world.state.t + 14 * DAY, final: true, topic: old?.topic ?? 'lease', gives: 'a renewal at ' + dollars(opt.rent, true) + ' a month', wants: 'a signature', claim,
    odds: { ['counter:' + premises]: 0 },
  }, 'letter');
}

/** Higher authority: a signatory who outranks the decider, knows of an open matter and would decide it
 *  differently by more than their reluctance to interfere, takes it over. */
export function runOversight(world, t) {
  const events = [];
  for (const org of list(world.state, 'organisation', o => o.authority && !o.overseer)) {
    const cur = deciderFor(world, org.id);
    const rank = org.authority[cur] ?? 0;
    for (const s of Object.keys(org.authority).sort()) {
      if (org.authority[s] <= rank) continue;
      const premisesSet = sortedSet(openOffers(world, o => o.kind === 'lease' && (o.from === org.id || o.to === org.id) && knownOffer(world, s, o)).map(o => o.premises));
      for (const premises of premisesSet) {
        const mineOpts = landlordOptions(world, s, org.id, premises);
        const theirs = landlordOptions(world, cur, org.id, premises)[0];
        if (!mineOpts.length || !theirs) continue;
        // judge the other's course by what the overseer knows of it; an offer they have not heard of looks like waiting
        const theirChoiceForMe = mineOpts.find(o => o.do === theirs.do && o.offer === theirs.offer) ?? mineOpts.find(o => o.do === 'wait');
        if (!theirChoiceForMe) continue;
        const margin = mineOpts[0].value - theirChoiceForMe.value;
        if (mineOpts[0].do === theirChoiceForMe.do && mineOpts[0].offer === theirChoiceForMe.offer) continue;
        // the more they trust the one in charge, the more it takes to step in
        if (margin < trait(world, s, 'meddle') + div(feel(world, s, cur).trust, 3)) continue;
        org.overseer = s;
        const ev = append(world, { type: 'authority', ok: true, verb: 'take-over', actor: s, outcome: { org: org.id, from: cur, premises, margin, wants: mineOpts[0].do }, causes: [] });
        const k = newKnowledge(world, { topic: 'lease', claim: nameOf(world, s) + ' has taken the decision about ' + nameOf(world, premises) + ' out of ' + nameOf(world, cur) + '\'s hands.', about: [org.id, premises, s, cur], knownBy: [s, cur], sens: 20, odds: { ['counter:' + premises]: 70 } });
        ev.outcome.knowledge = k.id;
        adjust(world, cur, s, 0, -P(world).feel.overruled);
        moodShift(world, cur, -10);
        memory(world, cur, ev, 'overruled', k.claim, [s, premises], 7);
        memory(world, s, ev, 'took-over', k.claim, [cur, premises], 6);
        events.push(ev);
        decideOffers(world, s, t);
        break;
      }
      if (org.overseer) break;
    }
  }
  return events;
}

// Minds: what people do on their own. Every half hour each simulated person who is awake and free looks at
// their situation and picks the best of a small library of general behaviours, scored with built-in
// weights: keep an appointment they made; make the decisions that are theirs to make; tell someone present
// news they would care about; confront someone they have caught out; push an offer they made; appeal to a
// higher authority; ask a wealthy friend for help; offer help to a friend in trouble; hire and interview.
// The scoring is the "adviser": the built-in one is here, and an AI adviser could later rank the same
// candidates (see adviser.mjs) — its answer would then be recorded as an input, so replays never call it.
import { get, list, sortedSet } from './store.mjs';
import { nextInt, chance } from './rng.mjs';
import { append } from './log.mjs';
import { DAY, minuteOfDay, hm, weekday, whenText, dayText, dollars } from './calendar.mjs';
import { enact } from './world.mjs';
import { feel, adjust, knownItems, newKnowledge, hear, sensitivityFor, relevance, memory, nameOf, shortName, P, trait, moodShift, fadePressure, clamp } from './people.mjs';
import { deciderFor, openOffers, decideOffers, tenantOptions, makeOffer, decline, runOversight, odds } from './offers.mjs';
import { planTalk, investScore } from './talk.mjs';
import { asleep, intended, activeJobs } from './routines.mjs';
import { sendLetter } from './mail.mjs';
import { builtinAdviser } from './adviser.mjs';

const div = (a, b) => Math.trunc(a / b);
const noise = (world, n) => nextInt(world.state, 'minds', 2 * n + 1) - n;
const free = (world, p, t) => p && p.alive !== false && (p.busyUntil ?? 0) <= t && !asleep(world, p, t) && !(p.transit && p.transit.arr > t);
const say = (world, a) => enact(world, { verb: 'converse', by: { kind: 'self' }, ...a });

export function runMinds(world, t) {
  const M = P(world).minds;
  if (minuteOfDay(t) === 0) dailyUpkeep(world, t);
  if (t % M.every !== 0) return;
  runOversight(world, t);
  for (const p of list(world.state, 'person', x => x.id !== world.state.player && x.routine)) {
    if (!free(world, p, t)) continue;
    decisions(world, p, t);
    hiring(world, p, t);
    if (!free(world, p, t)) continue;
    const cands = candidates(world, p, t);
    const pick = builtinAdviser.choose(world, p.id, cands);
    if (pick !== null && cands[pick].score >= cands[pick].bar) cands[pick].run();
  }
  staffing(world, t);
}

// ---------------------------------------------------------------- daily upkeep
function dailyUpkeep(world, t) {
  fadePressure(world);
  for (const p of list(world.state, 'person')) { if (p.mood !== undefined) p.mood += p.mood < 60 ? 1 : p.mood > 60 ? -1 : 0; }
}

// ---------------------------------------------------------------- decisions that are theirs to make
function decisions(world, p, t) {
  const M = P(world).minds;
  const mine = openOffers(world, o => deciderFor(world, o.to) === p.id || (deciderFor(world, o.from) === p.id && o.kind === 'lease'));
  if (!mine.length) return;
  const at = hm(p.decideAt ?? M.decideAt);
  const due = mine.some(o => o.deadline !== undefined && o.deadline > t && o.deadline <= t + M.every && deciderFor(world, o.to) === p.id);
  const fresh = mine.some(o => o.made >= t - M.every && deciderFor(world, o.to) === p.id && o.counterOf);
  if (minuteOfDay(t) !== at && !due && !fresh) return;
  const acts = decideOffers(world, p.id, t, due);
  if (acts.length) append(world, { type: 'decision', ok: true, verb: 'weigh', actor: p.id, outcome: { acts }, causes: [] });
  // what a tenant now thinks of their chances becomes something they know (and may share)
  for (const a of acts.filter(a => a.side === 'tenant')) mindset(world, p, a);
}

/** A decider's view of their own situation, as a knowledge item others can hear about (and be swayed by). */
function mindset(world, p, a) {
  const org = get(world.state, a.party);
  const lead = a.opts[0];
  const landlordOffer = openOffers(world, o => o.kind === 'lease' && o.to === a.party && o.premises === org.place && !o.counterOf)[0];
  if (!landlordOffer) return;
  const leaning = lead.do === 'accept' && lead.offer === landlordOffer.id ? 'sign' : lead.do === 'accept' ? 'move' : lead.do === 'counter' ? 'counter' : 'close';
  p.leaning ??= {};
  if (p.leaning[a.party] === leaning) return;
  p.leaning[a.party] = leaning;
  const alt = lead.do === 'accept' && lead.offer !== landlordOffer.id ? get(world.state, lead.offer) : null;
  const text = leaning === 'sign' ? shortName(world, p.id) + ' is leaning toward signing the renewal at ' + dollars(landlordOffer.rentCents, true) + '.'
    : leaning === 'counter' ? shortName(world, p.id) + ' wants to bargain the rent down before deciding.'
      : leaning === 'move' ? shortName(world, p.id) + ' does not think ' + shortName(world, a.party) + ' can pay ' + dollars(landlordOffer.rentCents, true) + ' a month, and means to move to ' + nameOf(world, alt.premises) + '.'
        : shortName(world, p.id) + ' does not think ' + shortName(world, a.party) + ' can pay ' + dollars(landlordOffer.rentCents, true) + ' a month; she may have to close.';
  const pctAccept = leaning === 'sign' ? 80 : leaning === 'counter' ? 35 : 10;
  newKnowledge(world, {
    topic: landlordOffer.topic ?? 'lease', claim: text, about: [p.id, a.party, org.place], knownBy: [p.id], owner: p.id, sens: leaning === 'sign' ? 25 : 50,
    worry: leaning === 'sign' ? 10 : 35, odds: { ['accept:' + landlordOffer.id]: pctAccept }, mindsetOf: a.party,
    sway: leaning === 'sign' ? [] : [{ key: 'tenant:' + a.party, v: 8 }, { key: 'fair:' + org.place, v: 8 }, { key: 'invest:' + a.party, v: 10 }],
  });
}

// ---------------------------------------------------------------- hiring
function hiring(world, p, t) {
  for (const org of list(world.state, 'organisation', o => o.opening && o.opening.manager === p.id && !o.opening.closed)) {
    const op = org.opening, wd = weekday(t), m = minuteOfDay(t);
    // trouble: the business may freeze hiring (each week, by chance)
    if (wd === 1 && m === hm('09:00') && op.risk && !op.frozen && chance(world.state, 'risk', op.risk[0], op.risk[1])) freeze(world, org, t);
    if (op.frozen) continue;
    if (wd >= 1 && wd <= 5 && m === hm(op.reviewAt ?? '10:00')) {
      for (const ap of op.applicants.filter(x => x.stage === 'applied')) {
        const s = ap.cv + div(feel(world, p.id, ap.who).like, 4) + noise(world, 10);
        ap.reviews = (ap.reviews ?? 0) + 1;
        if (s >= op.inviteBar) {
          let at = t - m + hm(op.interviewAt ?? '15:00') + 2 * DAY;
          while (weekday(at) === 0 || weekday(at) === 6) at += DAY;
          ap.stage = 'invited'; ap.at = at;
          const k = newKnowledge(world, { topic: 'job', claim: nameOf(world, p.id) + ' called: ' + nameOf(world, org.id) + ' wants you to come in for an interview on ' + whenText(at) + ', at ' + nameOf(world, org.place) + '.', about: [org.id, ap.who, p.id], knownBy: [p.id], sens: 30, owner: ap.who, appointment: { at, place: org.place, with: p.id } });
          const ev = append(world, { type: 'hiring', ok: true, verb: 'invite', actor: p.id, outcome: { org: org.id, who: ap.who, at, score: s, knowledge: k.id }, causes: [] });
          sendLetter(world, p.id, ap.who, [k.id], ev.id, 0);
          p.agenda = [...(p.agenda ?? []), { id: 'ag:interview-' + at, from: at - 15, to: at + 75, place: org.place, doing: 'work', why: 'interview' }];
        } else if (ap.reviews >= 3) reject(world, org, p, ap, 'after reading the application');
      }
    }
    for (const ap of op.applicants.filter(x => x.stage === 'invited' && t > x.at + 60)) {
      ap.stage = 'no-show'; adjust(world, p.id, ap.who, -10, -10);
      reject(world, org, p, ap, 'after the missed interview');
    }
    for (const ap of op.applicants.filter(x => x.stage === 'interviewed' && t >= x.at + 18 * 60 && m >= hm('10:00') && m < hm('18:00'))) {
      if (ap.score >= op.bar) {
        let starts = t - m + 7 * DAY + hm('09:00');
        while (weekday(starts) !== 1) starts += DAY;
        ap.stage = 'offered';
        const { offer, event } = makeOffer(world, {
          kind: 'job', from: org.id, to: ap.who, by: p.id, role: op.role, salaryCents: op.salaryCents, dayCents: div(op.salaryCents * 12, 260), starts, shifts: op.shifts, deadline: t + 3 * DAY, topic: 'job',
          gives: 'a job as ' + op.role + ' at ' + dollars(op.salaryCents * 12, true) + ' a year', wants: 'a start on ' + dayText(starts),
          claim: nameOf(world, org.id) + ' offers you the ' + op.role + ' job: ' + dollars(op.salaryCents * 12, true) + ' a year, starting ' + dayText(starts) + '. Answer within three days.',
          owner: ap.who, sens: 30,
        }, 'letter');
        offer.notify = [];
        void event;
      } else reject(world, org, p, ap, 'after the interview');
    }
  }
}

function reject(world, org, p, ap, when) {
  ap.stage = 'rejected';
  const k = newKnowledge(world, { topic: 'job', claim: nameOf(world, org.id) + ' wrote: they will not be taking the application further (' + when + ').', about: [org.id, ap.who], knownBy: [p.id], sens: 20, owner: ap.who });
  const ev = append(world, { type: 'hiring', ok: true, verb: 'reject', actor: p.id, outcome: { org: org.id, who: ap.who, knowledge: k.id }, causes: [] });
  sendLetter(world, p.id, ap.who, [k.id], ev.id, 'post');
}

function freeze(world, org, t) {
  const op = org.opening;
  op.frozen = true;
  const k = newKnowledge(world, { topic: 'job', claim: nameOf(world, org.id) + ' has frozen all hiring: customers have not paid for sales it booked.', about: [org.id], knownBy: sortedSet([op.manager, ...op.applicants.map(a => a.who)]).filter(x => x === op.manager), sens: 35, owner: op.manager, worry: 20 });
  const ev = append(world, { type: 'hiring', ok: true, verb: 'freeze', actor: org.id, outcome: { org: org.id, knowledge: k.id }, causes: [] });
  for (const o of openOffers(world, o => o.kind === 'job' && o.from === org.id)) decline(world, o, op.manager, [ev.id], 'withdrawn');
  for (const ap of op.applicants.filter(a => ['applied', 'invited', 'interviewed'].includes(a.stage))) { ap.stage = 'frozen'; sendLetter(world, op.manager, ap.who, [k.id], ev.id, 'post'); }
}

// ---------------------------------------------------------------- behaviour candidates
function candidates(world, p, t) {
  const B = P(world).minds, out = [];
  const here = list(world.state, 'person', q => q.id !== p.id && q.place === p.place && free(world, q, t));
  // 1. an appointment made earlier, with its person here now
  for (const a of (p.agenda ?? []).filter(a => a.purpose && a.from <= t && t < a.to && a.place === p.place)) {
    const q = get(world.state, a.purpose.target);
    if (!q || q.place !== p.place || !free(world, q, t)) continue;
    out.push({ kind: 'keep-appointment', score: 100, bar: 0, run: () => { p.agenda = p.agenda.filter(x => x.id !== a.id); purpose(world, p, q, a.purpose, t); } });
  }
  // 2. confront someone here they have caught out
  for (const k of knownItems(world, p.id, k => k.impact && k.impact.blame && !(p.confronted ?? []).includes(k.id) && k.impact.victims.some(v => v === p.id || (p.orgs ?? []).includes(v)))) {
    const q = here.find(q => q.id === k.impact.blame);
    if (!q) continue;
    out.push({ kind: 'confront', score: 40 + k.impact.severity, bar: B.confrontBar, run: () => say(world, { actor: p.id, to: q.id, act: 'confront', knowledge: k.id }) });
  }
  // 3. tell someone here news they would care about
  for (const q of here) {
    if ((p.lastShare?.[q.id] ?? -1e9) > t - B.shareGap) continue;
    const f = feel(world, p.id, q.id);
    let best = null, bestS = -1e9;
    for (const k of knownItems(world, p.id, k => !k.knownBy.includes(q.id) && !(k.doubtedBy ?? []).includes(q.id) && k.shareable !== false && !(k.lie && k.liar !== p.id && false))) {
      if (k.owner === q.id) continue;
      const s = relevance(world, q.id, k) + div(f.like, 5) + div(trait(world, p.id, 'chatty'), 5) - sensitivityFor(world, p.id, k) + (k.impact && k.impact.victims.includes(q.id) ? 20 : 0);
      if (s > bestS) { bestS = s; best = k; }
    }
    if (!best) continue;
    out.push({ kind: 'share', score: bestS + noise(world, 8), bar: B.shareBar, run: () => { p.lastShare = { ...(p.lastShare ?? {}), [q.id]: t }; say(world, { actor: p.id, to: q.id, act: 'tell', knowledge: best.id }); } });
  }
  // 4. push an offer they made (in person if the other side is here; otherwise plan a visit)
  for (const o of openOffers(world, o => o.by === p.id && o.kind === 'lease' && !o.counterOf)) {
    const d = deciderFor(world, o.to);
    if (!d || d === p.id) continue;
    const last = p.lastPush?.[o.id] ?? -1e9;
    if (t - last < B.pushGap) continue;
    const want = o.premises && (p.wants ?? '').length ? 30 : 30;
    const qHere = here.find(q => q.id === d);
    const key = get(world.state, o.to).business ? 'stay:' + o.premises : 'tenant:' + o.from;
    out.push({
      kind: 'push', score: want + noise(world, 6), bar: B.pushBar, run: () => {
        p.lastPush = { ...(p.lastPush ?? {}), [o.id]: t };
        if (qHere) say(world, { actor: p.id, to: d, act: 'persuade', party: key, sign: 1 });
        else planTalk(world, p.id, d, { kind: 'push', key, offer: o.id }, 4);
        raiseIfStale(world, p, o, t);
      },
    });
  }
  // 5-7 are weighed once a day, at the hour the person takes stock
  if (minuteOfDay(t) !== hm(p.decideAt ?? B.decideAt)) return out;
  // 5. appeal over the other side's head, to an authority who likes them
  for (const org of list(world.state, 'organisation', o => o.business && deciderFor(world, o.id) === p.id)) {
    const lo = openOffers(world, o => o.kind === 'lease' && o.to === org.id && o.premises === org.place && !o.counterOf)[0];
    if (!lo) continue;
    if ((p.lastAppeal ?? -1e9) > t - B.appealGap) continue;
    const landlord = get(world.state, lo.from);
    const opts = tenantOptions(world, p.id, org.id);
    const keep = opts.find(x => x.do === 'accept' && x.offer === lo.id);
    if (opts[0].do === 'accept' && opts[0].offer === lo.id) continue;
    const daysLeft = div(lo.deadline - t, DAY);
    for (const auth of Object.keys(landlord.authority ?? {}).sort()) {
      if (auth === deciderFor(world, landlord.id) || (landlord.authority[auth] ?? 0) <= (landlord.authority[deciderFor(world, landlord.id)] ?? 0)) continue;
      const fa = feel(world, p.id, auth);
      const s = div(fa.like, 3) + (daysLeft <= 7 ? B.urgency : 0) - div(trait(world, p.id, 'pride'), 3) + noise(world, 12);
      out.push({ kind: 'appeal', score: s, bar: B.appealBar, run: () => { p.lastAppeal = t; planTalk(world, p.id, auth, { kind: 'appeal', key: 'tenant:' + org.id, org: org.id }, 5); } });
    }
  }
  // 6. ask a wealthy friend for help (proud people rarely do)
  for (const org of list(world.state, 'organisation', o => o.business && deciderFor(world, o.id) === p.id)) {
    const lo = openOffers(world, o => o.kind === 'lease' && o.to === org.id && o.premises === org.place && !o.counterOf)[0];
    if (!lo || (p.lastAskHelp ?? -1e9) > t - B.askHelpGap) continue;
    if (openOffers(world, o => o.kind === 'loan' && o.to === org.id).length) continue;
    const daysLeft = div(lo.deadline - t, DAY);
    for (const w of list(world.state, 'person', w => w.id !== p.id && trait(world, w.id, 'investor') >= 50)) {
      const s = div(feel(world, p.id, w.id).like, 3) + (daysLeft <= 7 ? B.urgency : 0) - div(trait(world, p.id, 'pride'), 2) + noise(world, 12);
      out.push({ kind: 'ask-help', score: s, bar: B.askHelpBar, run: () => { p.lastAskHelp = t; planTalk(world, p.id, w.id, { kind: 'ask-invest', org: org.id }, 4); } });
    }
  }
  // 7. offer help to a friend whose business is in trouble (investors who know of it)
  if (trait(world, p.id, 'investor') >= 50 && (p.lastOfferHelp ?? -1e9) <= t - B.offerHelpGap) {
    for (const org of list(world.state, 'organisation', o => o.business && o.owner && o.owner !== p.id)) {
      if (openOffers(world, o => o.kind === 'loan' && o.from === p.id && o.to === org.id).length) continue;
      if (list(world.state, 'offer', o => o.kind === 'loan' && o.from === p.id && o.to === org.id).length) continue;
      const worried = knownItems(world, p.id, k => (k.about ?? []).includes(org.id) && (k.worry ?? 0) >= 20).length;
      if (!worried) continue;
      const s = investScore(world, p.id, org.owner, org.id) - B.unpromptedHelp + noise(world, 10);
      out.push({ kind: 'offer-help', score: s, bar: P(world).invest.yes, run: () => { p.lastOfferHelp = t; planTalk(world, p.id, org.owner, { kind: 'invest-talk', party: org.id }, 3); } });
    }
  }
  return out;
}

/** An offer that is not being taken up may be sweetened, up to the maker's limit. */
function raiseIfStale(world, p, o, t) {
  const lim = p.limits?.maxRentCents;
  if (!lim || t - o.made < 7 * DAY || o.rentCents >= lim) return;
  const rent = Math.min(lim, o.rentCents + (p.limits.raiseStepCents ?? 50000));
  decline(world, o, p.id, [], 'withdrawn');
  makeOffer(world, { ...strip(o), rentCents: rent, deadline: Math.max(o.deadline, t + 7 * DAY), gives: o.gives.replace(/\$[\d,]+/, dollars(rent, true)), claim: (o.claim ?? get(world.state, o.knowledge)?.claim ?? o.gives).replace(/\$[\d,]+/, dollars(rent, true)), replaces: o.id, sway: get(world.state, o.knowledge)?.sway, sens: get(world.state, o.knowledge)?.sens, odds: get(world.state, o.knowledge)?.odds }, 'told');
}
const strip = o => { const { id, status, made, knowledge, provenance, decided, decidedBy, ...rest } = o; return rest; };

/** Carries out an appointment's purpose with the person met. */
function purpose(world, p, q, pu, t) {
  switch (pu.kind) {
    case 'push': say(world, { actor: p.id, to: q.id, act: 'persuade', party: pu.key, sign: 1 }); break;
    case 'persuade': say(world, { actor: p.id, to: q.id, act: 'persuade', party: pu.key, sign: pu.sign ?? 1 }); break;
    case 'appeal': {
      // make the case, with whatever they know that would move the listener
      const tell = knownItems(world, p.id, k => !k.knownBy.includes(q.id) && ((k.sway ?? []).some(w => w.key === pu.key) || (k.odds && k.mindsetOf === pu.org))).sort((a, b) => (a.id < b.id ? -1 : 1));
      let busy = t;
      for (const k of tell.slice(0, 2)) { p.busyUntil = t; say(world, { actor: p.id, to: q.id, act: 'tell', knowledge: k.id }); busy += 10; }
      p.busyUntil = t;
      say(world, { actor: p.id, to: q.id, act: 'persuade', party: pu.key, sign: 1 });
      p.busyUntil = Math.max(p.busyUntil, busy + 15);
      break;
    }
    case 'ask-invest': say(world, { actor: p.id, to: q.id, act: 'request', request: 'invest', party: pu.org }); break;
    case 'invest-talk': {
      // the investor hears the owner out, then makes up their own mind
      say(world, { actor: p.id, to: q.id, act: 'ask', topic: 'money' });
      const s = investScore(world, p.id, q.id, pu.party) + noise(world, 10);
      const I = P(world).invest;
      const ev = append(world, { type: 'decision', ok: true, verb: 'consider-investing', actor: p.id, outcome: { org: pu.party, score: s, bar: I.yes }, causes: [] });
      if (s >= I.yes) {
        const cents = clamp(I.minCents + (s - I.yes) * I.perPointCents, I.minCents, Math.min(I.maxCents, div(p.cents, 20)));
        makeOffer(world, {
          kind: 'loan', from: p.id, to: pu.party, by: p.id, cents, monthlyCents: div(cents, 36), repayFrom: t + 365 * DAY, deadline: t + 7 * DAY, topic: 'money',
          gives: 'an interest-free loan of ' + dollars(cents, true) + ' for ' + shortName(world, pu.party), wants: 'repayment from next year',
          claim: nameOf(world, p.id) + ' offers ' + nameOf(world, pu.party) + ' an interest-free loan of ' + dollars(cents, true) + ', repayable from next year.',
          sway: [{ key: 'stay:' + get(world.state, pu.party).place, v: 6 }],
        }, 'told', [ev.id]);
      }
      break;
    }
    default: break;
  }
}

// ---------------------------------------------------------------- staffing
/** An owner short of a worker for several days hires a part-timer (anonymous; costs a weekly wage). */
function staffing(world, t) {
  if (minuteOfDay(t) !== hm('18:00')) return;
  for (const org of list(world.state, 'organisation', o => o.business && o.owner)) {
    const lost = list(world.state, 'person', p => (p.jobs ?? []).some(j => j.org === org.id && ((!j.active && j.ended && t - j.ended >= 2 * DAY) || (j.active && (j.missed ?? 0) >= 3))) && p.id !== org.owner).length;
    if ((org.extraStaff ?? 0) - (org.business.baseExtraStaff ?? 0) >= lost) continue;
    org.extraStaff = (org.extraStaff ?? 0) + 1;
    const k = newKnowledge(world, { topic: 'work', claim: nameOf(world, org.owner) + ' has taken on a part-timer at ' + nameOf(world, org.id) + '.', about: [org.id, org.owner], knownBy: [org.owner], sens: 0, worry: 5 });
    append(world, { type: 'business', ok: true, verb: 'hire-help', actor: org.owner, outcome: { org: org.id, extraStaff: org.extraStaff, knowledge: k.id }, causes: [] });
  }
}

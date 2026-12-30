// Player strategies for automated play-throughs of the café-lease slice. Each strategy only uses what a
// player could: the acts play.mjs offers (conversation acts, context actions, moving about), chosen by
// looking at what Luis can see and knows. None of them reads anything the player could not.
import { readFileSync } from 'node:fs';
import { createWorld, advance } from '../src/world.mjs';
import { get, list } from '../src/store.mjs';
import { talkActs, contextActs, moveActs, goTo, perform, reachable, journal } from '../src/play.mjs';
import { knows, knownItems, feel } from '../src/people.mjs';
import { activeJobs, shiftAt } from '../src/routines.mjs';
import { isOpen } from '../src/business.mjs';
import { DAY, minuteOfDay, weekday, hm, dollars } from '../src/calendar.mjs';
import { parseISO } from '../src/clock.mjs';

export const SCENARIO = JSON.parse(readFileSync(new URL('../scenarios/cafe-lease.json', import.meta.url), 'utf8'));
export const LUIS = 'person:luis';
const STEP = 30;

// ---------------------------------------------------------------- small helpers a player would use
const me = w => get(w.state, LUIS);
const hour = w => Math.floor(minuteOfDay(w.state.t) / 60);
const near = (w, id) => reachable(w).some(q => q.id === id);
const say = (w, id, pred) => { const a = talkActs(w, id).find(x => pred(x.action, x)); return a ?? null; };
const ctx = (w, pred) => contextActs(w).find(x => pred(x)) ?? null;
const wait = (n = STEP) => ({ id: 'wait', group: 'rest', label: 'Wait', action: null, advance: n });
const cafeJob = w => activeJobs(me(w)).find(j => j.org === 'org:cafe');

/** Turns up for café shifts, goes home at night and sleeps. Returns an act or null. */
function dutiful(w, memo) {
  const p = me(w), t = w.state.t;
  // on a shift: at his post, serving whoever comes, an hour at a time (a work act walks him back first if he left it)
  if (p.shift && p.shift.until > t) {
    if (p.shift.steady > t) return null;
    return ctx(w, x => x.group === 'work' && (x.action?.verb === 'go' || x.label === 'Work for an hour'));
  }
  // a newer job comes first once it has started
  const other = activeJobs(p).find(j => j.org !== 'org:cafe' && (!j.starts || j.starts <= t));
  for (const j of other ? [other] : activeJobs(p).filter(j => !j.starts || j.starts <= t)) {
    const org = get(w.state, j.org);
    const sh = shiftAt(w, j, t) ?? shiftAt(w, j, t + 25);
    if (!sh || (org.business && !isOpen(org, Math.max(t, sh.from)))) continue;
    if (p.place !== org.place) return goTo(w, org.place);
    if (t >= sh.from - 5) { const a = ctx(w, x => x.group === 'work' && x.action?.verb === 'work' && !x.waitFirst); if (a) return a; }
    return wait(Math.max(1, Math.min(STEP, sh.from - t)));
  }
  // off work and away from the block: come back
  if (get(w.state, p.place)?.offstage && !(memo.stayOff > t)) return goTo(w, 'place:street');
  const h = hour(w);
  if (h >= 22 || h < 6) {
    if (p.place !== p.home) return goTo(w, p.home);
    return ctx(w, x => x.action?.verb === 'sleep');
  }
  return null;
}

/** Reads Monica's letter on the desk in the café's back room (he has a key), if he has not seen it. */
function readLetter(w) {
  if (knows(w, LUIS, 'kn:renewal-terms')) return null;
  const p = me(w), h = hour(w);
  if (h >= 17 && h < 22 && !(p.shift && p.shift.until > w.state.t)) {
    const go = goTo(w, 'place:cafe', LUIS, 'f0.back');
    if (go) return go;
    return ctx(w, x => x.action?.verb === 'read' && x.action.item === 'holding:renewal-letter');
  }
  return null;
}

/** Tells a person, one at a time, the things he knows that bear on a stance; then the persuasion. */
function lobby(w, memo, who, keys, items) {
  memo.told ??= {};
  for (const k of items) {
    const tag = who + k;
    if ((memo.told[tag] ?? 0) >= 3 || !knows(w, LUIS, k) || knows(w, who, k)) continue;
    const a = say(w, who, x => x.act === 'tell' && x.knowledge === k);
    memo.told[tag] = (memo.told[tag] ?? 0) + 1;
    if (a) return a;
  }
  for (const key of keys) {
    const tag = who + key + Math.floor(w.state.t / DAY);
    if (memo.told[tag]) continue;
    memo.told[tag] = true;
    const a = say(w, who, x => x.act === 'persuade' && x.party === key && x.sign === 1);
    if (a) return a;
  }
  return null;
}

/** The latest mindset Rosa has shown about the lease, if Luis has heard it. */
const rosaMind = w => knownItems(w, LUIS, k => k.mindsetOf === 'org:cafe').sort((a, b) => b.t - a.t)[0]?.id;

// ---------------------------------------------------------------- the strategies
export const STRATEGIES = {
  'do nothing': () => null,

  'work every shift': (w, memo) => dutiful(w, memo),

  'take the Errandly job': (w, memo) => {
    const p = me(w), t = w.state.t;
    // the interview, when called
    const appt = knownItems(w, LUIS, k => k.appointment && k.appointment.at > t - 30).sort((a, b) => a.appointment.at - b.appointment.at)[0];
    if (appt && t >= appt.appointment.at - 45 && t <= appt.appointment.at + 50 && !memo.interviewed) {
      memo.stayOff = appt.appointment.at + 60;
      if (p.place !== appt.appointment.place) return goTo(w, appt.appointment.place);
      const a = say(w, appt.appointment.with, x => x.act === 'interview' && x.approach === 'honest');
      if (a) { memo.interviewed = true; return a; }
      return wait(10);
    }
    // a job offer: take it, and tell Mum he is leaving
    const offer = ctx(w, x => x.group === 'offer' && x.action.answer === 'accept' && /job/.test(x.label));
    if (offer) return offer;
    const newJob = activeJobs(p).find(j => j.org === 'org:errandly');
    if (newJob && cafeJob(w) && near(w, 'person:rosa')) {
      const a = say(w, 'person:rosa', x => x.act === 'request' && x.request === 'quit');
      if (a) return a;
    }
    return dutiful(w, memo);
  },

  'get Celia to invest': (w, memo) => {
    const d = dutiful(w, memo);
    if (near(w, 'person:celia')) {
      const l = lobby(w, memo, 'person:celia', [], ['kn:renewal-terms', 'kn:cafe-books', rosaMind(w)].filter(Boolean));
      if (l) return l;
      const day = Math.floor(w.state.t / DAY);
      if (!memo.loan && !(memo.askedOn >= day - 2) && knows(w, 'person:celia', 'kn:renewal-terms')) {
        memo.askedOn = day;
        const a = say(w, 'person:celia', x => x.act === 'request' && x.request === 'invest');
        if (a) return a;
      }
    }
    if (knownItems(w, LUIS, k => /loan/.test(k.claim) && /Celia/.test(k.claim)).length) memo.loan = true;
    return readLetter(w) ?? d;
  },

  'persuade Frank': (w, memo) => {
    const p = me(w), t = w.state.t;
    const d = dutiful(w, memo);
    // find things out first: Mum's mind, Frank's whereabouts and history, Pixelvault's terms
    for (const [who, topic] of [['person:rosa', 'lease'], ['person:eleanor', 'frank'], ['person:eleanor', 'eleanor'], ['person:kevin', 'pixelvault']]) {
      const tag = who + topic + Math.floor(t / (2 * DAY));
      memo.asked ??= {};
      if (near(w, who) && !memo.asked[tag]) { memo.asked[tag] = true; const a = say(w, who, x => x.act === 'ask' && x.topic === topic); if (a) return a; }
    }
    if (near(w, 'person:frank')) {
      const l = lobby(w, memo, 'person:frank', ['tenant:org:cafe', 'fair:place:cafe'], ['kn:renewal-terms', rosaMind(w), 'kn:mission-space', 'kn:pixelvault-offer', 'kn:monica-lawyer', 'kn:frank-promise'].filter(Boolean));
      if (l) return l;
      memo.lobbied = Math.max(memo.lobbied ?? 0, t);
    }
    // a Sunday visit to Frank's house, once he knows where it is
    if (weekday(t) === 0 && hour(w) >= 13 && hour(w) < 17 && knows(w, LUIS, 'kn:frank-where') && knows(w, LUIS, 'kn:renewal-terms') && !(memo.visited >= t - 6 * DAY)) {
      memo.stayOff = t + 180;
      if (p.place !== 'place:frank-house') return goTo(w, 'place:frank-house');
      memo.visited = t;
    }
    if (p.place === 'place:frank-house' && !near(w, 'person:frank')) memo.stayOff = 0;
    if (p.place === 'place:frank-house' && memo.lobbied >= t - 30) memo.stayOff = 0;
    return readLetter(w) ?? d;
  },

  'steal from the till': (w, memo) => {
    const p = me(w), day = Math.floor(w.state.t / DAY);
    if (p.shift && p.shift.until > w.state.t && hour(w) >= 11 && memo.took !== day) {
      const a = ctx(w, x => x.group === 'till' && x.action.cents === 5000);
      if (a) { memo.took = day; return a; }
    }
    return dutiful(w, memo);
  },

  'unscripted mix': (w, memo) => {
    // a seeded, deliberately aimless player: mostly keeps a life going, sometimes does whatever comes to hand
    memo.r = ((memo.r ?? 2024) * 1103515245 + 12345) % 2147483648;
    const roll = n => { memo.r = (memo.r * 1103515245 + 12345) % 2147483648; return memo.r % n; };
    const d = dutiful(w, memo);
    if (roll(100) < 70 && d) return d;
    if (roll(100) < 25) {
      const people = reachable(w);
      const options = [...people.flatMap(q => talkActs(w, q.id).filter(a => a.group !== 'threaten')), ...contextActs(w).filter(a => a.action), ...moveActs(w)];
      if (options.length) return options[roll(options.length)];
    }
    return d;
  },
};

// ---------------------------------------------------------------- running and summing up
export function play(strategy, { seed = 7, days = 22 } = {}) {
  const w = createWorld(SCENARIO, seed);
  const end = w.state.t + days * DAY;
  const memo = {};
  const fn = typeof strategy === 'function' ? strategy : STRATEGIES[strategy];
  let acts = 0, refused = 0;
  while (w.state.t < end) {
    const a = fn(w, memo);
    if (!a) { advance(w, Math.min(STEP, end - w.state.t)); continue; }
    const r = perform(w, a);
    if (a.action) { acts++; if (r && !r.ok) { refused++; advance(w, Math.min(10, end - w.state.t)); } }
    else if (!a.advance) advance(w, Math.min(STEP, end - w.state.t));
  }
  return { world: w, acts, refused };
}

const MAY = parseISO('2000-05-01T00:00');

/** Plain facts about how a run ended. */
export function ending(w) {
  const s = w.state;
  const lease = list(s, 'contract', c => c.kind === 'lease' && c.status === 'active' && c.starts >= MAY);
  const here = lease.find(c => c.premises === 'place:cafe');
  const mission = lease.find(c => c.tenant === 'org:cafe' && c.premises !== 'place:cafe');
  const cafe = get(s, 'org:cafe'), rosa = get(s, 'person:rosa'), luis = get(s, LUIS);
  let cafeFate;
  if (here && here.tenant === 'org:cafe') cafeFate = 'stays (renewed at ' + dollars(here.rentCents, true) + ')';
  else if (mission) cafeFate = 'moving to the Mission (' + dollars(mission.rentCents, true) + ')' + (here ? '; ' + get(s, here.tenant).short + ' gets the space' : '');
  else if (here) cafeFate = 'closing; ' + get(s, here.tenant).short + ' gets the space';
  else if (cafe.closing) cafeFate = 'closing';
  else cafeFate = 'undecided';
  const loans = list(s, 'contract', c => c.kind === 'loan' && c.borrower === 'org:cafe').map(c => get(s, c.lender)?.short + ' ' + dollars(c.balanceCents, true));
  const trust = {};
  for (const id of ['person:rosa', 'person:tomasz', 'person:celia', 'person:eleanor', 'person:frank', 'person:monica', 'person:kevin', 'person:andre']) trust[get(s, id).short] = feel(w, id, LUIS).trust;
  const knowsAny = (who, pred) => knownItems(w, who, pred).length > 0;
  const facts = {
    'Rosa knows Pixelvault bid': knowsAny('person:rosa', k => k.topic === 'pixelvault' && /offered/.test(k.claim)),
    'Rosa knows Luis applied': knows(w, 'person:rosa', 'kn:luis-applied'),
    'Frank knows the renewal terms': knows(w, 'person:frank', 'kn:renewal-terms'),
    'Frank knows Rosa may leave': knowsAny('person:frank', k => k.mindsetOf === 'org:cafe' || k.id === 'kn:mission-space'),
    'Frank took over': !!get(s, 'org:halloran').overseer,
    'Rosa suspects Luis of the till': knowsAny('person:rosa', k => k.topic === 'till' && (k.about ?? []).includes(LUIS)),
  };
  return { cafe: cafeFate, rosaCash: cafe.cents + rosa.cents, cafeCash: cafe.cents, loans, luisJobs: activeJobs(luis).map(j => get(s, j.org).short), luisCash: luis.cents, trust, facts, t: s.t };
}

export function summaryLine(name, e) {
  const tr = Object.entries(e.trust).map(([k, v]) => k + ' ' + v).join(', ');
  const kn = Object.entries(e.facts).filter(([, v]) => v).map(([k]) => k).join('; ') || 'nothing much';
  return `${name}: café ${e.cafe}; café cash ${dollars(e.cafeCash, true)}, Rosa's own ${dollars(e.rosaCash - e.cafeCash, true)}${e.loans.length ? '; loans: ' + e.loans.join(', ') : ''}; Luis ${e.luisJobs.length ? 'works at ' + e.luisJobs.join(' + ') : 'has no job'}, has ${dollars(e.luisCash, true)}; trust in Luis: ${tr}; known: ${kn}.`;
}

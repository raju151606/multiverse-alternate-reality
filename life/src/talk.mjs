// Conversation acts. One general verb, "converse", carries an act: chat, ask (about a topic), tell (a
// knowledge item), persuade (toward a stance), request (a favour of a known type), give (money), lie (a
// claim), threaten (with someone's secret), show (an item), interview, confront, quit, excuse.
// The outcome comes from the listener's knowledge, mood, feelings toward the speaker, goals and seeded
// chance; the reply is picked from templates (lines.mjs). Players and simulated people use the same acts.
import { get, list, sortedSet } from './store.mjs';
import { nextInt } from './rng.mjs';
import { append } from './log.mjs';
import { dollars, DAY, minuteOfDay, hm, whenText } from './calendar.mjs';
import { feel, adjust, moodShift, press, pressureOf, knows, knownItems, newKnowledge, hear, sensitivityFor, relevance, careFor, memory, nameOf, shortName, P, trait, clamp } from './people.mjs';
import { line, toneOf } from './lines.mjs';
import { deciderFor, openOffers, makeOffer, sway, tenantOptions } from './offers.mjs';
import { sendLetter } from './mail.mjs';
import { activeJobs, intended } from './routines.mjs';

const div = (a, b) => Math.trunc(a / b);
const roll = (world, n) => nextInt(world.state, 'talk', n);
/** What someone asked about a topic would come out with first: the weightiest, most relevant, least private. */
const askOrder = (world, holder, asker, k) => (k.weight ?? 10) + (relevance(world, asker, k) >> 1) - (sensitivityFor(world, holder, k) >> 1);

export const ACT_MINUTES = { chat: 5, ask: 10, tell: 10, persuade: 15, request: 15, give: 5, lie: 10, threaten: 10, show: 10, interview: 45, confront: 15 };

/** Words for a stance key, for menus and replies. */
export function stanceText(world, key, sign = 1) {
  const [kind, ...rest] = key.split(':'); const id = rest.join(':');
  const n = shortName(world, id);
  if (kind === 'tenant') return sign > 0 ? 'keep ' + n + ' as the tenant' : 'turn ' + n + ' down';
  if (kind === 'fair') return 'ask a fair rent for ' + n;
  if (kind === 'stay') return sign > 0 ? (get(world.state, id)?.staySay ?? 'go for ' + n) : 'give up on ' + n;
  if (kind === 'invest') return 'back ' + n + ' with money';
  if (kind === 'lender') return 'take ' + n + '\'s money';
  return key;
}

function speakerVars(world, speaker, listener) {
  const s = get(world.state, speaker);
  const f = feel(world, speaker, listener);
  return { me: shortName(world, listener), addr: f.like >= 60 ? (s.voice?.addr?.[listener] ?? s.voice?.addr?.any ?? shortName(world, listener)) : shortName(world, listener) };
}
const toneFor = (world, speaker, listener) => toneOf(feel(world, speaker, listener), get(world.state, speaker)?.mood);

/** The most pressing thing on someone's mind that they would mention to this listener unprompted. */
function worryFor(world, who, listener) {
  const f = feel(world, who, listener);
  const items = knownItems(world, who, k => !k.knownBy.includes(listener) && !k.lie && (k.worry ?? 0) > 0)
    .filter(k => f.trust + div(f.like, 4) - sensitivityFor(world, who, k) >= P(world).talk.worryBar)
    .sort((a, b) => (b.worry ?? 0) - (a.worry ?? 0) || (a.id < b.id ? -1 : 1));
  return items[0] ?? null;
}

// ---------------------------------------------------------------- outcome of converse
export function converse(world, a) {
  const S = a.actor, L = a.to;
  const out = { act: a.act, with: L, changes: [], learned: [], say: '' };
  const tone = () => toneFor(world, L, S);
  const vars = () => speakerVars(world, L, S);
  const ch = c => { if (c) out.changes.push(c); };
  const afters = [];
  const learnFrom = (who, kid, from, how) => { const r = hear(world, who, kid, from, how); if (r.learned) out.learned.push({ who, knowledge: kid }); for (const c of r.changes) ch(c); return r; };
  const T = P(world).talk, F = P(world).feel;
  // talking at all: a small warming if it goes well (capped per day per pair)
  const warm = (who, other, dt, dl) => {
    const p = get(world.state, who); p.warmed ??= {};
    const d = Math.floor(world.state.t / DAY);
    if (p.warmed[other] === d) return; p.warmed[other] = d;
    ch(adjust(world, who, other, dt, dl));
  };

  switch (a.act) {
    case 'chat': {
      const w = worryFor(world, L, S);
      if (w) { learnFrom(S, w.id, L, 'told'); out.say = line(world.state, 'chatWorry', tone(), { ...vars(), claim: w.claim }); out.shared = w.id; }
      else out.say = line(world.state, feel(world, L, S).like >= 30 ? 'chat' : 'chat', tone(), vars());
      if (feel(world, L, S).like >= 25) warm(L, S, 1, 1);
      moodShift(world, L, 1);
      break;
    }
    case 'ask': {
      const items = knownItems(world, L, k => k.topic === a.topic && !k.knownBy.includes(S) && !(k.lie && k.liar === S) && k.shareable !== false)
        .sort((x, y) => askOrder(world, L, S, y) - askOrder(world, L, S, x) || (x.id < y.id ? -1 : 1));
      if (!knownItems(world, L, k => k.topic === a.topic).length) { out.say = line(world.state, 'knowNothing', tone(), vars()); break; }
      if (!items.length) { out.say = line(world.state, 'knowNothing', tone(), vars()); break; }
      const f = feel(world, L, S);
      let shared = null;
      for (const k of items) {
        const will = f.trust + div(f.like, 4) - sensitivityFor(world, L, k) + div(relevance(world, S, k), 3) + roll(world, 2 * T.askNoise + 1) - T.askNoise - T.askBar;
        if (will >= 0) { shared = k; break; }
      }
      if (shared) { learnFrom(S, shared.id, L, 'told'); out.say = line(world.state, 'shareAsked', tone(), { ...vars(), claim: shared.claim }); out.shared = shared.id; if (shared.owner && shared.owner !== L) shared.spreadBy = sortedSet([...(shared.spreadBy ?? []), L]); }
      else { out.say = line(world.state, 'refuseAsk', tone(), vars()); out.refused = true; }
      break;
    }
    case 'tell': {
      const k = get(world.state, a.knowledge);
      if (k.knownBy.includes(L)) { out.say = line(world.state, 'toldKnown', tone(), vars()); break; }
      if (k.owner === L && !k.lie) { learnFrom(L, k.id, S, 'told'); ch(adjust(world, L, S, -T.ownSecretTrust, -2)); out.say = line(world.state, 'toldOwnSecret', tone(), vars()); break; }
      const r = learnFrom(L, k.id, S, 'told');
      if (!r.believed) { out.say = line(world.state, 'toldDoubt', tone(), vars()); out.doubted = true; break; }
      const rel = relevance(world, L, k);
      if (rel >= 30 && !k.impact) warm(L, S, F.usefulNews, 1);
      out.say = r.exposed.length ? line(world.state, 'toldNew', 'cold', vars()) : line(world.state, 'toldNew', tone(), vars());
      if (k.owner && k.owner !== S && k.owner !== L) k.spreadBy = sortedSet([...(k.spreadBy ?? []), S]);
      if (k.lie && k.liar === S) k.toldTo = sortedSet([...(k.toldTo ?? []), L]);
      break;
    }
    case 'persuade': {
      const sign = a.sign === -1 ? -1 : 1;
      const f = feel(world, L, S);
      // the best argument the speaker holds: an item with sway on this stance (the listener hears it too)
      const args = knownItems(world, S, k => !k.lie || k.liar === S).filter(k => (k.sway ?? []).some(w => w.key === a.party && Math.sign(w.v) === sign && (!w.who || w.who === L)))
        .sort((x, y) => Math.abs(y.sway.find(w => w.key === a.party).v) - Math.abs(x.sway.find(w => w.key === a.party).v) || (x.id < y.id ? -1 : 1));
      const arg = args.find(k => !k.knownBy.includes(L)) ?? args[0] ?? null;
      if (arg && !arg.knownBy.includes(L)) learnFrom(L, arg.id, S, 'argued');
      const recent = get(world.state, L).pressed?.[S + '>' + a.party];
      const nagging = recent !== undefined && world.state.t - recent < DAY;
      const chance = clamp(f.trust - T.persuadeBase + div(f.like - 50, 4) + (arg ? T.argumentBonus : 0) - div(trait(world, L, 'stubborn'), 2) - (nagging ? 25 : 0), 5, 90);
      const ok = roll(world, 100) < chance;
      const Lp = get(world.state, L); Lp.pressed ??= {}; Lp.pressed[S + '>' + a.party] = world.state.t;
      out.chance = chance; out.argument = arg?.id ?? null; out.stance = a.party; out.sign = sign;
      if (ok) { const amt = sign * (T.persuadeStrength + div(f.trust, 10)); out.pressure = press(world, L, a.party, amt); out.success = true; out.say = line(world.state, 'persuadeYes', tone(), vars()); }
      else { ch(adjust(world, L, S, 0, nagging ? -3 : -1)); out.success = false; out.say = line(world.state, 'persuadeNo', tone(), vars()); }
      break;
    }
    case 'request': Object.assign(out, request(world, a, ch, learnFrom, tone, vars)); break;
    case 'give': {
      const giver = get(world.state, S), target = get(world.state, L);
      const toOrg = a.party && get(world.state, a.party);
      const recipient = toOrg ?? target;
      const amount = Math.min(a.cents, giver.cents);
      // pride against need: a business owner takes help for a business in trouble
      const need = toOrg && toOrg.business ? (tenantOptions(world, L, toOrg.id)[0]?.value ?? 30) < T.giftNeedBar || toOrg.cents < toOrg.business.minCashCents : false;
      const okTake = need ? div(trait(world, L, 'pride'), 2) < 30 + div(amount, 10000) : trait(world, L, 'pride') < 30;
      if (amount > 0 && okTake) {
        giver.cents -= amount; recipient.cents += amount; out.cents = amount; out.to = recipient.id;
        ch(adjust(world, L, S, 4, 5)); out.say = line(world.state, 'giftYes', tone(), vars()); out.accepted = true;
      } else { ch(adjust(world, L, S, 0, 2)); out.say = line(world.state, 'giftNo', tone(), vars()); out.accepted = false; }
      break;
    }
    case 'lie': {
      const c = (world.initial.claims ?? []).find(x => x.id === a.claim);
      const k = newKnowledge(world, { topic: c.topic, claim: c.text, about: c.about ?? [], knownBy: [S], lie: true, liar: S, plausible: c.plausible ?? 50, sway: c.sway, odds: c.odds, exposedBy: c.exposedBy ?? [], sens: 10, claimId: c.id });
      const r = learnFrom(L, k.id, S, 'told');
      out.knowledge = k.id; out.believed = r.believed;
      out.say = r.believed ? line(world.state, 'lieBelieved', tone(), vars()) : line(world.state, 'toldDoubt', tone(), vars());
      break;
    }
    case 'threaten': {
      const secret = get(world.state, a.knowledge);
      const fear = secret.sens - div(trait(world, L, 'pride'), 2) + div(trait(world, L, 'caution'), 4) + roll(world, 21) - 10;
      const comply = fear >= T.threatBar;
      ch(adjust(world, L, S, -F.threatTrust, -F.threatLike));
      const k = newKnowledge(world, { topic: secret.topic, claim: nameOf(world, S) + ' threatened ' + nameOf(world, L) + ' over a secret.', about: [S, L], knownBy: [L], sens: 25, owner: L, impact: { blame: S, victims: [L], severity: 25 } });
      out.knowledge = k.id; out.complied = comply;
      if (comply) { out.pressure = press(world, L, a.party, (a.sign === -1 ? -1 : 1) * T.threatPressure); out.say = line(world.state, 'threatComply', tone(), vars()); }
      else out.say = line(world.state, 'threatDefy', tone(), vars());
      moodShift(world, L, -12);
      break;
    }
    case 'show': {
      const it = get(world.state, a.item);
      out.item = it.id;
      for (const kid of it.contains ?? []) { const r = hear(world, L, kid, S, 'shown'); if (r.learned) out.learned.push({ who: L, knowledge: kid }); }
      if (it.showPress) for (const w of it.showPress) if (!w.who || w.who === L) out.pressure = press(world, L, w.key, w.v);
      out.say = line(world.state, 'shown', tone(), vars());
      break;
    }
    case 'interview': Object.assign(out, interview(world, a, ch, tone, vars)); break;
    case 'confront': {
      const k = get(world.state, a.knowledge);
      out.say = line(world.state, 'confront', toneFor(world, S, L), { ...speakerVars(world, S, L), claim: k.claim });
      out.knowledge = k.id;
      const Sp = get(world.state, S); Sp.confronted = sortedSet([...(Sp.confronted ?? []), k.id]);
      if (!k.knownBy.includes(L)) learnFrom(L, k.id, S, 'told');
      // an employer who has lost trust lets the worker go
      const org = list(world.state, 'organisation', o => o.owner === S && activeJobs(get(world.state, L)).some(j => j.org === o.id))[0];
      if (org && feel(world, S, L).trust < P(world).fireBelow) {
        const job = get(world.state, L).jobs.find(j => j.org === org.id && j.active);
        job.active = false; job.ended = world.state.t; job.endedWhy = 'fired';
        out.fired = org.id;
        out.say += ' ' + line(world.state, 'fired', toneFor(world, S, L), speakerVars(world, S, L));
        newKnowledge(world, { topic: 'work', claim: nameOf(world, S) + ' fired ' + nameOf(world, L) + ' from ' + nameOf(world, org.id) + '.', about: [S, L, org.id], knownBy: [S, L], sens: 30, owner: S });
      }
      break;
    }
    default: throw new Error('converse: unknown act ' + a.act);
  }
  return {
    outcome: out,
    after(ev) {
      const sum = nameOf(world, S) + ' and ' + nameOf(world, L) + ': ' + actSummary(world, a, out);
      memory(world, S, ev, 'talked', sum, [L], out.changes.length || out.learned.length ? 4 : 2);
      memory(world, L, ev, 'talked', sum, [S], out.changes.length || out.learned.length ? 4 : 2);
      overhear(world, ev, a, out);
      for (const f of afters) f(ev);
      if (out.followUp) out.followUp(ev);
      delete out.followUp;
    },
  };
}

export function actSummary(world, a, out) {
  const L = nameOf(world, a.to);
  switch (a.act) {
    case 'chat': return out.shared ? 'a chat; ' + shortName(world, a.to) + ' said: ' + get(world.state, out.shared).claim : 'a chat.';
    case 'ask': return out.shared ? 'asked about ' + topicTitle(world, a.topic) + '; heard: ' + get(world.state, out.shared).claim : 'asked about ' + topicTitle(world, a.topic) + '; ' + (out.refused ? 'refused.' : 'nothing new.');
    case 'tell': return 'told ' + L + ': ' + get(world.state, a.knowledge).claim;
    case 'persuade': return 'urged ' + L + ' to ' + stanceText(world, a.party, a.sign) + (out.success ? ' (it landed).' : ' (no luck).');
    case 'request': return 'asked ' + L + ' to ' + (requestText(world, a) ?? a.request) + ' (' + (out.granted ? 'yes' : out.maybe ? 'maybe' : 'no') + ').';
    case 'give': return out.accepted ? 'gave ' + dollars(out.cents) + '.' : 'offered money; refused.';
    case 'lie': return 'claimed: ' + (world.initial.claims ?? []).find(c => c.id === a.claim)?.text + (out.believed ? '' : ' (not believed)');
    case 'threaten': return 'a threat' + (out.complied ? ' (gave in).' : ' (refused).');
    case 'show': return 'showed ' + nameOf(world, a.item) + '.';
    case 'interview': return 'a job interview.';
    case 'confront': return 'a confrontation: ' + get(world.state, a.knowledge).claim + (out.fired ? ' Fired.' : '');
    default: return a.act;
  }
}

export const topicTitle = (world, t) => world.initial.topics?.[t]?.title ?? t;

/** Anyone else present may overhear what was said, the less private the more likely. */
function overhear(world, ev, a, out) {
  const place = get(world.state, a.actor).place;
  const items = [...out.learned.map(l => l.knowledge), ...(a.act === 'tell' ? [a.knowledge] : [])];
  if (!items.length) return;
  for (const p of list(world.state, 'person', x => x.place === place && x.id !== a.actor && x.id !== a.to && x.alive !== false)) {
    for (const kid of sortedSet(items)) {
      const k = get(world.state, kid);
      if (!k || k.knownBy.includes(p.id) || k.lie) continue;
      const pct = div(100 - (k.sens ?? 0), P(world).overhearDiv);
      if (nextInt(world.state, 'overhear', 100) >= pct) continue;
      hear(world, p.id, kid, a.actor, 'overheard', ev);
      memory(world, p.id, ev, 'overheard', 'Overheard ' + nameOf(world, a.actor) + ' and ' + nameOf(world, a.to) + ': ' + k.claim, [a.actor, a.to, kid], 4);
      (ev.outcome.overheard ??= []).push({ who: p.id, knowledge: kid });
    }
  }
}

// ---------------------------------------------------------------- requests
export const REQUESTS = {
  invest: { text: (w, a) => 'put money into ' + shortName(w, a.party) },
  loan: { text: () => 'lend you some money' },
  'lend-item': { text: (w, a) => 'let you borrow ' + nameOf(w, a.item) },
  appeal: { text: (w, a) => 'write to ' + shortName(w, a.to2 ?? '') + ' about ' + shortName(w, a.party) },
  quit: { text: (w, a) => 'accept that you are leaving ' + shortName(w, a.party) },
  excuse: { text: () => 'let you off tomorrow\'s shift' },
  raise: { text: () => 'raise your pay' },
};
export function requestText(world, a) {
  const r = REQUESTS[a.request];
  if (!r) return null;
  if (a.request === 'appeal') return 'write to ' + shortName(world, a.item) + ' about ' + shortName(world, a.party);
  return r.text(world, a);
}

/** How much an investor wants to back a business, asked by `asker` (higher = more willing). */
export function investScore(world, investor, asker, orgId) {
  const org = get(world.state, orgId);
  const owner = org.owner ?? org.signatories?.[0];
  const ft = feel(world, investor, asker), fo = feel(world, investor, owner);
  // only someone who invests, and could spare the smallest stake, would think about it at all
  if (trait(world, investor, 'investor') < 50 || div(get(world.state, investor).cents, 20) < P(world).invest.minCents) return -100;
  return div(ft.trust, 2) + div(fo.like, 3) + sway(world, investor, 'invest:' + orgId) + pressureOf(world, investor, 'invest:' + orgId) + div(trait(world, investor, 'investor'), 5) - P(world).invest.base;
}

function request(world, a, ch, learnFrom, tone, vars) {
  const S = a.actor, L = a.to, I = P(world).invest, F = P(world).feel;
  const f = feel(world, L, S);
  const res = { request: a.request };
  const noiseR = () => roll(world, 21) - 10;
  switch (a.request) {
    case 'invest': {
      const recent = get(world.state, L).asked?.[a.party];
      const score = investScore(world, L, S, a.party) + noiseR() - (recent !== undefined && world.state.t - recent < 2 * DAY ? 15 : 0);
      const Lp = get(world.state, L); Lp.asked ??= {}; Lp.asked[a.party] = world.state.t;
      res.score = score;
      const org = get(world.state, a.party), owner = org.owner ?? org.signatories[0];
      if (score >= I.yes) {
        const cents = clamp(I.minCents + (score - I.yes) * I.perPointCents, I.minCents, Math.min(I.maxCents, div(get(world.state, L).cents, 20)));
        res.granted = true; res.cents = cents;
        res.followUp = ev => makeOffer(world, {
          kind: 'loan', from: L, to: a.party, by: L, cents, monthlyCents: div(cents, 36), repayFrom: world.state.t + 365 * DAY, deadline: world.state.t + 7 * DAY, topic: 'money',
          gives: 'an interest-free loan of ' + dollars(cents, true) + ' for ' + shortName(world, a.party), wants: 'repayment from next year',
          claim: nameOf(world, L) + ' offers ' + nameOf(world, a.party) + ' an interest-free loan of ' + dollars(cents, true) + ', repayable from next year.', notify: [S],
          sway: [{ key: 'stay:' + org.place, v: 6 }],
        }, 'told', [ev.id]);
        if (owner !== S) res.followUp = (orig => ev => { orig(ev); const o = list(world.state, 'offer', x => x.from === L && x.to === a.party).sort((x, y) => y.made - x.made)[0]; if (o) sendLetter(world, L, owner, [o.knowledge], ev.id, 90); })(res.followUp);
        res.say = line(world.state, 'requestYes', tone(), vars());
        ch(adjust(world, L, S, 2, 2));
      } else if (score >= I.maybe && owner !== S) {
        res.maybe = true;
        res.say = line(world.state, 'requestMaybe', tone(), { ...vars(), who: shortName(world, owner) });
        res.followUp = () => planTalk(world, L, owner, { kind: 'invest-talk', party: a.party }, 3);
      } else { res.granted = false; res.say = line(world.state, 'requestNo', tone(), vars()); }
      break;
    }
    case 'loan': {
      const score = f.trust + div(f.like, 2) - 70 + noiseR();
      const cents = clamp(div(get(world.state, L).cents, 30), 20000, 100000);
      if (score >= 0 && get(world.state, L).cents > cents * 4) {
        get(world.state, L).cents -= cents; get(world.state, S).cents += cents;
        res.granted = true; res.cents = cents;
        newKnowledge(world, { topic: 'money', claim: nameOf(world, S) + ' owes ' + nameOf(world, L) + ' ' + dollars(cents, true) + '.', about: [S, L], knownBy: [S, L], sens: 30, owner: S });
        res.say = line(world.state, 'requestYes', tone(), vars());
      } else { res.granted = false; res.say = line(world.state, 'requestNo', tone(), vars()); ch(adjust(world, L, S, 0, -1)); }
      break;
    }
    case 'lend-item': {
      const it = get(world.state, a.item);
      const score = f.trust + div(f.like, 3) - (it.guard ?? 60) + noiseR();
      if (score >= 0) { it.holder = S; it.lentBy = L; res.granted = true; res.say = line(world.state, 'requestYes', tone(), vars()); }
      else { res.granted = false; res.say = line(world.state, 'requestNo', tone(), vars()); }
      break;
    }
    case 'appeal': {
      // ask someone to write to an authority (a.item = the authority) in favour of a stance (a.party)
      const subject = a.party.slice(a.party.indexOf(':') + 1);
      const care = careFor(world, L, subject);
      const score = div(f.like, 2) + div(care, 2) - 45 + noiseR();
      if (score >= 0) {
        res.granted = true;
        res.say = line(world.state, 'requestYes', tone(), vars());
        res.followUp = ev => {
          // the letter carries its weight as sway for the authority who reads it (more, the more they like the writer)
          const v = div(P(world).talk.appealLetter * Math.max(20, feel(world, a.item, L).like), 60);
          const k = newKnowledge(world, { topic: 'lease', claim: nameOf(world, L) + ' wrote asking ' + nameOf(world, a.item) + ' to ' + stanceText(world, a.party, 1) + '.', about: [L, a.item, subject], knownBy: [L], sens: 15, sway: [{ key: a.party, v, who: a.item }] });
          sendLetter(world, L, a.item, [k.id], ev.id, 'post');
        };
      } else { res.granted = false; res.say = line(world.state, 'requestNo', tone(), vars()); }
      break;
    }
    case 'quit': {
      const p = get(world.state, S);
      const job = p.jobs.find(j => j.org === a.party && j.active);
      job.active = false; job.ended = world.state.t; job.endedWhy = 'quit';
      res.granted = true;
      const k = newKnowledge(world, { topic: 'work', claim: nameOf(world, S) + ' has quit ' + nameOf(world, a.party) + '.', about: [S, a.party], knownBy: [S, L], sens: 5, owner: S });
      moodShift(world, L, -8);
      res.say = line(world.state, 'quitAccepted', tone(), vars());
      res.knowledge = k.id;
      break;
    }
    case 'excuse': {
      const owner = get(world.state, L);
      owner.excuses = [...(owner.excuses ?? []).filter(e => e.until > world.state.t), { who: S, until: world.state.t - minuteOfDay(world.state.t) + 2 * DAY }];
      ch(adjust(world, L, S, -1, 0));
      res.granted = true; res.say = line(world.state, 'excuse', tone(), vars());
      break;
    }
    case 'raise': {
      const job = get(world.state, S).jobs.find(j => j.org === a.party && j.active);
      if (f.trust >= 72 && roll(world, 3) === 0) { job.wageCents += 100; res.granted = true; res.say = line(world.state, 'requestYes', tone(), vars()); }
      else { res.granted = false; res.say = line(world.state, 'requestNo', tone(), vars()); ch(adjust(world, L, S, 0, -1)); }
      break;
    }
    default: throw new Error('request: unknown ' + a.request);
  }
  return res;
}

/** Puts a meeting with `target` on `who`'s agenda, at the next time both are free and in one place. */
export function planTalk(world, who, target, purpose, days = 3) {
  const t0 = world.state.t;
  const me = get(world.state, who);
  if ((me.agenda ?? []).some(x => x.purpose?.kind === purpose.kind && x.purpose.target === target)) return null;
  for (let t = t0 - (t0 % 30) + 30; t < t0 + days * DAY; t += 30) {
    const ti = intendedAt(world, target, t), mi = intendedAt(world, who, t);
    if (!ti.place || ti.doing === 'sleep' || mi.doing === 'sleep' || (mi.doing === 'work' && mi.place !== ti.place)) continue;
    const place = get(world.state, ti.place);
    if (place?.private && !(place.residents ?? []).includes(who) && feel(world, target, who).like < 40) continue;
    const item = { id: 'ag:' + who.slice(who.indexOf(':') + 1) + '-' + t, from: t - 10, to: t + 50, place: ti.place, doing: 'visit', why: purpose.kind, purpose: { ...purpose, target } };
    me.agenda = [...(me.agenda ?? []), item];
    return item;
  }
  return null;
}

function intendedAt(world, id, t) { return intended(world, get(world.state, id), t); }

// ---------------------------------------------------------------- job interviews
function interview(world, a, ch, tone, vars) {
  const S = a.actor, L = a.to;
  const org = list(world.state, 'organisation', o => o.opening && o.opening.manager === L)[0];
  const ap = org.opening.applicants.find(x => x.who === S);
  const p = get(world.state, S);
  const n = roll(world, 21) - 10;
  let score = ap.cv + div(p.energy, 5) + div((p.mood ?? 60) - 50, 3) + div(feel(world, L, S).like - 50, 4) + n;
  let caught = false;
  if (a.approach === 'oversell') { score += 12 + roll(world, 21) - 10; caught = roll(world, 3) === 0; if (caught) { score -= 30; ch(adjust(world, L, S, -12, -4)); } }
  ap.stage = 'interviewed'; ap.score = score; ap.at = world.state.t;
  const good = score >= org.opening.bar;
  return { approach: a.approach ?? 'honest', score, caught, say: line(world.state, good ? 'interviewGood' : 'interviewBad', tone(), vars()) };
}

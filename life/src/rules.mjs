// A small data-driven rule engine. A rule (see rules-m0.mjs) lists named checks; each check either
// passes (returns null) or refuses with a code and a plain reason. Costs are integers or named formulas.
// Legality is a separate step: breaking a law never refuses an action, it only records the breach.
import { get, list, locationOf } from './store.mjs';
import { LIFE_CHECKS } from './life-checks.mjs';
import { INTERIOR_CHECKS } from './interiors/verbs.mjs';
import { access, isMember, siteOf, fixtureById } from './interiors/index.mjs';
import { frontWaiting } from './trade.mjs';

const refuse = (code, reason) => ({ code, reason });
const actorOf = (w, a) => get(w.state, a.actor);
const isAgent = r => r && (r.type === 'person' || r.type === 'organisation');

export const CHECKS = {
  actorIsPerson(w, a) { const r = actorOf(w, a); return r && r.type === 'person' ? null : refuse('no-actor', 'There is no such person: ' + a.actor + '.'); },
  actorPresent(w, a) {
    const r = actorOf(w, a);
    if (!isAgent(r)) return refuse('no-actor', 'There is no such person or organisation: ' + a.actor + '.');
    if (r.alive === false || !r.place) return refuse('not-present', r.name + ' is not here to act.');
    return null;
  },
  actorFree(w, a) {
    const r = actorOf(w, a);
    return (r.busyUntil ?? 0) > w.state.t ? refuse('busy', r.name + ' is busy until minute ' + r.busyUntil + '.') : null;
  },
  hasEnergy(w, a, rule) {
    const r = actorOf(w, a), need = rule.costs.energy ?? 0;
    return r.type === 'person' && r.energy < need ? refuse('tired', r.name + ' is too tired.') : null;
  },
  minutesInRange(w, a, rule, args) {
    const m = a.minutes;
    return Number.isInteger(m) && m >= args.min && m <= args.max ? null
      : refuse('bad-minutes', 'Minutes must be a whole number from ' + args.min + ' to ' + args.max + '.');
  },
  placeExists(w, a) { const r = get(w.state, a.to); return r && r.type === 'place' ? null : refuse('no-place', 'There is no such place: ' + a.to + '.'); },
  notAlreadyThere(w, a) { return actorOf(w, a).place === a.to ? refuse('already-there', 'Already there.') : null; },
  positiveCents(w, a) { return Number.isSafeInteger(a.cents) && a.cents > 0 ? null : refuse('bad-amount', 'The amount must be a whole number of cents above zero.'); },
  recipientExists(w, a) { return isAgent(get(w.state, a.to)) ? null : refuse('no-recipient', 'There is no such person or organisation: ' + a.to + '.'); },
  recipientIsPerson(w, a) { const r = get(w.state, a.to); return r && r.type === 'person' ? null : refuse('no-recipient', 'There is no such person: ' + a.to + '.'); },
  notSelf(w, a) { return a.to === a.actor || (a.from && a.to === a.from) ? refuse('self', 'Cannot do that with oneself.') : null; },
  recipientHere(w, a) {
    const to = get(w.state, a.to);
    return to.place === actorOf(w, a).place && to.alive !== false ? null : refuse('not-here', to.name + ' is not here.');
  },
  recipientFree(w, a) { const to = get(w.state, a.to); return (to.busyUntil ?? 0) > w.state.t ? refuse('recipient-busy', to.name + ' is busy.') : null; },
  payerAuthority(w, a) {
    if (!a.from || a.from === a.actor) return null;
    const from = get(w.state, a.from);
    if (!from || from.type !== 'organisation') return refuse('no-authority', 'Only an organisation\'s signatory can pay from its funds.');
    return (from.signatories ?? []).includes(a.actor) ? null : refuse('no-authority', actorOf(w, a).name + ' has no authority to pay from ' + from.name + '.');
  },
  payerHasCents(w, a) {
    const payer = get(w.state, a.from ?? a.actor);
    return payer.cents >= a.cents ? null : refuse('no-money', payer.name + ' does not have enough money.');
  },
  knowsKnowledge(w, a) {
    if (a.knowledge === undefined) return null;
    const k = get(w.state, a.knowledge);
    return k && k.type === 'knowledge' && k.knownBy.includes(a.actor) ? null : refuse('not-known', 'There is nothing like that to tell.');
  },
  takeTargetHere(w, a) {
    const here = actorOf(w, a).place;
    if (a.item !== undefined) {
      const it = get(w.state, a.item);
      if (!it || it.type !== 'holding') return refuse('no-item', 'There is no such thing: ' + a.item + '.');
      if (it.holder === a.actor) return refuse('already-held', 'Already holding it.');
      return locationOf(w.state, it.id) === here ? null : refuse('not-here', it.name + ' is not here.');
    }
    if (a.cents !== undefined && a.from !== undefined) {
      if (!Number.isSafeInteger(a.cents) || a.cents <= 0) return refuse('bad-amount', 'The amount must be a whole number of cents above zero.');
      const from = get(w.state, a.from);
      if (!from || from.type !== 'person' || from.id === a.actor) return refuse('no-victim', 'There is no such person to take from.');
      if (from.place !== here) return refuse('not-here', from.name + ' is not here.');
      return from.cents >= a.cents ? null : refuse('not-enough', from.name + ' is not carrying that much.');
    }
    return refuse('bad-target', 'Take needs an item, or cents and a person to take them from.');
  },
};

/** The rule for a verb: the lowest-id rule record with that verb. */
export function ruleFor(world, verb) {
  return list(world.state, 'rule', r => r.verb === verb && r.repealed !== true)[0];
}

/** Runs a rule's checks in order; returns the first refusal (with the rule id) or null. */
export function checkAction(world, action, rule) {
  for (const req of rule.requires) {
    const name = typeof req === 'string' ? req : req.check;
    const fn = CHECKS[name] ?? LIFE_CHECKS[name] ?? INTERIOR_CHECKS[name];
    if (!fn) throw new Error('rules: unknown check ' + name + ' in ' + rule.id);
    const r = fn(world, action, rule, typeof req === 'string' ? {} : req);
    if (r) return { ...r, rule: rule.id, check: name };
  }
  return null;
}

/** Duration in minutes for an action under a rule. */
export function minutesFor(world, action, rule) {
  const m = rule.costs.minutes;
  if (Number.isInteger(m)) return m;
  if (m === 'param:minutes') return action.minutes;
  if (m === 'act') return rule.params?.minutes?.[action.act] ?? 10;
  if (m === 'param:untilOrMinutes') return Number.isInteger(action.until) ? Math.max(1, action.until - world.state.t) : action.minutes;
  if (m === 'fixture') { // how long a fixture takes to use, by its kind (interiors)
    const p = actorOf(world, action), f = siteOf(world, p.place) && fixtureById(world, siteOf(world, p.place), action.fixture);
    return rule.params?.[f?.kind]?.minutes ?? rule.params?.minutes ?? 5;
  }
  if (m === 'serve') { // as long as the order at the front of the queue takes to make (none for a steady shift)
    if (action.until !== undefined) return 1;
    const p = actorOf(world, action), org = get(world.state, p.shift?.org);
    return 1 + Math.max(1, (org && frontWaiting(world, org, p.id)?.make) ?? 2); // the order, then the making
  }
  if (m === 'travel') {
    const from = get(world.state, actorOf(world, action).place), to = get(world.state, action.to);
    return Math.max(1, (from?.walk ?? 0) + (to?.walk ?? 0));
  }
  throw new Error('rules: unknown cost ' + m + ' in ' + rule.id);
}

/** Does the actor have consent to take this? (M0: only their own things, or their own organisation's.) */
function hasConsent(world, action) {
  if (action.verb === 'take-till') {
    const org = get(world.state, action.from);
    return (org?.signatories ?? []).includes(action.actor);
  }
  if (action.fixture !== undefined && action.item === undefined) return isMember(world, action.actor, get(world.state, action.actor)?.place);
  if (action.item !== undefined) {
    const it = get(world.state, action.item);
    if (it.owner === action.actor) return true;
    const holder = get(world.state, it.holder);
    return holder?.type === 'organisation' && (holder.signatories ?? []).includes(action.actor);
  }
  return false;
}

/** Being somewhere, or breaking in: the access rules of life/src/interiors decide (keys, hours, invitations). */
function hasPermission(world, action) {
  if (action.verb === 'go') return get(world.state, action.to)?.site ? access(world, action.actor, action.to, action.room).lawful !== false : true;
  return isMember(world, action.actor, action.to ?? get(world.state, action.actor)?.place);
}

/** Legality check: which laws in force does this action breach? Never refuses. */
export function legality(world, action) {
  const breaches = [];
  for (const law of list(world.state, 'law', l => l.verb === action.verb && l.inForce !== false)) {
    if (law.breachedWhen === 'withoutConsent' && !hasConsent(world, action)) breaches.push(law.id);
    if (law.breachedWhen === 'withoutPermission' && !hasPermission(world, action)) breaches.push(law.id);
  }
  return { lawful: breaches.length === 0, breaches };
}

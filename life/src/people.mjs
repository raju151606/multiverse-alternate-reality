// People's inner state, as plain data on their records: how they feel about others (trust and liking,
// 0..100), their mood, what they know (knowledge items), what they remember (memories), and the
// pressure others have put on them ("favour the café"). Every change goes through these helpers, so
// the rules for spreading information, exposing lies and blaming people stay in one place.
import { get, put, list, sortedSet } from './store.mjs';
import { nextId } from './ids.mjs';
import { remember, learn } from './actions.mjs';

export const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
export const nameOf = (world, id) => get(world.state, id)?.name ?? id;
export const shortName = (world, id) => { const r = get(world.state, id); return r?.short ?? r?.name ?? id; };
export const P = world => world.initial.params;
const genProv = world => ({ kind: world.state.divergedAt === null ? 'generated' : 'alternate' });

// ---------------------------------------------------------------- feelings
/** How `a` feels about `b`: { trust, like }, 0..100. People they have no record for get their defaults. */
export function feel(world, a, b) {
  const p = get(world.state, a);
  const f = p?.feel?.[b];
  if (f) return f;
  const d = p?.feelDefault ?? P(world).feelDefault;
  return { trust: d.trust, like: d.like };
}

/** Changes how `a` feels about `b`. Returns the change actually made (after clamping), for event outcomes. */
export function adjust(world, a, b, dTrust, dLike) {
  const p = get(world.state, a);
  if (!p || p.type !== 'person' || a === b) return null;
  const cur = feel(world, a, b);
  const next = { trust: clamp(cur.trust + (dTrust | 0), 0, 100), like: clamp(cur.like + (dLike | 0), 0, 100) };
  p.feel ??= {};
  p.feel[b] = next;
  const change = { who: a, about: b, trust: next.trust - cur.trust, like: next.like - cur.like, now: { trust: next.trust, like: next.like } };
  return change.trust || change.like ? change : null;
}

export function moodShift(world, id, d) {
  const p = get(world.state, id);
  if (!p || p.type !== 'person') return;
  p.mood = clamp((p.mood ?? 60) + d, 0, 100);
}

export const trait = (world, id, name) => get(world.state, id)?.traits?.[name] ?? 50;

/** Plain words for a feeling level (used by the HUD and by dialogue tone). */
export function feelWords(f) {
  const t = f.trust, l = f.like;
  const warmth = l >= 80 ? 'very fond of you' : l >= 62 ? 'fond of you' : l >= 45 ? 'friendly' : l >= 30 ? 'cool' : l >= 15 ? 'cold' : 'hostile';
  const faith = t >= 80 ? 'trusts you completely' : t >= 62 ? 'trusts you' : t >= 45 ? 'half trusts you' : t >= 30 ? 'unsure of you' : t >= 15 ? 'distrusts you' : 'thinks you are a liar';
  return { warmth, faith };
}

// ---------------------------------------------------------------- pressure (persuasion, threats, appeals)
/** Pressure is what others have pressed on a person, keyed by stance ("tenant:org:cafe", "fair:place:cafe",
 *  "stay:place:cafe"). It adds to the value of options that match the stance, and fades by a point a day. */
export function press(world, id, key, amount) {
  const p = get(world.state, id);
  if (!p) return 0;
  p.pressure ??= {};
  p.pressure[key] = clamp((p.pressure[key] ?? 0) + amount, -100, 100);
  return p.pressure[key];
}
export const pressureOf = (world, id, key) => get(world.state, id)?.pressure?.[key] ?? 0;

export function fadePressure(world) {
  for (const p of list(world.state, 'person', x => x.pressure)) {
    for (const k of Object.keys(p.pressure).sort()) {
      const v = p.pressure[k];
      p.pressure[k] = v > 0 ? v - 1 : v < 0 ? v + 1 : 0;
      if (p.pressure[k] === 0) delete p.pressure[k];
    }
  }
}

// ---------------------------------------------------------------- knowledge
export const knows = (world, who, kid) => !!get(world.state, kid)?.knownBy?.includes(who);
export const knownItems = (world, who, filter) => list(world.state, 'knowledge', k => k.knownBy.includes(who) && (!filter || filter(k)));

/** A new knowledge item made by the simulation (news, evidence, a lie, a decision). */
export function newKnowledge(world, fields) {
  const k = put(world.state, {
    id: nextId(world.state, 'kn'), type: 'knowledge', knownBy: sortedSet(fields.knownBy ?? []), provenance: genProv(world),
    t: world.state.t, ...fields,
  });
  k.knownBy = sortedSet(k.knownBy);
  return k;
}

/** How sensitive an item is for a given holder: their own secret counts in full; a secret of someone
 *  they like counts half; anyone else's a quarter. */
export function sensitivityFor(world, holder, k) {
  const s = k.sens ?? 0;
  if (!k.owner || k.owner === holder) return s;
  const like = feel(world, holder, k.owner).like;
  // colleagues keep each other's confidences, unless they resent the owner
  const hp = get(world.state, holder), op = get(world.state, k.owner);
  const colleague = (hp?.orgs ?? []).some(o => o === k.owner || (op?.orgs ?? []).includes(o));
  if (colleague) return like < 35 ? s >> 1 : s;
  return like >= 55 ? s >> 1 : s >> 2;
}

/** How much a listener would care about an item: it is about them, their organisation, their home or work,
 *  or something they have a goal about. */
export function relevance(world, listener, k) {
  const p = get(world.state, listener);
  if (!p) return 0;
  const orgs = p.orgs ?? [];
  const mine = new Set([listener, ...orgs, ...orgs.map(o => get(world.state, o)?.place), p.home, ...(list(world.state, 'goal', g => g.owner === listener).map(g => g.target))]);
  let r = 4;
  for (const a of k.about ?? []) if (mine.has(a)) r = Math.max(r, 30);
  if (k.impact?.victims?.some(v => mine.has(v))) r = Math.max(r, 40);
  return r;
}

/**
 * Someone comes to know an item from someone else (or from a letter, or by overhearing).
 * Returns { learned, believed, exposed: [lie ids], blame: [feeling changes], secretOut }.
 *  - A lie is believed if the listener trusts the teller enough (and is held as a false belief).
 *  - Learning an item can expose a lie the listener believed: they stop trusting the liar.
 *  - An item with an `impact` (a theft, a hidden application) changes how the listener feels about the
 *    person it blames, in proportion to how much they care about the victims.
 *  - A secret reaching the person it was kept from, from someone other than its owner, hurts more.
 */
export function hear(world, listener, kid, from, how, event) {
  const k = get(world.state, kid);
  const res = { learned: false, believed: true, exposed: [], changes: [] };
  if (!k || k.knownBy.includes(listener)) return res;
  if (k.lie && from && from !== listener) {
    const t = feel(world, listener, from).trust;
    const plaus = k.plausible ?? 50;
    res.believed = t + plaus >= 100 + (P(world).lieDoubt ?? 0);
    if (!res.believed) {
      k.doubtedBy = sortedSet([...(k.doubtedBy ?? []), listener]);
      const c = adjust(world, listener, from, -P(world).feel.lieDoubted, -2);
      if (c) res.changes.push(c);
      return res;
    }
  }
  learn(world, listener, kid);
  if (from) { k.via ??= {}; k.via[listener] = from; }
  res.learned = true;
  // exposure: this item contradicts a lie the listener believed
  for (const lie of list(world.state, 'knowledge', x => x.lie && x.knownBy.includes(listener) && (x.exposedBy ?? []).includes(k.claimKey ?? k.id))) {
    lie.exposedTo = sortedSet([...(lie.exposedTo ?? []), listener]);
    lie.knownBy = lie.knownBy.filter(x => x !== listener);
    const c = adjust(world, listener, lie.liar, -P(world).feel.lieExposed, -P(world).feel.lieExposed >> 1);
    if (c) res.changes.push(c);
    res.exposed.push(lie.id);
    if (event) remember(world, listener, event, 'caught-lie', nameOf(world, lie.liar) + ' lied to me: "' + lie.claim + '"', [lie.liar], 7);
  }
  // blame: news that someone wronged people the listener cares about
  if (k.impact?.blame && k.impact.blame !== listener) {
    const care = k.impact.victims.reduce((m, v) => Math.max(m, v === listener ? 100 : careFor(world, listener, v)), 0);
    const sev = k.impact.severity ?? 10;
    const fromOwner = from === k.impact.blame;
    const d = Math.trunc(sev * care / 100 * (fromOwner ? (k.impact.confessedPct ?? 50) : 100) / 100);
    if (d > 0) { const c = adjust(world, listener, k.impact.blame, -d, -(d >> 1)); if (c) res.changes.push(c); }
    if (fromOwner && k.impact.honestyBonus) { const c = adjust(world, listener, from, k.impact.honestyBonus, 0); if (c) res.changes.push(c); }
  }
  return res;
}

/** How much a person cares about another person or an organisation (their own, their family's, or
 *  one they work for counts as their own). */
export function careFor(world, who, target) {
  if (who === target) return 100;
  const p = get(world.state, who), t = get(world.state, target);
  if (!p || !t) return 0;
  if (t.type === 'organisation') {
    if ((p.orgs ?? []).includes(target)) return 90;
    const owner = t.owner ?? t.signatories?.[0];
    return owner ? (feel(world, who, owner).like * 3) >> 2 : 0;
  }
  return feel(world, who, target).like;
}

export function memory(world, owner, event, kind, summary, about, salience) {
  return remember(world, owner, event, kind, summary, about, salience);
}

/** Who is at a place (people), sorted by id. Travellers count where they are going. */
export const at = (world, place) => list(world.state, 'person', p => p.place === place && p.alive !== false);

export function placeOf(world, id) { return get(world.state, id)?.place ?? null; }

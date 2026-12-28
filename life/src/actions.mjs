// Outcome functions for the M0 verbs. Each one changes the state for an action that has already
// passed its rule's checks, using only the seeded RNG for chance, and returns
// { outcome, after(event) }: `outcome` goes into the event; `after` runs once the event has its id
// (memories, knowledge and follow-up events that need to cite it as their cause).
import { get, put, list, peopleAt, sortedSet } from './store.mjs';
import { nextId } from './ids.mjs';
import { chance } from './rng.mjs';
import { append } from './log.mjs';

const genProv = world => ({ kind: world.state.divergedAt === null ? 'generated' : 'alternate' });

/** A person stores a memory of an event. Organisations do not have memories (they hold knowledge). */
export function remember(world, ownerId, event, kind, summary, about, salience = 3) {
  const owner = get(world.state, ownerId);
  if (!owner || owner.type !== 'person') return null;
  return put(world.state, {
    id: nextId(world.state, 'mem'), type: 'memory', owner: ownerId, event: event.id, t: world.state.t,
    kind, summary, about: sortedSet(about), salience, provenance: genProv(world),
  });
}

/** Someone (person or organisation) comes to know a knowledge item. Returns true if it was new to them. */
export function learn(world, whoId, knowledgeId) {
  const k = get(world.state, knowledgeId);
  if (k.knownBy.includes(whoId)) return false;
  k.knownBy = sortedSet([...k.knownBy, whoId]);
  return true;
}

function relationshipId(a, b) {
  const [x, y] = sortedSet([a, b]);
  return 'rel:' + x.slice(x.indexOf(':') + 1) + '--' + y.slice(y.indexOf(':') + 1);
}
function strengthenTie(world, a, b, by) {
  const id = relationshipId(a, b);
  const r = get(world.state, id) ?? put(world.state, { id, type: 'relationship', a: sortedSet([a, b])[0], b: sortedSet([a, b])[1], tie: 0, provenance: genProv(world) });
  r.tie = Math.max(-10, Math.min(10, r.tie + by));
}

const nameOf = (world, id) => get(world.state, id)?.name ?? id;

export const OUTCOMES = {
  wait(world, a, rule) {
    const p = get(world.state, a.actor);
    const gain = Math.floor(a.minutes / rule.params.energyPerMinutes);
    const before = p.energy;
    p.energy = Math.min(100, p.energy + gain);
    return { outcome: { minutes: a.minutes, energy: p.energy - before } };
  },

  move(world, a) {
    const p = get(world.state, a.actor);
    const from = p.place;
    p.place = a.to;
    return { outcome: { from, to: a.to } };
  },

  pay(world, a) {
    const payerId = a.from ?? a.actor;
    const payer = get(world.state, payerId), to = get(world.state, a.to);
    payer.cents -= a.cents;
    to.cents += a.cents;
    return {
      outcome: { from: payerId, to: a.to, cents: a.cents },
      after(ev) {
        const s = nameOf(world, a.actor) + ' paid ' + to.name + ' ' + a.cents + ' cents.';
        remember(world, a.actor, ev, 'paid', s, [a.to, payerId]);
        remember(world, a.to, ev, 'was-paid', s, [a.actor, payerId]);
      },
    };
  },

  talk(world, a) {
    let kid = a.knowledge;
    if (kid === undefined) {
      const pick = list(world.state, 'knowledge', k => k.shareable !== false && k.knownBy.includes(a.actor) && !k.knownBy.includes(a.to))[0];
      kid = pick ? pick.id : null;
    }
    const told = kid !== null && learn(world, a.to, kid);
    strengthenTie(world, a.actor, a.to, 1);
    return {
      outcome: { with: a.to, knowledge: kid, newToListener: told },
      after(ev) {
        const claim = kid !== null ? get(world.state, kid).claim : null;
        const s = nameOf(world, a.actor) + ' talked with ' + nameOf(world, a.to) + (claim ? ' about: ' + claim : '.');
        const about = kid !== null ? [a.to, kid] : [a.to];
        remember(world, a.actor, ev, 'talked', s, about, 2);
        remember(world, a.to, ev, 'talked', s, kid !== null ? [a.actor, kid] : [a.actor], told ? 4 : 2);
      },
    };
  },

  take(world, a, rule) {
    const taker = get(world.state, a.actor);
    const place = taker.place;
    let victim, what;
    if (a.item !== undefined) {
      const it = get(world.state, a.item);
      victim = it.holder;
      it.holder = a.actor;
      what = it.name;
    } else {
      const from = get(world.state, a.from);
      from.cents -= a.cents;
      taker.cents += a.cents;
      victim = a.from;
      what = a.cents + ' cents';
    }
    const P = rule.params;
    const witnesses = peopleAt(world.state, place).filter(p => p.id !== a.actor).map(p => {
      const isVictim = p.id === victim;
      const [n, d] = isVictim ? P.victimNotices : P.bystanderNotices;
      return { id: p.id, victim: isVictim, noticed: chance(world.state, 'witness', n, d) };
    });
    return {
      outcome: { item: a.item ?? null, cents: a.cents ?? null, from: victim, place, witnesses },
      after(ev) {
        if (a.item !== undefined) get(world.state, a.item).lastEvent = ev.id;
        const s = taker.name + ' took ' + what + ' from ' + nameOf(world, victim) + ' at ' + nameOf(world, place) + '.';
        remember(world, a.actor, ev, 'took', s, [victim, ...(a.item ? [a.item] : [])], 5);
        const noticed = witnesses.filter(w => w.noticed);
        if (noticed.length === 0) return;
        // what the witnesses saw becomes evidence: a knowledge item they hold
        const evidence = put(world.state, {
          id: nextId(world.state, 'kn'), type: 'knowledge', subject: ev.id, claim: s, evidenceOf: ev.id,
          knownBy: sortedSet(noticed.map(w => w.id)), provenance: genProv(world),
        });
        for (const w of noticed) remember(world, w.id, ev, w.victim ? 'was-robbed' : 'saw-theft', s, [a.actor, victim], w.victim ? 8 : 6);
        if (ev.legality.lawful) return;
        const police = list(world.state, 'organisation', o => o.kind === 'police')[0];
        if (!police) return;
        for (const w of noticed) {
          const [n, d] = w.victim ? P.victimReports : P.bystanderReports;
          if (!chance(world.state, 'report', n, d)) continue;
          learn(world, police.id, evidence.id);
          const rep = append(world, {
            type: 'report', verb: 'report', actor: w.id, ok: true,
            outcome: { to: police.id, about: ev.id, evidence: evidence.id, offences: ev.legality.breaches },
            causes: [ev.id],
          });
          remember(world, w.id, rep, 'reported', nameOf(world, w.id) + ' reported the theft to ' + police.name + '.', [police.id, a.actor], 5);
          break; // one report is enough for M0
        }
      },
    };
  },
};

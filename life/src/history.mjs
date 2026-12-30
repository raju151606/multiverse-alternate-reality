// Scheduled historical events. Each carries a time, preconditions and effects. When the clock reaches
// it, it fires if its preconditions still hold; if consequences broke one, it does not fire, a
// "history-broken" event records why (citing the event that broke it), and the timeline is marked as
// diverged: everything generated after that is provenance "alternate".
import { get, peopleAt } from './store.mjs';
import { append } from './log.mjs';
import { learn, remember } from './actions.mjs';

/** Checks one precondition. Returns null if it holds, or { reason, cause } if it is broken. */
function checkPrecondition(world, pre) {
  switch (pre.op) {
    case 'exists':
      return get(world.state, pre.id) ? null : { reason: pre.id + ' no longer exists', cause: null };
    case 'heldBy': {
      const it = get(world.state, pre.item);
      if (!it) return { reason: pre.item + ' no longer exists', cause: null };
      return it.holder === pre.holder ? null : { reason: it.name + ' is no longer held by ' + (get(world.state, pre.holder)?.name ?? pre.holder), cause: it.lastEvent ?? null };
    }
    default: throw new Error('history: unknown precondition ' + pre.op);
  }
}

function applyEffect(world, eff, ev) {
  switch (eff.op) {
    case 'learn': {
      const learned = [];
      for (const p of peopleAt(world.state, eff.place)) {
        if (learn(world, p.id, eff.knowledge)) learned.push(p.id);
        remember(world, p.id, ev, 'witnessed-history', get(world.state, eff.knowledge).claim, [eff.knowledge, eff.place], 4);
      }
      return { op: 'learn', knowledge: eff.knowledge, people: learned };
    }
    default: throw new Error('history: unknown effect ' + eff.op);
  }
}

/** Fires or breaks every pending scheduled event with time <= `until`, in (time, id) order. */
export function runScheduled(world, until) {
  const due = Object.keys(world.state.records).map(id => world.state.records[id])
    .filter(r => r.type === 'scheduled' && r.status === 'pending' && r.at <= until)
    .sort((x, y) => x.at - y.at || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  for (const s of due) {
    world.state.t = Math.max(world.state.t, s.at);
    const broken = [];
    for (const pre of s.preconditions) { const b = checkPrecondition(world, pre); if (b) broken.push(b); }
    if (broken.length) {
      s.status = 'broken';
      const causes = [];
      for (const b of broken) if (b.cause && !causes.includes(b.cause)) causes.push(b.cause);
      const ev = append(world, {
        type: 'history-broken', ok: false, outcome: { scheduled: s.id, title: s.title, reasons: broken.map(b => b.reason) },
        causes, provenance: { kind: 'alternate' },
      });
      if (world.state.divergedAt === null) world.state.divergedAt = ev.seq;
      continue;
    }
    s.status = 'fired';
    const ev = append(world, { type: 'history', ok: true, outcome: { scheduled: s.id, title: s.title, effects: [] }, causes: [], provenance: s.provenance });
    for (const eff of s.effects) ev.outcome.effects.push(applyEffect(world, eff, ev));
  }
}

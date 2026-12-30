// The world before the player arrives. A scenario starts at a moment (the slice: Friday 14 January 2000, 4.30pm),
// but a café at 4.30pm has had a day: customers since seven, a till with the day's money in it, staff who have
// worked since dawn. `initial.prelude` asks for that past to be made with the same rules the game runs on:
//
//   { "runFrom": "2000-01-14T00:00", "summaryDays": 28 }
//
// 1. The weeks before `runFrom` are summarised day by day (trade.mjs summariseDays: the hour's customers, the
//    weather, reputation, the rota's staffing, the average order), so the books hold a month of real-looking days.
// 2. From `runFrom` to the start the everyday systems run forward minute by minute exactly as they do in play:
//    routines (people go where their day takes them), bodies, and businesses (every customer queues, is served,
//    pays through the ledger; staff hours and tips are counted). The player is played by his own rota meanwhile.
// 3. What the story is about is not re-run: letters, offer deadlines and people's own decisions and conversations
//    (mail, offers, minds) are authored as of the start, so the prelude never changes who knows or has decided what.
//    The player is put back exactly as authored (where he is, what he knows, how he feels), keeping only his pay
//    for the hours he worked, and each member of staff remembers the day's trade so far.
// Deterministic: the same seed and data give the same prelude, so saves and replays rebuild it.
import { get, list } from './store.mjs';
import { clone } from './canon.mjs';
import { parseISO } from './clock.mjs';
import { DAY, dollars } from './calendar.mjs';
import { SYSTEMS } from './systems.mjs';
import { summariseDays, ledgerAt } from './trade.mjs';
import { memory, nameOf } from './people.mjs';
import { append } from './log.mjs';

const EVERYDAY = ['routines', 'bodies', 'business'];

export function runPrelude(world, H) {
  const S = world.state, start = S.t;
  const from = parseISO(H.runFrom);
  if (!(from < start) || start - from > 2 * DAY) throw new Error('history.runFrom must be within two days before the start');
  const who = S.player, p = who && get(S, who);
  const authored = p ? clone(p) : null;
  const knew = new Map(list(S, 'knowledge').map(k => [k.id, k.knownBy.includes(who)]));
  // the weeks before: a summary per day in each business's books
  const d0 = Math.floor(from / DAY);
  for (const org of list(S, 'organisation', o => o.business)) {
    org.books ??= { days: [], today: null };
    org.books.days = summariseDays(world, org, d0 - (H.summaryDays ?? 0), d0);
    org.books.history = H.summaryDays ?? 0;
  }
  // the day so far, with the player's day run by his rota like anyone's
  S.player = null;
  S.prelude = { player: who, from };
  if (p) { p.routine ??= []; p.place = p.home; p.room = null; }
  for (const q of list(S, 'person')) if (q.busyUntil === start) q.busyUntil = from;
  S.t = from;
  const step = world.initial.params.tick;
  const on = EVERYDAY.filter(s => world.initial.systems.includes(s));
  for (let T = from + step; T <= start; T += step) { S.t = T; for (const s of on) SYSTEMS[s](world, T); }
  S.t = start;
  delete S.prelude;
  S.player = who;
  if (p) {
    // back as authored, with the morning's unpaid hours on his job
    const jobs = p.jobs;
    for (const k of Object.keys(p)) delete p[k];
    Object.assign(p, authored);
    p.jobs = authored.jobs.map(j => ({ ...j, unpaidMin: jobs.find(x => x.org === j.org)?.unpaidMin ?? j.unpaidMin }));
    for (const k of list(S, 'knowledge')) {
      if (!knew.get(k.id) && k.knownBy.includes(who)) k.knownBy = k.knownBy.filter(x => x !== who);
    }
    for (const m of list(S, 'memory', m => m.owner === who)) delete S.records[m.id];
  }
  // everyone who worked remembers the day so far
  const ev = append(world, { type: 'business', ok: true, verb: 'prelude', actor: 'world', outcome: { from, to: start, summaryDays: H.summaryDays ?? 0 }, causes: [] });
  for (const org of list(S, 'organisation', o => o.business && o.books?.today)) {
    const L = ledgerAt(world, org), rec = org.books.today;
    for (const id of Object.keys(rec.staffMin).sort()) {
      const q = get(S, id); if (!q || q.type !== 'person') continue;
      const h = Math.round(rec.staffMin[id] / 60);
      const served = org.ledger.sales.filter(s => s.by === id).length;
 memory(world, id, ev, 'workday', id === who
        ? 'Worked ' + h + ' hours at ' + nameOf(world, org.id) + ' today and served ' + served + ' customers; ' + L.customers + ' through the door so far, ' + dollars(L.takings) + ' in the till.'
        : 'Worked ' + h + ' hours at ' + nameOf(world, org.id) + ' today. ' + L.customers + ' customers so far, ' + dollars(L.takings) + ' taken.', [org.id], 1);
    }
  }
}

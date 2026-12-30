// Routines: where each person means to be, and what they are doing there, at any minute.
// Order of precedence: an appointment on their agenda; a shift of a job they hold; their own weekly
// routine; otherwise home (asleep in their sleeping hours). The routines system walks people to where
// they mean to be whenever they are free. Nothing here knows about any story: it is all data.
import { get, list } from './store.mjs';
import { minuteOfDay, weekday, daysMatch, inBlock, hm } from './calendar.mjs';
import { checkAction, ruleFor } from './rules.mjs';
import { enact } from './world.mjs';

function blockAt(blocks, t) {
  const m = minuteOfDay(t), wd = weekday(t);
  for (const b of blocks ?? []) {
    const from = hm(b.from), to = hm(b.to);
    // a block that runs past midnight belongs to the day it starts on
    const day = from > to && m < to ? (wd + 6) % 7 : wd;
    if (daysMatch(b.days, day) && inBlock(m, from, to)) return b;
  }
  return null;
}

export const activeJobs = p => (p.jobs ?? []).filter(j => j.active);

/** Where `p` means to be at time t: { place, doing, why, agenda?, job? }. */
export function intended(world, p, t = world.state.t) {
  for (const a of p.agenda ?? []) if (a.from <= t && t < a.to) return { place: a.place, doing: a.doing ?? 'visit', why: a.why, agenda: a.id };
  for (const j of activeJobs(p)) {
    if (j.starts && t < j.starts) continue;
    const b = blockAt(j.shifts, t);
    if (b) return { place: b.place ?? get(world.state, j.org)?.place, doing: 'work', why: 'shift', job: j.org };
  }
  const b = blockAt(p.routine, t);
  if (b) return { place: b.place, doing: b.doing ?? 'leisure', why: 'routine' };
  return { place: p.home, doing: blockAt(p.sleep ? [p.sleep] : [], t) ? 'sleep' : 'home', why: 'home' };
}

/** The shift a job expects at time t (or null): { org, from, to } in absolute minutes. */
export function shiftAt(world, job, t) {
  if (!job.active || (job.starts && t < job.starts)) return null;
  const b = blockAt(job.shifts, t);
  if (!b) return null;
  const m = minuteOfDay(t), from = hm(b.from), to = hm(b.to);
  return { org: job.org, from: t - m + from, to: t - m + to, place: b.place ?? get(world.state, job.org)?.place };
}

/** Is this person asleep now? (Their sleeping block at home, or a sleep action in progress.) */
export function asleep(world, p, t = world.state.t) {
  if (p.sleepUntil && p.sleepUntil > t) return true;
  if (p.id === world.state.player) return false;
  return p.place === p.home && intended(world, p, t).doing === 'sleep';
}

const LOOKAHEAD = 40;
const travelMinutes = (world, from, to) => Math.max(1, (get(world.state, from)?.walk ?? 0) + (get(world.state, to)?.walk ?? 0));

/** The routines system: free people who are not where they mean to be set off there. */
export function runRoutines(world, t) {
  const rule = ruleFor(world, 'travel');
  for (const p of list(world.state, 'person', x => x.id !== world.state.player && x.alive !== false && x.routine)) {
    // finished appointments drop off the agenda
    if (p.agenda?.length) p.agenda = p.agenda.filter(a => a.to > t);
    // set off early enough to be there on time: if where they will want to be soon is that far away, go now
    const now = intended(world, p, t);
    const soon = intended(world, p, t + LOOKAHEAD);
    const trip = soon.place && soon.place !== p.place ? travelMinutes(world, p.place, soon.place) : 0;
    // (only from free time: a shift or an appointment is kept to the end)
    const want = trip && now.why === 'home' && soon.place !== now.place && intended(world, p, t + trip).place === soon.place ? soon : now;
    p.doing = want.doing;
    if (!want.place || p.place === want.place || (p.busyUntil ?? 0) > t) continue;
    const action = { verb: 'travel', actor: p.id, to: want.place, by: { kind: 'routine' }, note: want.why };
    if (checkAction(world, action, rule)) continue; // cannot go there now (e.g. a home with nobody in): stay put
    enact(world, action);
  }
}

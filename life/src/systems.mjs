// The clock-driven systems of a life world. advance() runs them every `tick` minutes, in a fixed order:
// scheduled history, letters, routines (people walk to where they mean to be), bodies (energy, sleep,
// shifts), businesses (trade, cash-up, wages, rent), offer deadlines, and minds (people's own decisions).
// A world lists the systems it uses in its initial data, so an M0 world (no systems) behaves as before.
import { get, list } from './store.mjs';
import { runRoutines, asleep, activeJobs } from './routines.mjs';
import { runBusinesses } from './business.mjs';
import { runDeadlines } from './offers.mjs';
import { runMinds } from './minds.mjs';
import { runMail } from './mail.mjs';
import { minuteOfDay, hm } from './calendar.mjs';
import { append } from './log.mjs';
import { P } from './people.mjs';
import { parseISO } from './clock.mjs';

export const SYSTEMS = {
  mail: (w, t) => runMail(w, t),
  routines: (w, t) => runRoutines(w, t),
  bodies: (w, t) => runBodies(w, t),
  business: (w, t) => runBusinesses(w, t),
  offers: (w, t) => runDeadlines(w, t),
  minds: (w, t) => runMinds(w, t),
};
export const SYSTEM_ORDER = ['mail', 'routines', 'bodies', 'business', 'offers', 'minds'];

const TIME_FIELDS = ['deadline', 'starts', 'ends', 'made', 'repayFrom', 'at', 'from', 'to'];
/** Scenario data may write times as "2000-01-31T23:59"; the core keeps whole minutes. */
function toMinutesDeep(v, key) {
  if (typeof v === 'string' && TIME_FIELDS.includes(key) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) return parseISO(v);
  if (Array.isArray(v)) return v.map(x => toMinutesDeep(x, null));
  if (v && typeof v === 'object') { for (const k of Object.keys(v)) v[k] = toMinutesDeep(v[k], k); return v; }
  return v;
}

export function initSystems(world) {
  for (const s of world.initial.systems) if (!SYSTEMS[s]) throw new Error('createWorld: unknown system ' + s);
  world.state.mail ??= [];
  for (const r of list(world.state, undefined, r => ['offer', 'contract', 'person', 'organisation', 'knowledge'].includes(r.type))) toMinutesDeep(r, null);
}

/** Runs the world's systems at every tick boundary from the current time up to `to`. */
export function runSystems(world, to, runScheduled) {
  const step = world.initial.params.tick;
  const on = SYSTEM_ORDER.filter(s => world.initial.systems.includes(s));
  for (let T = (Math.floor(world.state.t / step) + 1) * step; T <= to; T += step) {
    runScheduled(world, T);
    world.state.t = T;
    for (const s of on) SYSTEMS[s](world, T);
  }
  runScheduled(world, to);
}

/** Energy: awake people tire, working tires more, sleep restores. Shifts end when they end; a salaried
 *  day's pay is credited when the day's shift ends. */
function runBodies(world, t) {
  const E = P(world).energy, tick = P(world).tick;
  for (const p of list(world.state, 'person', x => x.alive !== false)) {
    const sleeping = asleep(world, p, t);
    if (sleeping) { p.energy = Math.min(100, p.energy + E.sleepGainPerTick); continue; }
    if (p.sleepUntil && p.sleepUntil <= t) p.sleepUntil = null;
    const working = p.shift ? p.shift.until > t : p.doing === 'work';
    if (t % 60 === 0) p.energy = Math.max(0, p.energy - (working ? E.workPerHour : E.awakePerHour));
    if (p.shift && p.shift.until <= t) endShift(world, p, t);
  }
}

function endShift(world, p, t) {
  const sh = p.shift;
  p.shift = null;
  const job = activeJobs(p).find(j => j.org === sh.org);
  if (job?.dayCents) {
    const org = get(world.state, sh.org);
    const mins = Math.max(0, sh.until - sh.from);
    const pay = Math.trunc(job.dayCents * Math.min(mins, 540) / 540);
    org.cents -= pay; p.cents += pay;
    append(world, { type: 'business', ok: true, verb: 'salary', actor: org.id, outcome: { to: p.id, cents: pay }, causes: [] });
  }
  append(world, { type: 'shift', ok: true, verb: 'shift-end', actor: p.id, outcome: { org: sh.org, from: sh.from, until: sh.until }, causes: [] });
}

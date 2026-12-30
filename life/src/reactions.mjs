// What people say and do when something happens in front of them: the short lines and glances a view shows after
// an event. Read off the event and the world only (who saw it, how they feel about whoever did it, their mood), with
// no random draws, so every view shows the same reaction and the simulation is not changed by showing it.
import { get } from './store.mjs';
import { fnv1a32 } from './canon.mjs';
import { dollars } from './calendar.mjs';
import { feel, shortName } from './people.mjs';

const pick = (arr, salt) => arr[fnv1a32(String(salt)) % arr.length];
const addr = (world, who, to) => get(world.state, who)?.voice?.addr?.[to] ?? shortName(world, to);

const SAY = {
  cover: {
    warm: ['{to}! Customers, {addr}.', 'I\'ve got this one, {addr}. Wake up.', 'Somebody\'s waiting, {addr}.'],
    cold: ['Are you going to serve anybody today?', 'I\'ll do it. Again.', 'Don\'t just stand there.'],
  },
  short: {
    warm: ['The till is {short} short. I counted twice.', '{short} short. How is it {short} short?'],
    cold: ['{short} short. Again.', 'Somebody is taking from my till. {short}.'],
  },
  sawTheft: {
    owner: ['{to}! What are you doing in the till?', 'Put that back. Now.', '…{addr}?'],
    staff: ['Hey. That\'s not yours.', '…', 'Did you just…?'],
    other: ['…', 'Huh.', 'Did he just take money out of the till?'],
  },
  forced: ['What was that?', 'Did somebody just break the door?', 'Hey!'],
};
const fill = (s, v) => s.replace(/\{(\w+)\}/g, (m, k) => v[k] ?? m);

/**
 * The reactions to an event: [{ who, text, look }] (look: whom they turn to). Empty when nobody would react.
 * Works for any event; it knows a handful of kinds (an owner covering for a worker, a short till at cash-up, a theft
 * someone saw, a door forced in earshot) and stays silent on the rest.
 */
export function reactionsTo(world, ev) {
  const out = [];
  if (!ev?.ok) return out;
  if (ev.verb === 'cover') {
    const who = ev.actor, to = ev.outcome.for;
    const f = feel(world, who, to), p = get(world.state, who);
    const tone = f.like >= 60 && (p.mood ?? 60) >= 45 ? 'warm' : 'cold';
    out.push({ who, look: to, text: fill(pick(SAY.cover[tone], ev.id), { to: shortName(world, to), addr: addr(world, who, to) }) });
  }
  if (ev.verb === 'cash-up' && ev.outcome.short >= (world.initial.params?.tillTolerance ?? 500)) {
    const who = ev.actor, p = get(world.state, who);
    out.push({ who, look: null, text: fill(pick(SAY.short[(p.mood ?? 60) >= 45 ? 'warm' : 'cold'], ev.id), { short: dollars(ev.outcome.short) }) });
  }
  if (ev.verb === 'take-till') {
    for (const w of ev.outcome.witnesses ?? []) {
      if (!w.noticed) continue;
      const staff = (get(world.state, w.id)?.jobs ?? []).some(j => j.org === ev.outcome.from && j.active);
      const set = w.owner ? SAY.sawTheft.owner : staff ? SAY.sawTheft.staff : SAY.sawTheft.other;
      out.push({ who: w.id, look: ev.actor, text: fill(pick(set, ev.id + w.id), { to: shortName(world, ev.actor), addr: addr(world, w.id, ev.actor) }) });
    }
  }
  if (ev.verb === 'force') {
    for (const w of (ev.outcome.witnesses ?? []).filter(w => w.noticed).slice(0, 2)) out.push({ who: w.id, look: ev.actor, text: pick(SAY.forced, ev.id + w.id) });
  }
  return out;
}

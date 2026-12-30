// Letters, notes and phone messages: information that travels without a meeting. A letter is queued with
// its delivery time and the knowledge it carries; on delivery the recipient hears it from the sender.
import { get } from './store.mjs';
import { nextId } from './ids.mjs';
import { append } from './log.mjs';
import { hear, memory, nameOf } from './people.mjs';
import { DAY, minuteOfDay, hm } from './calendar.mjs';

/** Delivery time: 0 = now (a phone call), 'post' = the next morning's post (at least 8 hours on), or minutes. */
export function deliveryTime(t, delay) {
  if (delay === 'post') { let d = t - minuteOfDay(t) + hm('10:30'); while (d < t + 480) d += DAY; return d; }
  return t + (delay | 0);
}

export function sendLetter(world, from, to, knowledge, cause, delay = 'post') {
  if (!to || !get(world.state, to)) return null;
  world.state.mail ??= [];
  const at = deliveryTime(world.state.t, delay);
  const letter = { id: nextId(world.state, 'mail'), from, to, knowledge, at, cause: cause ?? null };
  if (at <= world.state.t) { deliver(world, letter); return letter; }
  world.state.mail.push(letter);
  return letter;
}

function deliver(world, l) {
  const ev = append(world, { type: 'letter', ok: true, verb: 'deliver', actor: l.from, outcome: { to: l.to, knowledge: l.knowledge, letter: l.id }, causes: l.cause ? [l.cause] : [] });
  const heard = [];
  for (const k of l.knowledge) {
    const r = hear(world, l.to, k, l.from, 'letter', ev);
    if (r.learned) heard.push(k);
    if (r.learned) memory(world, l.to, ev, 'letter', 'A letter from ' + nameOf(world, l.from) + ': ' + get(world.state, k).claim, [l.from, k], 4);
  }
  ev.outcome.learned = heard;
}

export function runMail(world, t) {
  if (!world.state.mail?.length) return;
  const due = world.state.mail.filter(l => l.at <= t).sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
  if (!due.length) return;
  world.state.mail = world.state.mail.filter(l => l.at > t);
  for (const l of due) deliver(world, l);
}

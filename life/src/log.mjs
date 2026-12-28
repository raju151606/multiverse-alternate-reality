// The history log: append-only events. Every event names its causes (earlier event ids).
// "Input" events (an action proposal or a clock advance) carry everything needed to replay them;
// all other events are derived and are regenerated, bit for bit, when the inputs are replayed.
import { nextId } from './ids.mjs';

export function append(world, ev) {
  const id = nextId(world.state, 'ev');
  const event = { id, seq: world.log.length + 1, t: world.state.t, ...ev };
  if (!Array.isArray(event.causes)) event.causes = [];
  if (!event.provenance) event.provenance = { kind: world.state.divergedAt === null ? 'generated' : 'alternate' };
  world.log.push(event);
  return event;
}

export function isInput(ev) { return ev.input !== undefined; }

/** Events with a given cause, in log order. */
export function causedBy(world, id) { return world.log.filter(e => e.causes.includes(id)); }

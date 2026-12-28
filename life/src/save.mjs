// Persistence. The log is the save: seed + initial data + events (+ periodic snapshots).
// Load = latest snapshot + replay of the inputs after it, checking every regenerated event against
// the saved one. Branch = a new timeline from any event, sharing the history before it.
import { canonicalJSON, clone } from './canon.mjs';
import { createWorld, applyInput, hash, SCHEMA_VERSION } from './world.mjs';
import { isInput } from './log.mjs';

export function save(world) {
  return clone({
    schema: 'life-save', version: SCHEMA_VERSION, seed: world.seed, initial: world.initial,
    timeline: world.timeline, events: world.log, snapshots: world.snapshots,
  });
}

/** Replays a list of inputs ({action} or {advance}) onto a fresh world. */
export function replay(initial, seed, inputs, options = {}) {
  const world = createWorld(initial, seed, options);
  for (const inp of inputs) applyInput(world, inp);
  return world;
}

function checkSave(data) {
  if (!data || data.schema !== 'life-save') throw new Error('load: not a life save');
  if (data.version !== SCHEMA_VERSION) throw new Error('load: unsupported save version ' + data.version);
}

/** Loads a save. With { verify: true } (the default) any mismatch during replay throws. */
export function load(data, options = {}) {
  checkSave(data);
  const verify = options.verify !== false;
  const world = createWorld(data.initial, data.seed, { timeline: data.timeline.id });
  world.timeline = clone(data.timeline);
  const snaps = (data.snapshots ?? []).filter(s => s.logLength <= data.events.length);
  const snap = options.useSnapshots === false ? null : snaps[snaps.length - 1];
  if (snap) {
    world.state = clone(snap.state);
    world.log = clone(data.events.slice(0, snap.logLength));
    world.snapshots = clone(snaps);
  }
  let i = world.log.length;
  while (i < data.events.length) {
    const ev = data.events[i];
    if (!isInput(ev)) throw new Error('load: event ' + ev.id + ' is not an input where one was expected');
    applyInput(world, clone(ev.input));
    if (verify) {
      for (let j = i; j < world.log.length; j++) {
        if (canonicalJSON(world.log[j]) !== canonicalJSON(data.events[j] ?? null)) throw new Error('load: replay diverged at event ' + (j + 1));
      }
    }
    i = world.log.length;
  }
  if (world.log.length !== data.events.length) throw new Error('load: replay produced ' + world.log.length + ' events, save has ' + data.events.length);
  return world;
}

/** Index (0-based, exclusive) of the end of the input group that contains event index `at` (0-based). */
function groupEnd(events, at) {
  let k = at + 1;
  while (k < events.length && !isInput(events[k])) k++;
  return k;
}

/** A new timeline that keeps history up to and including event index `at` (0-based; a whole input group
 *  is kept, since an action and its consequences are one step). The parent is not changed. */
export function branch(source, at, timelineId) {
  const data = source.schema === 'life-save' ? source : save(source);
  if (!Number.isInteger(at) || at < -1 || at >= data.events.length) throw new Error('branch: no event at index ' + at);
  const end = at < 0 ? 0 : groupEnd(data.events, at);
  const child = clone({
    ...data,
    timeline: { id: timelineId ?? data.timeline.id + '-at-' + end, parent: data.timeline.id, branchedAt: end },
    events: data.events.slice(0, end),
    snapshots: (data.snapshots ?? []).filter(s => s.logLength <= end),
  });
  return load(child);
}

/** A small save for browsers (localStorage): seed + initial data + the inputs, with the hash and event
 *  count they must reproduce. Loading replays the inputs; nothing else is stored, so a save can never
 *  hold a world the rules could not have produced. */
export function saveCompact(world, extra = {}) {
  return clone({
    schema: 'life-save-compact', version: SCHEMA_VERSION, seed: world.seed, initial: world.initial, timeline: world.timeline,
    inputs: world.log.filter(isInput).map(e => e.input), events: world.log.length, t: world.state.t, hash: hash(world), ...extra,
  });
}

export function loadCompact(data, options = {}) {
  if (!data || data.schema !== 'life-save-compact') throw new Error('loadCompact: not a compact life save');
  if (data.version !== SCHEMA_VERSION) throw new Error('loadCompact: unsupported save version ' + data.version);
  const world = createWorld(data.initial, data.seed, { timeline: data.timeline?.id, snapshotEvery: options.snapshotEvery ?? 0 });
  if (data.timeline) world.timeline = clone(data.timeline);
  for (const inp of data.inputs) applyInput(world, clone(inp));
  if (options.verify !== false && (world.log.length !== data.events || hash(world) !== data.hash)) throw new Error('loadCompact: replay did not reproduce the saved world');
  return world;
}

// The life simulation core. It owns the truth; views read it and send requests through propose().
//   createWorld(initialData, seed)  -> world
//   propose(world, action)          -> { ok: true, event } | { ok: false, refusal, event }
//   advance(world, minutes)         -> events fired while the clock moved
//   hash(world)                     -> 16 hex digits over the canonical state and log
// Every change follows one path: action -> rule checks -> settle with seeded RNG -> event in the log
// (with causes) -> memories for those who saw it. Refusals are logged too.
import { canonicalJSON, clone, fnv1a64 } from './canon.mjs';
import { isId } from './ids.mjs';
import { get, put, list } from './store.mjs';
import { append } from './log.mjs';
import { ruleFor, checkAction, minutesFor, legality } from './rules.mjs';
import { OUTCOMES } from './actions.mjs';
import { runScheduled } from './history.mjs';
import { M0_RULES } from './rules-m0.mjs';
import { LIFE_RULES, LIFE_PARAMS } from './rules-life.mjs';
import { LIFE_OUTCOMES } from './life-actions.mjs';
import { INTERIOR_OUTCOMES } from './interiors/verbs.mjs';
import { runSystems, initSystems } from './systems.mjs';
import { runPrelude } from './prelude.mjs';

// looked up at call time: the life modules import this one back (no top-level use across the cycle)
const outcomeFn = name => OUTCOMES[name] ?? LIFE_OUTCOMES[name] ?? INTERIOR_OUTCOMES[name];
import { parseISO } from './clock.mjs';

export const SCHEMA_VERSION = 1;

// initial-data array -> record type
const COLLECTIONS = {
  sources: 'source', places: 'place', people: 'person', organisations: 'organisation', holdings: 'holding',
  contracts: 'contract', relationships: 'relationship', knowledge: 'knowledge', goals: 'goal', offers: 'offer',
  laws: 'law', rules: 'rule', history: 'scheduled',
};
const ACTION_FIELDS = ['verb', 'actor', 'to', 'from', 'cents', 'item', 'knowledge', 'minutes', 'by', 'ai', 'causes', 'note',
  // life-1 (slice) fields: conversation acts and context actions
  'act', 'topic', 'claim', 'request', 'party', 'sign', 'offer', 'answer', 'approach', 'until',
  // interiors: rooms, furniture, doors, what is bought
  'room', 'fixture', 'spot', 'door', 'ware', 'x', 'z', 'rot'];

function fail(msg) { throw new Error('createWorld: ' + msg); }

/** Builds a world from initial data (see schema/world.schema.json) and a seed (uint32 or string). */
export function createWorld(initialData, seed, options = {}) {
  if (!initialData || initialData.schema !== 'life-world') fail('initial data must have schema "life-world"');
  if (initialData.version !== SCHEMA_VERSION) fail('unsupported world version ' + initialData.version);
  if (!(typeof seed === 'string' || (Number.isInteger(seed) && seed >= 0 && seed <= 0xFFFFFFFF))) fail('seed must be a uint32 or a string');
  const initial = clone(initialData);
  const start = Number.isInteger(initial.start) ? initial.start : parseISO(initial.start);
  const state = { seed, t: start, start, player: initial.player ?? null, counters: {}, rng: {}, records: {}, divergedAt: null };
  // Rules travel with the world (and so with every save), so old saves replay under their own rules.
  // A "life-1" world (the playable slice) adds the life rules and the general parameters of its systems
  // (routines, business, minds, offers, mail). Both are written into the initial data, so saves keep them.
  if (!initial.rules) initial.rules = clone(initial.ruleset === 'life-1' ? [...M0_RULES, ...LIFE_RULES] : M0_RULES);
  if (initial.ruleset === 'life-1') initial.params = mergeParams(clone(LIFE_PARAMS), initial.params ?? {});
  for (const key of Object.keys(COLLECTIONS).sort()) {
    for (const src of initial[key] ?? []) {
      const rec = clone(src);
      if (rec.type !== COLLECTIONS[key]) fail(key + ' record ' + rec.id + ' must have type "' + COLLECTIONS[key] + '"');
      if (!isId(rec.id)) fail('bad id ' + rec.id);
      if (state.records[rec.id]) fail('duplicate id ' + rec.id);
      if (!rec.provenance) fail(rec.id + ' has no provenance');
      put(state, rec);
    }
  }
  // defaults and cross-checks
  for (const p of list(state, 'person')) { p.busyUntil ??= start; p.energy ??= 100; p.cents ??= 0; }
  for (const o of list(state, 'organisation')) o.cents ??= 0;
  for (const k of list(state, 'knowledge')) k.knownBy ??= [];
  for (const s of list(state, 'scheduled')) {
    if (parseISO(s.when) !== s.at) fail(s.id + ': "when" ' + s.when + ' does not match "at" ' + s.at);
    s.status = s.at < start ? 'before-start' : 'pending';
  }
  for (const r of list(state)) {
    for (const f of ['place', 'holder', 'owner', 'source']) if (typeof r[f] === 'string' && !state.records[r[f]]) fail(r.id + '.' + f + ' refers to missing ' + r[f]);
    const src = r.provenance?.source;
    if (src && !state.records[src]) fail(r.id + ' cites missing source ' + src);
  }
  if (state.player && !get(state, state.player)) fail('player ' + state.player + ' does not exist');
  if (initial.systems?.length) initSystems({ initial, state });
  const world = {
    schemaVersion: SCHEMA_VERSION, seed, initial, state, log: [],
    timeline: { id: options.timeline ?? 'tl:main', parent: null, branchedAt: null },
    snapshots: [], snapshotEvery: options.snapshotEvery ?? 25,
  };
  if (initial.prelude && initial.systems?.length) runPrelude(world, initial.prelude);
  return world;
}

function countInput(world) {
  const n = (world.state.counters.input ?? 0) + 1;
  world.state.counters.input = n;
  return n;
}
function maybeSnapshot(world) {
  const n = world.state.counters.input;
  if (world.snapshotEvery > 0 && n % world.snapshotEvery === 0) world.snapshots.push({ logLength: world.log.length, inputs: n, state: clone(world.state) });
}

/** Turns a proposal into plain JSON; returns [action, problem]. */
function normalise(action) {
  if (!action || typeof action !== 'object') return [{ verb: '?', actor: '?' }, 'An action must be an object.'];
  let a;
  try { a = JSON.parse(canonicalJSON(action)); } catch (e) { return [{ verb: String(action.verb), actor: String(action.actor) }, 'Actions may hold only text, whole numbers, true/false and lists.']; }
  for (const k of Object.keys(a)) if (!ACTION_FIELDS.includes(k)) return [a, 'Unknown action field "' + k + '".'];
  if (typeof a.verb !== 'string' || typeof a.actor !== 'string') return [a, 'An action needs a verb and an actor.'];
  if (a.causes !== undefined && (!Array.isArray(a.causes) || a.causes.some(c => !isId(c)))) return [a, 'Causes must be event ids.'];
  return [a, null];
}

/** Runs one action through the pipeline. As an input (player or outside proposals) it is logged with
 *  everything needed to replay it; as a derived action (a person acting on their own during advance(),
 *  or a consequence) it is regenerated by replaying the input that caused it. */
function settle(world, action, asInput) {
  const [a, problem] = normalise(action);
  if (asInput) countInput(world);
  const rule = problem ? null : ruleFor(world, a.verb);
  let refusal = problem ? { code: 'bad-action', reason: problem } : !rule ? { code: 'unknown-verb', reason: 'Nobody can "' + a.verb + '" yet.' } : checkAction(world, a, rule);
  const base = { ...(asInput ? { input: { action: a } } : {}), verb: a.verb, actor: a.actor, causes: a.causes ?? [] };
  if (refusal) {
    const event = append(world, { type: 'refusal', ok: false, refusal, ...base });
    if (asInput) maybeSnapshot(world);
    return { ok: false, refusal, event };
  }
  const minutes = minutesFor(world, a, rule);
  const legal = legality(world, a);
  const actor = get(world.state, a.actor);
  if (actor.type === 'person') actor.energy = Math.max(0, actor.energy - (rule.costs.energy ?? 0));
  actor.busyUntil = world.state.t + minutes;
  const settled = outcomeFn(rule.outcome)(world, a, rule);
  const event = append(world, { type: 'action', ok: true, rule: rule.id, minutes, outcome: settled.outcome, legality: legal, ...base });
  if (settled.after) settled.after(event);
  if (asInput) maybeSnapshot(world);
  return { ok: true, event };
}

/** Proposes an action (an input). Checked by the rules; settled or refused; always logged. */
export function propose(world, action) { return settle(world, action, true); }

/** A derived action: someone acting on their own while the clock runs. Same rules, same log, not an input. */
export function enact(world, action) { return settle(world, action, false); }

/** Moves the clock forward by whole minutes, firing scheduled history on the way. */
export function advance(world, minutes) {
  if (!Number.isSafeInteger(minutes) || minutes < 0) throw new Error('advance: minutes must be a whole number >= 0');
  countInput(world);
  const from = world.state.t, to = from + minutes;
  const first = world.log.length;
  append(world, { type: 'advance', input: { advance: minutes }, ok: true, outcome: { from, to }, causes: [] });
  if (world.initial.systems?.length) runSystems(world, to, runScheduled);
  else runScheduled(world, to);
  world.state.t = to;
  maybeSnapshot(world);
  return world.log.slice(first);
}

/** Applies one logged input (used by replay). */
export function applyInput(world, input) {
  if (input.action !== undefined) return propose(world, input.action);
  if (input.advance !== undefined) return advance(world, input.advance);
  throw new Error('applyInput: unknown input');
}

/** Hash of everything that is true in the world: canonical JSON of state and log, FNV-1a 64-bit. */
export function hash(world) {
  return fnv1a64(canonicalJSON({ v: SCHEMA_VERSION, state: world.state, log: world.log }));
}

function mergeParams(base, over) {
  for (const k of Object.keys(over)) {
    const v = over[k];
    base[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' ? mergeParams(base[k], v) : v;
  }
  return base;
}

/** Read-only helpers for views. */
export const view = {
  get: (world, id) => get(world.state, id),
  list: (world, type, filter) => list(world.state, type, filter),
  memoriesOf: (world, personId) => list(world.state, 'memory', m => m.owner === personId),
};

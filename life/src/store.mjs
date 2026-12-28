// Records by id. All records sit in one plain object (state.records), each with a `type`.
// Lists always come back sorted by id, so no code depends on insertion or hash order.
import { compareStrings, sortedKeys } from './canon.mjs';
import { isId } from './ids.mjs';

export function get(state, id) {
  return Object.prototype.hasOwnProperty.call(state.records, id) ? state.records[id] : undefined;
}
export function has(state, id) { return get(state, id) !== undefined; }

export function put(state, rec) {
  if (!isId(rec.id)) throw new Error('store: bad id ' + rec.id);
  if (typeof rec.type !== 'string') throw new Error('store: record without type ' + rec.id);
  state.records[rec.id] = rec;
  return rec;
}

/** All records of a type (or all records), sorted by id. Optional filter. */
export function list(state, type, filter) {
  const out = [];
  for (const id of sortedKeys(state.records)) {
    const r = state.records[id];
    if ((type === undefined || r.type === type) && (!filter || filter(r))) out.push(r);
  }
  return out;
}

/** Sorted, de-duplicated copy of an array of strings. */
export function sortedSet(arr) {
  const out = [];
  for (const s of [...arr].sort(compareStrings)) if (out[out.length - 1] !== s) out.push(s);
  return out;
}

/** Where a record physically is: a place id, or null. People and organisations have `place`;
 *  a holding is wherever its holder is (or the place itself when held by a place). */
export function locationOf(state, id) {
  const r = get(state, id);
  if (!r) return null;
  if (r.type === 'place') return r.id;
  if (r.type === 'person' || r.type === 'organisation') return r.place ?? null;
  if (r.type === 'holding') return locationOf(state, r.holder);
  return null;
}

/** People at a place, sorted by id. */
export function peopleAt(state, placeId) {
  return list(state, 'person', p => p.place === placeId && p.alive !== false);
}

/** Total money in the world (cents held by people and organisations). */
export function totalCents(state) {
  let sum = 0;
  for (const r of list(state)) if ((r.type === 'person' || r.type === 'organisation') && Number.isInteger(r.cents)) sum += r.cents;
  return sum;
}

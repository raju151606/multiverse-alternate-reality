// Stable string ids: "<kind>:<name>", e.g. "person:marla-quint", "ev:000042".
// Authored records choose their own name; generated records use a per-kind counter kept in the world state.

export const ID_PATTERN = /^[a-z]+:[a-z0-9][a-z0-9._-]*$/;

export function isId(s) { return typeof s === 'string' && ID_PATTERN.test(s); }
export function kindOf(id) { return id.slice(0, id.indexOf(':')); }

/** Next generated id of a kind, e.g. nextId(state, 'mem') -> "mem:000001". Counter lives in state.counters. */
export function nextId(state, kind) {
  const n = (state.counters[kind] ?? 0) + 1;
  state.counters[kind] = n;
  return kind + ':' + String(n).padStart(6, '0');
}

// Seeded random numbers: mulberry32 (same generator as southpark/src/sim/rng.mjs), integer-only.
// Each named sub-stream ("witness", "report", ...) has its own 32-bit state, kept in world.state.rng,
// so one system drawing more numbers never shifts another system's results, and snapshots carry the state.
import { fnv1a32 } from './canon.mjs';

/** One mulberry32 step. Returns [nextState, u32]. Pure integer maths, identical in every JS engine. */
export function mulberry32Step(state) {
  const a = (state + 0x6D2B79F5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return [a >>> 0, (t ^ (t >>> 14)) >>> 0];
}

/** Seed for a named stream: FNV-1a of "<seed>/<name>". Seed may be an integer or a string. */
export function streamSeed(seed, name) {
  return fnv1a32(String(seed) + '/' + name);
}

/** Next unsigned 32-bit integer from stream `name`, creating the stream on first use. */
export function nextU32(state, name) {
  const rng = state.rng;
  const cur = Object.prototype.hasOwnProperty.call(rng, name) ? rng[name] : streamSeed(state.seed, name);
  const [nxt, out] = mulberry32Step(cur);
  rng[name] = nxt;
  return out;
}

/** Uniform integer in [0, n). Rejection sampling keeps it unbiased; no floating point. */
export function nextInt(state, name, n) {
  if (!Number.isInteger(n) || n < 1 || n > 0x100000000) throw new Error('nextInt: bad range ' + n);
  if (n === 1) return 0;
  const limit = 0x100000000 - (0x100000000 % n); // largest multiple of n that fits
  for (;;) {
    const x = nextU32(state, name);
    if (x < limit) return x % n;
  }
}

/** True with probability num/den (integers). */
export function chance(state, name, num, den) {
  if (num <= 0) return false;
  if (num >= den) return true;
  return nextInt(state, name, den) < num;
}

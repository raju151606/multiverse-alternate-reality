// Tiny deterministic test core for the Godot/JS spike. No dependencies.
// Integer-only state; floats appear only inside the RNG (same mulberry32 as southpark/src/sim/rng.mjs).

export function makeRng(seed = 1) {
  let a = seed >>> 0;
  return function next() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// Integer in [0, n) from the RNG.
function rint(rng, n) { return Math.floor(rng() * n); }

export const PEOPLE = 50;
const JOBS = ['baker', 'teacher', 'miner', 'clerk', 'farmer'];

export function createState(seed) {
  const rng = makeRng(seed);
  const people = [];
  for (let i = 0; i < PEOPLE; i++) {
    people.push({ id: i, job: JOBS[rint(rng, JOBS.length)], money: 100 + rint(rng, 901), mood: 50 });
  }
  // Keep the RNG position in the state (as a uint32) so the state is fully serialisable.
  return { seed: seed >>> 0, tick: 0, rngState: rint(rng, 4294967296) >>> 0, people, events: [] };
}

export function step(state) {
  const rng = makeRng(state.rngState);
  const n = state.people.length;
  // 1) one trade per step: payer gives payee 1..10% of their money (integer division)
  const a = rint(rng, n);
  let b = rint(rng, n - 1); if (b >= a) b++;
  const payer = state.people[a], payee = state.people[b];
  const pct = 1 + rint(rng, 10);
  const amount = Math.floor((payer.money * pct) / 100);
  if (amount > 0) {
    payer.money -= amount; payee.money += amount;
    payer.mood = Math.max(0, payer.mood - 1); payee.mood = Math.min(100, payee.mood + 1);
    if (amount >= 50) state.events.push({ t: state.tick, k: 'trade', a, b, amount });
  }
  // 2) seeded chance of wages (5%) and of a windfall (0.5%)
  if (rng() < 0.05) {
    const p = state.people[rint(rng, n)]; const w = 5 + rint(rng, 20); p.money += w;
    state.events.push({ t: state.tick, k: 'wage', p: p.id, w });
  }
  if (rng() < 0.005) {
    const p = state.people[rint(rng, n)]; p.money += 500; p.mood = 100;
    state.events.push({ t: state.tick, k: 'windfall', p: p.id });
  }
  // 3) tax every 100 ticks: 2% of each person's money (integer), redistributed equally, remainder kept as 'pot' event
  if (state.tick % 100 === 99) {
    let pot = 0;
    for (const p of state.people) { const tax = Math.floor(p.money / 50); p.money -= tax; pot += tax; }
    const share = Math.floor(pot / n), rem = pot - share * n;
    for (const p of state.people) p.money += share;
    state.people[state.tick % n].money += rem;
    state.events.push({ t: state.tick, k: 'tax', pot });
  }
  state.rngState = rint(rng, 4294967296) >>> 0;
  state.tick++;
  return state;
}

// Canonical JSON: object keys sorted, no whitespace. Only ints/strings/arrays/objects in state.
export function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  const keys = Object.keys(v).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
}
// FNV-1a 32-bit over UTF-16 code units of canonical JSON (all ASCII here), as 8 hex digits.
export function fnv1a(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16).padStart(8, '0');
}
export function hash(state) { return fnv1a(canonical(state)); }

// One call that every host uses: returns a JSON string of the result.
export function runTest(seed = 42, steps = 10000) {
  const s = createState(seed);
  for (let i = 0; i < steps; i++) step(s);
  const total = s.people.reduce((x, p) => x + p.money, 0);
  return JSON.stringify({ seed, steps, hash: hash(s), events: s.events.length, totalMoney: total, tick: s.tick });
}

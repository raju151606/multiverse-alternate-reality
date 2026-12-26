// Seeded RNG (mulberry32). Deterministic; used by sim and (separately seeded) by view.
export function makeRng(seed = 1) {
  let a = (typeof seed === 'string' ? hashString(seed) : seed) >>> 0;
  const next = () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const r = {
    next,
    range: (lo, hi) => lo + (hi - lo) * next(),
    int: (lo, hi) => Math.floor(lo + (hi - lo + 1) * next()),
    pick: arr => arr[Math.floor(next() * arr.length)],
    chance: p => next() < p,
    weighted(obj) { // {key: weight}
      let total = 0; for (const k in obj) total += obj[k];
      let x = next() * total;
      for (const k in obj) { x -= obj[k]; if (x <= 0) return k; }
      return Object.keys(obj).pop();
    },
    fork: salt => makeRng((hashString(String(salt)) ^ Math.floor(next() * 4294967296)) >>> 0),
  };
  return r;
}
export function hashString(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

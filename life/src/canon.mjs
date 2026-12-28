// Canonical JSON and hashing. Keys are sorted by UTF-16 code units, numbers must be safe integers,
// so the same data gives the same bytes (and the same hash) in Node, browsers, QuickJS and any other engine.

export function compareStrings(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

/** Sorted own keys of a plain object. Use this instead of for..in / Object.keys order. */
export function sortedKeys(obj) { return Object.keys(obj).sort(compareStrings); }

export function canonicalJSON(value) {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'boolean': return value ? 'true' : 'false';
    case 'string': return JSON.stringify(value);
    case 'number':
      if (!Number.isSafeInteger(value)) throw new Error('canonicalJSON: non-integer number ' + value + ' (use integer cents/minutes)');
      return String(value);
    case 'object':
      if (Array.isArray(value)) return '[' + value.map(canonicalJSON).join(',') + ']';
      return '{' + sortedKeys(value).filter(k => value[k] !== undefined)
        .map(k => JSON.stringify(k) + ':' + canonicalJSON(value[k])).join(',') + '}';
    default:
      throw new Error('canonicalJSON: unsupported ' + typeof value);
  }
}

/** UTF-8 bytes of a string, without TextEncoder (not present in every engine). */
export function utf8Bytes(s) {
  const out = [];
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i);
    if (c >= 0xD800 && c <= 0xDBFF && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xDC00 && d <= 0xDFFF) { c = 0x10000 + ((c - 0xD800) << 10) + (d - 0xDC00); i++; }
    }
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xC0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xF0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
}

/** FNV-1a 32-bit over the UTF-8 bytes of a string. Used for stream seeds. */
export function fnv1a32(s) {
  let h = 0x811C9DC5;
  for (const b of utf8Bytes(s)) { h ^= b; h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

/** FNV-1a 64-bit over the UTF-8 bytes of a string, as 16 hex digits. 16-bit limbs, no BigInt. */
export function fnv1a64(s) {
  // offset basis 0xcbf29ce484222325 as four 16-bit limbs, low first
  let h0 = 0x2325, h1 = 0x8422, h2 = 0x9ce4, h3 = 0xcbf2;
  for (const b of utf8Bytes(s)) {
    h0 ^= b;
    // multiply by prime 0x00000100000001b3 = 2^40 + 0x1b3
    const p = 0x1b3;
    let t0 = h0 * p, t1 = h1 * p, t2 = h2 * p, t3 = h3 * p;
    // + h << 40 : limb shift by 2 limbs and 8 bits
    t2 += (h0 << 8);
    t3 += (h1 << 8);
    t1 += t0 >>> 16; h0 = t0 & 0xffff;
    t2 += t1 >>> 16; h1 = t1 & 0xffff;
    t3 += t2 >>> 16; h2 = t2 & 0xffff;
    h3 = t3 & 0xffff;
  }
  const hex = n => (n + 0x10000).toString(16).slice(1);
  return hex(h3) + hex(h2) + hex(h1) + hex(h0);
}

/** Deep copy of JSON data (structuredClone is not available in every engine). */
export function clone(value) { return JSON.parse(JSON.stringify(value)); }

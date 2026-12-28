## Seeded RNG (mulberry32) — port of ../southpark/src/sim/rng.mjs, bit-identical to the JS build.
## GDScript ints are 64-bit, so every JS 32-bit operation is emulated on unsigned 32-bit values
## (0..0xFFFFFFFF) with explicit masks: Math.imul → imul32(), `|0` and `>>> 0` → & MASK, `>>>` → >> on the
## (always non-negative) value. An instance of this script is the `r` object makeRng returns in JS.
##   const RngLib = preload("res://sim/rng.gd")
##   var rng = RngLib.makeRng(2000)          # int or String seed
##   rng.next(); rng.range(lo, hi); rng.int(lo, hi); rng.pick(arr); rng.chance(p); rng.weighted({k: w}); rng.fork("salt")
extends RefCounted

const MASK := 0xFFFFFFFF

var a: int = 0   # mulberry32 state, unsigned 32-bit

static func makeRng(seed = 1):
	var r = new()
	r.a = hashString(seed) if seed is String else toUint32(seed)
	return r

static func hashString(s: String) -> int:
	var h := 2166136261
	for i in s.length():
		h ^= s.unicode_at(i)                 # charCodeAt (same code unit for BMP text)
		h = imul32(h, 16777619)
	return h & MASK

## Math.imul, on and returning unsigned 32-bit values (the same bits as JS).
static func imul32(x: int, y: int) -> int:
	x &= MASK; y &= MASK
	var lo := (x & 0xFFFF) * y                      # < 2^48, no 64-bit overflow
	var hi := (((x >> 16) & 0xFFFF) * y) & 0xFFFF    # only the low 16 bits survive the << 16
	return (lo + (hi << 16)) & MASK

## JS ToUint32 for a number seed (`seed >>> 0`).
static func toUint32(v) -> int:
	if v is int: return v & MASK
	var f: float = v
	if is_nan(f) or is_inf(f): return 0
	return (floori(f) if f >= 0.0 else ceili(f)) & MASK   # truncate toward zero, then wrap

func next() -> float:
	a = (a + 0x6D2B79F5) & MASK
	var t := imul32(a ^ (a >> 15), 1 | a)
	t = ((t + imul32(t ^ (t >> 7), 61 | t)) & MASK) ^ t
	return float((t ^ (t >> 14)) & MASK) / 4294967296.0

func range(lo: float, hi: float) -> float:
	return lo + (hi - lo) * next()

func int(lo: int, hi: int) -> int:
	return floori(lo + (hi - lo + 1) * next())

func pick(arr: Array):
	return arr[floori(next() * arr.size())]

func chance(p: float) -> bool:
	return next() < p

## obj = {key: weight}; a Dictionary keeps insertion order like a JS object.
func weighted(obj: Dictionary):
	var total := 0.0
	for k in obj: total += obj[k]
	var x := next() * total
	for k in obj:
		x -= obj[k]
		if x <= 0: return k
	return obj.keys().back()

func fork(salt):
	var r = new()
	r.a = (hashString(str(salt)) ^ floori(next() * 4294967296.0)) & MASK
	return r

# GDScript port of ../core/core.mjs, used only to compare against the JS result (alternative ii).
# JS int32 / uint32 semantics are emulated on GDScript's 64-bit ints.
extends RefCounted

const PEOPLE := 50
const JOBS := ["baker", "teacher", "miner", "clerk", "farmer"]
var _a := 0

static func i32(x: int) -> int:
	x &= 0xFFFFFFFF
	return x - 0x100000000 if x >= 0x80000000 else x

static func imul(a: int, b: int) -> int:
	var u := a & 0xFFFFFFFF
	var v := b & 0xFFFFFFFF
	return i32(u * (v & 0xFFFF) + (((u * (v >> 16)) & 0xFFFF) << 16))

func _seed(s: int) -> void:
	_a = i32(s)

func _next() -> float:
	_a = i32(_a + 0x6D2B79F5)
	var t := imul(_a ^ ((_a & 0xFFFFFFFF) >> 15), 1 | _a)
	t = i32(i32(t + imul(t ^ ((t & 0xFFFFFFFF) >> 7), 61 | t)) ^ t)
	return float((t ^ ((t & 0xFFFFFFFF) >> 14)) & 0xFFFFFFFF) / 4294967296.0

func _rint(n: int) -> int:
	return int(floor(_next() * n))

func create_state(seed: int) -> Dictionary:
	_seed(seed)
	var people := []
	for i in PEOPLE:
		var job: String = JOBS[_rint(JOBS.size())]
		people.append({"id": i, "job": job, "money": 100 + _rint(901), "mood": 50})
	return {"seed": seed & 0xFFFFFFFF, "tick": 0, "rngState": _rint(4294967296), "people": people, "events": []}

func step(s: Dictionary) -> void:
	_seed(s.rngState)
	var people: Array = s.people
	var events: Array = s.events
	var n := people.size()
	var a := _rint(n)
	var b := _rint(n - 1)
	if b >= a: b += 1
	var payer: Dictionary = people[a]
	var payee: Dictionary = people[b]
	var pct := 1 + _rint(10)
	var amount: int = (payer.money * pct) / 100
	if amount > 0:
		payer.money -= amount; payee.money += amount
		payer.mood = max(0, payer.mood - 1); payee.mood = min(100, payee.mood + 1)
		if amount >= 50: events.append(["trade", s.tick, a, b, amount])
	if _next() < 0.05:
		var p: Dictionary = people[_rint(n)]
		var w := 5 + _rint(20)
		p.money += w
		events.append(["wage", s.tick, p.id, w])
	if _next() < 0.005:
		var p: Dictionary = people[_rint(n)]
		p.money += 500; p.mood = 100
		events.append(["windfall", s.tick, p.id])
	if s.tick % 100 == 99:
		var pot := 0
		for p in people:
			var tax: int = p.money / 50
			p.money -= tax; pot += tax
		var share := pot / n
		var rem := pot - share * n
		for p in people: p.money += share
		people[s.tick % n].money += rem
		events.append(["tax", s.tick, pot])
	s.rngState = _rint(4294967296)
	s.tick += 1

# Canonical JSON identical to the JS canonical() output (keys sorted).
func canonical(s: Dictionary) -> String:
	var parts := PackedStringArray()
	parts.append('{"events":[')
	var ev := PackedStringArray()
	for e in s.events:
		match e[0]:
			"trade": ev.append('{"a":%d,"amount":%d,"b":%d,"k":"trade","t":%d}' % [e[2], e[4], e[3], e[1]])
			"wage": ev.append('{"k":"wage","p":%d,"t":%d,"w":%d}' % [e[2], e[1], e[3]])
			"windfall": ev.append('{"k":"windfall","p":%d,"t":%d}' % [e[2], e[1]])
			"tax": ev.append('{"k":"tax","pot":%d,"t":%d}' % [e[2], e[1]])
	parts.append(",".join(ev))
	parts.append('],"people":[')
	var pp := PackedStringArray()
	for p in s.people:
		pp.append('{"id":%d,"job":"%s","money":%d,"mood":%d}' % [p.id, p.job, p.money, p.mood])
	parts.append(",".join(pp))
	parts.append('],"rngState":%d,"seed":%d,"tick":%d}' % [s.rngState, s.seed, s.tick])
	return "".join(parts)

static func fnv1a(str: String) -> String:
	var h := 2166136261
	for c in str.to_ascii_buffer():
		h = ((h ^ c) * 16777619) & 0xFFFFFFFF
	return "%08x" % h

func run_test(seed := 42, steps := 10000) -> Dictionary:
	var s := create_state(seed)
	for i in steps: step(s)
	var total := 0
	for p in s.people: total += p.money
	return {"hash": fnv1a(canonical(s)), "events": s.events.size(), "totalMoney": total, "tick": s.tick}

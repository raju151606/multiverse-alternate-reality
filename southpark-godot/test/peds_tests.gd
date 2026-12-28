## PEOPLE builder: pedestrian tests, a port of the peds section of ../southpark/test/sim.test.mjs, plus a parity
## check of the initial crowd and graph against the JS build. Registered by test/run_tests.gd.
##   godot --headless --path southpark-godot -s res://test/run_tests.gd -- --only=peds
extends RefCounted

const PedLib = preload("res://sim/pedestrians.gd")
const DT := 1.0 / 60.0
## The same footprints as traffic KINDS (W, L).
const KINDS := PedLib.KINDS

static var _keep = null   # the runner drops the hook instance after register(); keep it alive for the bound tests

func register(T) -> void:
	_keep = self
	T.add("peds parity: graph and initial crowd match the JS build (seed 2000)", test_parity)
	T.add("peds: same seed gives the same crowd", test_same_seed)
	T.add("peds: 120 s without entering lots or furniture, crossing on red or touching a car", test_rules)
	T.add("peds: crowd thins after dark", test_night)
	T.add("peds: step cost", test_cost)
	T.add("peds: no ped-car deadlock - over 600 s no ped waits > 90 s, no car stays stopped > 90 s, no moving car overlaps a ped (0.28 m), pool never stalls (2 seeds)", test_deadlock)

static func carHit(c: Dictionary, p: Dictionary, r: float) -> bool:
	var k: Dictionary = KINDS.get(c.kind, KINDS.sedan)
	var fx := sin(c.heading); var fz := cos(c.heading); var dx: float = p.x - c.x; var dz: float = p.z - c.z
	return absf(dx * fz - dz * fx) < k.W / 2 + r and absf(dx * fx + dz * fz) < k.L / 2 + r

static func activeCount(peds: Array) -> int:
	var n := 0
	for p in peds:
		if p.active: n += 1
	return n

## Numbers taken from the JS build (createPedestrians(createLayout(2000), makeRng(2000).fork('peds'), {minutes: 990})).
func test_parity(T) -> void:
	var L = T.LayoutLib.createLayout(2000)
	var ped = PedLib.createPedestrians(L, T.RngLib.makeRng(2000).fork("peds"), {"minutes": 990.0})
	T.ok(ped.nodes.size() == 570 and ped.edges.size() == 586, "graph %d nodes / %d edges (JS 570 / 586)" % [ped.nodes.size(), ped.edges.size()])
	T.ok(ped.spots.size() == 41 and ped.doorNodes.size() == 105 and ped.portalNodes.size() == 16 and ped.ob.size() == 465,
		"spots %d doors %d portals %d obstacles %d (JS 41 / 105 / 16 / 465)" % [ped.spots.size(), ped.doorNodes.size(), ped.portalNodes.size(), ped.ob.size()])
	var js := [["elder", -49.514, -2.660, "sit", 12645688], ["resident", -49.937, 2.660, "sit", 5130135], ["office", -41.371, -2.660, "sit", 15056721]]
	for i in js.size():
		var p: Dictionary = ped.peds[i]
		T.ok(p.kind == js[i][0] and p.pose == js[i][3] and p.look == js[i][4], "ped %d: %s %s %s" % [i, p.kind, p.pose, p.look])
		T.near(p.x, js[i][1], 0.002, "ped %d x" % i); T.near(p.z, js[i][2], 0.002, "ped %d z" % i)

func test_same_seed(T) -> void:
	var a = T.makeWorld({"seed": 7}); var b = T.makeWorld({"seed": 7})
	for i in 1500: a.step(DT, {}); b.step(DT, {})
	var pa: Array = a.state.peds; var pb: Array = b.state.peds
	T.ok(pa.size() == PedLib.PED.count, "peds wired into the world (%d)" % pa.size())
	T.ok(JSON.stringify(pa) == JSON.stringify(pb), "same seed, same crowd")
	T.ok(activeCount(pa) >= 80, "about 80-150 peds at 16:30: %d" % activeCount(pa))

func test_rules(T) -> void:
	var w = T.makeWorld({"seed": 2000})
	var L = w.layout
	var prevRoad := {}
	var crossings := 0; var carOverlaps := 0; var reds := 0
	for step in 7200:
		w.step(DT, {})
		for p in w.state.peds:
			if not p.active: continue
			for c in w.state.cars:
				if carHit(c, p, 0.1): carOverlaps += 1
			# stepping off the curb into a signalled junction's crosswalk: the matching green must be on
			var road: bool = L.surfaceAt(p.x, p.z) == "road"
			var was = prevRoad.get(p.id); prevRoad[p.id] = road
			if not road or was != false: continue
			var si := -1
			for k in L.signals.size():
				if absf(p.x - L.signals[k].x) < 14 and absf(p.z - L.signals[k].z) < 14: si = k; break
			if si < 0: continue
			var s: Dictionary = L.signals[si]
			var acrossZStreet: bool = absf(p.z - s.z) > 9   # on the crosswalk across the street along Z (2nd/3rd)
			var phase: String = w.state.signals[si].phase
			if phase != ("ew-green" if acrossZStreet else "ns-green"):
				reds += 1
				T.ok(false, "ped %d stepped onto the crosswalk at %s on %s" % [p.id, s.id, phase])
			crossings += 1
	T.ok(carOverlaps == 0, "ped-car overlaps: %d" % carOverlaps)
	T.ok(crossings > 5, "peds use the crosswalks: %d" % crossings)
	var fr := {"streetlight": 0.2, "parklamp": 0.15, "hydrant": 0.25, "streettree": 0.35, "trashcan": 0.35, "mailbox": 0.35, "payphone": 0.4, "newsbox": 0.3, "stopsign": 0.08}
	for p in w.state.peds:
		if not p.active: continue
		for l in L.lots:
			if l.arch != "parking":
				T.ok(not (p.x > l.x0 + 0.01 and p.x < l.x1 - 0.01 and p.z > l.z0 + 0.01 and p.z < l.z1 - 0.01), "ped %d inside lot %s" % [p.id, l.id])
		for f in L.furniture:
			if fr.has(f.kind): T.ok(Vector2(p.x - f.x, p.z - f.z).length() > fr[f.kind], "ped %d inside %s" % [p.id, f.kind])
		for t in L.park.trees: T.ok(Vector2(p.x - t.x, p.z - t.z).length() > 0.45, "ped %d inside a tree" % p.id)
		for c in w.state.parked: T.ok(not carHit(c, p, 0), "ped %d inside a parked car" % p.id)

func test_night(T) -> void:
	T.ok(PedLib.crowdFraction(16.5 * 60) == 1 and PedLib.crowdFraction(20 * 60) < 0.5 and PedLib.crowdFraction(23.5 * 60) < 0.2, "crowdFraction curve")
	var w = T.makeWorld({"startMinutes": 19 * 60 + 30, "timeScale": 120})   # 2 game minutes per real second
	for i in 60 * 90: w.step(DT, {})
	var n := activeCount(w.state.peds)
	T.ok(n < PedLib.PED.count * 0.6, "active after dark: %d" % n)

func test_cost(T) -> void:
	var w = T.makeWorld({})
	var ped = PedLib.createPedestrians(w.layout, T.RngLib.makeRng(5), {})
	var fake := FakeWorld.new(w)
	for i in 300: w.step(DT, {}); ped.step(DT, fake)
	var t0 := Time.get_ticks_usec()
	for i in 600: ped.step(DT, fake)
	var ms := (Time.get_ticks_usec() - t0) / 1000.0 / 600
	print("      # pedestrian step: %.3f ms for %d peds (GDScript)" % [ms, ped.activeCount])
	# JS budget is 0.5 ms; GDScript runs ~20-40x slower, so the cap here is 8 ms (half a 60 Hz frame).
	T.ok(ms < 8.0, "pedestrian step %.3f ms" % ms)

class FakeWorld:
	var state: Dictionary
	func _init(w) -> void: state = w.state

func test_deadlock(T) -> void:
	for seed in [2000, 77]:
		var w = T.makeWorld({"seed": seed})
		var n: int = w.state.peds.size()
		var waitT := PackedFloat64Array(); waitT.resize(n); waitT.fill(0.0)
		var look := PackedInt64Array(); look.resize(n); look.fill(-1)
		var maxWait := 0.0; var stalledRun := 0.0; var maxStalled := 0.0; var maxCarStop := 0.0; var sink := 0
		var carStop := {}
		var bus: Dictionary
		for f in w.layout.furniture:
			if f.kind == "busstop": bus = f; break
		for i in 600 * 60:
			w.step(DT, {})
			var peds: Array = w.state.peds
			for k in n:
				var p: Dictionary = peds[k]
				if look[k] != p.look: look[k] = p.look; waitT[k] = 0
				var atBus: bool = Vector2(p.x - bus.x, p.z - bus.z).length() < 5   # waiting for the bus is not a crossing wait
				waitT[k] = waitT[k] + DT if p.active and p.pose == "wait" and not atBus else 0.0
				if waitT[k] > maxWait: maxWait = waitT[k]
			var cars: Array = w.state.cars
			var stopped := 0
			for c in cars:
				var t: float = carStop.get(c.id, 0.0) + DT if c.speed < 0.05 else 0.0
				if c.speed < 0.05: stopped += 1
				carStop[c.id] = t
				if t > maxCarStop: maxCarStop = t
				if c.speed > 0.3:
					var cx: float = c.x; var cz: float = c.z
					for p in peds:
						var dx: float = p.x - cx; var dz: float = p.z - cz
						if dx * dx + dz * dz < 12.0 and p.active and carHit(c, p, PedLib.PED.radius - 0.02): sink += 1
			stalledRun = stalledRun + DT if cars.size() and stopped == cars.size() else 0.0
			maxStalled = maxf(maxStalled, stalledRun)
		T.ok(maxWait <= 90, "seed %d: a ped waited %.0f s" % [seed, maxWait])
		T.ok(maxCarStop <= 90, "seed %d: a car stayed stopped %.0f s" % [seed, maxCarStop])
		T.ok(sink == 0, "seed %d: a moving car overlapped a ped %d times (radius %.2f m)" % [seed, sink, PedLib.PED.radius])
		T.ok(maxStalled < 20, "seed %d: every car stopped for %.0f s" % [seed, maxStalled])
		print("      # seed %d: max crossing wait %.0f s, max car stop %.0f s, max all-stopped %.1f s" % [seed, maxWait, maxCarStop, maxStalled])

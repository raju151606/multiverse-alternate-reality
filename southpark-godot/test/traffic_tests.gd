## CARS builder: traffic tests (port of the traffic section of ../southpark/test/sim.test.mjs) plus parity with the JS
## build (test/traffic_2000.json from test/gen_traffic_dump.mjs). Registered by test/run_tests.gd.
extends RefCounted

const TrafficLib = preload("res://sim/traffic.gd")
const DT := 1.0 / 60.0

var LayoutLib
var RngLib
var _layout   # shared layout (pure data; traffic never writes to it)
static var _keep = null   # the runner drops the hook instance after register(); keep it alive for the bound tests

func register(T) -> void:
	_keep = self
	LayoutLib = T.LayoutLib; RngLib = T.RngLib
	_layout = LayoutLib.createLayout(2000)
	T.add("traffic parity: parked cars, initial pool and a 20 s run match the JS build", test_parity)
	T.add("traffic: cars stop at red (ns held red) and queue at the stop bars", test_red)
	T.add("traffic: no two cars overlap, moving or parked (120 s)", test_overlap)
	T.add("traffic: cars stay on lanes (road surface, smooth headings, one-way respected)", test_lanes)
	T.add("traffic: cars brake for the player standing in a lane, never pass through", test_player)
	T.add("traffic: a player standing in a lane stops the approaching car short of them; one beside a car's front holds it", test_player_short)
	T.add("traffic: deterministic for the same seed and inputs", test_determinism)
	T.add("traffic: parked cars fill the curbs with a period mix; state shape", test_parked)
	T.add("traffic: cycled signals — no car crosses a red stop bar on either axis; yellow commits honoured", test_signals)
	T.add("traffic: stub stop signs — every car stops for stopWait before its bar, none runs it", test_stops)
	T.add("traffic: pedestrians standing in lanes are never hit (after t > 1 s)", test_peds)
	T.add("traffic: step cost for the pool", test_cost)
	T.add("traffic: no leak - object count stays flat over 6 world create/free cycles (traffic.dispose on PREDELETE)", test_leak)

# ---------------------------------------------------------------- helpers
static func signalPhase(t: float, offset: float) -> String:
	var cyc: Array = LayoutLib_SIGNAL_CYCLE()
	var total := 0.0
	for p in cyc: total += p[1]
	var s := fmod(fmod(t + offset, total) + total, total)
	for p in cyc:
		if s < p[1]: return p[0]
		s -= p[1]
	return "all-red"

static func LayoutLib_SIGNAL_CYCLE() -> Array:
	return preload("res://sim/layout.gd").SIGNAL_CYCLE

class FakeWorld:
	var state := {}
	var layout
	var phaseFn: Callable
	func _init(layout_, phaseFn_: Callable, player = null) -> void:
		layout = layout_; phaseFn = phaseFn_
		var sigs: Array = []
		for s in layout.signals: sigs.append({"id": s.id, "x": s.x, "z": s.z, "phase": "all-red"})
		state = {"t": 0.0, "time": {"minutes": 990.0}, "player": player if player != null else {"x": 1e4, "z": 1e4}, "peds": [], "signals": sigs}
	func tick(dt: float) -> void:
		state.t += dt
		for i in state.signals.size(): state.signals[i].phase = phaseFn.call(state.t, layout.signals[i])

func cycled(t: float, s) -> String: return signalPhase(t, s.offset)

func run(seed: int, secs: float, phaseFn: Callable, player = null, peds = null, onFrame = null) -> Dictionary:
	var tr = TrafficLib.createTraffic(_layout, RngLib.makeRng(seed))
	var w := FakeWorld.new(_layout, phaseFn, player)
	if peds != null: w.state.peds = peds
	var frames: Array = []
	for i in int(secs * 60):
		w.tick(DT); tr.step(DT, w)
		if onFrame != null: onFrame.call(tr, w)
		if i % 15 == 0:
			var f: Array = []
			for c in tr.cars: f.append(c.duplicate())
			frames.append(f)
	return {"tr": tr, "frames": frames, "w": w}

static func corners(c: Dictionary) -> Array:
	var k: Dictionary = TrafficLib.KINDS[c.kind]
	var fx := sin(c.heading); var fz := cos(c.heading); var rx := fz; var rz := -fx
	var out: Array = []
	for ab in [[1, 1], [1, -1], [-1, -1], [-1, 1]]:
		out.append(Vector2(c.x + fx * k.L / 2 * ab[0] + rx * k.W / 2 * ab[1], c.z + fz * k.L / 2 * ab[0] + rz * k.W / 2 * ab[1]))
	return out

static func separated(A: Array, B: Array) -> bool:
	for Pp in [A, B]:
		for i in 4:
			var p: Vector2 = Pp[i]; var q: Vector2 = Pp[(i + 1) % 4]
			var n := Vector2(q.y - p.y, p.x - q.x)
			var a0 := INF; var a1 := -INF; var b0 := INF; var b1 := -INF
			for v in A: var d: float = v.dot(n); a0 = minf(a0, d); a1 = maxf(a1, d)
			for v in B: var d: float = v.dot(n); b0 = minf(b0, d); b1 = maxf(b1, d)
			if a1 < b0 or b1 < a0: return true
	return false

static func hyp(x: float, z: float) -> float: return sqrt(x * x + z * z)

# ---------------------------------------------------------------- tests
func test_parity(T) -> void:
	var ref = JSON.parse_string(FileAccess.get_file_as_string("res://test/traffic_2000.json"))
	if not T.ok(ref != null, "test/traffic_2000.json missing (node test/gen_traffic_dump.mjs)"): return
	var tw = TrafficLib.createTraffic(_layout, RngLib.makeRng(2000 * 7 + 1).fork("traffic"))
	T._parity(ref.parked, tw.parked, "parked")
	T._parity(ref.cars0, tw.cars, "cars0")
	var tr = TrafficLib.createTraffic(_layout, RngLib.makeRng(11))
	T.ok(tr.net.edges.size() == int(ref.edges) and tr.net.junctions.size() == int(ref.junctions) and tr.net.entries.size() == int(ref.entries),
		"network size: JS %d/%d/%d GD %d/%d/%d" % [ref.edges, ref.junctions, ref.entries, tr.net.edges.size(), tr.net.junctions.size(), tr.net.entries.size()])
	var w := FakeWorld.new(_layout, cycled)
	var out: Array = []
	var fi := 0
	for i in 20 * 60:
		w.tick(DT); tr.step(DT, w)
		if i % 60 == 59:
			T._cmp(ref.frames[fi], tr.cars, "frame[%d]" % fi, 1e-6, out); fi += 1
	for m in out: T.ok(false, m)

func test_red(T) -> void:
	var r := run(11, 90, func(_t, _s): return "ew-green")
	var frames: Array = r.frames
	var bar: float = _layout.STREET.halfWidth + _layout.MARKINGS.signalBarFromBox
	var violations := 0; var queued := 0
	for f in range(1, frames.size()):
		for c in frames[f]:
			var p: Dictionary = frames[f - 1][c.id]
			if hyp(p.x - c.x, p.z - c.z) > 5: continue
			var fz := cos(c.heading)
			if absf(fz) < 0.95: continue
			for s in _layout.signals:
				if absf(c.x - s.x) > _layout.STREET.halfWidth: continue
				var hl: float = TrafficLib.KINDS[c.kind].L / 2; var b: float = s.z - signf(fz) * bar
				var fr: float = c.z + fz * hl - b; var pfr: float = p.z + cos(p.heading) * hl - b
				if pfr * signf(fz) < -0.3 and fr * signf(fz) > 0.3: violations += 1
				if f == frames.size() - 1 and c.speed < 0.1 and absf(fr) < 30: queued += 1
	T.ok(violations == 0, "cars crossed a red stop bar (%d)" % violations)
	T.ok(queued >= 4, "cars queue at red (%d)" % queued)

func test_overlap(T) -> void:
	var tr = TrafficLib.createTraffic(_layout, RngLib.makeRng(2000 * 7 + 1).fork("traffic"))
	var w := FakeWorld.new(_layout, cycled)
	var pk: Array = tr.parked
	var pc: Array = pk.map(func(p): return corners(p))
	for i in pk.size():
		for j in range(i + 1, pk.size()):
			if hyp(pk[i].x - pk[j].x, pk[i].z - pk[j].z) < 7: T.ok(separated(pc[i], pc[j]), "parked %d/%d overlap" % [i, j])
	for i in 120 * 60:
		w.tick(DT); tr.step(DT, w)
		if i % 20: continue
		var cs: Array = tr.cars
		var cc: Array = cs.map(func(c): return corners(c))
		for a in cs.size():
			for b in range(a + 1, cs.size()):
				if hyp(cs[a].x - cs[b].x, cs[a].z - cs[b].z) < 7: T.ok(separated(cc[a], cc[b]), "cars %d/%d overlap at t=%.2f" % [a, b, i / 60.0])
			for p in pk.size():
				if hyp(cs[a].x - pk[p].x, cs[a].z - pk[p].z) < 6: T.ok(separated(cc[a], pc[p]), "car %d hits parked %d" % [a, p])

func test_lanes(T) -> void:
	var r := run(5, 120, cycled)
	var frames: Array = r.frames
	var SP: Dictionary = _layout.SP
	for f in frames.size():
		for c in frames[f]:
			var inStubMouth: bool = absf(c.z) < SP.stub.roadHalf
			T.ok(_layout.surfaceAt(c.x, c.z) == "road" or inStubMouth, "car %d off road at %.1f,%.1f" % [c.id, c.x, c.z])
			for s in _layout.streets:
				if not s.oneWay: continue
				var lat: float = c.x - s.at if s.axis == "z" else c.z - s.at
				var dirAlong: float = cos(c.heading) if s.axis == "z" else sin(c.heading)
				if absf(lat) < _layout.STREET.halfWidth and absf(dirAlong) > 0.9: T.ok(signf(dirAlong) == s.flow, "car %d against one-way %s" % [c.id, s.id])
			if f > 0:
				var p: Dictionary = frames[f - 1][c.id]
				if hyp(p.x - c.x, p.z - c.z) < 5:
					var dh := absf(atan2(sin(c.heading - p.heading), cos(c.heading - p.heading)))
					T.ok(dh < 0.6, "car %d heading jump %.2f" % [c.id, dh])

func test_player(T) -> void:
	var lane = null
	for l in _layout.lanes:
		if l.get("street") == "second" and l.get("dir") == 1 and l.get("curbSide"): lane = l; break
	if not T.ok(lane != null, "southbound curb lane of 2nd St"): return
	var player := {"x": float(lane.p0.x), "z": 40.0}
	var r := run(3, 120, func(_t, _s): return "ns-green", player)
	var frames: Array = r.frames
	for fr in frames:
		for c in fr:
			var k: Dictionary = TrafficLib.KINDS[c.kind]; var fx := sin(c.heading); var fz := cos(c.heading)
			var dx: float = player.x - c.x; var dz: float = player.z - c.z
			var along := dx * fx + dz * fz; var lat := dx * fz - dz * fx
			T.ok(not (absf(along) < k.L / 2 + 0.3 and absf(lat) < k.W / 2 + 0.3), "car %d drove into the player" % c.id)
	var waiting := 0
	for c in frames.back():
		if absf(c.x - player.x) < 1 and c.z < player.z and player.z - c.z < 8 and c.speed < 0.2: waiting += 1
	T.ok(waiting >= 1, "a car waits behind the player")

func test_player_short(T) -> void:
	var lane = null
	for l in _layout.lanes:
		if l.get("street") == "second" and l.get("dir") == 1 and l.get("curbSide"): lane = l; break
	if not T.ok(lane != null, "southbound curb lane of 2nd St"): return
	# 1. standing in the lane: the first car to reach the player stops 0.3–6 m short (front bumper to the player's body)
	var player := {"x": float(lane.p0.x), "z": 50.0}
	var r := run(5, 90, func(_t, _s): return "ns-green", player)
	var stopped = null; var hit := 0
	for fr in r.frames:
		for c in fr:
			var k: Dictionary = TrafficLib.KINDS[c.kind]; var fx := sin(c.heading); var fz := cos(c.heading)
			var dx: float = player.x - c.x; var dz: float = player.z - c.z
			var along := dx * fx + dz * fz; var lat := dx * fz - dz * fx
			if absf(along) < k.L / 2 + 0.32 and absf(lat) < k.W / 2 + 0.32: hit += 1
			if stopped == null and absf(lat) < 0.5 and along > 0 and along < 12 and c.speed < 0.05: stopped = along - k.L / 2 - 0.32
	T.ok(hit == 0, "no car reached the player (%d frames)" % hit)
	if not T.ok(stopped != null, "a car stopped behind the player"): return
	T.ok(stopped > 0.3 and stopped < 6, "stopped %.2f m short of the player" % stopped)
	# 2. stepping in beside the front half of a moving car (behind its bumper, where the look-ahead starts): it holds
	var far := {"x": 1e4, "z": 1e4}
	var tr = TrafficLib.createTraffic(_layout, RngLib.makeRng(5))
	var w := FakeWorld.new(_layout, func(_t, _s): return "ns-green", far)
	var held := -1; var x0 := 0.0; var z0 := 0.0
	for i in 90 * 60:
		w.tick(DT); tr.step(DT, w)
		var pick = null
		for c in tr.cars:
			if absf(c.x - lane.p0.x) < 0.3 and absf(c.z) < 40 and c.speed > 4: pick = c; break
		if pick == null: continue
		var k: Dictionary = TrafficLib.KINDS[pick.kind]; var fx := sin(pick.heading); var fz := cos(pick.heading); var side: float = k.W / 2 + 0.4
		far.x = pick.x + fx * k.L / 4 - fz * side; far.z = pick.z + fz * k.L / 4 + fx * side   # street side of the car
		held = pick.id
		tr.step(DT, w)
		x0 = tr.cars[held].x; z0 = tr.cars[held].z
		for j in 10 * 60: w.tick(DT); tr.step(DT, w)
		break
	if not T.ok(held >= 0, "found a moving car in the lane"): return
	var moved := hyp(tr.cars[held].x - x0, tr.cars[held].z - z0)
	T.ok(moved < 0.3, "car %d moved %.2f m with the player at its front wheel" % [held, moved])

func test_determinism(T) -> void:
	var a := run(42, 40, cycled); var b := run(42, 40, cycled)
	T.ok(JSON.stringify(a.frames) == JSON.stringify(b.frames), "same frames")
	T.ok(JSON.stringify(a.tr.parked) == JSON.stringify(b.tr.parked), "same parked")
	var c := run(43, 5, cycled)
	T.ok(JSON.stringify(a.frames[10]) != JSON.stringify(c.frames[10]), "another seed differs")

func test_parked(T) -> void:
	var tr = TrafficLib.createTraffic(_layout, RngLib.makeRng(2000 * 7 + 1).fork("traffic"))
	var parked: Array = tr.parked; var cars: Array = tr.cars
	T.ok(parked.size() >= 0.45 * _layout.parking.size(), "parked %d/%d" % [parked.size(), _layout.parking.size()])
	var kinds := {}
	for p in parked: kinds[p.kind] = true
	for k in ["sedan", "compact", "pickup", "van", "boxy"]: T.ok(kinds.has(k), "parked kind " + k)
	T.ok(cars.size() >= 24 and cars.size() <= 36, "pool size")
	for c in cars:
		for f in ["id", "x", "z", "heading", "speed", "kind", "color", "braking", "signalLeft", "signalRight", "lights"]: T.ok(c.has(f), "car field " + f)
	T.ok(cars.any(func(c): return c.kind == "cab"), "a yellow cab drives")
	T.ok(parked.filter(func(p): return p.color == TrafficLib.PALETTE.fadedRed).size() == 1, "one faded-red car")

func test_signals(T) -> void:
	var prev: Array = []; prev.resize(32)
	var n := {"ns": {"green": 0, "yellow": 0, "red": 0}, "ew": {"green": 0, "yellow": 0, "red": 0}}
	var st := {"committed": 0}
	var onFrame := func(tr, w):
		var dbg: Array = tr.debug()
		for i in dbg.size():
			var d: Dictionary = dbg[i]; var e = tr.net.edges[d.edge]; var p = prev[i]
			if d.committed >= 0: st.committed += 1
			if e.control == "signal" and p != null and p.edge == d.edge:
				var bar: float = e.barS + 0.2; var f0: float = p.s + d.hl; var f1: float = d.s + d.hl
				if f0 < bar and f1 >= bar:
					var sig = _layout.signals[e.sig]
					var now := signalPhase(w.state.t, sig.offset); var before := signalPhase(w.state.t - 0.5, sig.offset)
					var g: String = e.axis + "-green"; var y: String = e.axis + "-yellow"
					if now == g: n[e.axis].green += 1
					elif now == g or now == y or before == g or before == y: n[e.axis].yellow += 1
					else: n[e.axis].red += 1
			prev[i] = d
	run(21, 300, cycled, null, null, onFrame)
	print("      # signal bar crossings: %s, committed frames %d" % [JSON.stringify(n), st.committed])
	for ax in ["ns", "ew"]:
		T.ok(n[ax].red == 0, "%s: %d cars crossed a red stop bar" % [ax, n[ax].red])
		T.ok(n[ax].green >= 10, "%s: cars cross on green (%d)" % [ax, n[ax].green])
	T.ok(n.ns.yellow + n.ew.yellow >= 1, "some cars cross on yellow (committed)")
	T.ok(st.committed > 0, "the yellow-commit state is exercised")

func test_stops(T) -> void:
	var prev: Array = []; prev.resize(32)
	var cnt := {"stops": 0, "runs": 0}
	var onFrame := func(tr, _w):
		var dbg: Array = tr.debug()
		for i in dbg.size():
			var d: Dictionary = dbg[i]; var e = tr.net.edges[d.edge]; var p = prev[i]
			if e.control == "stop" and p != null and p.edge == d.edge:
				var bar: float = e.barS + 0.2; var f0: float = p.s + d.hl; var f1: float = d.s + d.hl
				if f0 < bar and f1 >= bar:
					if p.stopT >= tr.stopWait - 1e-9: cnt.stops += 1
					else: cnt.runs += 1
			prev[i] = d
	run(8, 300, cycled, null, null, onFrame)
	print("      # stop signs: %d stops, %d runs" % [cnt.stops, cnt.runs])
	T.ok(cnt.runs == 0, "%d cars ran a stop sign" % cnt.runs)
	T.ok(cnt.stops >= 3, "cars stop at the stub stop signs (%d)" % cnt.stops)

func test_peds(T) -> void:
	var peds: Array = []
	for l in _layout.lanes:
		if l.kind != "line": continue
		var st: Dictionary = _layout.streetById[l.street]
		var a := (-1.0 if peds.size() % 2 else 1.0) * 40.0
		peds.append({"x": float(l.p0.x), "z": a} if st.axis == "z" else {"x": a, "z": float(l.p0.z)})
	for l in _layout.lanes:
		if l.kind != "loop": continue
		var p: Dictionary = _layout.stadiumPoint(l.r, 0.1); peds.append({"x": p.x, "z": p.z})
	var cnt := {"hits": 0, "waiting": 0}
	var onFrame := func(tr, w):
		if w.state.t <= 1: return
		for c in tr.cars:
			var k: Dictionary = TrafficLib.KINDS[c.kind]; var fx := sin(c.heading); var fz := cos(c.heading)
			for p in peds:
				var dx: float = p.x - c.x; var dz: float = p.z - c.z
				var along := dx * fx + dz * fz; var lat := dx * fz - dz * fx
				if absf(along) < k.L / 2 + 0.3 and absf(lat) < k.W / 2 + 0.3: cnt.hits += 1
				if absf(lat) < 1 and along > 0 and along < k.L / 2 + 4 and c.speed < 0.2: cnt.waiting += 1
	run(4, 120, cycled, null, peds, onFrame)
	print("      # peds in lanes: %d peds, %d hits, %d car-frames waiting" % [peds.size(), cnt.hits, cnt.waiting])
	T.ok(cnt.hits == 0, "cars overlapped a pedestrian %d times" % cnt.hits)
	T.ok(cnt.waiting > 0, "cars wait for pedestrians in their lane")

func test_cost(T) -> void:
	var tr = TrafficLib.createTraffic(_layout, RngLib.makeRng(9))
	var w := FakeWorld.new(_layout, cycled)
	var peds: Array = []
	for i in 120: peds.append({"x": (i % 12) * 20.0 - 120.0, "z": floorf(i / 12.0) * 18.0 - 90.0})
	w.state.peds = peds
	for i in 600: w.tick(DT); tr.step(DT, w)
	var t0 := Time.get_ticks_usec(); var N := 1800
	for i in N: w.tick(DT); tr.step(DT, w)
	var ms := (Time.get_ticks_usec() - t0) / 1000.0 / N
	print("      # traffic step: %.3f ms for %d cars + 120 peds" % [ms, tr.cars.size()])
	T.ok(ms < 2.5, "traffic step %.3f ms (GDScript budget 2.5 ms; JS 1 ms)" % ms)

func test_leak(T) -> void:
	var counts: Array = []
	for i in 7:
		var w = T.makeWorld({"seed": 2000})
		for k in 30: w.step(DT, {})
		w = null   # last reference: World frees here (PREDELETE → traffic.dispose)
		counts.append(int(Performance.get_monitor(Performance.OBJECT_COUNT)))
	print("      # object count after each world freed: %s" % [counts])
	# the first cycle may load scripts / caches; after it the count must not climb
	T.ok(counts[6] - counts[1] <= 20, "object count climbs over reloads: %s" % [counts])

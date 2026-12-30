## Godot port of ../southpark/test/sim.test.mjs plus the RNG / layout parity tests against the JS build.
##   godot --headless --path southpark-godot -s res://test/run_tests.gd [-- --only=substring]
## Prints PASS/FAIL per test and a summary; exits with code 1 if any test fails.
##
## HOOKS for the traffic and pedestrian builders: put your tests in res://test/traffic_tests.gd and
## res://test/peds_tests.gd (extends RefCounted, no class_name) with
##     func register(T) -> void:
##         T.add("traffic: cars stop at red", func(T): ... T.ok(cond, "message") ...)
## T (this runner) gives: add(name, fn), ok(cond, msg) -> bool, near(a, b, eps, msg) -> bool,
## makeWorld(opts) -> sim/world.gd instance, FIXED_DT, and the preloaded RngLib / LayoutLib / WorldLib.
## A test fails if any ok() inside it fails. Files that do not exist yet are skipped.
extends SceneTree

const RngLib = preload("res://sim/rng.gd")
const LayoutLib = preload("res://sim/layout.gd")
const WorldLib = preload("res://sim/world.gd")
const FIXED_DT := 1.0 / 60.0
const HOOKS := ["res://test/traffic_tests.gd", "res://test/peds_tests.gd"]

var tests: Array = []        # [name, Callable]
var _fails: Array = []       # failure messages of the running test
var ref: Dictionary          # the JS dump (test/layout_2000.json)

var _hooks: Array = []
func add(name: String, fn: Callable) -> void:
	tests.append([name, fn])

func ok(cond: bool, msg: String = "") -> bool:
	if not cond: _fails.append(msg)
	return cond

func near(a: float, b: float, eps: float, msg: String = "") -> bool:
	return ok(absf(a - b) <= eps, "%s (%s vs %s)" % [msg, a, b])

func makeWorld(opts: Dictionary = {}):
	return WorldLib.new(opts)

func _init() -> void:
	var only := ""
	for a in OS.get_cmdline_user_args():
		if a.begins_with("--only="): only = a.trim_prefix("--only=")
	ref = JSON.parse_string(FileAccess.get_file_as_string("res://test/layout_2000.json"))
	_register_core()
	for h in HOOKS:
		if ResourceLoader.exists(h):
			var hook = load(h).new(); _hooks.append(hook); hook.register(self)  # keep hooks alive: their bound tests run later
		else: print("(skip hook %s: not written yet)" % h)
	var failed := 0; var ran := 0
	for t in tests:
		if only != "" and not String(t[0]).contains(only): continue
		_fails = []
		var t0 := Time.get_ticks_msec()
		t[1].call(self)
		ran += 1
		var ms := Time.get_ticks_msec() - t0
		if _fails.is_empty(): print("PASS  %s  (%d ms)" % [t[0], ms])
		else:
			failed += 1
			print("FAIL  %s  (%d ms)" % [t[0], ms])
			for i in mini(_fails.size(), 12): print("      - ", _fails[i])
			if _fails.size() > 12: print("      … %d more" % (_fails.size() - 12))
	print("%d/%d passed" % [ran - failed, ran])
	quit(1 if failed > 0 else 0)

# ======================================================================================================
# parity helpers
# ======================================================================================================
## Deep compare a JSON value (from JS) with a GDScript value: same keys both ways, numbers within eps.
func _cmp(js, gd, path: String, eps: float, out: Array) -> void:
	if out.size() > 40: return
	if js == null:
		if gd != null: out.append("%s: JS null, GD %s" % [path, gd])
		return
	if js is Dictionary:
		if not gd is Dictionary: out.append("%s: GD not a Dictionary (%s)" % [path, type_string(typeof(gd))]); return
		for k in js:
			if not gd.has(k): out.append("%s.%s missing in GD" % [path, k]); continue
			_cmp(js[k], gd[k], path + "." + k, eps, out)
		for k in gd:
			if not js.has(k): out.append("%s.%s extra in GD" % [path, k])
	elif js is Array:
		if not gd is Array: out.append("%s: GD not an Array" % path); return
		if js.size() != gd.size(): out.append("%s: length JS %d GD %d" % [path, js.size(), gd.size()]); return
		for i in js.size(): _cmp(js[i], gd[i], "%s[%d]" % [path, i], eps, out)
	elif js is bool:
		if not gd is bool or gd != js: out.append("%s: JS %s GD %s" % [path, js, gd])
	elif js is float or js is int:
		if not (gd is float or gd is int): out.append("%s: GD not a number (%s)" % [path, gd])
		elif absf(float(js) - float(gd)) > eps: out.append("%s: JS %.12f GD %.12f" % [path, js, gd])
	else:
		if not gd is String or String(gd) != String(js): out.append("%s: JS %s GD %s" % [path, js, gd])

func _parity(js, gd, path: String) -> void:
	var out: Array = []
	_cmp(js, gd, path, 1e-6, out)
	for m in out: ok(false, m)

# ======================================================================================================
# core tests (rng, layout, world)
# ======================================================================================================
func _register_core() -> void:
	add("rng: first 20 numbers bit-identical to JS (makeRng(2000), fork('peds'), world traffic fork, string seed)", test_rng)
	add("layout parity: seed 2000 matches the JS dump (lots, furniture, parking, curbs, signals, spawn, park, lanes) to 1e-6", test_layout_parity)
	add("layout parity: surfaceAt / groundHeight / stadiumDist / stadiumPoint / stadiumLength match JS", test_layout_functions)
	add("layout: same seed gives the same layout; another seed differs", test_layout_deterministic)
	add("deterministic for same seed and inputs", test_world_deterministic)
	add("player stays out of buildings", test_player_out_of_buildings)
	add("clock advances", test_clock)
	add("player walks and is blocked by a building wall", test_wall)
	add("player walking diagonally into a facade (W+A, W+D, run) never ends up inside it", test_wall_diagonal)
	add("sim code never uses nodes, rendering, the wall clock or unseeded random", test_sim_purity)
	add("signalPhase matches JS (SIGNAL_CYCLE, offsets)", test_signal_phase)
	add("world: state shape, raycast hits walls / ground and ignores the player, place_player clamps", test_world_api)
	add("world: moving-car colliders follow the cars (rays hit them; the player cannot walk into a stopped car)", test_car_colliders)

func test_rng(T) -> void:
	var cases := {"makeRng2000": RngLib.makeRng(2000), "forkPeds": RngLib.makeRng(2000).fork("peds"),
		"worldTraffic": RngLib.makeRng(2000 * 7 + 1).fork("traffic"), "stringSeed": RngLib.makeRng("south park")}
	for k in cases:
		var r = cases[k]
		for i in 20:
			var u: int = floori(r.next() * 4294967296.0)   # exact: next() is u32 / 2^32
			T.ok(u == int(T.ref.rng[k][i]), "%s[%d]: JS %d GD %d" % [k, i, int(T.ref.rng[k][i]), u])
	var r = RngLib.makeRng(2000)
	var h: Dictionary = T.ref.rng.helpers
	T.near(r.range(-3, 7), h.range, 1e-12, "range"); T.ok(r.int(2, 9) == int(h.int), "int")
	T.ok(r.pick(["a", "b", "c", "d"]) == h.pick, "pick"); T.ok(r.chance(0.5) == h.chance, "chance")
	T.ok(r.weighted({"x": 1, "y": 2, "z": 0.5}) == h.weighted, "weighted")
	T.ok(RngLib.hashString("traffic") == int(h.hash), "hashString")

func test_layout_parity(T) -> void:
	var L = LayoutLib.createLayout(2000)
	for k in ["lots", "furniture", "parking", "curbs", "signals", "spawn", "park", "lanes"]:
		T._parity(T.ref[k], L.get(k), k)
	var c: Dictionary = T.ref.consts
	var gd := {"H": L.H, "STREET": L.STREET, "SP": L.SP, "BLOCK": L.BLOCK, "MARKINGS": L.MARKINGS, "streets": L.streets,
		"STREET_EXTENT": L.STREET_EXTENT, "SIGNAL_CYCLE": L.SIGNAL_CYCLE, "seed": L.seed}
	for k in gd: T._parity(c[k], gd[k], "consts." + k)
	# instance access to constants, as view code uses it (layout.STREET.halfWidth)
	T.ok(L.STREET.propertyOffset == 12.6 and L.SP.outerCurb == 27.5 and L.BLOCK.x == 112.4, "constants via the instance")

func test_layout_functions(T) -> void:
	var L = LayoutLib.createLayout(2000)
	var out: Array = []
	for p in T.ref.probes:
		var s: String = L.surfaceAt(p.x, p.z)
		if s != p.surface: out.append("surfaceAt(%.2f, %.2f): JS %s GD %s" % [p.x, p.z, p.surface, s])
		if absf(L.groundHeight(p.x, p.z) - p.ground) > 1e-9: out.append("groundHeight(%.2f, %.2f)" % [p.x, p.z])
		if absf(L.stadiumDist(p.x, p.z) - p.dist) > 1e-6: out.append("stadiumDist(%.2f, %.2f)" % [p.x, p.z])
	for q in T.ref.stadium:
		_cmp(q.p, L.stadiumPoint(q.r, q.t), "stadiumPoint(%s, %s)" % [q.r, q.t], 1e-6, out)
		if absf(L.stadiumLength(q.r) - q.len) > 1e-6: out.append("stadiumLength(%s)" % q.r)
	for m in out: T.ok(false, m)
	T.ok(T.ref.probes.size() > 1000, "probe count")

func test_layout_deterministic(T) -> void:
	var a = LayoutLib.createLayout(2000); var b = LayoutLib.createLayout(2000); var c = LayoutLib.createLayout(2001)
	T.ok(JSON.stringify(a.lots) == JSON.stringify(b.lots) and JSON.stringify(a.parking) == JSON.stringify(b.parking), "same seed")
	T.ok(JSON.stringify(a.lots) != JSON.stringify(c.lots), "different seed")

func _run(seed_: int, steps: int) -> Dictionary:
	var w = makeWorld({"seed": seed_})
	for i in steps: w.step(FIXED_DT, {"moveX": sin(i / 200.0), "moveZ": cos(i / 300.0), "run": i % 500 < 200})
	return w.state

func test_world_deterministic(T) -> void:
	var a := JSON.stringify(_run(2000, 1200)); var b := JSON.stringify(_run(2000, 1200))
	T.ok(a == b, "same seed and inputs give the same state")

func test_player_out_of_buildings(T) -> void:
	var w = makeWorld()
	for i in 3000: w.step(FIXED_DT, {"moveX": 0.0, "moveZ": -1.0, "run": true})
	var p: Dictionary = w.state.player
	for l in w.layout.lots:
		if l.arch != "parking":
			T.ok(not (p.x > l.x0 + 0.01 and p.x < l.x1 - 0.01 and p.z > l.z0 + 0.01 and p.z < l.z1 - 0.01), "inside lot " + l.id)

func test_clock(T) -> void:
	var w = makeWorld()
	var m0: float = w.state.time.minutes
	for i in 120: w.step(FIXED_DT, {})
	T.near(w.state.time.minutes - m0, 1.0, 1e-6, "one game minute in 2 s")

func test_wall(T) -> void:
	var w = makeWorld()
	var p: Dictionary = w.state.player; var z0: float = p.z
	for i in 600: w.step(FIXED_DT, {"moveX": 0.0, "moveZ": -1.0})   # walk north into the lots
	T.ok(p.z < z0 - 0.5, "moved (%s -> %s)" % [z0, p.z])
	var front := -INF
	for l in w.layout.lots:
		if not l.context and l.arch != "parking" and l.x0 < p.x and l.x1 > p.x and l.z1 < 0 and l.z1 > -40: front = maxf(front, l.z1)
	T.ok(front > -INF and p.z >= front + 0.2, "stopped at the wall (%s vs %s)" % [p.z, front])

func test_sim_purity(T) -> void:
	var re := RegEx.create_from_string("\\b(randf|randi|randomize|RandomNumberGenerator|Time\\.|OS\\.|Node3?D?\\b|RenderingServer|get_tree)")
	var dir := DirAccess.open("res://sim")
	for f in dir.get_files():
		if not f.ends_with(".gd"): continue
		var src := FileAccess.get_file_as_string("res://sim/" + f)
		var lines := src.split("\n")
		for i in lines.size():
			var code := lines[i].split("#")[0]
			if code.strip_edges().begins_with("##"): continue
			var m := re.search(code)
			T.ok(m == null, "%s:%d uses %s" % [f, i + 1, m.get_string() if m else ""])

func test_signal_phase(T) -> void:
	for e in T.ref.signalPhases:
		var r: Dictionary = WorldLib.signalPhase(e.t, e.offset)
		T.ok(r.phase == e.phase and absf(r.remaining - e.remaining) < 1e-6, "signalPhase(%s, %s): JS %s %s GD %s %s" % [e.t, e.offset, e.phase, e.remaining, r.phase, r.remaining])
	T._parity(T.ref.consts.SIGNAL_CYCLE, WorldLib.SIGNAL_CYCLE, "SIGNAL_CYCLE")

func test_world_api(T) -> void:
	var w = makeWorld({"seed": 2000, "startMinutes": 600})
	var st: Dictionary = w.state
	for k in ["t", "time", "timeScale", "player", "cars", "parked", "signals", "peds"]: T.ok(st.has(k), "state." + k)
	for k in ["day", "month", "year", "minutes", "weekday"]: T.ok(st.time.has(k), "state.time." + k)
	for k in ["x", "z", "y", "heading", "speed", "moving", "running", "radius"]: T.ok(st.player.has(k), "state.player." + k)
	T.ok(st.time.weekday == "Fri" and st.time.minutes == 600.0 and st.timeScale == 30.0, "Fri 10:00, timeScale 30")
	T.ok(st.signals.size() == 4 and st.signals[0].has("phase") and st.signals[0].has("remaining"), "signals")
	w.step(FIXED_DT, {})
	T.ok(st.signals[0].phase == WorldLib.signalPhase(FIXED_DT, w.layout.signals[0].offset).phase, "signals stepped")
	var p: Dictionary = st.player
	T.ok(absf(p.z + 29.0) < 1e-6 and p.y == 0.15, "spawn on the outer park sidewalk (%s, %s)" % [p.z, p.y])
	# a lot wall north of the spawn: the north park-facing lot front is at z = −30.5
	# (rays at 3 m, above any car; the player capsule stands in the first ray's path and must be ignored)
	var d: float = w.raycast(Vector3(p.x, 1.0, p.z + 0.1), Vector3(0, 0.5, -0.25).normalized(), 10.0)
	T.ok(d > 0.0, "ray from inside the player capsule sees past it")
	T.near(w.raycast(Vector3(p.x, 3.0, p.z), Vector3(0, 0, -1), 10.0), 1.5, 1e-3, "ray hits the lot front")
	T.near(w.raycast(Vector3(0, 3.0, 0), Vector3(0, -1, 0), 5.0), 3.0, 1e-3, "ray down hits the ground")
	T.ok(w.raycast(Vector3(0, 60, 0), Vector3(0, 1, 0), 10.0) == -1.0, "no hit is −1")
	w.place_player(1000, -1000, 0.5)
	T.ok(p.x == w.BOUND.x and p.z == -w.BOUND.z and p.heading == 0.5, "place_player clamps to the far property lines")
	w.place_player(0, 0, null)
	T.ok(p.y == 0.2 and p.heading == 0.5, "lawn height, heading kept")

func test_car_colliders(T) -> void:
	# The car bodies once stayed where the cars started (a kinematic body in a never-stepped space keeps its first
	# transform), so the player walked through cars and cars drove through the player.
	var w = makeWorld({"seed": 2000})
	for i in 600: w.step(FIXED_DT, {})
	var hits := 0
	for c in w.state.cars:
		var d: float = w.raycast(Vector3(c.x, 5.0, c.z), Vector3(0, -1, 0), 10.0)
		if d >= 0.0 and d < 4.5: hits += 1   # car roofs are 1.4–2.1 m high; the road is at 0
	T.ok(hits == w.state.cars.size(), "rays from above hit %d/%d moving cars" % [hits, w.state.cars.size()])
	var c = null
	for cc in w.state.cars:
		if cc.speed < 0.05 and absf(cc.x) < 130 and absf(cc.z) < 90: c = cc; break
	if not T.ok(c != null, "a stopped car"): return
	var fx := sin(c.heading); var fz := cos(c.heading)
	var k: Dictionary = w.KINDS.get(c.kind, w.DEFAULT_KIND)
	w.place_player(c.x + fz * (k.W / 2 + 1.5), c.z - fx * (k.W / 2 + 1.5), 0.0)
	var p: Dictionary = w.state.player
	var minLat := 1e9
	for i in 180:
		w.step(FIXED_DT, {"moveX": -fz, "moveZ": fx})
		var dx: float = p.x - c.x; var dz: float = p.z - c.z
		if absf(dx * fx + dz * fz) < k.L / 2: minLat = minf(minLat, absf(dx * fz - dz * fx))
	T.ok(minLat > k.W / 2 + 0.25, "player walking into a stopped car's side stops at its side (%.2f m from its axis, half width %.2f)" % [minLat, k.W / 2])

func test_wall_diagonal(T) -> void:
	# Judge C: sliding along a facade at 45° pushed the capsule ~0.1 m into it (z −30.29). Facade at −30.5,
	# capsule radius 0.32 (+0.02 offset): the player must stay at z ≥ −30.20 the whole time.
	for inp in [{"moveX": -0.7071, "moveZ": -0.7071}, {"moveX": 0.7071, "moveZ": -0.7071}, {"moveX": -0.7071, "moveZ": -0.7071, "run": true}]:
		var w = makeWorld()
		var mn := INF
		for i in 600:
			w.step(FIXED_DT, inp); mn = minf(mn, w.state.player.z)
		T.ok(mn >= -30.20, "%s: z reached %.3f" % [inp, mn])
		T.ok(w.state.player.z < -30.0, "%s: reached the facade (%.3f)" % [inp, w.state.player.z])

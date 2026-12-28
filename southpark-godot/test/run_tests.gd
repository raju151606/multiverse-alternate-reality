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
		if ResourceLoader.exists(h): load(h).new().register(self)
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

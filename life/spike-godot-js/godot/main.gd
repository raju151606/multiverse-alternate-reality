extends Control
# Runs the same JS core (core.bundle.js) on whatever host this build has:
#   web     -> the browser's own JS engine through JavaScriptBridge
#   desktop -> QuickJS-ng through the QuickJSHost GDExtension
# and compares the result with the reference computed in Node / Chromium.

const EXPECTED_HASH := "bd8dc2d8"
const EXPECTED_EVENTS := 4974
const RUNS := 3
var lines := PackedStringArray()

func say(s: String) -> void:
	lines.append(s)
	print(s)
	$Label.text = "\n".join(lines)

func rss_kb() -> int:
	if OS.get_name() != "Linux": return -1
	var f := FileAccess.open("/proc/self/status", FileAccess.READ)
	if f == null: return -1
	while not f.eof_reached():  # /proc files report length 0, so read line by line
		var l := f.get_line()
		if l.begins_with("VmRSS:"): return l.split(":")[1].strip_edges().split(" ")[0].to_int()
	return -1

func _ready() -> void:
	await get_tree().process_frame
	var os_name := OS.get_name()
	say("JS core spike | Godot %s | OS %s | arch %s" % [Engine.get_version_info().string, os_name, Engine.get_architecture_name()])
	var bundle := FileAccess.get_file_as_string("res://core.bundle.js")
	if bundle.is_empty():
		say("FAIL: res://core.bundle.js missing from export"); _finish(false); return
	var results := []
	var times := []
	var mem := ""
	var engine := ""
	if OS.has_feature("web"):
		engine = "browser JS via JavaScriptBridge"
		var heap0 = JavaScriptBridge.eval("(performance.memory ? performance.memory.usedJSHeapSize : -1)", true)
		JavaScriptBridge.eval(bundle, true)
		for i in RUNS:
			var t0 := Time.get_ticks_usec()
			results.append(str(JavaScriptBridge.eval("SpikeCore.runTest(42, 10000)", true)))
			times.append((Time.get_ticks_usec() - t0) / 1000.0)
		JavaScriptBridge.eval("var __s = SpikeCore.createState(42); for (var i = 0; i < 10000; i++) SpikeCore.step(__s); 0", true)
		var heap1 = JavaScriptBridge.eval("(performance.memory ? performance.memory.usedJSHeapSize : -1)", true)
		JavaScriptBridge.eval("__s = null; 0", true)
		mem = "JS heap before bundle %s B, with 10k-step state alive %s B (Chromium-only counter, GC-noisy)" % [str(heap0), str(heap1)]
	elif ClassDB.class_exists("QuickJSHost"):
		var r0 := rss_kb()
		var host = ClassDB.instantiate("QuickJSHost")
		engine = host.engine_version() + " via GDExtension"
		var ev = host.eval(bundle, "core.bundle.js")
		if str(ev).begins_with("ERROR"):
			say("FAIL loading bundle: " + str(ev)); _finish(false); return
		for i in RUNS:
			var t0 := Time.get_ticks_usec()
			results.append(host.eval("SpikeCore.runTest(42, 10000)", "run.js"))
			times.append((Time.get_ticks_usec() - t0) / 1000.0)
		var r1 := rss_kb()
		var idle: Dictionary = host.memory_usage()
		# Peak: keep a finished 10k-step state alive and measure the JS heap with it.
		host.eval("var __s = SpikeCore.createState(42); for (var i = 0; i < 10000; i++) SpikeCore.step(__s); 0", "peak.js")
		var peak: Dictionary = host.memory_usage()
		host.eval("__s = null; 0", "free.js")
		mem = "QuickJS heap idle %d KB, with 10k-step state alive %d KB; process RSS +%s KB (engine+bundle+%d runs)" % [idle.malloc_size / 1024, peak.malloc_size / 1024, str(r1 - r0) if r0 >= 0 else "n/a", RUNS]
	else:
		say("FAIL: no JS engine available (QuickJSHost GDExtension did not load)"); _finish(false); return
	say("engine: " + engine)
	var ok := true
	for i in results.size():
		var d = JSON.parse_string(results[i])
		var good: bool = d != null and d.hash == EXPECTED_HASH and int(d.events) == EXPECTED_EVENTS
		ok = ok and good
		say("run %d: %s  %.1f ms  %s" % [i + 1, results[i], times[i], "MATCH" if good else "MISMATCH"])
	say("memory: " + mem)
	# GDScript port of the same core, for comparison (alternative ii).
	var port = load("res://core_port.gd").new()
	var tg := Time.get_ticks_usec()
	var g: Dictionary = port.run_test(42, 10000)
	var gms := (Time.get_ticks_usec() - tg) / 1000.0
	var gok: bool = g.hash == EXPECTED_HASH and g.events == EXPECTED_EVENTS
	say("GDScript port: hash %s events %d  %.1f ms  %s" % [g.hash, g.events, gms, "MATCH" if gok else "MISMATCH"])
	say("RESULT: %s (expected hash %s, %d events)" % ["PASS" if ok else "FAIL", EXPECTED_HASH, EXPECTED_EVENTS])
	_finish(ok)

func _result_dir() -> String:
	var exe := OS.get_executable_path().get_base_dir()
	var i := exe.find(".app/Contents/MacOS")
	if i >= 0: exe = exe.substr(0, i).get_base_dir()  # folder that contains the .app
	return exe

func _finish(ok: bool) -> void:
	var text := "\n".join(lines) + "\n"
	if not OS.has_feature("web"):
		var path := _result_dir().path_join("spike-result.txt")
		var f := FileAccess.open(path, FileAccess.WRITE)
		if f == null:
			path = OS.get_user_data_dir().path_join("spike-result.txt")
			f = FileAccess.open(path, FileAccess.WRITE)
		if f:
			f.store_string(text); f.close()
			say("result written to: " + path)
		else:
			say("could not write result file")
	if DisplayServer.get_name() == "headless" or OS.get_cmdline_user_args().has("--quit"):
		get_tree().quit(0 if ok else 1)

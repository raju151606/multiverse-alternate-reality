## Coordinator-owned entry point (Godot port of ../southpark/src/view/main.mjs): loop, input → sim, camera, HUD,
## screenshot mode and stats. View parts never write to the sim; they get read-only state in update().
##
## Command line (after `--`): --q=low|medium|high  --t=HH:MM  --seed=N  --cam=<name>  --pause  --off=a,b
##   --shot --out=/abs/dir [--name=file] [--seq=N --every=ms] [--frames=N]   (save PNG + stats JSON, then quit)
##   --autoplay  (the fixed play script tools/memory.mjs also uses for the browser build)  --memlog=SECS (print MEM json each second, quit after SECS)
extends Node3D

const FIXED_DT := 1.0 / 60.0
const PARTS := ["roads", "buildings", "cars", "people", "finishing"]

var args := {}
var quality := "high"
var off := {}
var world                      # sim/world.gd instance (RefCounted)
var tex                        # view/textures.gd library (or null)
var modules: Array = []
var camera: Camera3D
var fixed_cam := ""
var paused := false
var input := {"moveX": 0.0, "moveZ": 0.0, "run": false, "fastTime": false}
var acc := 0.0
var frames := 0
var stats := {}
var cam := {"yaw": 0.0, "pitch": 0.28, "dist": 5.2, "pos": Vector3.ZERO, "init": false}
var cam_dist := 5.2
var dragging := false
var in_f := 0.0
var in_s := 0.0
var cam_boxes: Array = []      # buildings' camera-only AABBs
var hud: CanvasLayer
var hud_clock: Label
var hud_help: Control
var hud_toast: Label
var toast_t := 0.0
var help_t := -1.0
var help_moved := false
var shot := {}
const PLAN := [["W", 6], ["D", 3], ["RW", 6], ["A", 3], ["W", 6], ["S", 4], ["T", 0], ["W", 6]]  # same as tools/memory.mjs
var autoplay_t := -1.0
var memlog_t := 0.0
var memlog_secs := 0.0
var web_stats_ms := 0
static var resume = null       # survives the scene reload on Q (keeps place and clock)

func _ready() -> void:
	for a in OS.get_cmdline_user_args():
		var kv: PackedStringArray = a.trim_prefix("--").split("=", true, 1)
		args[kv[0]] = kv[1] if kv.size() > 1 else "1"
	if OS.has_feature("web"):  # web export: the same flags come from the page URL (?q=low&cam=park...)
		var qs = JavaScriptBridge.eval("location.search", true)
		for pair in String(qs if qs != null else "").trim_prefix("?").split("&", false):
			var kv: PackedStringArray = pair.split("=", true, 1)
			args[kv[0].uri_decode()] = kv[1].uri_decode() if kv.size() > 1 else "1"
	quality = args.get("q", _saved_quality())
	fixed_cam = args.get("cam", "")
	paused = args.has("pause")
	for k in String(args.get("off", "")).split(",", false): off[k] = true
	if args.has("shot"):
		shot = {"out": args.get("out", ProjectSettings.globalize_path("res://shots")), "name": args.get("name", fixed_cam if fixed_cam != "" else "player"),
			"seq": int(args.get("seq", "0")), "every": float(args.get("every", "500")) / 1000.0, "frames": int(args.get("frames", "8")), "taken": 0, "next": 0.0}
		DirAccess.make_dir_recursive_absolute(shot.out)
	var start_minutes = null
	if args.has("t"):
		var hm: PackedStringArray = String(args.t).split(":")
		start_minutes = int(hm[0]) * 60 + (int(hm[1]) if hm.size() > 1 else 0)
	var r = resume if not args.has("shot") else null
	resume = null
	if start_minutes == null and r != null: start_minutes = r.min

	var World = load("res://sim/world.gd")
	world = World.new({"seed": int(args.get("seed", "2000")), "startMinutes": start_minutes})
	if r != null: world.place_player(r.x, r.z, r.h)

	camera = Camera3D.new(); camera.fov = 60; camera.near = 0.1; camera.far = 2000
	add_child(camera)
	cam.yaw = (r.yaw if r != null else world.state.player.heading + PI)

	var ctx := {"quality": quality, "off": off, "layout": world.layout, "camera": camera, "root": self, "main": self}
	var t0 := Time.get_ticks_msec()
	if ResourceLoader.exists("res://view/textures.gd") and not off.has("textures"):
		tex = load("res://view/textures.gd").new()
		tex.build(ctx)
	ctx["tex"] = tex
	var build_times := {"textures": Time.get_ticks_msec() - t0}
	for part in PARTS:
		var path := "res://view/%s.gd" % part
		if not ResourceLoader.exists(path) or off.has(part): continue  # --off=buildings etc. skips a whole part (memory per part)
		t0 = Time.get_ticks_msec()
		var m: Node = load(path).new()
		m.name = part
		add_child(m)
		if m.has_method("build"): m.build(ctx)
		modules.append(m)
		build_times[part] = Time.get_ticks_msec() - t0
	stats["build_ms"] = build_times
	var b = get_node_or_null("buildings")
	if b != null and b.has_meta("cam_boxes"): cam_boxes = b.get_meta("cam_boxes")
	_make_hud(r != null)
	if r != null: _toast("QUALITY: " + quality.to_upper())

func _saved_quality() -> String:
	var f := FileAccess.open("user://quality.txt", FileAccess.READ)
	return f.get_as_text().strip_edges() if f else "high"

# ---------------------------------------------------------------- input
func _unhandled_input(e: InputEvent) -> void:
	if e is InputEventKey and e.pressed and not e.echo:
		match e.physical_keycode:
			KEY_T:
				input.fastTime = not input.fastTime
				_toast("FAST TIME ×20" if input.fastTime else "NORMAL TIME")
			KEY_Q:
				var tiers := ["low", "medium", "high"]
				var next: String = tiers[(tiers.find(quality) + 1) % 3]
				var f := FileAccess.open("user://quality.txt", FileAccess.WRITE); f.store_string(next); f.close()
				var p = world.state.player
				resume = {"x": p.x, "z": p.z, "h": p.heading, "min": world.state.time.minutes, "yaw": cam.yaw}
				get_tree().reload_current_scene()
			KEY_H: hud.visible = not hud.visible
			KEY_F1: hud_help.visible = not hud_help.visible
	elif e is InputEventMouseButton:
		if e.button_index == MOUSE_BUTTON_LEFT: dragging = e.pressed
		elif e.pressed and e.button_index == MOUSE_BUTTON_WHEEL_UP: cam.dist = clampf(cam.dist * 0.9, 2.5, 14.0)
		elif e.pressed and e.button_index == MOUSE_BUTTON_WHEEL_DOWN: cam.dist = clampf(cam.dist * 1.1, 2.5, 14.0)
	elif e is InputEventMouseMotion and dragging:
		cam.yaw -= e.relative.x * 0.005
		cam.pitch += e.relative.y * 0.004

func _read_input() -> void:
	var f := 0.0; var s := 0.0
	if autoplay_t >= 0.0:
		var cum := 0.0; var key := ""
		for step in PLAN:
			if step[1] == 0:  # a key press (T) at this point of the timeline
				if autoplay_t >= cum and not input.get("_tdone", false): input.fastTime = true; input["_tdone"] = true
				continue
			if autoplay_t < cum + step[1]: key = step[0]; break
			cum += step[1]
		f = 1.0 if key in ["W", "RW"] else (-1.0 if key == "S" else 0.0)
		s = 1.0 if key == "D" else (-1.0 if key == "A" else 0.0)
		var fx0 := -sin(cam.yaw); var fz0 := -cos(cam.yaw)
		input.moveX = fx0 * f - fz0 * s; input.moveZ = fz0 * f + fx0 * s
		input.run = key == "RW"; in_f = f; in_s = s
		return
	if Input.is_physical_key_pressed(KEY_W) or Input.is_physical_key_pressed(KEY_UP): f += 1
	if Input.is_physical_key_pressed(KEY_S) or Input.is_physical_key_pressed(KEY_DOWN): f -= 1
	if Input.is_physical_key_pressed(KEY_D) or Input.is_physical_key_pressed(KEY_RIGHT): s += 1
	if Input.is_physical_key_pressed(KEY_A) or Input.is_physical_key_pressed(KEY_LEFT): s -= 1
	# camera-relative → world. Camera looks along (−sin yaw, −cos yaw).
	var fx := -sin(cam.yaw); var fz := -cos(cam.yaw)
	var rx := -fz; var rz := fx
	input.moveX = fx * f + rx * s; input.moveZ = fz * f + rz * s
	input.run = Input.is_physical_key_pressed(KEY_SHIFT)
	in_f = f; in_s = s

# ---------------------------------------------------------------- camera (same rules as main.mjs)
func _update_camera(dt: float) -> void:
	if fixed_cam != "" and Cams.CAMS.has(fixed_cam):
		var c: Dictionary = Cams.CAMS[fixed_cam]
		camera.fov = c.fov
		camera.look_at_from_position(c.pos, c.target, Vector3.UP)
		return
	cam.pitch = clampf(cam.pitch, -0.15, 1.2)
	var p = world.state.player
	# only forward motion swings the camera behind the player (S/A/D would otherwise spin the player)
	var fwd := 1.0 if in_f > 0 and absf(in_s) < 0.01 else 0.0  # swing only on pure forward: W+A/W+D strafes along walls instead of circling (Judge C)
	if p.moving and fwd > 0 and not dragging:
		var d := wrapf(p.heading + PI - cam.yaw, -PI, PI)
		cam.yaw += d * minf(1.0, dt * 1.2 * fwd * fwd)
	var target := Vector3(p.x, p.y + 1.55, p.z)
	if not cam.init: cam.pos = target; cam.init = true
	cam.pos = cam.pos.lerp(target, minf(1.0, dt * 10.0))
	var dir := Vector3(sin(cam.yaw) * cos(cam.pitch), sin(cam.pitch), cos(cam.yaw) * cos(cam.pitch))
	var dist: float = cam.dist
	for side in [0.0, 0.35, -0.35]:
		var o: Vector3 = cam.pos + Vector3(cos(cam.yaw), 0, -sin(cam.yaw)) * side
		for hit in [world.raycast(o, dir, cam.dist + 0.3), _ray_boxes(o, dir, cam.dist + 0.3)]:
			if hit >= 0.0: dist = minf(dist, maxf(1.2, hit - 0.3))
	cam_dist += (dist - cam_dist) * minf(1.0, dt * (20.0 if dist < cam_dist else 3.0))
	var lift := maxf(0.0, (cam.dist - cam_dist) / cam.dist) * 0.45
	var pos: Vector3 = cam.pos + dir * cam_dist
	pos.y = maxf(world.layout.groundHeight(cam.pos.x, cam.pos.z) + 0.4, pos.y + lift)
	camera.fov = 60
	camera.look_at_from_position(pos, cam.pos + Vector3(0, 0.1, 0), Vector3.UP)

func _ray_boxes(o: Vector3, d: Vector3, max_t: float) -> float:
	var best := -1.0
	for b in cam_boxes:  # b: AABB
		var t0 := 0.0; var t1 := max_t; var ok := true
		for i in 3:
			var lo: float = b.position[i]; var hi: float = b.end[i]
			if absf(d[i]) < 1e-6:
				if o[i] < lo or o[i] > hi: ok = false; break
				continue
			var a := (lo - o[i]) / d[i]; var c := (hi - o[i]) / d[i]
			if a > c: var tmp := a; a = c; c = tmp
			t0 = maxf(t0, a); t1 = minf(t1, c)
			if t0 > t1: ok = false; break
		if ok and t0 > 0 and (best < 0 or t0 < best): best = t0
	return best

# ---------------------------------------------------------------- loop
func _process(delta: float) -> void:
	var dt := clampf(delta, 0.0, 0.1)
	if not paused:
		_read_input()
		acc += dt
		var steps := 0
		while acc >= FIXED_DT and steps < 6:
			world.step(FIXED_DT, input); acc -= FIXED_DT; steps += 1
		if steps == 6: acc = 0.0
	_update_camera(dt)
	for m in modules:
		if m.has_method("update"): m.update(world.state, dt, camera)
	_update_hud(dt)
	frames += 1
	_collect_stats()
	if not shot.is_empty(): _shot_step(dt)
	if frames == 8:
		print("READY")
		if OS.has_feature("web"): JavaScriptBridge.eval("window.__godotReady = true", true)
		if args.has("autoplay"): autoplay_t = 0.0
		if args.has("memlog"): memlog_secs = float(args.memlog)
	if autoplay_t >= 0.0: autoplay_t += dt
	if memlog_secs > 0.0:
		memlog_t += dt
		if memlog_t >= 1.0 or memlog_secs <= 0.0:
			memlog_t = 0.0
			var rep := memory_report(); rep["calls"] = stats.calls; rep["fps"] = stats.fps
			print("MEM ", JSON.stringify(rep))
		memlog_secs -= dt
		if memlog_secs <= 0.0: get_tree().quit()

func _collect_stats() -> void:
	stats["frames"] = frames
	stats["calls"] = Performance.get_monitor(Performance.RENDER_TOTAL_DRAW_CALLS_IN_FRAME)
	stats["primitives"] = Performance.get_monitor(Performance.RENDER_TOTAL_PRIMITIVES_IN_FRAME)
	stats["objects"] = Performance.get_monitor(Performance.RENDER_TOTAL_OBJECTS_IN_FRAME)
	stats["fps"] = Engine.get_frames_per_second()
	var p = world.state.player
	var sp: Dictionary = stats.get("player", {})  # reuse: no new dictionary each frame
	sp["x"] = snappedf(p.x, 0.01); sp["z"] = snappedf(p.z, 0.01); sp["h"] = snappedf(p.heading, 0.01)
	stats["player"] = sp
	if OS.has_feature("web") and (frames == 8 or Time.get_ticks_msec() - web_stats_ms >= 1000):  # the memory tool reads window.__stats on the web export: at READY, then once a second (real time)
		web_stats_ms = Time.get_ticks_msec()
		var rep := stats.duplicate(); rep["memory"] = memory_report(); rep["quality"] = quality
		JavaScriptBridge.eval("window.__stats = " + JSON.stringify(rep), true)

## Memory snapshot (the comparison Raju asked for): engine-reported and OS-level.
func memory_report() -> Dictionary:
	var m := {
		"video_mem_MB": Performance.get_monitor(Performance.RENDER_VIDEO_MEM_USED) / 1048576.0,
		"texture_mem_MB": Performance.get_monitor(Performance.RENDER_TEXTURE_MEM_USED) / 1048576.0,
		"buffer_mem_MB": Performance.get_monitor(Performance.RENDER_BUFFER_MEM_USED) / 1048576.0,
		"engine_static_MB": OS.get_static_memory_usage() / 1048576.0,
		"engine_static_peak_MB": OS.get_static_memory_peak_usage() / 1048576.0,
		"renderer": RenderingServer.get_current_rendering_method(), "adapter": RenderingServer.get_video_adapter_name(),
		"objects": Performance.get_monitor(Performance.OBJECT_COUNT),
		# shader pipelines compiled so far: on a software driver each one costs ~15-19 MB of RAM that is not ours
		"pipelines": Performance.get_monitor(Performance.PIPELINE_COMPILATIONS_SURFACE) + Performance.get_monitor(Performance.PIPELINE_COMPILATIONS_SPECIALIZATION) + Performance.get_monitor(Performance.PIPELINE_COMPILATIONS_CANVAS) + Performance.get_monitor(Performance.PIPELINE_COMPILATIONS_MESH) + Performance.get_monitor(Performance.PIPELINE_COMPILATIONS_DRAW),
	}
	m["ours_MB"] = m.engine_static_MB + m.video_mem_MB  # the game's own memory: engine/CPU data + GPU data
	if OS.get_name() == "Linux":
		var f := FileAccess.open("/proc/self/status", FileAccess.READ)
		if f:
			while not f.eof_reached():  # /proc files report size 0, so read line by line
				var line := f.get_line()
				if line.begins_with("VmRSS:") or line.begins_with("VmHWM:"):
					m[line.split(":")[0]] = int(line.split(":")[1].strip_edges().split(" ")[0]) / 1024.0
	return m

func _shot_step(dt: float) -> void:
	if frames < shot.frames: return
	shot.next -= dt
	if shot.next > 0: return
	var name: String = shot.name if shot.seq == 0 else "%s-%d" % [shot.name, shot.taken + 1]
	get_viewport().get_texture().get_image().save_png("%s/%s.png" % [shot.out, name])
	shot.taken += 1
	shot.next = shot.every
	if shot.seq == 0 or shot.taken >= shot.seq:
		var rep := stats.duplicate(); rep["memory"] = memory_report(); rep["quality"] = quality; rep["cam"] = shot.name
		var f := FileAccess.open("%s/%s.json" % [shot.out, shot.name], FileAccess.WRITE)
		f.store_string(JSON.stringify(rep, "  ")); f.close()
		print("SHOT ", JSON.stringify(rep))
		get_tree().quit()

# ---------------------------------------------------------------- HUD
func _make_hud(resumed: bool) -> void:
	hud = CanvasLayer.new(); add_child(hud)
	hud_clock = Label.new(); hud_clock.add_theme_font_size_override("font_size", 20)
	hud_clock.set_anchors_preset(Control.PRESET_TOP_RIGHT); hud_clock.position = Vector2(-150, 14); hud_clock.size = Vector2(130, 30)
	hud_clock.horizontal_alignment = HORIZONTAL_ALIGNMENT_RIGHT
	hud_clock.add_theme_constant_override("shadow_offset_y", 1); hud_clock.add_theme_color_override("font_shadow_color", Color(0, 0, 0, 0.5))
	hud.add_child(hud_clock)
	hud_toast = Label.new(); hud_toast.set_anchors_preset(Control.PRESET_CENTER_TOP); hud_toast.position = Vector2(-150, 16); hud_toast.size = Vector2(300, 24)
	hud_toast.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER; hud_toast.modulate.a = 0.0
	hud.add_child(hud_toast)
	var help := Label.new()
	help.text = "[W A S D] walk   [Shift] run   [drag] look   [wheel] zoom\n[T] fast time   [Q] quality   [H] hide HUD   [F1] help"
	help.add_theme_font_size_override("font_size", 13); help.add_theme_color_override("font_shadow_color", Color(0, 0, 0, 0.6))
	help.set_anchors_preset(Control.PRESET_BOTTOM_LEFT); help.position = Vector2(22, -64)
	hud_help = help; hud.add_child(help)
	if resumed: hud_help.visible = false
	if not shot.is_empty(): hud_help.visible = false; hud_toast.visible = false

func _toast(msg: String) -> void:
	if hud_toast == null: return
	hud_toast.text = msg; hud_toast.modulate.a = 1.0; toast_t = 2.6

func _update_hud(dt: float) -> void:
	var t = world.state.time
	var m := int(t.minutes)
	var h := m / 60 % 24
	hud_clock.text = "%d:%02d %s" % [(h + 11) % 12 + 1, m % 60, "PM" if h >= 12 else "AM"]
	if toast_t > 0:
		toast_t -= dt
		if toast_t <= 0.6: hud_toast.modulate.a = maxf(0.0, toast_t / 0.6)
	if frames == 8: help_t = 0.0
	if help_t >= 0 and hud_help.visible:
		help_moved = help_moved or world.state.player.moving
		help_t += minf(get_process_delta_time(), 0.5)  # real time, not the capped game step (slow machines kept the hint for minutes)
		if help_moved and help_t > 12.0: hud_help.visible = false; help_t = -1.0

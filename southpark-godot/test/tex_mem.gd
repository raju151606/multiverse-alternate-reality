## TEXTURES test only: memory cost of the library alone. Frame 10: empty scene. Then build the library and draw every
## material on a small quad (so every shader pipeline is compiled); frame 40: measure again.
## xvfb-run -a godot --path . [--rendering-method gl_compatibility --rendering-driver opengl3] -s test/tex_mem.gd -- --q=high
extends SceneTree
var frames := 0
var q := "high"
var base := {}
var lib
var only := ""
func _init() -> void:
	for a in OS.get_cmdline_user_args():
		if a.begins_with("--q="): q = a.substr(4)
		if a.begins_with("--only="): only = a.substr(7)
	var cam := Camera3D.new(); get_root().add_child(cam); cam.position = Vector3(0, 0, 12)
func mem() -> Dictionary:
	var m := {"texture_mem_MB": Performance.get_monitor(Performance.RENDER_TEXTURE_MEM_USED) / 1048576.0,
		"video_mem_MB": Performance.get_monitor(Performance.RENDER_VIDEO_MEM_USED) / 1048576.0,
		"engine_static_MB": OS.get_static_memory_usage() / 1048576.0}
	var f := FileAccess.open("/proc/self/status", FileAccess.READ)
	while f and not f.eof_reached():
		var line := f.get_line()
		if line.begins_with("VmRSS:"): m["VmRSS_MB"] = int(line.split(":")[1].strip_edges().split(" ")[0]) / 1024.0
	return m
func _process(_dt: float) -> bool:
	frames += 1
	if frames == 10:
		base = mem()
		var t0 := Time.get_ticks_msec()
		lib = load("res://view/textures.gd").new()
		lib.build({"quality": q, "off": [], "layout": {}})
		var ms := Time.get_ticks_msec() - t0
		var i := 0
		for n in lib.mat.keys():
			if only == "none" or (only != "" and only != "none" and not (n in only.split(","))): continue
			var mi := MeshInstance3D.new(); var qm := QuadMesh.new(); qm.size = Vector2(0.9, 0.9); mi.mesh = qm
			mi.material_override = lib.mat.get_mat(n); mi.position = Vector3((i % 12) - 6, (i / 12) - 3, 0); get_root().add_child(mi); i += 1
		print("build_ms ", ms)
	if frames == 40:
		var m := mem(); var d := {}
		for k in m: d[k] = snappedf(m[k] - base.get(k, 0.0), 0.1)
		print("TEXMEM ", JSON.stringify({"quality": q, "renderer": RenderingServer.get_current_rendering_method(), "base": base, "with_lib": m, "delta": d, "lib_stats": lib.stats}))
		return true
	return false

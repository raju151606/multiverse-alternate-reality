## PEOPLE builder's own render harness: world sim + a plain ground, sun and sky + view/people.gd only.
##   xvfb-run godot --path southpark-godot [--rendering-method gl_compatibility --rendering-driver opengl3] \
##     -s res://test/people_harness.gd -- --cam=bus --out=/abs/dir [--q=high] [--secs=4] [--t=16:30]
extends SceneTree

const CAMS := {
	"park": [Vector3(-70, 1.7, 2), Vector3(40, 2.5, -1), 60.0],
	"sp_street": [Vector3(-40, 1.7, -22), Vector3(20, 3, -24), 60.0],
	"bus": [Vector3(120.5, 1.6, -23), Vector3(114.5, 1.0, -30), 50.0],
	"face": [Vector3(118.2, 1.6, -27), Vector3(114.2, 1.3, -30.5), 40.0],
	"bench": [Vector3(-44.5, 1.5, 6.5), Vector3(-50, 0.8, 2.4), 50.0],
	"spine": [Vector3(-28, 1.7, 1.5), Vector3(-10, 1, 0), 55.0],
	"side": [Vector3(14, 2.4, -9), Vector3(14, 0.4, 1), 55.0],
}
var args := {}
var world
var people
var cam: Camera3D
var frames := 0
var simT := 0.0

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var kv := a.trim_prefix("--").split("=", true, 1); args[kv[0]] = kv[1] if kv.size() > 1 else "1"
	var mins = null
	if args.has("t"): var hm: PackedStringArray = String(args.t).split(":"); mins = int(hm[0]) * 60 + int(hm[1])
	world = load("res://sim/world.gd").new({"seed": 2000, "startMinutes": mins})
	var root3 := Node3D.new(); root.add_child(root3)
	var env := Environment.new(); env.background_mode = Environment.BG_SKY
	var sky := Sky.new(); sky.sky_material = ProceduralSkyMaterial.new(); env.sky = sky
	env.ambient_light_source = Environment.AMBIENT_SOURCE_SKY; env.tonemap_mode = Environment.TONE_MAPPER_FILMIC
	var we := WorldEnvironment.new(); we.environment = env; root3.add_child(we)
	var sun := DirectionalLight3D.new(); sun.shadow_enabled = true; sun.light_energy = 1.6
	sun.rotation = Vector3(deg_to_rad(float(args.get("el", "-25"))), deg_to_rad(float(args.get("az", "-120"))), 0)
	root3.add_child(sun)
	var g := MeshInstance3D.new(); var pm := PlaneMesh.new(); pm.size = Vector2(800, 800); g.mesh = pm
	var gm := StandardMaterial3D.new(); gm.albedo_color = Color(0.45, 0.45, 0.43); g.material_override = gm; g.position.y = 0.15
	root3.add_child(g)
	var c: Array = CAMS[args.get("cam", "bus")]
	cam = Camera3D.new(); cam.fov = c[2]; cam.far = 2000; root3.add_child(cam)
	cam.look_at_from_position(c[0], c[1])
	people = load("res://view/people.gd").new(); root3.add_child(people)
	var offd := {}
	for k in String(args.get("off", "")).split(",", false): offd[k] = true
	people.build({"quality": args.get("q", "high"), "off": offd, "layout": world.layout, "camera": cam, "root": root3})
	# advance the sim a little so walkers are mid-stride
	for i in int(float(args.get("secs", "2")) * 60): world.step(1.0 / 60.0, {})

func _process(dt: float) -> bool:
	world.step(1.0 / 60.0, {})
	people.update(world.state, 1.0 / 60.0, cam)
	frames += 1
	if frames == 8:
		var out: String = args.get("out", "/tmp")
		DirAccess.make_dir_recursive_absolute(out)
		var name: String = args.get("name", args.get("cam", "bus"))
		root.get_texture().get_image().save_png("%s/%s.png" % [out, name])
		var st: Dictionary = people.stats.duplicate()
		st["calls"] = Performance.get_monitor(Performance.RENDER_TOTAL_DRAW_CALLS_IN_FRAME)
		st["video_mem_MB"] = Performance.get_monitor(Performance.RENDER_VIDEO_MEM_USED) / 1048576.0
		st["buffer_mem_MB"] = Performance.get_monitor(Performance.RENDER_BUFFER_MEM_USED) / 1048576.0
		st["texture_mem_MB"] = Performance.get_monitor(Performance.RENDER_TEXTURE_MEM_USED) / 1048576.0
		st["renderer"] = RenderingServer.get_current_rendering_method()
		st["static_MB"] = OS.get_static_memory_usage() / 1048576.0
		var f := FileAccess.open("/proc/self/status", FileAccess.READ)
		while f and not f.eof_reached():
			var line := f.get_line()
			if line.begins_with("VmRSS:"): st["VmRSS_MB"] = int(line.split(":")[1].strip_edges().split(" ")[0]) / 1024.0
		print("HARNESS ", JSON.stringify(st))
		return true
	return false

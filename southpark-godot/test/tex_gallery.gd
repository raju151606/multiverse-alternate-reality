## TEXTURES test only: every library material on a tile + sphere, under a low sun. Renders one PNG and prints stats.
## xvfb-run -a godot --path . [--rendering-method gl_compatibility --rendering-driver opengl3] -s test/tex_gallery.gd -- --q=high --out=/abs/dir
extends SceneTree
var frames := 0
var out := "/tmp"
var q := "high"
var cam: Camera3D
var lib
var view := "grid"
var part := 0
func _init() -> void:
	for a in OS.get_cmdline_user_args():
		if a.begins_with("--q="): q = a.substr(4)
		if a.begins_with("--out="): out = a.substr(6)
		if a.begins_with("--view="): view = a.substr(7)
	var t0 := Time.get_ticks_msec()
	lib = load("res://view/textures.gd").new()
	lib.build({"quality": q, "off": [], "layout": {}})
	print("build ms ", Time.get_ticks_msec() - t0)
	var root := Node3D.new(); get_root().add_child(root)
	var env := Environment.new(); env.background_mode = Environment.BG_SKY
	var sky := Sky.new(); var pm := PanoramaSkyMaterial.new(); pm.panorama = lib.envMap; sky.sky_material = pm; env.sky = sky
	env.tonemap_mode = Environment.TONE_MAPPER_ACES; env.ambient_light_source = Environment.AMBIENT_SOURCE_SKY; env.reflected_light_source = Environment.REFLECTION_SOURCE_SKY
	var we := WorldEnvironment.new(); we.environment = env; root.add_child(we)
	var sun := DirectionalLight3D.new(); sun.light_color = Color(1.0, 0.82, 0.6); sun.light_energy = 2.2; sun.shadow_enabled = true
	sun.look_at_from_position(Vector3.ZERO, -lib.uniforms.sunDir.value, Vector3.UP); root.add_child(sun)
	var names: Array = lib.mat.keys()
	names.append_array(["@tri:brickRed", "@tracks", "@sign"])
	var cols := 10
	for i in names.size():
		var n: String = names[i]
		var m: Material
		if n == "@tri:brickRed": m = lib.triplanar("brickRed")
		elif n == "@tracks": m = lib.asphaltTracks("asphaltWorn", {"axis": "x", "at": 0.0})
		elif n == "@sign":
			var sa = lib.makeSignAtlas([{"text": "HARDWARE", "style": {"kind": "painted", "bg": "#9a2a1e", "fg": "#f2e8d0"}}, {"text": "OPEN", "aspect": 2.0, "style": {"kind": "neon", "bg": "#121212", "fg": "#ff4a3a"}}])
			m = sa.material
			var si: Image = sa.texture.get_image(); if si.is_compressed(): si.decompress()
			si.save_png(out + "/sign_atlas_%s.png" % q); print("sign cells ", sa.cells)
		else: m = lib.mat.get_mat(n)
		var x := (i % cols) * 3.2; var z := (i / cols) * 3.2
		# ground tile 3 m with metre UVs (V up) + a sphere / vertical quad
		var st := SurfaceTool.new(); st.begin(Mesh.PRIMITIVE_TRIANGLES)
		var s := 2.8
		for v in [[0, 0], [1, 1], [1, 0], [0, 0], [0, 1], [1, 1]]:
			st.set_normal(Vector3.UP); st.set_uv(Vector2(v[0] * s, v[1] * s)); st.add_vertex(Vector3(x + v[0] * s, 0.0, z - v[1] * s + s))
		var tileMesh := MeshInstance3D.new(); tileMesh.mesh = st.commit(); tileMesh.material_override = m; root.add_child(tileMesh)
		if view == "grid":
			var wall := SurfaceTool.new(); wall.begin(Mesh.PRIMITIVE_TRIANGLES)
			for v in [[0, 0], [1, 1], [1, 0], [0, 0], [0, 1], [1, 1]]:
				wall.set_normal(Vector3(0, 0, 1)); wall.set_uv(Vector2(v[0] * 1.6, v[1] * 1.6)); wall.add_vertex(Vector3(x + 0.6 + v[0] * 1.6, 0.05 + v[1] * 1.6, z + 0.5))
			var wm := MeshInstance3D.new(); wm.mesh = wall.commit(); wm.material_override = m; root.add_child(wm)
			var l := Label3D.new(); l.text = n; l.font_size = 64; l.pixel_size = 0.005; l.outline_size = 12; l.position = Vector3(x + 1.4, 1.9, z + 0.5); root.add_child(l)
	cam = Camera3D.new(); root.add_child(cam)
	var rows := int(ceil(names.size() / float(cols)))
	for a in OS.get_cmdline_user_args(): if a.begins_with("--part="): part = int(a.substr(7))
	var zc := part * 9.6 + 4.8   # three rows per part
	cam.look_at_from_position(Vector3(cols * 1.6, 9, zc + 9), Vector3(cols * 1.6, 0, zc + 0.5), Vector3.UP)
	cam.fov = 60
func _process(_dt: float) -> bool:
	frames += 1
	if frames == 30:
		var p: String = out + "/gallery_%s_%s_%d.png" % [q, RenderingServer.get_current_rendering_method(), part]
		get_root().get_texture().get_image().save_png(p)
		print("MEM texture_mem_MB=%.1f video_mem_MB=%.1f" % [Performance.get_monitor(Performance.RENDER_TEXTURE_MEM_USED) / 1048576.0, Performance.get_monitor(Performance.RENDER_VIDEO_MEM_USED) / 1048576.0])
		print("saved ", p)
		return true
	return false

## TEXTURES builder owns this file: the material library, a port of ../southpark/src/view/textures.mjs
## (RULEBOOK §10, §11, §7a layers 2, 3, 6, 7, 11; RULEBOOK-GODOT G1–G5).
##
##   tex = load("res://view/textures.gd").new(); tex.build(ctx)    # ctx: {quality, off, layout, ...}
##   → tex.mat.<name>  tex.tex.<name>  tex.atlas.<name>  tex.tile.<name>  tex.uniforms.<name>.value  tex.envMap
##     tex.makeWater({...})  tex.makeSignAtlas(entries)  tex.triplanar(name)  tex.asphaltTracks(base, opts)  tex.trackMask(opts)
##     tex.bendFoliageNormals(mesh, centre, amount)  tex.makeCanvasTexture(w, h, draw)  tex.set_emissive(name, k)  tex.dispose()  tex.stats
##
## SAME NAMES AND UVs AS THE JS LIBRARY, so builders port line by line:
##  * UVs follow the three.js convention: metres for tiling materials (lib.tile lists the tile sizes), V UP, and 0–1
##    inside atlas cells with v0 at the bottom (the cell rects in tex.atlas are the JS numbers). The shaders flip V
##    when they read images, so a builder copies UV maths from the JS file unchanged. Godot's PlaneMesh/BoxMesh UVs
##    are V down: generate your own UVs (or use v = 1 − v) for atlas materials.
##  * Ground: U/V = world X/Z or along/across the road. Walls: U = metres along the facade, V = height in metres.
##  * Tinting: COLOR (vertex colour × MultiMesh instance colour) multiplies every material, as instance colours did in
##    JS. carPaint, cloth, skin, awning, woodSiding, hairTint are white-based. In Godot the "plain" twins
##    (woodSidingPlain, awning) are the same shader: a mesh without a colour array reads COLOR = white.
##  * Emissives (windowLit, storefrontGlass, signs, signalLamp, streetLamp, headlight, taillight): set their strength
##    with tex.set_emissive(name, k) (finishing drives it with the clock). tex.emissives lists them.
##  * Shared uniforms are Godot global shader parameters: tex.uniforms.wetness.value = 0.6 updates every ground shader.
##    sunDir / sunColor / translucency drive the leaf back-light. grassColor / grassDryColor are plain values.
##  * Water materials: set_shader_parameter("flow_dir" | "flow_speed" | "ripple", v) (JS: userData.uniforms).
##
## IMAGES: Poly Haven CC0 sets (assets/textures/<set>/c.jpg, n.png, orh.png, from prep_textures.py) and the JS build's
## procedural canvases baked to PNG by assets/textures/bake_canvases.mjs (gen/high for medium+high, gen/low), all
## imported VRAM-compressed with mipmaps (BPTC/S3TC desktop, ETC2/ASTC web). Nothing is kept on the CPU.
## Only makeSignAtlas / makeCanvasTexture build images at run time (compressed when the engine can, else RGBA8).
extends RefCounted

const SH := preload("res://view/textures_shaders.gd")
const ROOT := "res://assets/textures/"
const OVERLAY_GROUND_ROUGH := 0.85

## tex.mat: unknown names warn once and return magenta (the JS Proxy)
class MatLib extends RefCounted:
	var _m := {}
	func _get(p: StringName):
		var k := String(p)
		if _m.has(k): return _m[k]
		if k == "script" or k.begins_with("_"): return null
		push_warning("[tex] missing material " + k)
		var m := StandardMaterial3D.new(); m.albedo_color = Color(1, 0, 1); m.resource_name = k
		_m[k] = m
		return m
	func has(k) -> bool: return _m.has(String(k))
	func keys() -> Array: return _m.keys()
	func get_mat(k): return _get(StringName(k))
	func values() -> Array: return _m.values()

## a shared uniform: .value pushes to a global shader parameter (or just stores, for colours other builders read)
class Uni extends RefCounted:
	var gname := ""
	var _v
	var value:
		get: return _v
		set(v):
			_v = v
			if gname != "": RenderingServer.global_shader_parameter_set(gname, v)
	func _init(g: String, v) -> void: gname = g; _v = v

var quality := "high"
var LOW := false
var HIGH := true
var compat := false              # Compatibility renderer (web): no TAA → leaf cards use the hard cut
var mat := MatLib.new()
var tex := {}
var atlas := {}
var tile := {}
var uniforms := {}
var emissives: Array[String] = []
var envMap: Texture2D
var stats := {"ms": 0, "textures": 0, "gpuMB": 0.0, "materials": 0, "shaders": 0, "failed": []}
var manifest := {}
var sets := {}
var configs := {}
var _shaders := {}
var _tri := {}
var _tracks := {}
var _owned: Array = []
var _gen := ""
static var _globals_added := {}
var _sh_src: Dictionary = (SH as GDScript).get_script_constant_map()
var _gpu_bytes := 0.0

# ------------------------------------------------------------------ helpers
static func lin(v: float) -> float:
	return v / 12.92 if v <= 0.04045 else pow((v + 0.055) / 1.055, 2.4)

static func hexc(h) -> Color:
	if h is Color: return h
	if h is int: return Color.hex((h << 8) | 0xff)
	return Color.html(String(h))

## linear RGB (as a Vector3 for shader vec3 uniforms without source_color)
static func lin3(h) -> Vector3:
	var c := hexc(h).srgb_to_linear()
	return Vector3(c.r, c.g, c.b)

func _tex(path: String, fallback := Color(0.5, 0.5, 0.5)) -> Texture2D:
	if ResourceLoader.exists(path):
		var t = load(path)
		if t:
			_owned.append(t); stats.textures += 1
			var w: int = t.get_width(); var h: int = t.get_height()
			var bpp := 1.0 if path.ends_with("c.jpg") == false else 0.5   # BC1 colour (jpg, no alpha) 0.5 B/px, else BC7/BC5 1 B/px
			if path.ends_with(".hdr"): bpp = 1.0
			_gpu_bytes += w * h * bpp * 4.0 / 3.0
			return t
	stats.failed.append(path); push_warning("[tex] could not load " + path)
	var img := Image.create(1, 1, false, Image.FORMAT_RGBA8); img.fill(fallback)
	return ImageTexture.create_from_image(img)

func _gen_tex(n: String) -> Texture2D:
	var p := ROOT + "gen/" + _gen + "/" + n
	if not ResourceLoader.exists(p): p = ROOT + "gen/high/" + n
	return _tex(p)

func _shader(tmpl: String, defines: Array) -> Shader:
	var key := tmpl + ":" + ",".join(defines)
	if _shaders.has(key): return _shaders[key]
	var src: String = _sh_src[tmpl]
	var d := ""
	for x in defines: d += "#define " + String(x) + "\n"
	var s := Shader.new()
	s.code = src.replace("%DEFINES%", d).replace("%COMMON%", SH.COMMON)
	_shaders[key] = s
	return s

func _sm(name: String, tmpl: String, defines: Array, params: Dictionary) -> ShaderMaterial:
	var m := ShaderMaterial.new()
	m.shader = _shader(tmpl, defines)
	m.resource_name = name
	for k in params: m.set_shader_parameter(k, params[k])
	return m

func _put(name: String, m: Material) -> Material:
	m.resource_name = name
	mat._m[name] = m
	return m

func _mean(set_id: String) -> Array:
	var e: Dictionary = manifest.sets.get(set_id, {})
	return e.get("meanPacked", [0.5, 0.5, 0.5])

func _lum_mean(set_id: String) -> float:
	var m := _mean(set_id)
	return 0.2126 * lin(m[0]) + 0.7152 * lin(m[1]) + 0.0722 * lin(m[2])

## linear tint that maps a set's mean colour onto a rulebook palette colour (§6); keeps the photo's own variation
func tintFor(set_id: String, target, k := 1.0, sat := 1.0) -> Vector3:
	var c := lin3(target)
	var m := _mean(set_id).map(func(v): return lin(v))
	var L: float = 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]
	m = m.map(func(v): return L + (v - L) * sat)
	return Vector3(min(4.0, pow(c.x / max(0.01, m[0]), k)), min(4.0, pow(c.y / max(0.01, m[1]), k)), min(4.0, pow(c.z / max(0.01, m[2]), k)))

func _color_of(set_id: String, o: Dictionary) -> Vector3:
	if o.has("target"): return tintFor(set_id, o.target, o.get("tintK", 1.0), o.get("sat", 1.0))
	return lin3(o.get("tint", "#ffffff"))

# ------------------------------------------------------------------ build
func build(ctx: Dictionary) -> void:
	var t0 := Time.get_ticks_msec()
	quality = String(ctx.get("quality", "high"))
	LOW = quality == "low"; HIGH = quality == "high"
	compat = RenderingServer.get_current_rendering_method() == "gl_compatibility"
	_gen = "low" if LOW else "high"
	var mf = load(ROOT + "manifest.json")
	manifest = mf.data if mf else {"sets": {}}
	_globals()
	for sid in manifest.sets:
		var e: Dictionary = manifest.sets[sid]
		var base: String = ROOT + String(sid) + "/"
		sets[sid] = {"c": _tex(base + "c.jpg"), "n": null if LOW else _tex(base + "n.png", Color(0.5, 0.5, 1)),
			"orh": _tex(base + "orh.png", Color(1, 0.8, 0.5)), "tile": float(e.tile), "height": bool(e.get("height", false))}
	var aj = load(ROOT + "gen/" + _gen + "/atlas.json")
	var A: Dictionary = aj.data if aj else {}
	_ground(A)
	_buildings(A)
	_furniture()
	_vegetation()
	_cars(A)
	_people()
	envMap = _gen_tex("env.hdr")
	tex.merge({"envMap": envMap, "atlas": atlas, "sets": sets})
	stats.ms = Time.get_ticks_msec() - t0
	stats.materials = mat._m.size()
	stats.shaders = _shaders.size()
	stats.gpuMB = snappedf(_gpu_bytes / 1048576.0, 0.1)
	print("[tex] %d materials, %d shaders, %d textures, ~%.1f MB GPU (estimate); build %d ms (%s%s)" % [stats.materials, stats.shaders, stats.textures, stats.gpuMB, stats.ms, quality, ", compatibility" if compat else ""])

func _globals() -> void:
	var sd := Vector3(sin(deg_to_rad(235.0)) * cos(0.21), sin(0.21), -cos(deg_to_rad(235.0)) * cos(0.21)).normalized()
	var defs := [["sp_wetness", RenderingServer.GLOBAL_VAR_TYPE_FLOAT, 0.35, "wetness"],
		["sp_sun_dir", RenderingServer.GLOBAL_VAR_TYPE_VEC3, sd, "sunDir"],
		["sp_sun_color", RenderingServer.GLOBAL_VAR_TYPE_VEC3, Vector3(1.0, 0.78, 0.52), "sunColor"],
		["sp_translucency", RenderingServer.GLOBAL_VAR_TYPE_FLOAT, 0.9, "translucency"]]
	for d in defs:
		if not ProjectSettings.has_setting("shader_globals/" + d[0]) and not _globals_added.has(d[0]):
			RenderingServer.global_shader_parameter_add(d[0], d[1], d[2]); _globals_added[d[0]] = true
		else: RenderingServer.global_shader_parameter_set(d[0], d[2])
		uniforms[d[3]] = Uni.new(d[0], d[2])
	# colours the roads builder's grass-blade shader should use so blades and ground agree
	uniforms.grassColor = Uni.new("", Color("#6a8a42"))
	uniforms.grassDryColor = Uni.new("", Color("#9a9458"))

# ------------------------------------------------------------------ Poly Haven PBR (the JS pbr())
## o: {target|tint, tintK, sat, tile, rough (mul), roughAdd, metal, normal (scale), parallax (m), macro [amt, scale, stretchY],
##     soot, wet, lowSpots (true | "heavy"), contrast, grain, bomb, slabs, detail, worn {target, dirt}}
func pbr(name: String, set_id: String, o := {}, extra_defs := [], extra := {}) -> ShaderMaterial:
	configs[name] = {"setId": set_id, "o": o}
	var S: Dictionary = sets[set_id]
	var tile_m: float = o.get("tile", S.tile)
	tile[name] = tile_m
	# recipe features are uniform switches (one compiled shader for all recipes); defines only for tier / projection
	var ls = o.get("lowSpots", false)
	var F := {"f_contrast": o.get("contrast", 0.0) != 0.0, "f_sat": o.has("sat"), "f_worn": o.has("worn"), "f_slabs": o.get("slabs", 0.0) != 0.0,
		"f_detail": o.get("detail", 0.0) != 0.0, "f_parallax": o.get("parallax", 0.0) != 0.0 and S.height and not LOW,
		"f_bomb": o.get("bomb", false) and not LOW, "f_grain": o.get("grain", 0.0) != 0.0, "f_soot": o.get("soot", 0.0) != 0.0,
		"f_wet": o.get("wet", false), "f_lowspots": o.get("wet", false) and (ls is String or ls == true), "heavy": ls is String and ls == "heavy", "f_tracks": false}
	var D := []
	if not LOW and S.n: D.append("NORMALMAP")
	D.append_array(extra_defs)
	var mac: Array = o.get("macro", [0.0, 0.1, 1.0])
	var p := {"albedo_tex": S.c, "orh_tex": S.orh, "tint": _color_of(set_id, o), "inv_tile": 1.0 / tile_m, "tile_m": tile_m,
		"lum_mean": _lum_mean(set_id), "contrast": o.get("contrast", 1.0), "sat": o.get("sat", 1.0),
		"macro_p": Vector3(mac[0], mac[1], mac[2] if mac.size() > 2 else 1.0), "grain": o.get("grain", 0.0), "soot": o.get("soot", 0.0),
		"normal_scale": o.get("normal", 1.0), "rough_mul": o.get("rough", 1.0), "rough_add": o.get("roughAdd", 0.0),
		"metal": o.get("metal", 0.0), "parallax": o.get("parallax", 0.0), "slabs_amt": o.get("slabs", 0.0), "detail_scale": o.get("detail", 4.7)}
	if S.n: p["normal_tex"] = S.n
	if o.has("detail"): p["detail_tex"] = tex.swdetail
	if o.has("worn"):
		p["worn_tint"] = tintFor(set_id, o.worn.target); p["dirt_tint"] = tintFor(set_id, o.worn.dirt)
	p.merge(F, true)
	p.merge(extra, true)
	var m := _sm(name, "PBR", D, p)
	m.set_meta("tile", tile_m); m.set_meta("set", set_id)
	return _put(name, m)

## Wheel-track mask parameters for a straight road: axis "x" (road along X, lanes offset in Z) or "z". at = centreline;
## lanes = signed lane-centre offsets (m); tracks sit ±trackHalf from each lane centre.
func trackMask(opts := {}) -> Dictionary:
	var lanes: Array = opts.get("lanes", [-1.65, 1.65])
	var arr := PackedFloat32Array(); arr.resize(16)
	for i in min(lanes.size(), 16): arr[i] = float(lanes[i])
	return {"track_axis": 0 if String(opts.get("axis", "x")) == "x" else 1, "track_at": float(opts.get("at", 0.0)),
		"track_lanes": arr, "track_count": min(lanes.size(), 16), "track_half": float(opts.get("trackHalf", 0.8)), "track_width": float(opts.get("width", 0.5))}

## tex.asphaltTracks(base, {axis, at, lanes, trackHalf}) → cached asphalt material with wheel-track polish bands
func asphaltTracks(base := "asphaltWorn", opts := {}) -> ShaderMaterial:
	var key := base + JSON.stringify(opts)
	if _tracks.has(key): return _tracks[key]
	var cfg: Dictionary = configs[base]
	var keep = mat._m[base]
	var tp := trackMask(opts); tp["f_tracks"] = true
	var m := pbr(base + "Tracks", cfg.setId, cfg.o, [], tp)
	mat._m[base] = keep; mat._m.erase(base + "Tracks")
	configs.erase(base + "Tracks")
	_tracks[key] = m
	return m

## world-space triplanar version of a PBR material (no UVs needed, never stretches). Cached per name.
func triplanar(name: String, extra := {}) -> Material:
	if _tri.has(name): return _tri[name]
	if not configs.has(name):
		push_warning("[tex] triplanar: no PBR set behind " + name); return mat.get_mat(name)
	var cfg: Dictionary = configs[name]
	var o: Dictionary = cfg.o.duplicate(); o.merge(extra, true)
	for k in ["slabs", "detail", "bomb", "parallax", "worn"]: o.erase(k)   # UV-space effects
	var keep = mat._m.get(name)
	var m := pbr(name + "Tri", cfg.setId, o, ["TRIPLANAR"])
	mat._m.erase(name + "Tri"); configs.erase(name + "Tri")
	if keep: mat._m[name] = keep
	_tri[name] = m
	return m

# ------------------------------------------------------------------ GROUND
func _ground(A: Dictionary) -> void:
	tex.swdetail = _gen_tex("swdetail.png")
	pbr("asphalt", "clean_asphalt", {"target": "#4f4d4b", "bomb": true, "contrast": 2.6, "grain": 0.32, "macro": [0.12, 0.06], "wet": true, "lowSpots": true, "normal": 1.5})
	pbr("asphaltWorn", "asphalt_02", {"target": "#55524f", "bomb": true, "contrast": 1.7, "grain": 0.15, "macro": [0.14, 0.05], "wet": true, "lowSpots": true, "normal": 1.6})
	pbr("sidewalk", "brushed_concrete_03", {"target": "#ada89d", "sat": 0.45, "contrast": 1.3, "slabs": 0.16, "detail": 4.7, "macro": [0.1, 0.08], "wet": true, "parallax": 0.004})
	pbr("curb", "brushed_concrete_03", {"target": "#b5b0a5", "sat": 0.45, "macro": [0.12, 0.3], "wet": true})
	pbr("gutter", "brushed_concrete_03", {"target": "#77726a", "sat": 0.45, "macro": [0.18, 0.25], "wet": true, "lowSpots": true, "rough": 0.75})
	pbr("lotPaving", "cracked_concrete", {"target": "#8d887e", "macro": [0.15, 0.06], "wet": true, "lowSpots": true})
	pbr("lawn", "leafy_grass", {"target": "#6e8c48", "contrast": 1.15, "macro": [0.15, 0.08], "worn": {"target": "#8a8a52", "dirt": "#6b5a43"}, "normal": 0.8})
	pbr("lawnDry", "leafy_grass", {"target": "#8a8a52", "macro": [0.15, 0.1], "tile": 2.3})
	pbr("path", "stadium_limestone_gravel_floor", {"target": "#b8a27c", "macro": [0.12, 0.12], "wet": true})
	# wet asphalt (layer 7): the asphalt recipe with heavier standing water and a damper film
	pbr("wetAsphalt", "clean_asphalt", {"target": "#4f4d4b", "bomb": true, "contrast": 2.6, "grain": 0.32, "macro": [0.12, 0.06], "wet": true, "lowSpots": "heavy", "normal": 1.5, "rough": 0.85})
	# asphalt patches: 0–1 UV across the patch; tar-sealed edge band; grain world-space (tarred_gravel, 2.2 m)
	for pr in [["asphaltPatch", "#38383a"], ["asphaltPatchLight", "#66635e"]]:
		var S: Dictionary = sets.tarred_gravel
		var D := [] if LOW else ["NORMALMAP"]
		var p := {"albedo_tex": S.c, "orh_tex": S.orh, "tint": tintFor("tarred_gravel", pr[1]), "inv_tile": 1.0 / S.tile, "lum_mean": _lum_mean("tarred_gravel")}
		if S.n: p["normal_tex"] = S.n
		_put(pr[0], _sm(pr[0], "PATCH", D, p))
		tile[pr[0]] = "patch 0–1 UV (grain world-space 2.2 m)"
	# road markings: worn thermoplastic, white-based, 2 m tile (alpha = paint coverage)
	tex.mark = _gen_tex("mark.png"); tex.crosswalk = _gen_tex("crosswalk.png")
	for mk in [["markWhite", 0xece9e0, tex.mark], ["markYellow", 0xe0b23a, tex.mark], ["crosswalk", 0xf0eee6, tex.crosswalk]]:
		_put(mk[0], _sm(mk[0], "OVERLAY", [], {"tiled": true, "use_macro": true, "map_tex": mk[2], "color": hexc(mk[1]), "uv_mul": 0.5, "rough": 0.75, "rough_wet": 0.4, "depth_bias": 0.0006}))
		tile[mk[0]] = 2
	# manhole (0–1 UV across the cover square; the disc is cut by alpha) and storm-drain grate (2:1)
	_put("manhole", _sm("manhole", "TEXCOL", _tc(["ALPHACUT"]), {"use_normal": not LOW, "map_tex": _gen_tex("manhole.png"), "normal_tex": _gen_tex("manhole_n.png"), "rough": 0.55, "metal": 0.6, "normal_scale": 1.0, "depth_bias": 0.0004}))
	atlas.manhole = A.get("manhole", {"cells": [[0, 0, 1, 1]]})
	_put("stormDrain", _sm("stormDrain", "TEXCOL", _tc([]), {"use_normal": not LOW, "map_tex": _gen_tex("stormdrain.png"), "normal_tex": null if LOW else _gen_tex("stormdrain_n.png"), "rough": 0.6, "metal": 0.5, "depth_bias": 0.0004}))
	atlas.stormDrain = A.get("stormDrain", {"cells": [[0, 0, 1, 1]], "aspect": 2})
	# decal atlases (layer 2 ageing)
	tex.groundDecals = _gen_tex("ground_decals.png"); tex.wallDecals = _gen_tex("wall_decals.png")
	_put("groundDecals", _sm("groundDecals", "OVERLAY", [], {"oil_row": true, "map_tex": tex.groundDecals, "depth_bias": 0.0009}))
	atlas.groundDecals = A.get("groundDecals", {})
	_put("wallDecals", _sm("wallDecals", "OVERLAY", [], {"map_tex": tex.wallDecals, "rough": 0.9, "rough_wet": 0.9, "depth_bias": 0.0006}))
	atlas.wallDecals = A.get("wallDecals", {})
	# water (layer 7)
	tex.ripple = _gen_tex("ripple_n.png")
	_put("water", makeWater({}))
	_put("gutterWater", makeWater({"flowSpeed": 0.45, "ripple": 0.35, "color": 0x15191c}))
	_put("puddle", makeWater({"puddle": true, "flowSpeed": 0.02, "ripple": 0.12, "color": 0x3a3836, "envMapIntensity": 0.9}))
	tile.water = 1; tile.gutterWater = 1
	atlas.puddle = A.get("puddle", {"cells": [[0, 0, 1, 1]]})

## makeWater({puddle, color, flowDir: [x, y], flowSpeed, ripple, flowMap: Texture2D, envMapIntensity}) → ShaderMaterial
func makeWater(o := {}) -> ShaderMaterial:
	var D := [] if LOW else ["NORMALMAP"]
	var fd: Array = o.get("flowDir", [1, 0])
	var p := {"ripple_tex": tex.ripple, "color": hexc(o.get("color", 0x101417)), "flow_dir": Vector2(fd[0], fd[1]),
		"puddle": o.get("puddle", false), "use_flow_map": o.get("flowMap") != null, "flow_speed": o.get("flowSpeed", 0.25), "ripple": o.get("ripple", 0.25), "reflect_k": o.get("envMapIntensity", 0.65)}
	if o.get("flowMap") != null: p["flow_tex"] = o.flowMap
	return _sm("water", "WATER", D, p)

# ------------------------------------------------------------------ BUILDINGS
func _buildings(A: Dictionary) -> void:
	pbr("brickRed", "red_brick_03", {"target": "#8e4a36", "tintK": 0.55, "parallax": 0.012, "soot": 0.35, "macro": [0.12, 0.15, 0.35]})
	pbr("brickOxblood", "brick_wall_10", {"target": "#7a3b2e", "tintK": 0.55, "parallax": 0.012, "soot": 0.3, "macro": [0.12, 0.15, 0.35]})
	pbr("brickPainted", "whitewashed_brick", {"target": "#d8cbb0", "parallax": 0.01, "soot": 0.25, "macro": [0.08, 0.2, 0.3]})
	pbr("woodSiding", "white_planks_clean", {"target": "#ebe8e2", "vertexColors": true, "parallax": 0.006, "soot": 0.12, "macro": [0.06, 0.3, 0.3]})
	pbr("woodSidingPlain", "white_planks_clean", {"target": "#ece6d8", "parallax": 0.006, "soot": 0.12, "macro": [0.06, 0.3, 0.3]})
	pbr("trim", "white_planks_clean", {"target": "#ece6d8", "rough": 0.8, "macro": [0.05, 0.5]})
	pbr("stucco", "white_stucco", {"target": "#c9bda4", "soot": 0.25, "macro": [0.1, 0.2, 0.3]})
	pbr("concrete", "brushed_concrete_03", {"target": "#9a958b", "sat": 0.5, "tile": 2, "soot": 0.3, "macro": [0.12, 0.15, 0.3]})
	pbr("corrugated", "corrugated_iron_02", {"target": "#8c8e8a", "metal": 0.55, "parallax": 0.01, "macro": [0.15, 0.3, 0.2]})
	pbr("roofTar", "tarred_gravel", {"target": "#3b3a38", "tile": 3, "macro": [0.15, 0.08], "rough": 0.9})
	pbr("roofGravel", "tarred_gravel", {"target": "#8f8a80", "macro": [0.12, 0.1]})
	pbr("rollupDoor", "painted_metal_shutter", {"target": "#a8a8a2", "metal": 0.25, "macro": [0.1, 0.4, 0.3]})
	pbr("metalPaint", "painted_metal_shutter", {"target": "#5a6a5e", "metal": 0.2, "macro": [0.1, 0.4]})
	# painted steel with world-space rust and grime — fire escapes, poles, boxes, signal heads
	for pm in [["metalDark", 0x2b2d30, 0.15, 0.55, 0.35], ["metalPole", 0x8a8e8c, 0.55, 0.45, 0.12], ["signalHousing", 0x2f3a2e, 0.15, 0.55, 0.15],
			["paintGreen", 0x2f4a35, 0.15, 0.55, 0.25], ["paintRed", 0x9a2a22, 0.15, 0.55, 0.2], ["paintBlue", 0x2b4a7a, 0.15, 0.55, 0.15], ["paintYellow", 0xd9b440, 0.15, 0.55, 0.2]]:
		_put(pm[0], _sm(pm[0], "SOLID", [], {"color": hexc(pm[1]), "metal": pm[2], "rough": pm[3], "rust": pm[4], "grime": 0.2}))
		tile[pm[0]] = "world"
	# glass (layer 6): smudges vary the reflection sharpness
	_put("glass", _sm("glass", "SOLID", [], {"color": hexc(0x2a3640), "rough": 0.04, "smudge": 0.12, "specular": 1.0}))
	_put("glassDark", _sm("glassDark", "SOLID", [], {"color": hexc(0x141a20), "rough": 0.05, "smudge": 0.12, "specular": 1.0}))
	# lit interiors: 8 × 4 window-card atlas, interior mapping draws a ~3.5 m deep room behind each pane
	tex.windowLit = _gen_tex("windows.png")
	_put("windowLit", _sm("windowLit", "INTERIOR", [], {"atlas_tex": tex.windowLit, "cells": Vector2(8, 4), "uv_scale": Vector2.ONE, "room": Vector3(1.3, 2.3, 3.5), "day_dim": 0.45, "emissive_intensity": 0.5}))
	atlas.windowLit = A.get("windowLit", {})
	emissives.append("windowLit")
	# storefront interiors: one shop image, UVs in metres, one room per 4 m × 3 m of glass
	tex.storefront = _gen_tex("storefront.png")
	_put("storefrontGlass", _sm("storefrontGlass", "INTERIOR", [], {"atlas_tex": tex.storefront, "cells": Vector2.ONE, "uv_scale": Vector2(0.25, 1.0 / 3.0), "room": Vector3(4, 3, 4), "day_dim": 0.4, "emissive_intensity": 0.25}))
	tile.storefrontGlass = [4, 3]
	emissives.append("storefrontGlass")
	# awning canvas (white-based weave, 1 m tile)
	tex.awning = _gen_tex("awning.png")
	for nm in ["awning", "awningVC"]:
		_put(nm, _sm(nm, "TEXCOL", _tc(["DOUBLE"]), {"tiled": true, "map_tex": tex.awning, "rough": 0.85, "streak_amt": 0.25}))
		tile[nm] = 1
	# default sign atlas (baked from the JS build: same names, fonts and layout)
	tex.signs = _gen_tex("signs.png"); tex.signsEmissive = _gen_tex("signs_em.png")
	_put("signs", _sm("signs", "TEXCOL", _tc([]), {"use_emission": true, "map_tex": tex.signs, "emission_tex": tex.signsEmissive, "rough": 0.75, "emissive_intensity": 1.0}))
	var cells := []
	for c in A.get("signs", []): cells.append(c)
	atlas.signs = {"cells": cells, "note": "default sign atlas (names from src/sim/names.mjs, baked). Make your own with tex.makeSignAtlas(entries)."}
	emissives.append("signs")

# ------------------------------------------------------------------ STREET FURNITURE: lamps, wood
func _furniture() -> void:
	for e in [["signalLamp", 0xffffff, 2.5, 0.3], ["streetLamp", 0xffb15a, 0.15, 0.2], ["headlight", 0xfff1d6, 0.3, 0.1], ["taillight", 0xb01010, 0.4, 0.2]]:
		_put(e[0], _sm(e[0], "SOLID", [], {"color": hexc(e[1]), "emissive_intensity": e[2], "rough": e[3]}))
		emissives.append(e[0])
	_put("wood", _sm("wood", "TEXCOL", _tc([]), {"tiled": true, "use_normal": not LOW, "map_tex": _gen_tex("wood.png"), "normal_tex": null if LOW else _gen_tex("wood_n.png"), "normal_scale": 0.8, "rough": 0.85, "macro_p": Vector3(0.1, 0.8, 1.0)}))
	tile.wood = 1
	atlas.woodNote = "wood grain runs along U"

# ------------------------------------------------------------------ VEGETATION
func _vegetation() -> void:
	# cards: colour in RGB, coverage in A. Medium/high on Forward+: dithered cut resolved by TAA. Low, and the
	# Compatibility renderer (no TAA): hard cut-out on an edge rebuilt from the alpha gradient.
	var hard := LOW or compat
	for c in [["foliage", "card_plane.png", 0.8, 1.0, 0.22, 1.0], ["foliageFicus", "card_ficus.png", 0.5, 0.6, 0.22, 1.0], ["foliageBare", "card_bare.png", 0.9, 0.0, 0.4, 0.55]]:
		var t := _gen_tex(c[1]); tex[c[0]] = t
		var fp := {"card_tex": t, "rough": c[2], "translucent": c[3], "fill": c[4], "diffuse": c[5]}
		if c[0] == "foliageBare": fp["fill_tint"] = Vector3(0.42, 0.40, 0.37)   # January twigs: grey-brown under the warm low sun (JS: warm fill 0.55/0.42/0.30)
		_put(c[0], _sm(c[0], "CARD", ["LOWTIER"] if hard else [], fp))
		atlas[c[0]] = {"cells": [[0, 0, 1, 1]], "note": "one card per quad, 0–1 UV (V up), double-sided. Bend normals with tex.bendFoliageNormals(mesh, centre) for rounded crowns."}
	# bark: London plane scan for normal / roughness / detail, plus a soft world-space mottle
	for b in [["bark", ["#77705c", "#9b977c", "#bdb592"], 1.0, 0.7, 1.0], ["barkFicus", ["#7c7a74", "#8c8a83", "#96938b"], 0.5, 0.35, 0.9]]:
		var S: Dictionary = sets.bark_platanus
		var p := {"albedo_tex": S.c, "orh_tex": S.orh, "inv_tile": 1.0 / S.tile, "lum_mean": _lum_mean("bark_platanus"),
			"c0": hexc(b[1][0]), "c1": hexc(b[1][1]), "c2": hexc(b[1][2]), "mottle": b[2], "normal_scale": b[3], "rough_mul": b[4]}
		if S.n: p["normal_tex"] = S.n
		_put(b[0], _sm(b[0], "BARK", [] if LOW else ["NORMALMAP"], p))
		tile[b[0]] = S.tile
	pbr("hedge", "leafy_grass", {"target": "#3f5a2a", "tile": 0.8, "normal": 1.6, "macro": [0.25, 1.2]})

## rewrite foliage normals toward "outward from the crown centre" (amount 0..1) so cards shade like a volume.
## mesh: ArrayMesh (returns a new ArrayMesh with the same surface materials) or surface arrays (edited in place).
func bendFoliageNormals(mesh, center = null, amount := 0.75):
	if mesh is Array:
		_bend_arrays(mesh, center, amount); return mesh
	var am: ArrayMesh = mesh
	var out := ArrayMesh.new()
	var c = center
	if c == null: c = am.get_aabb().get_center()
	for s in am.get_surface_count():
		var arr := am.surface_get_arrays(s)
		_bend_arrays(arr, c, amount)
		out.add_surface_from_arrays(am.surface_get_primitive_type(s), arr)
		out.surface_set_material(s, am.surface_get_material(s))
	return out

func _bend_arrays(arr: Array, center, amount: float) -> void:
	var P: PackedVector3Array = arr[Mesh.ARRAY_VERTEX]
	var N: PackedVector3Array = arr[Mesh.ARRAY_NORMAL]
	var c := Vector3.ZERO
	if center is Vector3: c = center
	elif center is Array: c = Vector3(center[0], center[1], center[2])
	else:
		var bb := AABB(P[0], Vector3.ZERO)
		for p in P: bb = bb.expand(p)
		c = bb.get_center()
	for i in P.size():
		var v := (P[i] - c).normalized(); var q := N[i]
		if q.dot(v) < 0: q = -q   # double-sided cards: use the face side pointing outward
		N[i] = q.lerp(v, amount).normalized()
	arr[Mesh.ARRAY_NORMAL] = N

# ------------------------------------------------------------------ CARS
func _cars(A: Dictionary) -> void:
	var cp := StandardMaterial3D.new()
	cp.albedo_color = Color(1, 1, 1); cp.roughness = 0.38; cp.metallic = 0.25; cp.metallic_specular = 0.5
	cp.clearcoat_enabled = true; cp.clearcoat = 1.0; cp.clearcoat_roughness = 0.06; cp.vertex_color_use_as_albedo = true
	_put("carPaint", cp)
	_put("carGlass", _std(0x0c1216, 0.04, 0.0, 0.8))
	_put("tire", _std(0x18181a, 0.92))
	_put("chrome", _std(0xd8dce0, 0.1, 1.0))
	_put("plasticBlack", _std(0x1b1b1c, 0.62))
	# California-style 1990s plate, 0–1 UV over the whole plate (2:1)
	tex.plate = _gen_tex("plate.png")
	_put("plate", _sm("plate", "TEXCOL", _tc([]), {"map_tex": tex.plate, "rough": 0.45, "metal": 0.2}))
	atlas.plate = A.get("plate", {"cells": [[0, 0, 1, 1]], "aspect": 2})

func _std(color, rough: float, metal := 0.0, specular := 0.5) -> ShaderMaterial:
	return _sm("solid", "SOLID", [], {"color": hexc(color), "rough": rough, "metal": metal, "specular": specular})

## TEXCOL defines: the normal-map path exists on medium/high (use_normal switches it per material)
func _tc(d: Array) -> Array:
	return d if LOW else d + ["NORMALMAP"]

# ------------------------------------------------------------------ PEOPLE
func _people() -> void:
	_put("cloth", _sm("cloth", "TEXCOL", _tc([]), {"tiled": true, "use_normal": not LOW, "map_tex": _gen_tex("cloth.png"), "normal_tex": _gen_tex("cloth_n.png"), "uv_mul": Vector2(4, 4), "normal_scale": 0.6, "rough": 0.9}))
	tile.cloth = 0.25
	_put("denim", _sm("denim", "TEXCOL", _tc([]), {"tiled": true, "use_normal": not LOW, "map_tex": _gen_tex("denim.png"), "normal_tex": null if LOW else _gen_tex("denim_n.png"), "uv_mul": Vector2(4, 4), "normal_scale": 0.5, "rough": 0.88}))
	tile.denim = 0.25
	var sk := StandardMaterial3D.new(); sk.roughness = 0.55; sk.vertex_color_use_as_albedo = true
	sk.rim_enabled = true; sk.rim = 0.3; sk.rim_tint = 0.8   # stands in for the JS sheen (0.3, warm)
	_put("skin", sk)
	_put("hair", _std(0x2a2018, 0.5))
	_put("hairTint", _std(0xffffff, 0.5))
	_put("shoe", _std(0x1e1b19, 0.45))

# ------------------------------------------------------------------ signs at run time
## makeSignAtlas(entries, {width, cellH, seed}) → {material, texture, cells: [{u0, v0, u1, v1, aspect, text, key}]}
## entry = {key?: names key, text?: generic text, sub?: second line, aspect?: w/h, style: {bg, fg, kind: painted|vinyl|neon|awning}}
## (the flat form {key|text, sub, aspect, kind, bg, fg} works too). Text uses Godot's fonts; neon cells glow (emission map).
func makeSignAtlas(entries: Array, opts := {}) -> Dictionary:
	var W: int = int(opts.get("width", 1024)); var ch: int = int(opts.get("cellH", 128))
	if LOW: W >>= 1; ch >>= 1
	var items := []
	for e in entries:
		var st: Dictionary = {"kind": "painted", "bg": "#e8dfc8", "fg": "#7a2a1e"}
		st.merge(e.get("style", {}), true)
		for k in ["kind", "bg", "fg"]: if e.has(k): st[k] = e[k]
		var text := _name_of(String(e.key)) if e.get("key") != null else String(e.get("text", ""))
		var f := _font(st.kind)
		var tw := f.get_string_size(text, HORIZONTAL_ALIGNMENT_LEFT, -1, 100).x
		var aspect: float = e.get("aspect", clampf((tw / 100.0) * 0.62 + 0.6, 1.4, 8.0))
		items.append({"e": e, "text": text, "st": st, "font": f, "aspect": aspect})
	var pos := []; var rows := 0
	while true:
		pos.clear(); var x := 0; var y := 0
		for it in items:
			var w: int = min(W, int(round(ch * it.aspect)))
			if x + w > W: x = 0; y += ch
			pos.append(Vector3i(x, y, w)); x += w
		rows = y + ch
		if rows <= W or ch <= 16: break
		ch = int(floor(ch * 0.8))
	var H: int = max(ch, rows)
	var img := Image.create(W, H, false, Image.FORMAT_RGBA8); img.fill(Color(0, 0, 0, 1))
	var any_neon := items.any(func(it): return it.st.kind == "neon")
	var em: Image = null
	if any_neon:
		em = Image.create(W, H, false, Image.FORMAT_RGBA8); em.fill(Color(0, 0, 0, 1))
	for i in items.size():
		_draw_sign(img, em, items[i], pos[i].x, pos[i].y, pos[i].z, ch)
	var t := _image_texture(img)
	var m := _sm("signs", "TEXCOL", _tc([]), {"use_emission": any_neon, "map_tex": t, "rough": 0.75, "emissive_intensity": 1.0})
	if any_neon: m.set_shader_parameter("emission_tex", _image_texture(em))
	var ins := 0.75; var cells := []
	for i in items.size():
		var p: Vector3i = pos[i]
		cells.append({"u0": (p.x + ins) / W, "v0": 1.0 - (p.y + ch - ins) / H, "u1": (p.x + p.z - ins) / W, "v1": 1.0 - (p.y + ins) / H,
			"aspect": float(p.z) / ch, "text": items[i].text, "key": items[i].e.get("key")})
	return {"material": m, "texture": t, "cells": cells}

var _names_cache = null
func _name_of(key: String) -> String:
	if _names_cache == null:
		_names_cache = {}
		if ResourceLoader.exists("res://sim/names.gd"):
			var N = load("res://sim/names.gd")
			if N: _names_cache = {"script": N}
	var N = _names_cache.get("script")
	if N:
		for fn in ["nameOf", "name_of"]:
			if N.has_method(fn): return String(N.call(fn, key))
			var inst = N.new() if N.can_instantiate() else null
			if inst and inst.has_method(fn): return String(inst.call(fn, key))
	push_warning("[tex] makeSignAtlas: no sim/names.gd yet, sign shows its key: " + key)
	return key

var _fonts := {}
func _font(kind: String) -> Font:
	if _fonts.has(kind): return _fonts[kind]
	var f := SystemFont.new()
	match kind:
		"vinyl": f.font_names = PackedStringArray(["Arial Black", "Liberation Sans", "DejaVu Sans", "sans-serif"]); f.font_weight = 900
		"neon": f.font_names = PackedStringArray(["Brush Script MT", "Trebuchet MS", "DejaVu Serif", "serif"]); f.font_weight = 700
		_: f.font_names = PackedStringArray(["Georgia", "Times New Roman", "Liberation Serif", "DejaVu Serif", "serif"]); f.font_weight = 700
	f.fallbacks = [ThemeDB.fallback_font]
	_fonts[kind] = f
	return f

func _draw_sign(img: Image, em: Image, it: Dictionary, x0: int, y0: int, w: int, h: int) -> void:
	var st: Dictionary = it.st; var text: String = it.text; var f: Font = it.font
	var bg := hexc(st.bg); var fg := hexc(st.fg)
	var sub = it.e.get("sub")
	if st.kind == "neon":
		img.fill_rect(Rect2i(x0, y0, w, h), hexc(st.get("bg", "#141414")))
		var size := _fit(f, text, h * 0.55, w)
		_text(img, f, text, x0 + w / 2.0, y0 + h * 0.5, size, fg.lerp(Color.WHITE, 0.35))
		if em: _text(em, f, text, x0 + w / 2.0, y0 + h * 0.5, size, fg)
		return
	img.fill_rect(Rect2i(x0, y0, w, h), bg)
	if st.kind == "awning":
		var size := _fit(f, text.to_upper(), h * 0.5, w)
		_text(img, f, text.to_upper(), x0 + w / 2.0, y0 + h * 0.55, size, fg)
		if sub: _text(img, f, String(sub), x0 + w / 2.0, y0 + h * 0.85, size * 0.4, fg)
	elif st.kind == "vinyl":
		var size := _fit(f, text, h * 0.48, w)
		_text(img, f, text, x0 + w / 2.0, y0 + (h * 0.42 if sub else h * 0.5), size, fg)
		if sub: _text(img, _font("vinyl"), String(sub), x0 + w / 2.0, y0 + h * 0.8, h * 0.2, fg)
		for g in [Vector2(0.04, 0.12), Vector2(0.96, 0.12), Vector2(0.04, 0.88), Vector2(0.96, 0.88)]:
			var r := maxi(1, int(h * 0.035)); img.fill_rect(Rect2i(x0 + int(w * g.x) - r, y0 + int(h * g.y) - r, r * 2, r * 2), Color(0.6, 0.6, 0.6))
	else:   # painted: frame, drop shadow, letters
		var lw := maxi(1, int(h * 0.04)); var m := int(h * 0.07)
		for r in [Rect2i(x0 + m, y0 + m, w - 2 * m, lw), Rect2i(x0 + m, y0 + h - m - lw, w - 2 * m, lw), Rect2i(x0 + m, y0 + m, lw, h - 2 * m), Rect2i(x0 + w - m - lw, y0 + m, lw, h - 2 * m)]:
			img.fill_rect(r, fg)
		var size := _fit(f, text, h * 0.5, w)
		var cy := y0 + (h * 0.44 if sub else h * 0.5)
		_text(img, f, text, x0 + w / 2.0 + size * 0.04, cy + size * 0.04, size, Color(0, 0, 0, 0.25))
		_text(img, f, text, x0 + w / 2.0, cy, size, fg)
		if sub: _text(img, f, String(sub), x0 + w / 2.0, y0 + h * 0.76, size * 0.42, fg)
	# sun fade toward the top, grime toward the bottom
	var row := Image.create(w, 1, false, Image.FORMAT_RGBA8)
	for y in h:
		var t := float(y) / h
		var c := Color(1.0, 0.96, 0.88, lerpf(0.28, 0.08, t * 2.0)) if t < 0.5 else Color(0.157, 0.118, 0.078, lerpf(0.0, 0.22, (t - 0.5) * 2.0))
		row.fill(c); img.blend_rect(row, Rect2i(0, 0, w, 1), Vector2i(x0, y0 + y))

func _fit(f: Font, text: String, size: float, w: int) -> float:
	var tw := f.get_string_size(text, HORIZONTAL_ALIGNMENT_LEFT, -1, int(size)).x
	return size * (w * 0.86 / tw) if tw > w * 0.86 else size

var _glyph_pages := {}
## draw text centred at (cx, cy) into an Image by blitting the font's rasterised glyphs (no viewport needed)
func _text(img: Image, f: Font, text: String, cx: float, cy: float, size_f: float, col: Color) -> void:
	var size := maxi(6, int(size_f))
	var ts := TextServerManager.get_primary_interface()
	var sh := ts.create_shaped_text()
	ts.shaped_text_add_string(sh, text, f.get_rids(), size)
	var glyphs := ts.shaped_text_get_glyphs(sh)
	var width := ts.shaped_text_get_width(sh)
	var asc := ts.shaped_text_get_ascent(sh); var desc := ts.shaped_text_get_descent(sh)
	var pen := Vector2(cx - width / 2.0, cy + (asc - desc) / 2.0)
	var sz := Vector2i(size, 0)
	for g in glyphs:
		var fr: RID = g.font_rid
		if fr.is_valid() and g.index != 0:
			var tidx := ts.font_get_glyph_texture_idx(fr, sz, g.index)
			if tidx >= 0:
				var key := [fr, size, tidx]
				if not _glyph_pages.has(key): _glyph_pages[key] = ts.font_get_texture_image(fr, sz, tidx)
				var page: Image = _glyph_pages[key]
				var uv := ts.font_get_glyph_uv_rect(fr, sz, g.index)
				var off := ts.font_get_glyph_offset(fr, sz, g.index)
				var r := Rect2i(uv.position, uv.size)
				if page and r.size.x > 0 and r.size.y > 0:
					var gi := page.get_region(r)
					gi.convert(Image.FORMAT_LA8)
					var src := gi.get_data()
					var dst := PackedByteArray(); dst.resize(r.size.x * r.size.y * 4)
					var cr := int(col.r8); var cg := int(col.g8); var cb := int(col.b8)
					for i in r.size.x * r.size.y:
						dst[i * 4] = cr; dst[i * 4 + 1] = cg; dst[i * 4 + 2] = cb; dst[i * 4 + 3] = int(src[i * 2 + 1] * col.a)
					var gl := Image.create_from_data(r.size.x, r.size.y, false, Image.FORMAT_RGBA8, dst)
					img.blend_rect(gl, Rect2i(Vector2i.ZERO, r.size), Vector2i(pen + g.offset + off))
		pen.x += g.advance * g.repeat
	ts.free_rid(sh)

## Contract helper (the JS makeCanvasTexture): draw.call(img: Image, w, h) → mipmapped texture, compressed if possible
func makeCanvasTexture(w: int, h: int, draw: Callable, _opts := {}) -> Texture2D:
	var img := Image.create(w, h, false, Image.FORMAT_RGBA8)
	draw.call(img, w, h)
	return _image_texture(img)

func _image_texture(img: Image) -> Texture2D:
	img.generate_mipmaps()
	var fmt := -1
	if RenderingServer.has_os_feature("bptc") or RenderingServer.has_os_feature("s3tc"): fmt = Image.COMPRESS_S3TC
	elif RenderingServer.has_os_feature("etc2"): fmt = Image.COMPRESS_ETC2
	if fmt >= 0 and OS.has_feature("editor"):   # the compressors ship with the editor binary, not the export templates
		img.compress(fmt, Image.COMPRESS_SOURCE_SRGB)
	var t := ImageTexture.create_from_image(img)
	_owned.append(t); stats.textures += 1
	_gpu_bytes += img.get_data_size()
	return t

# ------------------------------------------------------------------ emissive strength (JS material.emissiveIntensity)
func set_emissive(m, k: float) -> void:
	var mm = mat.get_mat(m) if (m is String or m is StringName) else m
	if mm is ShaderMaterial: mm.set_shader_parameter("emissive_intensity", k)
	elif mm is StandardMaterial3D: mm.emission_energy_multiplier = k

## JS setEnvMap: Godot materials reflect the scene's sky / reflection probes; this only records the texture so
## finishing can put it on a PanoramaSkyMaterial (equirect, row 0 = up; three.js +X sits at u = 0.5).
func setEnvMap(t: Texture2D) -> void:
	envMap = t; tex.envMap = t

## free everything the library made
func dispose() -> void:
	mat._m.clear(); _tri.clear(); _tracks.clear(); _shaders.clear(); configs.clear()
	tex.clear(); sets.clear(); _owned.clear(); _glyph_pages.clear(); _fonts.clear()
	envMap = null

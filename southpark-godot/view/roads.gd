## Roads, sidewalks, the park and street furniture (layers 1–5, 7–9): Godot port of ../southpark/src/view/roads.mjs.
## Same layout data (ctx.layout), same geometry rules and section order as the JS module:
##   1 street grid (near streets from layout + one more ring out to FAR_EXTENT), cells, corners, curb ramps
##   2 South Park loop, stubs, gap lots, lots, far ground       3 markings (MARKINGS stop bars, crosswalks, ticks)
##   4 wear: patches, trenches, tar snakes, manholes, storm drains, puddles, gutter film
##   5 parking lots    6 park (lawn, soft dirt patches, paths, playground, benches, hedge, fountain)
##   7 trees (bark skeletons merged, leaf / twig cards as MultiMesh)   8 furniture   9 signals (lit heads)
## Meshes are built as plain arrays, authored counter-clockwise like three.js and flipped once at upload
## (Godot front faces are clockwise). One ArrayMesh surface per material ("bucket"); repeats are MultiMeshes.
## Materials: ctx.tex.mat.<name> (textures library; vertex/instance COLOR multiplies, so AO and tints are vertex
## colours as in JS). Without the library, placeholders of the same names are made from res://assets/textures.
## Own shader (ROADS_DECAL) only for what JS did with TSL here: contact AO, soft dirt patches, gutter film edge,
## and gutter / path strips that lie on another surface (depth pulled toward the eye: Godot has no polygon offset).
## Exports (node metadata): steam_vents [Vector3], manholes, driveways, curb_conflicts, stats.
extends Node3D

const RngLib = preload("res://sim/rng.gd")

## How far (m from the origin) the street grid and ground are drawn. Finishing should make its fog opaque by here.
const FAR_EXTENT := 600.0
const WORLD_EDGE := FAR_EXTENT
## far ground plane half-size (m): beyond the camera far plane (2000) from anywhere in the play area
const GROUND_EDGE := 2600.0
const CURB_W := 0.3
const GUTTER_W := 0.4
const CR := 3.0
const LINE_W := 0.1
const BAR_W := 0.45
const DASH := 3.0
const GAP := 9.0
const Y_MARK := 0.004
const Y_PATCH := 0.002
const Y_GUTTER := 0.0015
const TRACK_END := 3.6

var L                       # layout
var tex                     # textures library (or null)
var q := 2                  # 0 low, 1 medium, 2 high
var OFF := {}
var NO_WATER := false
var NO_DECALS := false
var NO_TREES := false
var rng
var HW: float; var SWALK: float; var LANE: float
var S: float; var RIN: float; var ROUT: float; var RP: float; var LAWN: float
var SHW: float; var SWW: float; var RF: float; var ZC: float
var stubCurbX: float; var wedgeEdge: float
var CTX_X: float; var CTX_Z: float
var buckets := {}
var bucket_v := {}
var mats := {}
var dips: Array = []
var lineDense := {}
var linePaint := {}
var corners: Array = []
var near: Array = []
var all_streets: Array = []
var XS: Array = []
var ZS: Array = []
var driveways: Array = []
var manholes: Array = []
var steam: Array = []
var drains: Array = []
var lamps: Array = []
var lens_mm: MultiMesh
var cam_node: Camera3D
var grass_mi: MeshInstance3D
var grass_maxR := 0.0
var drng
var DA := {}
var lamp_state := PackedInt32Array()
var flash := 0.0
var sig_offsets := PackedFloat32Array()
var stats := {}
var signs := {}             # makeSignAtlas result (or empty)
var sign_ids := []
var _manifest := {}

# ============================================================================ buckets
class Bucket:
	var name: String
	var P := PackedVector3Array()
	var N := PackedVector3Array()
	var U := PackedVector2Array()
	var C := PackedColorArray()
	var I := PackedInt32Array()
	func _init(n: String) -> void: name = n
	func vert(x: float, y: float, z: float, nx: float, ny: float, nz: float, u: float, v: float, ao = 1.0) -> int:
		var i := P.size()
		P.append(Vector3(x, y, z)); N.append(Vector3(nx, ny, nz)); U.append(Vector2(u, v))
		if ao is Color: C.append(ao)
		else: C.append(Color(ao, ao, ao, 1.0))
		return i
	func tri(a: int, b: int, c: int) -> void:  # auto-orient (CCW) to the stored vertex normals
		var f := (P[b] - P[a]).cross(P[c] - P[a])
		if f.dot(N[a] + N[b] + N[c]) < 0: I.append(a); I.append(c); I.append(b)
		else: I.append(a); I.append(b); I.append(c)
	func quad(a: int, b: int, c: int, d: int) -> void:
		tri(a, b, c); tri(a, c, d)
	## merge a primitive {p, n, u, i} (CCW) transformed by xf; tint = AO scalar or Color
	func geom(g: Dictionary, xf: Transform3D, tint = 1.0) -> void:
		var base := P.size()
		var nb := xf.basis.inverse().transposed()
		var col: Color = tint if tint is Color else Color(tint, tint, tint)
		var gp: PackedVector3Array = g.p; var gn: PackedVector3Array = g.n; var gu: PackedVector2Array = g.u
		for k in gp.size():
			P.append(xf * gp[k]); N.append((nb * gn[k]).normalized()); U.append(gu[k]); C.append(col)
		for k in g.i: I.append(base + k)

func B(name: String, v := {}) -> Bucket:
	var key := name + JSON.stringify(v)
	if not buckets.has(key):
		buckets[key] = Bucket.new(name); bucket_v[key] = v
	return buckets[key]

# ============================================================================ noise (same as JS)
static func hash1(n: float) -> float:
	var x := sin(n * 127.1 + 311.7) * 43758.5453
	return (x - floorf(x)) * 2.0 - 1.0
static func sm(t: float) -> float: return t * t * (3.0 - 2.0 * t)
static func noise1(x: float) -> float:
	var i := floorf(x); var f := x - i
	return hash1(i) + (hash1(i + 1) - hash1(i)) * sm(f)
static func noise2(x: float, z: float) -> float:
	var i := floorf(x); var j := floorf(z); var fx := sm(x - i); var fz := sm(z - j)
	var a := hash1(i * 57.3 + j * 113.9); var b := hash1((i + 1) * 57.3 + j * 113.9)
	var c := hash1(i * 57.3 + (j + 1) * 113.9); var d := hash1((i + 1) * 57.3 + (j + 1) * 113.9)
	return (a * (1 - fx) + b * fx) * (1 - fz) + (c * (1 - fx) + d * fx) * fz
func noisyRing(cx: float, cz: float, ra: float, rb: float, n: int, jit: float, ang: float, seed_: float) -> Array:
	var ca := cos(ang); var sa := sin(ang); var out := []
	for i in n:
		var a := float(i) / n * TAU
		var k := 1.0 + jit * (0.65 * noise1(seed_ + a * 1.3) + 0.35 * noise1(seed_ * 1.7 + a * 3.1))
		var x := cos(a) * ra * k; var z := sin(a) * rb * k
		out.append(Vector2(cx + x * ca - z * sa, cz + x * sa + z * ca))
	return out
func pathEdge(p: Dictionary, t: float, side: float) -> float:
	return p.width / 2 + 0.09 * noise1(t * 0.55 + side * 17 + p.width * 5) + 0.05 * noise1(t * 2.1 + side * 5) + 0.04

# ============================================================================ primitives (CCW, three.js conventions)
func SEG(n: int) -> int: return maxi(3, ceili(n * 0.6)) if q == 0 else n
static func M(x: float, y: float, z: float, ry := 0.0, sx := 1.0, sy := 1.0, sz := 1.0, rx := 0.0, rz := 0.0) -> Transform3D:
	var b := Basis.from_euler(Vector3(rx, ry, rz), EULER_ORDER_YXZ) * Basis.from_scale(Vector3(sx, sy, sz))
	return Transform3D(b, Vector3(x, y, z))
static func _g() -> Dictionary:
	return {"p": PackedVector3Array(), "n": PackedVector3Array(), "u": PackedVector2Array(), "i": PackedInt32Array()}
static func gxf(g: Dictionary, xf: Transform3D) -> Dictionary:
	var o := _g(); var nb := xf.basis.inverse().transposed()
	for k in g.p.size(): o.p.append(xf * g.p[k]); o.n.append((nb * g.n[k]).normalized()); o.u.append(g.u[k])
	o.i = g.i.duplicate()
	if xf.basis.determinant() < 0:
		for k in range(0, o.i.size(), 3):
			var t: int = o.i[k + 1]; o.i[k + 1] = o.i[k + 2]; o.i[k + 2] = t
	return o
static func gcat(gs: Array) -> Dictionary:
	var o := _g()
	for g in gs:
		var base: int = o.p.size()
		o.p.append_array(g.p); o.n.append_array(g.n); o.u.append_array(g.u)
		for k in g.i: o.i.append(base + k)
	return o
## box centred at (x, y, z), metre UVs per face
static func gbox(w: float, h: float, d: float, x := 0.0, y := 0.0, z := 0.0, ry := 0.0, rx := 0.0, rz := 0.0) -> Dictionary:
	var g := _g()
	var faces := [[Vector3(1, 0, 0), Vector3(0, 0, -1), Vector3(0, 1, 0), d, h, w], [Vector3(-1, 0, 0), Vector3(0, 0, 1), Vector3(0, 1, 0), d, h, w],
		[Vector3(0, 1, 0), Vector3(1, 0, 0), Vector3(0, 0, -1), w, d, h], [Vector3(0, -1, 0), Vector3(1, 0, 0), Vector3(0, 0, 1), w, d, h],
		[Vector3(0, 0, 1), Vector3(1, 0, 0), Vector3(0, 1, 0), w, h, d], [Vector3(0, 0, -1), Vector3(-1, 0, 0), Vector3(0, 1, 0), w, h, d]]
	for f in faces:
		var n: Vector3 = f[0]; var t: Vector3 = f[1]; var b: Vector3 = f[2]
		var c: Vector3 = n * f[5] / 2.0; var base: int = g.p.size()
		for st in [[-1, -1], [1, -1], [1, 1], [-1, 1]]:
			g.p.append(c + t * st[0] * f[3] / 2.0 + b * st[1] * f[4] / 2.0); g.n.append(n)
			g.u.append(Vector2((st[0] + 1) * f[3] / 2.0, (st[1] + 1) * f[4] / 2.0))
		g.i.append_array([base, base + 1, base + 2, base, base + 2, base + 3])
	if x != 0 or y != 0 or z != 0 or ry != 0 or rx != 0 or rz != 0: return gxf(g, M(x, y, z, ry, 1, 1, 1, rx, rz))
	return g
## tapered cylinder along +Y from y = 0 to h (rt top, rb bottom); circumference / metre UVs
static func gcylY(rt: float, rb: float, h: float, seg: int, open := false, theta0 := 0.0, theta_len := TAU) -> Dictionary:
	var g := _g(); var circ := PI * (rt + rb)
	var slope := (rb - rt) / h if h > 0 else 0.0
	for i in seg + 1:
		var a := theta0 + theta_len * i / seg; var sx := sin(a); var cz := cos(a)
		var n := Vector3(sx, slope, cz).normalized()
		g.p.append(Vector3(rb * sx, 0, rb * cz)); g.n.append(n); g.u.append(Vector2(circ * i / seg, 0))
		g.p.append(Vector3(rt * sx, h, rt * cz)); g.n.append(n); g.u.append(Vector2(circ * i / seg, h))
	for i in seg:
		var a := 2 * i
		g.i.append_array([a, a + 2, a + 3, a, a + 3, a + 1])
	if not open:
		for cap in [[h, rt, 1.0], [0.0, rb, -1.0]]:
			if cap[1] <= 0.0005: continue
			var c: int = g.p.size()
			g.p.append(Vector3(0, cap[0], 0)); g.n.append(Vector3(0, cap[2], 0)); g.u.append(Vector2(0, 0))
			for i in seg + 1:
				var a2 := theta0 + theta_len * i / seg
				g.p.append(Vector3(cap[1] * sin(a2), cap[0], cap[1] * cos(a2))); g.n.append(Vector3(0, cap[2], 0)); g.u.append(Vector2(cap[1] * sin(a2), cap[1] * cos(a2)))
			for i in seg:
				if cap[2] > 0: g.i.append_array([c, c + 1 + i, c + 2 + i])
				else: g.i.append_array([c, c + 2 + i, c + 1 + i])
	return g
func cyl(rt: float, rb: float, h: float, seg: int, x := 0.0, y := 0.0, z := 0.0, open := false) -> Dictionary:
	return gxf(gcylY(rt, rb, h, SEG(seg), open), M(x, y, z))
## tapered tube from p0 (radius r0) to p1 (radius r1)
func tube(p0: Vector3, p1: Vector3, r0: float, r1: float, seg := 6, open := true) -> Dictionary:
	var d := p1 - p0; var l := d.length()
	if l < 1e-5: return _g()
	var up := d / l
	var ref := Vector3.RIGHT if absf(up.dot(Vector3.UP)) > 0.99 else Vector3.UP
	var xa := ref.cross(up).normalized(); var za := xa.cross(up).normalized()
	var b := Basis(xa, up, za)
	if b.determinant() < 0: b = Basis(xa, up, -za)
	return gxf(gcylY(r1, r0, l, SEG(seg), open), Transform3D(b, p0))
## sphere part: theta from +Y down to theta_len
static func gsphere(r: float, ws: int, hs: int, theta_len := PI) -> Dictionary:
	var g := _g()
	for j in hs + 1:
		var th := theta_len * j / hs
		for i in ws + 1:
			var ph := TAU * i / ws
			var n := Vector3(sin(th) * sin(ph), cos(th), sin(th) * cos(ph))
			g.p.append(n * r); g.n.append(n); g.u.append(Vector2(float(i) / ws, float(j) / hs))
	for j in hs:
		for i in ws:
			var a := j * (ws + 1) + i; var b2 := a + ws + 1
			g.i.append_array([a, b2, b2 + 1, a, b2 + 1, a + 1])
	return g
## lathe around Y from [x, y] points (bottom to top)
static func glathe(pts: Array, seg: int) -> Dictionary:
	var g := _g()
	for i in seg + 1:
		var a := TAU * i / seg
		for k in pts.size():
			var p: Vector2 = pts[k]
			var t: Vector2 = (pts[mini(k + 1, pts.size() - 1)] - pts[maxi(k - 1, 0)]).normalized()
			var nr := Vector2(t.y, -t.x)
			g.p.append(Vector3(p.x * sin(a), p.y, p.x * cos(a))); g.n.append(Vector3(nr.x * sin(a), nr.y, nr.x * cos(a)).normalized())
			g.u.append(Vector2(float(i) / seg, p.y))
	var m := pts.size()
	for i in seg:
		for k in m - 1:
			var a2 := i * m + k; var b2 := a2 + m
			g.i.append_array([a2, a2 + 1, b2 + 1, a2, b2 + 1, b2])
	return g
## flat disc facing +Y, UVs 0–1 across it
static func gdisc(r: float, seg: int) -> Dictionary:
	var g := _g()
	g.p.append(Vector3.ZERO); g.n.append(Vector3.UP); g.u.append(Vector2(0.5, 0.5))
	for i in seg + 1:
		var a := TAU * i / seg
		g.p.append(Vector3(sin(a) * r, 0, cos(a) * r)); g.n.append(Vector3.UP); g.u.append(Vector2(0.5 + sin(a) / 2, 0.5 + cos(a) / 2))
	for i in seg: g.i.append_array([0, 1 + i, 2 + i])
	return g
## plane facing +Z, w × h centred, UV 0–1 with V up (three.js)
static func gplane(w: float, h: float, uv := Rect2(0, 0, 1, 1)) -> Dictionary:
	var g := _g()
	for st in [[-1, -1], [1, -1], [1, 1], [-1, 1]]:
		g.p.append(Vector3(st[0] * w / 2, st[1] * h / 2, 0)); g.n.append(Vector3(0, 0, 1))
		g.u.append(Vector2(uv.position.x + uv.size.x * (st[0] + 1) / 2.0, uv.position.y + uv.size.y * (st[1] + 1) / 2.0))
	g.i.append_array([0, 1, 2, 0, 2, 3])
	return g

# ============================================================================ materials
const SETS := {  # placeholder name → [set, target colour, roughness, metallic] (used only without the library)
	"asphalt": ["clean_asphalt", "#4f4d4b", 0.85, 0.0], "asphaltWorn": ["asphalt_02", "#55524f", 0.85, 0.0],
	"asphaltPatch": ["tarred_gravel", "#38383a", 0.75, 0.0], "asphaltPatchLight": ["tarred_gravel", "#66635e", 0.9, 0.0],
	"sidewalk": ["brushed_concrete_03", "#ada89d", 0.9, 0.0], "curb": ["brushed_concrete_03", "#b5b0a5", 0.9, 0.0],
	"gutter": ["brushed_concrete_03", "#77726a", 0.75, 0.0], "concrete": ["brushed_concrete_03", "#9a958b", 0.9, 0.0],
	"lotPaving": ["cracked_concrete", "#8d887e", 0.9, 0.0], "lawn": ["leafy_grass", "#6e8c48", 1.0, 0.0],
	"lawnDry": ["leafy_grass", "#8a8a52", 1.0, 0.0], "hedge": ["leafy_grass", "#3f5a2a", 1.0, 0.0],
	"path": ["stadium_limestone_gravel_floor", "#b8a27c", 0.95, 0.0], "bark": ["bark_platanus", "#8a8070", 0.95, 0.0],
	"barkFicus": ["bark_platanus", "#6f6a62", 0.95, 0.0], "metalPaint": ["painted_metal_shutter", "#5a6a5e", 0.6, 0.2],
	"trim": ["white_planks_clean", "#ece6d8", 0.8, 0.0], "wood": ["white_planks_clean", "#6b4a30", 0.85, 0.0],
}
const PLAIN := {
	"metalDark": ["#2b2d30", 0.55, 0.3], "metalPole": ["#8a8e8c", 0.45, 0.55], "signalHousing": ["#2f3a2e", 0.6, 0.2],
	"paintGreen": ["#2f4a35", 0.6, 0.1], "paintRed": ["#9a2a22", 0.6, 0.1], "paintBlue": ["#2b4a7a", 0.6, 0.1], "paintYellow": ["#d9b440", 0.6, 0.1],
	"glass": ["#2a3640", 0.08, 0.2], "markWhite": ["#ece9e0", 0.7, 0.0], "crosswalk": ["#f0eee6", 0.7, 0.0],
	"manhole": ["#3a3836", 0.55, 0.6], "stormDrain": ["#1a1a1a", 0.6, 0.5], "streetLamp": ["#ffb15a", 0.2, 0.0], "signalLamp": ["#ffffff", 0.3, 0.0],
}

func _lib(name: String):
	if tex == null: return null
	var m = tex.get("mat")
	if m == null or not m.has_method("has"): return null
	return m.get_mat(name) if m.has(name) else null

func _set_tex(setid: String, file: String) -> Texture2D:
	var p := "res://assets/textures/%s/%s" % [setid, file]
	return load(p) if ResourceLoader.exists(p) else null
func _set_tile(setid: String) -> float:
	return float(_manifest.get("sets", {}).get(setid, {}).get("tile", 2.0))

## library material (COLOR multiplies, so vertex AO / tints just work), else a StandardMaterial3D placeholder
func mat(name: String) -> Material:
	if mats.has(name): return mats[name]
	var m: Material = _lib(name)
	if m == null:
		var s3 := StandardMaterial3D.new()
		s3.resource_name = name
		s3.vertex_color_use_as_albedo = true
		if SETS.has(name):
			var s: Array = SETS[name]
			s3.albedo_texture = _set_tex(s[0], "c.jpg")
			var mean: Array = _manifest.get("sets", {}).get(s[0], {}).get("meanPacked", [0.35, 0.35, 0.35])
			var tgt := Color(s[1])
			s3.albedo_color = Color(clampf(tgt.r / mean[0], 0, 2.2), clampf(tgt.g / mean[1], 0, 2.2), clampf(tgt.b / mean[2], 0, 2.2))
			var n := _set_tex(s[0], "n.png")
			if n != null: s3.normal_enabled = true; s3.normal_texture = n; s3.normal_scale = 0.8
			var orh := _set_tex(s[0], "orh.png")
			if orh != null: s3.roughness_texture = orh; s3.roughness_texture_channel = BaseMaterial3D.TEXTURE_CHANNEL_GREEN
			s3.roughness = s[2]; s3.metallic = s[3]
			var tile := _set_tile(s[0])
			if name == "lawnDry": tile = 2.3
			if name == "hedge": tile = 0.8
			if name in ["asphaltPatch", "asphaltPatchLight", "manhole", "stormDrain"]: tile = 1.0
			s3.uv1_scale = Vector3(1.0 / tile, 1.0 / tile, 1.0)
			s3.texture_filter = BaseMaterial3D.TEXTURE_FILTER_LINEAR_WITH_MIPMAPS_ANISOTROPIC
		elif PLAIN.has(name):
			var p: Array = PLAIN[name]
			s3.albedo_color = Color(p[0]); s3.roughness = p[1]; s3.metallic = p[2]
			if name in ["streetLamp", "signalLamp"]:
				s3.emission_enabled = true; s3.emission = Color(p[0]) * 0.3; s3.emission_energy_multiplier = 1.0
				if name == "signalLamp": s3.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
		else:
			s3.albedo_color = Color(0.6, 0.6, 0.6)
		m = s3
	mats[name] = m
	return m

## white-based clone of the library's painted steel: the four paints (and on low metalPaint + trim) share one
## draw, colour per vertex (JS paintVC)
func paintVC_mat() -> Material:
	if mats.has("paintVC"): return mats["paintVC"]
	var lib = _lib("paintGreen")
	var m: Material
	if lib is ShaderMaterial:
		m = lib.duplicate(); m.set_shader_parameter("color", Color.WHITE); m.set_shader_parameter("rust", 0.18)
	else:
		var s3 := StandardMaterial3D.new(); s3.vertex_color_use_as_albedo = true; s3.roughness = 0.55; s3.metallic = 0.15
		m = s3
	m.resource_name = "paintVC"
	mats["paintVC"] = m
	return m
func _base_color(name: String) -> Color:
	var lib = _lib(name)
	if lib is ShaderMaterial:
		var c = lib.get_shader_parameter("color")
		if c is Color: return c
		if c is Vector3: return Color(c.x, c.y, c.z)
	if name == "metalPaint": return Color("#5a6a5e")
	if name == "trim": return Color("#ece6d8")
	return Color(PLAIN[name][0]) if PLAIN.has(name) else Color(0.7, 0.7, 0.7)

const DECAL_SHADER := """
shader_type spatial;
render_mode cull_back, %s;
uniform sampler2D albedo_tex : source_color, filter_linear_mipmap_anisotropic, repeat_enable;
uniform bool use_tex = false;
uniform vec4 tint : source_color = vec4(1.0);
uniform vec3 tint_lin = vec3(1.0);   // linear tint from the library recipe (texture × tint, as its PBR shader)
uniform bool lin_tint = false;
uniform float uv_scale = 1.0;
uniform float rough = 0.85;
uniform float bias = 0.0006;   // pulls the surface toward the eye by this fraction of its distance (Godot has no polygon offset)
uniform int mode = 0;          // 0 opaque (colour = AO), 1 contact AO (radial; colour.r = strength), 2 soft dirt patch
                               // (colour.r = AO, colour.g = alpha, noisy rim), 3 gutter film (colour.r = across, colour.g = strength)
                               // 4 puddle (UV-radial noisy edge)
varying vec3 wpos;
// Compatibility hands over sRGB texels / source_color uniforms and takes ALBEDO as sRGB: work linear on both (as the library)
#if CURRENT_RENDERER == RENDERER_COMPATIBILITY
vec3 sp_lin(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 sp_out(vec3 c) { c = max(c, vec3(0.0)); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
#else
vec3 sp_lin(vec3 c) { return c; }
vec3 sp_out(vec3 c) { return c; }
#endif
float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
	return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
void vertex() {
	wpos = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
	vec4 v = MODELVIEW_MATRIX * vec4(VERTEX, 1.0);
	v.xyz *= (1.0 - bias);
	POSITION = PROJECTION_MATRIX * v;
}
void fragment() {
	vec3 c = lin_tint ? tint_lin : sp_lin(tint.rgb);
	if (use_tex) c *= sp_lin(texture(albedo_tex, vec2(UV.x, -UV.y) * uv_scale).rgb);
	float a = 1.0;
	float r = rough;
	if (mode == 0) { c *= COLOR.rgb; }
	else if (mode == 1) { float d = length(UV - 0.5) * 2.0; a = pow(1.0 - smoothstep(0.1, 1.0, d), 1.6) * COLOR.r; }
	else if (mode == 2) { float n = vnoise(wpos.xz * 1.3) * 0.6 + vnoise(wpos.xz * 4.1) * 0.4 - 0.5;
		a = smoothstep(0.02, 0.6, COLOR.g + n * 0.7); c *= COLOR.r; }
	else if (mode == 3) { a = clamp(tint.a * COLOR.g, 0.0, 1.0) * (1.0 - smoothstep(0.75, 1.0, COLOR.r)); r = mix(0.14, 0.35, COLOR.r); }
	else { float n = vnoise(wpos.xz * 2.3) * 0.6 + vnoise(wpos.xz * 7.0) * 0.4 - 0.5;
		a = tint.a * (1.0 - smoothstep(0.25, 0.5, length(UV - 0.5) + n * 0.12)); r = 0.05; }
	ALBEDO = sp_out(c);
	ROUGHNESS = r;
	if (mode >= 3) SPECULAR = 0.6;
	if (mode != 0) ALPHA = a;
}
"""
var _shaders := {}
func decal_mat(key: String, setid := "", color := Color.WHITE, rough := 0.85, bias := 0.0006, mode := 0, uv_scale := 0.0, libname := "") -> Material:
	if mats.has("decal:" + key): return mats["decal:" + key]
	var transparent := mode != 0
	var skey := "t" if transparent else "o"
	if not _shaders.has(skey):
		var sh := Shader.new()
		sh.code = DECAL_SHADER % ("blend_mix, depth_draw_never" if transparent else "depth_draw_opaque")
		_shaders[skey] = sh
	var m := ShaderMaterial.new()
	m.shader = _shaders[skey]; m.resource_name = key
	var lib = _lib(libname) if libname != "" else null
	if lib is ShaderMaterial and lib.get_shader_parameter("albedo_tex") != null and lib.get_shader_parameter("tint") is Vector3:
		m.set_shader_parameter("albedo_tex", lib.get_shader_parameter("albedo_tex")); m.set_shader_parameter("use_tex", true)
		m.set_shader_parameter("tint_lin", lib.get_shader_parameter("tint")); m.set_shader_parameter("lin_tint", true)
		var it = lib.get_shader_parameter("inv_tile")
		uv_scale = float(it) if it != null else uv_scale
		setid = ""
	if setid != "":
		var t := _set_tex(setid, "c.jpg")
		if t != null:
			m.set_shader_parameter("albedo_tex", t); m.set_shader_parameter("use_tex", true)
			if uv_scale == 0.0: uv_scale = 1.0 / _set_tile(setid)
			var mean: Array = _manifest.get("sets", {}).get(setid, {}).get("meanPacked", [0.35, 0.35, 0.35])
			color = Color(color.r / mean[0], color.g / mean[1], color.b / mean[2], color.a)
	m.set_shader_parameter("tint", color)
	m.set_shader_parameter("rough", rough)
	m.set_shader_parameter("bias", bias)
	m.set_shader_parameter("mode", mode)
	m.set_shader_parameter("uv_scale", uv_scale if uv_scale != 0.0 else 1.0)
	if transparent: m.render_priority = 1
	mats["decal:" + key] = m
	return m

func material_for(name: String, v: Dictionary) -> Material:
	match name:
		"gutter": return decal_mat("gutter", "brushed_concrete_03", Color("#77726a"), 0.75, 0.0004, 0, 0.0, "gutter")
		"path": return decal_mat("path", "stadium_limestone_gravel_floor", Color("#b8a27c"), 0.95, 0.0006, 0, 0.0, "path")
		"contact": return decal_mat("contact", "", Color(0.025, 0.022, 0.018), 1.0, 0.0016, 1)
		"lawnDrySoft": return decal_mat("lawnDrySoft", "leafy_grass", Color("#8a8a52"), 1.0, 0.0005, 2, 1.0 / 2.3, "lawnDry")
		"gutterFilm": return decal_mat("gutterFilm", "", Color(0.051, 0.063, 0.071, 0.8), 0.2, 0.0009, 3)
		"puddle":
			var lp = _lib("puddle")
			return lp if lp != null else decal_mat("puddle", "", Color(0.11, 0.11, 0.105, 0.9), 0.05, 0.0018, 4)
		"paintVC": return paintVC_mat()
		"asphaltTracks":
			if tex != null and tex.has_method("asphaltTracks"): return tex.asphaltTracks("asphalt", v.tracks)
			return mat("asphalt")
		"signs": return signs.material if signs.has("material") else mat("paintRed")
		_: return mat(name)

# ============================================================================ build
func build(ctx: Dictionary) -> void:
	var t0 := Time.get_ticks_msec()
	L = ctx.layout
	tex = ctx.get("tex")
	q = {"low": 0, "medium": 1}.get(ctx.get("quality", "high"), 2)
	OFF = ctx.get("off", {})
	cam_node = ctx.get("camera")
	drng = RngLib.makeRng("roads-decal" + str(L.seed))
	NO_WATER = OFF.has("water"); NO_DECALS = OFF.has("decals"); NO_TREES = OFF.has("trees")
	rng = RngLib.makeRng("roads" + str(L.seed))
	var mf := FileAccess.open("res://assets/textures/manifest.json", FileAccess.READ)
	if mf: _manifest = JSON.parse_string(mf.get_as_text()); mf.close()
	HW = L.STREET.halfWidth; SWALK = L.STREET.sidewalk; LANE = L.STREET.lane
	S = L.SP.straightHalf; RIN = L.SP.innerCurb; ROUT = L.SP.outerCurb; RP = L.SP.property; LAWN = L.SP.lawn
	SHW = L.SP.stub.roadHalf; SWW = L.SP.stub.walkHalf; RF = L.SP.outerWalk; ZC = SHW + RF
	stubCurbX = absf(L.streetById.second.at) - HW
	wedgeEdge = -INF
	for l in L.lots:
		if l.street == "southpark": wedgeEdge = maxf(wedgeEdge, l.x1)
	CTX_X = L.BLOCK.x + 2 * L.STREET.propertyOffset; CTX_Z = L.BLOCK.z + 2 * L.STREET.propertyOffset
	if tex != null and tex.has_method("makeSignAtlas"):
		sign_ids = ["stop", "phone", "newsA", "newsB", "newsC", "newsD"]
		signs = tex.makeSignAtlas([
			{"text": "STOP", "aspect": 1, "style": {"kind": "painted", "bg": "#b3241c", "fg": "#f4f1e8"}},
			{"text": "TELEPHONE", "aspect": 3, "style": {"kind": "painted", "bg": "#1f4f8f", "fg": "#f4f1e8"}},
			{"text": "NEWS", "style": {"kind": "painted", "bg": "#efe9da", "fg": "#1b1b1b"}},
			{"text": "WEEKLY", "style": {"kind": "painted", "bg": "#c8281e", "fg": "#f4f1e8"}},
			{"text": "APARTMENTS", "style": {"kind": "painted", "bg": "#f2d24a", "fg": "#1f2a5a"}},
			{"text": "JOBS", "style": {"kind": "painted", "bg": "#2a5a9a", "fg": "#f4f1e8"}}], {"width": 512, "cellH": 96, "seed": "roads"})

	_section_curbs()
	_section_streets()
	_section_south_park()
	_section_markings()
	_section_wear()
	_section_parking_lots()
	_section_dressing()
	_section_park()
	if not NO_TREES: _section_trees()
	if q > 0 and not OFF.has("grass"): _build_grass()
	else: trees = L.park.trees
	_section_furniture()
	_section_signals()
	_curb_conflicts()
	_finalize()
	if not ResourceLoader.exists("res://view/finishing.gd"): _preview_light()
	var vents := []
	for s in steam: vents.append(Vector3(s.x, s.y, s.z))
	set_meta("steam_vents", vents)
	set_meta("manholes", manholes)
	set_meta("driveways", driveways)
	stats["build_ms"] = Time.get_ticks_msec() - t0
	set_meta("stats", stats)
	print("[roads] %d meshes, %d tris, build %d ms (%s)" % [stats.meshes, stats.tris_total, stats.build_ms, ["low", "medium", "high"][q]])

## Preview only, for when finishing.gd does not exist yet: a low sun and a sky. Never added once finishing is in.
func _preview_light() -> void:
	var sun := DirectionalLight3D.new()
	sun.rotation = Vector3(deg_to_rad(-22), deg_to_rad(-135), 0)
	sun.light_color = Color(1.0, 0.86, 0.68); sun.light_energy = 1.6; sun.shadow_enabled = true
	add_child(sun)
	var env := Environment.new(); var sky := Sky.new(); sky.sky_material = ProceduralSkyMaterial.new()
	env.sky = sky; env.background_mode = Environment.BG_SKY; env.ambient_light_source = Environment.AMBIENT_SOURCE_SKY
	var we := WorldEnvironment.new(); we.environment = env
	add_child(we)

# ============================================================================ helpers on lines / frames
func dep(x: float, z: float) -> float:
	var best := 0.0
	for d in dips:
		var qx: float = x - d.px; var qz: float = z - d.pz
		var t := absf(qx * d.tx + qz * d.tz)
		if t > d.half + d.flare: continue
		var u: float = qx * d.dx + qz * d.dz
		if u > d.run: continue
		u = maxf(u, 0.0)
		var fa: float = 1.0 if t < d.half else 1.0 - (t - d.half) / d.flare
		fa = fa * fa * (3 - 2 * fa)
		var v: float = d.depth * fa * (1 - u / d.run)
		if v > best: best = v
	return best
func lid(axis: String, c: float) -> String: return axis + ":" + ("%.2f" % c)
func addDense(id: String, a0: float, a1: float) -> void:
	if not lineDense.has(id): lineDense[id] = []
	lineDense[id].append([a0, a1])
func addPaint(id: String, a0: float, a1: float, name: String) -> void:
	if not linePaint.has(id): linePaint[id] = []
	linePaint[id].append({"a0": a0, "a1": a1, "name": name})
## straight line frame: axis 'x' runs along x at z = c; offsets go toward n (±1) across
func frame(axis: String, c: float, n: float) -> Dictionary:
	return {"id": lid(axis, c), "axis": axis, "c": c, "n": n, "nrm": Vector2(0, n) if axis == "x" else Vector2(n, 0)}
func fpt(f: Dictionary, a: float, off: float) -> Vector2:
	return Vector2(a, f.c + f.n * off) if f.axis == "x" else Vector2(f.c + f.n * off, a)
func alongSamples(f: Dictionary, a0: float, a1: float, step := 30.0) -> Array:
	var s := {a0: true, a1: true}
	var n := ceili((a1 - a0) / step)
	for i in range(1, n): s[a0 + (a1 - a0) * i / n] = true
	for d in lineDense.get(f.id, []):
		var a: float = maxf(a0, d[0])
		while a <= minf(a1, d[1]): s[a] = true; a += 0.45
	for p in linePaint.get(f.id, []):
		if p.a0 > a0 and p.a0 < a1: s[p.a0] = true
		if p.a1 > a0 and p.a1 < a1: s[p.a1] = true
	var out := s.keys(); out.sort()
	return out
func linePts(f: Dictionary, as_: Array) -> Array:
	var out := []
	for a in as_:
		var p := fpt(f, a, 0)
		out.append({"x": p.x, "z": p.y, "nx": f.nrm.x, "nz": f.nrm.y, "a": a})
	return out
func arcPts(cx: float, cz: float, r: float, a0: float, a1: float, outward: bool, step := 0.5) -> Array:
	var n := maxi(3, ceili(absf(a1 - a0) * r / step)); var pts := []
	for i in n + 1:
		var a := a0 + (a1 - a0) * i / n; var c := cos(a); var s := sin(a)
		pts.append({"x": cx + r * c, "z": cz + r * s, "nx": c if outward else -c, "nz": s if outward else -s, "a": r * absf(a - a0)})
	return pts
func curbY(x: float, z: float) -> float: return L.H.sidewalk - dep(x, z)

# curb profile: [off, top offset (−99 = road level), normal across, normal up, AO]
const CURB_PROFILE := [[-0.3, 0.0, 0.0, 1.0, 1.0], [-0.05, 0.0, 0.0, 1.0, 1.0], [-0.016, -0.01, 0.6, 0.8, 1.0], [0.0, -0.04, 1.0, 0.15, 0.95], [0.008, -99.0, 1.0, 0.0, 0.62]]
const CURB_PAINT := {"paintRed": [0.95, 0.24, 0.18], "paintYellow": [1.05, 0.82, 0.32], "paintGreen": [0.42, 0.66, 0.44]}
func curbStrip(b: Bucket, pts: Array, tint = null) -> void:
	var rows := []
	for p in pts:
		var top: float = L.H.curb - dep(p.x - p.nx * 0.1, p.z - p.nz * 0.1)
		var v := 0.0; var prev := Vector2.INF; var row := []
		for pr in CURB_PROFILE:
			var off: float = pr[0]
			var y: float = 0.0 if pr[1] < -50 else (maxf(0.006, top + pr[1]) if pr[0] == 0.0 else top + pr[1])
			if prev != Vector2.INF: v += Vector2(off - prev.x, y - prev.y).length()
			prev = Vector2(off, y)
			var l := Vector2(pr[2], pr[3]).length()
			var ao: float = pr[4]
			var col = Color(tint[0] * ao, tint[1] * ao, tint[2] * ao) if tint != null else ao
			row.append(b.vert(p.x + p.nx * off, y, p.z + p.nz * off, p.nx * pr[2] / l, pr[3] / l, p.nz * pr[2] / l, p.a, v, col))
		rows.append(row)
	for i in rows.size() - 1:
		for j in CURB_PROFILE.size() - 1: b.quad(rows[i][j], rows[i + 1][j], rows[i + 1][j + 1], rows[i][j + 1])
## cols: [[off, ao]]; yf: Callable(x, z) → y, or a float
func flatStrip(b: Bucket, pts: Array, cols: Array, yf, world_uv := true) -> void:
	var rows := []
	for p in pts:
		var row := []
		for c in cols:
			var x: float = p.x + p.nx * c[0]; var z: float = p.z + p.nz * c[0]
			var y: float = yf.call(x, z) if yf is Callable else yf
			row.append(b.vert(x, y, z, 0, 1, 0, x if world_uv else p.a, z if world_uv else c[0], c[1]))
		rows.append(row)
	for i in rows.size() - 1:
		for j in cols.size() - 1: b.quad(rows[i][j], rows[i + 1][j], rows[i + 1][j + 1], rows[i][j + 1])
func walkCols(w: float, wallAO := true) -> Array:
	var raw := [[-w, 0.7], [-w + 0.35, 0.9], [-w + 0.9, 1.0], [-1.4, 1.0], [-0.9, 1.0], [-0.6, 1.0], [-CURB_W, 1.0]]
	var out := [raw[0]]
	for i in range(1, raw.size()):
		if raw[i][0] > out[-1][0] + 0.05: out.append(raw[i])
	if not wallAO: out[0] = [out[0][0], 1.0]; out[1] = [out[1][0], 1.0]
	return out
const GUTTER_COLS := [[0.008, 0.5], [0.4, 1.0]]
func curbLine(f: Dictionary, a0: float, a1: float) -> void:
	if a1 <= a0: return
	var as_ := alongSamples(f, a0, a1)
	var paints: Array = linePaint.get(f.id, [])
	var cb := B("curb")
	var run := [as_[0]]; var runTint = null
	for i in as_.size() - 1:  # one profile ribbon per paint interval (not per sample pair)
		var mid: float = (as_[i] + as_[i + 1]) / 2
		var tint = null
		for p in paints:
			if mid > p.a0 and mid < p.a1: tint = CURB_PAINT[p.name]; break
		if tint != runTint and run.size() > 1:
			curbStrip(cb, linePts(f, run), runTint); run = [as_[i]]
		runTint = tint
		run.append(as_[i + 1])
	if run.size() > 1: curbStrip(cb, linePts(f, run), runTint)
	flatStrip(B("gutter"), linePts(f, as_), GUTTER_COLS, Y_GUTTER)
func walkBand(f: Dictionary, a0: float, a1: float, w: float, wallAO := true) -> void:
	if a1 <= a0: return
	var E: float = L.STREET_EXTENT
	var farLine := absf(f.c) > E
	var cheap := [[-w, 0.75], [-w + 0.4, 0.92], [-CURB_W, 1.0]]
	if not farLine and (a0 < -E or a1 > E):
		var e0 := maxf(a0, -E); var e1 := minf(a1, E)
		if a0 < e0: flatStrip(B("sidewalk"), linePts(f, [a0, e0]), cheap, curbY)
		if a1 > e1: flatStrip(B("sidewalk"), linePts(f, [e1, a1]), cheap, curbY)
		if e1 > e0: walkBand(f, e0, e1, w, wallAO)
		return
	if farLine: flatStrip(B("sidewalk"), linePts(f, alongSamples(f, a0, a1, 80)), cheap, curbY); return
	flatStrip(B("sidewalk"), linePts(f, alongSamples(f, a0, a1)), walkCols(w, wallAO), curbY)
func curbArc(cx: float, cz: float, r: float, a0: float, a1: float, outward: bool) -> Array:
	var pts := arcPts(cx, cz, r, a0, a1, outward, 0.4 if q else 0.7)
	curbStrip(B("curb"), pts)
	flatStrip(B("gutter"), pts, GUTTER_COLS, Y_GUTTER)
	return pts
func fanFill(b: Bucket, P: Vector2, bnd: Array, aoP := 0.72, simple := false) -> void:
	var ts := [0.0, 1.0] if simple else [0.0, 0.4, 0.7, 0.85, 0.95, 1.0]
	var rows := []
	for bp in bnd:
		var row := []
		for t in ts:
			var x: float = P.x + (bp.x - P.x) * t; var z: float = P.y + (bp.y - P.y) * t
			row.append(b.vert(x, curbY(x, z), z, 0, 1, 0, x, z, aoP if t < 0.01 else (0.93 if t < 0.5 else 1.0)))
		rows.append(row)
	for i in rows.size() - 1:
		for j in ts.size() - 1: b.quad(rows[i][j], rows[i + 1][j], rows[i + 1][j + 1], rows[i][j + 1])
func flatPoly(b: Bucket, pts: Array, y, aoFn = null) -> void:
	var tris := Geometry2D.triangulate_polygon(PackedVector2Array(pts))
	var base := []
	for p in pts:
		var yy: float = y.call(p.x, p.y) if y is Callable else y
		base.append(b.vert(p.x, yy, p.y, 0, 1, 0, p.x, p.y, aoFn.call(p.x, p.y) if aoFn != null else 1.0))
	for k in range(0, tris.size(), 3): b.tri(base[tris[k]], base[tris[k + 1]], base[tris[k + 2]])
func rectXZ(b: Bucket, x0: float, x1: float, z0: float, z1: float, y: float, ao := 1.0) -> void:
	var a := b.vert(x0, y, z0, 0, 1, 0, x0, z0, ao); var c := b.vert(x1, y, z0, 0, 1, 0, x1, z0, ao)
	var d := b.vert(x1, y, z1, 0, 1, 0, x1, z1, ao); var e := b.vert(x0, y, z1, 0, 1, 0, x0, z1, ao)
	b.quad(a, c, d, e)
func oquad(b: Bucket, cx: float, cz: float, tx: float, tz: float, hl: float, hw: float, y: float, unit := false, ao = 1.0) -> void:
	var nx := -tz; var nz := tx; var v := []
	for st in [[-1, -1], [1, -1], [1, 1], [-1, 1]]:
		var x: float = cx + tx * hl * st[0] + nx * hw * st[1]; var z: float = cz + tz * hl * st[0] + nz * hw * st[1]
		v.append(b.vert(x, y, z, 0, 1, 0, (st[0] + 1) / 2.0 if unit else x, (st[1] + 1) / 2.0 if unit else z, ao))
	b.quad(v[0], v[1], v[2], v[3])
func fan(b: Bucket, pts: Array, y: float, aoC := 1.0, aoE := 1.0) -> void:
	var c := Vector2.ZERO
	for p in pts: c += p
	c /= pts.size()
	var ci := b.vert(c.x, y, c.y, 0, 1, 0, c.x, c.y, aoC)
	var ring := []
	for p in pts: ring.append(b.vert(p.x, y, p.y, 0, 1, 0, p.x, p.y, aoE))
	for i in ring.size(): b.tri(ci, ring[i], ring[(i + 1) % ring.size()])
func disc(b: Bucket, x: float, z: float, r: float, y: float, n := 14) -> void:
	var c := b.vert(x, y, z, 0, 1, 0, 0.5, 0.5); var ring := []
	for i in n:
		var a := float(i) / n * TAU
		ring.append(b.vert(x + cos(a) * r, y, z + sin(a) * r, 0, 1, 0, 0.5 + cos(a) / 2, 0.5 + sin(a) / 2))
	for i in n: b.tri(c, ring[i], ring[(i + 1) % n])
func contact(x: float, z: float, r: float, k := 0.5, ang := 0.0, stretch := 1.0) -> void:
	if NO_DECALS: return
	var y: float = L.groundHeight(x, z) + 0.006
	var tx := cos(ang); var tz := sin(ang); var nx := -tz; var nz := tx; var v := []
	var b := B("contact")
	for st in [[-1, -1], [1, -1], [1, 1], [-1, 1]]:
		v.append(b.vert(x + tx * r * stretch * st[0] + nx * r * st[1], y, z + tz * r * stretch * st[0] + nz * r * st[1], 0, 1, 0, (st[0] + 1) / 2.0, (st[1] + 1) / 2.0, k))
	b.quad(v[0], v[1], v[2], v[3])
## damp low spot: soft-edged darkening (contact material, radial falloff) shaped by noise
func wetPatch(cx: float, cz: float, tx: float, tz: float, hl: float, hw: float) -> void:
	if NO_WATER or NO_DECALS: return
	var ring := noisyRing(cx, cz, hl * 1.15, hw * 1.15, 14, 0.25, atan2(tz, tx), cx * 0.3 + cz * 0.7)
	var y: float = L.groundHeight(cx, cz) + 0.005; var k: float = 0.4 + 0.15 * rng.next()
	var b := B("contact")
	var c := b.vert(cx, y, cz, 0, 1, 0, 0.5, 0.5, k); var rim := []
	for p in ring: rim.append(b.vert(p.x, y, p.y, 0, 1, 0, 0.5, 1.0, k))
	for i in rim.size(): b.tri(c, rim[i], rim[(i + 1) % rim.size()])

# a model = [[bucketName, prim, variant?]]; placed with a heading (model faces +Z)
const PAINTS := ["paintRed", "paintBlue", "paintYellow", "paintGreen"]
func bucketFor(name: String, v := {}) -> Array:
	if name in PAINTS or (q == 0 and name in ["metalPaint", "trim"]):
		return [B("paintVC", v), _base_color(name)]
	return [B(name, v), 1.0]
func place(model: Array, x: float, y: float, z: float, h := 0.0, s := 1.0) -> void:
	var m := M(x, y, z, h, s, s, s)
	for part in model:
		var bt := bucketFor(part[0], part[2] if part.size() > 2 else {})
		bt[0].geom(part[1], m, bt[1])
func castPoles(model: Array) -> Array:
	var out := []
	for part in model:
		if part[0] in ["metalPole", "metalDark", "wood"]: out.append([part[0], part[1], {"cast": 1}])
		else: out.append(part)
	return out

# ============================================================================ driveways and painted curbs (L.curbs)
func _section_curbs() -> void:
	for d in L.curbs.driveways:
		var s = L.streetById.get(d.street)
		if s == null: continue
		var f := frame(s.axis, s.at + d.side * HW, -d.side)
		var p := fpt(f, d.along, 0)
		var dx: float = d.side if s.axis == "z" else 0.0; var dz: float = 0.0 if s.axis == "z" else float(d.side)
		dips.append({"px": p.x, "pz": p.y, "tx": 0.0 if s.axis == "z" else 1.0, "tz": 1.0 if s.axis == "z" else 0.0, "dx": dx, "dz": dz, "half": d.width / 2, "flare": 0.7, "run": 1.0, "depth": 0.125})
		addDense(f.id, d.along - d.width / 2 - 1, d.along + d.width / 2 + 1)
		driveways.append({"lot": d.lot, "street": d.street, "x": p.x, "z": p.y, "along": d.along, "width": d.width, "side": d.side})
	var ZONE := {"red": "paintRed", "yellow": "paintYellow", "green": "paintGreen"}
	for zn in L.curbs.zones:
		var s = L.streetById.get(zn.street)
		if s == null: continue
		addPaint(frame(s.axis, s.at + zn.side * HW, -zn.side).id, zn.a0, zn.a1, ZONE[zn.kind])
## check: parked cars across a driveway or a no-parking curb (green is legal); expect none
func _curb_conflicts() -> void:
	var out := []
	for p in L.parking:
		var s = L.streetById.get(p.street)
		if s == null: continue
		var side := signf((p.x if s.axis == "z" else p.z) - s.at); var along: float = p.z if s.axis == "z" else p.x
		var fid: String = frame(s.axis, s.at + side * HW, -side).id
		for d in driveways:
			if d.street == s.id and d.side == side and absf(d.along - along) < d.width / 2 + 2.2: out.append({"kind": "driveway", "x": p.x, "z": p.z})
		for z in linePaint.get(fid, []):
			if z.name != "paintGreen" and along > z.a0 - 2.2 and along < z.a1 + 2.2: out.append({"kind": "red curb" if z.name == "paintRed" else "loading zone", "x": p.x, "z": p.z})
	set_meta("curb_conflicts", out)
	stats["curb_conflicts"] = out.size()

# ============================================================================ 1. street grid, cells, corners
func crossings(s: Dictionary) -> Array:
	var out := []
	for c in (ZS if s.axis == "z" else XS): out.append(c.at)
	return out
## wheel-track polish bands (library asphaltTracks): one material per axis, both near streets of an axis in it
func trackB(s: Dictionary) -> Bucket:
	if not s.near or tex == null or not tex.has_method("asphaltTracks"): return B("asphalt")
	var lanes := []
	for n in near:
		if n.axis == s.axis:
			for k in [-1.5, -0.5, 0.5, 1.5]: lanes.append(n.at + k * LANE)
	return B("asphaltTracks", {"tracks": {"axis": s.axis, "at": 0.0, "lanes": lanes, "trackHalf": 0.8}})
func roadStrip(s: Dictionary, a0: float, a1: float) -> void:
	var cuts := []
	if s.near and tex != null and tex.has_method("asphaltTracks"):
		if a0 > -WORLD_EDGE: cuts.append([a0, a0 + TRACK_END])
		if a1 < WORLD_EDGE: cuts.append([a1 - TRACK_END, a1])
		if s.axis == "z": cuts.append([-SWW - 1, SWW + 1])
	var bounds := {a0: true, a1: true}
	for c in cuts:
		if c[0] > a0 and c[0] < a1: bounds[c[0]] = true
		if c[1] > a0 and c[1] < a1: bounds[c[1]] = true
	var bs := bounds.keys(); bs.sort()
	for i in bs.size() - 1:
		var mid: float = (bs[i] + bs[i + 1]) / 2.0
		var plain := false
		for c in cuts:
			if mid > c[0] and mid < c[1]: plain = true
		roadPiece(s, bs[i], bs[i + 1], B("asphalt") if plain else trackB(s))
func roadPiece(s: Dictionary, a0: float, a1: float, b: Bucket) -> void:
	if a1 <= a0: return
	var f := frame(s.axis, s.at, 1)
	var n := ceili((a1 - a0) / 40.0); var as_ := []
	for i in n + 1: as_.append(a0 + (a1 - a0) * i / n)
	flatStrip(b, linePts(f, as_), [[-HW, 0.85], [-HW + 0.6, 0.96], [-HW + 2.4, 1.0], [0.0, 1.0], [HW - 2.4, 1.0], [HW - 0.6, 0.96], [HW, 0.85]], L.H.road)
func _section_streets() -> void:
	for s in L.streets:
		var n: Dictionary = s.duplicate(); n["near"] = true; near.append(n)
	var far := []
	for s in L.streets: far.append({"id": s.id + "-far", "axis": s.axis, "at": 3.0 * s.at, "oneWay": false, "near": false})
	all_streets = near + far
	for s in all_streets:
		if s.axis == "z": XS.append(s)
		else: ZS.append(s)
	XS.sort_custom(func(a, b): return a.at < b.at); ZS.sort_custom(func(a, b): return a.at < b.at)
	var asph := B("asphalt")
	for s in all_streets:
		var a := -WORLD_EDGE
		for c in crossings(s): roadStrip(s, a, c - HW); a = c + HW
		roadStrip(s, a, WORLD_EDGE)
	for sx in XS:
		for sz in ZS: rectXZ(asph, sx.at - HW, sx.at + HW, sz.at - HW, sz.at + HW, L.H.road)
	var xIv := []; var zIv := []
	for i in XS.size() + 1:
		xIv.append([XS[i - 1].at + HW if i > 0 else -WORLD_EDGE, XS[i].at - HW if i < XS.size() else WORLD_EDGE, i > 0, i < XS.size()])
	for i in ZS.size() + 1:
		zIv.append([ZS[i - 1].at + HW if i > 0 else -WORLD_EDGE, ZS[i].at - HW if i < ZS.size() else WORLD_EDGE, i > 0, i < ZS.size()])
	var cells := []
	var E: float = L.STREET_EXTENT
	for xi in xIv:
		for zi in zIv:
			cells.append({"xa": xi[0], "xb": xi[1], "za": zi[0], "zb": zi[1], "wS": xi[2], "eS": xi[3], "nS": zi[2], "sS": zi[3], "central": xi[0] < 0 and xi[1] > 0 and zi[0] < 0 and zi[1] > 0})
			for cn in [[xi[2] and zi[2], xi[0], zi[0], 1, 1], [xi[3] and zi[2], xi[1], zi[0], -1, 1], [xi[2] and zi[3], xi[0], zi[1], 1, -1], [xi[3] and zi[3], xi[1], zi[1], -1, -1]]:
				if cn[0]: cornerPiece(cn[1], cn[2], cn[3], cn[4], SWALK, SWALK, CR, absf(cn[1]) < E and absf(cn[2]) < E)
	for sx in [-1, 1]:
		for sz in [-1, 1]: cornerPiece(sx * stubCurbX, sz * SHW, -sx, sz, SWALK, SWW - SHW, CR, true)
	for c in cells:
		var edges := []
		if c.nS: edges.append({"f": frame("x", c.za, -1), "a0": c.xa, "a1": c.xb, "r0": c.wS, "r1": c.eS, "stub": false})
		if c.sS: edges.append({"f": frame("x", c.zb, 1), "a0": c.xa, "a1": c.xb, "r0": c.wS, "r1": c.eS, "stub": false})
		if c.wS: edges.append({"f": frame("z", c.xa, -1), "a0": c.za, "a1": c.zb, "r0": c.nS, "r1": c.sS, "stub": c.central})
		if c.eS: edges.append({"f": frame("z", c.xb, 1), "a0": c.za, "a1": c.zb, "r0": c.nS, "r1": c.sS, "stub": c.central})
		for e in edges:
			var ca0: float = e.a0 + (CR if e.r0 else 0.0); var ca1: float = e.a1 - (CR if e.r1 else 0.0)
			var ba0: float = e.a0 + (SWALK if e.r0 else 0.0); var ba1: float = e.a1 - (SWALK if e.r1 else 0.0)
			if e.stub:
				curbLine(e.f, ca0, -(SHW + CR)); curbLine(e.f, SHW + CR, ca1)
				walkBand(e.f, ba0, -SWW, SWALK); walkBand(e.f, SWW, ba1, SWALK)
			else:
				curbLine(e.f, ca0, ca1); walkBand(e.f, ba0, ba1, SWALK)
		if not c.central:  # lot ground behind the property line (context lots stand on it)
			var x0: float = c.xa + (SWALK if c.wS else 0.0); var x1: float = c.xb - (SWALK if c.eS else 0.0)
			var z0: float = c.za + (SWALK if c.nS else 0.0); var z1: float = c.zb - (SWALK if c.sS else 0.0)
			var lot := B("lotPaving"); var step := 60.0
			var x := x0
			while x < x1 - 0.01:
				var z := z0
				while z < z1 - 0.01: rectXZ(lot, x, minf(x + step, x1), z, minf(z + step, z1), L.H.lot - 0.02, 0.9); z += step
				x += step
	for k in corners:
		var inner := []
		for p in arcPts(k.C.x, k.C.y, k.r - CURB_W, k.a0, k.a1, true, 0.35 if k.ramp else 0.8): inner.append(Vector2(p.x, p.z))
		var bnd := [Vector2(k.P.x, k.cz + k.dz * CURB_W)] + inner + [Vector2(k.cx + k.dx * CURB_W, k.P.y)]
		fanFill(B("sidewalk"), k.P, bnd, 0.72, not k.ramp)
		var pts := curbArc(k.C.x, k.C.y, k.r, k.a0, k.a1, true)
		var o := asph.vert(k.cx, L.H.road, k.cz, 0, 1, 0, k.cx, k.cz)
		var ring := []
		for p in pts: ring.append(asph.vert(p.x, L.H.road, p.z, 0, 1, 0, p.x, p.z))
		for i in ring.size() - 1: asph.tri(o, ring[i], ring[i + 1])
func cornerPiece(cx: float, cz: float, dx: float, dz: float, wx: float, wz: float, r: float, ramp: bool) -> void:
	var C := Vector2(cx + dx * r, cz + dz * r); var P := Vector2(cx + dx * wx, cz + dz * wz)
	var a0 := atan2(-dz, 0.0); var a1 := atan2(0.0, -dx)
	a1 = a0 + wrapf(a1 - a0, -PI, PI)
	var am := (a0 + a1) / 2
	if ramp:
		var ux := cos(am); var uz := sin(am)
		dips.append({"px": C.x + r * ux, "pz": C.y + r * uz, "tx": -uz, "tz": ux, "dx": -ux, "dz": -uz, "half": 0.75, "flare": 0.6, "run": 1.35, "depth": 0.135})
	corners.append({"cx": cx, "cz": cz, "dx": dx, "dz": dz, "r": r, "C": C, "P": P, "a0": a0, "a1": a1, "am": am, "ramp": ramp})

# ============================================================================ 2. South Park loop, stubs, gap lots, lots
func stadPt(r: float, u: float) -> Array:
	var k := posmod(floori(u), 4); var f := u - floorf(u)
	if k == 0: return [-S + 2 * S * f, -r, 0.0, -1.0]
	if k == 1: return [S + r * sin(PI * f), -r * cos(PI * f), sin(PI * f), -cos(PI * f)]
	if k == 2: return [S - 2 * S * f, r, 0.0, 1.0]
	return [-S - r * sin(PI * f), r * cos(PI * f), -sin(PI * f), cos(PI * f)]
func stadUs(u0: float, u1: float, nStraight := 6, nCap := 28) -> Array:
	var us := [u0]; var u := u0
	if q == 0: nCap = 18
	while u < u1 - 1e-9:
		var k := posmod(floori(u + 1e-9), 4)
		var step := 1.0 / (nStraight if k % 2 == 0 else nCap)
		u = minf(u1, (floorf(u / step + 1e-6) + 1) * step)
		us.append(u)
	return us
func stadPath(r: float, u0: float, u1: float, dirOut := true) -> Array:
	var a := 0.0; var prev := Vector2.INF; var out := []
	for u in stadUs(u0, u1):
		var p := stadPt(r, u)
		if prev != Vector2.INF: a += Vector2(p[0] - prev.x, p[1] - prev.y).length()
		prev = Vector2(p[0], p[1])
		out.append({"x": p[0], "z": p[1], "nx": p[2] if dirOut else -p[2], "nz": p[3] if dirOut else -p[3], "a": a, "u": u})
	return out
var OUT_PIECES := []
var stubInfo := []
var parkingLots := []
func _section_south_park() -> void:
	var A1 := acos(ZC / RP) / PI
	OUT_PIECES = [[3 + (1 - A1), 5 + A1], [1 + (1 - A1), 3 + A1]]
	var asph := B("asphalt")
	var pts := stadPath(RIN, 0, 4, true)
	curbStrip(B("curb"), pts)
	flatStrip(B("gutter"), pts, GUTTER_COLS, Y_GUTTER)
	flatStrip(B("sidewalk"), pts, [[-(RIN - LAWN), 0.85], [-(RIN - LAWN) + 0.3, 0.95], [-1.2, 1.0], [-CURB_W, 1.0]], curbY)
	var b := B("curb"); var rows := []  # mow strip at the lawn edge
	for p in stadPath(LAWN, 0, 4, true):
		var row := []
		for e in [[-0.15, L.H.lawn + 0.01, 0.0, 1.0], [0.0, L.H.lawn + 0.01, 0.5, 0.85], [0.01, L.H.sidewalk, 1.0, 0.0]]:
			row.append(b.vert(p.x + p.nx * e[0], e[1], p.z + p.nz * e[0], p.nx * e[2], e[3], p.nz * e[2], p.a, e[0] + e[1]))
		rows.append(row)
	for i in rows.size() - 1:
		for j in 2: b.quad(rows[i][j], rows[i + 1][j], rows[i + 1][j + 1], rows[i][j + 1])
	var hr := (ROUT - RIN) / 2
	flatStrip(asph, stadPath((RIN + ROUT) / 2, 0, 4, true), [[-hr, 0.85], [-hr + 0.6, 0.96], [0.0, 1.0], [hr - 0.6, 0.96], [hr, 0.85]], L.H.road)
	for pc in OUT_PIECES:
		var op := stadPath(ROUT, pc[0], pc[1], false)
		curbStrip(B("curb"), op)
		flatStrip(B("gutter"), op, GUTTER_COLS, Y_GUTTER)
		flatStrip(B("sidewalk"), op, [[-(RP - ROUT), 0.72], [-(RP - ROUT) + 0.35, 0.92], [-1.2, 1.0], [-CURB_W, 1.0]], curbY)
	for sx in [-1, 1]:
		var capX: float = sx * S
		var poly := []
		for i in 9:
			var z := -SHW + 2 * SHW * i / 8.0
			poly.append(Vector2(capX + sx * sqrt(ROUT * ROUT - z * z), z))
		poly.append(Vector2(sx * stubCurbX, SHW)); poly.append(Vector2(sx * stubCurbX, -SHW))
		flatPoly(asph, poly, L.H.road)
		rectXZ(asph, minf(sx * (stubCurbX - 0.6), sx * (stubCurbX + 1.2)), maxf(sx * (stubCurbX - 0.6), sx * (stubCurbX + 1.2)), -SWW, SWW, L.H.road - 0.003)
		for sz in [-1, 1]:
			var Fc := Vector2(capX + sx * sqrt(RP * RP - ZC * ZC), sz * ZC)
			var T1 := Vector2(capX + (Fc.x - capX) * ROUT / RP, Fc.y * ROUT / RP)
			var aT := atan2(T1.y - Fc.y, T1.x - Fc.x); var aS := atan2(float(-sz), 0.0)
			aS = aT + wrapf(aS - aT, -PI, PI)
			var arc := curbArc(Fc.x, Fc.y, RF, aT, aS, true)
			var inner := []
			for p in arcPts(Fc.x, Fc.y, RF - CURB_W, aT, aS, true, 0.35): inner.append(Vector2(p.x, p.z))
			fanFill(B("sidewalk"), Fc, inner, 0.8)
			var Q := Vector2(capX + sx * sqrt(ROUT * ROUT - SHW * SHW), sz * SHW)
			var patch := [Q]
			for i in range(arc.size() - 1, -1, -1): patch.append(Vector2(arc[i].x, arc[i].z))
			var angT := atan2(T1.y, T1.x - capX); var angQ := atan2(Q.y, Q.x - capX)
			for i in range(1, 6):
				var a := angT + (angQ - angT) * i / 6.0
				patch.append(Vector2(capX + ROUT * cos(a), ROUT * sin(a)))
			flatPoly(asph, patch, L.H.road)
			var f := frame("x", sz * SHW, -sz)
			curbLine(f, minf(Fc.x, sx * (stubCurbX - CR)), maxf(Fc.x, sx * (stubCurbX - CR)))
			walkBand(f, minf(Fc.x, sx * L.BLOCK.x), maxf(Fc.x, sx * L.BLOCK.x), SWW - SHW, false)
			var gp := [Vector2(capX, sz * RP), Vector2(sx * wedgeEdge, sz * RP), Vector2(sx * wedgeEdge, Fc.y)]
			var aF := atan2(Fc.y, Fc.x - capX); var aE := atan2(sz * RP, 0.0)
			for i in 14: gp.append(Vector2(capX + RP * cos(aF + (aE - aF) * i / 14.0), RP * sin(aF + (aE - aF) * i / 14.0)))
			var we := wedgeEdge; var rp := RP
			flatPoly(B("lotPaving"), gp, L.H.lot, func(x, z): return 0.75 if (absf(x) > we - 0.8 or absf(absf(z) - rp) < 0.8) else 1.0)
			stubInfo.append({"sx": sx, "sz": sz, "Fc": Fc, "gap": gp})
	for l in L.lots:
		if l.get("context", false): continue
		if l.arch == "parking": parkingLots.append(l); rectXZ(B("lotPaving"), l.x0, l.x1, l.z0, l.z1, L.H.lot)
		else: rectXZ(B("lotPaving"), l.x0, l.x1, l.z0, l.z1, L.H.lot - 0.02, 0.8)
	# far ground under the fog: well past the camera far plane (2000 m), so no edge shows however thin the fog is
	for xs in [[-GROUND_EDGE, -FAR_EXTENT], [-FAR_EXTENT, FAR_EXTENT], [FAR_EXTENT, GROUND_EDGE]]:
		for zs in [[-GROUND_EDGE, -FAR_EXTENT], [-FAR_EXTENT, FAR_EXTENT], [FAR_EXTENT, GROUND_EDGE]]:
			rectXZ(B("lotPaving"), xs[0], xs[1], zs[0], zs[1], -0.3)

# ============================================================================ 3. markings
var YELLOW := Color(0.9, 0.55, 0.07)
func mark(b: Bucket, f: Dictionary, a0: float, a1: float, o0: float, o1: float, col = 1.0) -> void:
	if a1 - a0 < 0.01: return
	var n := ceili((a1 - a0) / 40.0)
	for i in n:
		var s0 := a0 + (a1 - a0) * i / n; var s1 := a0 + (a1 - a0) * (i + 1) / n; var v := []
		for ao in [[s0, o0], [s1, o0], [s1, o1], [s0, o1]]:
			var p := fpt(f, ao[0], ao[1]); v.append(b.vert(p.x, Y_MARK, p.y, 0, 1, 0, p.x, p.y, col))
		b.quad(v[0], v[1], v[2], v[3])
func dashed(b: Bucket, f: Dictionary, a0: float, a1: float, o: float, col = 1.0) -> void:
	var a := a0
	while a < a1 - 0.5: mark(b, f, a, minf(a + DASH, a1), o - LINE_W / 2, o + LINE_W / 2, col); a += DASH + GAP
func solid(b: Bucket, f: Dictionary, a0: float, a1: float, o: float, col = 1.0) -> void: mark(b, f, a0, a1, o - LINE_W / 2, o + LINE_W / 2, col)
func signalled(x: float, z: float) -> bool:
	for s in L.signals:
		if s.x == x and s.z == z: return true
	return false
func rightSign(s: Dictionary, t: float) -> float: return -t if s.axis == "z" else t
func _section_markings() -> void:
	var mW := B("markWhite"); var mX := mW  # crosswalk bars share the markings draw (call budget)
	for s in all_streets:
		var f := frame(s.axis, s.at, 1); var cs := crossings(s)
		var segs := []; var a := -WORLD_EDGE; var prevC = null
		for c in cs: segs.append([a, c - HW, prevC, c]); a = c + HW; prevC = c
		segs.append([a, WORLD_EDGE, prevC, null])
		for sg in segs:
			var a0: float = sg[0]; var a1: float = sg[1]; var c0 = sg[2]; var c1 = sg[3]
			var sig0: bool = c0 != null and (signalled(s.at, c0) if s.axis == "z" else signalled(c0, s.at))
			var sig1: bool = c1 != null and (signalled(s.at, c1) if s.axis == "z" else signalled(c1, s.at))
			var b0 := a0 + (0.0 if c0 == null else (5.2 if sig0 else 4.0)); var b1 := a1 - (0.0 if c1 == null else (5.2 if sig1 else 4.0))
			if b1 <= b0: continue
			if s.oneWay:
				var rs := rightSign(s, s.flow)
				dashed(mW, f, b0, b1, 0); dashed(mW, f, b0, b1, LANE); dashed(mW, f, b0, b1, -LANE)
				solid(mW, f, b0, b1, rs * 2 * LANE); solid(mW, f, b0, b1, -rs * 2 * LANE, YELLOW)
			else:
				mark(mW, f, b0, b1, -0.18, -0.08, YELLOW); mark(mW, f, b0, b1, 0.08, 0.18, YELLOW)
				dashed(mW, f, b0, b1, LANE); dashed(mW, f, b0, b1, -LANE)
				solid(mW, f, b0, b1, 2 * LANE); solid(mW, f, b0, b1, -2 * LANE)
			for e in [[a0, sig0, 1, c0], [a1, sig1, -1, c1]]:
				if e[3] == null: continue
				var end: float = e[0]; var dir: int = e[2]
				var d := func(x0: float, x1: float) -> Array: return [end + x0, end + x1] if dir > 0 else [end - x1, end - x0]
				if e[1]:
					var p: Array = d.call(0.4, 0.7); mark(mX, f, p[0], p[1], -HW + 0.5, HW - 0.5)
					p = d.call(3.1, 3.4); mark(mX, f, p[0], p[1], -HW + 0.5, HW - 0.5)
					var o := -HW + 0.9
					while o < HW - 0.8: p = d.call(0.7, 3.1); mark(mW, f, p[0], p[1], o, o + 0.6); o += 1.25
					var t := -dir
					if not s.oneWay or s.flow == t:
						var rs := rightSign(s, t)
						var oo: Array = [-2 * LANE, 2 * LANE] if s.oneWay else ([0.25, 2 * LANE] if rs > 0 else [-2 * LANE, -0.25])
						p = d.call(L.MARKINGS.signalBarFromBox - BAR_W, L.MARKINGS.signalBarFromBox); mark(mW, f, p[0], p[1], oo[0], oo[1])
				else:
					var p: Array = d.call(0.5, 0.8); mark(mW, f, p[0], p[1], -HW + 0.5, HW - 0.5)
					p = d.call(3.2, 3.5); mark(mW, f, p[0], p[1], -HW + 0.5, HW - 0.5)
	var seen := {}  # parking "T" ticks at layout slot boundaries
	for p in L.parking:
		var s = L.streetById.get(p.street)
		if s == null: continue
		var along: float = p.z if s.axis == "z" else p.x
		var side := signf((p.x if s.axis == "z" else p.z) - s.at)
		var f := frame(s.axis, s.at, 1)
		for e in [along - 3.2, along + 3.2]:
			var key: String = s.id + str(side) + ("%.1f" % e)
			if seen.has(key): continue
			seen[key] = true
			mark(mW, f, e - LINE_W / 2, e + LINE_W / 2, 2 * LANE if side > 0 else -(2 * LANE + 1.7), 2 * LANE + 1.7 if side > 0 else -2 * LANE)
	for p in L.parking:
		if p.street != "southpark": continue
		var tx := sin(p.heading); var tz := cos(p.heading)
		for sgn in [-1, 1]: oquad(mW, p.x + tx * 3.1 * sgn, p.z + tz * 3.1 * sgn, -tz, tx, 0.85, LINE_W / 2, Y_MARK)
	var cl := stadPath((RIN + ROUT) / 2, 0, 4, true); var acc := 0.0  # South Park St: dashed yellow centre
	for i in cl.size() - 1:
		var p0: Dictionary = cl[i]; var p1: Dictionary = cl[i + 1]
		var len := Vector2(p1.x - p0.x, p1.z - p0.z).length()
		var tx: float = (p1.x - p0.x) / len; var tz: float = (p1.z - p0.z) / len
		var s := 0.0
		while s < len:
			if fmod(acc + s, 8.0) < 3: oquad(mW, p0.x + tx * (s + 0.25), p0.z + tz * (s + 0.25), tx, tz, 0.26, LINE_W / 2, Y_MARK, false, YELLOW)
			s += 0.5
		acc += len
	for pc in [[RIN + L.SP.parking, [[0, 4]]], [ROUT - L.SP.parking, OUT_PIECES]]:
		for uu in pc[1]: flatStrip(mW, stadPath(pc[0], uu[0], uu[1], true), [[-LINE_W / 2, 1.0], [LINE_W / 2, 1.0]], Y_MARK)
	for sx in [-1, 1]:  # stubs: centre line, two-line crosswalk, stop bar
		var fx := frame("x", 0, 1)
		var capEnd := S + sqrt(RP * RP - ZC * ZC); var cw0: float = L.BLOCK.x + 0.2; var cw1 := stubCurbX - 0.2
		var xs := [sx * capEnd, sx * (L.BLOCK.x - L.MARKINGS.stubBarInset - 0.15)]; xs.sort()
		mark(mW, fx, xs[0], xs[1], -0.18, -0.08, YELLOW); mark(mW, fx, xs[0], xs[1], 0.08, 0.18, YELLOW)
		for xc in [cw0, cw1 - 0.3]:
			var a: float = sx * xc; var b2: float = sx * (xc + 0.3)
			mark(mW, fx, minf(a, b2), maxf(a, b2), -SHW + 0.4, SHW - 0.4)
		var sb := [sx * (L.BLOCK.x - L.MARKINGS.stubBarInset), sx * (L.BLOCK.x - L.MARKINGS.stubBarInset + BAR_W)]; sb.sort()
		mark(mW, fx, sb[0], sb[1], 0.25 if sx > 0 else -SHW + 0.4, SHW - 0.4 if sx > 0 else -0.25)

# ============================================================================ 4. wear
func inRoad(s: Dictionary, a: float) -> bool:
	for c in crossings(s):
		if absf(a - c) < HW + 6: return false
	return true
const TONES := [0.78, 0.9, 1.0, 1.12, 1.25]
## utility cut: rim points walk the unit square's perimeter (0–1 UV seal band follows the irregular outline)
func patchPoly(fresh: bool, x: float, z: float, tx: float, tz: float, hl: float, hw: float, tone: float) -> void:
	var b := B("asphaltPatch") if fresh else B("asphaltPatchLight")
	var nx := -tz; var nz := tx; var seed_ := x * 0.37 + z * 1.13; var PER := 4 if q == 0 else 7
	var sq := []
	for side in 4:
		for i in PER:
			var t := float(i) / PER
			sq.append([t, 0.0] if side == 0 else ([1.0, t] if side == 1 else ([1.0 - t, 1.0] if side == 2 else [0.0, 1.0 - t])))
	if not fresh: tone *= 0.82
	var y: float = L.groundHeight(x, z) + Y_PATCH
	var c := b.vert(x, y, z, 0, 1, 0, 0.5, 0.5, tone)
	var rim := []
	for i in sq.size():
		var u: float = sq[i][0]; var w: float = sq[i][1]
		var k := 1.0 + 0.12 * noise1(seed_ + i * 0.6) + 0.05 * noise1(seed_ * 2 + i * 2.7)
		var chip := 0.05 * hash1(seed_ * 3.1 + i * 7.7)
		var lx := (u - 0.5) * 2 * hl * k + signf(u - 0.5) * chip; var lz := (w - 0.5) * 2 * hw * k + signf(w - 0.5) * chip
		rim.append(b.vert(x + tx * lx + nx * lz, y, z + tz * lx + nz * lz, 0, 1, 0, u, w, tone * 0.97))
	for i in rim.size(): b.tri(c, rim[i], rim[(i + 1) % rim.size()])
func trench(b: Bucket, f: Dictionary, a0: float, a1: float, o0: float, o1: float, ao: float, lateral := false) -> void:
	var L0 := (o1 - o0) if lateral else (a1 - a0); var e := minf(0.5, L0 / 3); var n := maxi(1, ceili(L0 / 2))
	var ts := [0.0, e]
	for i in range(1, n): ts.append(e + (L0 - 2 * e) * i / n)
	ts.append(L0 - e); ts.append(L0)
	var prev := []
	for t in ts:
		var u := 0.0 if (t < 0.01 or t > L0 - 0.01) else 0.5
		var row := []
		for w in [0, 1]:
			var j := 0.035 * noise1(t * 0.9 + w * 31 + a0 + o0) * (1 if w else -1)
			var p := fpt(f, a0 + (a1 - a0) * w + j, o0 + t) if lateral else fpt(f, a0 + t, o0 + (o1 - o0) * w + j)
			row.append(b.vert(p.x, Y_PATCH, p.y, 0, 1, 0, u, w, ao))
		if not prev.is_empty(): b.quad(prev[0], row[0], row[1], prev[1])
		prev = row
## library puddle: 0–1 UV disc (its noisy soft edge), rotated per puddle; the outline itself is noise-shaped too
func puddle(x: float, z: float, ra: float, rb: float, ang: float, y: float) -> void:
	if NO_WATER: return
	var b := B("puddle")
	var ring := noisyRing(x, z, ra, rb, 16, 0.28, ang, x * 0.71 + z * 0.29); var rot := fmod(x * 1.7 + z * 2.3, 6.283)
	var c := b.vert(x, y, z, 0, 1, 0, 0.5, 0.5)
	var mid := []; var rim := []
	for i in ring.size():
		var p: Vector2 = ring[i]; var a := float(i) / ring.size() * TAU + rot
		mid.append(b.vert(x + (p.x - x) * 0.55, y, z + (p.y - z) * 0.55, 0, 1, 0, 0.5 + 0.275 * cos(a), 0.5 + 0.275 * sin(a)))
		rim.append(b.vert(p.x, y, p.y, 0, 1, 0, 0.5 + 0.5 * cos(a), 0.5 + 0.5 * sin(a)))
	for i in ring.size():
		var j := (i + 1) % ring.size()
		b.tri(c, mid[i], mid[j]); b.quad(mid[i], rim[i], rim[j], mid[j])
func _section_wear() -> void:
	var patchB := B("asphaltPatch"); var patchLB := B("asphaltPatchLight"); var mh := B("manhole")
	var E: float = L.STREET_EXTENT
	for s in near:
		var f := frame(s.axis, s.at, 1)
		var a := -E
		while a < E:
			if inRoad(s, a):
				var o: float = rng.range(-HW + 1, HW - 1); var w: float = rng.range(0.8, 3); var l: float = rng.range(1.2, 6)
				var p := fpt(f, a, o); var ang: float = rng.range(-0.08, 0.08)
				var tx := cos(ang) if s.axis == "x" else sin(ang); var tz := sin(ang) if s.axis == "x" else cos(ang)
				patchPoly(rng.chance(0.4), p.x, p.y, tx, tz, l / 2, w / 2, rng.pick(TONES))
			a += rng.range(12, 30)
		for k in 3:  # long utility trenches with a service lateral to the curb
			var a0: float = rng.range(-E, E - 60); var a1: float = a0 + rng.range(25, 60); var o: float = rng.range(-HW + 1.5, HW - 1.5); var hw: float = rng.range(0.4, 0.6)
			var b := patchLB if k else patchB
			var tone: float = rng.pick([0.95, 1.05, 1.15]) if k else 0.95
			trench(b, f, a0, a1, o - hw, o + hw, tone)
			var side: float = rng.pick([-1, 1]); var la: float = a0 if rng.chance(0.5) else a1 - 0.8
			trench(b, f, la, la + 0.8, minf(o, side * (HW - 0.4)), maxf(o, side * (HW - 0.4)), tone, true)
		for k in [8, 14, 18][q]:  # tar snakes (crack sealant): unit UV = all seal band
			var aa: float = rng.range(-E, E); var o: float = rng.range(-HW + 0.5, HW - 0.5); var dir: float = rng.range(0, TAU)
			for j in 22:
				dir += rng.range(-0.6, 0.6)
				var na := aa + cos(dir) * 0.9; var no := clampf(o + sin(dir) * 0.9, -HW + 0.3, HW - 0.3)
				var p0 := fpt(f, aa, o); var p1 := fpt(f, na, no); var len := (p1 - p0).length()
				if len > 0.001: oquad(patchB, (p0.x + p1.x) / 2, (p0.y + p1.y) / 2, (p1.x - p0.x) / len, (p1.y - p0.y) / len, len / 2 + 0.03, 0.045, Y_PATCH + 0.0005, true, 0.9)
				aa = na; o = no
		a = -E + 20
		while a < E:
			if inRoad(s, a):
				var o: float = rng.pick([-1.5, -0.5, 0.5, 1.5]) * LANE + rng.range(-0.6, 0.6)
				var p := fpt(f, a, o)
				disc(mh, p.x, p.y, 0.38, Y_MARK + 0.001); manholes.append({"x": p.x, "z": p.y})
			a += rng.range(28, 50)
	for i in 10:
		var p: Dictionary = L.stadiumPoint((RIN + ROUT) / 2 + rng.range(-2, 2), rng.next())
		patchPoly(rng.chance(0.4), p.x, p.z, sin(p.heading), cos(p.heading), rng.range(0.8, 3), rng.range(0.5, 1.4), rng.pick(TONES))
	for i in 5:
		var p: Dictionary = L.stadiumPoint((RIN + ROUT) / 2 + rng.range(-1.5, 1.5), i / 5.0 + 0.07)
		disc(mh, p.x, p.z, 0.38, Y_MARK + 0.001); manholes.append({"x": p.x, "z": p.z})
	# two steaming manholes for finishing: nearest the spawn on South Park St; the outer-street one nearest the NW corner
	for pick in [[L.spawn.x, L.spawn.z, true], [-L.BLOCK.x, -L.BLOCK.z, false]]:
		var bm = null; var bd := INF
		for m in manholes:
			if (L.stadiumDist(m.x, m.z) < ROUT) != pick[2]: continue
			var dd := Vector2(m.x - pick[0], m.z - pick[1]).length()
			if dd < bd: bd = dd; bm = m
		if bm != null: steam.append({"x": bm.x, "y": Y_MARK + 0.01, "z": bm.z})
	# storm drains (gutter grate + curb inlet) and the water at them
	for s in near:
		for side in [-1, 1]:
			var f := frame(s.axis, s.at + side * HW, -side)
			for cc in crossings(s):
				if absf(cc) >= E: continue
				for dir in [-1, 1]: drains.append({"f": f, "a": cc + dir * (HW + CR + 2.2), "up": dir})
			var a := -E + 30
			while a < E - 30:
				if inRoad(s, a) and rng.chance(0.6): drains.append({"f": f, "a": a, "up": 1 if rng.chance(0.5) else -1})
				a += 70
	for sx in [-1, 1]:
		for sz in [-1, 1]:
			drains.append({"f": frame("x", sz * ROUT, -sz), "a": sx * 0.4 * S, "up": sx, "sp": true})
			drains.append({"f": frame("x", sz * RIN, sz), "a": sx * 0.22 * S, "up": -sx, "sp": true})
	var drainB := B("stormDrain")
	for d in drains:
		var p := fpt(d.f, d.a, 0.22)
		var tx := 1.0 if d.f.nrm.y != 0 else 0.0; var tz := 1.0 if d.f.nrm.x != 0 else 0.0
		oquad(drainB, p.x, p.y, tx, tz, 0.5, 0.22, Y_MARK + 0.001, true)
		var wp := fpt(d.f, d.a + d.up * rng.range(0.8, 2), rng.range(0.55, 0.8))
		wetPatch(wp.x, wp.y, tx, tz, rng.range(1.8, 3.5), rng.range(0.45, 0.8))
		if rng.chance(0.55):
			var pp := fpt(d.f, d.a + d.up * rng.range(0.6, 1.4), 0.38)
			puddle(pp.x, pp.y, rng.range(0.7, 1.5), rng.range(0.25, 0.42), 0.0 if tx else PI / 2, Y_MARK + 0.002)
		var ip := fpt(d.f, d.a, 0.004)
		B("metalDark").geom(gbox(1.1, 0.07, 0.03), M(ip.x, 0.06, ip.y, 0.0 if tx else PI / 2))
	for i in 8:  # South Park St kerbside sags
		var outer := i % 2 == 0
		var p: Dictionary = L.stadiumPoint(ROUT - 0.9 if outer else RIN + 0.9, rng.next())
		var tx := sin(p.heading); var tz := cos(p.heading)
		wetPatch(p.x, p.z, tx, tz, rng.range(2, 4), rng.range(0.7, 1.1))
		if rng.chance(0.6): puddle(p.x, p.z, rng.range(0.8, 1.6), rng.range(0.35, 0.6), atan2(tz, tx), Y_MARK + 0.002)
	for k in corners:  # ramp dips
		if absf(k.cx) >= CTX_X or absf(k.cz) >= CTX_Z: continue
		if not rng.chance(0.35): continue
		var ux := cos(k.am); var uz := sin(k.am)
		wetPatch(k.C.x + ux * (k.r + 1.0), k.C.y + uz * (k.r + 1.0), -uz, ux, rng.range(1.6, 2.6), rng.range(0.9, 1.3))
		puddle(k.C.x + ux * (k.r + 0.7), k.C.y + uz * (k.r + 0.7), rng.range(0.7, 1.2), rng.range(0.35, 0.6), atan2(ux, -uz), Y_MARK + 0.002)
	for l in parkingLots:
		for k in 2: puddle(rng.range(l.x0 + 3, l.x1 - 3), rng.range(l.z0 + 3, l.z1 - 3), rng.range(0.9, 1.8), rng.range(0.5, 1.0), rng.range(0, 3), L.H.lot + 0.004)
	for p in L.park.paths:
		var horiz: bool = p.z0 == p.z1; var t: float = rng.range(0.2, 0.8); var side: float = rng.pick([-1, 1])
		var x: float = p.x0 + (p.x1 - p.x0) * t if horiz else p.x0 + side * p.width * 0.28
		var z: float = p.z0 + side * p.width * 0.28 if horiz else p.z0 + (p.z1 - p.z0) * t
		puddle(x, z, rng.range(0.5, 0.9), rng.range(0.25, 0.4), 0.0 if horiz else PI / 2, L.H.lawn + 0.006)
	if not NO_WATER: _gutter_film()
## gutter pan film: 25–40 cm dark, glossy water along every curb, widening toward each drain
## (colour r = across 0 curb → 1 edge, g = strength; U = metres from the nearest drain)
func _gutter_film() -> void:
	var gb := B("gutterFilm")
	var film := func(samples: Array, dps: Array) -> void:
		var prev := []
		for smp in samples:
			if smp.is_empty(): prev = []; continue
			var x: float = smp[0]; var z: float = smp[1]; var nx: float = smp[2]; var nz: float = smp[3]
			var dd := 99.0
			for dp in dps: dd = minf(dd, Vector2(dp.x - x, dp.y - z).length())
			var nr := pow(maxf(0.0, 1 - dd / 7.0), 1.5); var t := x * 0.31 + z * 0.17
			var w := 0.25 + 0.15 * (0.5 + 0.5 * noise1(t)) + 0.45 * nr; var k := minf(1.0, 0.75 + 0.12 * noise1(t * 1.7 + 3) + 0.25 * nr)
			var y := Y_GUTTER + 0.003
			var row := [gb.vert(x + nx * 0.01, y, z + nz * 0.01, 0, 1, 0, dd, 0, Color(0, k, 0)), gb.vert(x + nx * w, y, z + nz * w, 0, 1, 0, dd, w, Color(1, k, 0))]
			if not prev.is_empty(): gb.quad(prev[0], row[0], row[1], prev[1])
			prev = row
	for s in near:
		for side in [-1, 1]:
			var fc := frame(s.axis, s.at + side * HW, -side)
			var dps := []
			for d in drains:
				if d.f.id == fc.id: dps.append(fpt(d.f, d.a, 0.2))
			var aMax: float = (CTX_Z if s.axis == "z" else CTX_X) + HW; var smp := []
			var a := -aMax
			while a <= aMax:
				if inRoad(s, a) and not (s.axis == "z" and side == -signf(s.at) and absf(a) < SWW):
					var p := fpt(fc, a, 0); smp.append([p.x, p.y, fc.nrm.x, fc.nrm.y])
				else: smp.append([])
				a += 1.0 if q else 2.0
			film.call(smp, dps)
	var spd := []
	for d in drains:
		if d.get("sp", false): spd.append(fpt(d.f, d.a, 0.2))
	for ri in [[ROUT, -1.0], [RIN, 1.0]]:
		var r: float = ri[0]; var n := ceili(L.stadiumLength(r) / (1.0 if q else 2.0)); var smp := []
		for i in n + 1:
			var p: Dictionary = L.stadiumPoint(r, float(i) / n)
			var ox: float = p.x - (signf(p.x) * S if absf(p.x) > S else p.x)
			var lo := Vector2(ox, p.z).length()
			if lo == 0: lo = 1
			var mouth: bool = r == ROUT and absf(p.x) > S and absf(p.z) < SWW
			smp.append([] if mouth else [p.x, p.z, ri[1] * ox / lo, ri[1] * p.z / lo])
		film.call(smp, spd)

# ============================================================================ 5. parking lots
func _section_parking_lots() -> void:
	var patchB := B("asphaltPatch")
	var hasChain: bool = _lib("chainLink") != null
	for l in parkingLots:
		var dw = null
		for d in driveways:
			if d.lot == l.id: dw = d
		var alongX: bool = l.front == "-z" or l.front == "+z"
		var fs := -1.0 if l.front[0] == "-" else 1.0
		var a0: float = l.x0 if alongX else l.z0; var a1: float = l.x1 if alongX else l.z1
		var frontD: float = (l.z0 if fs < 0 else l.z1) if alongX else (l.x0 if fs < 0 else l.x1)
		var backD: float = (l.z1 if fs < 0 else l.z0) if alongX else (l.x1 if fs < 0 else l.x0)
		var P := func(a: float, d: float) -> Vector2: return Vector2(a, d) if alongX else Vector2(d, a)
		var inward := -fs
		var ln := B("markWhite"); var ws := B("concrete")
		var stall := 2.7
		for row in [[backD, -inward, 5.4], [backD + inward * 12.6, inward, 5.4]]:
			var a := a0 + 0.8
			while a + stall < a1 - 0.6:
				for e in [a, a + stall]:
					var p: Vector2 = P.call(e, row[0] - row[1] * row[2] / 2)
					oquad(ln, p.x, p.y, 0.0 if alongX else 1.0, 1.0 if alongX else 0.0, row[2] / 2, LINE_W / 2, L.H.lot + Y_MARK)
				var w: Vector2 = P.call(a + stall / 2, row[0] - row[1] * 0.75)
				ws.geom(gbox(1.8, 0.12, 0.2), M(w.x, L.H.lot + 0.06, w.y, 0.0 if alongX else PI / 2))
				a += stall
		var gA: float = dw.along if dw != null else (a0 + a1) / 2; var gW: float = dw.width if dw != null else 6.0
		var post := B("metalPole"); var fenceH := 2.1
		var fd := frontD + inward * 0.15
		for sp in [[a0 + 0.1, gA - gW / 2], [gA + gW / 2, a1 - 0.1]]:
			var s0: float = sp[0]; var s1: float = sp[1]
			if s1 - s0 < 0.5: continue
			var n := maxi(1, roundi((s1 - s0) / 3))
			for i in n + 1:
				var p: Vector2 = P.call(s0 + (s1 - s0) * i / n, fd)
				post.geom(cyl(0.035, 0.035, fenceH + (0.15 if i == 0 or i == n else 0.0), 6), M(p.x, L.H.lot, p.y))
			var q0: Vector2 = P.call(s0, fd); var q1: Vector2 = P.call(s1, fd)
			post.geom(tube(Vector3(q0.x, L.H.lot + fenceH - 0.05, q0.y), Vector3(q1.x, L.H.lot + fenceH - 0.05, q1.y), 0.022, 0.022, 5), Transform3D.IDENTITY)
			post.geom(tube(Vector3(q0.x, L.H.lot + 0.08, q0.y), Vector3(q1.x, L.H.lot + 0.08, q1.y), 0.008, 0.008, 3), Transform3D.IDENTITY)
			for k in 3:  # barbed wire leaning toward the street
				var h: float = L.H.lot + fenceH + 0.12 + k * 0.12; var off := (k + 1) * 0.09 * fs
				var b0: Vector2 = P.call(s0, fd + off); var b1: Vector2 = P.call(s1, fd + off)
				post.geom(tube(Vector3(b0.x, h, b0.y), Vector3(b1.x, h, b1.y), 0.006, 0.006, 3), Transform3D.IDENTITY)
			if hasChain:
				var cb := B("chainLink"); var nrm := Vector3(0, 0, -inward) if alongX else Vector3(-inward, 0, 0)
				var v := []
				for ay in [[s0, L.H.lot + 0.05], [s1, L.H.lot + 0.05], [s1, L.H.lot + fenceH - 0.05], [s0, L.H.lot + fenceH - 0.05]]:
					var p: Vector2 = P.call(ay[0], fd)
					v.append(cb.vert(p.x, ay[1], p.y, nrm.x, 0, nrm.z, ay[0], ay[1]))
				cb.quad(v[0], v[1], v[2], v[3])
		for sgn in [-1, 1]:  # gate leaves swung open
			var hinge: float = gA + sgn * gW / 2
			var hp: Vector2 = P.call(hinge, fd); var ep: Vector2 = P.call(hinge + sgn * 0.3, fd + inward * (gW / 2 - 0.3))
			for y in [0.15, fenceH - 0.1]: post.geom(tube(Vector3(hp.x, L.H.lot + y, hp.y), Vector3(ep.x, L.H.lot + y, ep.y), 0.022, 0.022, 5), Transform3D.IDENTITY)
			post.geom(cyl(0.022, 0.022, fenceH - 0.25, 5), M(ep.x, L.H.lot + 0.15, ep.y))
		var bp: Vector2 = P.call(gA + gW / 2 + 1.6, frontD + inward * 1.6)  # attendant booth
		place([["paintYellow", gbox(1.5, 2.3, 1.5, 0, 1.15, 0)], ["glass", gbox(1.52, 0.9, 1.3, 0, 1.6, 0)], ["metalDark", gbox(1.8, 0.12, 1.8, 0, 2.36, 0)]], bp.x, L.H.lot, bp.y, 0)
		for k in 10:  # cracks in the paving
			var x: float = rng.range(l.x0 + 1, l.x1 - 1); var z: float = rng.range(l.z0 + 1, l.z1 - 1); var dir: float = rng.range(0, 6.3)
			for j in 10:
				dir += rng.range(-0.8, 0.8)
				var nx := clampf(x + cos(dir) * 0.7, l.x0 + 0.2, l.x1 - 0.2); var nz := clampf(z + sin(dir) * 0.7, l.z0 + 0.2, l.z1 - 0.2)
				var len := maxf(0.01, Vector2(nx - x, nz - z).length())
				oquad(patchB, (x + nx) / 2, (z + nz) / 2, (nx - x) / len, (nz - z) / len, len / 2 + 0.02, 0.03, L.H.lot + Y_PATCH, true)
				x = nx; z = nz
	for g in stubInfo:  # cracks on the gap lots by the caps
		var xs := []; var zs := []
		for p in g.gap: xs.append(p.x); zs.append(p.y)
		for k in 8:
			var x: float = rng.range(xs.min() + 2, xs.max() - 2); var z: float = rng.range(zs.min() + 2, zs.max() - 2)
			if L.stadiumDist(x, z) < RP + 0.5: continue
			var dir: float = rng.range(0, 6.3)
			for j in 9:
				dir += rng.range(-0.8, 0.8)
				var nx := x + cos(dir) * 0.8; var nz := z + sin(dir) * 0.8
				if L.stadiumDist(nx, nz) < RP + 0.3: break
				oquad(patchB, (x + nx) / 2, (z + nz) / 2, cos(dir), sin(dir), 0.42, 0.03, L.H.lot + Y_PATCH, true)
				x = nx; z = nz

# ============================================================================ 6. park
var trees: Array = []
func treeAO(x: float, z: float) -> float:
	var ao := 1.0
	for t in trees:
		var d2: float = (x - t.x) ** 2 + (z - t.z) ** 2; var r: float = t.height * 0.4
		ao = minf(ao, 1 - 0.38 * exp(-d2 / (r * r)))
	return ao
func _section_park() -> void:
	trees = L.park.trees
	var lawnB := B("lawn"); var lawnY: float = L.H.lawn
	var RL := LAWN - 0.15
	var nx := ceili(2 * S / 2); var nz := 14; var grid := []
	for i in nx + 1:
		var col := []
		for j in nz + 1:
			var x := -S + 2 * S * i / nx; var z := -RL + 2 * RL * j / nz
			col.append(lawnB.vert(x, lawnY, z, 0, 1, 0, x, z, treeAO(x, z)))
		grid.append(col)
	for i in nx:
		for j in nz: lawnB.quad(grid[i][j], grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1])
	for sx in [-1, 1]:
		var na := 24; var nr := 8; var rows := []
		for i in na + 1:
			var a := -PI / 2 + PI * i / na; var row := []
			for j in nr + 1:
				var r := RL * j / nr; var x: float = sx * (S + r * cos(a)); var z := r * sin(a)
				row.append(lawnB.vert(x, lawnY, z, 0, 1, 0, x, z, treeAO(x, z)))
			rows.append(row)
		for i in na:
			for j in nr: lawnB.quad(rows[i][j], rows[i + 1][j], rows[i + 1][j + 1], rows[i][j + 1])
	# worn, dry patches, soft-edged like the puddles: noisy outline, alpha falloff, world-noise rim (r = AO, g = alpha)
	var dryB := B("lawnDrySoft")
	var softDry := func(cx: float, cz: float, r: float, aoC: float, aoE: float) -> void:
		var ang: float = rng.range(0, 6.3)
		var ring := noisyRing(cx, cz, r * rng.range(1, 1.3), r * rng.range(0.75, 1), 20, 0.35, ang, cx * 0.53 + cz * 0.37)
		var y := lawnY + 0.001
		var c := dryB.vert(cx, y, cz, 0, 1, 0, cx, cz, Color(aoC, 1, 0)); var mid := []; var rim := []
		for p in ring:
			var m := Vector2(cx + (p.x - cx) * 0.55, cz + (p.y - cz) * 0.55)
			mid.append(dryB.vert(m.x, y, m.y, 0, 1, 0, m.x, m.y, Color((aoC + aoE) / 2, 1, 0)))
			rim.append(dryB.vert(p.x, y, p.y, 0, 1, 0, p.x, p.y, Color(aoE, 0, 0)))
		for i in ring.size():
			var j := (i + 1) % ring.size()
			dryB.tri(c, mid[i], mid[j]); dryB.quad(mid[i], rim[i], rim[j], mid[j])
	for t in trees:
		if rng.chance(0.7): softDry.call(t.x + rng.range(-1, 1), t.z + rng.range(-1, 1), t.height * 0.26, 0.8, 0.95)
	for b in L.park.benches: softDry.call(b.x, b.z + signf(-b.z) * -0.2, 1.3, 0.85, 0.97)
	var pathB := B("path")  # decomposed-granite paths with irregular, trodden edges
	for p in L.park.paths:
		var horiz: bool = p.z0 == p.z1
		var t0: float = p.x0 if horiz else p.z0; var t1: float = p.x1 if horiz else p.z1; var c: float = p.z0 if horiz else p.x0
		var n := ceili((t1 - t0) / (0.6 if q else 1.2)); var prev := []
		for i in n + 1:
			var t := t0 + (t1 - t0) * i / n
			var row := []
			for ua in [[c - pathEdge(p, t, -1), 0.86], [c - p.width * 0.2, 0.97], [c + p.width * 0.2, 0.97], [c + pathEdge(p, t, 1), 0.86]]:
				row.append(pathB.vert(t, lawnY + 0.002, ua[0], 0, 1, 0, t, ua[0], ua[1]) if horiz else pathB.vert(ua[0], lawnY + 0.002, t, 0, 1, 0, ua[0], t, ua[1]))
			if not prev.is_empty():
				for k in 3: pathB.quad(prev[k], row[k], row[k + 1], prev[k + 1])
			prev = row
		if horiz:
			for ex in [p.x0, p.x1]: fan(pathB, noisyRing(ex, p.z0, p.width * 0.78, p.width * 0.72, 18, 0.12, 0, ex), lawnY + 0.002, 0.96, 0.86)
	var pg: Dictionary = L.park.playground
	rectXZ(pathB, pg.x0, pg.x1, pg.z0, pg.z1, lawnY + 0.002, 0.9)
	# playground: climbing frame + slide, swing set, sandbox, low iron fence
	var w: float = pg.x1 - pg.x0; var d: float = pg.z1 - pg.z0
	var pipe := func(bn: String, a: Vector3, c2: Vector3, r := 0.035) -> void:
		var bt := bucketFor(bn); bt[0].geom(tube(a, c2, r, r, 6), Transform3D.IDENTITY, bt[1])
	var fx: float = pg.x0 + w * 0.28; var fz: float = pg.z0 + d * 0.78
	for i in 4:
		for k in 3: pipe.call("paintBlue" if i % 2 else "paintRed", Vector3(fx + i - 1.5, lawnY, fz + k - 1), Vector3(fx + i - 1.5, lawnY + 2, fz + k - 1))
	for h in [1, 2]:
		for k in 3: pipe.call("paintYellow", Vector3(fx - 1.5, lawnY + h, fz + k - 1), Vector3(fx + 1.5, lawnY + h, fz + k - 1))
		for i in 4: pipe.call("paintYellow", Vector3(fx + i - 1.5, lawnY + h, fz - 1), Vector3(fx + i - 1.5, lawnY + h, fz + 1))
	place([["metalPole", gbox(0.6, 0.04, 3.2, 0, 0, 0, 0, -0.56)], ["metalPole", gbox(0.04, 0.25, 3.2, -0.3, 0.12, 0, 0, -0.56)], ["metalPole", gbox(0.04, 0.25, 3.2, 0.3, 0.12, 0, 0, -0.56)]], fx + 0.5, lawnY + 1.05, fz - 1 - 1.3, PI)
	var sx0: float = pg.x0 + w * 0.62; var sz0: float = pg.z0 + d * 0.22; var hs := 2.4; var span := 3.6
	for e in [-1, 1]:
		for lg in [-1, 1]: pipe.call("paintGreen", Vector3(sx0 + e * span / 2, lawnY + hs, sz0), Vector3(sx0 + e * span / 2 + lg * 0.2, lawnY, sz0 + lg * 0.8), 0.04)
	pipe.call("paintGreen", Vector3(sx0 - span / 2, lawnY + hs, sz0), Vector3(sx0 + span / 2, lawnY + hs, sz0), 0.045)
	for sxo in [-0.8, 0.8]:
		for cc in [-0.22, 0.22]: pipe.call("metalDark", Vector3(sx0 + sxo + cc, lawnY + hs, sz0), Vector3(sx0 + sxo + cc, lawnY + 0.5, sz0), 0.008)
		place([["metalDark", gbox(0.5, 0.04, 0.22)]], sx0 + sxo, lawnY + 0.48, sz0, 0)
	var bx: float = pg.x0 + w * 0.82; var bz: float = pg.z0 + d * 0.75; var bs := 3.2
	place([["wood", gbox(bs, 0.25, 0.15, 0, 0.12, -bs / 2)], ["wood", gbox(bs, 0.25, 0.15, 0, 0.12, bs / 2)], ["wood", gbox(0.15, 0.25, bs, -bs / 2, 0.12, 0)], ["wood", gbox(0.15, 0.25, bs, bs / 2, 0.12, 0)],
		["path", gbox(bs - 0.15, 0.12, bs - 0.15, 0, 0.06, 0)]], bx, lawnY, bz, 0)
	var spine = null
	for p in L.park.paths:
		if p.z0 == p.z1: spine = p; break
	var fence := B("metalDark"); var fenceH := 0.9; var open: float = spine.width / 2 + 0.8 if spine != null else 2.0
	var runs := [[Vector2(pg.x0, pg.z0), Vector2(pg.x1, pg.z0)], [Vector2(pg.x0, pg.z1), Vector2(pg.x1, pg.z1)]]
	for xx in [pg.x0, pg.x1]: runs.append([Vector2(xx, pg.z0), Vector2(xx, -open)]); runs.append([Vector2(xx, open), Vector2(xx, pg.z1)])
	for rn in runs:
		var A: Vector2 = rn[0]; var Bp: Vector2 = rn[1]; var len := (Bp - A).length()
		for h in [0.12, fenceH - 0.06]: fence.geom(tube(Vector3(A.x, lawnY + h, A.y), Vector3(Bp.x, lawnY + h, Bp.y), 0.015, 0.015, 4), Transform3D.IDENTITY)
		var nb := roundi(len / (0.3 if q > 0 else 0.6))
		for i in nb + 1:
			var t := float(i) / nb
			fence.geom(gbox(0.018, fenceH, 0.018, A.x + (Bp.x - A.x) * t, lawnY + fenceH / 2, A.y + (Bp.y - A.y) * t), Transform3D.IDENTITY)
		var np := maxi(1, roundi(len / 2.4))
		for i in np + 1:
			var t := float(i) / np
			fence.geom(cyl(0.04, 0.04, fenceH + 0.12, 6, A.x + (Bp.x - A.x) * t, lawnY, A.y + (Bp.y - A.y) * t), Transform3D.IDENTITY)
	var bench := []  # cast-iron ends, three seat slats, two back slats
	for e in [-0.8, 0.8]:
		bench.append(["metalDark", gbox(0.06, 0.45, 0.5, e, 0.22, 0)]); bench.append(["metalDark", gbox(0.06, 0.5, 0.06, e, 0.65, -0.24, 0, -0.18)])
	for i in 3: bench.append(["wood", gbox(1.85, 0.04, 0.12, 0, 0.46, -0.16 + i * 0.14)])
	for i in 2: bench.append(["wood", gbox(1.85, 0.11, 0.035, 0, 0.62 + i * 0.16, -0.27 - i * 0.03, 0, -0.18)])
	for b in L.park.benches: place(bench, b.x, lawnY, b.z, b.heading); contact(b.x, b.z, 0.55, 0.55, -b.heading, 1.9)
	if not NO_TREES: _hedge(spine)
	var ffz: float = spine.z0 - spine.width / 2 - 0.6 if spine != null else -2.2  # drinking fountain by the spine path
	place([["concrete", cyl(0.2, 0.26, 0.85, 10)], ["concrete", cyl(0.33, 0.22, 0.12, 12, 0, 0.85)], ["metalPole", cyl(0.27, 0.2, 0.06, 12, 0, 0.92)], ["metalDark", cyl(0.015, 0.015, 0.1, 6, 0.06, 0.95)]], 0, lawnY, ffz, 0)
	puddle(0.1, ffz + 0.45, 0.55, 0.4, 0.0, lawnY + 0.006)
## clipped hedge around each cap end of the lawn: one continuous swept box-hedge per run, lumpy clipping, end caps
func _hedge(spine) -> void:
	var hb := B("hedge")
	var gapZ: float = spine.width / 2 + 1 if spine != null else 2.5
	var pg: Dictionary = L.park.playground; var lawnY: float = L.H.lawn
	var HH := 0.95; var HWd := 0.5
	var raw := [[-1, 0], [-0.96, 0.6], [-0.7, 1], [0.7, 1], [0.96, 0.6], [1, 0]] if q == 0 else \
		[[-1, 0], [-1, 0.35], [-0.97, 0.7], [-0.88, 0.9], [-0.65, 1], [-0.25, 1.02], [0.25, 1.02], [0.65, 1], [0.88, 0.9], [0.97, 0.7], [1, 0.35], [1, 0]]
	var PROF := []
	for oh in raw: PROF.append(Vector2(oh[0] * HWd * (1 - 0.06 * oh[1]), oh[1] * HH))
	var step := 0.6 if q == 0 else 0.3; var r := LAWN - 1.2
	for sx in [-1, 1]:
		var n := ceili(PI * r / step); var run := []
		for i in n + 2:
			var blocked := true; var pt := {}
			if i <= n:
				var a := -PI / 2 + PI * i / n; var c := cos(a); var sn := sin(a)
				var x: float = sx * (S + r * c); var z := r * sn
				blocked = absf(z) < gapZ or absf(x) < S + 3 or (x > pg.x0 - 1 and x < pg.x1 + 1 and z > pg.z0 - 1 and z < pg.z1 + 1)
				pt = {"x": x, "z": z, "nx": sx * c, "nz": sn, "tx": -sx * sn, "tz": c}
			if not blocked: run.append(pt); continue
			if run.size() > 2:
				var rows := []; var along := 0.0
				for k in run.size():
					var p: Dictionary = run[k]
					if k: along += Vector2(p.x - run[k - 1].x, p.z - run[k - 1].z).length()
					var row := []
					for j in PROF.size():
						var o: float = PROF[j].x; var h: float = PROF[j].y
						var bxx: float = p.x + p.nx * o; var bzz: float = p.z + p.nz * o
						var dd := (0.07 * noise2(bxx * 1.1 + h * 0.7, bzz * 1.1) + 0.035 * noise2(bxx * 3.3, bzz * 3.3 + h * 2.1)) if h > 0.02 else 0.0
						var t2 := clampf(h / HH, 0, 1)
						var nn := Vector3(p.nx * signf(o) * (1.0 - t2 * 0.7), t2, p.nz * signf(o) * (1.0 - t2 * 0.7)).normalized()
						row.append(hb.vert(bxx + p.nx * signf(o) * dd, lawnY + h + (dd if h > HH * 0.8 else 0.0), bzz + p.nz * signf(o) * dd, nn.x, nn.y, nn.z, along, h + absf(o)))
					rows.append(row)
				for k in rows.size() - 1:
					for j in PROF.size() - 1: hb.quad(rows[k][j], rows[k + 1][j], rows[k + 1][j + 1], rows[k][j + 1])
				for ed in [[0, -1.0], [run.size() - 1, 1.0]]:
					var p: Dictionary = run[ed[0]]
					var cI := hb.vert(p.x + p.tx * ed[1] * 0.25, lawnY + HH * 0.55, p.z + p.tz * ed[1] * 0.25, p.tx * ed[1], 0.3, p.tz * ed[1], 0.5, 0.5)
					for j in PROF.size() - 1: hb.tri(cI, rows[ed[0]][j], rows[ed[0]][j + 1])
			run = []

# ============================================================================ 7. trees
var clusters := {"foliage": [], "foliageFicus": []}
var sprays: Array = []
const SHADOW_DIR := Vector2(0.70710678, -0.70710678)  # low January sun from (−X, +Z): shade falls toward (+X, −Z)
static func dirOf(az: float, el: float) -> Vector3: return Vector3(sin(el) * cos(az), cos(el), sin(el) * sin(az))
func limbIn(barkB: Bucket, p0: Vector3, p1: Vector3, r0: float, r1: float, seg: int, bend: float, rr) -> void:
	var mid := p0.lerp(p1, 0.5); mid.x += rr.range(-bend, bend); mid.y += rr.range(0, bend); mid.z += rr.range(-bend, bend)
	barkB.geom(tube(p0, mid, r0, (r0 + r1) / 2, seg, false), Transform3D.IDENTITY)  # capped: the bend leaves a wedge gap
	barkB.geom(tube(mid, p1, (r0 + r1) / 2, r1, seg, false), Transform3D.IDENTITY)
func makeTree(x: float, z: float, y0: float, kind: String, Ht: float, seed_: int, street := false) -> Dictionary:
	var r = RngLib.makeRng("roads-tree" + str(seed_))
	var ficus := kind == "ficus"
	var barkB := B("barkFicus" if ficus else "bark", {"cast": 1} if q == 2 else {})
	var trunkR: float = (0.11 + Ht * 0.017 if ficus else 0.09 + Ht * 0.015) * r.range(0.85, 1.15)
	var forkH: float = Ht * (r.range(0.22, 0.38) if ficus else r.range(0.28, 0.5))
	var leanA: float = r.range(0, TAU); var lean: float = r.range(0, 0.08 if ficus else 0.13)
	var TOP := Vector3(x + cos(leanA) * forkH * lean, y0 + forkH, z + sin(leanA) * forkH * lean)
	limbIn(barkB, Vector3(x, y0 - 0.1, z), TOP, trunkR * 1.15, trunkR * 0.8, 9, 0.12, r)
	barkB.geom(tube(Vector3(x, y0 - 0.05, z), Vector3(x, y0 + 0.4, z), trunkR * 1.5, trunkR * 1.14, 9), Transform3D.IDENTITY)  # root flare
	var asymA: float = leanA + r.range(-0.8, 0.8); var asym: float = r.range(0.1, 0.35)
	var crownR: float = Ht * (0.42 if ficus else 0.47) * (0.8 if street else 1.0) * r.range(0.9, 1.1)
	var crownH: float = Ht - forkH
	var C := Vector3(TOP.x + cos(asymA) * crownR * asym, TOP.y + crownH * 0.5, TOP.z + sin(asymA) * crownR * asym)
	var cs: float = Ht * (0.11 if ficus else 0.07) * (0.85 if street else 1.0)
	var cl: Array = clusters["foliageFicus" if ficus else "foliage"]
	var addCluster := func(p: Vector3, s: float, brown := false) -> void:
		var dd := Vector3((p.x - C.x) / crownR, (p.y - C.y) / (crownH * 0.5 + 0.01), (p.z - C.z) / crownR)
		var depth := minf(1.0, dd.length())
		var c: Color
		if ficus:
			var k: float = r.range(0.8, 1.05); c = Color(k * 0.95, k, k * 0.85)
		elif brown: c = Color(r.range(0.95, 1.1), r.range(0.62, 0.75), r.range(0.4, 0.5))
		else: c = Color(1.05, 0.9, 0.62)
		var sh := 0.68 + 0.4 * depth
		cl.append({"p": p, "s": s * r.range(0.85, 1.15), "ry": r.range(0, 6.3), "rx": r.range(-0.4, 0.4), "c": Color(c.r * sh * 1.06, c.g * sh, c.b * sh * 0.86),
			"n": Vector3(dd.x, dd.y + 0.25, dd.z).normalized()})
	var tips := []
	var addSpray := func(p: Vector3, dir: Vector3, s: float) -> void:
		tips.append(p)
		if not ficus: sprays.append({"p": p, "dir": dir.normalized(), "s": s * r.range(0.8, 1.2) * 1.7, "ry": r.range(0, 6.3), "c": r.range(0.8, 1.05)})
	var nLimbs: int = r.int(4, 6) if ficus else r.int(3, 5)
	var az0: float = r.range(0, TAU)
	var lead := Vector3(C.x + r.range(-0.3, 0.3), y0 + Ht * 0.82, C.z + r.range(-0.3, 0.3))
	for i in nLimbs:
		var az: float = az0 + i * 2.4 + r.range(-0.3, 0.3)  # golden-angle spiral up the leader
		var top := TOP.lerp(lead, float(i) / nLimbs * (0.25 if ficus else r.range(0.2, 0.45)))
		var el: float = r.range(0.7, 1.05) if ficus else r.range(0.45, 0.95)
		var reach := 1 + 0.45 * cos(az - asymA) * asym * 2
		var L1: float = crownR * r.range(0.6, 0.85) * reach / maxf(0.5, sin(el)) * 0.75
		var e1 := top + dirOf(az, el) * L1
		limbIn(barkB, top, e1, trunkR * 0.6, trunkR * 0.3, 6, 0.3, r)
		if ficus: addCluster.call(top.lerp(e1, r.range(0.55, 0.75)), cs * 0.85)
		var nSec := 2 if q == 0 else 3
		for j in nSec:
			var t0: float = 1.0 if j == nSec - 1 else r.range(0.3, 0.75)
			var s0 := top.lerp(e1, t0)
			var az2: float = az + r.range(-0.9, 0.9); var el2: float = minf(1.35, el + r.range(-0.25, 0.45))
			var L2: float = crownR * r.range(0.3, 0.55)
			var e2 := s0 + dirOf(az2, el2) * L2
			var dv := Vector3((e2.x - C.x) / crownR, (e2.y - C.y) / (crownH * 0.55), (e2.z - C.z) / crownR)
			if dv.length() > 1:
				dv = dv.normalized(); e2 = Vector3(C.x + dv.x * crownR, C.y + dv.y * crownH * 0.55, C.z + dv.z * crownR)
			barkB.geom(tube(s0, e2, trunkR * 0.28, trunkR * 0.09, 4), Transform3D.IDENTITY)
			if ficus:
				addCluster.call(e2, cs); addCluster.call(s0.lerp(e2, r.range(0.45, 0.65)), cs * 0.85)
			else:
				addSpray.call(e2, e2 - s0, 1.0)
				if q > 0: addSpray.call(s0.lerp(e2, 0.5), e2 - s0 + Vector3(0, 0.5, 0), 0.8)
			var nTw := 1 if q == 0 else (3 if ficus else 2)
			for k in nTw:
				var tw: Vector3 = e2 + dirOf(az2 + r.range(-1.2, 1.2), el2 + r.range(-0.3, 0.5)) * L2 * r.range(0.4, 0.6)
				if q > 0 and (ficus or q == 1): barkB.geom(tube(e2, tw, trunkR * 0.09, 0.01, 3), Transform3D.IDENTITY)
				if ficus: addCluster.call(tw, cs * r.range(0.75, 0.95))
				else: addSpray.call(tw, tw - e2, 0.8)
	limbIn(barkB, TOP, lead, trunkR * 0.5, trunkR * 0.12, 6, 0.2, r)
	if ficus:
		addCluster.call(Vector3(lead.x, y0 + Ht * 0.88, lead.z), cs * 1.05)
		for i in [8, 14, 18][q]:  # dense evergreen shell
			var a: float = r.range(0, TAU); var u: float = r.range(-0.35, 0.95); var sr := sqrt(1 - u * u)
			addCluster.call(Vector3(C.x + cos(a) * sr * crownR * 0.88, C.y + u * crownH * 0.48, C.z + sin(a) * sr * crownR * 0.88), cs * 0.95)
	else:
		addSpray.call(lead, Vector3.UP, 1.1)
		for i in [3, 6, 8][q]:  # the few brown leaves still clinging in January, on twig tips
			if tips.is_empty(): break
			var t: Vector3 = tips[r.int(0, tips.size() - 1)]
			addCluster.call(t - Vector3(0, 0.1, 0), cs * r.range(0.4, 0.65), true)
	return {"C": C, "crownR": crownR}
func _section_trees() -> void:
	for t in trees:
		var tr := makeTree(t.x, t.z, L.H.lawn, t.kind, t.height, t.seed)
		contact(tr.C.x + SHADOW_DIR.x * tr.crownR * 0.3, tr.C.z + SHADOW_DIR.y * tr.crownR * 0.3, tr.crownR * 0.95, 0.28)
		contact(t.x, t.z, 0.8, 0.45)
	var W := 0.65  # street trees in a cast-iron grated well with a dirt centre
	var grate := []
	for s in [-1, 1]:
		grate.append(["metalDark", gbox(2 * W + 0.06, 0.03, 0.06, 0, 0.015, s * W)]); grate.append(["metalDark", gbox(0.06, 0.03, 2 * W + 0.06, s * W, 0.015, 0)])
	for i in 8:
		var a := i / 8.0 * TAU + PI / 8; var rr := 0.33; var ro := W / maxf(absf(cos(a)), absf(sin(a)))
		grate.append(["metalDark", gbox(0.035, 0.025, ro - rr, cos(a) * (rr + ro) / 2, 0.012, sin(a) * (rr + ro) / 2, PI / 2 - a)])
	for f in L.furniture:
		if f.kind != "streettree": continue
		var seed_: int = int(f.get("seed", roundi(f.x * 100 + f.z)))
		makeTree(f.x, f.z, L.H.sidewalk - 0.03, "plane" if seed_ % 3 == 0 else "ficus", 6 + (seed_ % 100) / 50.0, seed_, true)
		rectXZ(B("path"), f.x - W, f.x + W, f.z - W, f.z + W, L.H.sidewalk + 0.002, 0.45)
		place(grate, f.x, L.H.sidewalk, f.z, f.get("heading", 0.0))
		contact(f.x, f.z, 1.0, 0.45)
	var lv := B("lawnDrySoft")  # fallen leaves under the plane trees (static flecks; r = AO, g = alpha)
	for t in trees:
		if t.kind != "plane": continue
		for k in (40 if q else 12):
			var a: float = rng.range(0, 6.3); var d: float = sqrt(rng.next()) * t.height * 0.45
			oquad(lv, t.x + cos(a) * d, t.z + sin(a) * d, cos(a * 3), sin(a * 3), 0.09, 0.07, L.H.lawn + 0.0015, false, Color(0.82, 1.0, 0.0))
	for name in clusters:  # leaf clusters: one MultiMesh per kind, per-instance colour
		var list: Array = clusters[name]
		if list.is_empty(): continue
		var g := _leafCluster(name); var xfs := []; var cols := []
		for c in list:
			xfs.append(Transform3D(Basis.from_euler(Vector3(c.rx, c.ry, 0), EULER_ORDER_YXZ).scaled(Vector3.ONE * c.s), c.p))
			cols.append(c.c)
		_multimesh(name, g, mat(name), xfs, cols, q == 2)
	if not sprays.is_empty():  # winter twig tier (plane trees): three crossed cards per spray
		var g := _twigSpray(); var xfs := []; var cols := []
		for s in sprays:
			var up: Vector3 = (s.dir + Vector3(0, 0.6, 0)).normalized()
			var ref := Vector3.RIGHT if absf(up.y) > 0.95 else Vector3.UP
			var xa := ref.cross(up).normalized(); var za := xa.cross(up)
			var b := Basis(xa, up, za)
			if b.determinant() < 0: b = Basis(xa, up, -za)
			xfs.append(Transform3D(Basis(up, s.ry) * b * Basis.from_scale(Vector3.ONE * s.s), s.p))
			cols.append(Color(s.c, s.c, s.c))
		_multimesh("twigs", g, mat("foliageBare"), xfs, cols, false)
## a loose spray of crossed leaf cards; normals bent out from the cluster centre (rounded crown)
func _leafCluster(name: String) -> Dictionary:
	var r = RngLib.makeRng("roads-leaf-" + name)
	var parts := []; var nC: int = [4, 5, 5][q]
	for i in nC:
		var u: float = r.range(-0.5, 1); var th: float = float(i) / nC * TAU + r.range(-0.4, 0.4)
		var sr := sqrt(1 - u * u); var rad: float = r.range(0.15, 0.45)
		var c := Vector3(sr * cos(th) * rad, u * rad * 0.7, sr * sin(th) * rad)
		var n := Vector3(cos(th) * r.range(0.2, 1), r.range(0.3, 1), sin(th) * r.range(0.2, 1)).normalized()
		var card := gplane(r.range(0.95, 1.25), r.range(0.8, 1.05))
		var up := Vector3.RIGHT if absf(n.y) > 0.9 else Vector3.UP
		var bx := up.cross(n).normalized(); var by := n.cross(bx)
		var g := gxf(card, Transform3D(Basis(n, r.range(0, 3)) * Basis(bx, by, n), c))
		for k in g.n.size(): g.n[k] = (g.p[k].normalized() * 0.7 + n * 0.3).normalized()
		parts.append(g)
	return gcat(parts)
func _twigSpray() -> Dictionary:
	var parts := []
	for k in 3: parts.append(gxf(gplane(1, 1), Transform3D(Basis.from_euler(Vector3(0.12 * (k - 1), k * PI / 3, 0), EULER_ORDER_YXZ), Vector3.ZERO) * M(0, 0.5, 0)))
	return gcat(parts)
func _multimesh(name: String, g: Dictionary, m: Material, xfs: Array, cols: Array, cast: bool) -> MultiMeshInstance3D:
	var mesh := _upload(g.p, g.n, g.u, PackedColorArray(), g.i, m)
	var mm := MultiMesh.new()
	mm.transform_format = MultiMesh.TRANSFORM_3D
	mm.use_colors = not cols.is_empty()
	mm.mesh = mesh
	mm.instance_count = xfs.size()
	for i in xfs.size():
		mm.set_instance_transform(i, xfs[i])
		if mm.use_colors: mm.set_instance_color(i, cols[i])
	var mi := MultiMeshInstance3D.new()
	mi.name = name; mi.multimesh = mm
	mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_ON if cast else GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	add_child(mi)
	stats[name] = {"tris": g.i.size() / 3 * xfs.size(), "instances": xfs.size(), "cast": cast}
	return mi

# ============================================================================ 8. furniture
func cobra(y := 8.5) -> Dictionary: return gxf(gsphere(1, 8 if q else 6, 4 if q else 3, PI * 0.6), M(0, y, 2.25, 0, 0.27, 0.13, 0.45))
func lensG(y := 8.47) -> Dictionary: return gxf(gdisc(1, 10 if q else 6), Transform3D(Basis(Vector3(1, 0, 0), PI) * Basis.from_scale(Vector3(0.2, 1, 0.33)), Vector3(0, y - 0.02, 2.3)))
## quad facing +Z with its UVs inside a sign-atlas cell (w × h metres, centre x, y, z)
func signQuad(idx: int, w: float, h: float, x: float, y: float, z: float) -> Array:
	if not signs.has("cells"): return []
	var c: Dictionary = signs.cells[idx]
	return [["signs", gxf(gplane(w, h, Rect2(c.u0, c.v0, c.u1 - c.u0, c.v1 - c.v0)), M(x, y, z))]]
func signOct(idx: int, r: float, x: float, y: float, z: float) -> Array:
	if not signs.has("cells"): return []
	var c: Dictionary = signs.cells[idx]
	var g := _g()
	g.p.append(Vector3.ZERO); g.n.append(Vector3(0, 0, 1)); g.u.append(Vector2((c.u0 + c.u1) / 2, (c.v0 + c.v1) / 2))
	for i in 8:
		var a := PI / 8 + i * PI / 4
		g.p.append(Vector3(cos(a) * r, sin(a) * r, 0)); g.n.append(Vector3(0, 0, 1))
		g.u.append(Vector2(c.u0 + (c.u1 - c.u0) * (cos(a) * 0.5 + 0.5), c.v0 + (c.v1 - c.v0) * (0.04 + 0.92 * (sin(a) * 0.5 + 0.5))))
	for i in 8: g.i.append_array([0, 1 + i, 1 + (i + 1) % 8])
	return [["signs", gxf(g, M(x, y, z))]]
func _section_furniture() -> void:
	var MODELS := {}
	MODELS.streetlight = [["metalPole", cyl(0.2, 0.24, 0.45, 8, 0, 0, 0, true)], ["metalPole", cyl(0.07, 0.12, 8.5, 8, 0, 0, 0, true)],
		["metalPole", tube(Vector3(0, 8.15, 0), Vector3(0, 8.5, 1.9), 0.06, 0.045, 6)], ["metalPole", cobra()], ["streetLamp", lensG()]]
	MODELS.parklamp = [["metalDark", cyl(0.13, 0.17, 0.55, 10)], ["metalDark", cyl(0.055, 0.075, 3.2, 8, 0, 0.55)], ["metalDark", cyl(0.12, 0.08, 0.12, 10, 0, 3.7)],
		["streetLamp", gxf(glathe([Vector2(0.02, 0), Vector2(0.16, 0.06), Vector2(0.21, 0.24), Vector2(0.17, 0.42), Vector2(0.06, 0.52), Vector2(0.0, 0.54)], SEG(8)), M(0, 3.8, 0))],
		["metalDark", gxf(gcylY(0.0, 0.1, 0.16, SEG(10)), M(0, 4.32, 0))]]
	MODELS.meter = [["metalPole", cyl(0.035, 0.04, 1.02, 6, 0, 0, 0, true)], ["metalDark", gbox(0.13, 0.06, 0.12, 0, 1.04, 0)], ["metalPaint", gbox(0.19, 0.27, 0.15, 0, 1.2, 0)],
		["metalPole", gxf(gsphere(0.095, 6, 2, PI / 2), M(0, 1.33, 0, 0, 1, 0.75, 0.85))], ["glass", gbox(0.12, 0.07, 0.02, 0, 1.36, 0.06)], ["metalDark", gbox(0.1, 0.05, 0.02, 0, 1.24, 0.08)]]
	MODELS.hydrant = [["trim", cyl(0.17, 0.19, 0.08, 10)], ["trim", cyl(0.13, 0.14, 0.5, 10, 0, 0.08)], ["trim", cyl(0.16, 0.16, 0.05, 10, 0, 0.5)],
		["paintYellow", gxf(gsphere(0.15, 10, 4, PI / 2), M(0, 0.58, 0))], ["paintYellow", cyl(0.03, 0.03, 0.06, 6, 0, 0.72)],
		["trim", tube(Vector3(-0.2, 0.42, 0), Vector3(0.2, 0.42, 0), 0.05, 0.05, 8, false)], ["trim", tube(Vector3(0, 0.36, 0), Vector3(0, 0.36, 0.2), 0.065, 0.065, 8, false)],
		["metalDark", cyl(0.035, 0.035, 0.03, 5, -0.22, 0.4, 0)], ["metalDark", cyl(0.035, 0.035, 0.03, 5, 0.22, 0.4, 0)]]
	MODELS.payphone = [["metalDark", gbox(0.12, 1.1, 0.12, 0, 0.55, -0.05)], ["metalDark", gbox(0.3, 0.05, 0.3, 0, 0.025, -0.05)], ["metalPaint", gbox(0.38, 0.62, 0.22, 0, 1.38, 0)],
		["metalPole", gbox(0.3, 0.5, 0.02, 0, 1.4, 0.115)], ["metalDark", gbox(0.11, 0.14, 0.015, 0.06, 1.38, 0.128)], ["metalDark", gbox(0.06, 0.26, 0.07, -0.13, 1.42, 0.15)],
		["metalPaint", gbox(0.36, 0.03, 0.16, 0, 1.06, 0.15)], ["metalPaint", gbox(0.58, 0.06, 0.44, 0, 1.95, 0.05)],
		["metalPaint", gbox(0.04, 0.55, 0.38, -0.28, 1.65, 0.05)], ["metalPaint", gbox(0.04, 0.55, 0.38, 0.28, 1.65, 0.05)], ["metalPaint", gbox(0.58, 0.2, 0.04, 0, 2.08, 0.245)]]
	MODELS.payphone.append_array(signQuad(1, 0.54, 0.16, 0, 2.08, 0.27))
	MODELS.mailbox = [["paintBlue", gbox(0.48, 0.72, 0.5, 0, 0.62, 0)], ["paintBlue", gxf(gcylY(0.25, 0.25, 0.48, SEG(10), false, -PI / 2, PI), Transform3D(Basis(Vector3(0, 0, 1), -PI / 2), Vector3(-0.24, 0.98, 0)))],
		["metalDark", gbox(0.38, 0.08, 0.05, 0, 0.96, 0.24)], ["trim", gbox(0.3, 0.12, 0.005, 0, 0.7, 0.253)]]
	for ab in [[-0.2, -0.2], [0.2, -0.2], [-0.2, 0.2], [0.2, 0.2]]: MODELS.mailbox.append(["paintBlue", gbox(0.05, 0.26, 0.05, ab[0], 0.13, ab[1])])
	MODELS.trashcan = [["paintGreen", glathe([Vector2(0.0, 0), Vector2(0.25, 0), Vector2(0.27, 0.05), Vector2(0.28, 0.75), Vector2(0.3, 0.8), Vector2(0.0, 0.8)], SEG(12))],
		["metalDark", cyl(0.3, 0.3, 0.05, 12, 0, 0.76)], ["paintGreen", gxf(gsphere(0.3, SEG(12), 3, PI / 2), M(0, 0.8, 0, 0, 1, 0.55, 1))], ["metalDark", gbox(0.26, 0.1, 0.06, 0, 0.88, 0.25)]]
	if q > 0:
		for i in 10:
			var a := i / 10.0 * TAU
			MODELS.trashcan.append(["paintGreen", gbox(0.04, 0.62, 0.025, sin(a) * 0.285, 0.42, cos(a) * 0.285, a)])
	MODELS.busstop = [["metalPaint", gbox(3.9, 0.1, 1.65, 0, 2.6, -0.05)], ["metalPaint", gbox(3.95, 0.16, 0.06, 0, 2.55, 0.78)], ["glass", gbox(3.5, 1.9, 0.03, 0, 1.25, -0.7)],
		["glass", gbox(0.03, 1.9, 1.15, -1.8, 1.25, -0.1)], ["metalPaint", gbox(0.12, 1.95, 1.25, 1.8, 1.25, -0.1)], ["metalDark", gbox(2.2, 0.05, 0.38, 0, 0.47, -0.45)],
		["metalDark", gbox(0.05, 0.45, 0.05, -0.9, 0.23, -0.45)], ["metalDark", gbox(0.05, 0.45, 0.05, 0.9, 0.23, -0.45)], ["metalPole", cyl(0.035, 0.035, 2.9, 6, 2.6, 0, 0.6)],
		["paintYellow", gbox(0.04, 0.45, 0.35, 2.6, 2.6, 0.6)]]
	for xz in [[-1.8, -0.7], [1.8, -0.7], [-1.8, 0.55], [1.8, 0.55]]: MODELS.busstop.append(["metalPole", cyl(0.045, 0.045, 2.55, 8, xz[0], 0, xz[1])])
	var octB := Transform3D(Basis(Vector3(0, 0, 1), PI / 8) * Basis(Vector3(1, 0, 0), PI / 2), Vector3(0, 2.2, 0.024))
	MODELS.stopsign = [["metalPole", cyl(0.03, 0.03, 2.45, 6)], ["metalPole", gxf(gcylY(0.39, 0.39, 0.012, 8), octB.translated_local(Vector3(0, -0.006, 0)))]]
	var so := signOct(0, 0.38, 0, 2.2, 0.038)
	if so.is_empty(): so = [["paintRed", gxf(gcylY(0.37, 0.37, 0.004, 8), Transform3D(octB.basis, Vector3(0, 2.2, 0.034)))]]
	MODELS.stopsign.append_array(so)
	var SPPOLE_H := 11.0  # SP outer sidewalk: wooden utility poles carry the cobra heads and the overhead wires
	MODELS.utilitypole = [["wood", cyl(0.12, 0.17, SPPOLE_H, 7)], ["wood", gbox(0.1, 0.1, 2.4, 0, SPPOLE_H - 0.5, 0.3)], ["wood", gbox(0.09, 0.09, 1.8, 0, SPPOLE_H - 1.3, 0.2)],
		["metalPole", tube(Vector3(0, 7.9, 0.1), Vector3(0, 8.3, 1.9), 0.05, 0.04, 6)], ["metalPole", cobra(8.3)], ["streetLamp", lensG(8.27)], ["metalDark", gbox(0.16, 0.05, 0.05, 0, 7.0, 0.1)]]
	for zz in [-0.75, 0.3, 1.35]: MODELS.utilitypole.append(["trim", cyl(0.035, 0.045, 0.14, 6, 0, SPPOLE_H - 0.45, zz)])
	var transformerCan := [["metalPaint", cyl(0.28, 0.28, 0.9, 10, 0, SPPOLE_H - 2.6, -0.45)], ["metalPaint", cyl(0.3, 0.3, 0.06, 10, 0, SPPOLE_H - 1.7, -0.45)]]
	MODELS.streetlightFar = [["metalPole", cyl(0.07, 0.12, 8.5, 5, 0, 0, 0, true)], ["metalPole", tube(Vector3(0, 8.15, 0), Vector3(0, 8.5, 1.9), 0.06, 0.045, 4)],
		["metalPole", gxf(gsphere(1, 6, 3, PI * 0.6), M(0, 8.5, 2.25, 0, 0.27, 0.13, 0.45))]]
	var CAST := {"streetlight": castPoles(MODELS.streetlight), "parklamp": castPoles(MODELS.parklamp), "utilitypole": castPoles(MODELS.utilitypole)}
	var CONTACT_R := {"streetlight": [0.6, 0.55], "parklamp": [0.5, 0.55], "meter": [0.3, 0.5], "hydrant": [0.42, 0.6], "newsbox": [0.45, 0.65], "payphone": [0.5, 0.55],
		"mailbox": [0.5, 0.65], "trashcan": [0.5, 0.65], "busstop": [1.2, 0.45, 2.0], "stopsign": [0.25, 0.45]}
	var NEWS_PAINT := ["paintBlue", "paintRed", "paintYellow", "paintGreen"]
	var newsbox := func(c: String, idx: int) -> Array:
		var m := [[c, gbox(0.5, 0.62, 0.42, 0, 0.66, 0)], [c, gbox(0.52, 0.05, 0.44, 0, 0.995, 0)], ["metalDark", gbox(0.42, 0.34, 0.02, 0, 0.69, 0.205)],
			["glass", gbox(0.37, 0.28, 0.01, 0, 0.69, 0.214)], ["metalDark", gbox(0.16, 0.1, 0.08, 0.13, 1.065, 0.11)], ["metalDark", gbox(0.48, 0.05, 0.4, 0, 0.31, 0)]]
		for ab in [[-0.2, -0.16], [0.2, -0.16], [-0.2, 0.16], [0.2, 0.16]]: m.append(["metalDark", gbox(0.035, 0.3, 0.035, ab[0], 0.15, ab[1])])
		m.append_array(signQuad(idx, 0.44, 0.1, 0, 0.93, 0.212))
		return m
	var bx: float = L.BLOCK.x + L.STREET.propertyOffset; var bz: float = L.BLOCK.z + L.STREET.propertyOffset
	var spPoles := []; var newsI := 0
	for f in L.furniture:
		var y: float = L.groundHeight(f.x, f.z)
		var h: float = f.heading
		match f.kind:
			"streetlight":
				var d: float = L.stadiumDist(f.x, f.z)
				if absf(f.x) < L.BLOCK.x and absf(f.z) < L.BLOCK.z and d > ROUT and d < RP:
					place(CAST.utilitypole, f.x, L.H.sidewalk, f.z, h)
					if spPoles.size() % 3 == 1: place(transformerCan, f.x, L.H.sidewalk, f.z, h)
					spPoles.append(f)
				elif absf(f.x) < bx and absf(f.z) < bz: place(CAST.streetlight, f.x, L.H.sidewalk, f.z, h)  # only the play area's own lights cast
				elif absf(f.x) < CTX_X and absf(f.z) < CTX_Z: place(MODELS.streetlight, f.x, L.H.sidewalk, f.z, h)
				else: place(MODELS.streetlightFar, f.x, L.H.sidewalk, f.z, h)
			"parklamp": place(CAST.parklamp, f.x, L.H.sidewalk, f.z, h)
			"newsbox":
				var k := newsI; newsI += 1
				place(newsbox.call(NEWS_PAINT[k % 4], 2 + (k * 3 + 1) % 4), f.x, y, f.z, h)
			"streettree": pass
			_:
				if MODELS.has(f.kind): place(MODELS[f.kind], f.x, L.H.sidewalk, f.z, h)
		var cr = CONTACT_R.get(f.kind)
		if cr != null: contact(f.x, f.z, cr[0], cr[1], -h, cr[2] if cr.size() > 2 else 1.0)
	# wires between consecutive SP poles + service drops to the facades (own non-casting bucket)
	var wb := B("metalDark")  # wires: same non-casting draw as the other dark steel
	var order := []
	for f in spPoles: order.append({"f": f, "t": _stadT(f.x, f.z)})
	order.sort_custom(func(a, b): return a.t < b.t)
	var local := func(f: Dictionary, lx: float, ly: float, lz: float) -> Vector3:
		var c := cos(f.heading); var s := sin(f.heading)
		return Vector3(f.x + lx * c + lz * s, L.H.sidewalk + ly, f.z - lx * s + lz * c)
	var wire := func(p0: Vector3, p1: Vector3, sag: float, r: float) -> void:
		var n: int = [4, 6, 7][q]; var prev := p0
		for i in range(1, n + 1):
			var t := float(i) / n
			var p := p0.lerp(p1, t) - Vector3(0, sag * 4 * t * (1 - t), 0)
			wb.geom(tube(prev, p, r, r, 3), Transform3D.IDENTITY); prev = p
	var spanMax := 0.0
	for i in spPoles.size():
		var mn := INF
		for j in spPoles.size():
			if j != i: mn = minf(mn, Vector2(spPoles[i].x - spPoles[j].x, spPoles[i].z - spPoles[j].z).length())
		spanMax = maxf(spanMax, mn)
	spanMax *= 1.4
	for i in order.size():
		var a: Dictionary = order[i].f; var b: Dictionary = order[(i + 1) % order.size()].f
		var dist := Vector2(a.x - b.x, a.z - b.z).length()
		if dist > spanMax: continue
		for wl in [[-0.75, SPPOLE_H - 0.38, 0.015, 0.55], [0.3, SPPOLE_H - 0.38, 0.015, 0.55], [1.35, SPPOLE_H - 0.38, 0.015, 0.6], [0.1, 7.0, 0.024, 0.8], [0.1, 6.6, 0.018, 0.9]]:
			wire.call(local.call(a, 0, wl[1], wl[0]), local.call(b, 0, wl[1], wl[0]), wl[3] * dist / 34.0, wl[2])
	for f in spPoles:
		if absf(f.x) > S: continue
		for k in [-1, 1]:
			var tx := cos(f.heading); var tz := -sin(f.heading)
			var along: float = k * rng.range(5, 10)
			wire.call(local.call(f, 0, 6.8, 0.1), Vector3(f.x + tx * along, rng.range(5.4, 6.6), signf(f.z) * RP), 0.35, 0.009)
## parametric position (0..1) of a point around the South Park loop, in layout.stadiumPoint order
func _stadT(x: float, z: float) -> float:
	var r: float = L.stadiumDist(x, z); var n := ceili(L.stadiumLength(r) / 0.25)
	var best := 0.0; var bd := INF
	for i in n:
		var p: Dictionary = L.stadiumPoint(r, float(i) / n)
		var d: float = (p.x - x) ** 2 + (p.z - z) ** 2
		if d < bd: bd = d; best = float(i) / n
	return best

# ============================================================================ 9. signals
var lampColor := {"r": Color(1, 0.06, 0.03), "y": Color(1, 0.5, 0.04), "g": Color(0.1, 1, 0.5), "walk": Color(0.95, 0.95, 0.9), "hand": Color(1, 0.35, 0.04)}
func _head(x: float, y: float, z: float, h: float, si: int, grp: String) -> void:  # 3-lamp vehicle head, faces h, top at y
	var m := M(x, y, z, h); var housing := B("signalHousing", {"cast": 1})
	housing.geom(gbox(0.36, 1.05, 0.26, 0, -0.52, 0), m)
	housing.geom(gbox(0.56, 1.25, 0.03, 0, -0.52, -0.15), m)
	var kinds := ["r", "y", "g"]
	for i in 3:
		var ly := -0.2 - i * 0.33
		housing.geom(gxf(gcylY(0.15, 0.15, 0.22, SEG(10), true, -PI / 2, PI), Transform3D(Basis(Vector3(1, 0, 0), PI / 2), Vector3(0, ly + 0.02, 0.11))), m)  # visor
		lamps.append({"p": m * Vector3(0, ly, 0.135), "h": h, "sig": si, "grp": grp, "kind": kinds[i]})
func _pedHead(x: float, y: float, z: float, h: float, si: int, grp: String) -> void:
	var m := M(x, y, z, h); var housing := B("signalHousing", {"cast": 1})
	housing.geom(gbox(0.4, 0.42, 0.22), m); housing.geom(gbox(0.44, 0.04, 0.2, 0, 0.22, 0.1), m)
	lamps.append({"p": m * Vector3(0, 0, 0.115), "h": h, "sig": si, "grp": grp, "kind": "ped"})
func _section_signals() -> void:
	var poleB := B("metalPole", {"cast": 1})
	for si in L.signals.size():
		var sg: Dictionary = L.signals[si]
		sig_offsets.append(sg.offset)
		for s in L.streets:
			if not ((s.axis == "z" and s.at == sg.x) or (s.axis == "x" and s.at == sg.z)): continue
			var grp := "ns" if s.axis == "z" else "ew"
			var dirs := [s.flow] if s.oneWay else [1, -1]
			for t in dirs:
				var T := Vector2(0, t) if s.axis == "z" else Vector2(t, 0)
				var R := Vector2(-T.y, T.x)
				var far := HW + 3.9; var side := HW + 0.7
				var px: float = sg.x + R.x * side + T.x * far; var pz: float = sg.z + R.y * side + T.y * far
				var hFace := atan2(-T.x, -T.y); var armY := 5.9
				poleB.geom(cyl(0.12, 0.16, 6.3, 10), M(px, L.H.sidewalk, pz))
				poleB.geom(cyl(0.22, 0.26, 0.3, 10), M(px, L.H.sidewalk, pz)); contact(px, pz, 0.7, 0.55)
				var reach: float = side + 0.6 if s.oneWay else side - LANE * 0.5 + 0.4
				var ex := px - R.x * reach; var ez := pz - R.y * reach
				poleB.geom(tube(Vector3(px, L.H.sidewalk + armY, pz), Vector3(ex, L.H.sidewalk + armY + 0.25, ez), 0.11, 0.06, 8), Transform3D.IDENTITY)
				poleB.geom(tube(Vector3(px, L.H.sidewalk + armY + 0.9, pz), Vector3(px - R.x * reach * 0.45, L.H.sidewalk + armY + 0.1, pz - R.y * reach * 0.45), 0.025, 0.025, 4), Transform3D.IDENTITY)
				for o in ([1.5, 0.5, -0.5] if s.oneWay else [1.5, 0.5]):
					_head(sg.x + T.x * far + R.x * o * LANE, L.H.sidewalk + armY - 0.05, sg.z + T.y * far + R.y * o * LANE, hFace, si, grp)
				_head(px + T.x * 0.25 - R.x * 0.25, L.H.sidewalk + 3.6, pz + T.y * 0.25 - R.y * 0.25, hFace, si, grp)
				if s.oneWay:  # far-left 4 m pole
					var qx: float = sg.x - R.x * side + T.x * far; var qz: float = sg.z - R.y * side + T.y * far
					poleB.geom(cyl(0.08, 0.1, 4, 8), M(qx, L.H.sidewalk, qz))
					_head(qx, L.H.sidewalk + 4.05, qz, hFace, si, grp)
		for sx in [-1, 1]:  # pedestrian heads on a short post at each corner
			for sz in [-1, 1]:
				var px: float = sg.x + sx * (HW + 2.6); var pz: float = sg.z + sz * (HW + 2.6)
				poleB.geom(cyl(0.06, 0.07, 3.0, 8), M(px, L.H.sidewalk, pz))
				_pedHead(px, L.H.sidewalk + 2.7, pz, atan2(float(-sx), 0.0), si, "ew")
				_pedHead(px, L.H.sidewalk + 2.2, pz, atan2(0.0, float(-sz)), si, "ns")
	# lenses: one MultiMesh; library signalLamp emissive = instance colour × intensity, rewritten only on change
	var lens := gxf(gdisc(0.115, 12), Transform3D(Basis(Vector3(1, 0, 0), PI / 2), Vector3.ZERO))
	var xfs := []; var cols := []
	for l in lamps:
		xfs.append(Transform3D(Basis(Vector3.UP, l.h), l.p)); cols.append(Color(0, 0, 0))
	lens_mm = _multimesh("signalLenses", lens, mat("signalLamp"), xfs, cols, false).multimesh
	lamp_state.resize(lamps.size()); lamp_state.fill(-1)

func _phase(state, si: int) -> String:
	if state is Dictionary:
		var sigs = state.get("signals")
		if sigs is Array and si < sigs.size() and sigs[si] is Dictionary and sigs[si].has("phase"): return sigs[si].phase
	var t: float = state.get("t", 0.0) if state is Dictionary else 0.0  # sim without signals yet: same cycle as world.mjs
	var total := 0.0
	for c in L.SIGNAL_CYCLE: total += c[1]
	var s := fposmod(t + sig_offsets[si], total)
	for c in L.SIGNAL_CYCLE:
		if s < c[1]: return c[0]
		s -= c[1]
	return "all-red"

func update(state, dt: float, camera = null) -> void:
	var c3 = camera if camera != null else cam_node
	if grass_mi != null and c3 != null:
		var cp: Vector3 = c3.global_position
		grass_mi.visible = L.stadiumDist(cp.x, cp.z) < LAWN + grass_maxR and cp.y < grass_maxR * 1.5
	if lens_mm == null: return
	flash += dt
	var blinkOff := fmod(flash, 1.0) > 0.5
	for i in lamps.size():
		var l: Dictionary = lamps[i]
		var ph := _phase(state, l.sig)
		var mine := ph.begins_with(l.grp)
		var c = null; var st := 0
		if l.kind == "ped":
			if mine and ph.ends_with("green"): c = lampColor.walk; st = 2
			elif not (mine and ph.ends_with("yellow") and blinkOff): c = lampColor.hand; st = 1
		else:
			var on: bool = (mine and ph.ends_with("green")) if l.kind == "g" else ((mine and ph.ends_with("yellow")) if l.kind == "y" else (not mine or ph == "all-red"))
			if on: c = lampColor[l.kind]; st = 1
		if st == lamp_state[i]: continue
		lamp_state[i] = st
		if c == null: c = Color(0.03, 0.02, 0.015) if l.kind == "ped" else lampColor[l.kind] * 0.03
		lens_mm.set_instance_color(i, c)

# ============================================================================ 4b. ageing, litter and leaf dressing (A4 / A10)
## ground decal from the library atlas (oil, tyre, gum, crack, stain, leaves, stencil, patch): 0–1 UV inside a cell
func decal(kind: String, x: float, z: float, ang: float, hl: float, hw: float, y: float) -> void:
	if DA.is_empty() or NO_DECALS: return
	if q == 0 and (drng.next() < 0.5 or absf(x) > CTX_X or absf(z) > CTX_Z): return  # low tier: half, block only
	var ids = DA.get("kinds", {}).get(kind)
	if ids == null or ids.is_empty(): return
	var c: Array = DA.cells[int(ids[floori(drng.next() * ids.size())])]
	var tx := cos(ang); var tz := sin(ang); var nx := -tz; var nz := tx; var v := []
	var b := B("groundDecals")
	for st in [[-1, -1], [1, -1], [1, 1], [-1, 1]]:
		v.append(b.vert(x + tx * hl * st[0] + nx * hw * st[1], y, z + tz * hl * st[0] + nz * hw * st[1], 0, 1, 0, c[0] if st[0] < 0 else c[2], c[1] if st[1] < 0 else c[3]))
	b.quad(v[0], v[1], v[2], v[3])
func walkOK(x: float, z: float) -> bool: return dep(x, z) < 0.002 and L.surfaceAt(x, z) == "sidewalk"
## contact ribbon: the contact material darkens from the edge line (uv 0.5) to w out (uv 1). samples: [x, z, nx, nz, y]
func contactRibbon(samples: Array, w0: float, w1: float, k0: float, seed_: float) -> void:
	if NO_DECALS or samples.size() < 2: return
	var b := B("contact"); var prev := []
	for i in samples.size():
		var sm_: Array = samples[i]
		var t := seed_ + i * 0.23; var w := w0 + (w1 - w0) * (0.5 + 0.5 * noise1(t)); var k := k0 * (0.7 + 0.3 * noise1(t * 1.9 + 7))
		var row := [b.vert(sm_[0], sm_[4], sm_[1], 0, 1, 0, 0.5, 0.5, k), b.vert(sm_[0] + sm_[2] * w, sm_[4], sm_[1] + sm_[3] * w, 0, 1, 0, 0.5, 1.0, k)]
		if not prev.is_empty(): b.quad(prev[0], row[0], row[1], prev[1])
		prev = row
static func gocta() -> Dictionary:
	var g := _g()
	var P := [Vector3(1, 0, 0), Vector3(-1, 0, 0), Vector3(0, 1, 0), Vector3(0, -1, 0), Vector3(0, 0, 1), Vector3(0, 0, -1)]
	for sx in [0, 1]:
		for sy in [2, 3]:
			for sz in [4, 5]:
				var a: Vector3 = P[sx]; var b: Vector3 = P[sy]; var c: Vector3 = P[sz]
				var n := (a + b + c).normalized(); var base: int = g.p.size()
				for p in [a, b, c]: g.p.append(p); g.n.append(n); g.u.append(Vector2(p.x, p.z))
				if (b - a).cross(c - a).dot(n) > 0: g.i.append_array([base, base + 1, base + 2])
				else: g.i.append_array([base, base + 2, base + 1])
	return g
func _section_dressing() -> void:
	if tex != null:
		var at = tex.get("atlas")
		if at is Dictionary: DA = at.get("groundDecals", {})
	var r = drng
	var yRoad := Y_MARK + 0.0025; var yWalk: float = L.H.sidewalk + 0.003
	for p in L.parking:  # drips where cars sit
		if not r.chance(0.45): continue
		decal("oil", p.x + sin(p.heading) * r.range(-1.2, 1.2), p.z + cos(p.heading) * r.range(-1.2, 1.2), r.range(0, 6.3), r.range(0.35, 0.8), r.range(0.3, 0.6), yRoad)
	for s in near:
		var f := frame(s.axis, s.at, 1)
		for c in crossings(s):
			if absf(c) >= L.STREET_EXTENT: continue
			for dir in [-1, 1]:
				for o in [-1.5, -0.5, 0.5, 1.5]:  # oil and tyre polish in the queue before each stop bar
					var a: float = c + dir * (HW + 8 + r.range(0, 10))
					var p := fpt(f, a, o * LANE + r.range(-0.3, 0.3))
					var ang := 0.0 if s.axis == "x" else PI / 2
					if r.chance(0.7): decal("oil", p.x, p.y, r.range(0, 6.3), r.range(0.4, 0.9), r.range(0.4, 0.7), yRoad)
					if r.chance(0.5): decal("tyre", p.x, p.y, ang + r.range(-0.1, 0.1), r.range(2, 4), 0.45, yRoad)
		for side in [-1, 1]:  # sidewalk wear on both sides of the street
			var a: float = -L.STREET_EXTENT
			while a < L.STREET_EXTENT:
				var p := fpt(f, a, side * (HW + r.range(0.6, SWALK - 0.4)))
				a += r.range(4, 12)
				if not walkOK(p.x, p.y): continue
				var k: float = r.next()
				if k < 0.45: decal("gum", p.x, p.y, r.range(0, 6.3), r.range(0.5, 0.9), r.range(0.5, 0.9), yWalk)
				elif k < 0.7: decal("crack", p.x, p.y, r.range(0, 6.3), r.range(0.6, 1.3), r.range(0.3, 0.6), yWalk)
				elif k < 0.85: decal("stain", p.x, p.y, r.range(0, 6.3), r.range(0.5, 1.1), r.range(0.5, 1), yWalk)
				elif k < 0.92: decal("patch", p.x, p.y, 0.0 if s.axis == "x" else PI / 2, r.range(0.6, 1.2), r.range(0.5, 0.9), yWalk)
	for d in drains:
		var tx := 1.0 if d.f.nrm.y != 0 else 0.0
		var along := 0.0 if tx else PI / 2
		for lf in [[0.55, 0.22, 0.45], [1.2, 0.18, 0.7], [-0.6, 0.15, 0.35]]:  # leaf litter banked against the grate
			var lp := fpt(d.f, d.a + d.up * lf[0], lf[1]); decal("leaves", lp.x, lp.y, along + r.range(-0.2, 0.2), lf[2], 0.2, yRoad)
		if r.chance(0.7):  # "NO DUMPING" stencil on the walk behind the inlet
			var sp := fpt(d.f, d.a, -1.0)
			if walkOK(sp.x, sp.y): decal("stencil", sp.x, sp.y, PI / 2 if d.f.nrm.x != 0 else 0.0, 0.45, 0.3, yWalk)
			var gp := fpt(d.f, d.a + d.up * 1.2, 0.3)
			decal("stain", gp.x, gp.y, PI / 2 if d.f.nrm.x != 0 else 0.0, 1.0, 0.35, yRoad)
	for i in 60:  # South Park sidewalks: leaves, gum and stains
		var rr: float = r.range(ROUT + 0.6, RP - 0.4) if r.chance(0.5) else r.range(LAWN + 0.4, RIN - 0.6)
		var p: Dictionary = L.stadiumPoint(rr, r.next())
		if not walkOK(p.x, p.z): continue
		decal(r.pick(["leaves", "leaves", "gum", "stain", "crack"]), p.x, p.z, r.range(0, 6.3), r.range(0.5, 1), r.range(0.4, 0.9), yWalk)
	# damp gutter band, grime at building bases, litter and leaves against the edges
	var litter := []
	var LITTER_N: float = [0.25, 0.6, 1.0][q]
	for s in near:
		for side in [-1, 1]:
			var fc := frame(s.axis, s.at + side * HW, -side)
			var fb := frame(s.axis, s.at + side * (HW + SWALK), -side)
			var nrm: Vector2 = fc.nrm
			var run := []; var runB := []
			var aMax: float = (CTX_Z if s.axis == "z" else CTX_X) + HW
			var a := -aMax
			while a <= aMax:
				if not inRoad(s, a) or (s.axis == "z" and side == -signf(s.at) and absf(a) < SWW):
					contactRibbon(run, 0.3, 0.5, 0.55, s.at + side * 3); contactRibbon(runB, 0.35, 0.6, 0.5, s.at * 2 + side); run = []; runB = []
					a += 2; continue
				var p := fpt(fc, a, 0.01); var pb := fpt(fb, a, 0.02)
				run.append([p.x, p.y, nrm.x, nrm.y, Y_GUTTER + 0.004])
				if walkOK(pb.x, pb.y): runB.append([pb.x, pb.y, nrm.x, nrm.y, L.H.sidewalk + 0.006])
				elif not runB.is_empty(): contactRibbon(runB, 0.35, 0.6, 0.5, a); runB = []
				if r.chance(0.12):
					var lp := fpt(fc, a, r.range(0.15, 0.3))
					decal("leaves", lp.x, lp.y, r.range(-0.2, 0.2) if s.axis == "x" else PI / 2 + r.range(-0.2, 0.2), r.range(0.5, 1.2), r.range(0.18, 0.28), yRoad)
				if r.chance(0.05) and walkOK(pb.x, pb.y):
					var lp := fpt(fb, a, r.range(0.15, 0.3))
					decal("leaves", lp.x, lp.y, 0.0 if s.axis == "x" else PI / 2, r.range(0.5, 1), r.range(0.2, 0.3), yWalk)
				if r.chance(0.07 * LITTER_N):
					var lp := fpt(fc, a + r.range(-0.7, 0.7), r.range(0.05, 0.3)); litter.append(Vector3(lp.x, L.H.road, lp.y))
				if r.chance(0.04 * LITTER_N) and walkOK(pb.x, pb.y):
					var lp := fpt(fb, a + r.range(-0.7, 0.7), r.range(0.05, 0.25)); litter.append(Vector3(lp.x, L.H.sidewalk, lp.y))
				a += 2
			contactRibbon(run, 0.3, 0.5, 0.55, s.at + side * 3); contactRibbon(runB, 0.35, 0.6, 0.5, s.at * 2 + side)
	# South Park St: damp band at both curbs, grime at the outer property line, leaves and litter
	var n := ceili(L.stadiumLength(ROUT) / 1.5); var outerG := []; var innerG := []; var baseG := []
	for i in n + 1:
		var t := float(i) / n
		var po: Dictionary = L.stadiumPoint(ROUT - 0.01, t); var pi_: Dictionary = L.stadiumPoint(RIN + 0.01, t); var pb: Dictionary = L.stadiumPoint(RP - 0.02, t)
		var ox: float = po.x - (signf(po.x) * S if absf(po.x) > S else po.x)
		var lo := Vector2(ox, po.z).length()
		if lo == 0: lo = 1
		var ux: float = ox / lo; var uz: float = po.z / lo
		outerG.append([po.x, po.z, -ux, -uz, Y_GUTTER + 0.004])
		innerG.append([pi_.x, pi_.z, ux, uz, Y_GUTTER + 0.004])
		if walkOK(pb.x - ux * 0.1, pb.z - uz * 0.1): baseG.append([pb.x, pb.z, -ux, -uz, L.H.sidewalk + 0.006])
		elif not baseG.is_empty(): contactRibbon(baseG, 0.35, 0.6, 0.5, i); baseG = []
		if r.chance(0.1): decal("leaves", po.x - ux * 0.25, po.z - uz * 0.25, atan2(uz, ux) + PI / 2, r.range(0.5, 1.1), 0.22, yRoad)
		if r.chance(0.07 * LITTER_N): litter.append(Vector3(po.x - ux * r.range(0.05, 0.3), L.H.road, po.z - uz * r.range(0.05, 0.3)))
		if r.chance(0.05 * LITTER_N): litter.append(Vector3(pi_.x + ux * r.range(0.05, 0.3), L.H.road, pi_.z + uz * r.range(0.05, 0.3)))
	var okOut := []
	for g in outerG:
		if L.surfaceAt(g[0] - signf(g[0]) * 0.3, g[1]) != "road" or absf(g[1]) > SHW + 0.5: okOut.append(g)
	contactRibbon(okOut, 0.3, 0.5, 0.55, 11); contactRibbon(innerG, 0.3, 0.5, 0.55, 23); contactRibbon(baseG, 0.35, 0.6, 0.5, 31)
	if not litter.is_empty() and not NO_DECALS:  # crumpled paper, a brown bag, a cup lid: merged into the trim draw (no extra call)
		var lr = RngLib.makeRng("roads-litter" + str(L.seed))
		var cols := [Color(0.95, 0.93, 0.88), Color(0.62, 0.48, 0.32), Color(0.85, 0.85, 0.9), Color(0.7, 0.2, 0.15), Color(0.9, 0.9, 0.82)]
		var g := gocta(); var lb := B("paintVC") if q == 0 else B("trim")
		for p in litter:
			lb.geom(g, M(p.x, p.y + 0.015, p.z, lr.range(0, 6.3), lr.range(0.04, 0.1), lr.range(0.02, 0.035), lr.range(0.03, 0.07), lr.range(-0.3, 0.3), lr.range(-0.3, 0.3)), lr.pick(cols))
		stats["litter"] = litter.size()
	for l in parkingLots:
		for k in 14: decal(r.pick(["oil", "oil", "stain", "crack"]), r.range(l.x0 + 1, l.x1 - 1), r.range(l.z0 + 1, l.z1 - 1), r.range(0, 6.3), r.range(0.5, 1.1), r.range(0.4, 0.9), L.H.lot + 0.003)
	for g in stubInfo:
		for k in 6:
			var x: float = g.sx * r.range(S + 20, wedgeEdge - 2); var z: float = g.sz * r.range(ZC + 2, RP - 2)
			if L.stadiumDist(x, z) > RP + 1: decal(r.pick(["oil", "stain", "crack", "patch"]), x, z, r.range(0, 6.3), r.range(0.6, 1.4), r.range(0.5, 1), L.H.lot + 0.003)

# ============================================================================ 10. grass blades
## R = blade coverage, G = wear, B = clumps; baked once on the CPU at 0.2 m (one fetch per blade in the shader)
func grassMask() -> Dictionary:
	var RES := 0.2; var x0 := -(S + LAWN); var z0 := -LAWN; var w := 2 * (S + LAWN); var h := 2 * LAWN
	var nx := ceili(w / RES); var nz := ceili(h / RES)
	var cov := PackedFloat32Array(); cov.resize(nx * nz); var wear := PackedFloat32Array(); wear.resize(nx * nz)
	var ss := func(a: float, b: float, x: float) -> float:
		var t := clampf((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t)
	var pg: Dictionary = L.park.playground
	for j in nz:
		var z := z0 + (j + 0.5) * RES
		for i in nx:
			var x := x0 + (i + 0.5) * RES; var o := j * nx + i
			var sd: float = L.stadiumDist(x, z)
			if sd > LAWN: continue
			var c: float = 1.0 - ss.call(LAWN - 0.8 + 0.15 * noise2(x * 0.7, z * 0.7), LAWN - 0.3, sd); var we := 0.0
			for p in L.park.paths:
				var horiz: bool = p.z0 == p.z1
				var t: float = x if horiz else z; var a: float = z - p.z0 if horiz else x - p.x0
				var t0: float = p.x0 if horiz else p.z0; var t1: float = p.x1 if horiz else p.z1
				var d := INF
				if t >= t0 and t <= t1: d = absf(a) - pathEdge(p, t, signf(a) if a != 0 else 1.0)
				if horiz:
					for ex in [p.x0, p.x1]: d = minf(d, Vector2(x - ex, z - p.z0).length() - p.width * 0.75)
				if d > 2.0: continue
				c *= ss.call(-0.08, 0.05, d + 0.03 * noise2(x * 6, z * 6))
				we = maxf(we, 1.0 - ss.call(0.05, 0.55 + 0.35 * (noise2(x * 0.9, z * 0.9) * 0.5 + 0.5), d))
			if x > pg.x0 - 0.3 and x < pg.x1 + 0.3 and z > pg.z0 - 0.3 and z < pg.z1 + 0.3: c = 0.0
			cov[o] = c; wear[o] = we
	var stamps := []  # [cx, cz, rx, rz, kind] trunks and bench feet: only the pixels near each
	for t in trees: stamps.append([t.x, t.z, 1.7, 1.7, 0])
	for bn in L.park.benches: stamps.append([bn.x, bn.z, 2.2, 1.4, 1])
	for st in stamps:
		var cx: float = st[0]; var cz: float = st[1]
		for j in range(maxi(0, floori((cz - st[3] - z0) / RES)), mini(nz, ceili((cz + st[3] - z0) / RES))):
			for i in range(maxi(0, floori((cx - st[2] - x0) / RES)), mini(nx, ceili((cx + st[2] - x0) / RES))):
				var o := j * nx + i; var dx := x0 + (i + 0.5) * RES - cx; var dz := z0 + (j + 0.5) * RES - cz
				if st[4] == 0:
					var d := Vector2(dx, dz).length()
					cov[o] *= ss.call(0.3, 0.75, d); wear[o] = maxf(wear[o], 1.0 - ss.call(0.5, 1.6, d))
				else:
					var d := Vector2(dx / 1.4, dz / 0.85).length()
					cov[o] *= 0.25 + 0.75 * ss.call(0.35, 0.9, d); wear[o] = maxf(wear[o], 1.0 - ss.call(0.6, 1.5, d))
	var data := PackedByteArray(); data.resize(nx * nz * 4)
	for j in nz:
		var z := z0 + (j + 0.5) * RES
		for i in nx:
			var x := x0 + (i + 0.5) * RES; var o := j * nx + i
			var clump := clampf(0.5 + 0.35 * noise2(x * 1.6, z * 1.6) + 0.15 * noise2(x * 5.3, z * 5.3), 0, 1)
			data[o * 4] = roundi(clampf(cov[o], 0, 1) * 255)
			data[o * 4 + 1] = roundi(minf(1.0, wear[o] * (0.8 + 0.2 * noise2(x * 3, z * 3))) * 255) if wear[o] > 0 else 0
			data[o * 4 + 2] = roundi(clump * 255); data[o * 4 + 3] = 255
	var img := Image.create_from_data(nx, nz, false, Image.FORMAT_RGBA8, data)
	return {"tex": ImageTexture.create_from_image(img), "rect": Vector4(x0, z0, w, h)}

const GRASS_SHADER := """
shader_type spatial;
render_mode cull_disabled, world_vertex_coords, depth_draw_opaque;
uniform sampler2D mask_tex : filter_linear, repeat_disable;
uniform vec4 mask_rect;
uniform sampler2D ground_tex : source_color, filter_linear_mipmap, repeat_enable;
uniform bool has_ground = false;
uniform vec3 ground_tint = vec3(1.0);
uniform float ground_inv_tile = 0.5;
uniform vec3 grass_color : source_color = vec3(0.37, 0.48, 0.23);
uniform vec3 dry_color : source_color = vec3(0.54, 0.54, 0.32);
uniform vec2 fade = vec2(9.0, 15.0);
uniform float lawn_y = 0.0;
uniform vec3 radii = vec3(4.0, 8.0, 15.0);
uniform vec3 widths = vec3(0.85, 1.2, 1.8);
varying float v_r2;
varying float v_wear;
varying float v_far;
varying float v_ty;
varying vec2 v_w;
#if CURRENT_RENDERER == RENDERER_COMPATIBILITY
vec3 sp_lin(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 sp_out(vec3 c) { c = max(c, vec3(0.0)); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
#else
vec3 sp_lin(vec3 c) { return c; }
vec3 sp_out(vec3 c) { return c; }
#endif
float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
	return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
void vertex() {
	vec3 cam = INV_VIEW_MATRIX[3].xyz;
	int lvl = int(VERTEX.z + 0.5);
	float R = lvl == 0 ? radii.x : (lvl == 1 ? radii.y : radii.z);
	float prevR = lvl == 0 ? 0.0 : (lvl == 1 ? radii.x : radii.y);
	float wsc = lvl == 0 ? widths.x : (lvl == 1 ? widths.y : widths.z);
	float T = R * 2.0;
	vec2 camMin = cam.xz - R;
	vec2 w = camMin + mod(UV * T - camMin, T);   // fixed in the world as the tile wraps with the camera
	float d = length(w - cam.xz);
	float fadeIn = prevR < 0.5 ? 1.0 : smoothstep(prevR * 0.8, prevR * 1.1, d);
	float fadeOut = 1.0 - smoothstep(R * 0.82, R, d);
	vec4 mk = textureLod(mask_tex, (w - mask_rect.xy) / mask_rect.zw, 0.0);
	float s = mk.r * fadeIn * fadeOut * (1.0 - smoothstep(fade.x, fade.y, d));
	float r1 = UV2.x, r2 = fract(UV2.x * 57.31), r3 = fract(UV2.x * 131.7);
	float hgt = (r2 * 0.14 + 0.07) * s * mix(0.55, 1.45, mk.b) * mix(1.0, 0.4, mk.g) * mix(0.8, 1.15, fract(sin(w.x * 0.31 + w.y * 0.47) * 4373.1));
	float wid = wsc * 0.036 * sqrt(s);
	float ang = r1 * 81.7; float ca = cos(ang), sa = sin(ang);
	float ly = VERTEX.y, lx = VERTEX.x;
	float ph = TIME * 1.9 + w.x * 0.33 + w.y * 0.21;
	float gust = sin(TIME * 0.55 + w.x * 0.045 + w.y * 0.03) * 0.5 + 0.5;
	float bend = ly * ly * hgt * (sin(ph) * 0.18 + gust * 0.45 + (r3 - 0.5) * 0.5);
	float lean = (r3 - 0.5) * 0.6 * ly * ly * hgt;
	VERTEX = vec3(w.x + lx * wid * ca + bend * 0.82 + lean * sa, lawn_y + ly * hgt - abs(bend) * 0.15, w.y + lx * wid * sa + bend * 0.57 - lean * ca);
	NORMAL = normalize(vec3(-sa * 0.55, 0.8, ca * 0.55));   // blade-facing, tilted up: lit from the side, not flooded by the sky
	v_r2 = r2; v_wear = mk.g; v_far = smoothstep(fade.x * 0.6, fade.y, d); v_ty = ly; v_w = w;
}
void fragment() {
	float vP = vnoise(v_w * 0.18);
	vec3 grass_c = sp_lin(grass_color), dry_c = sp_lin(dry_color);
	vec3 base = mix(grass_c * vec3(0.78, 0.8, 0.7), grass_c * vec3(1.02, 0.96, 0.82), vP);
	vec3 dryB = mix(base, dry_c, smoothstep(0.7, 1.0, v_r2) * 0.6);   // JS 0.9: the warmer Godot sun turns straw orange
	vec3 blade = mix(dryB, mix(dry_c, dry_c * vec3(0.85, 0.75, 0.6), v_r2), smoothstep(0.15, 0.85, v_wear) * 0.8);
	vec3 ground = blade;
	if (has_ground) {
		ground = sp_lin(texture(ground_tex, vec2(v_w.x, -v_w.y) * ground_inv_tile).rgb) * ground_tint;
		float wn = vnoise(v_w * 0.09) * 2.0 - 1.0 + (vnoise(v_w * 0.45) * 2.0 - 1.0) * 0.3;
		ground = mix(ground, ground * dry_c / max(grass_c, vec3(0.02)), smoothstep(0.25, 0.6, wn) * 0.8);
	}
	// root in the blades' own shade; Godot's sun / sky light the thin blades harder than the JS build, so the
	// tip boost is dropped and the root kept darker (calibrated to the JS lawn luma)
	vec3 root = mix(ground * 0.55, blade * 0.35, 0.3);
	vec3 tip = mix(blade * vec3(0.95, 0.95, 0.8), ground, 0.5);
	ALBEDO = sp_out(mix(mix(root, tip, pow(v_ty, 0.8)), ground, v_far));
	ROUGHNESS = 0.8;
	SPECULAR = 0.2;
}
"""
## nested rings around the camera: [outer radius m, blades, width scale]; high 48k, medium 27k, low none (as JS).
## One triangle per blade, all in one mesh (one draw); the shader wraps each ring's tile around the camera.
func _build_grass() -> void:
	var LEVELS: Array = [[], [[4.0, 10000, 0.95], [8.0, 9000, 1.3], [13.0, 8000, 2.0]], [[4.0, 18000, 0.85], [8.0, 15000, 1.2], [15.0, 15000, 1.8]]][q]
	var FADE: Vector2 = [Vector2.ZERO, Vector2(8, 13), Vector2(9, 15)][q]
	var N := 0
	for l in LEVELS: N += l[1]
	var P := PackedVector3Array(); P.resize(N * 3)
	var U := PackedVector2Array(); U.resize(N * 3)
	var U2 := PackedVector2Array(); U2.resize(N * 3)
	var gr = RngLib.makeRng("roads-grass" + str(L.seed))
	var i := 0
	for li in LEVELS.size():
		for k in LEVELS[li][1]:
			var uv := Vector2(gr.next(), gr.next()); var r1 := Vector2(gr.next(), 0)
			P[i * 3] = Vector3(-0.5, 0, li); P[i * 3 + 1] = Vector3(0, 1, li); P[i * 3 + 2] = Vector3(0.5, 0, li)
			for c in 3: U[i * 3 + c] = uv; U2[i * 3 + c] = r1
			i += 1
	var arr := []; arr.resize(Mesh.ARRAY_MAX)
	arr[Mesh.ARRAY_VERTEX] = P; arr[Mesh.ARRAY_TEX_UV] = U; arr[Mesh.ARRAY_TEX_UV2] = U2
	var mesh := ArrayMesh.new()
	mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arr)
	mesh.custom_aabb = AABB(Vector3(-2000, -50, -2000), Vector3(4000, 100, 4000))
	var gm := grassMask()
	var sh := Shader.new(); sh.code = GRASS_SHADER
	var m := ShaderMaterial.new(); m.shader = sh; m.resource_name = "grass"
	m.set_shader_parameter("mask_tex", gm.tex); m.set_shader_parameter("mask_rect", gm.rect)
	m.set_shader_parameter("fade", FADE); m.set_shader_parameter("lawn_y", float(L.H.lawn))
	var rs := Vector3(LEVELS[0][0], LEVELS[1][0], LEVELS[2][0]); var ws := Vector3(LEVELS[0][2], LEVELS[1][2], LEVELS[2][2])
	m.set_shader_parameter("radii", rs); m.set_shader_parameter("widths", ws)
	if tex != null and tex.get("uniforms") is Dictionary:
		var un: Dictionary = tex.uniforms
		if un.has("grassColor"): m.set_shader_parameter("grass_color", un.grassColor.value)
		if un.has("grassDryColor"): m.set_shader_parameter("dry_color", un.grassDryColor.value)
	var lawnM = _lib("lawn")
	if lawnM is ShaderMaterial and lawnM.get_shader_parameter("albedo_tex") != null:
		m.set_shader_parameter("has_ground", true)
		m.set_shader_parameter("ground_tex", lawnM.get_shader_parameter("albedo_tex"))
		var tn = lawnM.get_shader_parameter("tint")
		if tn is Color: tn = Vector3(tn.r, tn.g, tn.b)
		if tn is Vector3: m.set_shader_parameter("ground_tint", tn)
		var it = lawnM.get_shader_parameter("inv_tile")
		if it != null: m.set_shader_parameter("ground_inv_tile", float(it))
	grass_mi = MeshInstance3D.new()
	grass_mi.name = "grass"; grass_mi.mesh = mesh; grass_mi.material_override = m
	grass_mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	add_child(grass_mi)
	grass_maxR = LEVELS[-1][0]
	if cam_node != null:
		var cp := cam_node.global_position
		grass_mi.visible = L.stadiumDist(cp.x, cp.z) < LAWN + grass_maxR and cp.y < grass_maxR * 1.5
	stats["grass"] = {"blades": N, "tris": N}

# ============================================================================ upload
func _upload(P: PackedVector3Array, N: PackedVector3Array, U: PackedVector2Array, C: PackedColorArray, I: PackedInt32Array, m: Material) -> ArrayMesh:
	var arr := []
	arr.resize(Mesh.ARRAY_MAX)
	arr[Mesh.ARRAY_VERTEX] = P; arr[Mesh.ARRAY_NORMAL] = N; arr[Mesh.ARRAY_TEX_UV] = U
	if C.size() == P.size() and C.size() > 0: arr[Mesh.ARRAY_COLOR] = C
	var idx := I.duplicate()
	for k in range(0, idx.size(), 3):  # three.js CCW → Godot CW front faces
		var t := idx[k + 1]; idx[k + 1] = idx[k + 2]; idx[k + 2] = t
	arr[Mesh.ARRAY_INDEX] = idx
	var mesh := ArrayMesh.new()
	mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arr)
	mesh.surface_set_material(0, m)
	return mesh
func _finalize() -> void:
	var total := 0; var n := 0
	for key in buckets:
		var b: Bucket = buckets[key]
		if b.I.is_empty(): continue
		var v: Dictionary = bucket_v[key]
		var mi := MeshInstance3D.new()
		mi.name = b.name + ("_cast" if v.has("cast") else ("_wire" if v.has("wire") else ""))
		mi.mesh = _upload(b.P, b.N, b.U, b.C, b.I, material_for(b.name, v))
		mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_ON if v.has("cast") else GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
		add_child(mi)
		total += b.I.size() / 3; n += 1
		stats[String(mi.name)] = {"tris": b.I.size() / 3, "cast": v.has("cast")}
	stats["tris_total"] = total
	stats["meshes"] = n
	buckets.clear(); bucket_v.clear()  # no CPU copies kept after upload

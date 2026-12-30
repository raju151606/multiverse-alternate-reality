## BUILDINGS (Godot port of ../southpark/src/view/buildings.mjs): every lot's building, the context frontage across
## the outer streets and the far-city ring. Same rules as the JS build (RULEBOOK §3, §4, §6, §7a, §10).
##
## How it works (as in JS)
##  * Pass 1 gives every lot a spec from its seed (archetype variant, storeys, heights, materials, paint).
##  * Pass 2 measures each side of each lot (street, open, against a neighbour and how tall it is).
##  * Pass 3 emits geometry in facade frames (a = metres along the facade, y = up, d = metres out of the wall)
##    into buckets keyed by material and chunk; each bucket becomes one merged ArrayMesh. Every vertex carries
##    metre UVs and a linear vertex colour = paint tint (relative to the texture's target colour) × baked AO.
##  * Windows, shop glass, signs and the far city use Godot shaders (the JS TSL nodes); walls use the textures
##    library (ctx.tex.mat) or, until it exists, the same Poly Haven sets loaded here behind the same names.
##  * Signs and awnings draw from their own random stream per lot, so they are identical on every tier.
##  * Camera boxes: everything a lot draws more than 0.3 m past its property line, as world AABBs (meta cam_boxes).
extends Node3D

const RngLib = preload("res://sim/rng.gd")

const VIC_STOREY := 3.3
const VIC_BASE := 1.2
const VIC_GARAGE_BASE := 2.6
const LOFT_G := 4.2
const LOFT_U := 3.8
const COM_G := 4.4
const COM_U := 3.4
const SHOP_ROOM := Vector3(4.0, 3.6, 3.2)
const MAX_PROJ := 0.9
const PAL := {"oxblood": "#7a3b2e", "red": "#8e4a36", "cream": "#d8cbb0", "sage": "#8f9e83", "blue": "#7d8fa3", "butter": "#d9c48a", "rose": "#b98179", "trim": "#ece6d8"}
const BASE := {"steel": "#2b2d30", "woodSiding": "#ebe8e2", "trim": "#ece6d8", "trimS": "#ece6d8", "stucco": "#c9bda4", "brickPainted": "#d8cbb0",
	"corrugated": "#8c8e8a", "metalPaint": "#5a6a5e", "concrete": "#9a958b", "metalDark": "#2b2d30", "brickRed": "#8e4a36", "brickOxblood": "#7a3b2e",
	"roofTar": "#3b3a38", "roofGravel": "#8f8a80", "awning": "#ffffff", "signs": "#ffffff", "window": "#ffffff", "windowFlat": "#ffffff", "storefront": "#ffffff"}
const WALLISH := {"brickRed": 1, "brickOxblood": 1, "brickPainted": 1, "woodSiding": 1, "stucco": 1, "concrete": 1, "corrugated": 1}
## texture sets behind the library names (textures.mjs), used until view/textures.gd provides tex.mat
const PBR := {"brickRed": ["red_brick_03", 0], "brickOxblood": ["brick_wall_10", 0], "brickPainted": ["whitewashed_brick", 0],
	"woodSiding": ["white_planks_clean", 0], "trim": ["white_planks_clean", 0], "stucco": ["white_stucco", 0], "concrete": ["brushed_concrete_03", 2.0],
	"corrugated": ["corrugated_iron_02", 0], "roofTar": ["tarred_gravel", 3.0], "roofGravel": ["tarred_gravel", 2.2], "metalPaint": ["painted_metal_shutter", 0]}
## names.mjs (coordinator-owned in JS; copied here until a sim/names.gd exists)
const USE_REAL_NAMES := true
const NAMES := {"cafe": ["South Park Cafe", "Oval Park Café"], "cafe2": ["Caffe Centro", "Centrale Coffee"], "deli": [null, "Second Street Liquor & Deli"],
	"printshop": [null, "Brannan Copy & Print"], "autobody": [null, "Bryant Auto Body"], "startupA": [null, "Pixelvault.com"],
	"startupB": [null, "Fogline Networks"], "startupC": [null, "Loftware Labs"]}
## [key, {key|text, sub, aspect, kind, bg, fg}] as SIGN_DEFS in JS
const SIGN_DEFS := [
	["cafe", {"key": "cafe", "kind": "painted", "bg": "#2f4a35", "fg": "#efe4c4"}],
	["cafeAwn", {"key": "cafe", "aspect": 7.0, "kind": "awning", "bg": "#2f4a35", "fg": "#f2e8d0"}],
	["cafe2", {"key": "cafe2", "kind": "painted", "bg": "#6e2620", "fg": "#f2e8d0"}],
	["cafe2Awn", {"key": "cafe2", "aspect": 7.0, "kind": "awning", "bg": "#6e2620", "fg": "#f2e8d0"}],
	["deli", {"key": "deli", "kind": "painted", "bg": "#e9dfc4", "fg": "#9a2a1e"}],
	["print", {"key": "printshop", "kind": "painted", "bg": "#2b4a7a", "fg": "#f4f0e4"}],
	["auto", {"key": "autobody", "kind": "painted", "bg": "#d9c48a", "fg": "#2a2622"}],
	["stA", {"key": "startupA", "sub": "NOW HIRING", "kind": "vinyl", "bg": "#f2f2ee", "fg": "#1d5fa8"}],
	["stB", {"key": "startupB", "sub": "WE'RE GROWING", "kind": "vinyl", "bg": "#2a2a30", "fg": "#f0a030"}],
	["stC", {"key": "startupC", "kind": "vinyl", "bg": "#e8e6dc", "fg": "#3a7a3a"}],
	["open", {"text": "OPEN", "aspect": 2.0, "kind": "neon", "bg": "#121212", "fg": "#ff4a3a"}],
	["liquor", {"text": "LIQUOR", "aspect": 2.6, "kind": "neon", "bg": "#121212", "fg": "#4ad8ff"}],
	["espresso", {"text": "Espresso", "aspect": 3.0, "kind": "neon", "bg": "#121212", "fg": "#ffb04a"}],
	["lease", {"text": "FOR LEASE", "sub": "LOFT SPACE  415-555-0142", "kind": "painted", "bg": "#f0ece0", "fg": "#b02a1e"}],
	["lunch", {"text": "LUNCH · SANDWICHES", "kind": "painted", "bg": "#e8dcc0", "fg": "#3a2a1e"}],
	["market", {"text": "MARKET", "sub": "BEER · WINE · LOTTO", "kind": "painted", "bg": "#f2ead2", "fg": "#1e4a2a"}],
	["copies", {"text": "COPIES · FAX", "sub": "PAGERS · NOTARY", "kind": "painted", "bg": "#1e3a6a", "fg": "#f2e8d0"}],
	["shoe", {"text": "SHOE REPAIR", "kind": "painted", "bg": "#3a2a22", "fg": "#e8d8a8"}],
	["clean", {"text": "DRY CLEANERS", "kind": "painted", "bg": "#e8eef0", "fg": "#1d4a8a"}],
	["hardware", {"text": "HARDWARE", "kind": "painted", "bg": "#9a2a1e", "fg": "#f2e8d0"}],
	["frames", {"text": "FRAMING · ART SUPPLY", "kind": "painted", "bg": "#2a2622", "fg": "#d9c48a"}],
	["tailor", {"text": "TAILOR · ALTERATIONS", "kind": "painted", "bg": "#e9dfc4", "fg": "#2a2622"}],
	["machine", {"text": "MACHINE SHOP", "kind": "painted", "bg": "#e8e2d0", "fg": "#1e2a3a"}],
	["smog", {"text": "SMOG CHECK", "sub": "BRAKES · TIRES · TUNE-UP", "kind": "painted", "bg": "#f0e8c8", "fg": "#a01e1a"}],
	["storage", {"text": "WAREHOUSE", "sub": "SHIPPING & RECEIVING", "kind": "painted", "bg": "#3a4a3a", "fg": "#efe8d4"}],
	["driveway", {"text": "DRIVEWAY", "sub": "DO NOT BLOCK", "aspect": 2.2, "kind": "painted", "bg": "#f4f0e4", "fg": "#b01e1a"}],
	["ghost1", {"text": "FIREPROOF STORAGE", "sub": "MOVING · PACKING · SHIPPING", "kind": "painted", "bg": "#2a2420", "fg": "#efe4c8"}],
	["ghost2", {"text": "COFFEE · TEA · SPICES", "sub": "WHOLESALE", "kind": "painted", "bg": "#3a2a20", "fg": "#f0e0b8"}],
	["ghost3", {"text": "PAPER BOX CO.", "sub": "FOLDING BOXES · CARTONS", "kind": "painted", "bg": "#1e2a22", "fg": "#e8dcc0"}],
	["ghost4", {"text": "PRINTING & BINDING", "kind": "painted", "bg": "#5a2a1e", "fg": "#f2e4c4"}],
	["ghost5", {"text": "HOTEL", "sub": "ROOMS BY DAY OR WEEK", "kind": "painted", "bg": "#20262a", "fg": "#efe8d0"}],
	["ghost6", {"text": "FURNITURE", "sub": "MANUFACTURERS", "kind": "painted", "bg": "#2a2a2a", "fg": "#e8c878"}],
]
const GENERIC_SHOPS := ["shoe", "clean", "hardware", "frames", "tailor", "copies", "market", "lunch"]
const GHOSTS := ["ghost3", "ghost5", "ghost1", "ghost6", "ghost2", "ghost4"]
const FRONT_N := {"+z": Vector2(0, 1), "-z": Vector2(0, -1), "+x": Vector2(1, 0), "-x": Vector2(-1, 0)}
const FF := 1
const FB := 2
const FL := 4
const FR := 8
const FT := 16
const FD := 32
const ALL := 63
const SIGN_COLS := 4
const SIGN_CW := 512
const SIGN_CH := 128

var L                      # layout
var tex                    # textures library (may be null)
var Q := 2
var DETAIL := true
var OFF := {}
var chunk := "q"
var buckets := {}          # "mk|chunk" → Bk
var views := {}            # "mk|chunk" → View
var mats := {}             # mk → Material
var fold_ctx := {}
var fold_high := {}
var cur_lot = null
var cur_part = ""
var prot := {}
var sc := {}               # sign key → {u0,v0,u1,v1,aspect}
var named := {}
var specs := {}            # lot id → S
var built: Array = []
var entry_log: Array = []
var ghost_n := 0
var win_mat: ShaderMaterial
var shop_mat: ShaderMaterial
var sign_mat: ShaderMaterial
var far_mat: ShaderMaterial
var sign_vp: SubViewport
var sign_bytes := 0
var stat_verts := 0
var stat_idx := 0
var auto_windows := true
var win_flat: ShaderMaterial
var win_cells: Array = []
var win_kinds := {"dark": [0]}
var ONE := Color(1, 1, 1)

# ======================================================================== small types
class Bk:
	var mk: String
	var chunk: String
	var P := PackedVector3Array()
	var N := PackedVector3Array()
	var U := PackedVector2Array()
	var U2 := PackedVector2Array()
	var C := PackedColorArray()
	var I := PackedInt32Array()
	var owner_node
	func _init(m: String, c: String, o) -> void: mk = m; chunk = c; owner_node = o
	func v(p: Vector3, n: Vector3, uv: Vector2, c: Color, lit: float) -> int:
		P.push_back(p); N.push_back(n); U.push_back(uv); U2.push_back(Vector2(lit, 0)); C.push_back(Color(c.r * 0.25, c.g * 0.25, c.b * 0.25, 1.0))
		if owner_node.cur_lot != null: owner_node._protrude(p)
		return P.size() - 1
	## quad a b c d, wound so its front faces the stored normal (Godot: clockwise seen from the front)
	func q(a: int, b: int, c: int, d: int) -> void:
		var cr := (P[b] - P[a]).cross(P[c] - P[a])
		if cr.dot(N[a]) >= 0.0: I.append_array([a, c, b, a, d, c])
		else: I.append_array([a, b, c, a, c, d])
	func t(a: int, b: int, c: int) -> void:
		var cr := (P[b] - P[a]).cross(P[c] - P[a])
		if cr.dot(N[a]) >= 0.0: I.append_array([a, c, b])
		else: I.append_array([a, b, c])

## a bucket seen through a fold: the vertex colour is rescaled so a folded material keeps its source colour
class View:
	var bk: Bk
	var k: Color
	var uvk := 1.0
	var wall := false

## facade frame: origin (ox, oz), tangent (tx, tz), outward normal (nx, nz); u0 = UV offset along the facade
class Fr:
	var ox: float; var oz: float; var tx: float; var tz: float; var nx: float; var nz: float; var u0 := 0.0
	func _init(x: float, z: float, a: float, b: float) -> void:
		ox = x; oz = z; tx = a; tz = b; nx = -b; nz = a
	func p(a: float, y: float, d: float) -> Vector3: return Vector3(ox + tx * a + nx * d, y, oz + tz * a + nz * d)
	func X(a: float, d: float) -> float: return ox + tx * a + nx * d
	func Z(a: float, d: float) -> float: return oz + tz * a + nz * d
	func dir(na: float, ny: float, nd: float) -> Vector3: return Vector3(tx * na + nx * nd, ny, tz * na + nz * nd)
	func rot(da: float, dd: float) -> Fr:
		var f := Fr.new(ox + tx * da + nx * dd, oz + tz * da + nz * dd, tx, tz); f.u0 = u0 + da; return f

# ======================================================================== colours
func lin(hex: String) -> Color: return Color(hex).srgb_to_linear()
func rel(mk: String, hex: String) -> Color:
	var a := lin(hex); var b := lin(BASE.get(mk, "#ffffff"))
	return Color(a.r / maxf(b.r, 0.001), a.g / maxf(b.g, 0.001), a.b / maxf(b.b, 0.001))
func mulC(c: Color, k: float) -> Color: return Color(c.r * k, c.g * k, c.b * k)
func pickW(r, obj: Dictionary) -> String:
	var tot := 0.0
	for k in obj: tot += obj[k]
	var x: float = r.next() * tot
	for k in obj:
		x -= obj[k]
		if x <= 0: return k
	return obj.keys().back()
func name_of(key: String) -> String:
	if not NAMES.has(key): return key
	var n: Array = NAMES[key]
	return n[0] if USE_REAL_NAMES and n[0] != null else n[1]

# ======================================================================== buckets
func B(mk: String) -> View:
	var ch := "all" if mk in ["signs", "awning"] else chunk
	var key := mk + "|" + ch
	if views.has(key): return views[key]
	var tk := _fold(mk, ch)
	var bkey := tk + "|" + ch
	if not buckets.has(bkey): buckets[bkey] = Bk.new(tk, ch, self)
	var vw := View.new(); vw.bk = buckets[bkey]
	var a := lin(BASE.get(mk, "#ffffff")); var b := lin(BASE.get(tk, "#ffffff"))
	vw.k = Color(a.r / maxf(b.r, 0.001), a.g / maxf(b.g, 0.001), a.b / maxf(b.b, 0.001))
	vw.wall = WALLISH.has(mk)
	vw.uvk = 0.08 if mk in ["trimS", "steel"] else 1.0   # small joinery: one painted board, not clapboard
	views[key] = vw
	return vw

func _fold(mk: String, ch: String) -> String:
	if mk == "steel": mk = "trimS"
	if mk == "storefront" and ch[0] != "c": return mk
	var m: Dictionary = fold_ctx if (Q == 0 or ch[0] == "c") else fold_high
	return m.get(mk, mk)

var cur_top := 0.0
var uv_y0 := 0.0          # storefront glass: V from the shop floor (JS p[1] - y0)
var cur_y0 := 0.0
func _grime(y: float) -> float:
	var k := 1.0
	var s := 1.0 - clampf((y - cur_y0) / 1.2, 0.0, 1.0)
	k *= 1.0 - 0.18 * s * s
	if cur_top > 0.0 and y < cur_top + 0.001:
		var s2 := (y - (cur_top - 1.3)) / 1.3
		if s2 > 0: k *= 1.0 - 0.24 * s2 * s2 * (3.0 - 2.0 * s2)
	return k

## one vertex in frame f at (a, y, d) with frame-local normal (na, ny, nd)
func V(vw: View, f: Fr, a: float, y: float, d: float, na: float, ny: float, nd: float, u: float, w: float, c: Color, ao: float, lit := 0.0) -> int:
	var k := ao * _grime(y) if vw.wall else ao
	var col := Color(c.r * vw.k.r * k, c.g * vw.k.g * k, c.b * vw.k.b * k)
	return vw.bk.v(f.p(a, y, d), f.dir(na, ny, nd), Vector2(u, w) * vw.uvk, col, lit)

## quad from 4 frame-local points [a, y, d]; uvm: 0 = facade (U along, V up), 1 = side (U = d), 2 = horizontal
func q4(vw: View, f: Fr, pts: Array, n: Vector3, uvm: int, c: Color, ao: Variant = 1.0, lit := 0.0) -> void:
	var e01: float = absf(pts[0].x - pts[1].x) + absf(pts[0].y - pts[1].y) + absf(pts[0].z - pts[1].z)
	var e23: float = absf(pts[2].x - pts[3].x) + absf(pts[2].y - pts[3].y) + absf(pts[2].z - pts[3].z)
	var e12: float = absf(pts[1].x - pts[2].x) + absf(pts[1].y - pts[2].y) + absf(pts[1].z - pts[2].z)
	var e30: float = absf(pts[3].x - pts[0].x) + absf(pts[3].y - pts[0].y) + absf(pts[3].z - pts[0].z)
	if (e01 < 0.001 and e23 < 0.001) or (e12 < 0.001 and e30 < 0.001): return
	var ids := []
	for k in 4:
		var pp: Vector3 = pts[k]
		var uv := Vector2(f.u0 + pp.x, pp.y - uv_y0) if uvm == 0 else (Vector2(pp.z, pp.y) if uvm == 1 else Vector2(f.u0 + pp.x, pp.z))
		ids.append(V(vw, f, pp.x, pp.y, pp.z, n.x, n.y, n.z, uv.x, uv.y, c, (ao if typeof(ao) == TYPE_FLOAT or typeof(ao) == TYPE_INT else ao[k]), lit))
	vw.bk.q(ids[0], ids[1], ids[2], ids[3])

func rect(vw: View, f: Fr, a0: float, a1: float, y0: float, y1: float, d: float, c: Color, ao := 1.0, back := false, lit := 0.0) -> void:
	q4(vw, f, [Vector3(a0, y0, d), Vector3(a1, y0, d), Vector3(a1, y1, d), Vector3(a0, y1, d)], Vector3(0, 0, -1 if back else 1), 0, c, ao, lit)

func box(vw: View, f: Fr, a0: float, a1: float, y0: float, y1: float, d0: float, d1: float, c: Color, faces := ALL, ao := 1.0) -> void:
	if a1 - a0 < 0.001 or y1 - y0 < 0.001 or d1 - d0 < 0.001: return
	if faces & FF: q4(vw, f, [Vector3(a0, y0, d1), Vector3(a1, y0, d1), Vector3(a1, y1, d1), Vector3(a0, y1, d1)], Vector3(0, 0, 1), 0, c, ao)
	if faces & FB: q4(vw, f, [Vector3(a0, y0, d0), Vector3(a1, y0, d0), Vector3(a1, y1, d0), Vector3(a0, y1, d0)], Vector3(0, 0, -1), 0, c, ao * 0.85)
	if faces & FL: q4(vw, f, [Vector3(a0, y0, d0), Vector3(a0, y0, d1), Vector3(a0, y1, d1), Vector3(a0, y1, d0)], Vector3(-1, 0, 0), 1, c, ao * 0.88)
	if faces & FR: q4(vw, f, [Vector3(a1, y0, d0), Vector3(a1, y0, d1), Vector3(a1, y1, d1), Vector3(a1, y1, d0)], Vector3(1, 0, 0), 1, c, ao * 0.88)
	if faces & FT: q4(vw, f, [Vector3(a0, y1, d0), Vector3(a1, y1, d0), Vector3(a1, y1, d1), Vector3(a0, y1, d1)], Vector3(0, 1, 0), 2, c, ao)
	if faces & FD: q4(vw, f, [Vector3(a0, y0, d0), Vector3(a1, y0, d0), Vector3(a1, y0, d1), Vector3(a0, y0, d1)], Vector3(0, -1, 0), 2, c, ao * 0.6)

## wall a0..a1 × y0..y1 at d with rectangular holes [{a0,a1,y0,y1}]: vertical strips at hole edges, gaps filled
func wall_holes(vw: View, f: Fr, a0: float, a1: float, y0: float, y1: float, holes: Array, c: Color, d := 0.0, back := false) -> void:
	if a1 - a0 < 0.01 or y1 - y0 < 0.01: return
	var xs := [a0, a1]
	var hs := []
	for h in holes:
		if h.a1 <= a0 or h.a0 >= a1 or h.y1 <= y0 or h.y0 >= y1: continue
		hs.append(h)
		xs.append(clampf(h.a0, a0, a1)); xs.append(clampf(h.a1, a0, a1))
	xs.sort()
	for i in xs.size() - 1:
		var p: float = xs[i]; var qx: float = xs[i + 1]
		if qx - p < 0.005: continue
		var m := (p + qx) * 0.5
		var cut := []
		for h in hs:
			if h.a0 < m and h.a1 > m: cut.append([maxf(h.y0, y0), minf(h.y1, y1)])
		cut.sort_custom(func(u, v): return u[0] < v[0])
		var y := y0
		for ct in cut:
			if ct[0] > y + 0.005: rect(vw, f, p, qx, y, ct[0], d, c, 1.0, back)
			y = maxf(y, ct[1])
		if y1 > y + 0.005: rect(vw, f, p, qx, y, y1, d, c, 1.0, back)

## free stretches of [a0, a1] at height y between holes
func free_at(a0: float, a1: float, holes: Array, y: float) -> Array:
	var occ := []
	for h in holes:
		if h.y0 <= y and h.y1 >= y: occ.append([h.a0, h.a1])
	occ.sort_custom(func(u, v): return u[0] < v[0])
	var out := []; var a := a0
	for o in occ:
		if o[0] > a + 0.02: out.append([a, minf(o[0], a1)])
		a = maxf(a, o[1])
	if a1 > a + 0.02: out.append([a, a1])
	return out

func hole(a0: float, a1: float, y0: float, y1: float) -> Dictionary: return {"a0": a0, "a1": a1, "y0": y0, "y1": y1}

# ======================================================================== protrusions → camera boxes
func _protrude(p: Vector3) -> void:
	var l = cur_lot
	var dx: float = (l.x0 - p.x) if p.x < l.x0 else ((p.x - l.x1) if p.x > l.x1 else 0.0)
	var dz: float = (l.z0 - p.z) if p.z < l.z0 else ((p.z - l.z1) if p.z > l.z1 else 0.0)
	var stoop: bool = cur_part == "stoop"
	var lim := 0.02 if stoop else 0.3
	if dx <= lim and dz <= lim: return
	var side := ("-x" if p.x < l.x0 else "+x") if dx > dz else ("-z" if p.z < l.z0 else "+z")
	var key: String = l.id + "|" + side + "|" + (cur_part if cur_part != "" else "b%d" % int(floor((p.y - 0.15) / 4.0)))
	if not prot.has(key): prot[key] = {"lot": l, "side": side, "part": cur_part, "lo": p, "hi": p}
	var b: Dictionary = prot[key]
	b.lo = b.lo.min(p); b.hi = b.hi.max(p)

# ======================================================================== materials
## Windows: the library's windowLit card atlas (8 × 4 cells: warm, blinds, crt, dark) with its interior mapping
## (a 1.3 × 2.3 × 3.5 m room behind each pane), staged exactly as JS: lit = rank per pane, glows when
## window_level passes it (× glow_k by day); shop panes (rank ≥ 3) follow shop hours. flat_pane = the windowFlat
## twin (context, low): the card sampled flat. COLOR (stored ÷4) tints the pane.
const WIN_SHADER := """
shader_type spatial;
render_mode cull_back;
uniform sampler2D atlas_tex : source_color, filter_linear_mipmap, repeat_disable;
uniform vec2 cells = vec2(8.0, 4.0);
uniform vec3 room = vec3(1.3, 2.3, 3.5);
uniform bool flat_pane = false;
uniform float window_level = 0.3;
uniform float glow_k = 1.0;
uniform float shop_level = 0.0;
uniform float emissive_k = 0.5;
uniform float day_dim = 0.45;
vec3 cell_sample(vec2 cell, vec2 local, float lod) {
	vec2 a = (cell + local) / cells;
	return textureLod(atlas_tex, vec2(a.x, 1.0 - a.y), lod).rgb;
}
void fragment() {
	float lit = UV2.x;
	vec2 g = UV * cells;
	vec2 cell = floor(g);
	vec2 p = fract(g);
	float lod = log2(max(length(fwidth(g)) * float(textureSize(atlas_tex, 0).x) / cells.x, 1.0));
	vec3 col;
	vec3 Nv = normalize(NORMAL);
	vec3 V = normalize(VIEW);
	if (flat_pane) {
		col = cell_sample(cell, clamp(p, 0.004, 0.996), lod) * 0.36 / day_dim;
	} else {
		vec3 upv = (VIEW_MATRIX * vec4(0.0, 1.0, 0.0, 0.0)).xyz;
		vec3 T = normalize(cross(upv, Nv));
		vec3 Bt = cross(Nv, T);
		vec3 vt = vec3(dot(V, T), dot(V, Bt), dot(V, Nv));
		vec3 r = -vt / room;
		float rz = min(r.z, -0.0001);
		float tX = (r.x > 0.0 ? 1.0 - p.x : p.x) / max(abs(r.x), 0.0001);
		float tY = (r.y > 0.0 ? 1.0 - p.y : p.y) / max(abs(r.y), 0.0001);
		float tZ = 1.0 / -rz;
		float tW = min(tX, tY);
		float t = min(tW, tZ);
		vec2 hit = p + r.xy * t;
		float depth = clamp(-r.z * t, 0.0, 1.0);
		vec3 back = cell_sample(cell, clamp(hit, 0.004, 0.996), lod);
		vec3 avg = cell_sample(cell, vec2(0.5), 5.0);
		float wall_k = tX < tY ? 0.62 : (r.y > 0.0 ? 0.85 : 0.42);
		vec3 side = avg * wall_k * mix(0.95, 0.6, depth);
		col = (tZ < tW ? back : side) * 0.85;
	}
	col *= COLOR.rgb * 4.0;
	bool shop = lit > 2.5;
	float night = clamp((glow_k - 0.3) / 0.7, 0.0, 1.0);
	float on = smoothstep(shop_level, shop_level + 0.03, shop ? lit - 3.0 : 0.5);
	float shopK = on * mix(0.06, 1.0, night) + (1.0 - on) * night * 0.12;
	float litOn = smoothstep(lit - 0.03, lit, window_level);
	float stageK = shop ? shopK : litOn * glow_k;
	float behind = 1.0 - pow(1.0 - clamp(abs(dot(Nv, V)), 0.0, 1.0), 3.0) * 0.88;
	ALBEDO = col * day_dim * behind;
	EMISSION = col * emissive_k * stageK * behind;
	ROUGHNESS = 0.06;
	METALLIC = 0.0; SPECULAR = 0.5;
}
"""
const SHOP_SHADER := """
shader_type spatial;
render_mode cull_back;
uniform sampler2D shop_tex : source_color, filter_linear_mipmap, repeat_enable;
uniform bool has_tex = false;
uniform bool flat_room = false;
uniform float day_emit = 0.12;     // open shop by day (JS 0.02)
uniform float night_light = 0.07;  // closed shop at night (JS 0.07)
uniform vec3 room_size = vec3(4.0, 3.6, 3.2);
uniform float glow_k = 1.0;
uniform float shop_level = 0.0;
float h21(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
varying vec3 v_world;
void vertex() { v_world = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz; }
float h31(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
float vnoise(vec3 p) {
	vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
	float a = mix(mix(h31(i), h31(i + vec3(1, 0, 0)), f.x), mix(h31(i + vec3(0, 1, 0)), h31(i + vec3(1, 1, 0)), f.x), f.y);
	float b = mix(mix(h31(i + vec3(0, 0, 1)), h31(i + vec3(1, 0, 1)), f.x), mix(h31(i + vec3(0, 1, 1)), h31(i + vec3(1, 1, 1)), f.x), f.y);
	return mix(a, b, f.z) * 2.0 - 1.0;
}
vec3 goods(vec2 p) {
	if (has_tex) return texture(shop_tex, vec2(p.x, 1.0 - p.y)).rgb;   // the JS image is V up
	float rows = 5.0, r = floor(p.y * rows), fy = fract(p.y * rows), cx = p.x * 16.0 + r * 3.1, col = floor(cx);
	vec3 c = vec3(h21(vec2(col, r)), h21(vec2(col + 7.0, r)), h21(vec2(col, r + 3.0)));
	float item = step(0.16, fy) * step(fy, 0.78 - 0.3 * h21(vec2(col, r + 9.0))) * step(0.1, fract(cx));
	vec3 shelf = vec3(0.50, 0.47, 0.43) * (fy < 0.12 ? 0.55 : 0.8);
	return mix(shelf, mix(vec3(0.5), c, 0.7) * 0.85, item);
}
void fragment() {
	vec3 Vw = normalize((INV_VIEW_MATRIX * vec4(VIEW, 0.0)).xyz);
	vec3 N = normalize((INV_VIEW_MATRIX * vec4(NORMAL, 0.0)).xyz);
	float dx = -dot(Vw, vec3(N.z, 0.0, -N.x)), dy = -Vw.y, dz = max(dot(Vw, N), 0.06);
	vec2 cell = fract(UV / room_size.xy);
	float px = cell.x * room_size.x, py = cell.y * room_size.y;
	vec3 room;
	if (flat_room) { vec3 c = goods(cell); room = mix(c, vec3(dot(c, vec3(0.3, 0.59, 0.11))), 0.5) * 0.78; }
	else {
		float tX = (dx > 0.0 ? room_size.x - px : px) / max(abs(dx), 0.0001);
		float tY = (dy > 0.0 ? room_size.y - py : py) / max(abs(dy), 0.0001);
		float tZ = room_size.z / dz;
		float t = min(min(tX, tY), tZ);
		float hx = clamp((px + dx * t) / room_size.x, 0.002, 0.998), hy = clamp((py + dy * t) / room_size.y, 0.002, 0.998), hz = clamp(dz * t / room_size.z, 0.0, 1.0);
		vec3 raw = goods(vec2(hx, clamp(hy * 1.12 - 0.04, 0.002, 0.998)));
		vec3 backC = mix(raw, vec3(dot(raw, vec3(0.3, 0.59, 0.11))), 0.5) * 0.78;
		float strip = smoothstep(0.035, 0.0, abs(fract(hx * 2.0) - 0.5)) * 0.9;
		vec3 ceilC = vec3(0.34, 0.33, 0.31) * mix(0.5, 1.0, 1.0 - hz) + vec3(0.9, 0.9, 0.85) * strip;
		vec3 floorC = vec3(0.26, 0.23, 0.2) * mix(0.6, 1.0, 1.0 - hz);
		vec3 sRaw = goods(vec2(hz * 0.8 + 0.1, clamp(hy * 1.12 - 0.04, 0.002, 0.998)));
		vec3 sideC = mix(sRaw, vec3(dot(sRaw, vec3(0.3, 0.59, 0.11))), 0.55) * mix(0.62, 0.3, hz);
		room = tZ <= min(tX, tY) ? backC : (tY < tX ? (dy > 0.0 ? ceilC : floorC) : sideC);
	}
	float rank = UV2.x > 2.5 ? UV2.x - 3.0 : 0.5;
	float on = smoothstep(shop_level, shop_level + 0.03, rank);
	float night = clamp((glow_k - 0.3) / 0.7, 0.0, 1.0);
	// JS: on × mix(0.02, 0.3, night). Open shops keep their tubes on by day too: 0.12 instead of 0.02, so the
	// interior reads; Compatibility lights a shaded facade far more weakly than Forward+, so it gets more (uniforms)
	float hours = on * mix(day_emit, 0.3, night) + (1.0 - on) * night * night_light;
	vec3 warm = mix(vec3(1.0), vec3(1.0, 0.9, 0.74), on);
	vec3 wp = v_world;
	float grime = (vnoise(wp * vec3(2.2, 0.9, 2.2)) * 0.5 + 0.5) * (vnoise(wp * vec3(9.0, 3.0, 9.0)) * 0.25 + 0.75);
	float fres = pow(1.0 - clamp(dz, 0.0, 1.0), 4.0);
	vec3 refl = vec3(0.46, 0.46, 0.44) * (fres * 0.45 + 0.06) * clamp(1.25 - glow_k, 0.25, 1.0);
	float seen = flat_room ? 1.0 : 1.0 - fres * 0.7;
	float dark_room = 1.0 - 0.88 * night * (1.0 - on);   // a closed shop is a dark room: street light barely reaches its back wall
	ALBEDO = room * 0.42 * dark_room * (flat_room ? 1.0 - fres * 0.7 : seen) + (flat_room ? vec3(0.0) : vec3(0.42, 0.40, 0.36) * grime * 0.12);
	EMISSION = room * warm * hours * seen * (flat_room ? 1.0 : 1.0 - grime * 0.18) + refl;
	ROUGHNESS = 0.12; METALLIC = 0.0; SPECULAR = 0.3;   // the street reflection is the refl term above
}
"""
const SIGN_SHADER := """
shader_type spatial;
uniform sampler2D atlas : source_color, filter_linear_mipmap;
uniform float night = 0.0;
void fragment() {
	vec3 t = texture(atlas, UV).rgb;
	ALBEDO = t * COLOR.rgb * 4.0; ROUGHNESS = 0.85;
	EMISSION = t * UV2.x * mix(0.25, 2.0, night);
}
"""
const FAR_SHADER := """
shader_type spatial;
uniform float window_level = 0.3;
uniform float glow_k = 1.0;
uniform float fade_near = 430.0;   // dissolve toward finishing's FAR_EXTENT (600 m), where the fog is opaque:
uniform float fade_far = 560.0;    // past it a fogged box would stand out against the (unfogged) sky as a slab
uniform bool dither_fade = true;   // Forward+ medium/high (TAA); elsewhere the alpha variant below fades into what is behind
varying vec2 fb;
varying vec3 wpos;
void vertex() { fb = CUSTOM0.xy; wpos = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz; }
// Compatibility (web) takes ALBEDO / EMISSION as sRGB; this shader works in linear (COLOR is linear), so encode on the way
// out there, as the texture library's sp_out does. Without it the far ring came out near black at night (dark linear
// values read as sRGB).
#if CURRENT_RENDERER == RENDERER_COMPATIBILITY
vec3 far_out(vec3 c) { c = max(c, vec3(0.0)); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
#else
vec3 far_out(vec3 c) { return c; }
#endif
float h3(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
float vn2(vec2 p) {
	vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
	return mix(mix(h3(vec3(i, 1.0)), h3(vec3(i + vec2(1, 0), 1.0)), f.x), mix(h3(vec3(i + vec2(0, 1), 1.0)), h3(vec3(i + vec2(1, 1), 1.0)), f.x), f.y);
}
void fragment() {
	float dist = length(CAMERA_POSITION_WORLD - wpos);
	float fade = smoothstep(fade_near, fade_far, dist);
	if (dither_fade) {
		// interleaved gradient noise, shifted every frame: TAA (Forward+ medium/high) resolves it to a smooth fade
		vec2 fc = FRAGCOORD.xy + 5.588238 * floor(mod(TIME * 60.0, 64.0));
		float ign = fract(52.9829189 * fract(dot(fc, vec2(0.06711056, 0.00583715))));
		if (fade > ign) discard;
	}
	float seed = fb.x, bh = fb.y;
	bool roof = UV.x < -0.5;
	float colW = mix(2.9, 4.2, fract(seed * 7.31)), wr = mix(0.42, 0.7, fract(seed * 3.17));
	float cu = UV.x / colW, fu = fract(cu), v = UV.y - 0.45;
	bool upper = v > 4.4 && v < bh - 1.4;
	float cv = (v - 4.4) / 3.6, fv = fract(cv);
	float inWin = step(0.5 - wr * 0.5, fu) * step(fu, 0.5 + wr * 0.5) * step(0.28, fv) * step(fv, 0.8);
	float shop = step(0.08, fu) * step(fu, 0.92) * step(0.5, v) * step(v, 3.4) * step(0.55, fract(seed * 13.7));
	// low sheds and the ground floors that are not shops: a band of high steel sash (warehouse windows)
	float band = step(0.18, fu) * step(fu, 0.82) * step(2.3, v) * step(v, 3.5) * (1.0 - step(0.55, fract(seed * 13.7))) * step(0.3, fract(seed * 5.9));
	float winM = roof ? 0.0 : (upper ? inWin : (v < 4.4 ? max(shop, band) : 0.0));
	float h = h3(vec3(floor(cu), floor(cv), seed * 97.0));
	vec3 glass = mix(vec3(0.07, 0.08, 0.1), vec3(0.3, 0.36, 0.44), h * h * 0.8);
	vec3 base = COLOR.rgb * 4.0;
	// wall: storey bands, a sill/lintel line under each window row, soft weathering streaks, a lighter parapet cap
	float streak = vn2(vec2(UV.x * 0.7, UV.y * 0.08) + seed * 31.0);
	float sill = upper ? step(0.2, fv) * step(fv, 0.26) * step(0.5 - wr * 0.5 - 0.04, fu) * step(fu, 0.5 + wr * 0.5 + 0.04) : 0.0;
	float bricky = step(base.r, base.g * 1.6) < 0.5 ? 1.0 : 0.0;
	float course = bricky * (1.0 - smoothstep(0.0, 0.5, fwidth(UV.y) * 8.0)) * step(0.82, fract(UV.y / 0.32)) * 0.12;
	vec3 wallC = base * (1.0 + step(bh - 0.95, v) * 0.18) * mix(0.92, 1.04, fract(floor(cv * 0.5) * 0.37)) * mix(0.86, 1.06, streak) * (1.0 - course);
	wallC = mix(wallC, vec3(0.62, 0.6, 0.56), sill * 0.7);
	// roof: tar or gravel field with re-roofing patches, rooftop units, a light coping rim
	float rn = vn2(wpos.xz * 0.18 + seed * 17.0) * 0.55 + vn2(wpos.xz * 1.1 + seed * 5.0) * 0.3 + vn2(wpos.xz * 4.3) * 0.15 * (1.0 - smoothstep(0.0, 0.6, fwidth(wpos.x) * 4.3));
	vec2 rc = floor(wpos.xz / 5.0); vec2 rf = fract(wpos.xz / 5.0 + vec2(h3(vec3(floor(wpos.xz / 5.0), 7.0)), h3(vec3(floor(wpos.xz / 5.0), 9.0))) * 0.35);
	float unit = step(0.72, h3(vec3(rc, seed * 13.0))) * step(0.25, rf.x) * step(rf.x, 0.62) * step(0.3, rf.y) * step(rf.y, 0.6);
	float silver = step(0.7, fract(seed * 23.1));
	vec3 roofC = mix(base * 0.45 + vec3(0.05), vec3(0.42, 0.42, 0.4), silver * 0.8) * mix(0.8, 1.15, rn);
	roofC = mix(roofC, vec3(0.5, 0.5, 0.48), unit * 0.85);
	ALBEDO = far_out(roof ? roofC : mix(wallC, glass, winM));
	ROUGHNESS = mix(0.92, 0.2, winM);
	float night = clamp((glow_k - 0.3) / 0.7, 0.0, 1.0);
	float lit = step(h, window_level * 0.7);
	vec3 lampC = mix(vec3(1.0, 0.74, 0.42), vec3(0.72, 0.82, 1.0), step(0.72, fract(h * 13.1)));
	EMISSION = far_out(lampC * winM * lit * night * 0.1);
	//ALPHA_FADE ALPHA = 1.0 - fade;
}
"""

var _manifest := {}
const LIB_NAME := {"awning": "awningVC"}
var _patched := {}
## JS vcMat: a clone of the library material; its shader reads COLOR ×4 (vertex colours are stored ÷4, see Bk.v)
func _lib_mat(name: String):
	if tex == null or tex.get("mat") == null or not tex.mat.has(name): return null
	var src = tex.mat.get_mat(name)
	if not (src is ShaderMaterial) or src.shader == null: return null
	var m: ShaderMaterial = src.duplicate()
	var sid: int = src.shader.get_instance_id()
	if not _patched.has(sid):
		var ns := Shader.new(); ns.code = src.shader.code.replace("COLOR.rgb", "(COLOR.rgb * 4.0)")
		_patched[sid] = ns
	m.shader = _patched[sid]
	return m

func _pbr_mat(mk: String) -> Material:
	var lm = _lib_mat(LIB_NAME.get(mk, mk))
	if lm != null: return lm
	var sm := StandardMaterial3D.new()
	sm.vertex_color_use_as_albedo = true
	sm.roughness = 0.85
	var k4 := 4.0
	if PBR.has(mk):
		var set_name: String = PBR[mk][0]
		var dir := "res://assets/textures/%s/" % set_name
		if _manifest.is_empty():
			var fm := FileAccess.open("res://assets/textures/manifest.json", FileAccess.READ)
			if fm: _manifest = JSON.parse_string(fm.get_as_text()).get("sets", {})
		var info: Dictionary = _manifest.get(set_name, {})
		var tile: float = PBR[mk][1] if PBR[mk][1] > 0 else float(info.get("tile", 2.0))
		if ResourceLoader.exists(dir + "c.jpg"):
			sm.albedo_texture = load(dir + "c.jpg")
			sm.normal_enabled = true; sm.normal_texture = load(dir + "n.png")
			sm.roughness_texture = load(dir + "orh.png"); sm.roughness_texture_channel = BaseMaterial3D.TEXTURE_CHANNEL_GREEN; sm.roughness = 1.0
			sm.uv1_scale = Vector3(1.0 / tile, 1.0 / tile, 1.0)
			var mean: Array = info.get("meanPacked", [0.5, 0.5, 0.5])
			var tgt := lin(BASE[mk]); var mn := Color(mean[0], mean[1], mean[2]).srgb_to_linear()
			sm.albedo_color = Color(tgt.r / mn.r * k4, tgt.g / mn.g * k4, tgt.b / mn.b * k4).linear_to_srgb()
			if mk == "corrugated": sm.metallic = 0.45
	else:
		var bc := lin(BASE.get(mk, "#888888"))
		sm.albedo_color = Color(bc.r * k4, bc.g * k4, bc.b * k4).linear_to_srgb()
		if mk == "metalDark": sm.metallic = 0.35; sm.roughness = 0.55
	if mk == "awning": sm.cull_mode = BaseMaterial3D.CULL_DISABLED; sm.roughness = 0.95
	return sm

func _make_materials() -> void:
	var wsh := Shader.new(); wsh.code = WIN_SHADER
	win_mat = ShaderMaterial.new(); win_mat.shader = wsh
	win_flat = ShaderMaterial.new(); win_flat.shader = wsh; win_flat.set_shader_parameter("flat_pane", true)
	var wl = tex.tex.get("windowLit") if tex != null and tex.get("tex") != null else null
	if wl != null:
		win_mat.set_shader_parameter("atlas_tex", wl); win_flat.set_shader_parameter("atlas_tex", wl)
	var aw: Dictionary = tex.atlas.get("windowLit", {}) if tex != null and tex.get("atlas") != null else {}
	win_cells = aw.get("cells", [[0.0, 0.0, 1.0, 1.0]])
	win_kinds = aw.get("kinds", {"dark": [0]})
	for k in ["warm", "crt", "blinds", "dark"]:
		if not win_kinds.has(k) or win_kinds[k].is_empty(): win_kinds[k] = win_kinds.get("dark", [0])
	shop_mat = ShaderMaterial.new(); shop_mat.shader = Shader.new(); shop_mat.shader.code = SHOP_SHADER
	shop_mat.set_shader_parameter("room_size", SHOP_ROOM)
	shop_mat.set_shader_parameter("flat_room", false)   # low too: the flat JS card read as a huge poster (Judge A); the raycast is a few ALU
	if RenderingServer.get_current_rendering_method() == "gl_compatibility":
		shop_mat.set_shader_parameter("day_emit", 0.6); shop_mat.set_shader_parameter("night_light", 0.35)
	var st = null
	if ResourceLoader.exists("res://assets/textures/gen/high/storefront.png"): st = load("res://assets/textures/gen/high/storefront.png")
	elif tex != null and tex.get("tex") != null and tex.tex.has("storefront"): st = tex.tex.storefront
	if st != null: shop_mat.set_shader_parameter("shop_tex", st); shop_mat.set_shader_parameter("has_tex", true)
	sign_mat = ShaderMaterial.new(); sign_mat.shader = Shader.new(); sign_mat.shader.code = SIGN_SHADER
	for mk in ["brickRed", "brickOxblood", "brickPainted", "woodSiding", "trim", "stucco", "concrete", "corrugated", "roofTar", "roofGravel", "metalPaint", "metalDark", "awning"]:
		mats[mk] = _pbr_mat(mk)
	mats["trimS"] = mats["trim"]
	mats["window"] = win_mat
	mats["windowFlat"] = win_flat
	mats["storefront"] = shop_mat
	mats["signs"] = sign_mat

# ======================================================================== signs (atlas drawn once by a SubViewport)
## The sign atlas ships as a committed PNG, imported VRAM-compressed with mipmaps (exported builds cannot compress at
## run time): assets/signs/buildings_signs.png, drawn by view/bake_sign_atlas.gd with the same code as below. The cell
## layout is fixed (SIGN_COLS × SIGN_CW, SIGN_CH per row), so sc is computed here without drawing anything. One
## image for every tier. Only if the PNG is missing (a fresh checkout before baking) is the atlas drawn at run time.
const SIGN_PNG := "res://assets/signs/buildings_signs.png"
func _make_sign_atlas() -> void:
	var rows := int(ceil(SIGN_DEFS.size() / float(SIGN_COLS)))
	var W := float(SIGN_COLS * SIGN_CW); var Hh := float(rows * SIGN_CH)
	for i in SIGN_DEFS.size():
		var key: String = SIGN_DEFS[i][0]; var d: Dictionary = SIGN_DEFS[i][1]
		var cx := (i % SIGN_COLS) * SIGN_CW; var cy := (i / SIGN_COLS) * SIGN_CH
		var aspect: float = d.get("aspect", 4.0)
		var w := minf(SIGN_CW, SIGN_CH * aspect)
		var x0 := cx + (SIGN_CW - w) * 0.5
		sc[key] = {"u0": x0 / W, "u1": (x0 + w) / W, "v0": cy / Hh, "v1": (cy + SIGN_CH) / Hh, "aspect": aspect, "neon": d.kind == "neon"}
	if ResourceLoader.exists(SIGN_PNG):
		sign_mat.set_shader_parameter("atlas", load(SIGN_PNG))
		return
	push_warning("[buildings] %s missing: drawing the sign atlas at run time (bake it with view/bake_sign_atlas.gd)" % SIGN_PNG)
	_draw_sign_atlas()
	sign_mat.set_shader_parameter("atlas", sign_vp.get_texture())
	_bake_signs.call_deferred()

## draw the atlas into a SubViewport (sign_vp); the baker reads it back after a frame
func _draw_sign_atlas() -> void:
	var rows := int(ceil(SIGN_DEFS.size() / float(SIGN_COLS)))
	sign_vp = SubViewport.new()
	sign_vp.size = Vector2i(SIGN_COLS * SIGN_CW, rows * SIGN_CH)
	sign_vp.transparent_bg = false
	sign_vp.render_target_update_mode = SubViewport.UPDATE_ONCE
	sign_vp.disable_3d = true
	add_child(sign_vp)
	var font: Font = ThemeDB.fallback_font
	for i in SIGN_DEFS.size():
		var key: String = SIGN_DEFS[i][0]; var d: Dictionary = SIGN_DEFS[i][1]
		var cx := (i % SIGN_COLS) * SIGN_CW; var cy := (i / SIGN_COLS) * SIGN_CH
		var aspect: float = d.get("aspect", 4.0)
		var w := minf(SIGN_CW, SIGN_CH * aspect)
		var x0 := cx + (SIGN_CW - w) * 0.5
		var bg := ColorRect.new(); bg.color = Color(d.bg); bg.position = Vector2(x0, cy); bg.size = Vector2(w, SIGN_CH)
		sign_vp.add_child(bg)
		if d.kind != "neon":
			var rim := ReferenceRect.new(); rim.border_color = Color(d.fg).lerp(Color(d.bg), 0.4); rim.border_width = 5; rim.editor_only = false
			rim.position = Vector2(x0 + 6, cy + 6); rim.size = Vector2(w - 12, SIGN_CH - 12); sign_vp.add_child(rim)
		var text: String = d.get("text", name_of(d.get("key", key))).to_upper() if d.kind != "neon" else d.get("text", "")
		var sub: String = d.get("sub", "")
		var lab := Label.new(); lab.text = text
		var fs := 60 if sub == "" else 50
		while fs > 14 and font.get_string_size(text, HORIZONTAL_ALIGNMENT_LEFT, -1, fs).x > w - 36: fs -= 2
		lab.add_theme_font_size_override("font_size", fs)
		lab.add_theme_color_override("font_color", Color(d.fg))
		lab.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER; lab.vertical_alignment = VERTICAL_ALIGNMENT_CENTER
		lab.position = Vector2(x0, cy + (0 if sub == "" else -16)); lab.size = Vector2(w, SIGN_CH)
		sign_vp.add_child(lab)
		if sub != "":
			var ls := Label.new(); ls.text = sub; ls.add_theme_font_size_override("font_size", 22)
			ls.add_theme_color_override("font_color", Color(d.fg)); ls.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
			ls.position = Vector2(x0, cy + 84); ls.size = Vector2(w, 30); sign_vp.add_child(ls)

## after the atlas has rendered once: copy it to a mipmapped texture and free the viewport (no render target kept)
func _bake_signs() -> void:
	await RenderingServer.frame_post_draw
	if not is_instance_valid(sign_vp): return
	var img := sign_vp.get_texture().get_image()
	if img == null or img.is_empty(): return
	img.convert(Image.FORMAT_RGBA8)
	img.generate_mipmaps()
	# VRAM-compressed (G4: no uncompressed textures): BC3 on desktop, ETC2 where only that exists (web/mobile)
	var fmt := -1
	if RenderingServer.has_os_feature("s3tc"): fmt = Image.COMPRESS_S3TC
	elif RenderingServer.has_os_feature("etc2"): fmt = Image.COMPRESS_ETC2
	if fmt >= 0 and OS.has_feature("editor"): img.compress(fmt, Image.COMPRESS_SOURCE_SRGB)
	sign_bytes = img.get_data_size()
	sign_mat.set_shader_parameter("atlas", ImageTexture.create_from_image(img))
	print("BUILDINGS_ATLAS ", img.get_width(), "x", img.get_height(), " fmt ", img.get_format(), " bytes ", sign_bytes)
	sign_vp.queue_free(); sign_vp = null

## a sign quad on facade f centred at a, from y0 to y1, at depth d (UV2.x = neon)
func sign_quad(f: Fr, a0: float, a1: float, y0: float, y1: float, d: float, key: String, tint := Color(1, 1, 1)) -> void:
	if not sc.has(key): return
	var c: Dictionary = sc[key]; var vw := B("signs")
	var lit := 1.0 if c.neon else 0.0
	var i0 := vw.bk.v(f.p(a0, y0, d), f.dir(0, 0, 1), Vector2(c.u0, c.v1), tint, lit)
	var i1 := vw.bk.v(f.p(a1, y0, d), f.dir(0, 0, 1), Vector2(c.u1, c.v1), tint, lit)
	var i2 := vw.bk.v(f.p(a1, y1, d), f.dir(0, 0, 1), Vector2(c.u1, c.v0), tint, lit)
	var i3 := vw.bk.v(f.p(a0, y1, d), f.dir(0, 0, 1), Vector2(c.u0, c.v0), tint, lit)
	vw.bk.q(i0, i1, i2, i3)

## a sign board: backing plate in trim + sign face, width ≤ maxW, centred at a
func sign_board(f: Fr, a: float, yc: float, h: float, key: String, max_w: float, d := 0.02, plate = null) -> void:
	if not sc.has(key): return
	var w := minf(max_w, h * float(sc[key].aspect)); var hh := w / float(sc[key].aspect)
	if hh < 0.2: return
	if plate != null: box(B("trimS"), f, a - w / 2 - 0.06, a + w / 2 + 0.06, yc - hh / 2 - 0.06, yc + hh / 2 + 0.06, d - 0.02, d + 0.03, plate, FF | FT | FD | FL | FR)
	sign_quad(f, a - w / 2, a + w / 2, yc - hh / 2, yc + hh / 2, d + 0.04, key)

## a glass pane: one windowLit atlas cell mapped over the pane (JS glassQuad), lit rank as UV2.x. Flat panes
## (context, low) have no interior depth: by day many read as dark glass reflecting the sky.
func glass(f: Fr, a0: float, a1: float, y0: float, y1: float, d: float, lit: float, cell: int, mk := "window") -> void:
	var vw := B(mk)
	var tint := ONE
	if mk == "windowFlat" or Q == 0:
		var h := fposmod(absf(sin(f.X(a0, 0) * 12.9898 + y0 * 78.233 + f.Z(a0, 0) * 37.719) * 43758.5453), 1.0)
		if h < 0.45 and lit < 2.5:
			var dk: Array = win_kinds.dark; cell = int(dk[int(h * 997) % dk.size()]); lit = 2.0
			tint = Color(0.78 * (1.25 + h), 0.88 * (1.25 + h), 1.08 * (1.25 + h))
		else: tint = Color(0.82, 0.84, 0.9)
	var cl: Array = win_cells[clampi(cell, 0, win_cells.size() - 1)]
	var ids := []
	for pp in [[a0, y0, 0.0, 0.0], [a1, y0, 1.0, 0.0], [a1, y1, 1.0, 1.0], [a0, y1, 0.0, 1.0]]:
		var u: float = cl[0] + (cl[2] - cl[0]) * pp[2]; var w: float = cl[1] + (cl[3] - cl[1]) * pp[3]
		ids.append(vw.bk.v(f.p(pp[0], pp[1], d), f.dir(0, 0, 1), Vector2(u, w), mulC(tint, 1.0 - 0.28 * pp[3]), lit))
	vw.bk.q(ids[0], ids[1], ids[2], ids[3])

## JS pickCell: a window kind by use, an atlas cell of that kind, and the rank at which it lights → [rank, cell]
func pick_cell(r, use: String) -> Array:
	var roll: float = r.next()
	var kind := "dark"
	if use == "office": kind = "crt" if roll < 0.42 else ("blinds" if roll < 0.62 else ("warm" if roll < 0.74 else "dark"))
	elif use == "home": kind = "warm" if roll < 0.5 else ("blinds" if roll < 0.72 else ("crt" if roll < 0.78 else "dark"))
	elif use == "shop": kind = "blinds" if roll < 0.5 else ("warm" if roll < 0.8 else "dark")
	else: kind = "dark" if roll < 0.75 else "blinds"
	var list: Array = win_kinds.get(kind, win_kinds.dark)
	if list.is_empty(): list = win_kinds.dark
	var cell := int(list[floori(r.next() * list.size())])
	var rank := 2.0
	if kind == "crt": rank = 0.04 + 0.32 * r.next()
	elif kind == "blinds": rank = 0.18 + 0.6 * r.next()
	elif kind == "warm": rank = 0.3 + 0.66 * r.next()
	return [rank, cell]
func kcell(kind: String, i := 0) -> int:
	var list: Array = win_kinds.get(kind, win_kinds.dark)
	return int(list[i % list.size()])

# ======================================================================== build
func rng(s: String): return RngLib.makeRng("view:" + s)

func build(ctx: Dictionary) -> void:
	var t0 := Time.get_ticks_msec()
	L = ctx.layout; tex = ctx.get("tex")
	Q = 0 if ctx.quality == "low" else (1 if ctx.quality == "medium" else 2)
	OFF = ctx.get("off", {})
	DETAIL = not OFF.has("buildings-detail")
	fold_ctx = {"stucco": "brickPainted", "concrete": "trim", "trimS": "trim", "metalPaint": "trim", "storefront": "windowFlat", "window": "windowFlat", "roofGravel": "roofTar", "brickOxblood": "brickRed"}
	fold_high = {"roofGravel": "roofTar", "windowFlat": "window"} if Q == 2 else {"trimS": "trim", "roofGravel": "roofTar", "windowFlat": "window"}
	_make_materials()
	_make_sign_atlas()
	for l in L.lots:
		if l.arch != "parking": built.append(l)
	_name_businesses()
	_pass1()
	_pass2()
	for id in specs:
		var S: Dictionary = specs[id]
		chunk = _chunk_for(S.lot); cur_lot = S.lot; cur_part = ""
		match S.arch:
			"victorian": victorian(S)
			"loft": loft(S)
			"commercial": commercial(S)
			_: industrial(S)
	cur_lot = null
	var boxes := []
	for key in prot:
		var b: Dictionary = prot[key]; var l = b.lot
		var lo: Vector3 = b.lo; var hi: Vector3 = b.hi
		match b.side:
			"+x": lo.x = l.x1
			"-x": hi.x = l.x0
			"+z": lo.z = l.z1
			_: hi.z = l.z0
		if hi.y - lo.y < 0.06: lo.y -= 0.03; hi.y += 0.03
		lo.y = maxf(0.0, lo.y)
		boxes.append(AABB(lo, hi - lo))
	set_meta("cam_boxes", boxes)
	if not OFF.has("buildings-far"): _far_city()
	_emit_meshes()
	set_meta("entries", entry_log)
	if not ResourceLoader.exists("res://view/finishing.gd"): _stand_in_light()
	var calls := 0; var tris := 0
	for c in get_children():
		if c is MeshInstance3D: calls += 1; tris += c.get_meta("tris", 0)
	set_meta("stats", {"calls": calls, "tris": tris, "build_ms": Time.get_ticks_msec() - t0, "cam_boxes": boxes.size(), "verts": stat_verts, "idx": stat_idx, "entries": entry_log.size(), "entry_err_max": entry_log.reduce(func(m, e): return maxf(m, e.err), 0.0)})
	print("BUILDINGS ", JSON.stringify(get_meta("stats")))

func _chunk_for(l) -> String:
	var cx: float = (l.x0 + l.x1) / 2; var cz: float = (l.z0 + l.z1) / 2
	var c: bool = l.get("context", false)
	if Q == 0: return "c" if c else ("qE" if cx > 0 else "qW")
	return ("c" if c else "q") + ("E" if cx > 0 else "W") + ("S" if cz > 0 else "N")

func _name_businesses() -> void:
	var block_com := built.filter(func(l): return not l.get("context", false) and l.arch == "commercial")
	var corners := block_com.filter(func(l): return l.get("corner", false))
	var take := func(l, k):
		if l != null and not named.has(l.id): named[l.id] = k
	var corner_at := func(sx, sz):
		for l in corners:
			if signf((l.x0 + l.x1) / 2) == sx and signf((l.z0 + l.z1) / 2) == sz: return l
		return null
	take.call(corner_at.call(1.0, 1.0), "deli"); take.call(corner_at.call(-1.0, -1.0), "cafe2")
	take.call(corner_at.call(1.0, -1.0), "market"); take.call(corner_at.call(-1.0, 1.0), "lunch")
	var park := block_com.filter(func(l): return l.street == "southpark" and not named.has(l.id))
	var park_n := park.filter(func(l): return (l.z0 + l.z1) / 2 < 0)
	take.call(park_n[0] if park_n.size() else null, "cafe")
	var bc := block_com.filter(func(l): return l.street == "brannan" and not named.has(l.id))
	take.call(bc[bc.size() / 2] if bc.size() else null, "print")
	var ind := built.filter(func(l): return not l.get("context", false) and l.arch == "industrial")
	var ind_b := ind.filter(func(l): return l.street == "bryant")
	take.call(ind_b[0] if ind_b.size() else (ind[0] if ind.size() else null), "auto")
	var lofts := built.filter(func(l): return not l.get("context", false) and l.arch == "loft" and l.stories >= 3)
	var park_l := lofts.filter(func(l): return l.street == "southpark"); var outer_l := lofts.filter(func(l): return l.street != "southpark")
	var picks := [park_l[0] if park_l.size() else null, outer_l[outer_l.size() / 2] if outer_l.size() else null, park_l.back() if park_l.size() else null]
	var ban := ["stA", "stB", "stC"]
	for i in 3: take.call(picks[i], ban[i])

func lot_frame(l, n: Vector2) -> Dictionary:
	var tx := n.y; var tz := -n.x
	var e: Array
	if n.x > 0: e = [Vector2(l.x1, l.z0), Vector2(l.x1, l.z1)]
	elif n.x < 0: e = [Vector2(l.x0, l.z0), Vector2(l.x0, l.z1)]
	elif n.y > 0: e = [Vector2(l.x0, l.z1), Vector2(l.x1, l.z1)]
	else: e = [Vector2(l.x0, l.z0), Vector2(l.x1, l.z0)]
	var da: float = e[0].x * tx + e[0].y * tz; var db: float = e[1].x * tx + e[1].y * tz
	var o: Vector2 = e[0] if da <= db else e[1]
	var f := Fr.new(o.x, o.y, tx, tz)
	return {"f": f, "len": absf(db - da), "n": n}

func _touches(a, b) -> bool:
	var ovZ: float = minf(a.z1, b.z1) - maxf(a.z0, b.z0); var ovX: float = minf(a.x1, b.x1) - maxf(a.x0, b.x0)
	return ((absf(a.x1 - b.x0) < 0.06 or absf(b.x1 - a.x0) < 0.06) and ovZ > 0.3) or ((absf(a.z1 - b.z0) < 0.06 or absf(b.z1 - a.z0) < 0.06) and ovX > 0.3)

func _brick_tint(r, mk: String) -> Color:
	if mk == "brickPainted": return rel("brickPainted", r.pick([PAL.cream, PAL.cream, "#cfc8b4", "#c9cbbd", "#e2d8c2", "#b9b4a6"]))
	return mulC(Color(r.range(0.88, 1.1), r.range(0.86, 1.06), r.range(0.84, 1.04)), r.range(0.9, 1.08))

func _pass1() -> void:
	var loft_specs := []
	for l in built:
		var r = rng("buildings:" + str(l.seed))
		var ctx_lot: bool = l.get("context", false)
		var det := 0 if not DETAIL else ((1 if Q == 2 else 0) if ctx_lot else Q)
		var fn: Vector2 = FRONT_N[l.front]
		var front := lot_frame(l, fn)
		var D: float = (l.x1 - l.x0) if fn.x != 0 else (l.z1 - l.z0)
		var S := {"lot": l, "r": r, "rs": rng("buildings-signs:" + str(l.seed)), "det": det, "flat": ctx_lot, "fr": front.f, "W": front.len, "D": D,
			"y0": 0.15, "name": named.get(l.id, ""), "arch": l.arch, "n": int(l.stories)}
		S.roofMk = "roofGravel" if r.chance(0.4) else "roofTar"
		S.roofC = mulC(ONE, r.range(0.8, 1.15)) if S.roofMk == "roofGravel" else mulC(ONE, r.range(2.6, 3.4) if pickW(r, {"tar": 0.35, "grey": 0.35, "silver": 0.3}) == "silver" else r.range(0.9, 1.9))
		if l.arch == "victorian":
			S.garage = S.W >= 7 and r.chance(0.32)
			S.yb = S.y0 + (VIC_GARAGE_BASE if S.garage else VIC_BASE)
			S.roofY = S.yb + S.n * VIC_STOREY
			S.gable = r.chance(0.35)
			S.top = S.roofY + (0.21 if S.gable else 0.3)
			S.wall = "woodSiding"
			S.wallC = mulC(rel("woodSiding", r.pick([PAL.sage, PAL.blue, PAL.butter, PAL.rose, PAL.sage, PAL.blue, "#c9c4b2", "#a9b3a8"])), r.range(0.94, 1.06))
			S.trimC = ONE if r.chance(0.8) else rel("trim", r.pick(["#e2d6b8", "#d8cfc0"]))
			S.accentC = rel("trim", r.pick(["#2f4a35", "#6a2a24", "#2b3a5a", "#3a3430", "#ece6d8", "#7a5a2a"]))
			S.plinthC = rel("stucco", r.pick(["#a9a49a", "#9d988c", "#b4ab98", "#8f8a80"]))
			S.doorC = rel("trim", r.pick(["#4a2e1e", "#3a2a20", "#5a3a22", "#2f4a35", "#5a2420", "#2b3a5a", "#1e1e1e"]))
			S.entryLeft = r.chance(0.5)
			S.pediment = not S.gable and r.chance(0.35)
		elif l.arch == "loft":
			S.gH = r.range(LOFT_G - 0.2, LOFT_G + 0.6); S.uH = r.range(LOFT_U - 0.3, LOFT_U + 0.4)
			S.par = r.range(0.9, 1.5)
			S.wall = "stucco" if r.chance(0.16) else pickW(r, {"brickRed": 0.45, "brickOxblood": 0.35, "brickPainted": 0.2})
			S.wallC = rel("stucco", r.pick(["#cfc6b0", "#bdb6a4", "#d6c9a8", "#b8b8ac"])) if S.wall == "stucco" else _brick_tint(r, S.wall)
			S.bayW = r.range(4.6, 6.4)
			S.winPerBay = r.pick([1, 2, 2, 3])
			S.winW = r.pick([1.8, 2.2]) if S.winPerBay == 1 else (1.1 if S.winPerBay == 3 else 1.4)
			S.head = "lintel" if S.wall == "stucco" else pickW(r, {"arch": 0.4, "lintel": 0.2, "steel": 0.2, "soldier": 0.2})
			S.cornice = pickW(r, {"corbel": 0.55, "metal": 0.25, "simple": 0.2})
			S.corniceC = rel("trim", r.pick(["#5a6460", "#3e4a44", "#8a8478", "#6a5a48", "#c8c0aa"]))
			S.steelC = rel("metalDark", r.pick(["#2b2d30", "#2a3a30", "#3a2a22", "#4a4a48", "#22282e"]))
			S.sillC = mulC(ONE, r.range(0.9, 1.1))
			S.fireEscape = S.n >= 3 and r.chance(0.6)
			S.loading = r.chance(0.6)
			S.groundStyle = pickW(r, {"glaze": 0.5, "store": 0.3, "mixed": 0.2})
			S.use = "office" if r.chance(0.75) else "home"
			S.doorC = rel("metalPaint", "#3a3a38")
			for o in loft_specs:   # neighbouring lofts on the same street must not read as one wall
				if o.lot.street == l.street and o.lot.front == l.front and _touches(o.lot, l):
					if S.wall == o.wall:
						S.wall = r.pick(["brickRed", "brickOxblood", "brickPainted", "stucco"].filter(func(w): return w != o.wall))
						S.wallC = rel("stucco", "#cfc6b0") if S.wall == "stucco" else _brick_tint(r, S.wall)
					if S.cornice == o.cornice: S.cornice = r.pick(["corbel", "metal", "simple"].filter(func(c): return c != o.cornice))
					if absf(S.bayW - o.bayW) < 0.9: S.bayW = r.range(4.3, o.bayW - 0.9) if o.bayW > 5.5 else r.range(o.bayW + 0.9, 6.9)
					if absf(S.gH - o.gH) < 0.3: S.gH = o.gH - 0.45 if o.gH > LOFT_G + 0.2 else o.gH + 0.45
					if absf(S.uH - o.uH) < 0.3: S.uH = o.uH - 0.45 if o.uH > LOFT_U else o.uH + 0.45
					if S.groundStyle == o.groundStyle: S.groundStyle = r.pick(["glaze", "store", "mixed"].filter(func(g): return g != o.groundStyle))
					break
			S.roofY = S.y0 + S.gH + (S.n - 1) * S.uH
			S.top = S.roofY + S.par
			loft_specs.append(S)
		elif l.arch == "commercial":
			S.roofY = S.y0 + COM_G + (S.n - 1) * COM_U
			S.par = r.range(0.7, 1.7)
			S.top = S.roofY + S.par
			S.wall = pickW(r, {"stucco": 0.45, "brickPainted": 0.2, "brickRed": 0.2, "brickOxblood": 0.15})
			S.wallC = rel("stucco", r.pick(["#e0d4b8", "#c9cdb4", "#d8b49a", "#c8c2b2", "#d9c590", "#b9c4bc", "#e4dccb"])) if S.wall == "stucco" else _brick_tint(r, S.wall)
			S.trimC = rel("trim", r.pick(["#2f4a35", "#6a2a24", "#2b3a5a", "#2a2a2a", "#ece6d8", "#5a4a3a", "#7a6a4a"]))
			S.unitW = r.range(5.5, 8)
			S.cornice = pickW(r, {"metal": 0.45, "corbel": 0.35 if S.wall.begins_with("brick") else 0.0, "simple": 0.3})
			S.corniceC = rel("trim", r.pick(["#ece6d8", "#5a6460", "#8a8478", "#2f4a35", "#c8c0aa"]))
			S.awningC = rel("trim", r.pick(["#2f5a3a", "#7a2a24", "#2b3a5a", "#b89a6a", "#4a4640", "#8a3a2a", "#3a5a6a"]))
			S.upperWin = "sash" if S.wall == "stucco" or S.wall == "brickPainted" else "steel"
			S.use = "home"
		else:
			S.H = r.range(5.8, 7.2)
			S.roof = pickW(r, {"bow": 0.45, "saw": 0.35, "flat": 0.2})
			S.rise = minf(r.range(2.2, 3.4), S.W * 0.2) if S.roof == "bow" else 0.0
			S.roofY = S.y0 + S.H
			S.top = S.roofY if S.roof == "bow" else S.roofY + 0.8
			S.wall = pickW(r, {"corrugated": 0.55, "brickRed": 0.2, "brickOxblood": 0.1, "concrete": 0.15})
			if S.wall == "corrugated": S.wallC = rel("corrugated", r.pick(["#8c8e8a", "#9a9c96", "#a4553a", "#6f8466", "#c9c2a8", "#7a8a9a", "#8a7a62"]))
			elif S.wall == "concrete": S.wallC = rel("concrete", r.pick(["#a9a49a", "#b8b0a0", "#9a958b"]))
			else: S.wallC = _brick_tint(r, S.wall)
			S.doorC = rel("metalPaint", r.pick(["#a8a8a2", "#b0aea4", "#7a8a7a", "#8a5a3a", "#c8c4b4", "#5a6a7a"]))
			S.steelC = rel("metalDark", r.pick(["#2b2d30", "#3a4a3a", "#4a3a2a"]))
		S.copingC = mulC(ONE, r.range(0.85, 1.1))
		specs[l.id] = S

func _pass2() -> void:
	for id in specs:
		var S: Dictionary = specs[id]; var l = S.lot
		var fn: Vector2 = FRONT_N[l.front]
		var normals := [fn, Vector2(fn.y, -fn.x), -fn, Vector2(-fn.y, fn.x)]
		S.sides = []
		for i in 4:
			var n: Vector2 = normals[i]
			var s := lot_frame(l, n)
			s.role = "front" if i == 0 else "party"; s.idx = i
			var cov := 0.0; var nbH := 0.0; var ivs := []
			var f: Fr = s.f
			for o in built:
				if o == l: continue
				var ov := 0.0; var iv = null
				if n.x != 0:
					var ex: float = l.x1 if n.x > 0 else l.x0; var ox: float = o.x0 if n.x > 0 else o.x1
					if absf(ex - ox) < 0.06:
						var z0: float = maxf(l.z0, o.z0); var z1: float = minf(l.z1, o.z1); ov = z1 - z0
						iv = [(ex - f.ox) * f.tx + (z0 - f.oz) * f.tz, (ex - f.ox) * f.tx + (z1 - f.oz) * f.tz]
				else:
					var ez: float = l.z1 if n.y > 0 else l.z0; var oz: float = o.z0 if n.y > 0 else o.z1
					if absf(ez - oz) < 0.06:
						var x0: float = maxf(l.x0, o.x0); var x1: float = minf(l.x1, o.x1); ov = x1 - x0
						iv = [(x0 - f.ox) * f.tx + (ez - f.oz) * f.tz, (x1 - f.ox) * f.tx + (ez - f.oz) * f.tz]
				if ov > 0.3 and specs.has(o.id):
					cov += ov; nbH = maxf(nbH, specs[o.id].top); ivs.append([minf(iv[0], iv[1]), maxf(iv[0], iv[1])])
			s.cov = cov / maxf(s.len, 0.01); s.nbH = nbH
			s.gaps = []
			if ivs.size():
				ivs.sort_custom(func(p, q): return p[0] < q[0])
				var a := 0.0
				for v in ivs:
					if v[0] - a > 2.5: s.gaps.append([a, v[0]])
					a = maxf(a, v[1])
				if s.len - a > 2.5: s.gaps.append([a, s.len])
			if i > 0:
				var surf: String = L.surfaceAt(f.X(s.len / 2, 1.6), f.Z(s.len / 2, 1.6))
				if s.cov < 0.5: s.role = "street" if (surf == "sidewalk" or surf == "road") else "open"
				else: s.role = "back" if i == 2 else "party"
				if s.role == "street" and S.flat and i == 2: s.role = "open"
			S.sides.append(s)

func entry_a(S: Dictionary, f: Fr):
	var e = S.lot.get("entry")
	if e == null: return null
	return (e.x - f.ox) * f.tx + (e.z - f.oz) * f.tz
func log_entry(S: Dictionary, ea, dc: float) -> void:
	if ea != null: entry_log.append({"lot": S.lot.id, "arch": S.arch, "err": absf(dc - ea)})

# ======================================================================== facade units
## window in a wall: reveals, glass, frame and bars, sill, head. Returns its hole.
func window_unit(o: Dictionary) -> Dictionary:
	var f: Fr = o.f; var a0: float = o.a0; var a1: float = o.a1; var y0: float = o.y0; var y1: float = o.y1
	var r: float = o.get("r", 0.15); var wv := B(o.wall); var wc: Color = o.wc; var det: int = o.get("det", 2)
	var flat: bool = o.get("flat", false)
	q4(wv, f, [Vector3(a0, y0, 0), Vector3(a0, y0, -r), Vector3(a0, y1, -r), Vector3(a0, y1, 0)], Vector3(1, 0, 0), 1, wc, [0.9, 0.6, 0.6, 0.9])
	q4(wv, f, [Vector3(a1, y0, 0), Vector3(a1, y0, -r), Vector3(a1, y1, -r), Vector3(a1, y1, 0)], Vector3(-1, 0, 0), 1, wc, [0.9, 0.6, 0.6, 0.9])
	q4(wv, f, [Vector3(a0, y1, 0), Vector3(a1, y1, 0), Vector3(a1, y1, -r), Vector3(a0, y1, -r)], Vector3(0, -1, 0), 2, wc, [0.6, 0.6, 0.4, 0.4])
	glass(f, a0, a1, y0, y1, -r + 0.02, o.lit, o.kind, "windowFlat" if flat else "window")
	if det >= 1 or not flat:
		var steel: bool = o.get("frame", "sash") == "steel"
		var fm := B("steel" if steel else "trimS")
		var fc: Color = o.get("steelC", ONE) if steel else o.get("sashC", o.get("trimC", ONE))
		var t := 0.05; var dz0 := -r; var dz1 := -r + 0.06
		box(fm, f, a0, a1, y0, y0 + t, dz0, dz1, fc, FF | FT)
		box(fm, f, a0, a1, y1 - t, y1, dz0, dz1, fc, FF | FD)
		box(fm, f, a0, a0 + t, y0, y1, dz0, dz1, fc, FF | FR)
		box(fm, f, a1 - t, a1, y0, y1, dz0, dz1, fc, FF | FL)
		if det >= 1:
			var cols: int = o.get("cols", 1); var rows: int = o.get("rows", 1 if steel else 2)
			var bw := 0.03 if steel else 0.045
			for i in range(1, cols):
				var x := a0 + (a1 - a0) * i / cols
				box(fm, f, x - bw, x + bw, y0, y1, dz0, dz1 - 0.01, fc, FF | FL | FR)
			for j in range(1, rows):
				var yy := y0 + (y1 - y0) * j / rows
				box(fm, f, a0, a1, yy - bw, yy + bw, dz0, dz1 - 0.01 + (0.03 if not steel else 0.0), fc, FF | FT | FD)
	var sill: String = o.get("sill", "stone")
	var smk := "concrete" if sill == "stone" else ("trimS" if sill == "wood" else "metalPaint")
	box(B(smk), f, a0 - 0.08, a1 + 0.08, y0 - 0.1, y0, -0.03, 0.06, o.get("sillC", o.get("trimC", ONE)) if sill == "wood" else o.get("sillC", ONE), FF | FT | FD | FL | FR)
	match o.get("head", "lintel"):
		"lintel": box(B("concrete"), f, a0 - 0.1, a1 + 0.1, y1, y1 + 0.22, -0.01, 0.03, o.get("sillC", ONE), FF | FT | FD | FL | FR)
		"soldier", "arch":
			box(wv, f, a0 - 0.06, a1 + 0.06, y1, y1 + 0.26, 0, 0.02, mulC(wc, 0.9), FF | FT | FL | FR)
			if o.get("head") == "arch": box(B("concrete"), f, (a0 + a1) / 2 - 0.13, (a0 + a1) / 2 + 0.13, y1 - 0.02, y1 + 0.32, 0, 0.05, ONE, FF | FT | FL | FR | FD)
		"hood":
			var tc: Color = o.get("trimC", ONE)
			box(B("trim"), f, a0 - 0.14, a1 + 0.14, y1, y1 + 0.2, 0, 0.1, tc, FF | FD | FL | FR)
			box(B("trim"), f, a0 - 0.2, a1 + 0.2, y1 + 0.2, y1 + 0.27, 0, 0.16, tc, ALL)
		"steel": box(B("steel"), f, a0 - 0.05, a1 + 0.05, y1, y1 + 0.1, -0.01, 0.02, o.get("steelC", ONE), FF | FT | FD)
	if o.get("casing", false):
		var tc2: Color = o.get("trimC", ONE)
		box(B("trim"), f, a0 - 0.12, a0, y0, y1, 0, 0.04, tc2, FF | FL | FR)
		box(B("trim"), f, a1, a1 + 0.12, y0, y1, 0, 0.04, tc2, FF | FL | FR)
	return hole(a0, a1, y0, y1)

## door in a wall: reveals, leaf (wood with glazed upper panel / metal / glass), transom, step. Returns its hole.
func door_unit(o: Dictionary) -> Dictionary:
	var f: Fr = o.f; var a0: float = o.a0; var a1: float = o.a1; var y0: float = o.y0; var h: float = o.h
	var r: float = o.get("r", 0.15); var wv := B(o.wall); var wc: Color = o.wc; var dc: Color = o.get("doorC", ONE)
	var y1 := y0 + h; var det: int = o.get("det", 2); var flat: bool = o.get("flat", false)
	q4(wv, f, [Vector3(a0, y0, 0), Vector3(a0, y0, -r), Vector3(a0, y1, -r), Vector3(a0, y1, 0)], Vector3(1, 0, 0), 1, wc, [0.9, 0.55, 0.55, 0.9])
	q4(wv, f, [Vector3(a1, y0, 0), Vector3(a1, y0, -r), Vector3(a1, y1, -r), Vector3(a1, y1, 0)], Vector3(-1, 0, 0), 1, wc, [0.9, 0.55, 0.55, 0.9])
	q4(wv, f, [Vector3(a0, y1, 0), Vector3(a1, y1, 0), Vector3(a1, y1, -r), Vector3(a0, y1, -r)], Vector3(0, -1, 0), 2, wc, [0.55, 0.55, 0.35, 0.35])
	q4(B("concrete"), f, [Vector3(a0, y0 + 0.02, 0.04), Vector3(a1, y0 + 0.02, 0.04), Vector3(a1, y0 + 0.02, -r), Vector3(a0, y0 + 0.02, -r)], Vector3(0, 1, 0), 2, ONE, [1, 1, 0.7, 0.7])
	var dh := h
	if o.get("transom", false) and h > 2.5:
		dh = h - 0.55
		glass(f, a0 + 0.06, a1 - 0.06, y0 + dh + 0.06, y1 - 0.04, -r + 0.02, o.get("lit", 0.6), kcell("warm", 3), "windowFlat" if flat else "window")
		box(B("trimS"), f, a0, a1, y0 + dh, y0 + dh + 0.07, -r, -r + 0.06, o.get("trimC", ONE), FF | FT | FD)
	var kind: String = o.get("kind", "wood")
	var dz := -r + 0.02
	if kind == "glass":
		var sL: float = o.get("shopL", 3.5)
		var leaves := [[a0, (a0 + a1) / 2], [(a0 + a1) / 2, a1]] if a1 - a0 > 1.4 else [[a0, a1]]
		for lv in leaves:
			if flat or Q == 0: glass(f, lv[0] + 0.08, lv[1] - 0.08, y0 + 0.25, y0 + dh - 0.1, dz + 0.01, sL, kcell("blinds", 1), "windowFlat")
			else:
				uv_y0 = y0; q4(B("storefront"), f, [Vector3(lv[0] + 0.08, y0 + 0.25, dz + 0.01), Vector3(lv[1] - 0.08, y0 + 0.25, dz + 0.01), Vector3(lv[1] - 0.08, y0 + dh - 0.1, dz + 0.01), Vector3(lv[0] + 0.08, y0 + dh - 0.1, dz + 0.01)], Vector3(0, 0, 1), 0, ONE, 1.0, sL); uv_y0 = 0.0
			var m := B("metalDark")
			box(m, f, lv[0], lv[0] + 0.08, y0, y0 + dh, dz - 0.03, dz + 0.03, ONE, FF | FR)
			box(m, f, lv[1] - 0.08, lv[1], y0, y0 + dh, dz - 0.03, dz + 0.03, ONE, FF | FL)
			box(m, f, lv[0], lv[1], y0, y0 + 0.25, dz - 0.03, dz + 0.03, ONE, FF | FT)
			box(m, f, lv[0], lv[1], y0 + dh - 0.1, y0 + dh, dz - 0.03, dz + 0.03, ONE, FF | FD)
	elif kind == "metal":
		rect(B("metalDark"), f, a0, a1, y0, y0 + dh, dz, dc)
		if det >= 1: box(B("metalDark"), f, a1 - 0.18, a1 - 0.12, y0 + 1.0, y0 + 1.06, dz, dz + 0.05, ONE, FF | FT)
	else:
		var dv := B("trimS")
		rect(dv, f, a0, a1, y0, y0 + dh, dz, dc, 0.9)
		if o.get("glazed", false):
			glass(f, a0 + 0.14, a1 - 0.14, y0 + dh * 0.55, y0 + dh - 0.14, dz + 0.012, o.get("lit", 0.6), kcell("warm", 5), "windowFlat" if flat else "window")
		if det >= 2:
			box(dv, f, a0 + 0.14, a1 - 0.14, y0 + 0.18, y0 + dh * 0.45, dz, dz + 0.025, mulC(dc, 1.1), FF | FT | FD | FL | FR)
	return hole(a0, a1, y0, y1)

## roll-up door: slatted shutter (metalPaint), head box, guides
func rollup_unit(o: Dictionary) -> Dictionary:
	var f: Fr = o.f; var a0: float = o.a0; var a1: float = o.a1; var y0: float = o.y0; var h: float = o.h
	var wv := B(o.wall); var wc: Color = o.wc; var r := 0.2
	q4(wv, f, [Vector3(a0, y0, 0), Vector3(a0, y0, -r), Vector3(a0, y0 + h, -r), Vector3(a0, y0 + h, 0)], Vector3(1, 0, 0), 1, wc, [0.9, 0.6, 0.6, 0.9])
	q4(wv, f, [Vector3(a1, y0, 0), Vector3(a1, y0, -r), Vector3(a1, y0 + h, -r), Vector3(a1, y0 + h, 0)], Vector3(-1, 0, 0), 1, wc, [0.9, 0.6, 0.6, 0.9])
	q4(wv, f, [Vector3(a0, y0 + h, 0), Vector3(a1, y0 + h, 0), Vector3(a1, y0 + h, -r), Vector3(a0, y0 + h, -r)], Vector3(0, -1, 0), 2, wc, 0.5)
	rect(B("metalPaint"), f, a0, a1, y0, y0 + h, -r + 0.03, o.get("doorC", ONE))
	box(B("metalDark"), f, a0 + 0.05, a1 - 0.05, y0 + h - 0.35, y0 + h, -r + 0.03, -r + 0.1, ONE, FF | FD)
	return hole(a0, a1, y0, y0 + h)

## storefront: bulkhead, display glass (box-room shader), transom, recessed entry (lot.entry for the main unit), neon
func storefront_unit(o: Dictionary) -> Dictionary:
	var f: Fr = o.f; var a0: float = o.a0; var a1: float = o.a1; var y0: float = o.y0; var h: float = o.h
	var det: int = o.get("det", 2); var rs := 0.24; var tc: Color = o.get("trimC", ONE); var flat: bool = o.get("flat", false)
	var tm := B("trimS"); var stn := B("concrete")
	q4(stn, f, [Vector3(a0, y0, 0), Vector3(a0, y0, -rs), Vector3(a0, y0 + h, -rs), Vector3(a0, y0 + h, 0)], Vector3(1, 0, 0), 1, ONE, [0.9, 0.6, 0.6, 0.9])
	q4(stn, f, [Vector3(a1, y0, 0), Vector3(a1, y0, -rs), Vector3(a1, y0 + h, -rs), Vector3(a1, y0 + h, 0)], Vector3(-1, 0, 0), 1, ONE, [0.9, 0.6, 0.6, 0.9])
	q4(tm, f, [Vector3(a0, y0 + h, 0), Vector3(a1, y0 + h, 0), Vector3(a1, y0 + h, -rs), Vector3(a0, y0 + h, -rs)], Vector3(0, -1, 0), 2, tc, [0.62, 0.62, 0.42, 0.42])
	var tb := y0 + minf(2.85, h - 0.55); var bh := 0.5; var w := a1 - a0
	var hN := absf(sin(float(o.get("seedN", 0)) * 91.17) * 43758.5453)
	hN = hN - floor(hN)
	var neon = o.get("neon")
	var late: bool = neon != null and (neon.has("liquor") or neon.has("espresso"))
	var shopL := 3.0 + ((1.5 if hN < 0.5 else 0.8 + 0.19 * hN) if late else 0.05 + 0.85 * hN)
	var e0 = null; var e1 = null
	var ent = o.get("entry", "none")
	if not (ent is String and ent == "none"):
		var ew := 1.8 if w > 5 else 1.15
		if ent is float: e0 = clampf(ent - ew / 2, a0 + 0.35, a1 - 0.35 - ew)
		elif ent == "c": e0 = a0 + (w - ew) / 2
		elif ent == "l": e0 = a0 + 0.35
		else: e0 = a1 - 0.35 - ew
		e1 = e0 + ew
	var segs := [[a0, a1]] if e0 == null else [[a0, e0], [e1, a1]].filter(func(s): return s[1] - s[0] > 0.2)
	var use_shop := not flat
	for sg in segs:
		box(stn, f, sg[0], sg[1], y0, y0 + bh, -rs, -rs + 0.08, ONE, FF | FT)
		if use_shop:
			uv_y0 = y0; q4(B("storefront"), f, [Vector3(sg[0], y0 + bh, -rs + 0.02), Vector3(sg[1], y0 + bh, -rs + 0.02), Vector3(sg[1], tb, -rs + 0.02), Vector3(sg[0], tb, -rs + 0.02)], Vector3(0, 0, 1), 0, ONE, 1.0, shopL); uv_y0 = 0.0
		else: glass(f, sg[0], sg[1], y0 + bh, tb, -rs + 0.02, shopL, kcell("blinds", 2), "windowFlat")
		var nm := maxi(0, int(round((sg[1] - sg[0]) / 1.6)) - 1)
		if det >= 1:
			for k in nm:
				var x: float = sg[0] + (sg[1] - sg[0]) * (k + 1) / (nm + 1)
				box(tm, f, x - 0.035, x + 0.035, y0 + bh, tb, -rs, -rs + 0.06, tc, FF | FL | FR)
		box(tm, f, sg[0], sg[1], y0 + bh, y0 + bh + 0.06, -rs, -rs + 0.08, tc, FF | FT)
	box(tm, f, a0, a1, tb, tb + 0.12, -rs, -rs + 0.07, tc, FF | FT | FD)
	if use_shop:
		uv_y0 = y0; q4(B("storefront"), f, [Vector3(a0, tb + 0.12, -rs + 0.02), Vector3(a1, tb + 0.12, -rs + 0.02), Vector3(a1, y0 + h, -rs + 0.02), Vector3(a0, y0 + h, -rs + 0.02)], Vector3(0, 0, 1), 0, ONE, 1.0, shopL); uv_y0 = 0.0
	else: glass(f, a0, a1, tb + 0.12, y0 + h, -rs + 0.02, shopL, kcell("blinds", 3), "windowFlat")
	if e0 != null:
		var rd := 1.1
		var sfr := f.rot(0, -rs)
		q4(stn, sfr, [Vector3(e0, y0, 0), Vector3(e0, y0, -rd), Vector3(e0, tb, -rd), Vector3(e0, tb, 0)], Vector3(1, 0, 0), 1, ONE, 0.6)
		q4(stn, sfr, [Vector3(e1, y0, 0), Vector3(e1, y0, -rd), Vector3(e1, tb, -rd), Vector3(e1, tb, 0)], Vector3(-1, 0, 0), 1, ONE, 0.6)
		q4(tm, sfr, [Vector3(e0, tb, 0), Vector3(e1, tb, 0), Vector3(e1, tb, -rd), Vector3(e0, tb, -rd)], Vector3(0, -1, 0), 2, tc, 0.5)
		q4(stn, sfr, [Vector3(e0, y0 + 0.01, 0), Vector3(e1, y0 + 0.01, 0), Vector3(e1, y0 + 0.01, -rd), Vector3(e0, y0 + 0.01, -rd)], Vector3(0, 1, 0), 2, ONE, 0.8)
		door_unit({"f": f.rot(0, -rs - rd), "a0": e0, "a1": e1, "y0": y0, "h": tb - y0, "r": 0.05, "wall": "trimS", "wc": tc, "kind": "glass", "det": det, "flat": flat, "shopL": shopL})
	if neon != null and not flat and segs.size():
		var sg0: Array = segs[0]
		var ac: float = (sg0[0] + sg0[1]) / 2
		var nk: String = neon[0]
		if sc.has(nk) and sg0[1] - sg0[0] > 1.2: sign_quad(f, ac - 0.4, ac + 0.4, tb - 0.75, tb - 0.75 + 0.8 / float(sc[nk].aspect), -rs - 0.08, nk)
	return hole(a0, a1, y0, y0 + h)

## awning over [a0, a1] with its top at y: sloped canvas 0.9 m out, valance; stripes as vertex colours; café name
func awning(f: Fr, a0: float, a1: float, y: float, c: Color, stripe, key := "") -> void:
	var vw := B("awning"); var pr := MAX_PROJ - 0.05; var drop := 0.75
	var n := int(max(2, round((a1 - a0) / 0.45))) if stripe != null else 1
	for i in n:
		var p := a0 + (a1 - a0) * i / n; var q := a0 + (a1 - a0) * (i + 1) / n
		var cc: Color = c if (stripe == null or i % 2 == 0) else stripe
		q4(vw, f, [Vector3(p, y, 0), Vector3(q, y, 0), Vector3(q, y - drop, pr), Vector3(p, y - drop, pr)], Vector3(0, 0.77, 0.64), 0, cc)
		q4(vw, f, [Vector3(p, y - drop - 0.25, pr), Vector3(q, y - drop - 0.25, pr), Vector3(q, y - drop, pr), Vector3(p, y - drop, pr)], Vector3(0, 0, 1), 0, mulC(cc, 0.9))
	for e in [[a0, -1.0], [a1, 1.0]]:
		var vv := [vw.bk.v(f.p(e[0], y, 0), f.dir(e[1], 0, 0), Vector2(0, 0), mulC(c, 0.8), 0), vw.bk.v(f.p(e[0], y - drop, pr), f.dir(e[1], 0, 0), Vector2(1, 0), mulC(c, 0.8), 0), vw.bk.v(f.p(e[0], y - drop - 0.25, pr), f.dir(e[1], 0, 0), Vector2(1, 1), mulC(c, 0.8), 0)]
		vw.bk.t(vv[0], vv[1], vv[2])
	if key != "" and sc.has(key):
		var w := minf(a1 - a0 - 0.3, 0.22 * float(sc[key].aspect))
		sign_quad(f, (a0 + a1) / 2 - w / 2, (a0 + a1) / 2 + w / 2, y - drop - 0.235, y - drop - 0.015, pr + 0.01, key)

## cornice along a facade at the top (corbel / metal / simple); projects > 0.3 m where real ones do
func cornice(S: Dictionary, f: Fr, a0: float, a1: float, y: float, kind: String, c: Color) -> void:
	var tm := B("trim"); var det: int = S.det
	match kind:
		"metal":
			box(tm, f, a0, a1, y - 0.75, y, 0, 0.5, c, FF | FD | FT | FL | FR)
			if det >= 2:
				var n := int((a1 - a0) / 1.1)
				for i in n:
					var x := a0 + (a1 - a0) * (i + 0.5) / n
					box(tm, f, x - 0.08, x + 0.08, y - 1.05, y - 0.75, 0, 0.35, c, FF | FL | FR | FD)
		"corbel":
			box(B(S.wall), f, a0, a1, y - 0.9, y - 0.55, 0, 0.12, mulC(S.wallC, 0.95), FF | FD | FL | FR)
			box(tm, f, a0, a1, y - 0.55, y - 0.3, 0, 0.32, c, FF | FD | FL | FR)
			if det >= 2:
				var n2 := int((a1 - a0) / 0.6)
				for i in n2:
					var x2 := a0 + (a1 - a0) * (i + 0.5) / n2
					box(B(S.wall), f, x2 - 0.1, x2 + 0.1, y - 1.1, y - 0.9, 0, 0.1, S.wallC, FF | FL | FR | FD)
		_:
			box(tm, f, a0, a1, y - 0.45, y - 0.2, 0, 0.18, c, FF | FD | FT | FL | FR)

## flat roof: roof field at roofY inside the parapets, coping on top of every wall, inner parapet faces, rooftop units
## horizontal quad in frame f from [a, d] points at height y (UV = horizontal metres)
func hquad(vw: View, f: Fr, pts: Array, y: float, c: Color, ao := 1.0) -> void:
	q4(vw, f, [Vector3(pts[0].x, y, pts[0].y), Vector3(pts[1].x, y, pts[1].y), Vector3(pts[2].x, y, pts[2].y), Vector3(pts[3].x, y, pts[3].y)], Vector3(0, 1, 0), 2, c, ao)

var WF := Fr.new(0, 0, 1, 0)   # world frame: a = x, d = z
## vertical cylinder at world (x, z) from y0, radius rad, height h (tanks, vent stacks, fan shrouds)
func cyl_y(vw: View, x: float, y0: float, z: float, rad: float, h: float, seg: int, c: Color, top := true) -> void:
	var lo := []; var hi := []
	for i in seg + 1:
		var t := i * TAU / seg; var cx := cos(t); var cz := sin(t)
		lo.append(V(vw, WF, x + cx * rad, y0, z + cz * rad, cx, 0, cz, i * rad * TAU / seg, y0, c, 0.8))
		hi.append(V(vw, WF, x + cx * rad, y0 + h, z + cz * rad, cx, 0, cz, i * rad * TAU / seg, y0 + h, c, 1.0))
	for i in seg: vw.bk.q(lo[i], lo[i + 1], hi[i + 1], hi[i])
	if top:
		var ctr := V(vw, WF, x, y0 + h, z, 0, 1, 0, x, z, c, 1.0)
		var rim := []
		for i in seg + 1:
			var t2 := i * TAU / seg
			rim.append(V(vw, WF, x + cos(t2) * rad, y0 + h, z + sin(t2) * rad, 0, 1, 0, x + cos(t2) * rad, z + sin(t2) * rad, c, 1.0))
		for i in seg: vw.bk.t(ctr, rim[i], rim[i + 1])

## JS roofFlat + parapets + roofItems: membrane field with an AO ring against the parapets, re-roofing patches,
## seams every 0.91 m roll on tar roofs, inner parapet faces and coping, then rooftop dressing.
func roof_flat(S: Dictionary, y: float, kinds: Array, n: int, coping_mk := "concrete", coping_c = null) -> void:
	var f: Fr = S.fr; var W: float = S.W; var D: float = S.D; var r = S.r
	var vw := B(S.roofMk); var c: Color = S.roofC
	var inset := 0.3
	var ax0 := inset; var ax1 := W - inset; var dz0 := -D + inset; var dz1 := -inset
	var ring := minf(0.9, minf(W / 4.0, D / 4.0))
	var outer := [Vector2(ax0, dz0), Vector2(ax1, dz0), Vector2(ax1, dz1), Vector2(ax0, dz1)]
	var inner := [Vector2(ax0 + ring, dz0 + ring), Vector2(ax1 - ring, dz0 + ring), Vector2(ax1 - ring, dz1 - ring), Vector2(ax0 + ring, dz1 - ring)]
	hquad(vw, f, inner, y, c)
	if S.det >= 1 and W > 5 and D > 5:
		var np: int = r.int(1, 4)
		for k in np:
			var pw: float = r.range(1.5, minf(7.0, W * 0.5)); var pd: float = r.range(1.5, minf(7.0, D * 0.5))
			var pa: float = r.range(ax0 + ring, ax1 - ring - pw); var pz: float = -r.range(-dz1 + ring, -dz0 - ring - pd)
			if not (pa > ax0) or not (pz < dz1): continue
			hquad(vw, f, [Vector2(pa, pz), Vector2(pa + pw, pz), Vector2(pa + pw, pz - pd), Vector2(pa, pz - pd)], y + 0.01, mulC(c, r.range(0.7, 1.3)), 0.95)
	if S.det >= 1 and S.roofMk == "roofTar" and W > 4:
		var seam := mulC(c, 0.72); var a := ax0 + ring + 0.91
		while a < ax1 - ring - 0.2:
			hquad(vw, f, [Vector2(a - 0.04, dz1 - ring), Vector2(a + 0.04, dz1 - ring), Vector2(a + 0.04, dz0 + ring), Vector2(a - 0.04, dz0 + ring)], y + 0.006, seam, 0.9)
			a += 0.91
	for i in 4:
		var j := (i + 1) % 4
		q4(vw, f, [Vector3(outer[i].x, y, outer[i].y), Vector3(outer[j].x, y, outer[j].y), Vector3(inner[j].x, y, inner[j].y), Vector3(inner[i].x, y, inner[i].y)], Vector3(0, 1, 0), 2, c, [0.55, 0.55, 1.0, 1.0])
	# the strip under the parapets (between the lot edge and the inset)
	for i in 4:
		var j := (i + 1) % 4
		var e0: Vector2 = [Vector2(0, -D), Vector2(W, -D), Vector2(W, 0), Vector2(0, 0)][i]; var e1: Vector2 = [Vector2(0, -D), Vector2(W, -D), Vector2(W, 0), Vector2(0, 0)][j]
		q4(vw, f, [Vector3(e0.x, y, e0.y), Vector3(e1.x, y, e1.y), Vector3(outer[j].x, y, outer[j].y), Vector3(outer[i].x, y, outer[i].y)], Vector3(0, 1, 0), 2, c, 0.5)
	var top: float = S.top
	for s in S.sides:
		if top <= y + 0.05: continue
		if Q > 0 or not S.flat: rect(B(S.wall), s.f, 0.3, s.len - 0.3, y, top, -0.3, mulC(S.wallC, 0.9), 1.0, true)
		box(B(coping_mk), s.f, -0.03, s.len + 0.03, top, top + 0.09, -0.34, 0.05, coping_c if coping_c != null else S.copingC, FF | FB | FT | FD | FL | FR)
	_roof_items(S, y, n, kinds)

func _roof_items(S: Dictionary, y: float, n: int, kinds: Array) -> void:
	if not DETAIL or n <= 0: return
	var f: Fr = S.fr; var W: float = S.W; var D: float = S.D; var r = S.r; var det: int = S.det
	var placed := []
	var mp := B("metalPaint"); var md := B("metalDark")
	var tries := 0
	while tries < n * 6 and placed.size() < n:
		tries += 1
		var kind: String = r.pick(kinds)
		var sz := Vector2(0.3, 0.3)
		match kind:
			"hvac": sz = Vector2(r.range(1.2, 2.2), r.range(0.9, 1.4))
			"heater": sz = Vector2(0.7, 0.7)
			"skylight": sz = Vector2(r.range(1.2, 2.4), r.range(1.2, 2.0))
			"hatch": sz = Vector2(0.9, 0.9)
			"turbine": sz = Vector2(0.6, 0.6)
			"duct": sz = Vector2(r.range(2.0, 4.0), 0.6)
		var a: float = r.range(1.2 + sz.x / 2, W - 1.2 - sz.x / 2); var d: float = -r.range(1.4 + sz.y / 2, D - 1.2 - sz.y / 2)
		if W < 3 + sz.x or D < 3 + sz.y: continue
		var clash := false
		for p in placed:
			if absf(p[0] - a) < (p[2] + sz.x) / 2 + 0.4 and absf(p[1] - d) < (p[3] + sz.y) / 2 + 0.4: clash = true; break
		if clash: continue
		placed.append([a, d, sz.x, sz.y])
		var grey := mulC(rel("metalPaint", r.pick(["#a7aaa6", "#b8b6ae", "#9aa0a0", "#c4c0b4"])), r.range(0.85, 1.05))
		var hx := sz.x / 2; var hz := sz.y / 2
		match kind:
			"hvac":
				var h: float = r.range(0.9, 1.3)
				box(B("concrete"), f, a - hx - 0.1, a + hx + 0.1, y, y + 0.12, d - hz - 0.1, d + hz + 0.1, ONE, FF | FB | FL | FR | FT)
				box(mp, f, a - hx, a + hx, y + 0.12, y + 0.12 + h, d - hz, d + hz, grey, FF | FB | FL | FR | FT)
				if det >= 2:
					cyl_y(md, f.X(a, d), y + 0.12 + h, f.Z(a, d), minf(sz.x, sz.y) * 0.36, 0.12, 10, ONE, true)
					for k in 5: box(md, f, a - hx + 0.1, a + hx - 0.1, y + 0.3 + k * 0.14, y + 0.33 + k * 0.14, d + hz, d + hz + 0.02, ONE, FF | FT)
				box(md, f, a + hx, a + hx + 0.6, y + 0.44, y + 0.56, d - 0.06, d + 0.06, ONE, FF | FB | FT | FD | FR)
			"heater":
				cyl_y(mp, f.X(a, d), y, f.Z(a, d), 0.3, 1.5, 10 if det >= 2 else 7, mulC(rel("metalPaint", "#d8d4c8"), 0.95), true)
				cyl_y(md, f.X(a, d), y + 1.5, f.Z(a, d), 0.06, 0.6, 6, ONE, true)
				cyl_y(md, f.X(a, d), y + 2.1, f.Z(a, d), 0.11, 0.08, 6, ONE, true)
			"skylight":
				box(mp, f, a - hx, a + hx, y, y + 0.35, d - hz, d + hz, grey, FF | FB | FL | FR)
				var gb := B("windowFlat"); var cl: Array = win_cells[kcell("dark")]
				var pts := [Vector3(a - hx, y + 0.35, d - hz), Vector3(a + hx, y + 0.35, d - hz), Vector3(a + hx, y + 0.6, d + hz), Vector3(a - hx, y + 0.6, d + hz)]
				var ids := []
				for k in 4:
					var pp: Vector3 = pts[k]
					ids.append(gb.bk.v(f.p(pp.x, pp.y, pp.z), f.dir(0, 0.95, 0.3), Vector2(cl[2] if k == 1 or k == 2 else cl[0], cl[3] if k >= 2 else cl[1]), mulC(ONE, 0.7), 2.0))
				gb.bk.q(ids[0], ids[1], ids[2], ids[3])
				q4(mp, f, [Vector3(a - hx, y + 0.35, d + hz), Vector3(a + hx, y + 0.35, d + hz), Vector3(a + hx, y + 0.6, d + hz), Vector3(a - hx, y + 0.6, d + hz)], Vector3(0, 0, 1), 0, grey)
				for x in [a - hx, a + hx]:
					var sgn := -1.0 if x < a else 1.0
					var t3 := [V(mp, f, x, y + 0.35, d - hz, sgn, 0, 0, d - hz, y + 0.35, grey, 0.85), V(mp, f, x, y + 0.35, d + hz, sgn, 0, 0, d + hz, y + 0.35, grey, 0.85), V(mp, f, x, y + 0.6, d + hz, sgn, 0, 0, d + hz, y + 0.6, grey, 0.85)]
					mp.bk.t(t3[0], t3[1], t3[2])
			"hatch":
				box(mp, f, a - 0.45, a + 0.45, y, y + 0.5, d - 0.45, d + 0.45, grey, FF | FB | FL | FR | FT)
			"turbine":
				cyl_y(md, f.X(a, d), y, f.Z(a, d), 0.12, 0.5, 6, ONE, false)
				cyl_y(mp, f.X(a, d), y + 0.5, f.Z(a, d), 0.28, 0.32, 10 if det >= 2 else 6, grey, true)
			"duct":
				box(mp, f, a - hx, a + hx, y + 0.25, y + 0.75, d - 0.25, d + 0.25, grey, FF | FB | FT | FL | FR)
				for x in [a - hx + 0.2, a + hx - 0.2]: box(md, f, x - 0.04, x + 0.04, y, y + 0.25, d - 0.2, d + 0.2, ONE, FF | FB | FL | FR)
			_:
				cyl_y(md, f.X(a, d), y, f.Z(a, d), r.range(0.05, 0.09), r.range(0.4, 0.9), 6, ONE, true)

## exposed side or back wall: windows on a column grid ('court'), a blank party wall with a ghost sign, or hidden
func plain_side(S: Dictionary, s: Dictionary, o: Dictionary) -> void:
	var f: Fr = s.f; var r = S.r; var top: float = o.get("top", S.top); var y0: float = S.y0
	var wmk: String = o.get("wall", S.wall); var wc: Color = o.get("wc", S.wallC)
	var is_open: bool = s.role == "open" or s.role == "street"
	var has_gap: bool = not is_open and s.gaps.size() > 0
	var from := y0 if (is_open or has_gap) else maxf(y0, s.nbH - 0.2)
	if top - from < 0.25: return
	cur_y0 = y0; cur_top = top
	var holes := []
	var floors: Array = o.get("floors", [])
	var brick := wmk.begins_with("brick")
	var expH := top - maxf(from, y0)
	if floors.size() and expH > 2.6 and (s.role == "back" or not brick or is_open or r.next() < 0.3):
		var spacing: float = o.get("spacing", 3.4)
		var n_col := maxi(1, int((s.len - 1.6) / spacing)); var step: float = (s.len - 1.6) / n_col
		for i in n_col:
			var ac: float = 0.8 + step * (i + 0.5)
			if ac < 1.2 or ac > s.len - 1.2: continue
			if r.next() < 0.18: continue                     # a blind column now and then
			var exp_at := y0 if is_open or _in_gap(s, ac) else maxf(y0, s.nbH)
			for fy in floors:
				if fy + 0.9 > exp_at + 0.3 and fy + 0.9 + o.winH < top - 0.4:
					var cell := pick_cell(r, o.get("use", "home"))
					holes.append(window_unit({"f": f, "a0": ac - o.winW / 2, "a1": ac + o.winW / 2, "y0": fy + 0.9, "y1": fy + 0.9 + o.winH, "r": 0.12, "wall": wmk, "wc": wc,
						"head": o.get("head", "lintel"), "sill": o.get("sill", "stone"), "frame": o.get("frame", "sash"), "cols": 1, "rows": 2, "lit": cell[0], "kind": cell[1],
						"flat": S.flat, "det": S.det, "trimC": S.get("trimC", ONE), "steelC": S.get("steelC", ONE), "casing": o.get("casing", false)}))
	elif expH > 3.0 and brick and s.len > 8 and r.next() < 0.85:
		var key: String = GHOSTS[ghost_n % GHOSTS.size()]; ghost_n += 1
		var h := minf(expH - 1.0, 3.0); var w := minf(s.len - 2.0, h * 4.0)
		var yc := top - 0.6 - h / 2
		var fade := Color(wc.r * 0.55 + 0.35, wc.g * 0.55 + 0.33, wc.b * 0.55 + 0.3)
		sign_quad(f, s.len / 2 - w / 2, s.len / 2 + w / 2, yc - w / 8, yc + w / 8, 0.012, key, fade)
	wall_holes(B(wmk), f, 0, s.len, from, top, holes, wc)

func _in_gap(s: Dictionary, a: float) -> bool:
	for g in s.gaps:
		if a > g[0] + 0.6 and a < g[1] - 0.6: return true
	return false

## fire escape: a platform per upper floor with railing, and a drop ladder (on the front, ≤ 0.9 m out)
func fire_escape(S: Dictionary, f: Fr, a0: float, a1: float, floors: Array) -> void:
	var m := B("metalDark"); var dp := MAX_PROJ - 0.05
	for i in floors.size():
		var y: float = floors[i]
		box(m, f, a0, a1, y - 0.06, y, 0, dp, ONE, FF | FT | FD | FL | FR)
		box(m, f, a0, a1, y + 0.95, y + 1.0, dp - 0.05, dp, ONE, FF | FT | FD)
		for x in [a0, a1 - 0.04, (a0 + a1) / 2]:
			box(m, f, x, x + 0.04, y, y + 0.95, dp - 0.05, dp, ONE, FF | FL | FR)
		if i > 0 and S.det >= 1:
			var yb: float = floors[i - 1]
			q4(m, f, [Vector3(a0 + 0.3, yb, 0.35), Vector3(a0 + 0.9, yb, 0.35), Vector3(a1 - 0.6, y, 0.35), Vector3(a1 - 1.2, y, 0.35)], Vector3(0, 0.5, 0.86), 0, mulC(ONE, 0.8))

# ======================================================================== VICTORIAN
func victorian(S: Dictionary) -> void:
	var f: Fr = S.fr; var W: float = S.W; var y0: float = S.y0; var yb: float = S.yb; var roofY: float = S.roofY
	var det: int = S.det; var r = S.r; var n: int = S.n; var wc: Color = S.wallC; var tc: Color = S.trimC
	var sid := B("woodSiding"); var tm := B("trim")
	var ew := 1.6; var bp := MAX_PROJ - 0.32
	var ea = entry_a(S, f)
	var e0: float = clampf(ea - ew / 2, 0.32, W - 0.32 - ew) if ea != null else (0.32 if S.entryLeft else W - 0.32 - ew)
	var e1 := e0 + ew
	log_entry(S, ea, (e0 + e1) / 2)
	var bays := []
	var runs := [[0.3, e0 - 0.35], [e1 + 0.35, W - 0.3]].filter(func(u): return u[1] - u[0] > 2.0)
	runs.sort_custom(func(u, v): return (u[1] - u[0]) > (v[1] - v[0]))
	if W > 9.5 and runs.size() and runs[0][1] - runs[0][0] >= 6.8 and (runs.size() < 2 or runs[1][1] - runs[1][0] < 2.6):
		bays.append([runs[0][0] + 0.05, runs[0][0] + 3.05]); bays.append([runs[0][1] - 3.05, runs[0][1] - 0.05])
	else:
		for k in mini(runs.size(), 2 if W > 9.5 else 1):
			var bw := minf(3.0, runs[k][1] - runs[k][0]); var c: float = (runs[k][0] + runs[k][1]) / 2
			bays.append([c - bw / 2, c + bw / 2])
	bays.sort_custom(func(u, v): return u[0] < v[0])
	var entry_top := yb + 2.75; var dr := 3.5 if S.garage else 1.9
	var bay_top := roofY - 0.45
	cur_y0 = y0; cur_top = bay_top
	var holes_p := [hole(e0, e1, y0 - 0.1, entry_top)]; var holes_s := [hole(e0, e1, y0 - 0.1, entry_top)]
	if S.garage and bays.size():
		var gw: float = minf(2.6, bays[0][1] - bays[0][0] - 0.2); var gc: float = (bays[0][0] + bays[0][1]) / 2
		holes_p.append(rollup_unit({"f": f, "a0": gc - gw / 2, "a1": gc + gw / 2, "y0": y0, "h": 2.25, "wall": "stucco", "wc": S.plinthC, "doorC": rel("metalPaint", r.pick(["#ddd8c8", "#c8c0aa", "#a8a8a2"]))}))
	for b in bays: holes_s.append(hole(b[0], b[1], yb, bay_top))
	var flat_wins := []
	for st in range(1, n): flat_wins.append([(e0 + e1) / 2, yb + st * VIC_STOREY])
	var occ := [[e0, e1]] + bays
	occ.sort_custom(func(u, v): return u[0] < v[0])
	var a := 0.0
	var free_runs := []
	for o in occ:
		if o[0] - a > 1.5: free_runs.append([a, o[0]])
		a = maxf(a, o[1])
	if W - a > 1.5: free_runs.append([a, W])
	for fr in free_runs:
		for st in n: flat_wins.append([(fr[0] + fr[1]) / 2, yb + st * VIC_STOREY])
	for fw in flat_wins:
		var cell := pick_cell(r, "home")
		holes_s.append(window_unit({"f": f, "a0": fw[0] - 0.45, "a1": fw[0] + 0.45, "y0": fw[1] + 0.75, "y1": fw[1] + 2.65, "r": 0.13, "wall": "woodSiding", "wc": wc,
			"head": "hood", "sill": "wood", "frame": "sash", "cols": 2 if r.chance(0.5) else 1, "rows": 2, "lit": cell[0], "kind": cell[1], "flat": S.flat, "det": det, "trimC": tc, "sashC": S.accentC, "casing": true}))
	wall_holes(B("stucco"), f, 0, W, y0 - 0.03, yb, holes_p, S.plinthC)
	wall_holes(sid, f, 0, W, yb, S.top, holes_s, wc)
	for fa in free_at(0, W, holes_p, yb - 0.01): box(tm, f, fa[0], fa[1], yb - 0.08, yb + 0.06, 0, 0.06, tc, FF | FT | FD | FL | FR)
	for st in range(1, n):
		for fa in free_at(0, W, holes_s, yb + st * VIC_STOREY): box(tm, f, fa[0], fa[1], yb + st * VIC_STOREY - 0.07, yb + st * VIC_STOREY + 0.07, 0, 0.035, tc, FF | FT | FD)
	for x in [0.0, W - 0.16]: box(tm, f, x, x + 0.16, yb, bay_top, 0, 0.03, tc, FF | FL | FR)
	# ---- entry recess, stoop, door
	var ef := f.rot(0, -dr)
	for side in [[e0, 1.0], [e1, -1.0]]:
		q4(B("stucco"), f, [Vector3(side[0], y0, 0), Vector3(side[0], y0, -dr), Vector3(side[0], yb, -dr), Vector3(side[0], yb, 0)], Vector3(side[1], 0, 0), 1, S.plinthC, [0.85, 0.55, 0.55, 0.85])
		q4(sid, f, [Vector3(side[0], yb, 0), Vector3(side[0], yb, -dr), Vector3(side[0], entry_top, -dr), Vector3(side[0], entry_top, 0)], Vector3(side[1], 0, 0), 1, wc, [0.85, 0.5, 0.5, 0.85])
	q4(tm, f, [Vector3(e0, entry_top, 0), Vector3(e1, entry_top, 0), Vector3(e1, entry_top, -dr), Vector3(e0, entry_top, -dr)], Vector3(0, -1, 0), 2, tc, [0.6, 0.6, 0.35, 0.35])
	var cell2 := pick_cell(r, "home")
	var dh := door_unit({"f": ef, "a0": (e0 + e1) / 2 - 0.5, "a1": (e0 + e1) / 2 + 0.5, "y0": yb, "h": 2.6, "r": 0.08, "wall": "woodSiding", "wc": wc, "kind": "wood",
		"glazed": true, "doorC": S.doorC, "transom": true, "lit": maxf(cell2[0], 0.5) if cell2[0] < 1.5 else 0.6, "flat": S.flat, "det": det, "trimC": tc})
	wall_holes(sid, ef, e0, e1, yb, entry_top, [dh], mulC(wc, 0.8))
	cur_part = "stoop"
	var rise := yb - y0; var ns := maxi(5, int(round(rise / 0.19))); var d_front := 0.55; var d_land := -(dr - 1.0)
	var tread := (d_front - d_land) / ns; var stc := mulC(S.plinthC, 1.05)
	for k in ns:
		var y_t := y0 + (k + 1) * rise / ns
		box(B("concrete"), f, e0 + 0.05, e1 - 0.05, y0, y_t, d_front - (k + 1) * tread, d_front - k * tread, stc, FF | FT | FL | FR)
	box(B("concrete"), f, e0 + 0.05, e1 - 0.05, y0, yb, -dr, d_land, stc, FT)
	if det >= 1:
		for x in [e0 + 0.1, e1 - 0.14]:
			box(B("metalDark"), f, x, x + 0.04, y0, y0 + 0.95, d_front - 0.08, d_front - 0.04, ONE, FF | FL | FR | FB)
			q4(B("metalDark"), f, [Vector3(x, y0 + 0.9, d_front - 0.06), Vector3(x + 0.04, y0 + 0.9, d_front - 0.06), Vector3(x + 0.04, yb + 0.9, d_land), Vector3(x, yb + 0.9, d_land)], Vector3(0, 0.6, 0.8), 0, ONE)
	cur_part = ""
	box(tm, f, e0 - 0.18, e0, yb - 0.08, entry_top + 0.02, 0, 0.05, tc, FF | FL | FR)
	box(tm, f, e1, e1 + 0.18, yb - 0.08, entry_top + 0.02, 0, 0.05, tc, FF | FL | FR)
	box(tm, f, e0 - 0.28, e1 + 0.28, entry_top, entry_top + 0.34, 0, 0.08, tc, FF | FD | FL | FR)
	box(tm, f, e0 - 0.34, e1 + 0.34, entry_top + 0.34, entry_top + 0.42, 0, 0.17, tc, ALL)
	# ---- bays: three-sided, stacked from the plinth to the cornice
	for b in bays:
		var P := [Vector2(b[0], 0), Vector2(b[0] + bp, bp), Vector2(b[1] - bp, bp), Vector2(b[1], 0)]
		for k in 3:
			var pa: Vector2 = P[k]; var pb: Vector2 = P[k + 1]
			var wa := f.p(pa.x, 0, pa.y); var wb := f.p(pb.x, 0, pb.y)
			var dv := Vector2(wb.x - wa.x, wb.z - wa.z); var flen := dv.length(); dv /= flen
			var bf := Fr.new(wa.x, wa.z, dv.x, dv.y); bf.u0 = pa.x
			var bh := []
			var ww := flen - 0.5 if k == 1 else flen - 0.3
			for st in n:
				var cell := pick_cell(r, "home")
				if ww > 0.4:
					bh.append(window_unit({"f": bf, "a0": (flen - ww) / 2, "a1": (flen + ww) / 2, "y0": yb + st * VIC_STOREY + 0.75, "y1": yb + st * VIC_STOREY + 2.65, "r": 0.1,
						"wall": "woodSiding", "wc": wc, "head": "steel" if k != 1 else "hood", "sill": "wood", "frame": "sash", "cols": 1, "rows": 2, "lit": cell[0], "kind": cell[1],
						"flat": S.flat, "det": det, "trimC": tc, "sashC": S.accentC, "casing": false}))
			wall_holes(B("stucco"), bf, 0, flen, y0 - 0.03, yb, [], S.plinthC)
			wall_holes(sid, bf, 0, flen, yb, bay_top, bh, wc)
			box(tm, bf, -0.02, flen + 0.02, bay_top - 0.3, bay_top + 0.05, 0, 0.22, tc, FF | FD | FT)
			for st in range(1, n): box(tm, bf, 0, flen, yb + st * VIC_STOREY - 0.07, yb + st * VIC_STOREY + 0.07, 0, 0.04, tc, FF | FT | FD)
		var cap := [f.p(P[0].x, bay_top + 0.05, P[0].y), f.p(P[1].x, bay_top + 0.05, P[1].y), f.p(P[2].x, bay_top + 0.05, P[2].y), f.p(P[3].x, bay_top + 0.05, P[3].y)]
		var vt := tm.bk
		var ci := []
		for pp in cap: ci.append(vt.v(pp, Vector3.UP, Vector2(pp.x, pp.z), tc, 0))
		vt.q(ci[0], ci[1], ci[2], ci[3])
	# ---- cornice with brackets, false-front parapet above it
	box(tm, f, 0, W, roofY - 0.45, roofY - 0.1, 0, 0.42, tc, FF | FD | FT | FL | FR)
	if det >= 1:
		var nbk := int(W / 0.9)
		for i in nbk:
			var x := W * (i + 0.5) / nbk
			box(tm, f, x - 0.07, x + 0.07, roofY - 0.8, roofY - 0.45, 0, 0.3, tc, FF | FD | FL | FR)
	box(tm, f, 0, W, S.top - 0.12, S.top + 0.02, 0, 0.12, tc, FF | FT | FD | FL | FR)
	var floors := []
	for st in n: floors.append(yb + st * VIC_STOREY)
	for i in range(1, 4):
		plain_side(S, S.sides[i], {"floors": floors, "winW": 0.9, "winH": 1.9, "head": "hood", "sill": "wood", "frame": "sash", "casing": true, "use": "home", "spacing": 3.6})
	roof_flat(S, S.roofY + 0.1, ["vent", "vent", "skylight", "hatch"], 3 if det >= 2 else 1, "trim", tc)

# ======================================================================== LOFT
var _driveways = null
func driveway_for(lot_id: String):
	if _driveways == null:
		_driveways = []
		for d in L.curbs.get("driveways", []):
			var st = L.streetById.get(d.street)
			if st == null: continue
			var off: float = st.at + d.side * L.STREET.halfWidth
			_driveways.append({"lot": d.lot, "x": d.along if st.axis == "x" else off, "z": off if st.axis == "x" else d.along})
	for d in _driveways:
		if d.lot == lot_id: return d
	return null

func loft(S: Dictionary) -> void:
	var floors := []
	for k in range(1, S.n): floors.append(S.y0 + S.gH + (k - 1) * S.uH)
	for s in S.sides:
		if s.role == "front" or s.role == "street": loft_facade(S, s)
		else: plain_side(S, s, {"floors": floors, "winW": 1.4, "winH": 2.3, "head": "lintel" if S.head == "arch" else S.head, "sill": "stone", "frame": "steel", "use": S.use, "spacing": 3.6})
	roof_flat(S, S.roofY, ["hvac", "hvac", "heater", "vent", "vent", "skylight", "skylight", "duct", "hatch"], mini(8, int(round(3 + S.W / 6))) if S.det >= 2 else (4 if S.det >= 1 else 1))

func loft_facade(S: Dictionary, s: Dictionary) -> void:
	var f: Fr = s.f; var len: float = s.len; var front: bool = s.role == "front"; var y0: float = S.y0; var r = S.r; var det: int = S.det
	var wmk: String = S.wall; var wc: Color = S.wallC; var corniceY: float = S.roofY - 0.15
	cur_y0 = y0; cur_top = corniceY
	var holes := []
	var nb := maxi(1, int(round(len / S.bayW))); var bw := len / nb
	var pwE := 0.75; var pw := 0.55
	var pil := []
	for i in nb + 1:
		var a := i * bw
		pil.append([0.0, pwE] if i == 0 else ([len - pwE, len] if i == nb else [a - pw / 2, a + pw / 2]))
	var types := []
	for i in nb: types.append("store" if S.groundStyle == "store" else ("glaze" if S.groundStyle == "glaze" else ("store" if i % 2 else "glaze")))
	var ea = entry_a(S, f) if front else null
	var ei := -1
	if front:
		ei = clampi(int(floor(ea / bw)), 0, nb - 1) if ea != null else (0 if nb == 1 or r.chance(0.5) else nb - 1)
		types[ei] = "entry"
		if ea != null:
			var in0: float = pil[ei][1] + 0.25; var in1: float = pil[ei + 1][0] - 0.25
			var half := (1.8 if in1 - in0 > 3.2 else 1.1) / 2 + 0.4
			if ea - half < in0 and ei > 0: var dd: float = in0 - (ea - half); pil[ei] = [pil[ei][0] - dd, pil[ei][1] - dd]
			if ea + half > in1 and ei < nb - 1: var dd2: float = ea + half - in1; pil[ei + 1] = [pil[ei + 1][0] + dd2, pil[ei + 1][1] + dd2]
		if S.loading and nb >= 2:
			var li := nb - 1 if ei < nb / 2.0 else 0
			types[li] = "load"
		var dw = driveway_for(S.lot.id)
		if dw != null:
			var bi := clampi(int(floor(((dw.x - f.ox) * f.tx + (dw.z - f.oz) * f.tz) / bw)), 0, nb - 1)
			if types[bi] != "entry": types[bi] = "load"
	var glaze_use := "office" if S.use == "office" else "shop"
	var gH: float = S.gH
	for i in nb:
		var ia0: float = pil[i][1] + 0.25; var ia1: float = pil[i + 1][0] - 0.25; var iw := ia1 - ia0
		var t: String = types[i]
		if t == "entry":
			var dwid := 1.8 if iw > 3.2 else 1.1
			var m := minf(0.4, maxf(0.0, (iw - dwid) / 2))
			var ac: float = clampf(ea, ia0 + dwid / 2 + m, ia1 - dwid / 2 - m) if ea != null else (ia0 + ia1) / 2
			log_entry(S, ea, ac)
			var cell := pick_cell(r, glaze_use)
			holes.append(door_unit({"f": f, "a0": ac - dwid / 2, "a1": ac + dwid / 2, "y0": y0, "h": 2.5, "r": 0.45, "wall": wmk, "wc": wc, "kind": "glass" if r.chance(0.6) else "metal",
				"doorC": S.doorC, "transom": true, "lit": cell[0], "flat": S.flat, "det": det, "trimC": S.corniceC, "shopL": 3.5}))
			if det >= 1:
				box(B("concrete"), f, ac - dwid / 2 - 0.3, ac - dwid / 2, y0, y0 + 3.05, 0, 0.06, S.sillC, FF | FL | FR)
				box(B("concrete"), f, ac + dwid / 2, ac + dwid / 2 + 0.3, y0, y0 + 3.05, 0, 0.06, S.sillC, FF | FL | FR)
				box(B("concrete"), f, ac - dwid / 2 - 0.4, ac + dwid / 2 + 0.4, y0 + 3.05, y0 + 3.4, 0, 0.12, S.sillC, ALL)
			if S.name in ["stA", "stB", "stC"]: sign_board(f, ac, y0 + 3.9, 0.7, S.name, iw + 0.4, 0.03)
		elif t == "load":
			var lw := minf(iw - 0.2, 3.8)
			holes.append(rollup_unit({"f": f, "a0": (ia0 + ia1) / 2 - lw / 2, "a1": (ia0 + ia1) / 2 + lw / 2, "y0": y0, "h": 3.6, "wall": wmk, "wc": wc, "doorC": rel("metalPaint", r.pick(["#a8a8a2", "#8a8e88", "#6a7a6a", "#8a5a3a", "#4a4a4a"]))}))
			if det >= 1 and not S.flat and r.chance(0.5): sign_board(f, (ia0 + ia1) / 2, y0 + 3.95, 0.42, "driveway", 1.0, 0.0)
		elif t == "store":
			holes.append(storefront_unit({"f": f, "a0": ia0 + 0.05, "a1": ia1 - 0.05, "y0": y0, "h": minf(3.5, gH - 0.5), "wall": wmk, "wc": wc, "trimC": S.corniceC, "entry": "none", "flat": S.flat, "det": det, "seedN": int(S.lot.seed) + i}))
		else:
			var cell := pick_cell(r, glaze_use)
			holes.append(window_unit({"f": f, "a0": ia0, "a1": ia1, "y0": y0 + 0.65, "y1": y0 + gH - 0.55, "r": 0.2, "wall": wmk, "wc": wc, "head": "steel", "sill": "stone", "frame": "steel",
				"cols": maxi(2, int(round(iw / 0.7))), "rows": 3, "lit": cell[0], "kind": cell[1], "flat": S.flat, "det": det, "steelC": S.steelC, "sillC": S.sillC}))
	var wh := minf(2.4, S.uH - 1.2)
	for k in range(1, S.n):
		var fy: float = y0 + gH + (k - 1) * S.uH
		for i in nb:
			var ia0: float = pil[i][1] + 0.25; var ia1: float = pil[i + 1][0] - 0.25; var iw := ia1 - ia0
			var kk := maxi(1, mini(S.winPerBay, int((iw + 0.5) / (S.winW + 0.5))))
			var w := minf(S.winW, (iw - (kk - 1) * 0.5) / kk); var gap := (iw - kk * w) / (kk - 1) if kk > 1 else 0.0
			for j in kk:
				var wa0 := (ia0 + ia1) / 2 - w / 2 if kk == 1 else ia0 + j * (w + gap)
				var cell := pick_cell(r, S.use)
				holes.append(window_unit({"f": f, "a0": wa0, "a1": wa0 + w, "y0": fy + 0.75, "y1": minf(fy + 0.75 + wh, corniceY - 1.0), "r": 0.18, "wall": wmk, "wc": wc, "head": S.head,
					"sill": "stone", "frame": "steel", "cols": maxi(1, int(round(w / 0.55))), "rows": 3, "lit": cell[0], "kind": cell[1], "flat": S.flat, "det": det, "steelC": S.steelC, "sillC": S.sillC}))
	wall_holes(B(wmk), f, 0, len, y0, S.top, holes, wc)
	var stone_g: bool = wmk == "brickPainted" or S.groundStyle != "glaze"
	for i in nb + 1:
		var p: float = pil[i][0]; var q: float = pil[i][1]
		if stone_g: box(B("concrete"), f, p, q, y0 + 0.66, y0 + gH - 0.05, 0, 0.11, S.sillC, FF | FL | FR)
		box(B(wmk), f, p, q, y0 + gH - 0.05 if stone_g else y0 + 0.66, corniceY, 0, 0.1, mulC(wc, 0.97), FF | FL | FR)
	for fa in free_at(0, len, holes, y0 + gH): box(B("concrete"), f, fa[0], fa[1], y0 + gH - 0.12, y0 + gH + 0.08, 0, 0.14, S.sillC, FF | FT | FD)
	for fa in free_at(0, len, holes, y0 + 0.2): box(B("concrete"), f, fa[0], fa[1], y0 - 0.02, y0 + 0.5, 0, 0.04, ONE, FF | FT | FL | FR)
	cornice(S, f, 0, len, S.top, S.cornice, S.corniceC)
	if front and S.fireEscape and not S.flat and S.n >= 3 and det >= 1:
		var fb := nb - 1 if ei == 0 and nb > 1 else 0
		var c: float = (pil[fb][1] + pil[fb + 1][0]) / 2; var fw: float = minf(4.5, bw * 0.85)
		var fl := []
		for k in range(1, S.n): fl.append(y0 + gH + (k - 1) * S.uH + 0.6)
		fire_escape(S, f, c - fw / 2, c + fw / 2, fl)
	if front and S.name == "" and not S.flat and S.n >= 3 and S.rs.chance(0.18): sign_board(f, len / 2, y0 + gH + 0.4, 0.8, "lease", 3.4, 0.02)

# ======================================================================== COMMERCIAL
func commercial(S: Dictionary) -> void:
	var floors := []
	for k in range(1, S.n): floors.append(S.y0 + COM_G + (k - 1) * COM_U)
	for s in S.sides:
		if s.role == "front" or s.role == "street": com_facade(S, s)
		else: plain_side(S, s, {"floors": floors, "winW": 1.0, "winH": 1.9, "head": "lintel", "sill": "stone", "frame": S.upperWin, "use": "home", "spacing": 3.4})
	roof_flat(S, S.roofY, ["hvac", "vent", "vent", "heater", "skylight", "hatch"], 4 if S.det >= 2 else (3 if S.det >= 1 else 1))

func com_facade(S: Dictionary, s: Dictionary) -> void:
	var f: Fr = s.f; var len: float = s.len; var front: bool = s.role == "front"; var y0: float = S.y0; var r = S.r; var rs = S.rs; var det: int = S.det
	var wmk: String = S.wall; var wc: Color = S.wallC; var tc: Color = S.trimC; var corniceY: float = S.roofY - 0.1
	cur_y0 = y0; cur_top = corniceY
	var holes := []
	var nU := maxi(1, int(round(len / S.unitW))); var uw := len / nU
	var spans := []
	for i in nU: spans.append([i * uw + (0.45 if i == 0 else 0.3), (i + 1) * uw - (0.45 if i == nU - 1 else 0.3)])
	var units := spans; var back_bays := []
	if not front:
		var dfs: float = -((f.X(0, 0) - S.fr.ox) * S.fr.nx + (f.Z(0, 0) - S.fr.oz) * S.fr.nz)
		var ord := spans.duplicate()
		if dfs >= 0.5: ord.reverse()
		var n_shop := maxi(1, int(ceil(nU * 0.5)))
		units = ord.slice(0, n_shop); back_bays = ord.slice(n_shop)
	var shop_key: String = S.name
	var wall_keys := ["market", "deli"] if shop_key == "deli" else ([shop_key, rs.pick(["market", "lunch", "copies"])] if shop_key != "" else [rs.pick(["market", "lunch", "copies", "hardware"])])
	var sign_n := 0
	for j in back_bays.size():
		var bb: Array = back_bays[j]; var iw: float = bb[1] - bb[0]; var ac: float = (bb[0] + bb[1]) / 2
		if back_bays.size() == 1 or j % 2 == 1:
			var key: String = wall_keys[sign_n % wall_keys.size()]; sign_n += 1
			if sc.has(key) and not (S.flat and Q < 1):
				var ww := minf(iw - 0.5, 2.2 * float(sc[key].aspect)); var hh := ww / float(sc[key].aspect)
				if hh > 0.5: sign_quad(f, ac - ww / 2, ac + ww / 2, y0 + 2.35 - hh / 2, y0 + 2.35 + hh / 2, 0.012, key)
			continue
		if iw < 2.6: continue
		var ww2 := minf(iw - 0.8, 2.6); var cell := pick_cell(r, "shop")
		holes.append(window_unit({"f": f, "a0": ac - ww2 / 2, "a1": ac + ww2 / 2, "y0": y0 + 1.7, "y1": y0 + 3.2, "r": 0.18, "wall": wmk, "wc": wc, "head": "soldier" if wmk.begins_with("brick") else "lintel",
			"sill": "stone", "frame": "steel", "cols": 4, "rows": 2, "lit": cell[0], "kind": cell[1], "flat": S.flat, "det": det, "steelC": rel("metalDark", "#2b2d30")}))
	var ea = entry_a(S, f) if front else null
	if ea != null:   # the unit holding lot.entry keeps its door centred on it: move the pier between units if needed
		for i in units.size():
			if ea < units[i][1] + (0.3 if i < units.size() - 1 else 99.0):
				var ew := 1.8 if units[i][1] - units[i][0] > 5 else 1.15
				var n0: float = ea - ew / 2 - 0.35; var n1: float = ea + ew / 2 + 0.35
				if n0 < units[i][0] and i > 0 and n0 - 0.6 - units[i - 1][0] > 2.5: units[i] = [n0, units[i][1]]; units[i - 1] = [units[i - 1][0], n0 - 0.6]
				if n1 > units[i][1] and i < units.size() - 1 and units[i + 1][1] - n1 - 0.6 > 2.5: units[i] = [units[i][0], n1]; units[i + 1] = [n1 + 0.6, units[i + 1][1]]
				break
	var main_u := -1
	if ea != null:
		var best := 1e9
		for i in units.size():
			var dd: float = (units[i][0] - ea) if ea < units[i][0] else ((ea - units[i][1]) if ea > units[i][1] else 0.0)
			if dd < best: best = dd; main_u = i
	for i in units.size():
		var u0: float = units[i][0]; var u1: float = units[i][1]; var iw := u1 - u0
		var entry = "none"
		if front: entry = rs.pick(["c", "l", "r"]) if iw > 4 else rs.pick(["l", "r"])
		if i == main_u:
			entry = float(ea)
			var ew2 := 1.8 if iw > 5 else 1.15
			log_entry(S, ea, clampf(ea - ew2 / 2, u0 + 0.35, u1 - 0.35 - ew2) + ew2 / 2)
		var neon = ["liquor", "open"] if shop_key == "deli" else (["espresso", "open"] if shop_key in ["cafe", "cafe2"] else (["open"] if shop_key == "market" else (["open"] if rs.chance(0.3) else null)))
		if i > 0 and front: neon = ["open"] if rs.chance(0.3) else null
		holes.append(storefront_unit({"f": f, "a0": u0, "a1": u1, "y0": y0, "h": 3.5, "wall": wmk, "wc": wc, "trimC": tc, "entry": entry, "flat": S.flat, "det": det, "neon": neon, "seedN": int(S.lot.seed) + i}))
		var key = shop_key if (i == 0 and shop_key != "") else (GENERIC_SHOPS[int(rs.next() * GENERIC_SHOPS.size())] if rs.chance(0.6 if S.flat else 0.85) else null)
		if key != null and sc.has(key): sign_board(f, (u0 + u1) / 2, y0 + 3.98, 0.6, key, iw - 0.4, 0.02, null if wmk == "stucco" else tc)
		var cafe: bool = i == 0 and shop_key in ["cafe", "cafe2"]
		if cafe or rs.chance(0.5):
			var stripe = rel("trim", "#cfc3a6") if rs.chance(0.25) else null
			awning(f, u0 + 0.05, u1 - 0.05, y0 + 3.55, S.awningC, stripe, (shop_key + "Awn") if cafe else "")
	for k in range(1, S.n):
		var fy: float = y0 + COM_G + (k - 1) * COM_U
		for i in nU:
			var c := (i + 0.5) * uw
			for sg in [-1.0, 1.0]:
				var ac: float = c + sg * uw * 0.22
				var cell := pick_cell(r, "home")
				holes.append(window_unit({"f": f, "a0": ac - 0.55, "a1": ac + 0.55, "y0": fy + 0.8, "y1": fy + 2.7, "r": 0.14, "wall": wmk, "wc": wc, "head": "lintel", "sill": "stone",
					"frame": S.upperWin, "cols": 1 if S.upperWin == "sash" else 2, "rows": 2, "lit": cell[0], "kind": cell[1], "flat": S.flat, "det": det, "trimC": tc, "steelC": rel("metalDark", "#2b2d30")}))
	wall_holes(B(wmk), f, 0, len, y0, S.top, holes, wc)
	for fa in free_at(0, len, holes, y0 + 0.2): box(B("concrete"), f, fa[0], fa[1], y0 - 0.02, y0 + 0.5, 0, 0.04, ONE, FF | FT | FL | FR)
	box(B("trim"), f, 0, len, y0 + 3.6, y0 + 4.4, 0, 0.08, tc, FF | FT | FD)
	cornice(S, f, 0, len, S.top, S.cornice, S.corniceC)

# ======================================================================== INDUSTRIAL
func industrial(S: Dictionary) -> void:
	var eave: float = S.y0 + S.H
	for s in S.sides:
		if s.role == "front" or s.role == "street": ind_facade(S, s)
		else: plain_side(S, s, {"top": eave if S.roof != "flat" else S.top, "floors": []})
	var f: Fr = S.fr; var W: float = S.W; var D: float = S.D
	if S.roof == "flat": roof_flat(S, S.roofY, ["turbine", "turbine", "skylight", "skylight", "vent", "hvac"], 5 if S.det >= 2 else (3 if S.det >= 1 else 1)); return
	var rm := B("corrugated"); var rc := mulC(S.wallC if S.wall == "corrugated" else rel("corrugated", "#8c8e8a"), 0.9)
	if S.roof == "bow":
		var seg: int = [4, 6, 8][Q]
		for i in seg:
			var t0: float = float(i) / seg; var t1: float = float(i + 1) / seg
			var a0: float = W * t0; var a1: float = W * t1
			var y_0: float = eave + S.rise * (1.0 - pow(2 * t0 - 1, 2)); var y_1: float = eave + S.rise * (1.0 - pow(2 * t1 - 1, 2))
			var nn := Vector2(-(y_1 - y_0), a1 - a0).normalized()
			q4(rm, f, [Vector3(a0, y_0, 0.25), Vector3(a1, y_1, 0.25), Vector3(a1, y_1, -D - 0.25), Vector3(a0, y_0, -D - 0.25)], Vector3(nn.x, nn.y, 0), 0, rc)
			for e in [[0.0, 1.0], [-D, -1.0]]:   # gable ends (the bow-truss arch)
				var wv := B(S.wall)
				var ids := [wv.bk.v(f.p(a0, eave, e[0]), f.dir(0, 0, e[1]), Vector2(a0, eave), S.wallC, 0), wv.bk.v(f.p(a1, eave, e[0]), f.dir(0, 0, e[1]), Vector2(a1, eave), S.wallC, 0),
					wv.bk.v(f.p(a1, y_1, e[0]), f.dir(0, 0, e[1]), Vector2(a1, y_1), S.wallC, 0), wv.bk.v(f.p(a0, y_0, e[0]), f.dir(0, 0, e[1]), Vector2(a0, y_0), S.wallC, 0)]
				wv.bk.q(ids[0], ids[1], ids[2], ids[3])
	else:
		var teeth := maxi(1, int(round(D / 6.0))); var td := D / teeth; var hh := 1.8
		for i in teeth:
			var d0 := -i * td; var d1 := -(i + 1) * td
			q4(rm, f, [Vector3(0, eave + hh, d0), Vector3(W, eave + hh, d0), Vector3(W, eave, d1), Vector3(0, eave, d1)], Vector3(0, 0.95, 0.3), 0, rc)
			glass(f.rot(0, d0), 0.3, W - 0.3, eave + 0.05, eave + hh - 0.05, -0.02, 2.0, kcell("dark", i), "windowFlat")
			for e in [0.0, W]:
				var wv2 := B(S.wall); var nx := -1.0 if e == 0.0 else 1.0
				var ti := [wv2.bk.v(f.p(e, eave, d0), f.dir(nx, 0, 0), Vector2(d0, eave), S.wallC, 0), wv2.bk.v(f.p(e, eave + hh, d0), f.dir(nx, 0, 0), Vector2(d0, eave + hh), S.wallC, 0), wv2.bk.v(f.p(e, eave, d1), f.dir(nx, 0, 0), Vector2(d1, eave), S.wallC, 0)]
				wv2.bk.t(ti[0], ti[1], ti[2])

func ind_facade(S: Dictionary, s: Dictionary) -> void:
	var f: Fr = s.f; var len: float = s.len; var front: bool = s.role == "front"; var y0: float = S.y0; var r = S.r; var det: int = S.det
	var wmk: String = S.wall; var wc: Color = S.wallC; var eave: float = y0 + S.H
	cur_y0 = y0; cur_top = 0.0
	var holes := []
	var door_h := 4.2 if S.H >= 6.6 else 3.6; var door_w := door_h
	var doors := []
	var ea = entry_a(S, f) if front else null
	if front:
		var dw = driveway_for(S.lot.id)
		if dw != null: doors.append((dw.x - f.ox) * f.tx + (dw.z - f.oz) * f.tz)
		else:
			var a: float = len * r.range(0.3, 0.6)
			if ea != null and absf(a - ea) < door_w / 2 + 1.4:
				var lo: float = ea - door_w / 2 - 1.4; var hi: float = ea + door_w / 2 + 1.4
				a = lo if (lo - 0.6 > door_w / 2 and (ea > len / 2 or hi + door_w / 2 > len - 0.6)) else hi
			doors.append(a)
	for ac in doors:
		var a0 := clampf(ac - door_w / 2, 0.6, len - 0.6 - door_w)
		holes.append(rollup_unit({"f": f, "a0": a0, "a1": a0 + door_w, "y0": y0, "h": door_h, "wall": wmk, "wc": wc, "doorC": S.doorC}))
		if not S.flat and det >= 1 and r.chance(0.6): sign_board(f, a0 + door_w / 2, y0 + door_h + 0.45, 0.4, "driveway", 1.0, 0.0)
	if front:
		var occ := []
		for h in holes: occ.append([h.a0 - 0.4, h.a1 + 0.4])
		var cands := []
		if ea != null:
			cands.append(ea - 0.5)
			var near := []
			for o in occ: near.append(o[1]); near.append(o[0] - 1.1)
			near.sort_custom(func(u, v): return absf(u + 0.5 - ea) < absf(v + 0.5 - ea))
			cands.append_array(near)
		cands.append_array([0.8, len - 2.0, len / 2])
		var pa = null
		for c in cands:
			var ok: bool = c > 0.5 and c + 1.1 < len - 0.4
			for o in occ:
				if c + 1.1 > o[0] and c < o[1]: ok = false
			if ok: pa = c; break
		if ea != null: log_entry(S, ea, (pa + 0.5) if pa != null else 1e9)
		if pa != null:
			holes.append(door_unit({"f": f, "a0": pa, "a1": pa + 1.0, "y0": y0, "h": 2.2, "r": 0.15, "wall": wmk, "wc": wc, "kind": "metal", "doorC": S.doorC, "det": det}))
			var key: String = S.name if S.name != "" else (S.rs.pick(["machine", "smog", "storage", "copies"]) if S.rs.chance(0.75) else "")
			if key != "": sign_board(f, clampf(pa + 0.5, 2.0, len - 2.0), y0 + 3.0, 0.75, key, minf(4.0, len - 1.0), 0.02)
	else:
		var nW := maxi(1, int((len - 2.4) / 4.2)); var step := (len - 2.4) / nW
		for i in nW:
			var ac := 1.2 + step * (i + 0.5)
			if i == 0:
				holes.append(door_unit({"f": f, "a0": ac - 0.5, "a1": ac + 0.5, "y0": y0, "h": 2.2, "r": 0.15, "wall": wmk, "wc": wc, "kind": "metal", "doorC": S.doorC, "det": det})); continue
			var ww := minf(2.2, step - 1.2)
			if ww < 1: continue
			var cell := pick_cell(r, "shop")
			holes.append(window_unit({"f": f, "a0": ac - ww / 2, "a1": ac + ww / 2, "y0": y0 + 1.1, "y1": y0 + 2.7, "r": 0.15, "wall": wmk, "wc": wc, "head": "steel", "sill": "metal" if wmk == "corrugated" else "stone",
				"frame": "steel", "cols": 3, "rows": 3, "lit": cell[0], "kind": cell[1], "flat": S.flat, "det": det, "steelC": S.steelC}))
	var cy0 := eave - 2.2; var cy1 := eave - 0.6
	if cy1 - cy0 > 0.8:
		var nC := maxi(1, int((len - 1.2) / 3.0))
		for i in nC:
			var ac := 0.6 + (len - 1.2) * (i + 0.5) / nC
			var ok := true
			for h in holes:
				if h.y1 > cy0 and ac + 1.1 > h.a0 and ac - 1.1 < h.a1: ok = false
			if not ok: continue
			var cell := pick_cell(r, "shop")
			holes.append(window_unit({"f": f, "a0": ac - 1.1, "a1": ac + 1.1, "y0": cy0, "y1": cy1, "r": 0.12, "wall": wmk, "wc": wc, "head": "steel", "sill": "metal", "frame": "steel",
				"cols": 4, "rows": 2, "lit": cell[0], "kind": cell[1], "flat": S.flat, "det": det, "steelC": S.steelC}))
	var wall_top: float = S.top if S.roof != "bow" else eave
	wall_holes(B(wmk), f, 0, len, y0, wall_top, holes, wc)
	if wmk == "corrugated":
		for fa in free_at(0, len, holes, y0 + 0.5): box(B("concrete"), f, fa[0], fa[1], y0 - 0.02, y0 + 1.0, 0, 0.05, ONE, FF | FT | FL | FR)
	box(B("metalPaint"), f, 0, len, wall_top - 0.12, wall_top + 0.02, 0, 0.12, rel("metalPaint", "#8a8e88"), FF | FT | FD)

# ======================================================================== far city
## The street grid continued (roads draws a second ring at 3× the near streets; a third, undrawn ring at 5× bounds
## the fill): a street wall of parcels on every property line, skipping the context lots, low backfill inside.
## Plain boxes, one window-grid shader (UV = metres along the wall / up, CUSTOM0 = building seed and height).
var _fb := {}
var fr_rng
func _far_city() -> void:
	fr_rng = rng("buildings-far")
	var PO: float = L.STREET.propertyOffset
	var XL := _ring_lines("z"); var ZL := _ring_lines("x")
	var near_x := []; var near_z := []
	for s in L.streets:
		if s.axis == "z": near_x.append(s.at)
		else: near_z.append(s.at)
	var bx0: float = near_x.min(); var bx1: float = near_x.max(); var bz0: float = near_z.min(); var bz1: float = near_z.max()
	var ctx_r := []
	for l in L.lots:
		if l.get("context", false): ctx_r.append([l.x0 - 0.3, l.x1 + 0.3, l.z0 - 0.3, l.z1 + 0.3])
	var DE := 20.0
	for i in XL.size() - 1:
		for j in ZL.size() - 1:
			var cx0: float = XL[i]; var cx1: float = XL[i + 1]; var cz0: float = ZL[j]; var cz1: float = ZL[j + 1]
			if cx0 >= bx0 and cx1 <= bx1 and cz0 >= bz0 and cz1 <= bz1: continue
			var X0 := cx0 + PO; var X1 := cx1 - PO; var Z0 := cz0 + PO; var Z1 := cz1 - PO
			if X1 - X0 < 2 * DE + 4 or Z1 - Z0 < 2 * DE + 4: continue
			for zr in [[Z0, Z0 + DE], [Z1 - DE, Z1]]:
				for run in _free_runs(ctx_r, true, X0, X1, zr[0], zr[1]):
					for pc in _split_run(run[0], run[1]):
						var dd := minf(DE, 14 + 10 * fr_rng.next()); var z0: float = Z0 if zr[0] == Z0 else Z1 - dd
						_parcel(pc[0], pc[1], z0, z0 + dd, _storeys_edge())
						if dd < DE - 1: _parcel(pc[0], pc[1], Z0 + dd if zr[0] == Z0 else Z1 - DE, Z0 + DE if zr[0] == Z0 else Z1 - dd, _storeys_back())
			for xr in [[X0, X0 + DE], [X1 - DE, X1]]:
				for run in _free_runs(ctx_r, false, Z0 + DE, Z1 - DE, xr[0], xr[1]):
					for pc in _split_run(run[0], run[1]):
						var dd2 := minf(DE, 14 + 10 * fr_rng.next()); var x0: float = X0 if xr[0] == X0 else X1 - dd2
						_parcel(x0, x0 + dd2, pc[0], pc[1], _storeys_edge())
			var ix0 := X0 + DE + 1; var ix1 := X1 - DE - 1; var iz0 := Z0 + DE + 1; var iz1 := Z1 - DE - 1
			var nI := maxi(1, int(round((ix1 - ix0) / 36))); var nJ := maxi(1, int(round((iz1 - iz0) / 36)))
			for a in nI:
				for b in nJ:
					var x0b := ix0 + (ix1 - ix0) * a / nI; var x1b := ix0 + (ix1 - ix0) * (a + 1) / nI
					var z0b := iz0 + (iz1 - iz0) * b / nJ; var z1b := iz0 + (iz1 - iz0) * (b + 1) / nJ
					if _hits(ctx_r, x0b, x1b, z0b, z1b) or fr_rng.chance(0.12): continue
					_parcel(x0b + 1, x1b - 1, z0b + 1, z1b - 1, _storeys_back())
	# Forward+ medium/high: opaque with a per-frame interleaved-gradient dither that TAA resolves. Compatibility and low
	# (no TAA, a dither shows as dots): an alpha variant whose depth prepass keeps the boxes sorting among themselves
	# while the far band blends into the fog and sky behind it.
	var dither: bool = Q > 0 and RenderingServer.get_current_rendering_method() != "gl_compatibility"
	far_mat = ShaderMaterial.new(); far_mat.shader = Shader.new()
	far_mat.shader.code = FAR_SHADER if dither else FAR_SHADER.replace("shader_type spatial;", "shader_type spatial;\nrender_mode depth_prepass_alpha;").replace("//ALPHA_FADE ", "")
	far_mat.set_shader_parameter("dither_fade", dither)

func _ring_lines(axis: String) -> Array:
	var out := {}
	for s in L.streets:
		if s.axis == axis:
			for k in [1.0, 3.0, 5.0]: out[s.at * k] = true
	var a := out.keys(); a.sort(); return a

func _hits(rects: Array, x0: float, x1: float, z0: float, z1: float) -> bool:
	for r in rects:
		if x0 < r[1] and x1 > r[0] and z0 < r[3] and z1 > r[2]: return true
	return false

func _free_runs(rects: Array, along_x: bool, a0: float, a1: float, c0: float, c1: float) -> Array:
	var occ := []
	for r in rects:
		if along_x and r[2] < c1 and r[3] > c0: occ.append([r[0], r[1]])
		elif not along_x and r[0] < c1 and r[1] > c0: occ.append([r[2], r[3]])
	occ.sort_custom(func(u, v): return u[0] < v[0])
	var out := []; var a := a0
	for o in occ:
		if o[1] <= a: continue
		if o[0] > a: out.append([a, minf(o[0], a1)])
		a = maxf(a, o[1])
		if a >= a1: break
	if a < a1: out.append([a, a1])
	return out.filter(func(u): return u[1] - u[0] > 4)

func _split_run(a0: float, a1: float) -> Array:
	var out := []; var a := a0
	while a1 - a > 0.01:
		var w: float = 8 + 22 * fr_rng.next() * fr_rng.next()
		if a1 - (a + w) < 8: w = a1 - a
		out.append([a, a + w]); a += w
	return out

func _storeys_edge() -> int:
	var t: float = fr_rng.next()
	if t < 0.05: return 1
	if t < 0.28: return 2
	if t < 0.58: return 3
	if t < 0.78: return 4
	if t < 0.9: return 5
	if t < 0.95: return 6
	return 7 + int(fr_rng.next() * 6)
func _storeys_back() -> int:
	var t: float = fr_rng.next()
	return 1 if t < 0.3 else (2 if t < 0.7 else (3 if t < 0.9 else 4))

const FAR_PAL := ["#8e4a36", "#7a3b2e", "#9c5a42", "#a8644a", "#d6cbb2", "#c9b994", "#bfb4a0", "#a39d92", "#b8b2a6", "#c4a27a", "#ddd5c4", "#8f8a80", "#6f6a62"]
func _parcel(x0: float, x1: float, z0: float, z1: float, n: int) -> void:
	var top := 0.15 + 4.4 + (n - 1) * 3.6 + 0.8
	var c := mulC(lin(FAR_PAL[int(fr_rng.next() * FAR_PAL.size())]), 0.9 + 0.2 * fr_rng.next())
	var seed: float = fr_rng.next()
	_far_box(x0, x1, z0, z1, -0.3, top, c, seed)
	var w := x1 - x0; var d := z1 - z0
	if n >= 3 and fr_rng.chance(0.3) and w > 8 and d > 8:
		var pw := minf(6, w * 0.3); var pd := minf(5, d * 0.3); var px: float = x0 + (w - pw) * fr_rng.next(); var pz: float = z0 + (d - pd) * fr_rng.next()
		_far_box(px, px + pw, pz, pz + pd, top - 0.8, top + 2.6, mulC(c, 0.85), seed)
	elif n >= 5 and fr_rng.chance(0.25): _far_box(x0 + 2, x1 - 2, z0 + 2, z1 - 2, top - 0.8, top + 3.6, c, seed)

func _far_box(x0: float, x1: float, z0: float, z1: float, yb: float, yt: float, c: Color, seed: float) -> void:
	var cx := (x0 + x1) / 2; var cz := (z0 + z1) / 2
	var k := ("S" if cz > 0 else "N") if Q == 0 else ("E" if cx > 0 else "W") + ("S" if cz > 0 else "N")
	if not _fb.has(k): _fb[k] = {"P": PackedVector3Array(), "N": PackedVector3Array(), "U": PackedVector2Array(), "C": PackedColorArray(), "F": PackedFloat32Array(), "I": PackedInt32Array()}
	var b: Dictionary = _fb[k]; var h := yt - yb
	var walls := [[Vector2(x0, z1), Vector2(x1, z1), Vector3(0, 0, 1)], [Vector2(x1, z0), Vector2(x0, z0), Vector3(0, 0, -1)], [Vector2(x1, z1), Vector2(x1, z0), Vector3(1, 0, 0)], [Vector2(x0, z0), Vector2(x0, z1), Vector3(-1, 0, 0)]]
	for wl in walls:
		var pa: Vector2 = wl[0]; var pb: Vector2 = wl[1]; var nn: Vector3 = wl[2]; var w := pa.distance_to(pb)
		var base: int = b.P.size()
		for v in [[pa, yb, 0.0, 0.0], [pb, yb, w, 0.0], [pb, yt, w, h], [pa, yt, 0.0, h]]:
			b.P.push_back(Vector3(v[0].x, v[1], v[0].y)); b.N.push_back(nn); b.U.push_back(Vector2(v[2], v[3])); b.C.push_back(Color(c.r * 0.25, c.g * 0.25, c.b * 0.25)); b.F.append_array([seed, h, 0.0, 0.0])
		# front faces clockwise seen from outside
		b.I.append_array([base, base + 2, base + 1, base, base + 3, base + 2])
	var rb: int = b.P.size()
	for v in [Vector3(x0, yt, z0), Vector3(x1, yt, z0), Vector3(x1, yt, z1), Vector3(x0, yt, z1)]:
		b.P.push_back(v); b.N.push_back(Vector3.UP); b.U.push_back(Vector2(-1, -1)); b.C.push_back(Color(c.r * 0.25, c.g * 0.25, c.b * 0.25)); b.F.append_array([seed, h, 0.0, 0.0])
	b.I.append_array([rb, rb + 1, rb + 2, rb, rb + 2, rb + 3])

# ======================================================================== meshes
const CAST := {"brickRed": 1, "brickOxblood": 1, "brickPainted": 1, "woodSiding": 1, "stucco": 1, "corrugated": 1}
func _emit_meshes() -> void:
	for key in buckets:
		var bk: Bk = buckets[key]
		if bk.I.is_empty(): continue
		var arr := []; arr.resize(Mesh.ARRAY_MAX)
		arr[Mesh.ARRAY_VERTEX] = bk.P; arr[Mesh.ARRAY_NORMAL] = bk.N; arr[Mesh.ARRAY_TEX_UV] = bk.U; arr[Mesh.ARRAY_COLOR] = bk.C; arr[Mesh.ARRAY_INDEX] = bk.I
		if bk.mk in ["window", "windowFlat", "storefront", "signs"]: arr[Mesh.ARRAY_TEX_UV2] = bk.U2
		var mesh := ArrayMesh.new()
		mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arr)
		var mat: Material = mats.get(bk.mk, mats["trim"])
		mesh.surface_set_material(0, mat)
		var mi := MeshInstance3D.new(); mi.mesh = mesh; mi.name = key.replace("|", "_")
		var cast: bool = CAST.has(bk.mk) or (Q == 2 and DETAIL and bk.mk == "trim" and bk.chunk[0] == "q")
		mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_ON if cast else GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
		mi.set_meta("tris", bk.I.size() / 3)
		stat_verts += bk.P.size(); stat_idx += bk.I.size()
		add_child(mi)
	buckets.clear(); views.clear()
	for k in _fb:
		var b: Dictionary = _fb[k]
		var arr2 := []; arr2.resize(Mesh.ARRAY_MAX)
		arr2[Mesh.ARRAY_VERTEX] = b.P; arr2[Mesh.ARRAY_NORMAL] = b.N; arr2[Mesh.ARRAY_TEX_UV] = b.U; arr2[Mesh.ARRAY_COLOR] = b.C; arr2[Mesh.ARRAY_CUSTOM0] = b.F; arr2[Mesh.ARRAY_INDEX] = b.I
		var m2 := ArrayMesh.new()
		m2.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arr2, [], {}, Mesh.ARRAY_CUSTOM_RGBA_FLOAT << Mesh.ARRAY_FORMAT_CUSTOM0_SHIFT)
		m2.surface_set_material(0, far_mat)
		var mi2 := MeshInstance3D.new(); mi2.mesh = m2; mi2.name = "far_" + k
		mi2.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
		mi2.set_meta("tris", b.I.size() / 3)
		stat_verts += b.P.size(); stat_idx += b.I.size()
		add_child(mi2)
	_fb.clear()

# ======================================================================== clock staging (windows, shops, signs)
func _lerp(a: float, b: float, t: float) -> float: return a + (b - a) * clampf(t, 0.0, 1.0)
func glow_at(m: float) -> float:
	var h := fposmod(m / 60.0, 24.0)
	if h < 6 or h >= 18.5: return 1.0
	if h < 8: return _lerp(1, 0.3, (h - 6) / 2)
	if h < 16: return 0.3
	return _lerp(0.3, 1, (h - 16) / 2.5)
func level_at(m: float) -> float:
	var h := fposmod(m / 60.0, 24.0)
	if h < 6: return _lerp(0.32, 0.14, h / 6)
	if h < 8: return _lerp(0.14, 0.3, (h - 6) / 2)
	if h < 16: return 0.3
	if h < 19: return _lerp(0.3, 0.96, (h - 16) / 3)
	if h < 22: return 0.96
	return _lerp(0.96, 0.32, (h - 22) / 2)
func shop_at(m: float) -> float:
	var h := fposmod(m / 60.0, 24.0)
	if h < 6: return 1.0
	if h < 9: return _lerp(1, 0, (h - 6) / 3)
	if h < 17: return 0.0
	if h < 22: return _lerp(0, 1, (h - 17) / 5)
	return 1.0

var _last_min := -1.0
func update(state, _dt: float, _camera) -> void:
	if not auto_windows or state == null: return
	var m: float = state.time.minutes
	if absf(m - _last_min) < 0.5: return
	_last_min = m
	var lv := level_at(m); var gk := glow_at(m); var sl := shop_at(m)
	for wm in [win_mat, win_flat]:
		wm.set_shader_parameter("window_level", lv); wm.set_shader_parameter("glow_k", gk); wm.set_shader_parameter("shop_level", sl)
	shop_mat.set_shader_parameter("glow_k", gk); shop_mat.set_shader_parameter("shop_level", sl)
	sign_mat.set_shader_parameter("night", clampf((gk - 0.3) / 0.7, 0.0, 1.0))
	if far_mat:
		far_mat.set_shader_parameter("window_level", lv); far_mat.set_shader_parameter("glow_k", gk)

## Until view/finishing.gd exists the scene has no light; a plain sun and sky so buildings can be judged at all.
## Removed automatically once finishing.gd is present (it owns lighting).
func _stand_in_light() -> void:
	var sun := DirectionalLight3D.new(); sun.name = "StandInSun"
	sun.rotation_degrees = Vector3(-28, -140, 0); sun.light_energy = 1.1; sun.shadow_enabled = true
	sun.light_color = Color(1.0, 0.93, 0.82)
	add_child(sun)
	var env := Environment.new()
	var sky := Sky.new(); var psm := ProceduralSkyMaterial.new()
	psm.sky_top_color = Color(0.42, 0.55, 0.72); psm.sky_horizon_color = Color(0.8, 0.78, 0.74); psm.ground_horizon_color = Color(0.6, 0.58, 0.55)
	sky.sky_material = psm; env.sky = sky; env.background_mode = Environment.BG_SKY
	env.ambient_light_source = Environment.AMBIENT_SOURCE_SKY; env.ambient_light_energy = 0.7
	env.tonemap_mode = Environment.TONE_MAPPER_FILMIC
	env.fog_enabled = true; env.fog_density = 0.0018; env.fog_light_color = Color(0.78, 0.76, 0.72)
	var we := WorldEnvironment.new(); we.name = "StandInEnv"; we.environment = env
	add_child(we)
	if not ResourceLoader.exists("res://view/roads.gd"):
		var g := MeshInstance3D.new(); var pm := PlaneMesh.new(); pm.size = Vector2(1400, 1400); g.mesh = pm
		var gm := StandardMaterial3D.new(); gm.albedo_color = Color(0.36, 0.35, 0.33); gm.roughness = 0.95; g.material_override = gm
		g.name = "StandInGround"; add_child(g)

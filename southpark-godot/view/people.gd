## PEOPLE builder owns this file: the crowd and the player's body. Port of ../southpark/src/view/people.mjs.
##
## ROUTE: coded rigged humans. Bodies are lofted per bone from elliptical rings (real proportions, 1.775 m base,
## scaled per person 1.55-1.95), 15 bones with 2-bone weights at the joints, period clothing as optional pieces
## toggled per instance (puffer, long coat, messenger bag, cap, beanie, long hair, sneakers). Every clip (walk, run,
## idle, wait, strap, sit) is solved by forward kinematics here and baked into a 45 x 216 RGBA float texture (one
## texel = one row of a bone's [R | t]). A spatial shader skins each vertex from that texture and blends two frames.
##
## INSTANCE DATA (MultiMesh, 3D transform + custom data, buffer stride 16). The transform does NOT hold a transform:
## the shader uses skip_vertex_transform and reads MODEL_MATRIX columns as plain data, so every value is a full
## float32 in Forward+ and in Compatibility (whose instance colour / custom data may be half floats):
##   origin = position, col0 = (heading, scale, girth), col1 = (clip, phase, fade), col2 = (opts bits, cap colour, 0)
##   CUSTOM = palette indices (top, bottoms, skin, hair): small integers, exact even as half floats.
## The MultiMeshes get a large custom AABB, so the engine never reads these "transforms" for culling.
##
## DRAWS: near / mid / far bodies (3) + contact blobs (1) + a shadow-only proxy (cast_shadow SHADOWS_ONLY, drawn in
## the shadow pass only). Main bodies never cast. Faces: eye and brow marks per fragment, faded out over 4.5-7.5 m.
extends Node3D

const RngLib = preload("res://sim/rng.gd")

# ---------------------------------------------------------------- skeleton (rest pose, metres, facing +Z, left = +X)
const J := [
	Vector3(0, 0.98, 0), Vector3(0, 1.12, -0.005), Vector3(0, 1.50, -0.01),
	Vector3(0.185, 1.435, -0.01), Vector3(0.205, 1.15, -0.02), Vector3(0.215, 0.905, 0.0),
	Vector3(-0.185, 1.435, -0.01), Vector3(-0.205, 1.15, -0.02), Vector3(-0.215, 0.905, 0.0),
	Vector3(0.09, 0.92, 0), Vector3(0.095, 0.50, 0.012), Vector3(0.10, 0.085, -0.01),
	Vector3(-0.09, 0.92, 0), Vector3(-0.095, 0.50, 0.012), Vector3(-0.10, 0.085, -0.01),
]
const PARENT := [-1, 0, 1, 1, 3, 4, 1, 6, 7, 0, 9, 10, 0, 12, 13]
const NB := 15
const BASE_H := 1.775
const RG := {"skin": 0, "top": 1, "bottom": 2, "shoe": 3, "hair": 4, "bag": 5, "cap": 6, "eye": 7}
const OPT := {"puffer": 1, "coat": 2, "bag": 3, "cap": 4, "beanie": 5, "longHair": 6, "shortHair": 7, "sneaker": 8, "jeans": 9}
static func BIT(k: String) -> int: return 1 << (OPT[k] - 1)
## clips in bake order: [name, frames]; rows follow on from each other (walk 0, run 32, idle 56, wait 104, strap 152, sit 200)
const CLIPS := [["walk", 32], ["run", 24], ["idle", 48], ["wait", 48], ["strap", 48], ["sit", 16]]
enum { C_WALK, C_RUN, C_IDLE, C_WAIT, C_STRAP, C_SIT }
const D := PI / 180.0

# ---------------------------------------------------------------- 3x3 row-major helpers (as the JS)
static func mul3(a: PackedFloat64Array, b: PackedFloat64Array) -> PackedFloat64Array:
	var r := PackedFloat64Array(); r.resize(9)
	for i in 3:
		for j in 3: r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j]
	return r
static func rxm(a: float) -> PackedFloat64Array: var c := cos(a); var s := sin(a); return PackedFloat64Array([1, 0, 0, 0, c, -s, 0, s, c])
static func rym(a: float) -> PackedFloat64Array: var c := cos(a); var s := sin(a); return PackedFloat64Array([c, 0, s, 0, 1, 0, -s, 0, c])
static func rzm(a: float) -> PackedFloat64Array: var c := cos(a); var s := sin(a); return PackedFloat64Array([c, -s, 0, s, c, 0, 0, 0, 1])
static func mv(m: PackedFloat64Array, v: Vector3) -> Vector3:
	return Vector3(m[0] * v.x + m[1] * v.y + m[2] * v.z, m[3] * v.x + m[4] * v.y + m[5] * v.z, m[6] * v.x + m[7] * v.y + m[8] * v.z)
## local rotation from (pitch x, yaw y, roll z) in degrees; order R = Ry * Rz * Rx
static func rot(p: Vector3) -> PackedFloat64Array: return mul3(rym(p.y * D), mul3(rzm(p.z * D), rxm(p.x * D)))
static func wrapA(a: float) -> float: return fmod(fmod(a, TAU) + TAU, TAU)
static func keyed(th: float, keys: Array) -> float:   # periodic cosine-interpolated keys [[angle, value], ...]
	th = wrapA(th)
	for i in keys.size():
		var a0: float = keys[i][0]; var v0: float = keys[i][1]
		var a1: float = keys[(i + 1) % keys.size()][0]; var v1: float = keys[(i + 1) % keys.size()][1]
		if i + 1 >= keys.size(): a1 += TAU
		var t := th if th >= a0 else th + TAU
		if t >= a0 and t <= a1:
			var u := (1 - cos(PI * (t - a0) / (a1 - a0))) / 2
			return v0 + (v1 - v0) * u
	return keys[0][1]

# ---------------------------------------------------------------- poses per clip (local rotations, degrees)
static func blank() -> Array:
	var P: Array = []
	P.resize(NB); P.fill(Vector3.ZERO)
	return P

static func poseWalk(th: float, run: bool) -> Dictionary:
	var P := blank()
	var s := sin(th)
	for leg in [[th, 9, 10, 11], [th + PI, 12, 13, 14]]:
		var t: float = leg[0]
		var hip := 36 * sin(t) + 6 if run else 21 * sin(t)
		var k: float
		if run: k = 14 + 92 * pow(maxf(0.0, cos(t + 0.55)), 1.3) + 18 * exp(-pow(wrapA(t) - 2.5, 2) / 0.25)
		else: k = 5 + 52 * pow(maxf(0.0, cos(t + 0.3)), 1.6) + 9 * exp(-pow(wrapA(t) - 2.1, 2) / 0.3)
		var fw := keyed(t, [[0, -10], [1.57, -8], [2.6, 0], [3.9, 10], [4.71, 30]]) if run else keyed(t, [[0, -6], [1.57, -12], [2.4, 0], [3.9, 2], [4.71, 24]])
		P[leg[1]] = Vector3(-hip, 0, 0); P[leg[2]] = Vector3(k, 0, 0); P[leg[3]] = Vector3(hip - k + fw, 0, 0)   # foot world pitch = fw
	var arm := 34.0 if run else 15.0
	var fL := -arm * s; var fR := arm * s
	P[3] = Vector3(-fL, 0, 4); P[4] = Vector3(-((82 + 8 * maxf(0.0, fL / arm)) if run else (14 + 14 * maxf(0.0, fL / arm))), 0, 0)
	P[6] = Vector3(-fR, 0, -4); P[7] = Vector3(-((82 + 8 * maxf(0.0, fR / arm)) if run else (14 + 14 * maxf(0.0, fR / arm))), 0, 0)
	P[0] = Vector3(6.0 if run else 2.0, -(7.0 if run else 5.0) * s, 0)
	P[1] = Vector3(7.0 if run else 3.0, (10.0 if run else 7.0) * s, 0)
	P[2] = Vector3(-8.0 if run else -4.0, -3 * s, 0)
	P[5] = Vector3(-6, 0, 0); P[8] = Vector3(-6, 0, 0)
	return {"P": P, "sway": (0.006 if run else 0.012) * sin(th), "lift": 0.035 * maxf(0.0, -cos(2 * th)) if run else 0.0, "sit": false}

static func poseIdle(th: float, kind: String) -> Dictionary:
	var P := blank()
	var b := sin(th); var w := sin(th * 0.5)
	P[0] = Vector3(0, 2 * w, 1.5 * w); P[1] = Vector3(1.2 * b + 1, 0, -1.5 * w); P[2] = Vector3(-2, 8 * sin(th * 0.5 + 1), 0)
	P[9] = Vector3(0, 0, -1.5 * w - 1); P[12] = Vector3(4, 0, -1.5 * w + 1); P[13] = Vector3(8, 0, 0); P[14] = Vector3(-8, 0, 0); P[10] = Vector3(2, 0, 0); P[11] = Vector3(-2, 0, 0)
	if kind == "strap":   # left hand on the bag strap at the chest, right arm relaxed, weight on one leg
		P[3] = Vector3(-28, 30, -8); P[4] = Vector3(-105, 25, 0); P[5] = Vector3(-10, 0, 0)
		P[6] = Vector3(2, 0, -5); P[7] = Vector3(-16 - 4 * b, 0, 0); P[8] = Vector3(-8, 0, 0)
		P[2] = Vector3(-3, -14 * sin(th * 0.5 + 0.6), 0)
	elif kind == "wait":  # hands in jacket pockets, looking up the street
		P[3] = Vector3(8, 0, 9); P[4] = Vector3(-28, 0, 0); P[6] = Vector3(8, 0, -9); P[7] = Vector3(-28, 0, 0); P[5] = Vector3(10, 0, -15); P[8] = Vector3(10, 0, 15)
		P[2] = Vector3(-1, 18 * sin(th * 0.5), 0)
	else:                 # talking: right forearm gestures once a cycle, kept below the chest
		var g := pow(maxf(0.0, sin(th)), 4)
		P[3] = Vector3(-3, 0, 4); P[4] = Vector3(-15, 0, 0); P[5] = Vector3(-8, 0, 0); P[6] = Vector3(-10 - 8 * g, 0, -6); P[7] = Vector3(-25 - 30 * g, -10 * g, 0); P[8] = Vector3(-5, 0, 0)
	return {"P": P, "sway": 0.012 * w, "lift": 0.0, "sit": false}

static func poseSit(th: float) -> Dictionary:
	var P := blank()
	var b := sin(th)
	P[0] = Vector3(-8, 0, 0); P[1] = Vector3(-2 + 1 * b, 0, 0); P[2] = Vector3(6, 10 * sin(th * 0.5), 0)
	P[9] = Vector3(-80, 0, 5); P[10] = Vector3(76, 0, 0); P[11] = Vector3(12, 0, 0); P[12] = Vector3(-80, 0, -5); P[13] = Vector3(76, 0, 0); P[14] = Vector3(12, 0, 0)
	P[3] = Vector3(-12, 0, 9); P[4] = Vector3(-38, 0, 0); P[6] = Vector3(-12, 0, -9); P[7] = Vector3(-38, 0, 0); P[5] = Vector3(25, 0, 0); P[8] = Vector3(25, 0, 0)
	return {"P": P, "sway": 0.0, "lift": 0.0, "sit": true}

## FK -> per-bone skin rows [R | t] (3 RGBA texels per bone), v' = R v + t
static func solve(pose: Dictionary, out: PackedFloat32Array, at: int) -> void:
	var P: Array = pose.P
	var Rm: Array = []; Rm.resize(NB)
	var W: Array = []; W.resize(NB)
	for b in NB:
		var l := rot(P[b])
		if PARENT[b] < 0: Rm[b] = l; W[b] = J[b]; continue
		var p: int = PARENT[b]
		Rm[b] = mul3(Rm[p], l)
		W[b] = W[p] + mv(Rm[p], J[b] - J[p])
	# grounding: drop / raise the pelvis so the lower ankle sits at its rest height (no floating, no sinking)
	var dy: float = (0.555 - J[9].y) if pose.sit else (J[11].y - minf(W[11].y, W[14].y) + pose.lift)
	var dz := 0.02 if pose.sit else 0.0   # sitting: hips over the seat, knees forward
	for b in NB: W[b] += Vector3(pose.sway, dy, dz)
	for b in NB:
		var r: PackedFloat64Array = Rm[b]; var t := mv(r, J[b])
		var wb: Vector3 = W[b]
		for k in 3:
			var o := at + (b * 3 + k) * 4
			out[o] = r[k * 3]; out[o + 1] = r[k * 3 + 1]; out[o + 2] = r[k * 3 + 2]; out[o + 3] = wb[k] - t[k]

static func bakeClips() -> Image:
	var rows := 0
	for c in CLIPS: rows += c[1]
	var data := PackedFloat32Array(); data.resize(NB * 3 * 4 * rows)
	var row := 0
	for c in CLIPS:
		var name: String = c[0]; var n: int = c[1]
		for f in n:
			var th := float(f) / n * TAU
			var pose: Dictionary
			if name == "walk": pose = poseWalk(th, false)
			elif name == "run": pose = poseWalk(th, true)
			elif name == "sit": pose = poseSit(th)
			else: pose = poseIdle(th, name)
			solve(pose, data, row * NB * 12); row += 1
	return Image.create_from_data(NB * 3, rows, false, Image.FORMAT_RGBAF, data.to_byte_array())

# ---------------------------------------------------------------- body geometry (lofted rings per piece)
class Body:
	var lod: int
	var pos := PackedVector3Array()
	var skin := PackedFloat32Array()
	var idx := PackedInt32Array()
	func _init(l: int) -> void: lod = l
	func radial(n: int) -> int: return maxi(4, roundi(n * [1.0, 0.55, 0.4, 0.3][lod]))
	func thin(rings: Array) -> Array:
		if lod < 1 or rings.size() <= 4: return rings
		var out: Array = []
		for i in rings.size():
			if i == 0 or i == rings.size() - 1 or i % 2 == 1 or rings[i].get("keep", 0): out.append(rings[i])
		return out
	static func code(region: int, opt: int = 0) -> float: return region + 16 * opt
	## ring: {y, rx, f (front depth), k (back depth), cx, cz, tilt, b: [b0, b1, w0]} (horizontal ellipse, rest pose)
	func tube(ringsIn: Array, n: int, region: int, opt: int = 0, mirror: int = 1) -> void:
		if lod == 3 and opt and opt != OPT.shortHair and opt != OPT.coat: return   # shadow proxy: body silhouette only
		if lod == 2 and opt == OPT.puffer: return   # far body: the top colour carries the jacket
		var rings := thin(ringsIn); n = radial(n)
		var base := pos.size()
		for r in rings:
			var cx: float = r.get("cx", 0.0); var cz: float = r.get("cz", 0.0); var tilt: float = r.get("tilt", 0.0)
			for i in n:
				var a := float(i) / n * TAU; var ca := cos(a); var sa := sin(a)
				var x: float = cx + r.rx * ca
				var zf: float = r.get("f", r.rx) if sa > 0 else r.get("k", r.rx)
				var z := cz + zf * sa; var y: float = r.y + tilt * (z - cz)
				var b: Array
				if r.has("wy"):   # long coat: each side follows its thigh partly
					var kk := maxf(0.0, (1.0 - r.wy) / 0.52) * 0.6 * absf(ca)
					b = [0, 9, 1 - kk] if ca > 0 else [0, 12, 1 - kk]
				else: b = r.b
				pos.append(Vector3(x * mirror, y, z))
				skin.append(b[0]); skin.append(b[1] if b.size() > 1 else b[0]); skin.append(b[2] if b.size() > 2 else 1.0); skin.append(code(region, opt))
		for j in rings.size() - 1:
			for i in n:
				var a := base + j * n + i; var b2 := base + j * n + (i + 1) % n; var c := a + n; var d := b2 + n
				if mirror > 0: idx.append_array([a, c, b2, b2, c, d])
				else: idx.append_array([a, b2, c, b2, d, c])
	## loft along +Z (feet): ring {z, rx, ry, cx, cy, flat}
	func along(ringsIn: Array, n: int, region: int, opt: int, mirror: int, b: int) -> void:
		var rings := thin(ringsIn); n = radial(n)
		var base := pos.size()
		for r in rings:
			for i in n:
				var a := float(i) / n * TAU
				var fl: float = r.get("flat", 1.0) if sin(a) < 0 else 1.0
				pos.append(Vector3((r.get("cx", 0.0) + r.rx * cos(a)) * mirror, r.cy + r.ry * sin(a) * fl, r.z))
				skin.append(b); skin.append(b); skin.append(1.0); skin.append(code(region, opt))
		for j in rings.size() - 1:
			for i in n:
				var a := base + j * n + i; var b2 := base + j * n + (i + 1) % n; var c := a + n; var d := b2 + n
				if mirror > 0: idx.append_array([a, b2, c, b2, d, c])
				else: idx.append_array([a, c, b2, b2, c, d])

static func B(b0: int, b1: int = -1, w: float = 1.0) -> Array: return [b0, b0 if b1 < 0 else b1, w]
static func R_(y: float, rx: float, f, k, b: Array, extra: Dictionary = {}) -> Dictionary:
	var r := {"y": y, "rx": rx, "b": b}
	if f != null: r.f = f
	if k != null: r.k = k
	r.merge(extra, true)
	return r

static func buildBody(lod: int) -> Body:
	var g := Body.new(lod)
	# torso (top): hem over the waistband, chest, shoulders sloping into the neck
	var torso := [
		R_(0.86, 0.002, 0.002, 0.002, B(0), {"keep": 1}), R_(0.87, 0.168, 0.108, 0.118, B(0)), R_(0.95, 0.165, 0.104, 0.114, B(0)),
		R_(1.04, 0.153, 0.098, 0.104, B(0, 1, 0.6)), R_(1.12, 0.155, 0.104, 0.100, B(1, 0, 0.75)), R_(1.22, 0.168, 0.118, 0.104, B(1)),
		R_(1.32, 0.180, 0.118, 0.106, B(1)), R_(1.39, 0.184, 0.108, 0.102, B(1)), R_(1.435, 0.172, 0.094, 0.094, B(1)),
		R_(1.468, 0.135, 0.082, 0.084, B(1)), R_(1.495, 0.095, 0.07, 0.074, B(1)), R_(1.515, 0.07, 0.062, 0.066, B(1, 2, 0.8), {"cz": -0.008, "keep": 1}),
	]
	g.tube(torso, 14, RG.top)
	# waist and seat (bottoms) under the hem
	g.tube([R_(0.77, 0.002, null, null, B(0), {"keep": 1}), R_(0.79, 0.12, 0.07, 0.09, B(0)), R_(0.86, 0.158, 0.1, 0.118, B(0)), R_(0.97, 0.152, 0.096, 0.108, B(0))], 12, RG.bottom)
	# legs (bottoms) + shoes
	for m in [1, -1]:
		var T: int = 9 if m > 0 else 12; var S2 := T + 1; var F := T + 2
		var L := func(y, rr, f, k, cx, b, cz = 0.0): return {"y": y, "rx": rr, "f": f, "k": k, "cx": cx, "cz": cz, "b": b}
		g.tube([
			L.call(0.98, 0.075, 0.085, 0.09, 0.085, B(0, T, 0.5)), L.call(0.90, 0.088, 0.092, 0.098, 0.09, B(T, 0, 0.75)), L.call(0.80, 0.083, 0.086, 0.092, 0.092, B(T)),
			L.call(0.68, 0.072, 0.075, 0.076, 0.094, B(T)), L.call(0.57, 0.061, 0.064, 0.061, 0.095, B(T, S2, 0.75), 0.006), L.call(0.50, 0.057, 0.06, 0.057, 0.095, B(S2, T, 0.5), 0.01),
			L.call(0.43, 0.055, 0.058, 0.055, 0.095, B(S2, T, 0.8), 0.01), L.call(0.33, 0.056, 0.05, 0.064, 0.096, B(S2), 0.008), L.call(0.22, 0.047, 0.046, 0.05, 0.098, B(S2), 0.0),
			L.call(0.11, 0.05, 0.052, 0.052, 0.1, B(S2, F, 0.85), -0.005), L.call(0.07, 0.051, 0.053, 0.053, 0.1, B(S2, F, 0.7), -0.005),
		], 12, RG.bottom, 0, m)
		var shoe := [
			{"z": -0.075, "rx": 0.012, "ry": 0.012, "cx": 0.1, "cy": 0.05}, {"z": -0.065, "rx": 0.04, "ry": 0.045, "cx": 0.1, "cy": 0.055, "flat": 0.95},
			{"z": -0.03, "rx": 0.048, "ry": 0.06, "cx": 0.1, "cy": 0.06, "flat": 1}, {"z": 0.04, "rx": 0.051, "ry": 0.05, "cx": 0.102, "cy": 0.05, "flat": 1},
			{"z": 0.12, "rx": 0.05, "ry": 0.038, "cx": 0.105, "cy": 0.04, "flat": 1}, {"z": 0.185, "rx": 0.042, "ry": 0.03, "cx": 0.107, "cy": 0.032, "flat": 1},
			{"z": 0.212, "rx": 0.026, "ry": 0.02, "cx": 0.107, "cy": 0.028, "flat": 1}, {"z": 0.222, "rx": 0.004, "ry": 0.004, "cx": 0.107, "cy": 0.028, "keep": 1},
		]
		g.along(shoe, 10, RG.shoe, 0, m, F)
	# arms (top: long sleeves in January) + hands (skin)
	for m in [1, -1]:
		var U: int = 3 if m > 0 else 6; var Fo := U + 1; var Hh := U + 2
		var A := func(y, rr, f, cx, b, cz = -0.01): return {"y": y, "rx": rr, "f": f, "k": f, "cx": cx, "cz": cz, "b": b}
		g.tube([
			A.call(1.462, 0.012, 0.012, 0.17, B(1, U, 0.5)), A.call(1.45, 0.05, 0.05, 0.176, B(U, 1, 0.5)), A.call(1.42, 0.057, 0.055, 0.19, B(U, 1, 0.8)), A.call(1.37, 0.054, 0.052, 0.197, B(U)),
			A.call(1.26, 0.047, 0.046, 0.202, B(U)), A.call(1.18, 0.043, 0.043, 0.205, B(U, Fo, 0.7), -0.018), A.call(1.13, 0.041, 0.042, 0.206, B(Fo, U, 0.6), -0.02),
			A.call(1.04, 0.040, 0.040, 0.209, B(Fo), -0.014), A.call(0.95, 0.036, 0.034, 0.213, B(Fo), -0.006), A.call(0.915, 0.037, 0.035, 0.214, B(Fo, Hh, 0.8), -0.002),
		], 10, RG.top, 0, m)
		g.tube([
			{"y": 0.93, "rx": 0.024, "f": 0.024, "k": 0.024, "cx": 0.214, "b": B(Hh, Fo, 0.6)}, {"y": 0.88, "rx": 0.025, "f": 0.042, "k": 0.036, "cx": 0.216, "cz": 0.004, "b": B(Hh)},
			{"y": 0.83, "rx": 0.024, "f": 0.044, "k": 0.038, "cx": 0.218, "cz": 0.006, "b": B(Hh)}, {"y": 0.79, "rx": 0.023, "f": 0.04, "k": 0.03, "cx": 0.219, "cz": 0.012, "b": B(Hh)},
			{"y": 0.75, "rx": 0.016, "f": 0.03, "k": 0.022, "cx": 0.218, "cz": 0.024, "b": B(Hh)}, {"y": 0.728, "rx": 0.004, "f": 0.006, "k": 0.004, "cx": 0.217, "cz": 0.032, "b": B(Hh), "keep": 1},
		], 8, RG.skin, 0, m)
		if lod == 0: g.tube([{"y": 0.885, "rx": 0.013, "cx": 0.205, "cz": 0.035, "b": B(Hh)}, {"y": 0.85, "rx": 0.012, "cx": 0.2, "cz": 0.05, "b": B(Hh)}, {"y": 0.82, "rx": 0.009, "cx": 0.201, "cz": 0.056, "b": B(Hh)}, {"y": 0.805, "rx": 0.002, "cx": 0.202, "cz": 0.056, "b": B(Hh)}], 6, RG.skin, 0, m)
	# neck and head (skin)
	g.tube([{"y": 1.47, "rx": 0.064, "f": 0.058, "k": 0.062, "cz": -0.012, "b": B(1, 2, 0.6)}, {"y": 1.52, "rx": 0.05, "f": 0.048, "k": 0.054, "cz": -0.012, "b": B(2, 1, 0.7)}, {"y": 1.585, "rx": 0.048, "f": 0.046, "k": 0.052, "cz": -0.02, "b": B(2)}], 10, RG.skin)
	var HD := func(y, r, f, k, cz, tilt = 0.0): return {"y": y, "rx": r, "f": f, "k": k, "cz": cz, "tilt": tilt, "b": B(2)}
	g.tube([
		HD.call(1.537, 0.004, 0.004, 0.004, 0.036), HD.call(1.548, 0.034, 0.03, 0.03, 0.034), HD.call(1.562, 0.05, 0.058, 0.046, 0.02), HD.call(1.585, 0.062, 0.076, 0.058, 0.01), HD.call(1.61, 0.07, 0.086, 0.07, 0.002),
		HD.call(1.635, 0.074, 0.093, 0.084, -0.004), HD.call(1.67, 0.077, 0.094, 0.094, -0.01), HD.call(1.705, 0.076, 0.088, 0.096, -0.014), HD.call(1.738, 0.066, 0.07, 0.088, -0.018),
		HD.call(1.762, 0.044, 0.044, 0.058, -0.02), HD.call(1.775, 0.006, 0.006, 0.008, -0.02),
	], 14, RG.skin)
	if lod < 1:   # nose, ears
		g.tube([{"y": 1.668, "rx": 0.011, "f": 0.008, "k": 0.004, "cz": 0.087, "b": B(2)}, {"y": 1.64, "rx": 0.014, "f": 0.02, "k": 0.006, "cz": 0.088, "b": B(2)}, {"y": 1.622, "rx": 0.016, "f": 0.022, "k": 0.006, "cz": 0.084, "b": B(2)}, {"y": 1.612, "rx": 0.003, "f": 0.004, "k": 0.003, "cz": 0.084, "b": B(2)}], 6, RG.skin)
		for m in [1, -1]: g.tube([{"y": 1.685, "rx": 0.002, "cx": 0.075, "cz": -0.012, "b": B(2)}, {"y": 1.67, "rx": 0.011, "f": 0.02, "k": 0.016, "cx": 0.077, "cz": -0.012, "b": B(2)}, {"y": 1.64, "rx": 0.01, "f": 0.016, "k": 0.014, "cx": 0.076, "cz": -0.012, "b": B(2)}, {"y": 1.628, "rx": 0.002, "cx": 0.075, "cz": -0.012, "b": B(2)}], 5, RG.skin, 0, m)
	# hair: short shell (default), long curtain, cap, beanie
	var HR := func(y, r, f, k, cz, tilt = 0.0): return {"y": y, "rx": r, "f": f, "k": k, "cz": cz, "tilt": tilt, "b": B(2)}
	g.tube([HR.call(1.662, 0.081, 0.09, 0.104, -0.014, 0.62), HR.call(1.685, 0.087, 0.097, 0.11, -0.016, 0.5), HR.call(1.722, 0.088, 0.094, 0.11, -0.018, 0.25), HR.call(1.758, 0.076, 0.078, 0.094, -0.02, 0.1), HR.call(1.788, 0.05, 0.05, 0.062, -0.022), HR.call(1.802, 0.006, 0.006, 0.006, -0.022)], 14, RG.hair, OPT.shortHair)
	g.tube([
		{"y": 1.74, "rx": 0.084, "f": 0.07, "k": 0.1, "cz": -0.02, "b": B(2)}, {"y": 1.66, "rx": 0.088, "f": 0.05, "k": 0.105, "cz": -0.025, "b": B(2)}, {"y": 1.58, "rx": 0.088, "f": 0.02, "k": 0.09, "cz": -0.04, "b": B(2, 1, 0.7)},
		{"y": 1.50, "rx": 0.095, "f": 0.012, "k": 0.07, "cz": -0.06, "b": B(1, 2, 0.6)}, {"y": 1.44, "rx": 0.09, "f": 0.01, "k": 0.05, "cz": -0.075, "b": B(1)}, {"y": 1.43, "rx": 0.003, "f": 0.003, "k": 0.003, "cz": -0.075, "b": B(1)},
	], 12, RG.hair, OPT.longHair)
	g.tube([HR.call(1.70, 0.086, 0.095, 0.104, -0.012, 0.18), HR.call(1.745, 0.083, 0.088, 0.098, -0.014, 0.1), HR.call(1.775, 0.064, 0.064, 0.074, -0.016), HR.call(1.795, 0.035, 0.035, 0.04, -0.016), HR.call(1.802, 0.003, 0.003, 0.003, -0.016)], 14, RG.cap, OPT.cap)
	if lod < 3: g.tube([{"y": 1.712, "rx": 0.002, "f": 0.002, "k": 0.002, "cz": 0.1, "b": B(2)}, {"y": 1.716, "rx": 0.08, "f": 0.085, "k": 0.01, "cz": 0.1, "tilt": -0.08, "b": B(2)}, {"y": 1.722, "rx": 0.08, "f": 0.085, "k": 0.01, "cz": 0.1, "tilt": -0.08, "b": B(2)}, {"y": 1.726, "rx": 0.002, "cz": 0.1, "b": B(2)}], 12, RG.cap, OPT.cap)
	g.tube([HR.call(1.665, 0.088, 0.098, 0.106, -0.012, 0.35), HR.call(1.70, 0.09, 0.098, 0.108, -0.014, 0.25), HR.call(1.75, 0.08, 0.083, 0.096, -0.016), HR.call(1.79, 0.052, 0.054, 0.062, -0.016), HR.call(1.81, 0.004, 0.004, 0.004, -0.016)], 14, RG.cap, OPT.beanie)
	# puffer jacket: quilted shell over torso and sleeves
	var rings: Array = [{"y": 0.84, "rx": 0.002, "b": B(0), "keep": 1}]
	var yy := 0.85; var ii := 0
	while yy < 1.47:
		var t: Dictionary = torso[0]
		for r in torso:
			if absf(r.y - yy) < absf(t.y - yy): t = r
		var gg := (1.17 if ii % 2 else 1.25) * (0.92 if yy > 1.42 else 1.0)
		rings.append({"y": yy, "rx": t.rx * gg + 0.012, "f": t.f * gg + 0.014, "k": t.k * gg + 0.014, "b": B(0) if yy < 1.0 else (B(1, 0, 0.5) if yy < 1.12 else B(1))})
		yy += 0.055; ii += 1
	rings.append_array([{"y": 1.50, "rx": 0.13, "f": 0.1, "k": 0.1, "b": B(1)}, {"y": 1.565, "rx": 0.085, "f": 0.085, "k": 0.085, "cz": -0.01, "b": B(1, 2, 0.7)}, {"y": 1.57, "rx": 0.065, "f": 0.06, "k": 0.065, "cz": -0.012, "b": B(1, 2, 0.7), "keep": 1}])
	g.tube(rings, 14, RG.top, OPT.puffer)
	for m in [1, -1]:
		var U: int = 3 if m > 0 else 6; var Fo := U + 1
		var sl: Array = []
		var y := 1.46; var i := 0
		while y > 0.93:
			var gq := 0.068 if i % 2 else 0.078
			var cx := 0.17 + 0.04 * minf(1.0, (1.49 - y) / 0.12)
			var rr := gq - (1.49 - y) * 0.03
			var bb: Array = (B(U, 1, 0.6 if y > 1.43 else 1.0)) if y > 1.2 else (B(U, Fo, 0.5) if y > 1.1 else B(Fo))
			sl.append({"y": y, "rx": rr, "f": rr, "k": rr, "cx": minf(cx, 0.21), "cz": -0.012, "b": bb})
			y -= 0.06; i += 1
		sl.append({"y": 0.93, "rx": 0.044, "cx": 0.214, "cz": -0.004, "b": B(Fo)})
		g.tube(sl, 10, RG.top, OPT.puffer, m)
	# long coat: skirt from the waist to the knee; each side follows its thigh partly
	var coat: Array = []
	var ys := [0.92, 0.82, 0.70, 0.58, 0.48]
	for k in ys.size(): coat.append({"y": ys[k], "rx": 0.185 + k * 0.012, "f": 0.125 + k * 0.012, "k": 0.135 + k * 0.012, "wy": ys[k]})
	g.tube(coat, 14, RG.top, OPT.coat)
	# messenger bag: flap bag on the left hip, strap over the right shoulder
	if lod != 3:
		var corners: Array = []
		for x in [0.168, 0.235]:
			for yv in [0.83, 1.10]:
				for z in [-0.17, 0.12]: corners.append(Vector3(x, yv, z))
		for f in [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]]:
			var b0 := g.pos.size()
			for c in f:
				g.pos.append(corners[c]); g.skin.append_array([0.0, 0.0, 1.0, Body.code(RG.bag, OPT.bag)])
			g.idx.append_array([b0, b0 + 1, b0 + 2, b0, b0 + 2, b0 + 3])
		if lod < 1:
			for side in [1, -1]:   # strap: band across the chest (front) and back
				var pts := 7
				var b0 := g.pos.size()
				for k in pts:
					var t := float(k) / (pts - 1); var x := -0.135 + t * 0.31; var y := 1.475 - t * 0.43
					var tr: Dictionary = torso[0]
					for r in torso:
						if absf(r.y - y) < absf(tr.y - y): tr = r
					var zz: float = side * ((tr.f if side > 0 else tr.k) * sqrt(maxf(0.05, 1 - pow(x / (tr.rx + 0.01), 2))) + 0.03)
					var bb := 1.0 if y > 1.12 else 0.0
					for o in [-0.022, 0.022]:
						g.pos.append(Vector3(x + o * 0.7, y + o * 0.7, zz)); g.skin.append_array([bb, bb, 1.0, Body.code(RG.bag, OPT.bag)])
				for k in pts - 1:
					var a := b0 + k * 2
					if side > 0: g.idx.append_array([a, a + 1, a + 2, a + 1, a + 3, a + 2])
					else: g.idx.append_array([a, a + 2, a + 1, a + 1, a + 2, a + 3])
	return g

## ArrayMesh: rest positions, smooth normals (three.js computeVertexNormals: area-weighted face normals) and the skin
## attribute in CUSTOM0. Triangles are flipped: three.js fronts are counter-clockwise, Godot's clockwise.
static func toMesh(g: Body) -> ArrayMesh:
	var nrm := PackedVector3Array(); nrm.resize(g.pos.size()); nrm.fill(Vector3.ZERO)
	var gi := PackedInt32Array(); gi.resize(g.idx.size())
	for t in range(0, g.idx.size(), 3):
		var a := g.idx[t]; var b := g.idx[t + 1]; var c := g.idx[t + 2]
		var n := (g.pos[c] - g.pos[b]).cross(g.pos[a] - g.pos[b])
		nrm[a] += n; nrm[b] += n; nrm[c] += n
		gi[t] = a; gi[t + 1] = c; gi[t + 2] = b
	for i in nrm.size(): nrm[i] = nrm[i].normalized() if nrm[i].length_squared() > 0 else Vector3.UP
	var arr: Array = []; arr.resize(Mesh.ARRAY_MAX)
	arr[Mesh.ARRAY_VERTEX] = g.pos; arr[Mesh.ARRAY_NORMAL] = nrm; arr[Mesh.ARRAY_CUSTOM0] = g.skin; arr[Mesh.ARRAY_INDEX] = gi
	var m := ArrayMesh.new()
	m.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arr, [], {}, Mesh.ARRAY_CUSTOM_RGBA_FLOAT << Mesh.ARRAY_FORMAT_CUSTOM0_SHIFT)
	return m

# ---------------------------------------------------------------- 2000 wardrobe (sRGB hex), chosen per person from `look`
const PAL := {
	"officeTop": [0x2b3245, 0x3a3b3f, 0x9c8460, 0x8d7d5e, 0x9db4cc, 0xd9d6cf, 0x6b6d70, 0x1c1b1b, 0x4d5a6e, 0x5e4b3c],
	"officeBot": [0xa8946b, 0x3c3d41, 0x2a2f3d, 0xb49c74, 0x1d1d1f, 0x6b6a66],
	"fleece": [0x2f4a3a, 0xb4602e, 0x77787a, 0x263248, 0x8a2b2b, 0x1b1b1d, 0x2d5c5a, 0x4a3a5c, 0x8c8a5a, 0x3d5f8a],
	"jeans": [0x3c4f6e, 0x6f84a3, 0x2e3a52, 0x4a5f80, 0x1f2430],
	"cargo": [0x5a5a3e, 0x8c7f5f, 0x3e3d38, 0x6b6450],
	"puffer": [0x1e1e20, 0x232c40, 0x7d2525, 0x8d9095, 0x2e4636, 0x8f7652, 0xb8401e, 0xc79b23, 0x2c4b8a],
	"coat": [0x9c8460, 0x6a6866, 0x2a2f3d, 0x5a4030, 0x3a3b3f, 0x7a6a55],
	"work": [0x4b3621, 0x6b5034, 0x3a3f46],
	"skin": [0xe6c3a8, 0xdcb092, 0xd2a07e, 0xc08a66, 0xa8714f, 0x8a5a3c, 0x6e4530, 0x553424, 0xd9b48f, 0xc79c76],
	"hair": [0x1a1614, 0x241a14, 0x2e2119, 0x4a3324, 0x6e5236, 0xa88a5a, 0x5c2f1e, 0x161210],
	"grey": [0x8a8682, 0xa9a5a0, 0x6c6864, 0xc4c0ba],
	"cap": [0x1d2540, 0x6b1e1d, 0x1b1b1d, 0x2f4a3a, 0x8c8a85, 0xb4602e],
}
## outfit: {top, bot, skin, hair, cap (hex), opts, girth}; the same picks as the JS (same 32-bit mixing of `look`).
class Outfit:
	var s: int
	func _init(look: int) -> void: s = look & 0xFFFFFFFF
	func r() -> float:
		s = (RngLib.imul32(s ^ (s >> 15), 0x2c1b3c6d) + 0x6d2b79f5) & 0xFFFFFFFF
		s ^= s >> 13
		return float(s) / 4294967296.0
	func pick(a: Array) -> int: return a[floori(r() * a.size())]

static func outfit(kind: String, sex: String, look: int) -> Dictionary:
	var o := Outfit.new(look)
	var top := 0; var bot := 0; var opts := 0; var girth := 0.96 + o.r() * 0.1
	var skin := o.pick(PAL.skin)
	var hair := o.pick(PAL.grey) if kind == "elder" else o.pick(PAL.hair)
	if kind == "office":
		top = o.pick(PAL.officeTop); bot = o.pick(PAL.officeBot)
		if o.r() < 0.25: opts |= BIT("coat"); top = o.pick(PAL.coat)
		if o.r() < 0.28: opts |= BIT("bag")
	elif kind == "dotcom":
		top = o.pick(PAL.fleece); bot = o.pick(PAL.jeans) if o.r() < 0.55 else o.pick(PAL.cargo)
		if o.r() < 0.6: opts |= BIT("bag")
		if o.r() < 0.18: opts |= BIT("puffer"); top = o.pick(PAL.puffer)
		var h := o.r()
		if h < 0.24: opts |= BIT("cap")
		elif h < 0.34: opts |= BIT("beanie")
		if o.r() < 0.45: opts |= BIT("sneaker")
		girth -= 0.03
	elif kind == "resident":
		bot = o.pick(PAL.jeans)
		if o.r() < 0.45: opts |= BIT("puffer"); top = o.pick(PAL.puffer)
		elif o.r() < 0.2: opts |= BIT("coat"); top = o.pick(PAL.coat)
		else: top = o.pick(PAL.fleece)
		if o.r() < 0.15: opts |= BIT("beanie")
		if o.r() < 0.2: opts |= BIT("sneaker")
	elif kind == "courier":
		top = o.pick(PAL.puffer); bot = o.pick(PAL.cargo); opts |= BIT("bag")
		if o.r() < 0.5: opts |= BIT("puffer")
		var h := o.r()
		if h < 0.4: opts |= BIT("beanie")
		elif h < 0.7: opts |= BIT("cap")
	elif kind == "elder":
		top = o.pick(PAL.coat); bot = o.pick(PAL.officeBot)
		if o.r() < 0.7: opts |= BIT("coat")
		if o.r() < 0.25: opts |= BIT("cap")
		girth += 0.04
	elif kind == "worker":
		top = o.pick(PAL.work); bot = top if o.r() < 0.5 else o.pick(PAL.jeans)
		if o.r() < 0.5: opts |= BIT("cap")
		girth += 0.04
	else:   # player: forest fleece, khakis, black messenger bag
		return {"top": 0x2f4a3a, "bot": 0xa8946b, "skin": 0xd2a07e, "hair": 0x2e2119, "cap": 0x1d2540, "opts": BIT("bag") | BIT("shortHair"), "girth": 1.0}
	if PAL.jeans.has(bot): opts |= BIT("jeans")
	var longHair := sex == "f" and o.r() < 0.8
	if longHair: opts |= BIT("longHair")
	if not (opts & (BIT("cap") | BIT("beanie"))) or longHair: opts |= BIT("shortHair")
	if opts & (BIT("cap") | BIT("beanie")): opts |= BIT("shortHair")
	if sex == "f": girth *= 0.93
	return {"top": top, "bot": bot, "skin": skin, "hair": hair, "cap": o.pick(PAL.cap), "opts": opts, "girth": girth}

# ---------------------------------------------------------------- shaders
## The body shader, assembled for the main bodies or the shadow-only proxy (no lighting work).
static func _body_code(proxy: bool) -> String:
	var s := """
shader_type spatial;
render_mode skip_vertex_transform, cull_back%s;
// PEOPLE_BODY: GPU skinning from the baked bone texture; per-region colour from a palette; procedural cloth.
uniform sampler2D bones : filter_nearest, repeat_disable;
uniform vec3 pal[96];
varying vec3 v_albedo;
varying vec3 v_rest;
varying float v_reg;
varying vec2 v_flags;
varying float v_fade;

const int CROW[6] = int[](0, 32, 56, 104, 152, 200);
const int CN[6] = int[](32, 24, 48, 48, 48, 16);

vec4 brow_(int bone, int k, int r) { return texelFetch(bones, ivec2(bone * 3 + k, r), 0); }
void skin(int bone, int f0, int f1, float t, vec3 p, vec3 n, out vec3 sp, out vec3 sn) {
	vec4 r0 = mix(brow_(bone, 0, f0), brow_(bone, 0, f1), t);
	vec4 r1 = mix(brow_(bone, 1, f0), brow_(bone, 1, f1), t);
	vec4 r2 = mix(brow_(bone, 2, f0), brow_(bone, 2, f1), t);
	sp = vec3(dot(r0.xyz, p) + r0.w, dot(r1.xyz, p) + r1.w, dot(r2.xyz, p) + r2.w);
	sn = vec3(dot(r0.xyz, n), dot(r1.xyz, n), dot(r2.xyz, n));
}
bool bit_on(int opts, int k) { return ((opts >> (k - 1)) & 1) == 1; }
float band(float a, float b, float fy) { return smoothstep(a - 0.006, a, fy) * smoothstep(b + 0.006, b, fy); }

void vertex() {
	// instance data rides in the model matrix columns (see people.gd header)
	vec3 ipos = MODEL_MATRIX[3].xyz;
	float heading = MODEL_MATRIX[0].x, scl = MODEL_MATRIX[0].y, girth = MODEL_MATRIX[0].z;
	int clip = clamp(int(MODEL_MATRIX[1].x + 0.5), 0, 5);
	float ph = MODEL_MATRIX[1].y;
	v_fade = MODEL_MATRIX[1].z;
	int opts = int(MODEL_MATRIX[2].x + 0.5);
	int capi = int(MODEL_MATRIX[2].y + 0.5);
	vec4 sk = CUSTOM0;
	float region = mod(sk.w, 16.0);
	int opt = int(floor(sk.w / 16.0 + 0.01));
	bool on = opt == 0 || bit_on(opts, opt);
	int n = CN[clip];
	float fr = fract(ph) * float(n);
	float f0i = floor(fr), t = fr - f0i;
	int f0 = CROW[clip] + int(f0i), f1 = CROW[clip] + int(mod(f0i + 1.0, float(n)));
	vec3 rest = VERTEX;
	vec3 pa, na, pb, nb;
	skin(int(sk.x + 0.5), f0, f1, t, rest, NORMAL, pa, na);
	skin(int(sk.y + 0.5), f0, f1, t, rest, NORMAL, pb, nb);
	vec3 sp = mix(pb, pa, sk.z), sn = mix(nb, na, sk.z);
	vec3 lp = vec3(sp.x * girth, sp.y, sp.z * (girth * 0.5 + 0.5)) * scl;
	float c = cos(heading), s = sin(heading);
	vec3 wp = vec3(lp.x * c + lp.z * s, lp.y, lp.z * c - lp.x * s) + ipos;
	vec3 wn = normalize(vec3(sn.x * c + sn.z * s, sn.y, sn.z * c - sn.x * s));
	if (!on) wp = vec3(0.0, -20.0, 0.0);
	VERTEX = (VIEW_MATRIX * vec4(wp, 1.0)).xyz;
	NORMAL = normalize((VIEW_MATRIX * vec4(wn, 0.0)).xyz);
	// colour per region (vertex stage) with baked-style contact darkening by rest height
	vec3 top = pal[int(INSTANCE_CUSTOM.x + 0.5)], bot = pal[int(INSTANCE_CUSTOM.y + 0.5)];
	vec3 skn = pal[int(INSTANCE_CUSTOM.z + 0.5)], hair = pal[int(INSTANCE_CUSTOM.w + 0.5)];
	vec3 shoe = bit_on(opts, 8) ? vec3(0.62, 0.6, 0.57) : vec3(0.03, 0.026, 0.024);
	vec3 col = region < 0.5 ? skn : region < 1.5 ? top : region < 2.5 ? bot : region < 3.5 ? shoe : region < 4.5 ? hair : region < 5.5 ? vec3(0.02, 0.02, 0.022) : region < 6.5 ? pal[capi] : vec3(0.015, 0.012, 0.01);
	float y = rest.y, px = abs(rest.x), pz = rest.z;
	bool isSkin = region < 0.5, isTop = region > 0.5 && region < 1.5, isBot = region > 1.5 && region < 2.5;
	float ao = smoothstep(0.0, 0.45, y) * 0.25 + 0.75;
	if (isSkin && y < 1.56 && y > 1.45) ao *= 0.6;                                                  // under the chin, neck
	if (isSkin && px > 0.012 && px < 0.05 && y > 1.655 && y < 1.69 && pz > 0.06) ao *= 0.5;         // eye sockets
	if (isSkin && px < 0.03 && y > 1.598 && y < 1.618 && pz > 0.06) ao *= 0.62;                     // under the nose
	if (isSkin && y > 1.69 && pz > 0.03) ao *= 0.78;                                                // forehead under the hairline
	if (isSkin && px > 0.045 && y > 1.6 && y < 1.66 && pz > 0.04) ao *= 1.12;                       // lit cheekbones
	if (isSkin && y > 1.54 && y < 1.575) ao *= 0.72;                                                // jaw line
	if (isTop && y < 0.93) ao *= 0.8;                                                               // hem / waist
	if (isTop && px > 0.13 && px < 0.2 && y > 1.26 && y < 1.4) ao *= mix(0.62, 1.0, smoothstep(0.12, 0.19, px + abs(pz) - 0.03)); // armpits
	if (isBot && px < 0.06 && y < 0.86 && y > 0.7) ao *= 0.7;                                       // crotch
	if (isBot && y > 0.84) ao *= 0.82;                                                              // waistband under the hem
	v_albedo = col * ao;
	v_rest = rest;
	v_reg = region;
	v_flags = vec2(bit_on(opts, 2) ? 2.0 : (bit_on(opts, 1) ? 1.0 : 0.0), bit_on(opts, 9) ? 1.0 : 0.0);
}

void fragment() {
	// fade (thinning / door and portal spawns): screen-space hashed alpha, no sorting
	if (v_fade <= fract(sin(dot(FRAGCOORD.xy, vec2(12.9898, 78.233))) * 43758.5453)) discard;
%s
}
"""
	var frag := """
	vec3 p = v_rest * vec3(210.0, 260.0, 210.0);
	float weave = sin(p.x + p.y) * sin(p.z - p.y) * 0.036;
	bool cloth = v_reg > 0.5 && v_reg < 3.5;
	float tw = sin((v_rest.x + v_rest.y) * 900.0) * 0.1 + 0.95;                                   // denim twill
	float wear = smoothstep(0.03, 0.09, v_rest.z) * smoothstep(0.35, 0.6, v_rest.y) * 0.3 + 1.0;    // denim wear at thighs and knees
	bool denim = v_reg > 1.5 && v_reg < 2.5 && v_flags.y > 0.5;
	float baffle = abs(sin(v_rest.y * 114.0)) * 0.24 + 0.84;                                       // puffer baffles
	bool nylon = v_reg > 0.5 && v_reg < 1.5 && v_flags.x > 0.5 && v_flags.x < 1.5;
	float fleck = sin(p.x * 3.1) * sin(p.y * 2.7) * sin(p.z * 3.3) * 0.12 + 0.97;                  // wool fleck
	bool wool = v_reg > 0.5 && v_reg < 1.5 && v_flags.x > 1.5;
	float k = denim ? tw * wear : nylon ? baffle : wool ? fleck : cloth ? weave + 0.98 : 1.0;
	// garment edges and folds (rest space): collar, cuffs, hems, elbow / knee creases, ankle bunching, waist drape
	float fx = abs(v_rest.x), fy = v_rest.y, fz = v_rest.z;
	bool isT = v_reg > 0.5 && v_reg < 1.5, isB = v_reg > 1.5 && v_reg < 2.5;
	float g = 1.0;
	if (isT) g *= 1.0 - smoothstep(1.43, 1.45, fy) * 0.45;
	if (isT && fx > 0.185) g *= (1.0 - band(0.915, 0.965, fy) * 0.5) * (1.0 - band(1.12, 1.18, fy) * smoothstep(0.0, -0.03, fz) * 0.3);
	if (isT && fx < 0.185) g *= (1.0 - band(0.84, 0.89, fy) * 0.5) * (1.0 - band(0.47, 0.525, fy) * 0.5);
	if (isB) g *= (1.0 - band(0.47, 0.53, fy) * smoothstep(0.0, -0.03, fz) * 0.35) * (1.0 - band(0.07, 0.105, fy) * 0.45);
	if (isB && fy < 0.3) g *= sin(fy * 95.0 + fx * 40.0) * 0.07 + 0.94;
	if (isT && fy > 0.88 && fy < 1.1) g *= sin(fy * 60.0 + fx * 14.0) * 0.06 + 0.95;
	// face, per fragment (survives the coarse head): eyes, brows, nose shadow, mouth; eye and brow marks fade out 4.5-7.5 m
	vec3 fc = vec3(1.0);
	if (v_reg < 0.5 && fz > 0.045 && fy > 1.55 && fy < 1.73) {
		float near = smoothstep(7.5, 4.5, -VERTEX.z);
		float eye = mix(1.0, smoothstep(0.65, 1.0, length(vec2((fx - 0.031) / 0.021, (fy - 1.671) / 0.013))) * 0.9 + 0.1, near);
		float brw = 1.0 - band(1.686, 1.699, fy) * smoothstep(0.01, 0.016, fx) * smoothstep(0.058, 0.05, fx) * (near * 0.65 + 0.15);
		float nose = (1.0 - band(1.603, 1.616, fy) * smoothstep(0.022, 0.012, fx) * 0.65) * (1.0 - band(1.616, 1.662, fy) * smoothstep(0.01, 0.016, fx) * smoothstep(0.028, 0.02, fx) * 0.35) * (1.0 - smoothstep(0.05, 0.075, fx) * 0.22);
		float lip = smoothstep(0.6, 1.0, length(vec2(fx / 0.026, (fy - 1.588) / 0.007)));
		fc = mix(vec3(0.36, 0.2, 0.2), vec3(1.0), lip) * eye * brw * nose;
	}
	ALBEDO = v_albedo * k * g * fc;
	float topR = v_flags.x > 1.5 ? 0.95 : v_flags.x > 0.5 ? 0.42 : 0.84;   // wool coat, nylon puffer, fleece / cotton
	float botR = v_flags.y > 0.5 ? 0.9 : 0.8;                                // denim, twill
	ROUGHNESS = v_reg < 0.5 ? 0.52 : v_reg < 1.5 ? topR : v_reg < 2.5 ? botR : v_reg < 3.5 ? 0.42 : v_reg < 4.5 ? 0.5 : v_reg < 5.5 ? 0.55 : 0.8;
	METALLIC = 0.0;
	SPECULAR = 0.5;
"""
	if proxy: return s % [", unshaded, shadows_disabled", "\tALBEDO = vec3(0.0);"]
	return s % ["", frag]

const BLOB_SHADER := """
shader_type spatial;
render_mode unshaded, blend_mix, depth_draw_never, cull_disabled, shadows_disabled;
// PEOPLE_CONTACT: soft dark ellipse under each drawn person (contact shadow, independent of the sun)
void fragment() {
	float r = length(UV - 0.5) * 2.0;
	ALBEDO = vec3(0.02, 0.018, 0.016);
	ALPHA = pow(smoothstep(1.0, 0.1, r), 1.2) * 0.88;
}
"""

# ---------------------------------------------------------------- the view module
var quality := "high"
var off := {}
var TIERS := {}
var MAXI := 160
var STRIDE := 16
var lodMeshes: Array = []          # [MultiMesh] near, mid, far
var lodMax: Array = []
var lodTris: Array = []
var lodBuf: Array = []             # PackedFloat32Array per LOD (written in place)
var shadowMM: MultiMesh
var shadowMax := 0
var shadowBuf := PackedFloat32Array()
var shadowTris := 0
var blobMM: MultiMesh
var blobBuf := PackedFloat32Array()
var palIndex := {}                 # hex -> palette index
var outfits := {}                  # look*8+sex -> PackedInt32Array [top, bot, skin, hair, cap, opts] + girth in a parallel dict
var girths := {}
var phase := PackedFloat32Array()
var lastLook := PackedInt64Array()
var dists := PackedFloat32Array()
var order := PackedInt32Array()
var vis := PackedByteArray()
var playerPed := {"id": 160, "kind": "player", "sex": "m", "look": 1, "h": 1.78, "fade": 1.0}
var stats := {"near": 0, "mid": 0, "far": 0, "shadow": 0, "tris": 0, "shadowTris": 0}
var nBlob := 0
var built := false
var counts := [0, 0, 0]
var nSh := 0

func build(ctx: Dictionary) -> void:
	quality = ctx.get("quality", "high"); off = ctx.get("off", {})
	if off.has("people"): return
	var LOW := quality == "low"; var MED := quality == "medium"
	if LOW: TIERS = {"nearMax": 8, "near": 12.0, "midMax": 30, "mid": 40.0, "far": 130.0}
	elif MED: TIERS = {"nearMax": 14, "near": 18.0, "midMax": 45, "mid": 50.0, "far": 260.0}
	else: TIERS = {"nearMax": 22, "near": 24.0, "midMax": 60, "mid": 60.0, "far": 340.0}
	# palette: every wardrobe colour once, linear
	var pal := PackedVector3Array()
	for key in PAL:
		for hex in PAL[key]:
			if not palIndex.has(hex): palIndex[hex] = pal.size(); pal.append(_lin(hex))
	for hex in [0x2f4a3a, 0xa8946b, 0xd2a07e, 0x2e2119, 0x1d2540]:
		if not palIndex.has(hex): palIndex[hex] = pal.size(); pal.append(_lin(hex))
	while pal.size() < 96: pal.append(Vector3.ZERO)
	# animation texture
	var boneTex := ImageTexture.create_from_image(bakeClips())
	var mat := ShaderMaterial.new(); var sh := Shader.new(); sh.code = _body_code(false); mat.shader = sh
	mat.set_shader_parameter("bones", boneTex); mat.set_shader_parameter("pal", pal)
	var pmat := ShaderMaterial.new(); var psh := Shader.new(); psh.code = _body_code(true); pmat.shader = psh
	pmat.set_shader_parameter("bones", boneTex); pmat.set_shader_parameter("pal", pal)
	var big := AABB(Vector3(-600, -50, -600), Vector3(1200, 200, 1200))
	var lb := 1 if LOW else 0   # low tier: every band one body coarser
	var maxes := [TIERS.nearMax + 1, TIERS.midMax, MAXI]
	for i in 3:
		var g := buildBody(lb + i)
		var mm := _multimesh(toMesh(g), maxes[i], big)
		lodMeshes.append(mm); lodMax.append(maxes[i]); lodTris.append(g.idx.size() / 3)
		var buf := PackedFloat32Array(); buf.resize(maxes[i] * STRIDE); lodBuf.append(buf)
		var inst := MultiMeshInstance3D.new(); inst.multimesh = mm; inst.material_override = mat
		inst.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF; inst.name = "people-lod%d" % i
		add_child(inst)
	# shadow proxy: silhouette body, drawn in the shadow pass only
	var sg := buildBody(3)
	shadowMax = TIERS.nearMax + TIERS.midMax + 24; shadowTris = sg.idx.size() / 3
	shadowMM = _multimesh(toMesh(sg), shadowMax, big)
	shadowBuf.resize(shadowMax * STRIDE)
	if not off.has("shadow"):
		var si := MultiMeshInstance3D.new(); si.multimesh = shadowMM; si.material_override = pmat
		si.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_SHADOWS_ONLY; si.name = "people-shadow"
		add_child(si)
	# contact shadows: one draw of soft ellipses under the feet
	var quad := PlaneMesh.new(); quad.size = Vector2(1, 1)
	blobMM = MultiMesh.new(); blobMM.transform_format = MultiMesh.TRANSFORM_3D; blobMM.mesh = quad
	blobMM.instance_count = MAXI + 2; blobMM.visible_instance_count = 0; blobMM.custom_aabb = big
	blobBuf.resize((MAXI + 2) * 12)
	if not off.has("ao"):
		var bm := ShaderMaterial.new(); var bs := Shader.new(); bs.code = BLOB_SHADER; bm.shader = bs; bm.render_priority = -1
		var bi := MultiMeshInstance3D.new(); bi.multimesh = blobMM; bi.material_override = bm
		bi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF; bi.name = "people-contact"
		add_child(bi)
	phase.resize(MAXI + 1); phase.fill(0.0); lastLook.resize(MAXI + 1); lastLook.fill(-1)
	dists.resize(MAXI + 1); order.resize(MAXI + 1); vis.resize(MAXI + 1)
	playerPed.id = MAXI
	built = true
	set_meta("stats", stats)

static func _lin(hex: int) -> Vector3:
	var c := Color.hex((hex << 8) | 0xFF).srgb_to_linear()
	return Vector3(c.r, c.g, c.b)

func _multimesh(mesh: Mesh, n: int, aabb: AABB) -> MultiMesh:
	var mm := MultiMesh.new()
	mm.transform_format = MultiMesh.TRANSFORM_3D; mm.use_custom_data = true
	mm.mesh = mesh; mm.instance_count = n; mm.visible_instance_count = 0; mm.custom_aabb = aabb
	return mm

func _outfitOf(p: Dictionary) -> int:   # returns the cache key; data in outfits / girths
	var key: int = int(p.look) * 8 + (1 if p.sex == "f" else 0) + (4 if p.kind == "player" else 0)
	if not outfits.has(key):
		if outfits.size() > 2000: outfits.clear(); girths.clear()
		var o := outfit(p.kind, p.sex, int(p.look))
		outfits[key] = PackedInt32Array([palIndex[o.top], palIndex[o.bot], palIndex[o.skin], palIndex[o.hair], palIndex[o.cap], o.opts])
		girths[key] = o.girth
	return key

## one instance: buffer row-major 3x4 "transform" (see header) + custom (palette indices)
func _write(buf: PackedFloat32Array, k: int, p: Dictionary, x: float, y: float, z: float, heading: float, pose: String, speed: float, ph: float, blob: bool) -> void:
	var key := _outfitOf(p); var o: PackedInt32Array = outfits[key]
	var s: float = p.h / BASE_H
	var fade: float = p.get("fade", 1.0)
	var clip: int
	if pose == "sit": clip = C_SIT
	elif pose == "wait": clip = C_WAIT
	elif pose == "strap": clip = C_STRAP
	elif pose == "stand": clip = C_IDLE
	elif speed > 2.6: clip = C_RUN
	elif speed > 0.25: clip = C_WALK
	else: clip = C_IDLE
	var b := k * STRIDE
	# rows: (c0.x c1.x c2.x o.x) (c0.y c1.y c2.y o.y) (c0.z c1.z c2.z o.z)
	buf[b] = heading; buf[b + 1] = clip; buf[b + 2] = o[5]; buf[b + 3] = x
	buf[b + 4] = s; buf[b + 5] = ph; buf[b + 6] = o[4]; buf[b + 7] = y
	buf[b + 8] = girths[key]; buf[b + 9] = fade; buf[b + 10] = 0.0; buf[b + 11] = z
	buf[b + 12] = o[0]; buf[b + 13] = o[1]; buf[b + 14] = o[2]; buf[b + 15] = o[3]
	if blob: _blob(x, y, z, heading, s, pose, fade)

func _blob(x: float, y: float, z: float, h: float, scale: float, pose: String, fade: float) -> void:
	if nBlob >= MAXI + 2: return
	var sit := pose == "sit"; var fw := 0.28 if sit else 0.02
	var kk := scale * (0.6 + 0.4 * fade)
	var sx := (0.8 if sit else 0.7) * kk; var sz := (1.0 if sit else 0.58) * kk
	var c := cos(h); var s := sin(h)
	var b := nBlob * 12
	# basis = RotY(h) * Scale(sx, 1, sz): columns (c sx, 0, -s sx), (0, 1, 0), (s sz, 0, c sz)
	blobBuf[b] = c * sx; blobBuf[b + 1] = 0.0; blobBuf[b + 2] = s * sz; blobBuf[b + 3] = x + s * fw * scale
	blobBuf[b + 4] = 0.0; blobBuf[b + 5] = 1.0; blobBuf[b + 6] = 0.0; blobBuf[b + 7] = y + 0.02
	blobBuf[b + 8] = -s * sx; blobBuf[b + 9] = 0.0; blobBuf[b + 10] = c * sz; blobBuf[b + 11] = z + c * fw * scale
	nBlob += 1

func update(state: Dictionary, dt: float, camera: Camera3D) -> void:
	if not built: return
	var peds: Array = state.get("peds", [])
	var n := mini(peds.size(), MAXI)
	var cp := camera.global_position
	var planes: Array = camera.get_frustum()
	# animation phase (view-only): stride-matched for walk/run, slow cycles for idle and sit
	for i in n:
		var p: Dictionary = peds[i]
		if lastLook[i] != p.look: lastLook[i] = p.look; phase[i] = float(int(p.look) % 997) / 997.0
		if not p.active: continue
		var s: float = p.h / BASE_H; var sp: float = p.speed
		var rate: float
		if p.pose == "sit": rate = 1.0 / 7
		elif p.pose == "wait" or p.pose == "stand" or p.pose == "strap" or sp <= 0.25: rate = 1.0 / 4.5
		elif sp > 2.6: rate = sp / (2.3 * s)
		else: rate = sp / (1.42 * s)
		phase[i] = fmod(phase[i] + rate * dt, 1.0)
	var pl: Dictionary = state.player
	var pmov: bool = pl.get("moving", false); var psp: float = pl.get("speed", 0.0)
	var ps: float = playerPed.h / BASE_H
	phase[MAXI] = fmod(phase[MAXI] + ((psp / (2.3 * ps) if psp > 2.6 else psp / (1.42 * ps)) if pmov else 1.0 / 4.5) * dt, 1.0)
	# visible set, sorted by distance (insertion sort: frame-to-frame order barely changes)
	var m := 0
	var far2: float = TIERS.far * TIERS.far
	for i in n:
		var p: Dictionary = peds[i]
		vis[i] = 0
		if not p.active: continue
		var c := Vector3(p.x, p.y + 0.9, p.z)
		var d2 := cp.distance_squared_to(c)
		if d2 > far2: continue
		var inside := true
		for pln in planes:
			if pln.distance_to(c) > 1.1: inside = false; break
		if not inside: continue
		vis[i] = 1; dists[i] = d2
		var j := m
		while j > 0 and dists[order[j - 1]] > d2: order[j] = order[j - 1]; j -= 1
		order[j] = i; m += 1
	var nNear := 0; var nMid := 0; var nFar := 0; nBlob = 0
	var b0: PackedFloat32Array = lodBuf[0]; var b1: PackedFloat32Array = lodBuf[1]; var b2: PackedFloat32Array = lodBuf[2]
	# the player is always drawn with the near body
	_write(b0, nNear, playerPed, pl.x, pl.y, pl.z, pl.heading, "walk" if pmov else "stand", psp if pmov else 0.0, phase[MAXI], true); nNear += 1
	for k in m:
		var i := order[k]; var p: Dictionary = peds[i]; var d := sqrt(dists[i])
		if d < TIERS.near and nNear < lodMax[0]: _write(b0, nNear, p, p.x, p.y, p.z, p.heading, p.pose, p.speed, phase[i], true); nNear += 1
		elif d < TIERS.mid and nMid < lodMax[1]: _write(b1, nMid, p, p.x, p.y, p.z, p.heading, p.pose, p.speed, phase[i], true); nMid += 1
		elif nFar < lodMax[2]: _write(b2, nFar, p, p.x, p.y, p.z, p.heading, p.pose, p.speed, phase[i], true); nFar += 1
	_flush(lodMeshes[0], b0, nNear); _flush(lodMeshes[1], b1, nMid); _flush(lodMeshes[2], b2, nFar)
	RenderingServer.multimesh_set_buffer(blobMM.get_rid(), blobBuf)
	blobMM.visible_instance_count = nBlob
	# shadow proxy: everyone drawn near or mid, plus off-screen people close by (their shadows fall into view)
	nSh = 0
	if not off.has("shadow"):
		_write(shadowBuf, nSh, playerPed, pl.x, pl.y, pl.z, pl.heading, "walk" if pmov else "stand", psp if pmov else 0.0, phase[MAXI], false); nSh += 1
		for i in n:
			if nSh >= shadowMax: break
			var p: Dictionary = peds[i]
			if not p.active: continue
			if vis[i]:
				if sqrt(dists[i]) >= TIERS.mid: continue
			else:
				var dx: float = p.x - cp.x; var dz: float = p.z - cp.z
				if dx * dx + dz * dz > 144: continue
			_write(shadowBuf, nSh, p, p.x, p.y, p.z, p.heading, p.pose, p.speed, phase[i], false); nSh += 1
		_flush(shadowMM, shadowBuf, nSh)
	stats.near = nNear; stats.mid = nMid; stats.far = nFar; stats.shadow = nSh
	stats.tris = nNear * lodTris[0] + nMid * lodTris[1] + nFar * lodTris[2]; stats.shadowTris = nSh * shadowTris
	stats.lodTris = lodTris

func _flush(mm: MultiMesh, buf: PackedFloat32Array, n: int) -> void:
	RenderingServer.multimesh_set_buffer(mm.get_rid(), buf)
	mm.visible_instance_count = n

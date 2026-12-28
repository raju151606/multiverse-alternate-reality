## CARS builder owns this file: vehicle meshes, instanced and driven by sim traffic. Port of ../southpark/src/view/cars.mjs
## (same shapes, LODs and lamp rules). Reads state.cars / state.parked, never writes the sim.
##
## MATERIALS. Our own (the JS clones of tex.mat with node overrides; one each, shared by every car):
##   paint   "carPaint:aged"     carPaint's values + per-instance colour (MultiMesh colour, linear) and age
##                               (INSTANCE_CUSTOM: wear, oxidation, grime), arch grime from UV.x, dark underside
##   glass   "carGlass:tinted"   dark, Fresnel-weighted opacity so the cabin shows through
##   plastic "plasticBlack:car"  plasticBlack + cavity occlusion from UV.y (underside, wheel wells, cabin)
##   plate   "plate:numbers"     tex.mat.plate header + a number from our tex.makeSignAtlas cell (INSTANCE_CUSTOM)
##   contact / beam              shader-only (soft contact shadow quad, additive headlight pool after dusk)
## From tex.mat as they are: chrome, tire, headlight, taillight, carGlass (opaque 'dark' bucket of far LODs / low).
##
## SHAPES are generated: every kind has a side profile (roofline, beltline, sill), a plan profile (half-width) and a
## rounded cross-section; the body is lofted through stations along the length, wheel arches cut by raising the sill.
## Bumpers, grille, lamps, mirrors, seams, strips, handles, wipers, interior, bed / van details are placed against
## the lofted surface (probe()). Generic 1985–2000 period archetypes, no badges.
##
## INSTANCING / LOD: one MultiMeshInstance3D per kind per material for near cars (paint, glass, plastic, chrome; on
## low paint + dark), shared by parked and moving cars; global MultiMeshes for tyres, hubcaps, head lamps (also
## indicators and the cab roof sign), tail lamps, plates and contact shadows; far cars use a coarse body per class
## (sedan / pickup / van: paint, dark, plastic) scaled per kind, and a shared extra-far sedan. Cars are culled on the
## CPU against the camera frustum each frame; the nearest get the near LOD (cap per tier; 3 m hysteresis).
## Buffers are PackedFloat32Arrays written in place and pushed with RenderingServer.multimesh_set_buffer.
## Only paint bodies cast shadows.
extends Node3D

const TrafficLib = preload("res://sim/traffic.gd")
const KINDS := TrafficLib.KINDS
const PALETTE := TrafficLib.PALETTE

# ---------------------------------------------------------------- profiles
## Monotone cubic (Fritsch–Carlson) through keys [[u, v], ...].
class Mono:
	var xs := PackedFloat64Array()
	var ys := PackedFloat64Array()
	var m := PackedFloat64Array()
	var n := 0
	func _init(keys: Array) -> void:
		n = keys.size()
		for k in keys: xs.append(float(k[0])); ys.append(float(k[1]))
		m.resize(n)
		if n == 1: return
		var d := PackedFloat64Array()
		for i in n - 1: d.append((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]))
		m[0] = d[0]; m[n - 1] = d[n - 2]
		for i in range(1, n - 1): m[i] = 0.0 if d[i - 1] * d[i] <= 0 else (d[i - 1] + d[i]) / 2.0
		for i in n - 1:
			if d[i] == 0: m[i] = 0; m[i + 1] = 0; continue
			var a := m[i] / d[i]; var b := m[i + 1] / d[i]; var s := a * a + b * b
			if s > 9: var t := 3.0 / sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]
	func f(x: float) -> float:
		if n == 1: return ys[0]
		if x <= xs[0]: return ys[0]
		if x >= xs[n - 1]: return ys[n - 1]
		var i := 0
		while x > xs[i + 1]: i += 1
		var h := xs[i + 1] - xs[i]; var t := (x - xs[i]) / h; var t2 := t * t; var t3 := t2 * t
		return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1]

# u runs 0 (rear) → 1 (front). Heights in metres from the road. halfW is a fraction of W/2.
const SPECS_BASE := {
  "sedan": { 
    "wheelR": 0.31, "wheelZ": [1.42, -1.28], "tyreW": 0.2,
    "top": [[0, 0.9], [0.008, 0.935], [0.04, 0.962], [0.14, 0.99], [0.215, 1.0], [0.3, 1.23], [0.37, 1.365], [0.47, 1.405], [0.58, 1.39], [0.655, 1.2], [0.735, 0.975], [0.8, 0.9], [0.92, 0.835], [0.975, 0.77], [1, 0.6]],
    "belt": [[0, 0.86], [0.035, 0.915], [0.15, 0.955], [0.4, 0.94], [0.7, 0.92], [1, 0.6]],
    "sill": [[0, 0.38], [0.06, 0.27], [0.14, 0.23], [0.86, 0.23], [0.95, 0.25], [1, 0.31]],
    "halfW": [[0, 0.88], [0.025, 0.95], [0.07, 0.985], [0.3, 1], [0.72, 1], [0.9, 0.985], [0.97, 0.95], [1, 0.86]],
    "roofW": 0.74, "rRoof": 0.085, "rRocker": 0.07, "bulge": 1.012, "crown": 0.045,
    "side": [[0.315, 0.665]], "pillarB": [0.478, 0.494], "bBlack": true, "windshield": [0.582, 0.738], "backlight": [0.212, 0.372],
    "seams": [0.716, 0.486, 0.318], "hoodSeams": [0.742, 0.972], "trunkSeams": [0.208, 0.04],
    "bumper": { "y": 0.45, "h": 0.25, "d": 0.26, "mat": "paint", "strip": true, "bend": 0.09 },
    "head": [{ "x": 0.56, "y": 0.665, "w": 0.44, "h": 0.13 }], "indF": { "x": 0.8, "y": 0.655, "w": 0.13, "h": 0.1 },
    "tail": [{ "x": 0.58, "y": 0.84, "w": 0.46, "h": 0.15 }], "indR": { "x": 0.82, "y": 0.84, "w": 0.1, "h": 0.15 }, "chmsl": true,
    "grille": { "y": 0.665, "w": 0.5, "h": 0.08, "slats": 1, "mat": "plastic", "chrome": false },
    "plateR": { "y": 0.66 }, "plateF": true, "mirror": "paint", "rub": 0.5, "handle": "plastic", "antenna": -0.15,
    "cabin": [0.205, 0.745], "seats": [0.468, 0.338]
  },
  "compact": { 
    "wheelR": 0.29, "wheelZ": [1.38, -1.17], "tyreW": 0.185,
    "top": [[0, 0.8], [0.015, 0.95], [0.045, 1.06], [0.09, 1.2], [0.16, 1.335], [0.24, 1.385], [0.55, 1.39], [0.615, 1.31], [0.7, 1.08], [0.755, 0.93], [0.85, 0.84], [0.95, 0.77], [0.99, 0.72], [1, 0.62]],
    "belt": [[0, 0.75], [0.04, 0.92], [0.2, 0.94], [0.6, 0.9], [0.74, 0.88], [1, 0.5]],
    "sill": [[0, 0.35], [0.05, 0.26], [0.12, 0.22], [0.9, 0.22], [1, 0.29]],
    "halfW": [[0, 0.91], [0.03, 0.965], [0.08, 0.995], [0.5, 1], [0.88, 0.985], [0.96, 0.94], [1, 0.85]],
    "roofW": 0.76, "rRoof": 0.09, "rRocker": 0.07, "bulge": 1.01, "crown": 0.04,
    "side": [[0.17, 0.62]], "pillarB": [0.43, 0.445], "bBlack": true, "windshield": [0.598, 0.758], "backlight": [0.065, 0.24],
    "seams": [0.735, 0.44, 0.17], "hoodSeams": [0.762, 0.98], "trunkSeams": [0.03],
    "bumper": { "y": 0.46, "h": 0.27, "d": 0.24, "mat": "plastic", "strip": false, "bend": 0.08 },
    "head": [{ "x": 0.5, "y": 0.67, "w": 0.38, "h": 0.1 }], "indF": { "x": 0.74, "y": 0.66, "w": 0.1, "h": 0.08 },
    "tail": [{ "x": 0.64, "y": 0.9, "w": 0.2, "h": 0.22 }], "indR": { "x": 0.64, "y": 0.75, "w": 0.18, "h": 0.06 }, "chmsl": false,
    "grille": { "y": 0.67, "w": 0.5, "h": 0.05, "slats": 1, "mat": "plastic", "chrome": false },
    "plateR": { "y": 0.66 }, "plateF": true, "mirror": "plastic", "rub": 0.48, "handle": "plastic", "antenna": 0.72,
    "cabin": [0.06, 0.765], "seats": [0.428, 0.255]
  },
  "boxy": { 
    "wheelR": 0.3, "wheelZ": [1.5, -1.15], "tyreW": 0.19,
    "top": [[0, 0.8], [0.008, 0.925], [0.022, 0.965], [0.2, 0.985], [0.245, 0.995], [0.292, 1.3], [0.322, 1.385], [0.6, 1.395], [0.636, 1.36], [0.71, 1.025], [0.728, 0.975], [0.97, 0.905], [0.99, 0.87], [1, 0.72]],
    "belt": [[0, 0.78], [0.02, 0.935], [0.5, 0.935], [0.73, 0.925], [1, 0.7]],
    "sill": [[0, 0.34], [0.04, 0.25], [0.96, 0.25], [1, 0.32]],
    "halfW": [[0, 0.965], [0.012, 0.993], [0.5, 1], [0.988, 0.995], [1, 0.965]],
    "roofW": 0.83, "rRoof": 0.035, "rRocker": 0.03, "bulge": 1.003, "crown": 0.03,
    "side": [[0.305, 0.666]], "pillarB": [0.474, 0.494], "bBlack": false, "windshield": [0.632, 0.726], "backlight": [0.243, 0.318],
    "seams": [0.71, 0.494, 0.474, 0.31], "hoodSeams": [0.73, 0.99], "trunkSeams": [0.24, 0.02],
    "bumper": { "y": 0.44, "h": 0.17, "d": 0.2, "mat": "chrome", "strip": true, "bend": 0.02 },
    "head": [{ "x": 0.4, "y": 0.71, "w": 0.18, "h": 0.13 }, { "x": 0.61, "y": 0.71, "w": 0.18, "h": 0.13 }], "indF": { "x": 0.5, "y": 0.44, "w": 0.16, "h": 0.06, "onBumper": true },
    "tail": [{ "x": 0.56, "y": 0.78, "w": 0.42, "h": 0.17 }], "indR": { "x": 0.82, "y": 0.78, "w": 0.1, "h": 0.17 }, "chmsl": false,
    "grille": { "y": 0.71, "w": 0.55, "h": 0.15, "slats": 4, "mat": "plastic", "chrome": true },
    "plateR": { "y": 0.7 }, "plateF": true, "mirror": "chrome", "rub": 0.58, "handle": "chrome", "antenna": 0.74, "beltTrim": "chrome",
    "cabin": [0.24, 0.732], "seats": [0.47, 0.335]
  },
  "pickup": { 
    "wheelR": 0.37, "wheelZ": [1.65, -1.45], "tyreW": 0.23,
    "top": [[0, 1.2], [0.395, 1.215], [0.402, 1.62], [0.41, 1.75], [0.425, 1.79], [0.56, 1.795], [0.585, 1.745], [0.655, 1.285], [0.68, 1.22], [0.95, 1.165], [0.985, 1.1], [1, 0.98]],
    "belt": [[0, 1.18], [1, 1.17]],
    "sill": [[0, 0.56], [0.05, 0.5], [0.95, 0.48], [1, 0.56]],
    "halfW": [[0, 0.985], [0.015, 1], [0.95, 1], [0.985, 0.975], [1, 0.935]],
    "roofW": 0.82, "rRoof": 0.06, "rRocker": 0.04, "bulge": 1.0, "crown": 0.03,
    "side": [[0.43, 0.578]], "pillarB": null, "windshield": [0.583, 0.66], "backlight": [0.399, 0.412], "bed": [0.012, 0.396],
    "seams": [0.66, 0.428], "hoodSeams": [0.672, 0.985], "trunkSeams": [],
    "bumper": { "y": 0.62, "h": 0.22, "d": 0.22, "mat": "chrome", "strip": false, "bend": 0.03, "rearStep": true },
    "head": [{ "x": 0.6, "y": 0.93, "w": 0.3, "h": 0.16 }], "indF": { "x": 0.6, "y": 0.8, "w": 0.3, "h": 0.07 },
    "tail": [{ "x": 0.9, "y": 1.02, "w": 0.09, "h": 0.34, "corner": true }], "indR": null, "chmsl": true,
    "grille": { "y": 0.93, "w": 0.8, "h": 0.2, "slats": 4, "mat": "plastic", "chrome": true },
    "plateR": { "y": 0.62, "onBumper": true }, "plateF": true, "mirror": "chrome", "rub": 0, "handle": "chrome", "antenna": 0.7,
    "cabin": [0.398, 0.668], "seats": [0.432], "bench": true
  },
  "van": { 
    "wheelR": 0.34, "wheelZ": [1.6, -1.15], "tyreW": 0.22,
    "top": [[0, 1.95], [0.01, 2.05], [0.035, 2.09], [0.7, 2.1], [0.74, 2.04], [0.8, 1.5], [0.812, 1.36], [0.92, 1.22], [0.985, 1.12], [1, 0.98]],
    "belt": [[0, 1.2], [1, 1.2]],
    "sill": [[0, 0.46], [0.04, 0.41], [0.96, 0.41], [1, 0.48]],
    "halfW": [[0, 0.975], [0.015, 0.997], [0.96, 1], [0.99, 0.96], [1, 0.92]],
    "roofW": 0.9, "rRoof": 0.09, "rRocker": 0.05, "bulge": 1.004, "crown": 0.03,
    "side": [[0.645, 0.792]], "pillarB": null, "windshield": [0.735, 0.812], "backlight": null,
    "seams": [0.795, 0.64, 0.63, 0.4], "hoodSeams": [0.82, 0.99], "trunkSeams": [], "tallSeams": [0.63, 0.4],
    "bumper": { "y": 0.56, "h": 0.22, "d": 0.22, "mat": "plastic", "strip": false, "bend": 0.03 },
    "head": [{ "x": 0.62, "y": 0.93, "w": 0.3, "h": 0.18 }], "indF": { "x": 0.85, "y": 0.93, "w": 0.09, "h": 0.16 },
    "tail": [{ "x": 0.9, "y": 1.05, "w": 0.1, "h": 0.42, "corner": true }], "indR": null, "chmsl": true, "rearWindows": true,
    "grille": { "y": 0.93, "w": 0.86, "h": 0.16, "slats": 3, "mat": "plastic", "chrome": false },
    "plateR": { "y": 0.62, "onBumper": true }, "plateF": true, "mirror": "plastic", "rub": 0, "handle": "plastic", "antenna": 0,
    "cabin": [0.64, 0.815], "seats": [0.662]
  }
}

const FAR_CLASS := {"sedan": "sedan", "compact": "sedan", "boxy": "sedan", "cab": "sedan", "pickup": "pickup", "van": "van"}
const TIER := {
	"high":   {"stations": 30, "arch": 7, "wheelSeg": 16, "near": 40, "nearDist": 42.0, "midDist": 115.0, "farDist": 520.0},
	"medium": {"stations": 24, "arch": 6, "wheelSeg": 14, "near": 26, "nearDist": 30.0, "midDist": 85.0, "farDist": 420.0},
	"low":    {"stations": 16, "arch": 4, "wheelSeg": 10, "near": 12, "nearDist": 18.0, "midDist": 60.0, "farDist": 320.0},
}
const AGE := {"sedan": 0.35, "compact": 0.4, "boxy": 0.85, "pickup": 0.7, "van": 0.45, "cab": 0.4}
const PLATES := ["2MPK417", "3BTW809", "1RJE552", "4CFX230", "2XKL691", "3HNA174", "1VZD388", "4KMW065",
	"2DSR913", "3LGP527", "1TXC746", "4AWN182", "2GHY350", "3PEV628", "1MKF094", "4RDT471"]

static func specs() -> Dictionary:
	var S: Dictionary = SPECS_BASE.duplicate(true)
	var cab: Dictionary = S.sedan.duplicate(true)
	cab.bumper.mat = "paint"; cab.bumper.strip = true; cab["roofLight"] = true; cab.mirror = "chrome"
	S["cab"] = cab
	return S

static func prepSpec(S: Dictionary, kind: String) -> Dictionary:
	var sp: Dictionary = S[kind].duplicate(true)
	var k: Dictionary = KINDS[kind]
	sp.kind = kind; sp.L = k.L; sp.W = k.W; sp.H = k.H
	sp.fTop = Mono.new(sp.top); sp.fBelt = Mono.new(sp.belt); sp.fSill = Mono.new(sp.sill); sp.fHalf = Mono.new(sp.halfW)
	sp.archR = sp.wheelR + 0.075
	var roofTop := -INF
	for t in sp.top: roofTop = maxf(roofTop, t[1])
	sp.ghFull = roofTop - sp.fBelt.f(0.5)
	sp.track = k.W / 2.0 - 0.035 - sp.tyreW / 2.0
	for key in ["side", "pillarB", "windshield", "backlight", "bed", "seams", "hoodSeams", "trunkSeams", "tallSeams", "seats", "cabin"]:
		if not sp.has(key): sp[key] = null
	for key in ["bBlack", "roofLight", "chmsl", "rearWindows", "bench"]:
		if not sp.has(key) or sp[key] == null: sp[key] = false
	if not sp.has("beltTrim"): sp.beltTrim = ""
	return sp

class Sec:
	var p: Array = []     # [[x, y, tag]]
	var arch := false
	var gh := 0.0
	var yS := 0.0
	var yB := 0.0
	var yT := 0.0
	var w := 0.0

## Half cross-section at u: [[x, y, tag]] from the underbody centre round to the roof centre. tag = segment class.
static func section(sp: Dictionary, u: float) -> Sec:
	var W2: float = sp.W / 2.0; var z: float = (u - 0.5) * sp.L
	var yT: float = sp.fTop.f(u)
	var yB: float = minf(sp.fBelt.f(u), yT - sp.crown)
	var yS: float = sp.fSill.f(u); var arch := false
	var archR: float = sp.archR; var wheelR: float = sp.wheelR
	for wz in sp.wheelZ:
		var dz: float = z - wz
		if absf(dz) < archR:
			var ya := wheelR + sqrt(archR * archR - dz * dz)
			if ya > yS: yS = ya; arch = true
	yS = minf(yS, yB - 0.08)
	var w: float = sp.fHalf.f(u) * W2
	var gh := maxf(0.0, yT - yB); var tg: float = minf(1.0, gh / sp.ghFull)
	var wg: float = w * 0.955 + (sp.roofW * W2 - w * 0.955) * tg
	var rr: float = minf(sp.rRoof, gh * 0.4 + 0.006); var rk: float = sp.rRocker; var b: float = sp.bulge
	var s := Sec.new()
	s.p = [[0.0, yS + 0.05, "under"], [w * 0.8, yS, "rocker"], [w - rk * 0.45, yS + rk * 0.25, "lower"], [w, yS + rk, "lower"],
		[w * b, yS + (yB - yS) * 0.55, "lower"], [w * (1 + (b - 1) * 0.4), yB - 0.045, "lower"], [w * 0.992, yB, "crease"],
		[w * 0.992, yB, "shoulder"], [w * 0.958, yB + minf(0.014, gh * 0.3), "win"], [wg, yT - rr, "edge"],
		[wg - rr * 0.42, yT - rr * 0.1, "roof"], [wg * 0.55, yT - minf(0.022, gh * 0.06), "roof"], [0.0, yT, ""]]
	s.arch = arch; s.gh = gh; s.yS = yS; s.yB = yB; s.yT = yT; s.w = w
	return s

const FAR_RING := [0, 3, 5, 6, 7, 8, 9, 11, 12]
static func inRange(u: float, r) -> bool:
	return r != null and u > r[0] and u < r[1]

## Is (x, y) (x ≥ 0) inside the half cross-section polygon?
static func insideSec(sec: Sec, x: float, y: float) -> bool:
	var c := false
	var P: Array = sec.p
	var j := P.size() - 1
	for i in P.size():
		var xi: float = P[i][0]; var yi: float = P[i][1]; var xj: float = P[j][0]; var yj: float = P[j][1]
		if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi: c = not c
		j = i
	return c

## z of the body surface at (x, y) seen from the front (end = 1) or rear (end = −1); NAN if the ray misses.
## (JS scans 600 stations; here 150 and a bisection, same answer to < 1 mm)
static func probeZ(sp: Dictionary, x: float, y: float, end: int) -> float:
	var N := 150
	var prevU := 1.0 if end > 0 else 0.0
	for i in N + 1:
		var u: float = 1.0 - float(i) / N if end > 0 else float(i) / N
		if insideSec(section(sp, u), absf(x), y):
			if i == 0: return (u - 0.5) * sp.L
			var a := prevU; var b := u    # a outside, b inside
			for k in 8:
				var mid := (a + b) / 2.0
				if insideSec(section(sp, mid), absf(x), y): b = mid
				else: a = mid
			return (b - 0.5) * sp.L
		prevU = u
	return NAN

## Surface point + outward normal at (x, y) on the front/rear face (null if missed).
static func probe(sp: Dictionary, x: float, y: float, end: int):
	var z := probeZ(sp, x, y, end)
	if is_nan(z): return null
	var e := 0.03
	var zx0 := probeZ(sp, x - e, y, end); if is_nan(zx0): zx0 = z
	var zx1 := probeZ(sp, x + e, y, end); if is_nan(zx1): zx1 = z
	var zy0 := probeZ(sp, x, y - e, end); if is_nan(zy0): zy0 = z
	var zy1 := probeZ(sp, x, y + e, end); if is_nan(zy1): zy1 = z
	var gx := (zx1 - zx0) / (2 * e); var gy := (zy1 - zy0) / (2 * e)
	var n := Vector3(-gx, -gy, 1) if end > 0 else Vector3(gx, gy, -1)
	return {"x": x, "y": y, "z": z, "n": n.normalized()}

## Half-width of the body side at (u, y), or NAN.
static func sideX(sp: Dictionary, u: float, y: float) -> float:
	var sec := section(sp, u)
	var best := NAN
	for i in sec.p.size() - 1:
		var x0: float = sec.p[i][0]; var y0: float = sec.p[i][1]; var x1: float = sec.p[i + 1][0]; var y1: float = sec.p[i + 1][1]
		if (y0 - y) * (y1 - y) <= 0 and y0 != y1:
			var x := x0 + (x1 - x0) * (y - y0) / (y1 - y0)
			if is_nan(best) or x > best: best = x
	return best

static func orf(v: float, alt: float) -> float:
	return alt if is_nan(v) else v

# ---------------------------------------------------------------- geometry assembly
## Triangle buckets per material. Vertices are [x, y, z, nx, ny, nz, u, v] in three.js winding (CCW = front);
## tri() writes them in Godot's order (CW = front). UV is data: x = arch-grime mask (paint), y = cavity (plastic).
class Builder:
	var geo := {}
	var remap := {}
	func _init(rm := {}) -> void: remap = rm
	func bucket(name: String) -> Dictionary:
		if remap.has(name): name = remap[name]
		if not geo.has(name): geo[name] = {"pos": PackedVector3Array(), "nor": PackedVector3Array(), "uv": PackedVector2Array()}
		return geo[name]
	func tri(b: Dictionary, a: Array, c: Array, d: Array) -> void:
		for p in [a, d, c]:
			b.pos.append(Vector3(p[0], p[1], p[2])); b.nor.append(Vector3(p[3], p[4], p[5])); b.uv.append(Vector2(p[6], p[7]))
	func triV(b: Dictionary, p0: Vector3, p1: Vector3, p2: Vector3, n0: Vector3, n1: Vector3, n2: Vector3, uv: Vector2) -> void:
		b.pos.append(p0); b.pos.append(p2); b.pos.append(p1)
		b.nor.append(n0); b.nor.append(n2); b.nor.append(n1)
		b.uv.append(uv); b.uv.append(uv); b.uv.append(uv)
	## Box placed at p with its +Z along n (or rotated), then rotX, rotZ, rotY (three.js order). Corner radii are
	## not modelled (plain box). occ → uv.y.
	func box(name: String, w: float, h: float, d: float, p: Array, o := {}) -> void:
		var basis := Basis.IDENTITY
		if o.has("n"):
			var n: Vector3 = o.n.normalized()
			if n.distance_to(Vector3(0, 0, -1)) < 1e-6: basis = Basis(Vector3.UP, PI)
			elif n.distance_to(Vector3(0, 0, 1)) > 1e-6: basis = Basis(Quaternion(Vector3(0, 0, 1), n))
		if o.get("rotX", 0.0): basis = Basis(Vector3.RIGHT, o.rotX) * basis
		if o.get("rotZ", 0.0): basis = Basis(Vector3.BACK, o.rotZ) * basis
		if o.get("rotY", 0.0): basis = Basis(Vector3.UP, o.rotY) * basis
		var t := Vector3(p[0], p[1], p[2])
		var hx := w / 2.0; var hy := h / 2.0; var hz := d / 2.0
		var uv := Vector2(0, o.get("occ", 0.0))
		var b := bucket(name)
		# faces: normal, then two in-plane axes (u, v) with u × v = normal
		for f in [[Vector3(1, 0, 0), Vector3(0, 0, -1), Vector3(0, 1, 0)], [Vector3(-1, 0, 0), Vector3(0, 0, 1), Vector3(0, 1, 0)],
				[Vector3(0, 1, 0), Vector3(1, 0, 0), Vector3(0, 0, -1)], [Vector3(0, -1, 0), Vector3(1, 0, 0), Vector3(0, 0, 1)],
				[Vector3(0, 0, 1), Vector3(1, 0, 0), Vector3(0, 1, 0)], [Vector3(0, 0, -1), Vector3(-1, 0, 0), Vector3(0, 1, 0)]]:
			var n: Vector3 = f[0]; var ua: Vector3 = f[1]; var va: Vector3 = f[2]
			var ext := Vector3(hx, hy, hz)
			var c: Vector3 = n * ext; var U: Vector3 = ua * ext; var V: Vector3 = va * ext
			var q := [c - U - V, c + U - V, c + U + V, c - U + V]
			var nn := basis * n
			for k in 4: q[k] = basis * q[k] + t
			triV(b, q[0], q[1], q[2], nn, nn, nn, uv); triV(b, q[0], q[2], q[3], nn, nn, nn, uv)
	func finish() -> Dictionary:
		var out := {}
		for name in geo:
			var b: Dictionary = geo[name]
			if b.pos.is_empty(): continue
			var arr := []; arr.resize(Mesh.ARRAY_MAX)
			arr[Mesh.ARRAY_VERTEX] = b.pos; arr[Mesh.ARRAY_NORMAL] = b.nor; arr[Mesh.ARRAY_TEX_UV] = b.uv
			var m := ArrayMesh.new()
			m.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arr)
			out[name] = {"mesh": m, "tris": b.pos.size() / 3}
		geo.clear()   # no CPU copies kept after upload
		return out

static func cross3(a: Vector3, b: Vector3, c: Vector3) -> Vector3:
	return (b - a).cross(c - a)

## Loft the body of a spec into material buckets.
static func loftBody(B: Builder, sp: Dictionary, stations: int, arch: int, far := false, xfar := false, interior := false) -> void:
	var us: Array = []
	for i in stations + 1: us.append(float(i) / stations)
	for wz in sp.wheelZ:
		for k in arch * 2 + 1:
			var z: float = wz + sp.archR * cos(PI * k / (arch * 2)); us.append(z / sp.L + 0.5)
	var keys: Array = []
	if xfar:
		keys.append_array(sp.windshield)
		if sp.backlight != null: keys.append_array(sp.backlight)
	else:
		for r in sp.side: keys.append_array(r)
		for a in [sp.pillarB, sp.windshield, sp.backlight, sp.bed]:
			if a != null: keys.append_array(a)
		for t in sp.top: keys.append(float(t[0]))
	for k in keys: us.append(float(k))
	us.sort()
	var U: Array = []
	for i in us.size():
		var u: float = us[i]
		if u >= 0 and u <= 1 and (i == 0 or u - us[i - 1] > (0.02 if far else 0.003)): U.append(u)
	if U.back() < 1: U.append(1.0)
	var secs: Array = []
	for u in U:
		var s := section(sp, u)
		if far:
			var r: Array = []
			for i in FAR_RING: r.append(s.p[i].duplicate())
			for k in range(2, r.size() - 1):
				if r[k][1] < r[k - 1][1] + 0.004 and r[k][2] != "roof": r[k][1] = r[k - 1][1] + 0.004
			s.p = r
		secs.append(s)
	var nH: int = secs[0].p.size()
	var nR := nH * 2 - 2
	var NU := U.size()
	var P: Array = []   # [i] -> PackedVector3Array(nR)
	for i in NU:
		var z: float = (U[i] - 0.5) * sp.L
		var a := PackedVector3Array(); a.resize(nR)
		for j in nR:
			var q: Array = secs[i].p[j] if j < nH else secs[i].p[nR - j]
			a[j] = Vector3(q[0] if j < nH else -q[0], q[1], z)
		P.append(a)
	var halfSeg := func(j: int) -> int: return j if j < nH - 1 else nR - 1 - j
	# smooth normals over the whole grid (area-weighted, degenerate quads add nothing)
	var N: Array = []
	for i in NU:
		var a: Array = []; a.resize(nR); a.fill(Vector3.ZERO); N.append(a)
	for i in NU - 1:
		for j in nR:
			var j1 := (j + 1) % nR
			if far and secs[i].p[halfSeg.call(j)][2] == "under": continue
			var n: Vector3 = cross3(P[i][j], P[i][j1], P[i + 1][j]) + cross3(P[i + 1][j], P[i][j1], P[i + 1][j1])
			N[i][j] += n; N[i + 1][j] += n; N[i][j1] += n; N[i + 1][j1] += n
	for i in NU:
		for j in nR:
			var n: Vector3 = N[i][j]
			N[i][j] = n.normalized() if n.length() > 0 else Vector3.ZERO
	var archMask := func(y: float, z: float) -> float:
		var mm := 0.0
		for wz in sp.wheelZ:
			var d := sqrt((z - wz) * (z - wz) + (y - sp.wheelR) * (y - sp.wheelR))
			mm = maxf(mm, 1.0 - minf(1.0, maxf(0.0, (d - sp.archR + 0.02) / 0.25)))
		return mm
	var V := func(i: int, j: int) -> Array:
		var p: Vector3 = P[i][j]; var n: Vector3 = N[i][j]
		return [p.x, p.y, p.z, n.x, n.y, n.z, 0.0 if far else archMask.call(p.y, p.z), 0.0]
	var inset := func(i: int, j: int) -> Array:
		var p: Vector3 = P[i][j]; var n: Vector3 = N[i][j]; var d := 0.04
		return [p.x - n.x * d, p.y - n.y * d, p.z - n.z * d, -n.x, -n.y, -n.z, 0.0, 0.7]
	for i in NU - 1:
		var um: float = (U[i] + U[i + 1]) / 2.0
		var secA: Sec = secs[i]; var secB: Sec = secs[i + 1]
		var isArch := secA.arch or secB.arch; var gh := minf(secA.gh, secB.gh)
		var inSide := false
		for r in sp.side: inSide = inSide or inRange(um, r)
		for j in nR:
			var hs: int = halfSeg.call(j); var tag: String = secA.p[hs][2]
			if tag == "crease": continue
			var mat := "paint"
			if tag == "under": mat = "plastic"
			elif not far and isArch and (tag == "rocker" or (tag == "lower" and hs <= 2)): mat = "plastic"   # wheel well
			elif tag == "win" and gh > 0.12 and (inSide or (sp.bBlack and inRange(um, sp.pillarB))): mat = "glass"
			elif tag == "roof" and (inRange(um, sp.windshield) or inRange(um, sp.backlight)): mat = "glass"
			if sp.bed != null and inRange(um, sp.bed) and (tag == "edge" or tag == "roof"): continue   # open pickup bed
			if far and mat == "glass": mat = "dark"
			var j1 := (j + 1) % nR
			var a: Array = V.call(i, j); var b: Array = V.call(i + 1, j); var c: Array = V.call(i, j1); var d: Array = V.call(i + 1, j1)
			if far and tag == "under":
				for q in [a, b, c, d]: q[3] = 0.0; q[4] = -1.0; q[5] = 0.0
			if far and tag == "lower":
				for q in [a, b, c, d]:
					var nx: float = signf(q[0]) * maxf(0.5, absf(q[3])); var l := sqrt(nx * nx + q[5] * q[5])
					if l == 0: l = 1.0
					q[3] = nx / l; q[4] = 0.0; q[5] = q[5] / l
			if mat == "plastic":
				a[7] = 1.0; b[7] = 1.0; c[7] = 1.0; d[7] = 1.0
			var area: float = cross3(P[i][j], P[i + 1][j], P[i][j1]).length() + cross3(P[i + 1][j], P[i + 1][j1], P[i][j1]).length()
			if area < 1e-7: continue
			var bk := B.bucket(mat)
			B.tri(bk, a, c, b); B.tri(bk, b, c, d)
			if interior and mat != "glass" and um > sp.cabin[0] and um < sp.cabin[1]:
				var ib := B.bucket("plastic")
				var ia: Array = inset.call(i, j); var ibb: Array = inset.call(i + 1, j); var ic: Array = inset.call(i, j1); var id: Array = inset.call(i + 1, j1)
				B.tri(ib, ia, ibb, ic); B.tri(ib, ibb, id, ic)
	if interior:
		for e in [[sp.cabin[0], 1.0], [sp.cabin[1], -1.0]]:
			var uc: float = e[0]; var nz: float = e[1]
			var i := 0
			while i + 1 < NU and U[i + 1] <= uc: i += 1
			var r: Array = []
			var cx := 0.0; var cy := 0.0
			for j in nR: var q: Array = inset.call(i, j); r.append(q); cx += q[0]; cy += q[1]
			cx /= nR; cy /= nR
			var ib := B.bucket("plastic")
			for j in nR:
				var p: Array = r[j]; var q: Array = r[(j + 1) % nR]
				var A := [p[0], p[1], p[2], 0.0, 0.0, nz, 0.0, 0.7]; var Bq := [q[0], q[1], q[2], 0.0, 0.0, nz, 0.0, 0.7]; var C := [cx, cy, p[2], 0.0, 0.0, nz, 0.0, 0.7]
				if nz > 0: B.tri(ib, A, Bq, C)
				else: B.tri(ib, A, C, Bq)
	# end caps (flat): rear (u=0) faces −Z, front (u=1) faces +Z
	for e in [[0, -1.0], [NU - 1, 1.0]]:
		var i: int = e[0]; var nz: float = e[1]
		var r: PackedVector3Array = P[i]
		var cx := 0.0; var cy := 0.0
		for p in r: cx += p.x; cy += p.y
		cx /= r.size(); cy /= r.size()
		var bk := B.bucket("paint")
		for j in nR:
			var p: Vector3 = r[j]; var q: Vector3 = r[(j + 1) % nR]
			var A := [p.x, p.y, p.z, 0.0, 0.0, nz, 0.0, 0.0]; var Bq := [q.x, q.y, q.z, 0.0, 0.0, nz, 0.0, 0.0]; var C := [cx, cy, p.z, 0.0, 0.0, nz, 0.0, 0.0]
			if nz > 0: B.tri(bk, A, Bq, C)
			else: B.tri(bk, A, C, Bq)

## Ribbon across the body at station u, from half-ring index j0 to j1, on both sides.
static func seamRibbon(B: Builder, sp: Dictionary, u: float, j0: int, j1: int, width := 0.0055, lift := 0.003, mat := "plastic") -> void:
	var sec := section(sp, u)
	var z: float = (u - 0.5) * sp.L
	var pts: Array = []
	for j in range(j0, j1 + 1): pts.append(sec.p[j])
	var bk := B.bucket(mat)
	for sx in [1.0, -1.0]:
		for k in pts.size() - 1:
			var x0: float = pts[k][0]; var y0: float = pts[k][1]; var x1: float = pts[k + 1][0]; var y1: float = pts[k + 1][1]
			var dx := x1 - x0; var dy := y1 - y0; var l := sqrt(dx * dx + dy * dy)
			if l < 1e-4: continue
			var nx := dy / l; var ny := -dx / l
			var A := [sx * (x0 + nx * lift), y0 + ny * lift]; var C := [sx * (x1 + nx * lift), y1 + ny * lift]
			var v := func(p: Array, dz: float) -> Array: return [p[0], p[1], z + dz, sx * nx, ny, 0.0, 0.0, 0.0]
			if sx > 0: B.tri(bk, v.call(A, -width), v.call(C, -width), v.call(A, width)); B.tri(bk, v.call(C, -width), v.call(C, width), v.call(A, width))
			else: B.tri(bk, v.call(A, -width), v.call(A, width), v.call(C, -width)); B.tri(bk, v.call(C, -width), v.call(A, width), v.call(C, width))

## Longitudinal strip along the body side at height y between u0 and u1 (skips where the side is missing).
static func sideStrip(B: Builder, sp: Dictionary, u0: float, u1: float, y: float, h: float, mat := "plastic", proud := 0.012, steps := 14) -> void:
	var prev = null
	var bk := B.bucket(mat)
	for k in steps + 1:
		var u := u0 + (u1 - u0) * k / steps
		var sec := section(sp, u)
		var ok := y - h / 2 > sec.yS + 0.04 and y + h / 2 < sec.yB
		var x := sideX(sp, u, y) if ok else NAN
		var cur = null if is_nan(x) else Vector2(x + proud, (u - 0.5) * sp.L)
		if prev != null and cur != null:
			for sx in [1.0, -1.0]:
				var p := func(q: Vector2, yy: float, ny: float) -> Array: return [sx * q.x, yy, q.y, sx * 0.97, ny, 0.0, 0.0, 0.0]
				var a: Array = p.call(prev, y - h / 2, -0.2); var b: Array = p.call(cur, y - h / 2, -0.2); var c: Array = p.call(prev, y + h / 2, 0.2); var d: Array = p.call(cur, y + h / 2, 0.2)
				if sx > 0: B.tri(bk, a, c, b); B.tri(bk, b, c, d)
				else: B.tri(bk, a, b, c); B.tri(bk, b, d, c)
				var e: Array = p.call(Vector2(prev.x - proud, prev.y), y + h / 2, 1.0); var f: Array = p.call(Vector2(cur.x - proud, cur.y), y + h / 2, 1.0)
				if sx > 0: B.tri(bk, c, e, d); B.tri(bk, d, e, f)
				else: B.tri(bk, c, d, e); B.tri(bk, d, f, e)
		prev = cur

## Bumper-style bar: a rounded rectangle swept across the width along z = −bend·(x/halfW)². Faces +Z (end 1) / −Z.
static func bentBar(B: Builder, mat: String, halfW: float, h: float, d: float, r: float, bend: float, cy: float, cz: float, end: int, steps := 12, corner := 3) -> void:
	var prof: Array = []
	var rr := minf(r, minf(h / 2 - 1e-3, d / 2 - 1e-3))
	var cs := [[d / 2 - rr, h / 2 - rr, 0.0], [-d / 2 + rr, h / 2 - rr, PI / 2], [-d / 2 + rr, -h / 2 + rr, PI], [d / 2 - rr, -h / 2 + rr, 1.5 * PI]]
	for c in cs:
		for k in corner + 1:
			var a: float = c[2] + (PI / 2) * k / corner
			prof.append([c[0] + cos(a) * rr, c[1] + sin(a) * rr, cos(a), sin(a)])
	var path: Array = []
	for k in steps + 1:
		var x := -halfW + 2 * halfW * k / steps; var t := x / halfW
		var dz := -bend * t * t; var slope := -2 * bend * t / halfW
		var ln := sqrt(1 + slope * slope)
		path.append([x, dz, 1 / ln, slope / ln])
	var bk := B.bucket(mat)
	var Pf := func(pi: int, k: int) -> Array:
		var q: Array = path[k]; var pr: Array = prof[pi]
		var nxp: float = -q[3]; var nzp: float = q[2]
		var x: float = q[0] + nxp * pr[0]; var z: float = q[1] + nzp * pr[0]
		var px := x if end > 0 else -x; var pzz := z if end > 0 else -z
		var nx: float = nxp * pr[2]; var nzz: float = nzp * pr[2]
		return [px, cy + pr[1], cz + pzz, nx if end > 0 else -nx, pr[3], nzz if end > 0 else -nzz, 0.0, 0.0]
	for k in steps:
		for pi in prof.size():
			var p1 := (pi + 1) % prof.size()
			var a: Array = Pf.call(pi, k); var b: Array = Pf.call(pi, k + 1); var c: Array = Pf.call(p1, k); var dd: Array = Pf.call(p1, k + 1)
			B.tri(bk, a, b, c); B.tri(bk, b, dd, c)
	for k in [0, steps]:
		var sgn := -1.0 if k == 0 else 1.0
		var ctr: Array = Pf.call(0, k).duplicate(); ctr[1] = cy; ctr[2] = cz + (path[k][1] if end > 0 else -path[k][1])
		var n := Vector3(sgn * path[k][2], 0, sgn * path[k][3]) if end > 0 else Vector3(-sgn * path[k][2], 0, -sgn * path[k][3])
		for pi in prof.size():
			var a: Array = Pf.call(pi, k); var b: Array = Pf.call((pi + 1) % prof.size(), k)
			var v := func(q: Array) -> Array: return [q[0], q[1], q[2], n.x, n.y, n.z, 0.0, 0.0]
			if sgn > 0: B.tri(bk, v.call(ctr), v.call(a), v.call(b))
			else: B.tri(bk, v.call(ctr), v.call(b), v.call(a))

static func cylinderX(B: Builder, mat: String, r: float, w: float, cx: float, cy: float, cz: float, seg: int, sx: float) -> void:
	# open cylinder along X plus the outer disc (far-LOD wheels)
	var bk := B.bucket(mat)
	for k in seg:
		var a0 := TAU * k / seg; var a1 := TAU * (k + 1) / seg
		var p := func(a: float, x: float) -> Vector3: return Vector3(cx + x, cy + sin(a) * r, cz + cos(a) * r)
		var n0 := Vector3(0, sin(a0), cos(a0)); var n1 := Vector3(0, sin(a1), cos(a1))
		var A: Vector3 = p.call(a0, -w / 2); var Bv: Vector3 = p.call(a1, -w / 2); var C: Vector3 = p.call(a0, w / 2); var D: Vector3 = p.call(a1, w / 2)
		B.tri(bk, [A.x, A.y, A.z, n0.x, n0.y, n0.z, 0.0, 1.0], [C.x, C.y, C.z, n0.x, n0.y, n0.z, 0.0, 1.0], [Bv.x, Bv.y, Bv.z, n1.x, n1.y, n1.z, 0.0, 1.0])
		B.tri(bk, [Bv.x, Bv.y, Bv.z, n1.x, n1.y, n1.z, 0.0, 1.0], [C.x, C.y, C.z, n0.x, n0.y, n0.z, 0.0, 1.0], [D.x, D.y, D.z, n1.x, n1.y, n1.z, 0.0, 1.0])
		var xo := cx + sx * w / 2
		var c0: Vector3 = Vector3(xo, cy, cz); var e0 := Vector3(xo, cy + sin(a0) * r * 0.97, cz + cos(a0) * r * 0.97); var e1 := Vector3(xo, cy + sin(a1) * r * 0.97, cz + cos(a1) * r * 0.97)
		var nn := Vector3(sx, 0, 0)
		var q := [c0, e1, e0] if sx > 0 else [c0, e0, e1]
		B.tri(bk, [q[0].x, q[0].y, q[0].z, nn.x, 0.0, 0.0, 0.0, 0.0], [q[1].x, q[1].y, q[1].z, nn.x, 0.0, 0.0, 0.0, 0.0], [q[2].x, q[2].y, q[2].z, nn.x, 0.0, 0.0, 0.0, 0.0])

## Build all near-LOD body geometry for one kind. Returns {sp, geos, lamps, plates, wheels}.
static func buildKind(S: Dictionary, kind: String, tier: Dictionary, detail: bool, merge: bool) -> Dictionary:
	var sp := prepSpec(S, kind)
	var B := Builder.new({"glass": "dark", "plastic": "dark", "chrome": "dark"} if merge else {})
	var interior := not merge
	loftBody(B, sp, tier.stations if detail else roundi(tier.stations * 0.7), tier.arch, false, false, interior)
	var W2: float = sp.W / 2.0; var L2: float = sp.L / 2.0
	var matOf := func(m: String) -> String: return "paint" if m == "paint" else ("chrome" if m == "chrome" else "plastic")
	var bm: Dictionary = sp.bumper
	for end in [1, -1]:
		var yb: float = bm.y + 0.02 if end < 0 and bm.get("rearStep", false) else bm.y
		var wHalf := orf(sideX(sp, 0.97 if end > 0 else 0.03, yb), W2 * 0.95) + 0.025
		var zc: float = end * (L2 - bm.d / 2 + 0.05)
		bentBar(B, matOf.call(bm.mat), wHalf, bm.h, bm.d, minf(0.07, bm.h / 2.2), bm.bend, yb, zc, end, 12 if detail else 6, 3 if detail else 1)
		if bm.strip: bentBar(B, "plastic", wHalf * 0.96, 0.055, 0.03, 0.012, bm.bend * 0.96, yb + 0.01, end * (L2 + 0.05 + 0.008), end, 10 if detail else 5, 1)
		if bm.mat == "chrome" and detail:
			for sx in [-1, 1]: B.box("plastic", 0.06, bm.h * 1.02, bm.d * 0.9, [sx * (wHalf - 0.06), yb, zc - end * 0.02])
		if end < 0 and bm.get("rearStep", false): B.box("plastic", wHalf * 1.2, 0.02, 0.1, [0, yb + bm.h / 2 + 0.006, zc - end * 0.04])
	# grille + surround + slats
	var gr: Dictionary = sp.grille
	var gp = probe(sp, 0, gr.y, 1)
	if gp != null:
		B.box("plastic", gr.w, gr.h, 0.05, [0, gr.y, gp.z - 0.012], {"n": gp.n})
		if gr.chrome: B.box("chrome", gr.w + 0.04, gr.h + 0.04, 0.03, [0, gr.y, gp.z - 0.02], {"n": gp.n})
		if detail:
			for s in int(gr.slats):
				var y: float = gr.y - gr.h / 2 + gr.h * (s + 0.5) / gr.slats
				B.box("chrome" if gr.chrome else "plastic", gr.w * 0.96, minf(0.018, gr.h / gr.slats * 0.35), 0.02, [0, y, gp.z + 0.016], {"n": gp.n})
	# lamps on the front / rear faces (instanced globally; recorded as local transforms)
	var lamps: Array = []
	var lamp := func(type: String, x: float, y: float, w: float, h: float, end: int, onBumper: bool, corner: bool) -> void:
		var p
		if onBumper: p = {"x": x, "y": y, "z": end * (L2 + 0.05) - end * bm.bend * pow(x / W2, 2), "n": Vector3(0, 0, end)}
		elif corner:
			var z: float = end * (L2 - 0.02)
			p = {"x": signf(x) * (orf(sideX(sp, 0.99 if end > 0 else 0.01, y), W2 * 0.95) - 0.035), "y": y, "z": z, "n": Vector3(signf(x) * 0.35, 0, end)}
		else: p = probe(sp, x, y, end)
		if p == null: return
		var pn: Vector3 = p.n.normalized()
		var ny := clampf(pn.y, -0.3, 0.45)
		var n := Vector3(pn.x, ny, end).normalized()
		if type == "rev":   # clear reverse lens: a silvered reflector behind clear plastic, never emissive
			B.box("chrome", w, h, 0.03, [p.x - n.x * 0.004, p.y - n.y * 0.004, p.z - end * 0.004], {"n": n})
			B.box("plastic", w + 0.025, h + 0.025, 0.03, [p.x - n.x * 0.02, p.y - n.y * 0.02, p.z - n.z * 0.022], {"n": n})
			return
		lamps.append({"type": type, "pos": Vector3(p.x, p.y, p.z - end * 0.014), "n": n, "size": Vector3(w, h, 0.045)})
	for hd in sp.head:
		for sx in [-1, 1]: lamp.call("head", sx * hd.x, hd.y, hd.w, hd.h, 1, false, false)
	if sp.indF != null:
		for sx in [-1, 1]: lamp.call("indL" if sx > 0 else "indR", sx * sp.indF.x, sp.indF.y, sp.indF.w, sp.indF.h, 1, sp.indF.get("onBumper", false), false)
	for t in sp.tail:
		for sx in [-1, 1]:
			var g := 0.018
			var cor: bool = t.get("corner", false)
			if t.h > t.w:
				var hr: float = t.h * 0.7; var hv: float = t.h - hr - g
				lamp.call("tail", sx * t.x, t.y + (t.h - hr) / 2, t.w, hr, -1, false, cor)
				lamp.call("rev", sx * t.x, t.y - (t.h - hv) / 2, t.w, hv, -1, false, cor)
			else:
				var wr: float = t.w * 0.68; var wv: float = t.w - wr - g
				lamp.call("tail", sx * (t.x + (t.w - wr) / 2), t.y, wr, t.h, -1, false, cor)
				lamp.call("rev", sx * (t.x - (t.w - wv) / 2), t.y, wv, t.h, -1, false, cor)
	if sp.indR != null:
		for sx in [-1, 1]: lamp.call("indL" if sx > 0 else "indR", sx * sp.indR.x, sp.indR.y, sp.indR.w, sp.indR.h, -1, false, false)
	if sp.chmsl:
		if sp.backlight != null:
			var u: float = sp.backlight[0] + 0.012; var y: float = sp.fTop.f(u) + 0.01
			lamps.append({"type": "chmsl", "pos": Vector3(0, y, (u - 0.5) * sp.L), "n": Vector3(0, 0.5, -0.86), "size": Vector3(0.26, 0.04, 0.03)})
		else: lamps.append({"type": "chmsl", "pos": Vector3(0, sp.fTop.f(0.02) - 0.08, -L2), "n": Vector3(0, 0, -1), "size": Vector3(0.3, 0.05, 0.03)})
	if sp.roofLight: lamps.append({"type": "roof", "pos": Vector3(0, sp.fTop.f(0.5) + 0.125, -0.05), "n": Vector3(0, 0, 1), "size": Vector3(0.86, 0.19, 0.3)})
	if detail:
		for lp in lamps:
			if lp.type != "roof" and lp.type != "chmsl":
				var n: Vector3 = lp.n; var q: Vector3 = lp.pos
				B.box("plastic", lp.size.x + 0.025, lp.size.y + 0.025, 0.03, [q.x - n.x * 0.02, q.y - n.y * 0.02, q.z - n.z * 0.022], {"n": n})
	if sp.roofLight:
		B.box("plastic", 0.9, 0.035, 0.34, [0, sp.fTop.f(0.5) + 0.02, -0.05])
		B.box("plastic", 0.92, 0.025, 0.33, [0, sp.fTop.f(0.5) + 0.23, -0.05])
	# plates: front on the bumper, rear on the trunk lid / bumper
	var plates: Array = []
	var py: float = sp.plateR.y
	var pp = {"x": 0.0, "y": py, "z": -(L2 + 0.052), "n": Vector3(0, 0, -1)} if sp.plateR.get("onBumper", false) else probe(sp, 0, py, -1)
	if pp != null:
		plates.append({"pos": Vector3(0, py, pp.z + 0.016 * pp.n.z), "n": pp.n})
		B.box("plastic", 0.34, 0.18, 0.02, [0, py, pp.z + 0.002 * pp.n.z], {"n": pp.n})
	if sp.plateF: plates.append({"pos": Vector3(0, bm.y - 0.01, L2 + 0.052 + 0.004), "n": Vector3(0, 0, 1)})
	# mirrors at the A-pillar base
	var mu: float = sp.windshield[1] - 0.025; var mz: float = (mu - 0.5) * sp.L; var msec := section(sp, mu)
	var my := msec.yB + 0.12; var mx := msec.w * 0.99 + 0.1
	for sx in [-1, 1]:
		B.box(matOf.call(sp.mirror), 0.1, 0.13, 0.2, [sx * mx, my, mz - 0.03], {"rotY": sx * 0.12})
		B.box("plastic", 0.09, 0.05, 0.08, [sx * (mx - 0.07), my - 0.03, mz])
		if detail: B.box("glass", 0.01, 0.1, 0.16, [sx * (mx - 0.052), my, mz - 0.03], {"rotY": sx * 0.12})
	if detail:
		for u in sp.seams: seamRibbon(B, sp, u, 3, 7)
		if sp.tallSeams != null:
			for u in sp.tallSeams: seamRibbon(B, sp, u, 7, 9)
		for u in sp.hoodSeams + sp.trunkSeams: seamRibbon(B, sp, u, 7, 12, 0.0045)
		if sp.rub:
			var f: float = sp.wheelZ[0] / sp.L + 0.5; var r: float = sp.wheelZ[1] / sp.L + 0.5; var a: float = sp.archR / sp.L
			sideStrip(B, sp, r + a + 0.01, f - a - 0.01, sp.rub, 0.055, "chrome" if sp.beltTrim == "chrome" else "plastic")
			sideStrip(B, sp, f + a + 0.01, 0.985, sp.rub, 0.055, "plastic", 0.012, 4)
			sideStrip(B, sp, 0.015, r - a - 0.01, sp.rub, 0.055, "plastic", 0.012, 4)
		for rg in sp.side: sideStrip(B, sp, rg[0] + 0.003, rg[1] - 0.003, section(sp, (rg[0] + rg[1]) / 2).yB + 0.006, 0.022, "chrome" if sp.beltTrim == "chrome" else "plastic", 0.004, 10)
		var doorFronts: Array = sp.seams.slice(0, 1 if kind == "van" else 2)
		for u0 in doorFronts:
			var u: float = u0 - 0.085; var y := section(sp, u).yB - 0.07; var x := sideX(sp, u, y)
			if not is_nan(x):
				for sx in [-1, 1]: B.box(matOf.call(sp.handle), 0.025, 0.035, 0.13, [sx * (x + 0.008), y, (u - 0.5) * sp.L])
		var wu: float = sp.windshield[0] + (sp.windshield[1] - sp.windshield[0]) * 0.88; var wy: float = sp.fTop.f(wu) + 0.02; var wzz: float = (wu - 0.5) * sp.L
		for x in [-0.28, 0.3]: B.box("plastic", 0.6, 0.014, 0.025, [x, wy, wzz], {"rotY": -0.06})
		if sp.antenna:
			var u: float = sp.antenna if sp.antenna > 0 else 0.5 + sp.antenna; var z: float = (u - 0.5) * sp.L; var sec := section(sp, u)
			B.box("chrome", 0.006, 0.78, 0.006, [-sec.w * 0.9, sec.yT + 0.39, z], {"rotX": -0.08 if sp.antenna > 0 else 0.05})
	# closed underside: a flat dark pan between the wheels, arch tunnels with inner walls
	var ySill := INF
	for k in sp.sill: ySill = minf(ySill, k[1])
	ySill += 0.02
	var xp: float = sp.track - sp.tyreW / 2 - 0.03
	var z0 := -L2 + 0.35; var z1 := L2 - 0.35
	var pbk := B.bucket("plastic")
	var vv := func(x: float, z: float) -> Array: return [x, ySill, z, 0.0, -1.0, 0.0, 0.0, 1.0]
	B.tri(pbk, vv.call(-xp, z0), vv.call(xp, z0), vv.call(xp, z1)); B.tri(pbk, vv.call(-xp, z0), vv.call(xp, z1), vv.call(-xp, z1))
	for wz in sp.wheelZ:
		for sx in [-1.0, 1.0]:
			var R: float = sp.archR - 0.012; var n := 10 if detail else 6; var yc: float = sp.wheelR
			var xo: float = sx * (W2 * 0.985); var xi: float = sx * (sp.track - sp.tyreW / 2 - 0.04)
			for k in n:
				var a0 := PI * k / n; var a1 := PI * (k + 1) / n
				var y0: float = yc + sin(a0) * R; var zz0: float = wz + cos(a0) * R; var y1: float = yc + sin(a1) * R; var zz1: float = wz + cos(a1) * R
				var vt := func(x: float, y: float, z: float, a: float) -> Array: return [x, y, z, 0.0, -sin(a), -cos(a), 0.0, 1.0]
				var A: Array = vt.call(xo, y0, zz0, a0); var Bv: Array = vt.call(xi, y0, zz0, a0); var C: Array = vt.call(xo, y1, zz1, a1); var D: Array = vt.call(xi, y1, zz1, a1)
				if sx > 0: B.tri(pbk, A, C, Bv); B.tri(pbk, Bv, C, D)
				else: B.tri(pbk, A, Bv, C); B.tri(pbk, Bv, D, C)
				var w := func(x: float, y: float, z: float) -> Array: return [x, y, z, sx, 0.0, 0.0, 0.0, 1.0]
				if sx > 0: B.tri(pbk, w.call(xi, yc - 0.06, wz), w.call(xi, y1, zz1), w.call(xi, y0, zz0))
				else: B.tri(pbk, w.call(xi, yc - 0.06, wz), w.call(xi, y0, zz0), w.call(xi, y1, zz1))
	# cabin interior (seen through the glass): dash, seat backs with headrests, steering wheel
	if interior:
		var bk := "plastic"
		var wsU: float = sp.windshield[1]; var secW := section(sp, wsU - 0.02)
		var inner := func(u: float) -> float: return section(sp, u).w * 0.93 - 0.08
		var yFloor := ySill - 0.02 + 0.1
		var zd: float = (wsU - 0.5) * sp.L - 0.3; var wd: float = inner.call(wsU - 0.03)
		B.box(bk, wd * 2, 0.2, 0.5, [0, secW.yB - 0.04, zd], {"occ": 0.5})
		B.box(bk, 0.5, 0.07, 0.22, [wd * 0.45, secW.yB + 0.08, zd - 0.12], {"occ": 0.5})
		if detail:   # steering wheel (a flat ring of 8 boxes; +X is the car's left, left-hand drive)
			for k in 8:
				var a := TAU * k / 8.0
				var c := Vector3(wd * 0.45, secW.yB + 0.02, zd - 0.38) + Basis(Vector3.RIGHT, -0.45) * Vector3(cos(a) * 0.19, sin(a) * 0.19, 0)
				B.box(bk, 0.15, 0.04, 0.04, [c.x, c.y, c.z], {"rotZ": a + PI / 2, "rotX": -0.45, "occ": 0.5})
		for row in sp.seats.size():
			var u: float = sp.seats[row]
			var sec := section(sp, u); var z: float = (u - 0.5) * sp.L; var wi: float = inner.call(u)
			var yTop := minf(sec.yB + 0.27, sec.yT - 0.34); var yCush := maxf(yFloor + 0.28, sec.yB - 0.38)
			var h := yTop - yCush; var tilt := 0.22
			var backs: Array = [[wi * 0.5, wi * 0.86]] if row == 0 and not sp.bench else [[0.0, wi * 1.9]]
			for bw in backs:
				var xc: float = bw[0]; var w: float = bw[1]
				for sx in ([-1.0, 1.0] if xc != 0 else [1.0]):
					B.box(bk, w, h, 0.14, [sx * xc, yCush + h / 2, z], {"rotX": -tilt, "occ": 0.6})
					B.box(bk, w, 0.12, 0.5, [sx * xc, yCush, z + 0.24], {"occ": 0.6})
					var heads: Array = [0.0] if xc != 0 else ([-wi * 0.5, wi * 0.5] if row == 0 else [-wi * 0.55, wi * 0.55])
					for hx in heads: B.box(bk, 0.26, 0.17, 0.11, [sx * xc + hx, yTop + 0.1, z - sin(tilt) * h / 2 - 0.02], {"occ": 0.6})
	# pickup bed
	if sp.bed != null:
		var bz0: float = (sp.bed[0] - 0.5) * sp.L; var bz1: float = (sp.bed[1] - 0.5) * sp.L; var zl := bz1 - bz0; var zc := (bz0 + bz1) / 2
		var sec := section(sp, (sp.bed[0] + sp.bed[1]) / 2); var xi := sec.w * 0.955 - 0.035; var yF := 0.95; var yR := sec.yT
		B.box("plastic", xi * 2, 0.03, zl, [0, yF, zc])
		for sx in [-1, 1]: B.box("paint", 0.04, yR - yF, zl, [sx * xi, (yF + yR) / 2, zc])
		B.box("paint", xi * 2, yR - yF + 0.02, 0.05, [0, (yF + yR) / 2, bz1 - 0.01])
		B.box("paint", xi * 2, yR - yF, 0.05, [0, (yF + yR) / 2, bz0 + 0.02])
		var rz: float = sp.wheelZ[1]
		for sx in [-1, 1]: B.box("plastic", 0.26, 0.24, sp.archR * 2, [sx * (xi - 0.15), yF + 0.12, rz])
		B.box("chrome", 0.22, 0.05, 0.03, [0, 1.08, -L2 - 0.004])
		seamRibbon(B, sp, 0.012, 7, 9)
	# van: rear door windows, centre seam, handle
	if sp.rearWindows:
		for sx in [-1, 1]:
			var p = probe(sp, sx * 0.45, 1.6, -1)
			if p != null: B.box("glass", 0.66, 0.46, 0.03, [p.x, p.y, p.z + 0.006], {"n": p.n})
		B.box("plastic", 0.014, 1.55, 0.012, [0, 1.25, -L2 - 0.004])
		B.box("chrome", 0.16, 0.04, 0.03, [0.12, 1.15, -L2 - 0.01])
	var wheels: Array = []
	for wz in sp.wheelZ:
		for sx in [-1.0, 1.0]: wheels.append({"x": sx * sp.track, "z": wz, "front": wz > 0, "left": sx > 0})
	return {"sp": sp, "geos": B.finish(), "lamps": lamps, "plates": plates, "wheels": wheels}

## Far body: coarse loft; paint, dark (glossy glass) and plastic (matte wheels, bumpers, underside).
static func buildFar(S: Dictionary, kind: String, xfar := false) -> Dictionary:
	var sp := prepSpec(S, kind)
	var B := Builder.new()
	loftBody(B, sp, 5 if xfar else 8, 1 if xfar else 3, true, xfar)
	var W2: float = sp.W / 2.0; var L2: float = sp.L / 2.0
	for wz in sp.wheelZ:
		for sx in [-1.0, 1.0]:
			var bk := B.bucket("plastic"); var xw: float = sx * (sp.track - sp.tyreW / 2 - 0.02); var R: float = sp.archR + 0.02; var n := 6
			for k in n:
				var a0 := PI * k / n; var a1 := PI * (k + 1) / n
				var p0 := [xw, sp.wheelR + sin(a0) * R, wz + cos(a0) * R]; var p1 := [xw, sp.wheelR + sin(a1) * R, wz + cos(a1) * R]; var c := [xw, sp.wheelR - 0.1, wz]
				var v := func(p: Array) -> Array: return [p[0], p[1], p[2], 0.0, -1.0, 0.0, 0.0, 1.0]
				B.tri(bk, v.call(c), v.call(p1), v.call(p0)); B.tri(bk, v.call(c), v.call(p0), v.call(p1))
	if xfar: return {"sp": sp, "geos": B.finish()}
	for wz in sp.wheelZ:
		for sx in [-1.0, 1.0]: cylinderX(B, "plastic", sp.wheelR, sp.tyreW, sx * sp.track, sp.wheelR, wz, 7, sx)
	for end in [1, -1]: B.box("plastic", W2 * 1.9, sp.bumper.h, 0.2, [0, sp.bumper.y, end * (L2 - 0.06)])
	if sp.bed != null:
		var z0: float = (sp.bed[0] - 0.5) * sp.L; var z1: float = (sp.bed[1] - 0.5) * sp.L; var zl := z1 - z0; var zc := (z0 + z1) / 2
		var sec := section(sp, (sp.bed[0] + sp.bed[1]) / 2); var xi := sec.w * 0.955 - 0.035; var yF := 0.95; var yR := sec.yT; var hh := yR - yF
		B.box("plastic", xi * 2, 0.03, zl, [0, yF, zc])
		for sx in [-1, 1]: B.box("paint", 0.04, hh, zl, [sx * xi, yF + hh / 2, zc])
		B.box("paint", xi * 2, hh, 0.05, [0, yF + hh / 2, z1 - 0.01])
		B.box("paint", xi * 2, hh, 0.05, [0, yF + hh / 2, z0 + 0.02])
	return {"sp": sp, "geos": B.finish()}

## Unit lamp lens: a box whose front face (+Z) is chamfered, back face omitted (18 triangles), flat normals.
static func chamferBox(c: float) -> ArrayMesh:
	var h := 0.5; var i := h - c
	var F := [Vector3(-i, -i, h), Vector3(i, -i, h), Vector3(i, i, h), Vector3(-i, i, h)]
	var E := [Vector3(-h, -h, h - c), Vector3(h, -h, h - c), Vector3(h, h, h - c), Vector3(-h, h, h - c)]
	var Bk := [Vector3(-h, -h, -h), Vector3(h, -h, -h), Vector3(h, h, -h), Vector3(-h, h, -h)]
	var B := Builder.new()
	var bk := B.bucket("lamp")
	var quad := func(a: Vector3, b: Vector3, cc: Vector3, d: Vector3) -> void:
		var n := (b - a).cross(cc - a).normalized()
		B.triV(bk, a, b, cc, n, n, n, Vector2.ZERO); B.triV(bk, a, cc, d, n, n, n, Vector2.ZERO)
	quad.call(F[0], F[1], F[2], F[3])
	for k in 4:
		var k1 := (k + 1) % 4
		quad.call(E[k], E[k1], F[k1], F[k]); quad.call(Bk[k], Bk[k1], E[k1], E[k])
	return B.finish().lamp.mesh

## Lathe around the X axis: profile [[r, axial]], outer face toward +X. Smooth normals from the profile.
static func lathe(B: Builder, name: String, prof: Array, seg: int) -> void:
	var bk := B.bucket(name)
	var n2: Array = []   # profile normals (dr, da) per point
	for i in prof.size():
		var a: Array = prof[maxi(0, i - 1)]; var b: Array = prof[mini(prof.size() - 1, i + 1)]
		var tr: float = b[0] - a[0]; var ta: float = b[1] - a[1]
		var l := sqrt(tr * tr + ta * ta)
		if l == 0: l = 1
		n2.append([ta / l, -tr / l])   # rotate the tangent: outward for a profile running inner → outer
	for k in seg:
		var a0 := TAU * k / seg; var a1 := TAU * (k + 1) / seg
		for i in prof.size() - 1:
			var p := func(j: int, a: float) -> Vector3: return Vector3(prof[j][1], -prof[j][0] * sin(a), prof[j][0] * cos(a))
			var nn := func(j: int, a: float) -> Vector3: return Vector3(n2[j][1], -n2[j][0] * sin(a), n2[j][0] * cos(a))
			var A: Vector3 = p.call(i, a0); var Bv: Vector3 = p.call(i, a1); var C: Vector3 = p.call(i + 1, a0); var D: Vector3 = p.call(i + 1, a1)
			B.triV(bk, A, Bv, C, nn.call(i, a0), nn.call(i, a1), nn.call(i + 1, a0), Vector2.ZERO)
			B.triV(bk, Bv, D, C, nn.call(i, a1), nn.call(i + 1, a1), nn.call(i + 1, a0), Vector2.ZERO)

static func buildWheel(seg: int) -> Dictionary:
	var B := Builder.new()
	lathe(B, "tyre", [[0.0, -0.088], [0.17, -0.094], [0.26, -0.1], [0.29, -0.1], [0.31, -0.08], [0.316, -0.02], [0.314, 0.055], [0.298, 0.094], [0.255, 0.103], [0.205, 0.088], [0.195, 0.03]], seg)
	lathe(B, "cap", [[0.207, 0.086], [0.185, 0.078], [0.12, 0.062], [0.06, 0.068], [0.035, 0.084], [0.0, 0.086]], seg)
	for k in 8:   # vent slots on the wheel cover: dark rubber-coloured patches
		var a := TAU * k / 8.0; var r := 0.145
		var c := Vector3(0.0675 + 0.0035, cos(a) * r, sin(a) * r)
		var t1 := Vector3(0, -sin(a), cos(a)) * 0.025; var t2 := Vector3(0, cos(a), sin(a)) * 0.015
		var n := Vector3(1, 0, 0)
		var bk := B.bucket("tyre")
		B.triV(bk, c - t1 - t2, c - t1 + t2, c + t1 + t2, n, n, n, Vector2.ZERO); B.triV(bk, c - t1 - t2, c + t1 + t2, c + t1 - t2, n, n, n, Vector2.ZERO)
	var g := B.finish()
	return {"tyre": g.tyre, "cap": g.cap, "r0": 0.31}

static func quad(name: String, uvflip := false) -> ArrayMesh:
	# unit quad in XZ facing +Y; uv.x across (x), uv.y along (+z = 1)
	var B := Builder.new(); var bk := B.bucket(name)
	var n := Vector3.UP
	var P := [Vector3(-0.5, 0, -0.5), Vector3(0.5, 0, -0.5), Vector3(0.5, 0, 0.5), Vector3(-0.5, 0, 0.5)]
	var T := [Vector2(0, 0), Vector2(1, 0), Vector2(1, 1), Vector2(0, 1)]
	for t in [[0, 1, 2], [0, 2, 3]]:   # Godot front faces up
		for k in t: bk.pos.append(P[k]); bk.nor.append(n); bk.uv.append(T[k])
	return B.finish()[name].mesh

static func plateQuad() -> ArrayMesh:
	var B := Builder.new(); var bk := B.bucket("plate")
	var w := 0.305 / 2; var h := 0.152 / 2; var n := Vector3(0, 0, 1)
	var P := [Vector3(-w, -h, 0), Vector3(w, -h, 0), Vector3(w, h, 0), Vector3(-w, h, 0)]
	var T := [Vector2(0, 0), Vector2(1, 0), Vector2(1, 1), Vector2(0, 1)]
	for t in [[0, 2, 1], [0, 3, 2]]:
		for k in t: bk.pos.append(P[k]); bk.nor.append(n); bk.uv.append(T[k])
	return B.finish().plate.mesh

# ---------------------------------------------------------------- shaders (ours)
const NOISE := """
// Compatibility (web) hands shaders sRGB texels / source_color uniforms and takes ALBEDO / EMISSION as sRGB; these
// shaders work in linear (as on Forward+): decode with ch_lin, encode with ch_out (as view/textures_shaders.gd).
// COLOR (instance colour) is linear on both renderers.
#if CURRENT_RENDERER == RENDERER_COMPATIBILITY
vec3 ch_lin(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 ch_out(vec3 c) { c = max(c, vec3(0.0)); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
#else
vec3 ch_lin(vec3 c) { return c; }
vec3 ch_out(vec3 c) { return c; }
#endif
float ch_h(vec3 p) { p = fract(p * 0.3183099 + vec3(0.71, 0.113, 0.419)); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float ch_noise(vec3 x) {
	vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
	float n = mix(mix(mix(ch_h(i), ch_h(i + vec3(1.0, 0.0, 0.0)), f.x), mix(ch_h(i + vec3(0.0, 1.0, 0.0)), ch_h(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
		mix(mix(ch_h(i + vec3(0.0, 0.0, 1.0)), ch_h(i + vec3(1.0, 0.0, 1.0)), f.x), mix(ch_h(i + vec3(0.0, 1.0, 1.0)), ch_h(i + vec3(1.0, 1.0, 1.0)), f.x), f.y), f.z);
	return (n * 2.0 - 1.0) * 0.8;
}
"""
const PAINT_SH := """
shader_type spatial;
uniform float metal = 0.25;
uniform float spec = 0.5;
uniform float refl_k = 0.6;
varying vec3 v_pg;
varying vec3 v_ng;
varying vec3 v_age;
%NOISE%
void vertex() { v_pg = VERTEX; v_ng = NORMAL; v_age = INSTANCE_CUSTOM.xyz; }
void fragment() {
	vec3 pc = COLOR.rgb;
	float wear = v_age.x, oxid = v_age.y, dirt = v_age.z;
	float lum = dot(pc, vec3(0.2126, 0.7152, 0.0722));
	vec3 faded = mix(pc, vec3(lum) * 1.06 + 0.025, wear * 0.3);
	vec3 ng = normalize(v_ng);
	float up = smoothstep(0.5, 0.9, ng.y);
	float nOx = ch_noise(v_pg * vec3(2.6, 2.6, 1.4)) * 0.5 + 0.5;
	float ox = up * oxid * smoothstep(0.3, 0.7, nOx + oxid * 0.35);
	vec3 chalk = vec3(lum) * 0.55 + pc * 0.45 + 0.1;
	float nD = ch_noise(v_pg * vec3(3.0, 11.0, 3.0));
	float band = 1.0 - smoothstep(0.2, 0.6, v_pg.y + nD * 0.07);
	float dm = max(band, UV.x * 0.7) * dirt * smoothstep(-0.4, 0.3, nD + 0.25) * 0.8;
	float down = smoothstep(0.1, 0.65, -ng.y);
	vec3 base = mix(mix(mix(faded, chalk, ox * 0.9), vec3(0.12, 0.105, 0.09), dm), vec3(0.08, 0.07, 0.06), down * 0.8);
	float cc = clamp(1.0 - wear * 0.5 - ox * 1.2 - dm - down, 0.0, 1.0);
#if CURRENT_RENDERER == RENDERER_COMPATIBILITY
	// Compatibility has no clearcoat and here no sky reflection on these meshes, so dark paint came out black (luma 2
	// vs 19 on Forward+). Stand-in: the clear coat's Fresnel reflectance of the surroundings, lit like the diffuse.
	float fr = 0.04 + 0.96 * pow(1.0 - clamp(dot(NORMAL, VIEW), 0.0, 1.0), 5.0);
	base += vec3(0.9, 0.95, 1.0) * cc * fr * refl_k;
#endif
	ALBEDO = ch_out(base);
	AO = 1.0 - down * 0.8; AO_LIGHT_AFFECT = 0.0;
	float rough = min(0.3 + wear * 0.28 + ox * 0.4 + dm * 0.35, 0.95);
	METALLIC = metal * (1.0 - ox);
#if CURRENT_RENDERER == RENDERER_COMPATIBILITY
	ROUGHNESS = mix(rough, 0.05 + wear * 0.22, cc * 0.8);   // the coat's gloss folded into the base layer
	SPECULAR = mix(spec, 1.0, cc);
#else
	ROUGHNESS = rough; SPECULAR = spec;
	CLEARCOAT = cc;
	CLEARCOAT_ROUGHNESS = 0.05 + wear * 0.22;
#endif
}
"""
const GLASS_SH := """
shader_type spatial;
render_mode blend_mix, depth_draw_opaque, cull_back;
uniform float rough = 0.04;
uniform float spec = 0.8;
%NOISE%
void fragment() {
	float ndv = clamp(dot(NORMAL, VIEW), 0.0, 1.0);
	float fres = pow(1.0 - ndv, 4.0);
	ALBEDO = ch_out(vec3(0.008, 0.011, 0.014));
	ROUGHNESS = rough; SPECULAR = spec; METALLIC = 0.0;
	ALPHA = mix(0.8, 0.985, fres);
}
"""
const PLASTIC_SH := """
shader_type spatial;
uniform vec3 color : source_color = vec3(0.106);
uniform float rough = 0.62;
%NOISE%
void fragment() {
	ALBEDO = ch_out(ch_lin(color)); ROUGHNESS = rough; METALLIC = 0.0;
	AO = 1.0 - UV.y * 0.85; AO_LIGHT_AFFECT = 0.0;
}
"""
const PLATE_SH := """
shader_type spatial;
uniform sampler2D head_tex : source_color, filter_linear_mipmap, repeat_disable;
uniform sampler2D num_tex : source_color, filter_linear_mipmap, repeat_disable;
varying vec4 v_cell;
%NOISE%
void vertex() { v_cell = INSTANCE_CUSTOM; }
void fragment() {
	vec3 head = ch_lin(texture(head_tex, vec2(UV.x, 1.0 - UV.y)).rgb);
	float t = clamp(UV.y / 0.66, 0.0, 1.0);
	float cu = mix(v_cell.x, v_cell.z, mix(0.06, 0.94, UV.x)), cv = mix(v_cell.y, v_cell.w, mix(0.12, 0.92, t));
	vec3 num = ch_lin(texture(num_tex, vec2(cu, 1.0 - cv)).rgb);
	ALBEDO = ch_out(mix(num, head, smoothstep(0.62, 0.68, UV.y)));
	ROUGHNESS = 0.45; METALLIC = 0.2;
}
"""
const CONTACT_SH := """
shader_type spatial;
render_mode blend_mix, depth_draw_never, cull_disabled, unshaded, shadows_disabled;
%NOISE%
void vertex() { vec4 vp = MODELVIEW_MATRIX * vec4(VERTEX, 1.0); vp.xyz *= 0.9985; POSITION = PROJECTION_MATRIX * vp; }
void fragment() {
	vec2 q = abs(UV * 2.0 - 1.0);
	vec2 e = max(q - vec2(0.5, 0.68), vec2(0.0)) / vec2(0.5, 0.32);
	float body = pow(1.0 - clamp(length(e), 0.0, 1.0), 1.4) * 0.72;
	float core = (1.0 - smoothstep(0.3, 0.75, max(q.x / 0.74, q.y / 0.88))) * 0.45;
	vec2 d = q - vec2(0.74, 0.6);
	float tyres = exp(dot(d, d) * -60.0) * 0.4;
	ALBEDO = ch_out(vec3(0.01, 0.009, 0.008));
	ALPHA = min(body + core + tyres, 0.95);
}
"""
const BEAM_SH := """
shader_type spatial;
render_mode blend_add, depth_draw_never, cull_disabled, unshaded, shadows_disabled;
uniform float strength = 0.0;
%NOISE%
void vertex() { vec4 vp = MODELVIEW_MATRIX * vec4(VERTEX, 1.0); vp.xyz *= 0.998; POSITION = PROJECTION_MATRIX * vp; }
void fragment() {
	vec2 p = UV * 2.0 - 1.0;
	float along = p.y * 0.5 + 0.5;
	float spread = along * 0.75 + 0.25;
	float lat = p.x / spread;
	float fall = pow(1.0 - along, 1.8) * smoothstep(0.0, 0.1, along);
	ALBEDO = ch_out(vec3(1.0, 0.88, 0.66) * exp(lat * lat * -3.0) * fall * strength);
}
"""

static func shmat(code: String, name: String) -> ShaderMaterial:
	var s := Shader.new(); s.code = code.replace("%NOISE%", NOISE)
	var m := ShaderMaterial.new(); m.shader = s; m.resource_name = name
	return m

# ---------------------------------------------------------------- batches
class Batch:
	var name := ""
	var mmi: MultiMeshInstance3D
	var mm: MultiMesh
	var rid: RID
	var buf := PackedFloat32Array()
	var stride := 12
	var colors := false
	var custom := false
	var n := 0
	var cap := 0
	var tris := 0
	var cast := false

var tier: Dictionary
var nearCap := 0
var batches: Array = []
var NB := {}
var FB := {}
var XB: Array = []
var tyreB: Batch
var capB: Batch
var headB: Batch
var tailB: Batch
var plateB: Batch
var shadowB: Batch
var beamB: Batch
var LOC := {}
var plateCells: Array = []
var beamMat: ShaderMaterial
var mview: Array = []
var pview: Array = []
var clock := 0.0
var visible_d := PackedFloat64Array()
var visible_i := PackedInt32Array()   # index into cars (≥ 0 moving) or parked (encoded as -1 - i)
var order := PackedInt64Array()
var lin_cache := {}
var stats := {"draws": 0, "tris": 0, "near": 0, "far": 0, "culled": 0}
var _ctx: Dictionary

func _batch(name: String, mesh: Mesh, mat: Material, cap: int, tris: int, colors := false, custom := false, cast := false) -> Batch:
	var b := Batch.new()
	b.name = name; b.cap = cap; b.colors = colors; b.custom = custom; b.tris = tris; b.cast = cast
	b.stride = 12 + (4 if colors else 0) + (4 if custom else 0)
	b.mm = MultiMesh.new()
	b.mm.transform_format = MultiMesh.TRANSFORM_3D
	b.mm.use_colors = colors; b.mm.use_custom_data = custom
	b.mm.mesh = mesh
	b.mm.instance_count = cap
	b.mm.visible_instance_count = 0
	b.rid = b.mm.get_rid()
	b.buf.resize(cap * b.stride)
	b.mmi = MultiMeshInstance3D.new()
	b.mmi.name = "cars:" + name
	b.mmi.multimesh = b.mm
	b.mmi.material_override = mat
	b.mmi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_ON if cast else GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	b.mmi.custom_aabb = AABB(Vector3(-2000, -50, -2000), Vector3(4000, 100, 4000))   # CPU-culled per instance
	b.mmi.visible = false
	add_child(b.mmi)
	batches.append(b)
	return b

func _list(geos: Dictionary, prefix: String, cap: int, castPaint: bool, mats: Dictionary) -> Array:
	var out: Array = []
	for mname in geos:
		var paint: bool = mname == "paint"
		out.append({"b": _batch(prefix + "." + mname, geos[mname].mesh, mats[mname], cap, geos[mname].tris, paint, paint, paint and castPaint), "paint": paint})
	return out

static func localOf(pos: Vector3, n: Vector3, size: Vector3) -> Transform3D:
	var v := n.normalized()
	var q: Quaternion
	if v.z < 0:
		q = (Quaternion(Vector3(0, 0, -1), v) if v.distance_to(Vector3(0, 0, -1)) > 1e-6 else Quaternion.IDENTITY) * Quaternion(Vector3.UP, PI)
	else: q = Quaternion(Vector3(0, 0, 1), v) if v.distance_to(Vector3(0, 0, 1)) > 1e-6 else Quaternion.IDENTITY
	return Transform3D(Basis(q) * Basis.from_scale(size), pos)

# ---------------------------------------------------------------- build
func build(ctx: Dictionary) -> void:
	_ctx = ctx
	var quality: String = ctx.get("quality", "high")
	var off: Dictionary = ctx.get("off", {})
	var detail: bool = not off.has("cars-detail") and quality != "low"
	var merge := quality == "low"
	tier = TIER.get(quality, TIER.high)
	nearCap = tier.near
	var tex = ctx.get("tex")
	var M = tex.mat if tex != null else null
	var getm := func(k: String, fallback: Material) -> Material:
		if M != null and M.has(k): return M.get_mat(k)
		fallback.resource_name = k
		return fallback

	var carPaint = getm.call("carPaint", StandardMaterial3D.new())
	var paintMat := shmat(PAINT_SH, "carPaint:aged")
	if carPaint is StandardMaterial3D:
		paintMat.set_shader_parameter("metal", carPaint.metallic); paintMat.set_shader_parameter("spec", carPaint.metallic_specular)
	var carGlass = getm.call("carGlass", _stdm(Color(0.0037, 0.0060, 0.0080), 0.04))
	var glassMat := shmat(GLASS_SH, "carGlass:tinted")
	if carGlass is StandardMaterial3D: glassMat.set_shader_parameter("rough", carGlass.roughness)
	var pb = getm.call("plasticBlack", _stdm(Color(0.011, 0.011, 0.012), 0.62))
	var plasticMat := shmat(PLASTIC_SH, "plasticBlack:car")
	if pb is StandardMaterial3D:
		plasticMat.set_shader_parameter("color", pb.albedo_color); plasticMat.set_shader_parameter("rough", pb.roughness)
	var chromeM = getm.call("chrome", _stdm(Color(0.69, 0.72, 0.75), 0.1, 1.0))
	var tireM = getm.call("tire", _stdm(Color(0.009, 0.009, 0.01), 0.92))
	var headM = getm.call("headlight", _stdm(Color(1, 0.88, 0.67), 0.1, 0.0, true))
	var tailM = getm.call("taillight", _stdm(Color(0.43, 0.005, 0.005), 0.2, 0.0, true))
	var mats := {"paint": paintMat, "glass": glassMat, "plastic": plasticMat, "chrome": chromeM, "dark": carGlass}
	# plates: our sign atlas of 16 numbers under the 'California' header of tex.mat.plate
	var plateMat := shmat(PLATE_SH, "plate:numbers")
	plateCells = []
	if tex != null and tex.has_method("makeSignAtlas"):
		var entries: Array = []
		for t in PLATES: entries.append({"text": t, "aspect": 3.2, "style": {"kind": "painted", "bg": "#eeeee6", "fg": "#1e2a5a"}})
		var atlas: Dictionary = tex.makeSignAtlas(entries, {"width": 512, "cellH": 64, "seed": "plates"})
		plateMat.set_shader_parameter("num_tex", atlas.texture)
		plateCells = atlas.cells
		var ptex = tex.tex.get("plate") if tex.get("tex") is Dictionary else null
		if ptex != null: plateMat.set_shader_parameter("head_tex", ptex)
	if plateCells.is_empty(): plateCells = [{"u0": 0.0, "v0": 0.0, "u1": 1.0, "v1": 1.0}]
	var contactMat := shmat(CONTACT_SH, "cars:contact")
	contactMat.render_priority = -1
	beamMat = shmat(BEAM_SH, "cars:beam")

	# ---- geometry
	var S := specs()
	var kinds: Array = S.keys()
	var K := {}
	for kind in kinds: K[kind] = buildKind(S, kind, tier, detail, merge)
	var FAR := {}
	for cls in ["sedan", "pickup", "van"]: FAR[cls] = buildFar(S, cls)
	var XFAR := buildFar(S, "sedan", true)
	var wheel := buildWheel(tier.wheelSeg if detail else maxi(8, tier.wheelSeg - 4))
	var lampGeo := chamferBox(0.16)
	var plateGeo := plateQuad()
	var shadowGeo := quad("contact")
	var beamGeo := quad("beam")

	var maxCars := 480
	for kind in kinds: NB[kind] = _list(K[kind].geos, kind, nearCap, true, mats)
	for cls in FAR: FB[cls] = _list(FAR[cls].geos, "far-" + cls, maxCars, true, mats)
	XB = _list(XFAR.geos, "xfar", maxCars, false, mats)
	tyreB = _batch("tyre", wheel.tyre.mesh, tireM, nearCap * 4, wheel.tyre.tris)
	capB = _batch("hubcap", wheel.cap.mesh, chromeM, nearCap * 4, wheel.cap.tris)
	headB = _batch("headlamp", lampGeo, headM, maxCars * 9, 18, true)
	tailB = _batch("taillamp", lampGeo, tailM, maxCars * 3, 18, true)
	plateB = _batch("plate", plateGeo, plateMat, nearCap * 2, 2, false, true)
	shadowB = _batch("contact", shadowGeo, contactMat, maxCars, 2)
	beamB = _batch("beam", beamGeo, beamMat, 64, 2)

	for kind in kinds:
		var k: Dictionary = K[kind]; var sp: Dictionary = k.sp
		var lamps: Array = []
		for l in k.lamps: lamps.append({"type": l.type, "m": localOf(l.pos, l.n, l.size), "tail": l.type == "tail" or l.type == "chmsl", "ind": l.type == "indL" or l.type == "indR"})
		var plates: Array = []
		for p in k.plates: plates.append(localOf(p.pos, p.n, Vector3.ONE))
		var f: Dictionary = FAR[FAR_CLASS[kind]].sp; var xf: Dictionary = XFAR.sp
		LOC[kind] = {"lamps": lamps, "plates": plates, "wheels": k.wheels,
			"wheelS": sp.wheelR / wheel.r0 * (sp.tyreW / 0.2 * 0.5 + 0.5), "wheelR": sp.wheelR,
			"shadow": Transform3D(Basis.from_scale(Vector3(sp.W + 0.55, 1, sp.L + 0.7)), Vector3(0, 0.012, 0)),
			"halfL": sp.L / 2 + 0.35, "wb": sp.wheelZ[0] - sp.wheelZ[1],
			"near": NB[kind], "far": FB[FAR_CLASS[kind]],
			"farScale": Basis.from_scale(Vector3(sp.W / f.W, sp.H / f.H, sp.L / f.L)),
			"xfarScale": Basis.from_scale(Vector3(sp.W / xf.W, sp.H / xf.H, sp.L / xf.L)),
			"age": AGE[kind]}
	# memory of what this module made (geometry: unique meshes, 3 verts/tri; MultiMesh buffers: cap × stride floats)
	var meshes := {}; var vb := 0; var mmb := 0
	for b in batches:
		mmb += b.cap * b.stride * 4
		if not meshes.has(b.mm.mesh): meshes[b.mm.mesh] = true; vb += b.tris * 3
	stats["geo_vertices"] = vb; stats["multimesh_KB"] = mmb / 1024; stats["batches"] = batches.size()
	set_meta("stats", stats)
	_print_stats = OS.get_cmdline_user_args().has("--carstats")

var _print_stats := false
func _exit_tree() -> void:
	if not _print_stats: return
	var out := ""; var nm := "cars"
	for a in OS.get_cmdline_user_args():
		if a.begins_with("--out="): out = a.trim_prefix("--out=")
		if a.begins_with("--name="): nm = a.trim_prefix("--name=")
	print("CARSTATS ", JSON.stringify(stats))
	if out != "":
		var f := FileAccess.open("%s/%s.cars.json" % [out, nm], FileAccess.WRITE)
		if f: f.store_string(JSON.stringify(stats)); f.close()

static func _stdm(c: Color, rough: float, metal := 0.0, emissive := false) -> StandardMaterial3D:
	var m := StandardMaterial3D.new()
	m.albedo_color = c; m.roughness = rough; m.metallic = metal; m.vertex_color_use_as_albedo = true
	if emissive: m.emission_enabled = true; m.emission = c; m.emission_energy_multiplier = 0.3
	return m

# ---------------------------------------------------------------- frame
const AMBER := Color(1.0, 0.42, 0.02)
const DEEP_RED := Color(0.14, 0.085, 0.085)
const ROOF := Color(1.0, 0.86, 0.5)
const NEAR_HYST := 3.0
const PIVOT := 0.5

static func lampColor(type: String, lights: bool, brake: bool, sl: bool, sr: bool, blinkOn: bool) -> Color:
	var k := 1.0; var c := Color(1, 1, 1); var tinted := false
	match type:
		"head": k = 4.0 if lights else 0.2
		"tail":
			if brake or lights: k = (5.5 if lights else 4.2) if brake else 2.0
			else: c = DEEP_RED; tinted = true
		"chmsl":
			if brake: k = 4.5
			else: c = DEEP_RED; tinted = true
		"roof": c = ROOF; k = 2.6 if lights else 1.1
		"indL": c = AMBER; k = 3.2 if sl and blinkOn else 0.32
		"indR": c = AMBER; k = 3.2 if sr and blinkOn else 0.32
	return Color(c.r * k, c.g * k, c.b * k)

func _vs(moving: bool, id: int) -> Dictionary:
	var arr: Array = mview if moving else pview
	while arr.size() <= id:
		var n := arr.size()
		arr.append({"spin": fmod(n * 2.39, 6.28), "steer": 0.0, "pitch": 0.0, "pv": 0.0, "roll": 0.0, "rv": 0.0, "acc": 0.0, "yaw": 0.0, "x": NAN, "z": NAN, "h": 0.0, "v": 0.0, "wasNear": false})
	return arr[id]

static func hash1(n: float) -> float:
	var h := sin(n * 12.9898 + 78.233) * 43758.5453
	return h - floorf(h)

func _rgb(hex: int) -> Color:
	var c = lin_cache.get(hex)
	if c == null:
		c = Color.hex((hex << 8) | 0xff).srgb_to_linear(); lin_cache[hex] = c
	return c

func _put(b: Batch, t: Transform3D, c := Color(1, 1, 1, 1), cu := Color(0, 0, 0, 0)) -> int:
	if b.n >= b.cap: return -1
	var o := b.n * b.stride
	var bs := t.basis; var buf := b.buf
	buf[o] = bs.x.x; buf[o + 1] = bs.y.x; buf[o + 2] = bs.z.x; buf[o + 3] = t.origin.x
	buf[o + 4] = bs.x.y; buf[o + 5] = bs.y.y; buf[o + 6] = bs.z.y; buf[o + 7] = t.origin.y
	buf[o + 8] = bs.x.z; buf[o + 9] = bs.y.z; buf[o + 10] = bs.z.z; buf[o + 11] = t.origin.z
	o += 12
	if b.colors: buf[o] = c.r; buf[o + 1] = c.g; buf[o + 2] = c.b; buf[o + 3] = c.a; o += 4
	if b.custom: buf[o] = cu.r; buf[o + 1] = cu.g; buf[o + 2] = cu.b; buf[o + 3] = cu.a
	b.n += 1
	return b.n - 1

func update(state: Dictionary, dt: float, camera: Camera3D) -> void:
	clock += dt
	var mins := 990.0
	var tm = state.get("time")
	if tm is Dictionary and tm.has("minutes"): mins = tm.minutes
	var dark := maxf(_sm(17 * 60 + 15, 18 * 60, mins), 1.0 - _sm(6 * 60 + 40, 7 * 60 + 30, mins))
	beamMat.set_shader_parameter("strength", 0.3 * dark)
	if camera == null: return
	var planes: Array = camera.get_frustum()
	var cp := camera.global_position
	for b in batches: b.n = 0
	var parked: Array = state.get("parked", [])
	var movers: Array = state.get("cars", [])
	stats.culled = 0
	# visibility: (distance, index) pairs sorted by distance; index ≥ 0 → movers, < 0 → parked
	var nv := 0
	var total := parked.size() + movers.size()
	if visible_d.size() < total: visible_d.resize(total); visible_i.resize(total); order.resize(total)
	for i in total:
		var moving := i >= parked.size()
		var car: Dictionary = movers[i - parked.size()] if moving else parked[i]
		var cx: float = car.x; var cz: float = car.z; var r := 6.0
		if moving and car.lights and dark > 0.02: cx += sin(car.heading) * 5; cz += cos(car.heading) * 5; r = 10.0
		var c := Vector3(cx, 1, cz)
		var inside := true
		for pl in planes:
			if pl.distance_to(c) > r: inside = false; break
		var dx: float = car.x - cp.x; var dz: float = car.z - cp.z; var dy := 1.0 - cp.y
		var d := sqrt(dx * dx + dz * dz + dy * dy)
		if not inside or d > tier.farDist:
			stats.culled += 1; _vs(moving, car.id).wasNear = false; continue
		visible_d[nv] = d; visible_i[nv] = (i - parked.size()) if moving else (-1 - i)
		order[nv] = (int(d * 1000.0) << 20) | nv
		nv += 1
	var ord := order.slice(0, nv); ord.sort()
	# moving-car dynamics (view-only smoothing)
	for c in movers:
		var s := _vs(true, c.id)
		var jump := not (sqrt(pow(c.x - s.x, 2) + pow(c.z - s.z, 2)) < 3)
		if jump: s.pitch = 0.0; s.pv = 0.0; s.roll = 0.0; s.rv = 0.0; s.acc = 0.0; s.yaw = 0.0; s.v = c.speed; s.h = c.heading; s.wasNear = false
		var k: Dictionary = LOC[c.kind]
		var a: float = (c.speed - s.v) / maxf(dt, 1e-3)
		s.acc += (a - s.acc) * minf(1.0, dt * 6)
		var dh: float = c.heading - s.h; dh = atan2(sin(dh), cos(dh))
		s.yaw += (dh / maxf(dt, 1e-3) - s.yaw) * minf(1.0, dt * 8)
		var steerT := clampf(atan(k.wb * s.yaw / maxf(c.speed, 1.5)), -0.6, 0.6)
		s.steer += (steerT - s.steer) * minf(1.0, dt * 6)
		s.spin += c.speed * dt / k.wheelR
		var pT := clampf(-s.acc * 0.0068, -0.03, 0.035)
		s.pv += ((pT - s.pitch) * 70 - s.pv * 12) * dt; s.pitch += s.pv * dt
		var rT := clampf(c.speed * s.yaw * 0.0075, -0.035, 0.035)
		s.rv += ((rT - s.roll) * 60 - s.rv * 11) * dt; s.roll += s.rv * dt
		s.x = c.x; s.z = c.z; s.v = c.speed; s.h = c.heading

	var nNear := 0
	var fadedRed: int = PALETTE.fadedRed
	for oi in nv:
		var vi: int = ord[oi] & 0xFFFFF
		var d: float = visible_d[vi]; var idx: int = visible_i[vi]
		var moving := idx >= 0
		var car: Dictionary = movers[idx] if moving else parked[-1 - idx]
		var k = LOC.get(car.kind)
		if k == null: continue
		var s := _vs(moving, car.id)
		var groundT := Transform3D(Basis(Vector3.UP, car.heading), Vector3(car.x, 0, car.z))
		var bodyT := groundT
		if moving and (s.pitch != 0.0 or s.roll != 0.0):
			var R := Basis(Vector3.RIGHT, s.pitch) * Basis(Vector3.BACK, s.roll)
			bodyT = groundT * Transform3D(Basis.IDENTITY, Vector3(0, PIVOT, 0)) * Transform3D(R, Vector3.ZERO) * Transform3D(Basis.IDENTITY, Vector3(0, -PIVOT, 0))
		var colr: int = car.get("color", 0xcccccc)
		var seed: float = 1000 + car.id * 7 + (colr % 97) if moving else float(car.id)
		var pc := _rgb(colr)
		var age := clampf(k.age + (hash1(seed) - 0.5) * 0.7, 0.0, 1.0)
		var pa := Color(age * (0.5 + hash1(seed + 0.31) * 0.5), (age - 0.6) * 2.2 if (car.kind == "boxy" or car.kind == "pickup") and age > 0.6 else 0.0,
			0.25 + hash1(seed + 0.77) * 0.75 * (0.4 + age * 0.6), 0.0)
		if colr == fadedRed: pa = Color(1.0, 0.85, 0.8, 0.0)
		var lights: bool = moving and car.lights; var brake: bool = moving and car.braking
		var sl: bool = moving and car.signalLeft; var sr: bool = moving and car.signalRight
		var blinkOn := fmod(clock * 1.55 + car.id * 0.137, 1.0) < 0.55
		var near: bool = nNear < nearCap and (d < tier.nearDist or (s.wasNear and d < tier.nearDist + NEAR_HYST))
		s.wasNear = near
		if near:
			nNear += 1
			for e in k.near:
				if e.paint: _put(e.b, bodyT, pc, pa)
				else: _put(e.b, bodyT)
			for w in k.wheels:
				var steer: float = s.steer if moving and w.front else 0.0
				var wb := Basis(Vector3.UP, steer + (0.0 if w.left else PI)) * Basis(Vector3.RIGHT, s.spin if w.left else -s.spin)
				var wT := groundT * Transform3D(wb.scaled(Vector3.ONE * k.wheelS), Vector3(w.x, k.wheelR, w.z))
				_put(tyreB, wT); _put(capB, wT)
			var cell: Dictionary = plateCells[floori(hash1(seed + 0.53) * plateCells.size())]
			var cc := Color(cell.u0, cell.v0, cell.u1, cell.v1)
			for pl in k.plates: _put(plateB, bodyT * pl, Color(1, 1, 1, 1), cc)
		else:
			var xf: bool = d > tier.midDist
			var sc: Basis = k.xfarScale if xf else k.farScale
			var rT := Transform3D(bodyT.basis * sc, bodyT.origin)
			for e in (XB if xf else k.far):
				if e.paint: _put(e.b, rT, pc, pa)
				else: _put(e.b, rT)
		var lit: bool = lights or brake or sl or sr or car.kind == "cab"
		for l in k.lamps:
			if not near and (not lit or l.type == "chmsl" or (l.ind and not (sl or sr))): continue
			_put(tailB if l.tail else headB, bodyT * l.m, lampColor(l.type, lights, brake, sl, sr, blinkOn))
		_put(shadowB, groundT * k.shadow)
		if lights and dark > 0.02 and d < 160:
			_put(beamB, groundT * Transform3D(Basis.from_scale(Vector3(3.6, 1, 8.5)), Vector3(0, 0.02, k.halfL + 4.2)))
	stats.draws = 0; stats.tris = 0; stats.near = nNear; stats.far = nv - nNear
	for b in batches:
		b.mmi.visible = b.n > 0
		b.mm.visible_instance_count = b.n
		if b.n > 0:
			RenderingServer.multimesh_set_buffer(b.rid, b.buf)
			stats.draws += 1; stats.tris += b.n * b.tris

static func _sm(a: float, b: float, x: float) -> float:
	var t := clampf((x - a) / (b - a), 0.0, 1.0)
	return t * t * (3 - 2 * t)

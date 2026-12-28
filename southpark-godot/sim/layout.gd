## South Park, San Francisco, Jan 2000 — the single source of truth for map geometry.
## Port of ../southpark/src/sim/layout.mjs (line by line, same names). Pure data + pure helpers, no nodes.
## Axes: +X toward 2nd St, +Z toward Bryant St, origin = centre of the park oval. Metres.
## Heading convention (sim & view): direction = (sin h, cos h) in (x, z); a model built facing +Z
## is oriented with rotation.y = h.
##
## DATA SHAPE (for view/traffic/ped code):
##   const LayoutLib = preload("res://sim/layout.gd")
##   var layout = LayoutLib.createLayout(2000)   # an instance of this script (RefCounted)
## Every JS object is a Dictionary with the same keys (dot access works: lot.x0, lot.entry.x, lane.p0.z),
## every JS array an Array. STREET / SP getters are plain precomputed keys (STREET.propertyOffset = 12.6,
## SP.innerCurb / outerCurb / property). Points from stadiumPoint() are {x, z, heading} Dictionaries.
## Fields: seed, H, STREET, SP, BLOCK, MARKINGS, streets, streetById, STREET_EXTENT, SIGNAL_CYCLE,
##   lots, park{paths, playground, trees, benches}, furniture, curbs{driveways, zones}, lanes, parking,
##   signals, spawn{x, z, heading}.
## Functions (static: call on the instance, layout.surfaceAt(x, z), or on the script):
##   surfaceAt(x, z) -> "road"|"sidewalk"|"lawn"|"lot", groundHeight(x, z), stadiumDist(x, z),
##   stadiumPoint(r, t) -> {x, z, heading}, stadiumLength(r).
## Lots without an entry (arch "parking") have no "entry" key, as in JS (use lot.get("entry")).
extends RefCounted

const RngLib = preload("res://sim/rng.gd")

const H := {"road": 0.0, "curb": 0.15, "sidewalk": 0.15, "lot": 0.15, "lawn": 0.2}

const STREET := {
	"halfWidth": 9.0,        # curb-to-curb 18 m
	"sidewalk": 3.6,
	"propertyOffset": 9.0 + 3.6,   # 12.6 (a getter in JS)
	"lane": 3.3,
	"parking": 2.4,
}

const SP := {                # South Park (stadium shape around the origin)
	"straightHalf": 58.0,    # straights run x ∈ [-58, 58]
	"lawn": 15.0,            # lawn half-width / cap radius
	"parkWalk": 2.5,         # park-side sidewalk
	"road": 10.0,            # 2×3.0 lanes + 2×2.0 parking
	"lane": 3.0,
	"parking": 2.0,
	"outerWalk": 3.0,
	"innerCurb": 15.0 + 2.5,              # 17.5
	"outerCurb": 15.0 + 2.5 + 10.0,       # 27.5
	"property": 15.0 + 2.5 + 10.0 + 3.0,  # 30.5
	"stub": {"roadHalf": 5.0, "walkHalf": 8.0},
}

# Outer streets. axis 'z' = street runs along Z (fixed x). dir: travel directions present.
const streets := [
	{"id": "second", "name": "2nd St", "axis": "z", "at": 125.0, "oneWay": false},
	{"id": "third", "name": "3rd St", "axis": "z", "at": -125.0, "oneWay": true, "flow": -1},  # toward −Z
	{"id": "brannan", "name": "Brannan St", "axis": "x", "at": -84.0, "oneWay": false},
	{"id": "bryant", "name": "Bryant St", "axis": "x", "at": 84.0, "oneWay": true, "flow": -1},  # toward −X
]
const streetById := {"second": streets[0], "third": streets[1], "brannan": streets[2], "bryant": streets[3]}
const STREET_EXTENT := 260.0  # streets drawn/simulated from −260..260 along their axis

const BLOCK := {
	"x": 125.0 - (9.0 + 3.6),  # 112.4 property line half-extent in X
	"z": 84.0 - (9.0 + 3.6),   # 71.4
}

# Road-marking positions shared by roads (paint) and traffic (where cars stop).
const MARKINGS := {
	"signalBarFromBox": 4.85,  # signal stop bar: this far behind the junction box edge (curb line)
	"stubBarInset": 1.65,      # stub stop bar: this far inside the block property line
}

const SIGNAL_CYCLE := [  # seconds; 'ns' = streets along Z (2nd, 3rd)
	["ns-green", 28], ["ns-yellow", 4], ["all-red", 2], ["ew-green", 28], ["ew-yellow", 4], ["all-red", 2],
]

# ---------- the layout object (instance fields) ----------
var seed: int
var lots: Array
var park: Dictionary
var furniture: Array
var curbs: Dictionary
var lanes: Array
var parking: Array
var signals: Array
var spawn: Dictionary

# ---------- surfaces ----------
static func stadiumDist(x: float, z: float) -> float:
	var dx := maxf(absf(x) - SP.straightHalf, 0.0)
	return sqrt(dx * dx + z * z)

## Surface kind at a point: 'road' | 'sidewalk' | 'lawn' | 'lot'
static func surfaceAt(x: float, z: float) -> String:
	for s in streets:
		var d: float = absf(x - s.at) if s.axis == "z" else absf(z - s.at)
		if d < STREET.halfWidth: return "road"
	for s in streets:
		var d: float = absf(x - s.at) if s.axis == "z" else absf(z - s.at)
		if d < STREET.propertyOffset: return "sidewalk"
	var ax := absf(x)
	if ax < BLOCK.x and absf(z) < BLOCK.z:
		# the oval first (lawn, inner walk, loop road), so the stubs never claim the park caps
		var d := stadiumDist(x, z)
		if d < SP.lawn: return "lawn"
		if d < SP.innerCurb: return "sidewalk"
		if d < SP.outerCurb: return "road"
		# stubs run from the loop road out to 2nd / 3rd St
		if absf(z) < SP.stub.roadHalf and ax > SP.straightHalf: return "road"
		if absf(z) < SP.stub.walkHalf and ax > SP.straightHalf + SP.property - 0.01: return "sidewalk"
		if d < SP.property: return "sidewalk"
	return "lot"

static func groundHeight(x: float, z: float) -> float:
	return H[surfaceAt(x, z)]

# ---------- lots ----------
const ARCH := {
	"victorian": {"w": [7.6, 7.6], "stories": [2, 3]},
	"loft": {"w": [15.0, 30.0], "stories": [3, 5]},
	"commercial": {"w": [8.0, 15.0], "stories": [1, 2]},
	"industrial": {"w": [12.0, 24.0], "stories": [1, 1]},
	"parking": {"w": [18.0, 28.0], "stories": [0, 0]},
}
const MIX := {
	"park": {"victorian": 0.45, "loft": 0.42, "commercial": 0.13},
	"outer": {"loft": 0.42, "industrial": 0.25, "commercial": 0.2, "parking": 0.08, "victorian": 0.05},
	"context": {"loft": 0.45, "industrial": 0.28, "commercial": 0.2, "victorian": 0.07},
}

## Split a frontage band into lots.
## band = { along:'x'|'z', a0, a1, d0, d1, front:'+x'|'-x'|'+z'|'-z', street, mix, context, corners }
## a = coordinate along the frontage, d = coordinate across (depth).
static func splitBand(rng, band: Dictionary, out: Array) -> void:
	var a: float = band.a0
	var corners: bool = band.get("corners", false)
	var lots_: Array = []
	while band.a1 - a > 0.01:
		var first := lots_.size() == 0
		var arch: String = rng.weighted(MIX[band.mix])
		if corners and first: arch = "commercial"
		var spec: Dictionary = ARCH[arch]
		var w: float = spec.w[0] + (spec.w[1] - spec.w[0]) * rng.next()
		if band.a1 - (a + w) < 6: w = band.a1 - a  # absorb a sliver remainder
		lots_.append({"arch": arch, "a0": a, "a1": a + w})
		a += w
	if corners and lots_.size() > 1: lots_[lots_.size() - 1].arch = "commercial"
	for i in lots_.size():
		var l: Dictionary = lots_[i]
		var spec: Dictionary = ARCH[l.arch]
		var b: Array = [l.a0, l.a1, band.d0, band.d1] if band.along == "x" else [band.d0, band.d1, l.a0, l.a1]
		var stories: int = rng.int(spec.stories[0], spec.stories[1])
		out.append({
			"id": "%s-%d" % [band.id, i],
			"x0": b[0], "x1": b[1], "z0": b[2], "z1": b[3],
			"front": band.front, "street": band.street,
			"arch": l.arch,
			"stories": stories,
			"corner": corners and (i == 0 or i == lots_.size() - 1),
			"context": band.get("context", false),
			"seed": floori(rng.next() * 1e9),
		})

static func buildLots(seed_: int) -> Array:
	var rng = RngLib.makeRng(seed_)
	var out: Array = []
	var B := BLOCK; var P: float = SP.property; var S: float = SP.straightHalf; var PO: float = STREET.propertyOffset
	var wedgeX := 92.0                  # where wedge lots stop and 2nd/3rd-facing lots begin
	var inner: float = -B.z + 20.4      # −51: split between outer-street lots and park-facing lots
	var bands: Array = []
	for side in [-1, 1]:                # −1 north (Brannan), +1 south (Bryant)
		var sName := "brannan" if side < 0 else "bryant"
		var zOut: float = side * B.z; var zMid: float = side * -inner; var zIn: float = side * P
		bands.append({"id": sName, "along": "x", "a0": -B.x, "a1": B.x, "d0": minf(zOut, zMid), "d1": maxf(zOut, zMid),
			"front": "-z" if side < 0 else "+z", "street": sName, "mix": "outer", "corners": true})
		bands.append({"id": "sp-%s" % ("n" if side < 0 else "s"), "along": "x", "a0": -S, "a1": S, "d0": minf(zMid, zIn), "d1": maxf(zMid, zIn),
			"front": "+z" if side < 0 else "-z", "street": "southpark", "mix": "park"})
		for ex in [-1, 1]:
			bands.append({"id": "wedge-%s%s" % ["n" if side < 0 else "s", "w" if ex < 0 else "e"], "along": "x",
				"a0": -wedgeX if ex < 0 else S, "a1": -S if ex < 0 else wedgeX, "d0": minf(zMid, zIn), "d1": maxf(zMid, zIn),
				"front": "+z" if side < 0 else "-z", "street": "southpark", "mix": "park"})
			var st := "third" if ex < 0 else "second"
			bands.append({"id": "%s-%s" % [st, "n" if side < 0 else "s"], "along": "z",
				"a0": inner if side < 0 else SP.stub.walkHalf, "a1": -SP.stub.walkHalf if side < 0 else -inner,
				"d0": -B.x if ex < 0 else wedgeX, "d1": -wedgeX if ex < 0 else B.x,
				"front": "-x" if ex < 0 else "+x", "street": st, "mix": "outer"})
	# context frontage across each outer street (one row, depth 20, facing the block)
	var cx0: float = 125 + PO; var cz0: float = 84 + PO; var D := 20.0
	bands.append({"id": "ctx-brannan", "along": "x", "a0": -B.x, "a1": B.x, "d0": -cz0 - D, "d1": -cz0, "front": "+z", "street": "brannan", "mix": "context", "context": true, "corners": true})
	bands.append({"id": "ctx-bryant", "along": "x", "a0": -B.x, "a1": B.x, "d0": cz0, "d1": cz0 + D, "front": "-z", "street": "bryant", "mix": "context", "context": true, "corners": true})
	bands.append({"id": "ctx-second", "along": "z", "a0": -B.z, "a1": B.z, "d0": cx0, "d1": cx0 + D, "front": "-x", "street": "second", "mix": "context", "context": true, "corners": true})
	bands.append({"id": "ctx-third", "along": "z", "a0": -B.z, "a1": B.z, "d0": -cx0 - D, "d1": -cx0, "front": "+x", "street": "third", "mix": "context", "context": true, "corners": true})
	# diagonal corner blocks (two lots each, facing the two streets)
	for sx in [-1, 1]:
		for sz in [-1, 1]:
			var xa: float = sx * cx0; var xb: float = sx * (cx0 + 40); var za: float = sz * cz0
			bands.append({"id": "ctx-c%d%d" % [sx, sz], "along": "x", "a0": minf(xa, xb), "a1": maxf(xa, xb), "d0": minf(za, za + sz * D), "d1": maxf(za, za + sz * D),
				"front": "+z" if sz < 0 else "-z", "street": "brannan" if sz < 0 else "bryant", "mix": "context", "context": true, "corners": true})
	for b in bands:
		if b.a1 < b.a0:
			var t: float = b.a0; b.a0 = b.a1; b.a1 = t
		splitBand(rng.fork(b.id), b, out)
	return out

# ---------- park ----------
static func buildPark(seed_: int) -> Dictionary:
	var rng = RngLib.makeRng(seed_)
	var paths := [
		{"id": "spine", "x0": -SP.straightHalf - 12, "z0": 0.0, "x1": SP.straightHalf + 12, "z1": 0.0, "width": 3.0},
		{"id": "crossW", "x0": -30.0, "z0": -SP.lawn, "x1": -30.0, "z1": SP.lawn, "width": 2.4},
		{"id": "crossE", "x0": 30.0, "z0": -SP.lawn, "x1": 30.0, "z1": SP.lawn, "width": 2.4},
	]
	var playground := {"x0": 44.0, "x1": 62.0, "z0": -8.0, "z1": 8.0}
	var onPath := func(x: float, z: float, pad: float) -> bool:
		for p in paths:
			if p.z0 == p.z1:
				if absf(z - p.z0) < p.width / 2 + pad and x > p.x0 - pad and x < p.x1 + pad: return true
			elif absf(x - p.x0) < p.width / 2 + pad and z > p.z0 - pad and z < p.z1 + pad: return true
		return false
	var inPlay := func(x: float, z: float, pad: float) -> bool:
		return x > playground.x0 - pad and x < playground.x1 + pad and z > playground.z0 - pad and z < playground.z1 + pad
	var trees: Array = []
	var tries := 0
	while tries < 4000 and trees.size() < 30:
		var x: float = rng.range(-SP.straightHalf - 12, SP.straightHalf + 12)
		var z: float = rng.range(-SP.lawn + 2, SP.lawn - 2)
		tries += 1
		if stadiumDist(x, z) > SP.lawn - 2.2: continue
		if onPath.call(x, z, 2.2) or inPlay.call(x, z, 2.5): continue
		var near := false
		for t in trees:
			if Vector2(t.x - x, t.z - z).length() < 8: near = true; break
		if near: continue
		var kind := "plane" if rng.chance(0.65) else "ficus"
		var height: float = rng.range(6, 12)
		trees.append({"x": x, "z": z, "kind": kind, "height": height, "seed": floori(rng.next() * 1e9)})
	var benches: Array = []
	for x in [-50, -40, -18, -6, 6, 18, 40]:
		for side in [-1, 1]:
			benches.append({"x": x + rng.range(-1, 1), "z": side * 2.6, "heading": 0.0 if side < 0 else PI})
	return {"paths": paths, "playground": playground, "trees": trees, "benches": benches}

# ---------- furniture (positions the sim collides with and the roads view renders) ----------
static func _ring(r: float, step: float, phase: float = 0.0) -> Array:
	var pts: Array = []
	var L: float = 2 * SP.straightHalf * 2 + 2 * PI * r
	var s := phase
	while s < L:
		pts.append(stadiumPoint(r, s / L))
		s += step
	return pts

static func buildFurniture(seed_: int, _lots: Array) -> Array:
	var rng = RngLib.makeRng(seed_)
	var f: Array = []
	var PO: float = STREET.propertyOffset; var HW: float = STREET.halfWidth
	var curbIn := HW + 1.15  # furniture line on outer-street sidewalks (≥ 0.8 m clear of parked cars: play-test wedge)
	for s in streets:
		var cross: Array = [-84.0, 84.0] if s.axis == "z" else [-125.0, 125.0]
		for side in [-1, 1]:
			var off: float = s.at + side * curbIn
			var blockSide: bool = signf(-s.at) == side  # sidewalk facing our block
			# street lights every 30 m, staggered per side
			var a: float = -STREET_EXTENT + (15 if side > 0 else 0)
			while a <= STREET_EXTENT:
				var skip := false
				for c in cross:
					if absf(a - c) < PO + 2: skip = true
				if not skip:
					var x: float = off if s.axis == "z" else a
					var z: float = a if s.axis == "z" else off
					f.append({"kind": "streetlight", "x": x, "z": z, "heading": ((-PI / 2 if side > 0 else PI / 2) if s.axis == "z" else (PI if side > 0 else 0.0))})
				a += 30
			if not blockSide: continue
			# meters along the block-side curb
			var lim: float = BLOCK.z if s.axis == "z" else BLOCK.x
			a = -lim + 4
			while a < lim - 4:
				if not (s.axis == "z" and absf(a) < SP.stub.walkHalf + 2):
					var x: float = off if s.axis == "z" else a
					var z: float = a if s.axis == "z" else off
					if not rng.chance(0.08):
						f.append({"kind": "meter", "x": x, "z": z, "heading": 0.0})
				a += 6.2
			var hyd: Array = [-40.0, 40.0] if s.axis == "z" else [-60.0, 30.0]
			for ha in hyd:
				var x: float = off if s.axis == "z" else ha + 3
				var z: float = ha + 3 if s.axis == "z" else off
				f.append({"kind": "hydrant", "x": x, "z": z, "heading": 0.0})
	# corner items: newsboxes, payphone, trash can, mailbox — on block-side corners
	for sx in [-1, 1]:
		for sz in [-1, 1]:
			var x: float = sx * (BLOCK.x + 1.2); var z: float = sz * (BLOCK.z + 1.2)
			f.append({"kind": "newsbox", "x": x - sx * 3, "z": z + sz * 0.6, "heading": 0.0 if sz > 0 else PI})
			f.append({"kind": "newsbox", "x": x - sx * 3.7, "z": z + sz * 0.6, "heading": 0.0 if sz > 0 else PI})
			f.append({"kind": "trashcan", "x": x - sx * 0.2, "z": z - sz * 3, "heading": 0.0})
			if sx == sz: f.append({"kind": "payphone", "x": x - sx * 6, "z": z + sz * 1.6, "heading": 0.0 if sz > 0 else PI})
			else: f.append({"kind": "mailbox", "x": x - sx * 5, "z": z + sz * 1.5, "heading": 0.0 if sz > 0 else PI})
	f.append({"kind": "busstop", "x": 125 - (HW + 1.6), "z": -30.0, "heading": PI / 2})
	# South Park: park lamps on park-side sidewalk, cobra heads on the outer sidewalk
	for p in _ring(SP.innerCurb - 0.5, 22, 5): f.append({"kind": "parklamp", "x": p.x, "z": p.z, "heading": p.heading})
	for p in _ring(SP.outerCurb + 1.15, 34, 12):
		if absf(p.z) < SP.stub.walkHalf + 2 and absf(p.x) > SP.straightHalf: continue
		f.append({"kind": "streetlight", "x": p.x, "z": p.z, "heading": p.heading - PI / 2})
	for p in _ring(SP.outerCurb + 1.15, 17, 3):
		if absf(p.z) < SP.stub.walkHalf + 2 and absf(p.x) > SP.straightHalf: continue
		if rng.chance(0.4): f.append({"kind": "streettree", "x": p.x, "z": p.z, "heading": 0.0, "seed": floori(rng.next() * 1e9)})
	for p in _ring(SP.innerCurb - 0.6, 40, 20): f.append({"kind": "trashcan", "x": p.x, "z": p.z, "heading": 0.0})
	# stop signs where the stubs meet 2nd/3rd
	for ex in [-1, 1]:
		f.append({"kind": "stopsign", "x": ex * (BLOCK.x - 0.6), "z": ex * (SP.stub.roadHalf + 0.8), "heading": -PI / 2 if ex > 0 else PI / 2})
	return f

## Point on a stadium loop of half-width r. t ∈ [0,1). Starts at (−S, −r) heading +X (north straight).
static func stadiumPoint(r: float, t: float) -> Dictionary:
	var S: float = SP.straightHalf
	var L: float = 4 * S + 2 * PI * r
	var s: float = fmod(fmod(t, 1.0) + 1.0, 1.0) * L
	if s < 2 * S: return {"x": -S + s, "z": -r, "heading": PI / 2}
	s -= 2 * S
	if s < PI * r:
		var a := s / r
		return {"x": S + r * sin(a), "z": -r * cos(a), "heading": PI / 2 - a}
	s -= PI * r
	if s < 2 * S: return {"x": S - s, "z": r, "heading": -PI / 2}
	s -= 2 * S
	var a2 := s / r
	return {"x": -S - r * sin(a2), "z": r * cos(a2), "heading": -PI / 2 - a2}

static func stadiumLength(r: float) -> float:
	return 4 * SP.straightHalf + 2 * PI * r

# ---------- lanes (for traffic) ----------
static func buildLanes() -> Array:
	var lanes_: Array = []
	var L: float = STREET.lane; var E := STREET_EXTENT
	for s in streets:
		var offs: Array = [-1.5 * L, -0.5 * L, 0.5 * L, 1.5 * L] if s.oneWay else [0.5 * L, 1.5 * L, -0.5 * L, -1.5 * L]
		for i in offs.size():
			var o: float = offs[i]
			# travel direction along the axis: +1 or −1
			var dir: int
			if s.oneWay: dir = s.flow
			else: dir = 1 if i < 2 else -1
			# right-hand traffic: for 'z' streets, +Z travel sits at −X offset; for 'x' streets, +X travel sits at +Z offset
			var off: float = absf(o) * (signf(o) if s.oneWay else float(-dir if s.axis == "z" else dir))
			var a0 := -E * dir; var a1 := E * dir
			var p0 := {"x": s.at + off, "z": a0} if s.axis == "z" else {"x": a0, "z": s.at + off}
			var p1 := {"x": s.at + off, "z": a1} if s.axis == "z" else {"x": a1, "z": s.at + off}
			lanes_.append({"id": "%s-%d" % [s.id, i], "street": s.id, "kind": "line", "p0": p0, "p1": p1, "dir": dir, "offset": off, "curbSide": absf(off) > L})
	# South Park loop: inner lane (r = 21) travels +X on the north straight, outer lane (r = 24) the reverse
	lanes_.append({"id": "sp-inner", "street": "southpark", "kind": "loop", "r": SP.innerCurb + SP.parking + SP.lane / 2, "reverse": false})
	lanes_.append({"id": "sp-outer", "street": "southpark", "kind": "loop", "r": SP.outerCurb - SP.parking - SP.lane / 2, "reverse": true})
	return lanes_

# ---------- curb uses: driveways and painted curbs (shared by roads paint, buildings doors, parking) ----------
# driveways: { lot, street, side, along, width } — side = which side of the street centre (−1/+1), along = position on the street axis.
# zones: { street, side, a0, a1, kind: 'red' | 'yellow' | 'green' } — red = hydrant / bus stop (no parking), yellow = loading, green = short-term.
static func buildCurbs(seed_: int, lots_: Array, furniture_: Array) -> Dictionary:
	var rng = RngLib.makeRng(seed_)
	var driveways: Array = []; var zones: Array = []
	for lot in lots_:
		var s = streetById.get(lot.street)
		if s == null: continue
		var cxL: float = (lot.x0 + lot.x1) / 2; var czL: float = (lot.z0 + lot.z1) / 2
		var side := signf((cxL if s.axis == "z" else czL) - s.at)
		var along: float = czL if s.axis == "z" else cxL
		var len: float = lot.z1 - lot.z0 if s.axis == "z" else lot.x1 - lot.x0
		if lot.arch == "industrial" or lot.arch == "parking":
			var width := 6.0 if lot.arch == "parking" else 4.4
			var a: float = along + (0.0 if lot.arch == "parking" else rng.range(-0.25, 0.25) * (len - width - 2))
			driveways.append({"lot": lot.id, "street": s.id, "side": side, "along": a, "width": width})
		elif not lot.context and lot.arch == "commercial" and rng.chance(0.4):
			zones.append({"street": s.id, "side": side, "a0": along - 3.5, "a1": along + 3.5, "kind": "yellow" if rng.chance(0.75) else "green"})
	for fu in furniture_:
		if fu.kind != "hydrant" and fu.kind != "busstop": continue
		var s = null
		for c in streets:
			if absf((fu.x if c.axis == "z" else fu.z) - c.at) < STREET.propertyOffset: s = c; break
		if s == null: continue
		var side := signf((fu.x if s.axis == "z" else fu.z) - s.at); var along: float = fu.z if s.axis == "z" else fu.x
		var half := 9.0 if fu.kind == "busstop" else 1.6
		zones.append({"street": s.id, "side": side, "a0": along - half, "a1": along + half, "kind": "red"})
	return {"driveways": driveways, "zones": zones}

# ---------- parking slots ----------
static func buildParking(curbs_: Dictionary) -> Array:
	var slots: Array = []
	var PL: float = STREET.halfWidth - STREET.parking / 2  # 7.8
	for s in streets:
		for side in [-1, 1]:
			var a: float = -STREET_EXTENT + 10
			while a < STREET_EXTENT - 10:
				if _parkingSlotOk(s, side, a, curbs_):
					# heading: parked with traffic flow on that side (right-hand)
					var heading: float
					if s.axis == "z": heading = PI if (s.flow < 0 if s.oneWay else side > 0) else 0.0
					else: heading = -PI / 2 if (s.flow < 0 if s.oneWay else side < 0) else PI / 2
					var x: float = s.at + side * PL if s.axis == "z" else a
					var z: float = a if s.axis == "z" else s.at + side * PL
					slots.append({"x": x, "z": z, "heading": heading, "street": s.id})
				a += 6.4
	for rr in [[SP.innerCurb + SP.parking / 2, false], [SP.outerCurb - SP.parking / 2, true]]:
		var r: float = rr[0]; var rev: bool = rr[1]
		var L := stadiumLength(r); var n := floori(L / 6.2)
		for i in n:
			var p := stadiumPoint(r, float(i) / n)
			if absf(p.z) < SP.stub.roadHalf + 4 and absf(p.x) > SP.straightHalf: continue
			slots.append({"x": p.x, "z": p.z, "heading": p.heading + PI if rev else p.heading, "street": "southpark"})
	return slots

## The `continue` conditions of buildParking's straight-street loop (JS: inline in the loop).
static func _parkingSlotOk(s: Dictionary, side: int, a: float, curbs_: Dictionary) -> bool:
	# skip only where a cross street meets this one (not every crossing coordinate on every street)
	for c in streets:
		if c.axis != s.axis and absf(a - c.at) < STREET.propertyOffset + 4: return false
	if s.axis == "z" and absf(a) < SP.stub.walkHalf + 3 and side == signf(-s.at): return false
	# keep driveways and painted curbs clear (a car is ~5 m long: 2.2 m margin each way from the slot centre)
	for d in curbs_.driveways:
		if d.street == s.id and d.side == side and absf(d.along - a) < d.width / 2 + 2.2: return false
	for zn in curbs_.zones:
		if zn.street == s.id and zn.side == side and zn.kind != "green" and a > zn.a0 - 2.2 and a < zn.a1 + 2.2: return false
	return true

# ---------- signals ----------
static func buildSignals() -> Array:
	var sig: Array = []
	for x in [-125, 125]:
		for z in [-84, 84]:
			sig.append({"id": "sig%s%s" % ["E" if x > 0 else "W", "S" if z > 0 else "N"], "x": float(x), "z": float(z), "offset": float((0 if x > 0 else 17) + (9 if z > 0 else 0))})
	return sig

static func createLayout(seed_: int = 2000):
	var lots_ := buildLots(seed_)
	var furniture_ := buildFurniture(seed_ + 2, lots_)
	var curbs_ := buildCurbs(seed_ + 3, lots_, furniture_)
	# main entrance of every built lot, on its front property line: buildings draws its main door here,
	# pedestrians enter and leave here. Deterministic from the lot's own seed.
	for l in lots_:
		if l.arch == "parking": continue
		var alongX: bool = l.front == "+z" or l.front == "-z"
		var a0: float = l.x0 if alongX else l.z0
		var a1: float = l.x1 if alongX else l.z1
		var len := a1 - a0
		var u: float = float((l.seed >> 8) % 1000) / 1000.0 - 0.5     # −0.5..0.5
		var a: float
		if l.arch == "victorian": a = a0 + 1.6 if u < 0 else a1 - 1.6  # SF Victorians: side entry beside the bay
		else: a = (a0 + a1) / 2 + u * maxf(0.0, len - 5) * 0.5          # stay ≥ 2.5 m from the lot corners
		if l.arch == "industrial":                                       # keep the personnel door ≥ 3.5 m from the curb driveway
			var d = null
			for dw in curbs_.driveways:
				if dw.lot == l.id: d = dw; break
			if d != null and absf(d.along - a) < d.width / 2 + 3.5:
				var lo: float = d.along - d.width / 2 - 3.5; var hi: float = d.along + d.width / 2 + 3.5
				a = lo if (lo - a0 >= 2.5) and (lo - a0 >= a1 - hi) else minf(hi, a1 - 2.5)
		var fx = l.x1 if l.front == "+x" else (l.x0 if l.front == "-x" else null)
		var fz = l.z1 if l.front == "+z" else (l.z0 if l.front == "-z" else null)
		l.entry = {"x": a, "z": fz} if alongX else {"x": fx, "z": a}
	var L = new()
	L.seed = seed_
	L.lots = lots_
	L.park = buildPark(seed_ + 1)
	L.furniture = furniture_
	L.curbs = curbs_
	L.lanes = buildLanes()
	L.parking = buildParking(curbs_)
	L.signals = buildSignals()
	L.spawn = {"x": 0.0, "z": -(SP.outerCurb + 1.5), "heading": PI / 2}
	return L

## PEOPLE builder owns this file: pedestrians. Line-by-line port of ../southpark/src/sim/pedestrians.mjs
## (same graph, rules and constants; see that file's header for the design notes).
## Plain deterministic GDScript: no nodes, no randf(), no clock; randomness only from the rng passed in.
##
##   const PedLib = preload("res://sim/pedestrians.gd")
##   var ped = PedLib.createPedestrians(layout, rng.fork("peds"), {"minutes": 990.0})
##   state.peds = ped.peds            # Array of Dictionaries, refreshed in place every step
##   ped.step(dt, world)              # world.state: time.minutes, player, cars, parked, signals
##   ped.activeCount, ped.graph {nodes, edges, spots, doors, portals, obstacles}
##
## GDScript is far slower than JS, so the per-step data is flattened: nodes and edges into packed arrays
## (NX, NZ, NK / EA, EB, ET, EW, EL, EUX, EUZ, ED), obstacles into OBT + OBF (stride 6). The Dictionary
## versions stay as built for graph and debugging. Sorts carry an index tie-break, because sort_custom is not
## stable and JS Array.sort is.
extends RefCounted

const LayoutLib = preload("res://sim/layout.gd")

const PED := {"count": 150, "radius": 0.28, "runSpeed": 2.6}
const KIND_MIX := {"office": 0.34, "dotcom": 0.26, "resident": 0.2, "courier": 0.08, "elder": 0.07, "worker": 0.05}
const SPEED := {"office": [1.3, 1.55], "dotcom": [1.25, 1.6], "resident": [1.1, 1.4], "courier": [1.45, 1.75], "elder": [0.85, 1.15], "worker": [1.2, 1.45]}
const OB_R := {"streetlight": 0.22, "parklamp": 0.16, "hydrant": 0.25, "streettree": 0.4, "trashcan": 0.35, "mailbox": 0.35, "payphone": 0.45, "newsbox": 0.32, "stopsign": 0.08, "meter": 0.1}
## Car footprints, the same numbers as KINDS in traffic.mjs (only W and L are used here).
const KINDS := {"sedan": {"L": 4.7, "W": 1.8}, "compact": {"L": 4.2, "W": 1.7}, "pickup": {"L": 5.2, "W": 1.9}, "van": {"L": 5.0, "W": 2.0}, "cab": {"L": 4.7, "W": 1.8}, "boxy": {"L": 4.8, "W": 1.75}}
const M_OFF := 0
const M_WALK := 1
const M_WAIT := 2
const M_SPOT := 3
const M_TOSPOT := 4
const M_TONODE := 5
const T_WALK := 0
const T_SIGNAL := 1
const T_FREE := 2
const FAR := 1e4

## Crowd fraction by time of day (minutes since midnight): a Friday in SoMa, thinning after dark.
static func crowdFraction(m: float) -> float:
	const k := [[0, 0.08], [360, 0.06], [480, 0.6], [540, 0.85], [720, 1], [1050, 1], [1100, 0.7], [1170, 0.42], [1260, 0.3], [1380, 0.15], [1440, 0.08]]
	for i in range(1, k.size()):
		if m <= k[i][0]:
			var a: float = k[i - 1][0]; var va: float = k[i - 1][1]; var b: float = k[i][0]; var vb: float = k[i][1]
			return va + (vb - va) * (m - a) / (b - a)
	return 0.08

static func hyp(a: float, b: float) -> float: return sqrt(a * a + b * b)
static func jsRound(x: float) -> int: return floori(x + 0.5)
static func sgn(x: float) -> float: return 1.0 if x > 0 else (-1.0 if x < 0 else 0.0)

static func createPedestrians(layout, rng, opts: Dictionary = {}):
	var p = new()
	p._build(layout, rng, opts)
	return p

# ---------------------------------------------------------------------------------------------- state
var layout
var rng
var HW: float; var WALK: float; var CURB: float; var S: float; var RO: float; var RI: float
var nodes: Array = []
var edges: Array = []
var spots: Array = []
var doors: Array = []
var doorNodes: Array = []
var portalNodes: Array = []
var peds: Array = []
var graph: Dictionary
var activeCount := 0
var spawnT := 0.0
var thinK := 0
var overTarget := false
var parkedAdded := false
var busStop = null
# flattened graph
var NX := PackedFloat64Array(); var NZ := PackedFloat64Array(); var NK := PackedInt32Array()
var EA := PackedInt32Array(); var EB := PackedInt32Array(); var ET := PackedInt32Array(); var ED := PackedInt32Array()
var EW := PackedFloat64Array(); var EL := PackedFloat64Array(); var EUX := PackedFloat64Array(); var EUZ := PackedFloat64Array()
# obstacles: OBT type (0 circle x z r | 1 box x0 z0 x1 z1 | 2 obb x z hw hl s c), OBLOT 1 for lots, OBF stride 6
const OC := 4.0
const OG := 120
const OO := OG * OC / 2
var obCells: Array = []
var ob: Array = []
var OBT := PackedInt32Array(); var OBLOT := PackedInt32Array(); var OBF := PackedFloat64Array()
# peds
var N := 0
var R := 0.28
var X := PackedFloat64Array(); var Z := PackedFloat64Array(); var Y := PackedFloat64Array(); var VX := PackedFloat64Array(); var VZ := PackedFloat64Array()
var HD := PackedFloat64Array(); var SPD := PackedFloat64Array(); var LAT := PackedFloat64Array(); var TMR := PackedFloat64Array()
var E := PackedInt32Array(); var DIR := PackedInt32Array(); var MODE := PackedInt32Array(); var SPOT := PackedInt32Array(); var PREV := PackedInt32Array()
var TGTN := PackedInt32Array(); var HOLD := PackedFloat64Array(); var STUCK := PackedFloat64Array(); var SBEST := PackedFloat64Array(); var LASTE := PackedInt32Array()
var FADE := PackedFloat64Array(); var LEAVE := PackedInt32Array()
# neighbour grid (2 m cells)
const GC := 2.0
const GG := 240
const GO := GG * GC / 2
var head := PackedInt32Array(); var nxt := PackedInt32Array(); var cellOf := PackedInt32Array()
var _ax := 0.0
var _az := 0.0

# ---------------------------------------------------------------------------------------------- helpers (build)
func yAt(x: float, z: float) -> float:
	if absf(x) < LayoutLib.BLOCK.x and absf(z) < LayoutLib.BLOCK.z and LayoutLib.stadiumDist(x, z) < LayoutLib.SP.lawn: return LayoutLib.H.lawn
	return LayoutLib.groundHeight(x, z)

func node(x: float, z: float, kind: int = 0) -> int:
	for i in nodes.size():
		var n: Dictionary = nodes[i]
		if absf(n.x - x) < 0.4 and absf(n.z - z) < 0.4:
			if kind: n.kind = kind
			return i
	nodes.append({"x": x, "z": z, "kind": kind, "adj": [], "spots": []})
	return nodes.size() - 1

func edge(a: int, b: int, type: int = T_WALK, w: float = 0.7, extra: Dictionary = {}) -> int:
	if a == b: return -1
	var A: Dictionary = nodes[a]; var B: Dictionary = nodes[b]
	var len_ := hyp(B.x - A.x, B.z - A.z)
	var e := {"a": a, "b": b, "type": type, "w": w, "len": len_, "ux": (B.x - A.x) / len_, "uz": (B.z - A.z) / len_, "sig": -1, "need": 0, "door": false, "lat": 0.0}
	e.merge(extra, true)
	edges.append(e); A.adj.append(edges.size() - 1); B.adj.append(edges.size() - 1)
	return edges.size() - 1

func chain(ids: Array, w: float) -> void:
	for i in range(1, ids.size()): edge(ids[i - 1], ids[i], T_WALK, w)

static func segDist(px: float, pz: float, ax: float, az: float, bx: float, bz: float) -> float:
	var dx := bx - ax; var dz := bz - az
	var t := maxf(0.0, minf(1.0, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz)))
	return hyp(px - ax - dx * t, pz - az - dz * t)

static func _byA(p: Dictionary, q: Dictionary) -> bool:
	return p.a < q.a or (p.a == q.a and p._i < q._i)
static func _byT(p: Dictionary, q: Dictionary) -> bool:
	return p.t < q.t or (p.t == q.t and p._i < q._i)

func stS(r: float, x: float, z: float) -> float:
	var L: float = LayoutLib.stadiumLength(r)
	var s: float
	if absf(x) <= S: s = x + S if z < 0 else 2 * S + PI * r + (S - x)
	elif x > S: s = 2 * S + atan2(x - S, -z) * r
	else: s = 4 * S + PI * r + atan2(-S - x, z) * r
	return fmod(fmod(s, L) + L, L) / L

func ring(r: float, extraT: Array, skipStub: bool, stubZ: float) -> Array:
	var L: float = LayoutLib.stadiumLength(r)
	var ts: Array = []
	var s := 0.0
	while s < L - 4: ts.append({"t": s / L}); s += 10
	for e in extraT: ts.append(e)
	for i in ts.size(): ts[i]["_i"] = i
	ts.sort_custom(_byT)
	var ids: Array = []
	for e in ts:
		var pt: Dictionary = LayoutLib.stadiumPoint(r, e.t)
		var id := node(pt.x, pt.z); e["id"] = id; ids.append(id)
	for i in ids.size():
		var a: int = ids[i]; var b: int = ids[(i + 1) % ids.size()]
		var mx: float = (nodes[a].x + nodes[b].x) / 2; var mz: float = (nodes[a].z + nodes[b].z) / 2
		if skipStub and absf(mx) > S and absf(mz) < stubZ: continue
		edge(a, b, T_WALK, 0.6)
	return ts

static func local(x: float, z: float, h: float, lx: float, lz: float) -> Array:
	return [x + lx * cos(h) + lz * sin(h), z - lx * sin(h) + lz * cos(h)]

func addOb(t: int, f: Array, lot: int, x0: float, z0: float, x1: float, z1: float) -> void:
	var id := OBT.size()
	OBT.append(t); OBLOT.append(lot)
	for k in 6: OBF.append(f[k] if k < f.size() else 0.0)
	var i0 := maxi(0, floori((x0 - 1 + OO) / OC)); var i1 := mini(OG - 1, floori((x1 + 1 + OO) / OC))
	var j0 := maxi(0, floori((z0 - 1 + OO) / OC)); var j1 := mini(OG - 1, floori((z1 + 1 + OO) / OC))
	for i in range(i0, i1 + 1):
		for j in range(j0, j1 + 1):
			var c: PackedInt32Array = obCells[i * OG + j]; c.append(id); obCells[i * OG + j] = c

func circle(x: float, z: float, r: float, tag: String) -> void:
	ob.append({"t": 0, "x": x, "z": z, "r": r, "tag": tag})
	addOb(0, [x, z, r], 0, x - r, z - r, x + r, z + r)

func obb(x: float, z: float, hw: float, hl: float, h: float, tag: String) -> void:
	var r := hyp(hw, hl)
	ob.append({"t": 2, "x": x, "z": z, "hw": hw, "hl": hl, "s": sin(h), "c": cos(h), "tag": tag})
	addOb(2, [x, z, hw, hl, sin(h), cos(h)], 0, x - r, z - r, x + r, z + r)

func box(x0: float, z0: float, x1: float, z1: float, tag: String) -> void:
	ob.append({"t": 1, "x0": x0, "z0": z0, "x1": x1, "z1": z1, "tag": tag})
	addOb(1, [x0, z0, x1, z1], 1 if tag == "lot" else 0, x0, z0, x1, z1)

# ---------------------------------------------------------------------------------------------- build
func _build(layout_, rng_, opts: Dictionary) -> void:
	layout = layout_; rng = rng_
	var STREET: Dictionary = LayoutLib.STREET; var SP: Dictionary = LayoutLib.SP; var BLOCK: Dictionary = LayoutLib.BLOCK
	var streets: Array = LayoutLib.streets; var park: Dictionary = layout.park; var furniture: Array = layout.furniture
	var lots: Array = layout.lots; var Hh: Dictionary = LayoutLib.H
	HW = STREET.halfWidth; WALK = HW + 2.0; CURB = HW + 0.45; S = SP.straightHalf
	RO = SP.outerCurb + SP.outerWalk / 2; RI = SP.lawn + SP.parkWalk / 2

	# doors: block and context lots facing an outer street or South Park (not parking lots)
	for l in lots:
		if l.arch == "parking": continue
		var cx: float = (l.x0 + l.x1) / 2; var cz: float = (l.z0 + l.z1) / 2
		var off := 0.35
		var x: float; var z: float
		var en = l.get("entry")
		var ex: float = en.x if en else cx; var ez: float = en.z if en else cz   # the main door buildings draws (lot.entry)
		if l.front == "+x": x = l.x1 + off; z = ez
		elif l.front == "-x": x = l.x0 - off; z = ez
		elif l.front == "+z": x = ex; z = l.z1 + off
		else: x = ex; z = l.z0 - off
		if l.street == "southpark" and absf(x) > S: continue   # wedge fronts sit off the ring
		doors.append({"x": x, "z": z, "street": l.street, "lot": l.id})

	# outer streets: both sidewalks, cut at the junctions
	var EXT := {"z": BLOCK.z + 70, "x": BLOCK.x + 70}
	for f in furniture:
		if f.kind == "busstop": busStop = f; break
	for s in streets:
		var cross: Array = []
		for c in streets:
			if c.axis != s.axis: cross.append(float(c.at))
		cross.sort()
		var ext: float = EXT.z + 12 if s.axis == "z" else EXT.x + 12
		for side in [-1, 1]:
			var u: float = s.at + side * WALK
			var blockSide: bool = sgn(-s.at) == side
			var segs := [[-ext, cross[0] - WALK], [cross[0] + WALK, cross[1] - WALK], [cross[1] + WALK, ext]]
			for sg_ in segs:
				var a0: float = sg_[0]; var a1: float = sg_[1]
				var stops: Array = [{"a": a0, "kind": 2 if a0 == -ext else 0}, {"a": a1, "kind": 2 if a1 == ext else 0}]
				var a := a0 + 12
				while a < a1 - 6: stops.append({"a": a}); a += 12
				for d in doors:
					if d.street != s.id: continue
					var da: float = d.z if s.axis == "z" else d.x; var dd: float = d.x if s.axis == "z" else d.z
					if sgn(dd - s.at) != side or da < a0 + 1 or da > a1 - 1: continue
					stops.append({"a": da, "door": d})
				# stub mouths on the 2nd/3rd block-side sidewalk: an unmarked-by-signal crossing with curb nodes
				var stub := false
				if s.axis == "z" and blockSide and a0 < 0 and a1 > 0:
					stub = true
					for sg in [-1, 1]:
						stops.append({"a": sg * (SP.stub.roadHalf + 0.4), "curb": sg}); stops.append({"a": sg * (SP.stub.roadHalf + 1.5), "stubJoin": sg})
				# bus shelter: the line steps behind it
				var bus = null
				if busStop and blockSide and s.axis == "z" and absf(busStop.x - u) < 2 and busStop.z > a0 and busStop.z < a1:
					bus = busStop
					for k in [-4.0, -2.2, 2.2, 4.0]: stops.append({"a": busStop.z + k, "bus": absf(k) < 3})
				for i in stops.size(): stops[i]["_i"] = i
				stops.sort_custom(_byA)
				var prev := -1; var prevStop = null
				for st in stops:
					if stub and absf(st.a) < SP.stub.roadHalf + 0.3: continue
					if bus and absf(st.a - bus.z) < 2.0 and not st.get("bus", false): continue
					var du: float = side * 1.0 if st.get("bus", false) else 0.0
					var id: int
					if s.axis == "z": id = node(u + du, st.a, st.get("kind", 0))
					else: id = node(st.a, u + du, st.get("kind", 0))
					if st.has("stubJoin"): nodes[id]["stubJoin"] = st.stubJoin
					if prev >= 0:
						var pb: bool = prevStop.get("bus", false); var sb: bool = st.get("bus", false)
						var isStubCross: bool = stub and prevStop.get("curb", 0) == -1 and st.get("curb", 0) == 1
						var narrow: bool = (pb and sb) or (pb and not sb) or (not pb and sb)
						edge(prev, id, T_FREE if isStubCross else T_WALK, 0.9 if isStubCross else (0.15 if narrow else 0.7), {"lat": 4.5} if isStubCross else {})
					if st.has("door"):
						var dn := node(st.door.x, st.door.z, 1); edge(id, dn, T_WALK, 0.15, {"door": true})
					if st.get("bus", false): nodes[id]["busNode"] = true
					prev = id; prevStop = st
	# crosswalks at the signalled junctions
	for si in layout.signals.size():
		var sg: Dictionary = layout.signals[si]
		var SX: float = sg.x; var SZ: float = sg.z
		for sz in [-1, 1]:   # across the street along Z (x = X): walk along x, needs 'ew' green
			var a := node(SX - WALK, SZ + sz * WALK); var b := node(SX + WALK, SZ + sz * WALK)
			var ca := node(SX - CURB, SZ + sz * WALK); var cb := node(SX + CURB, SZ + sz * WALK)
			edge(a, ca, T_WALK, 0.9); edge(ca, cb, T_SIGNAL, 1.1, {"sig": si, "need": 1}); edge(cb, b, T_WALK, 0.9)
		for sx in [-1, 1]:   # across the street along X (z = Z): walk along z, needs 'ns' green
			var a := node(SX + sx * WALK, SZ - WALK); var b := node(SX + sx * WALK, SZ + WALK)
			var ca := node(SX + sx * WALK, SZ - CURB); var cb := node(SX + sx * WALK, SZ + CURB)
			edge(a, ca, T_WALK, 0.9); edge(ca, cb, T_SIGNAL, 1.1, {"sig": si, "need": 0}); edge(cb, b, T_WALK, 0.9)
	# South Park rings
	var stubZ: float = SP.stub.roadHalf + 1.5
	var capX := S + sqrt(RO * RO - stubZ * stubZ)
	var outerExtra: Array = []
	for sx in [-1, 1]:
		for sz in [-1, 1]: outerExtra.append({"t": stS(RO, sx * capX, sz * stubZ), "stub": [sx, sz]})
	for d in doors:
		if d.street == "southpark": outerExtra.append({"t": stS(RO, d.x, d.z), "door": d})
	# unmarked loop crossings at the caps, away from every parking slot
	var spSlots: Array = []
	for p in layout.parking:
		if p.street == "southpark": spSlots.append(p)
	var capCross: Array = []
	for sx in [-1, 1]:
		for sz in [-1, 1]:
			for deg in range(14, 71):
				var ph := deg * PI / 180
				var cx: float = cos(ph) * sx; var cz: float = sin(ph) * sz
				var ax: float = sx * S + cx * SP.innerCurb; var az: float = cz * SP.innerCurb
				var bx: float = sx * S + cx * SP.outerCurb; var bz: float = cz * SP.outerCurb
				var hit := false
				for p in spSlots:
					if segDist(p.x, p.z, ax, az, bx, bz) < 3.4: hit = true; break
				if hit: continue
				capCross.append({"cx": cx, "cz": cz, "sx": sx}); break
	var innerExtra: Array = []
	for c in capCross:
		innerExtra.append({"t": stS(RI, S * c.sx + c.cx * RI, c.cz * RI), "cross": c})
		outerExtra.append({"t": stS(RO, S * c.sx + c.cx * RO, c.cz * RO), "cross": c})
	var spine: Dictionary
	var crossPaths: Array = []
	for p in park.paths:
		if p.z0 == p.z1 and spine.is_empty(): spine = p
		if p.x0 == p.x1: crossPaths.append(p)
	for sx in [-1, 1]: innerExtra.append({"t": stS(RI, sx * (S + RI), spine.z0), "spineEnd": sx})
	for cp in crossPaths:
		for sz in [-1, 1]: innerExtra.append({"t": stS(RI, cp.x0, sz * RI), "crossPath": cp})
	var outerTs := ring(RO, outerExtra, true, stubZ)
	var innerTs := ring(RI, innerExtra, false, stubZ)
	for e in outerTs:
		if e.has("door"): edge(e.id, node(e.door.x, e.door.z, 1), T_WALK, 0.15, {"door": true})
	# stub sidewalks: outer ring <-> 2nd/3rd sidewalk
	var nn0 := nodes.size()
	for ni in nn0:
		var n: Dictionary = nodes[ni]
		if not n.has("stubJoin"): continue
		var sx := sgn(n.x); var sz: int = n.stubJoin
		for e in outerTs:
			if e.has("stub") and e.stub[0] == sx and e.stub[1] == sz: edge(e.id, ni, T_WALK, 0.7); break
	# loop crossings
	for c in capCross:
		var i0 := -1; var o0 := -1
		for e in innerTs:
			if is_same(e.get("cross"), c): i0 = e.id; break
		for e in outerTs:
			if is_same(e.get("cross"), c): o0 = e.id; break
		var ci := node(S * c.sx + c.cx * (SP.innerCurb + 0.4), c.cz * (SP.innerCurb + 0.4))
		var co := node(S * c.sx + c.cx * (SP.outerCurb - 0.4), c.cz * (SP.outerCurb - 0.4))
		edge(i0, ci, T_WALK, 0.4); edge(ci, co, T_FREE, 0.7, {"lat": 8.0}); edge(co, o0, T_WALK, 0.4)
	# park: spine (stops at the east cross path: the playground sits on its east end) and cross paths
	var benchXs: Array = []
	for b in park.benches:
		if not benchXs.has(b.x): benchXs.append(b.x)
	var maxCP := -INF
	for cp in crossPaths: maxCP = maxf(maxCP, cp.x0)
	var xs: Array = [-(S + RI), spine.x0]
	for cp in crossPaths: xs.append(cp.x0)
	for x in benchXs:
		if x < maxCP: xs.append(x)
	xs.sort()
	var sids: Array = []
	for x in xs: sids.append(node(x, spine.z0))
	chain(sids, 0.9)
	for cp in crossPaths:
		chain([node(cp.x0, -RI), node(cp.x0, -RI / 2), node(cp.x0, spine.z0), node(cp.x0, RI / 2), node(cp.x0, RI)], 0.6)

	# ---------------------------------------------------------------- spots (sit, wait, chat)
	for b in park.benches:
		for lx in [-0.5, 0.45]:
			var q := local(b.x, b.z, b.heading, lx, -0.06)
			var best := -1; var bd := 1e9
			for i in nodes.size():
				var n: Dictionary = nodes[i]
				if absf(n.z - spine.z0) < 0.1:
					var d := hyp(n.x - q[0], n.z - q[1])
					if d < bd: bd = d; best = i
			spots.append({"x": q[0], "z": q[1], "y": Hh.lawn, "heading": b.heading, "pose": "sit", "node": best, "occ": -1, "kind": "bench"})
			if bd < 3.5: nodes[best].spots.append(spots.size() - 1)
	if busStop:
		var bn := -1
		for i in nodes.size():
			if nodes[i].get("busNode", false) and nodes[i].z > busStop.z: bn = i; break
		for row in [[-1.45, -0.4, "wait", 0.2], [0.35, -0.42, "sit", 0.0], [0.5, 1.2, "wait", 1.35], [2.95, 0.95, "wait", 0.85], [-2.7, 0.75, "strap", -0.55]]:
			var jx: float = rng.range(-0.1, 0.1); var jz: float = rng.range(-0.08, 0.08)
			var q := local(busStop.x, busStop.z, busStop.heading, row[0] + jx, row[1] + jz)
			var hd: float = busStop.heading + row[3] + rng.range(-0.2, 0.2)
			var pose: String = row[2]
			if pose == "strap" and rng.chance(0.5): pose = "stand"
			spots.append({"x": q[0], "z": q[1], "y": Hh.sidewalk, "heading": hd, "pose": pose, "node": bn, "occ": -1, "kind": "bus"})
			nodes[bn].spots.append(spots.size() - 1)
	# chat pairs outside a few doors (smokers outside the lofts, two neighbours on a stoop)
	var cand: Array = []
	for e in edges:
		if e.door: cand.append(e)
	var k := 0
	while k < 4 and cand.size() > 0:
		var e: Dictionary = cand.pop_at(floori(rng.next() * cand.size()))
		var ln: int = e.b if nodes[e.a].kind == 1 else e.a
		var dn: int = e.b if ln == e.a else e.a
		var Ln: Dictionary = nodes[ln]; var Dn: Dictionary = nodes[dn]
		var ux: float = (Dn.x - Ln.x) / e.len; var uz: float = (Dn.z - Ln.z) / e.len
		var mx: float = Ln.x + ux * e.len * 0.55; var mz: float = Ln.z + uz * e.len * 0.55
		var px := -uz; var pz := ux
		for sg in [-1, 1]:
			var hd: float = atan2(-px * sg, -pz * sg) + rng.range(-0.3, 0.3)
			spots.append({"x": mx + px * sg * 0.45, "z": mz + pz * sg * 0.45, "y": yAt(mx, mz), "heading": hd, "pose": "stand", "node": ln, "occ": -1, "kind": "chat"})
		k += 1
	for i in nodes.size():
		if nodes[i].kind == 1: doorNodes.append(i)
		if nodes[i].kind == 2: portalNodes.append(i)
	# flatten the graph for the step
	for n in nodes: NX.append(n.x); NZ.append(n.z); NK.append(n.kind)
	for e in edges:
		EA.append(e.a); EB.append(e.b); ET.append(e.type); ED.append(1 if e.door else 0)
		EW.append(e.w); EL.append(e.len); EUX.append(e.ux); EUZ.append(e.uz)

	# ---------------------------------------------------------------- static obstacles (grid, 4 m cells)
	obCells.resize(OG * OG)
	for i in OG * OG: obCells[i] = PackedInt32Array()
	for l in lots:
		if l.arch != "parking": box(l.x0, l.z0, l.x1, l.z1, "lot")
	for f in furniture:
		if OB_R.has(f.kind): circle(f.x, f.z, OB_R[f.kind], f.kind)
	if busStop: obb(busStop.x, busStop.z, 0.8, 1.95, busStop.heading + PI / 2, "busstop")
	for t in park.trees: circle(t.x, t.z, 0.5, "tree")
	for b in park.benches: obb(b.x, b.z - cos(b.heading) * 0.05, 0.3, 0.98, b.heading + PI / 2, "bench")
	circle(0, spine.z0 - spine.width / 2 - 0.6, 0.35, "fountain")   # drinking fountain by the spine
	var pg: Dictionary = park.playground
	box(pg.x0, pg.z0, pg.x1, pg.z1, "playground")

	# ---------------------------------------------------------------- ped arrays (fixed size)
	N = PED.count; R = PED.radius
	# (packed arrays are copy-on-write: resize each one by name, not through a loop variable)
	X.resize(N); Z.resize(N); Y.resize(N); VX.resize(N); VZ.resize(N); HD.resize(N); SPD.resize(N); LAT.resize(N); TMR.resize(N)
	HOLD.resize(N); STUCK.resize(N); SBEST.resize(N); FADE.resize(N)
	E.resize(N); DIR.resize(N); MODE.resize(N); SPOT.resize(N); PREV.resize(N); TGTN.resize(N); LASTE.resize(N); LEAVE.resize(N); nxt.resize(N); cellOf.resize(N)
	X.fill(0.0); Z.fill(0.0); Y.fill(0.0); VX.fill(0.0); VZ.fill(0.0); HD.fill(0.0); SPD.fill(0.0); LAT.fill(0.0); TMR.fill(0.0)
	HOLD.fill(0.0); STUCK.fill(0.0); SBEST.fill(0.0); E.fill(0); DIR.fill(0); MODE.fill(0); LEAVE.fill(0); nxt.fill(0)
	SPOT.fill(-1); PREV.fill(-1); TGTN.fill(-1); LASTE.fill(-1); FADE.fill(1.0); cellOf.fill(-1)
	head.resize(GG * GG); head.fill(-1)
	for i in N: peds.append({"id": i, "x": FAR, "y": -50.0, "z": FAR, "heading": 0.0, "speed": 0.0, "pose": "stand", "look": 0, "kind": "office", "sex": "m", "h": 1.75, "active": false, "fade": 1.0})
	activeCount = N

	# ---------------------------------------------------------------- initial crowd
	var w := PackedFloat64Array(); var tot := 0.0
	for e in edges:
		var inside: bool = absf(nodes[e.a].x) < BLOCK.x + 14 and absf(nodes[e.a].z) < BLOCK.z + 14
		var wv: float = 0.0 if e.type else (0.1 if e.door else e.len * (4.0 if inside else 0.6))
		w.append(wv); tot += wv
	var i := 0
	for kk in spots.size():
		if i >= N: break
		var sp: Dictionary = spots[kk]
		var take: bool
		if sp.kind == "bench": take = rng.chance(0.28 if kk % 2 else 0.62)
		elif sp.kind == "bus": take = rng.chance(0.92)
		else: take = true
		if not take: continue
		newPerson(i); toSpot(i, kk, true); i += 1
	# a few waiting at crosswalk curbs
	var curbEdges: Array = []
	for ke in edges.size():
		if edges[ke].type == T_SIGNAL: curbEdges.append(ke)
	for kk in 8:
		if i >= N: break
		var e: int = curbEdges[floori(rng.next() * curbEdges.size())]
		var d := 1 if rng.chance(0.5) else 0
		newPerson(i); placeOnEdge(i, e, d, 0.05); MODE[i] = M_WAIT; VX[i] = 0; VZ[i] = 0; i += 1
	var nE := edges.size()
	var sp0 = layout.spawn
	while i < N:
		var x: float = rng.next() * tot; var e := 0
		while e < nE - 1:
			x -= w[e]
			if x <= 0: break
			e += 1
		newPerson(i)
		var d := 1 if rng.chance(0.5) else 0
		placeOnEdge(i, e, d, rng.next() * EL[e])
		# the first frame: nobody walking within 16 m of the player
		if sp0 and hyp(X[i] - sp0.x, Z[i] - sp0.z) < 16: continue
		i += 1
	# a night start begins thinned: drop walkers (not the seated / waiting) down to the time-of-day target
	var want := jsRound(N * crowdFraction(float(opts.get("minutes", 990.0))))
	var kq := N - 1
	while kq >= 0 and activeCount > want:
		if MODE[kq] == M_WALK: MODE[kq] = M_OFF; activeCount -= 1
		kq -= 1
	kq = N - 1
	while kq >= 0 and activeCount > want:
		if MODE[kq] != M_OFF:
			if SPOT[kq] >= 0: spots[SPOT[kq]].occ = -1; SPOT[kq] = -1
			MODE[kq] = M_OFF; activeCount -= 1
		kq -= 1
	for kk in N:
		if MODE[kk] != M_SPOT and MODE[kk] != M_OFF: pushOut(kk, true)
		syncOut(kk)
	graph = {"nodes": nodes, "edges": edges, "spots": spots, "doors": doorNodes.size(), "portals": portalNodes.size(), "obstacles": ob}

# ---------------------------------------------------------------------------------------------- per ped
func gauss() -> float:
	var s := 0.0
	for k in 4: s += rng.next()
	return (s - 2) / 0.577

func newPerson(i: int) -> void:
	var p: Dictionary = peds[i]
	p.kind = rng.weighted(KIND_MIX)
	p.sex = "m" if rng.chance(0.88 if p.kind == "courier" or p.kind == "worker" else 0.56) else "f"
	p.h = clampf((1.77 if p.sex == "m" else 1.64) + gauss() * (0.07 if p.sex == "m" else 0.06), 1.55, 1.95)
	p.look = floori(rng.next() * 16777216)
	var sp: Array = SPEED[p.kind]
	var r1: float = rng.range(sp[0], sp[1]); var r2: float = rng.range(0.9, 1.1)
	SPD[i] = r1 * (0.92 + 0.08 * p.h / 1.75) * r2
	LAT[i] = rng.range(-1, 1); p.active = true; FADE[i] = 1; LEAVE[i] = 0

func edgeFrom(e: int, d: int) -> int: return EB[e] if d else EA[e]
func edgeTo(e: int, d: int) -> int: return EA[e] if d else EB[e]

func clampLat(i: int, e: int) -> float:   # own lane: same-way walkers don't stack
	var w: float = EW[e]
	return clampf(LAT[i] * w + (0.3 if w > 0.5 else 0.0) + (0.25 if i & 1 else -0.25), -w, w)

func placeOnEdge(i: int, e: int, d: int, s: float) -> void:
	var n0 := edgeFrom(e, d)
	var ux: float = -EUX[e] if d else EUX[e]; var uz: float = -EUZ[e] if d else EUZ[e]
	var lat := clampLat(i, e)
	X[i] = NX[n0] + ux * s - uz * lat; Z[i] = NZ[n0] + uz * s + ux * lat
	E[i] = e; DIR[i] = d; HD[i] = atan2(ux, uz); VX[i] = ux * SPD[i]; VZ[i] = uz * SPD[i]
	Y[i] = yAt(X[i], Z[i]); MODE[i] = M_WALK; PREV[i] = -1

func toSpot(i: int, k: int, instant: bool) -> void:
	var sp: Dictionary = spots[k]; sp.occ = i; SPOT[i] = k
	if instant:
		X[i] = sp.x; Z[i] = sp.z; Y[i] = sp.y; HD[i] = sp.heading; VX[i] = 0; VZ[i] = 0; MODE[i] = M_SPOT; TMR[i] = rng.range(20, 260)
	else: MODE[i] = M_TOSPOT

func pushOut(i: int, boxes: bool) -> void:
	var x := X[i]; var z := Z[i]
	var ci := floori((x + OO) / OC); var cj := floori((z + OO) / OC)
	if ci < 0 or cj < 0 or ci >= OG or cj >= OG: return
	var list: PackedInt32Array = obCells[ci * OG + cj]
	var px := x; var pz := z
	for id in list:
		var t := OBT[id]; var b := id * 6
		if t == 0:
			var ox := OBF[b]; var oz := OBF[b + 1]
			var dx := px - ox; var dz := pz - oz; var d := sqrt(dx * dx + dz * dz); var m := OBF[b + 2] + R
			if d < m and d > 1e-6: px = ox + dx / d * m; pz = oz + dz / d * m
		elif t == 1:
			if not boxes and OBLOT[id] == 0: continue
			var x0 := OBF[b]; var z0 := OBF[b + 1]; var x1 := OBF[b + 2]; var z1 := OBF[b + 3]
			var qx := clampf(px, x0, x1); var qz := clampf(pz, z0, z1)
			var dx := px - qx; var dz := pz - qz; var d := sqrt(dx * dx + dz * dz)
			if d < R:
				if d < 1e-6:   # inside: leave by the nearest face
					var a := px - x0; var bb := x1 - px; var c := pz - z0; var e2 := z1 - pz; var m := minf(minf(a, bb), minf(c, e2))
					if m == a: px = x0 - R
					elif m == bb: px = x1 + R
					elif m == c: pz = z0 - R
					else: pz = z1 + R
				else: px = qx + dx / d * R; pz = qz + dz / d * R
		else:
			if not boxes: continue
			var ox := OBF[b]; var oz := OBF[b + 1]; var hw := OBF[b + 2]; var hl := OBF[b + 3]; var os := OBF[b + 4]; var oc := OBF[b + 5]
			var dx := px - ox; var dz := pz - oz
			var lx := dx * oc - dz * os; var lz := dx * os + dz * oc   # into the box frame (x across, z along)
			var qx := clampf(lx, -hw, hw); var qz := clampf(lz, -hl, hl)
			var ex := lx - qx; var ez := lz - qz; var d := sqrt(ex * ex + ez * ez); var nlx := lx; var nlz := lz
			if d < R:
				if d < 1e-6:
					var a := hw - absf(lx); var bb := hl - absf(lz)
					if a < bb: nlx = (sgn(lx) if lx != 0 else 1.0) * (hw + R)
					else: nlz = (sgn(lz) if lz != 0 else 1.0) * (hl + R)
				else: nlx = qx + ex / d * R; nlz = qz + ez / d * R
				px = ox + nlx * oc + nlz * os; pz = oz - nlx * os + nlz * oc
	X[i] = px; Z[i] = pz

func avoid(i: int) -> void:   # soft push from nearby circles / boxes, returned through _ax/_az
	_ax = 0.0; _az = 0.0
	var x := X[i]; var z := Z[i]
	var ci := floori((x + OO) / OC); var cj := floori((z + OO) / OC)
	if ci < 0 or cj < 0 or ci >= OG or cj >= OG: return
	var list: PackedInt32Array = obCells[ci * OG + cj]
	for id in list:
		var t := OBT[id]; var b := id * 6
		var dx: float; var dz: float; var d: float
		if t == 0:
			dx = x - OBF[b]; dz = z - OBF[b + 1]; d = sqrt(dx * dx + dz * dz) - OBF[b + 2]
		elif t == 2:
			var os := OBF[b + 4]; var oc := OBF[b + 5]; var hw := OBF[b + 2]; var hl := OBF[b + 3]
			var rx := x - OBF[b]; var rz := z - OBF[b + 1]; var lx := rx * oc - rz * os; var lz := rx * os + rz * oc
			var qx := lx - clampf(lx, -hw, hw); var qz := lz - clampf(lz, -hl, hl)
			d = sqrt(qx * qx + qz * qz)
			if d < 1e-6: continue
			dx = qx * oc + qz * os; dz = -qx * os + qz * oc
		else: continue
		var m := d - R
		if m < 0.7:
			var l := sqrt(dx * dx + dz * dz)
			if l == 0: l = 1
			var f := (1 - maxf(0.0, m) / 0.7) * 1.3
			_ax += dx / l * f; _az += dz / l * f

func syncOut(i: int) -> void:
	var p: Dictionary = peds[i]
	if MODE[i] == M_OFF:
		p.active = false; p.x = FAR + i; p.z = FAR; p.y = -50.0; p.speed = 0.0; p.pose = "stand"; return
	p.fade = FADE[i]; p.active = true; p.x = X[i]; p.z = Z[i]; p.y = Y[i]; p.heading = HD[i]
	var sp := sqrt(VX[i] * VX[i] + VZ[i] * VZ[i]); p.speed = sp
	var m := MODE[i]
	if m == M_SPOT: p.pose = spots[SPOT[i]].pose
	elif m == M_WAIT: p.pose = "wait"
	elif sp > PED.runSpeed: p.pose = "run"
	elif sp > 0.25: p.pose = "walk"
	else: p.pose = "stand"

func despawn(i: int, world) -> void:
	if LEAVE[i]: MODE[i] = M_OFF; LEAVE[i] = 0; FADE[i] = 1; return   # already counted out
	var target := jsRound(N * crowdFraction(world.state.time.minutes))
	if activeCount > target: MODE[i] = M_OFF; activeCount -= 1; return
	respawn(i, world)

func respawn(i: int, world) -> void:
	var pl: Dictionary = world.state.player
	newPerson(i)
	for tries in 12:
		var useDoor: bool = rng.chance(0.62)
		var list: Array = doorNodes if useDoor else portalNodes
		var n: int = list[floori(rng.next() * list.size())]
		var dpl := hyp(NX[n] - pl.x, NZ[n] - pl.z)
		if (dpl < 9) if useDoor else (dpl < 50): continue
		var e: int = nodes[n].adj[0]
		var d := 0 if EA[e] == n else 1
		placeOnEdge(i, e, d, 0.05); pushOut(i, true)
		FADE[i] = 0
		return
	MODE[i] = M_OFF; activeCount -= 1

func carClear(px: float, pz: float, cars: Array) -> float:   # smallest clearance between the ped circle's box and any car box (m)
	var m := 99.0
	for c in cars:
		var dx: float = px - c.x; var dz: float = pz - c.z
		if dx * dx + dz * dz > 64: continue
		var kd: Dictionary = KINDS.get(c.kind, KINDS.sedan)
		var fx := sin(c.heading); var fz := cos(c.heading)
		var lz := dx * fx + dz * fz; var lx := dx * fz - dz * fx
		# a moving car keeps a 0.3 m margin; a stopped one only blocks real overlap, so walkers can slide round it
		m = minf(m, maxf(absf(lx) - kd.W / 2 - R, absf(lz) - kd.L / 2 - R) - (0.3 if c.speed > 0.3 else 0.0))
	return m

func mayCross(i: int, e: int, world) -> bool:
	var st: Dictionary = world.state; var cars: Array = st.cars
	var ax := NX[EA[e]]; var az := NZ[EA[e]]; var bx := NX[EB[e]]; var bz := NZ[EB[e]]
	var ed: Dictionary = edges[e]
	if ET[e] == T_SIGNAL:
		if ed.sig >= st.signals.size(): return false
		var sg: Dictionary = st.signals[ed.sig]
		if sg.phase != ("ew-green" if ed.need else "ns-green"): return false
		if sg.get("remaining", 0.0) < (EL[e] + 1.5) / maxf(0.8, SPD[i]) + 1.5: return false
	# no car on the crossing, and (unsignalled) none approaching
	for c in cars:
		var kd: Dictionary = KINDS.get(c.kind, KINDS.sedan)
		var d := segDist(c.x, c.z, ax, az, bx, bz)
		if d < (kd.L / 2 + 1.6 if c.speed > 0.3 else kd.W / 2 + R + 0.1): return false   # a stopped car only blocks if it sits on the crossing line
		if ET[e] == T_FREE and c.speed > 0.4 and d < 26:
			var mx: float = (ax + bx) / 2 - c.x; var mz: float = (az + bz) / 2 - c.z
			var fx := sin(c.heading); var fz := cos(c.heading)
			if mx * fx + mz * fz > 0 and absf(mx * fz - mz * fx) < ed.lat: return false
	return true

func edgeWeight(e: int) -> float:
	return (1.5 if overTarget else 0.15) if ED[e] else 1.0

func chooseNext(i: int, n: int, cameFrom: int, _world) -> void:
	var nd: Dictionary = nodes[n]
	# spots at this node (benches, bus stop)
	if nd.spots.size() and rng.chance(0.22):
		for k in nd.spots:
			if spots[k].occ < 0: toSpot(i, k, false); return
	var adj: Array = nd.adj
	var tot := 0.0
	for e in adj:
		if e != cameFrom or adj.size() == 1: tot += edgeWeight(e)
	var x: float = rng.next() * tot; var pick: int = adj[0]
	for e in adj:
		if e == cameFrom and adj.size() > 1: continue
		x -= edgeWeight(e)
		if x <= 0: pick = e; break
	E[i] = pick; DIR[i] = 0 if EA[pick] == n else 1; PREV[i] = cameFrom
	if ET[pick] != T_WALK: MODE[i] = M_WAIT

# ---------------------------------------------------------------------------------------------- step
func step(dt: float, world) -> void:
	var st: Dictionary = world.state; var cars: Array = st.cars; var pl: Dictionary = st.player
	if not parkedAdded:
		parkedAdded = true
		for c in st.get("parked", []):
			var kd: Dictionary = KINDS.get(c.kind, KINDS.sedan)
			obb(c.x, c.z, kd.W / 2, kd.L / 2, c.heading, "parked")
	# pool: keep the active count near the time-of-day target
	var target := jsRound(N * crowdFraction(st.time.minutes))
	spawnT -= dt
	if activeCount < target and spawnT <= 0:
		spawnT = 0.4
		for i in N:
			if MODE[i] == M_OFF: activeCount += 1; respawn(i, world); break
	# thin out faster than doors and line ends alone would: walkers far from the player leave quietly
	if activeCount > target + 2:
		thinK = (thinK + 1) % N
		if MODE[thinK] == M_WALK and not LEAVE[thinK] and hyp(X[thinK] - pl.x, Z[thinK] - pl.z) > 50 and ET[E[thinK]] == T_WALK:
			LEAVE[thinK] = 1; activeCount -= 1
	overTarget = activeCount > target
	# neighbour grid
	for i in N:
		if cellOf[i] >= 0: head[cellOf[i]] = -1
		cellOf[i] = -1
	for i in N:
		if MODE[i] == M_OFF: continue
		var ci := floori((X[i] + GO) / GC); var cj := floori((Z[i] + GO) / GC)
		if ci < 0 or cj < 0 or ci >= GG or cj >= GG: continue
		var c := ci * GG + cj; cellOf[i] = c; nxt[i] = head[c]; head[c] = i
	var plx: float = pl.x; var plz: float = pl.z
	for i in N:
		if LEAVE[i] and MODE[i] != M_OFF:
			FADE[i] -= dt / 1.5
			if FADE[i] <= 0: MODE[i] = M_OFF; LEAVE[i] = 0; FADE[i] = 1; syncOut(i); continue
		elif FADE[i] < 1: FADE[i] = minf(1.0, FADE[i] + dt / 1.2)
		var m := MODE[i]
		if m == M_OFF: continue
		if m == M_SPOT:
			TMR[i] -= dt
			if TMR[i] <= 0:
				var sp: Dictionary = spots[SPOT[i]]; sp.occ = -1; SPOT[i] = -1; TGTN[i] = sp.node; MODE[i] = M_TONODE
			syncOut(i); continue
		var dvx := 0.0; var dvz := 0.0; var spd := SPD[i]
		var faceX := 0.0; var faceZ := 0.0
		if m == M_TOSPOT or m == M_TONODE:
			var tx: float; var tz: float
			if m == M_TOSPOT: tx = spots[SPOT[i]].x; tz = spots[SPOT[i]].z
			else: tx = NX[TGTN[i]]; tz = NZ[TGTN[i]]
			var dx := tx - X[i]; var dz := tz - Z[i]; var d := sqrt(dx * dx + dz * dz)
			if d < 0.25:
				if m == M_TOSPOT: toSpot(i, SPOT[i], true); syncOut(i); continue
				chooseNext(i, TGTN[i], -1, world)
				if MODE[i] == M_TONODE: MODE[i] = M_WALK
				if MODE[i] == M_TOSPOT: syncOut(i); continue
			else:
				var v := minf(spd, d * 1.5); dvx = dx / d * v; dvz = dz / d * v
		if MODE[i] == M_WALK or MODE[i] == M_WAIT:
			var e := E[i]; var d := DIR[i]
			var n0 := edgeFrom(e, d)
			var ux: float = -EUX[e] if d else EUX[e]; var uz: float = -EUZ[e] if d else EUZ[e]
			var lat := clampLat(i, e); var rx := -uz; var rz := ux
			var n0x := NX[n0]; var n0z := NZ[n0]
			var s := (X[i] - n0x) * ux + (Z[i] - n0z) * uz
			if MODE[i] == M_WAIT:
				if mayCross(i, e, world): MODE[i] = M_WALK
				else:
					var wx := n0x + rx * lat - ux * 0.25; var wz := n0z + rz * lat - uz * 0.25
					var dx := wx - X[i]; var dz := wz - Z[i]; var dd := sqrt(dx * dx + dz * dz)
					if dd > 0.05:
						var v := minf(0.8, dd * 2); dvx = dx / dd * v; dvz = dz / dd * v
					faceX = ux; faceZ = uz
			if MODE[i] == M_WALK:
				var elen := EL[e]
				if ED[e] and NK[edgeTo(e, d)] == 1: FADE[i] = minf(FADE[i], maxf(0.0, elen - 0.5 - s))   # fade into the doorway
				if s >= elen - 0.5:
					var n := edgeTo(e, d)
					if NK[n] and nodes[n].adj.size() == 1: despawn(i, world); syncOut(i); continue
					chooseNext(i, n, e, world)
					if MODE[i] != M_WALK: syncOut(i); continue
				else:
					var a := minf(elen, maxf(0.0, s) + 1.4)
					var cx := n0x + ux * a + rx * lat; var cz := n0z + uz * a + rz * lat
					var dx := cx - X[i]; var dz := cz - Z[i]; var dd := sqrt(dx * dx + dz * dz)
					if dd == 0: dd = 1
					dvx = dx / dd * spd; dvz = dz / dd * spd
		# separation from neighbours and the player
		var ci := cellOf[i]
		if ci >= 0:
			var gi := ci / GG; var gj := ci % GG
			for a in range(gi - 1, gi + 2):
				if a < 0 or a >= GG: continue
				for b in range(gj - 1, gj + 2):
					if b < 0 or b >= GG: continue
					var j := head[a * GG + b]
					while j >= 0:
						if j != i:
							var dx := X[i] - X[j]; var dz := Z[i] - Z[j]; var d2 := dx * dx + dz * dz
							if d2 <= 1.0 and d2 >= 1e-8:
								var d := sqrt(d2); var f := (1 - d) * 1.6
								dvx += dx / d * f; dvz += dz / d * f
								# walking toward each other: both sidestep to their right
								if VX[i] * VX[j] + VZ[i] * VZ[j] < 0 and (VX[i] * -dx + VZ[i] * -dz) > 0:
									dvx += -VZ[i] * 0.4 * f; dvz += VX[i] * 0.4 * f
						j = nxt[j]
		if true:   # the player: a 1.6 m personal circle, passers sidestep early instead of trailing in line
			var dx := X[i] - plx; var dz := Z[i] - plz; var d := sqrt(dx * dx + dz * dz)
			if d < 1.6 and d > 1e-6:
				var f := (1 - d / 1.6) * 2.6; dvx += dx / d * f; dvz += dz / d * f
			if d < 4 and d > 1e-6 and (VX[i] * -dx + VZ[i] * -dz) > 0.6 * d * spd:
				var s2 := (1.0 if i & 1 else -1.0) * 0.5 * (1 - d / 4); dvx += -VZ[i] * s2; dvz += VX[i] * s2
		if MODE[i] != M_TOSPOT and MODE[i] != M_TONODE:
			avoid(i); dvx += _ax; dvz += _az
		if HOLD[i] > 0:   # a car came too close on the crossing: step back toward the curb we came from
			HOLD[i] -= dt
			if MODE[i] == M_WALK:
				var sg := 1.0 if DIR[i] else -1.0; dvx = EUX[E[i]] * sg * 0.7; dvz = EUZ[E[i]] * sg * 0.7
		var kk := minf(1.0, dt * 4)
		VX[i] += (dvx - VX[i]) * kk; VZ[i] += (dvz - VZ[i]) * kk
		var sp := sqrt(VX[i] * VX[i] + VZ[i] * VZ[i])
		if sp > spd * 1.25:
			VX[i] *= spd * 1.25 / sp; VZ[i] *= spd * 1.25 / sp; sp = spd * 1.25
		var nx := X[i] + VX[i] * dt; var nz := Z[i] + VZ[i] * dt
		# never step into a car
		var onRoad: bool = (MODE[i] == M_WALK and ET[E[i]] != T_WALK) or LayoutLib.surfaceAt(nx, nz) == "road"
		if onRoad:
			var cn := carClear(nx, nz, cars)
			var cc := carClear(X[i], Z[i], cars)
			if cn < 0 and cn < cc + 1e-4:
				# slide along one axis if that keeps clear, else hold (and step back if the car is moving)
				var sx := carClear(nx, Z[i], cars); var sz := carClear(X[i], nz, cars)
				if sx >= cc and sx >= sz and sx >= 0: nz = Z[i]; VZ[i] = 0
				elif sz >= cc and sz >= 0: nx = X[i]; VX[i] = 0
				else: nx = X[i]; nz = Z[i]; VX[i] *= 0.2; VZ[i] *= 0.2; HOLD[i] = 1.2
			if cc < 0:   # a moving car is inside our margin: step to whichever side opens the most clearance
				var stp := maxf(spd, 1.2) * dt
				var bx := nx; var bz := nz; var bc := carClear(nx, nz, cars)
				for a in 8:
					var tx := X[i] + sin(a * 0.785) * stp; var tz := Z[i] + cos(a * 0.785) * stp; var c := carClear(tx, tz, cars)
					if c > bc: bc = c; bx = tx; bz = tz
				nx = bx; nz = bz
		# stuck on a crossing beside a car (it yields to us, we can't pass it): turn back to the curb we came from
		if MODE[i] == M_WALK and ET[E[i]] != T_WALK:
			var e := E[i]; var n0 := edgeFrom(e, DIR[i]); var sg := -1.0 if DIR[i] else 1.0
			var sNow := ((nx - NX[n0]) * EUX[e] + (nz - NZ[n0]) * EUZ[e]) * sg; var key := e * 2 + DIR[i]
			if LASTE[i] != key: LASTE[i] = key; SBEST[i] = sNow; STUCK[i] = 0
			elif sNow > SBEST[i] + 0.3: SBEST[i] = sNow; STUCK[i] = 0
			else: STUCK[i] += dt
			if STUCK[i] > 4: DIR[i] ^= 1; STUCK[i] = 0; HOLD[i] = 0
		else: STUCK[i] = 0
		X[i] = nx; Z[i] = nz
		pushOut(i, MODE[i] != M_TOSPOT and MODE[i] != M_TONODE)
		Y[i] += (yAt(X[i], Z[i]) - Y[i]) * minf(1.0, dt * 14)
		# heading: follow motion; face the crossing while waiting
		var want := HD[i]
		if faceX != 0 or faceZ != 0:
			if sp < 0.3: want = atan2(faceX, faceZ)
		if sp > 0.2: want = atan2(VX[i], VZ[i])
		var dh := want - HD[i]; dh = atan2(sin(dh), cos(dh))
		var maxT := 5 * dt; HD[i] += clampf(dh, -maxT, maxT)
		syncOut(i)

## Drops every reference this object holds (layout, rng, graph, spots, peds). There are no RefCounted cycles here
## (graph links are int indices, nothing points back at this object), so this is not needed to free it; it exists
## so world.gd can call it on teardown like traffic.dispose(). Safe to call twice; the object is unusable after it.
func dispose() -> void:
	layout = null; rng = null; busStop = null
	nodes.clear(); edges.clear(); spots.clear(); doors.clear(); doorNodes.clear(); portalNodes.clear(); ob.clear(); obCells.clear()
	peds.clear(); graph = {}

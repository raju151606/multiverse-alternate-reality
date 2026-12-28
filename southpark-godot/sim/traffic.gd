## CARS builder owns this file: parked cars and moving traffic. Line-by-line port of ../southpark/src/sim/traffic.mjs
## (same model, same names, same rng call order: parked cars are identical to the JS build, see test/traffic_tests.gd).
## Plain deterministic GDScript: no nodes, no randf(), no clock; randomness only from the rng passed in.
##
## MODEL (as in JS)
## - A lane graph from layout.lanes (outer streets 'line', the South Park loop 'loop') plus the two stubs. Lanes are cut
##   at junctions (signalled crossings, the stub T on 2nd/3rd with a stop sign, the loop caps), with through pieces and
##   cubic-Bezier turn connectors (right: rightmost → rightmost, left: leftmost → leftmost, no U-turns, one-ways kept).
## - Edges are even-arc-length polylines, so a pose is an O(1) lookup (edge, s).
## - IDM car following against the path leader, stop bars (signals, stop signs, gaps, no room after the junction) and
##   anything in the swept corridor ahead (player, peds, crossing cars). Cars leaving the extent respawn (pool of 32).
##
## API (what sim/world.gd uses):
##   const TrafficLib = preload("res://sim/traffic.gd")
##   var traffic = TrafficLib.createTraffic(layout, rng.fork("traffic"))
##   traffic.cars    Array of Dictionaries {id, x, z, heading, speed, kind, color, braking, signalLeft, signalRight, lights}
##   traffic.parked  Array of Dictionaries {id, x, z, heading, kind, color}
##   traffic.step(dt, world)    world.state: {t, time.minutes, player{x,z}, peds[{x,z}], signals[{phase}]}
##   traffic.colliders(add)     add.addOrientedBox(x, z, halfW, halfL, heading, height, "parked") per parked car
##   TrafficLib.KINDS / PALETTE (colours are 0xRRGGBB ints, as in JS)
extends RefCounted

# ---------------------------------------------------------------- vehicle archetypes (RULEBOOK §3 sizes)
const KINDS := {
	"sedan":   {"L": 4.7, "W": 1.8, "H": 1.4},   # early/mid-90s aero sedan
	"compact": {"L": 4.2, "W": 1.7, "H": 1.4},   # 90s compact hatchback
	"pickup":  {"L": 5.2, "W": 1.9, "H": 1.8},   # late-80s/90s pickup
	"van":     {"L": 5.0, "W": 2.0, "H": 2.1},   # full-size courier van
	"cab":     {"L": 4.7, "W": 1.8, "H": 1.4},   # yellow cab (sedan body, roof light)
	"boxy":    {"L": 4.8, "W": 1.75, "H": 1.4},  # 80s boxy sedan
}
const PALETTE := {
	"white": 0xe6e4de, "silver": 0xa7abae, "champagne": 0xb7a688, "beige": 0xc9b998, "maroon": 0x5b1c24, "forest": 0x203d2d,
	"navy": 0x1d2840, "black": 0x141516, "teal": 0x2e5b58, "gunmetal": 0x4a4e54, "steelBlue": 0x6f8597, "gold": 0x9a8652,
	"brown": 0x4d3628, "darkRed": 0x6b1e1d, "cream": 0xd8ccb0, "cabYellow": 0xe8b416, "fadedRed": 0xb4523f,
}
const COLOR_MIX := {
	"sedan":   {"white": 14, "silver": 16, "champagne": 10, "maroon": 9, "forest": 9, "navy": 8, "black": 6, "teal": 6, "gunmetal": 7, "steelBlue": 5, "gold": 3, "darkRed": 4},
	"compact": {"white": 14, "silver": 12, "maroon": 8, "forest": 8, "navy": 7, "black": 5, "teal": 8, "steelBlue": 6, "darkRed": 6, "gunmetal": 5, "champagne": 4},
	"boxy":    {"white": 8, "beige": 10, "brown": 9, "maroon": 9, "navy": 7, "silver": 6, "forest": 6, "cream": 6, "darkRed": 5, "gold": 5, "gunmetal": 4, "steelBlue": 4},
	"pickup":  {"white": 14, "navy": 8, "forest": 8, "black": 7, "darkRed": 7, "silver": 6, "beige": 5, "brown": 4, "steelBlue": 3},
	"van":     {"white": 20, "beige": 3, "silver": 3, "navy": 2},
	"cab":     {"cabYellow": 1},
}
const PARKED_MIX := {"sedan": 34, "compact": 24, "boxy": 16, "pickup": 14, "van": 6, "cab": 1}
const MOVING_MIX := {"sedan": 34, "compact": 22, "boxy": 12, "pickup": 12, "van": 8, "cab": 12}

# ---------------------------------------------------------------- tuning (traffic model, not map geometry)
const P := {
	"pool": 32, "spawnMargin": 60.0,
	"aMax": 1.4, "bComf": 2.3, "bMax": 7.5, "T": 1.3, "s0": 2.0, "s0Stop": 0.4, "delta": 4.0,
	"aLat": 2.0, "vStreet": 12.0, "vLoop": 7.0, "vStub": 6.0, "stopWait": 1.0, "look": 60.0, "gapTime": 4.5, "playerLead": 1.0,
	"dusk": 17 * 60 + 8, "dawn": 7 * 60 + 15,
}
const POOL := 32
const A_MAX := 1.4
const B_COMF := 2.3
const B_MAX := 7.5
const T_HEAD := 1.3
const S0 := 2.0
const S0_STOP := 0.4
const LOOK := 60.0
const GAP_TIME := 4.5
const STOP_WAIT := 1.0
const PLAYER_LEAD := 1.0   # a walking/running player is also looked for where they will be this many seconds ahead (s)
const ROUTE_REACH := LOOK + 20.0
const R2 := (LOOK + 6.0) * (LOOK + 6.0)

# ---------------------------------------------------------------- internal types
class Path:
	var X := PackedFloat64Array()
	var Z := PackedFloat64Array()
	var Hd := PackedFloat64Array()
	var n := 1
	var ds := 0.0
	var len := 0.0
	var kMax := 0.0

class Edge:
	var id := 0
	var type := ""            # lane | through | turn
	var street := ""
	var lane = null
	var path: Path
	var vmax := 0.0
	var entry := false
	var exit := false
	var outs: Array = []
	var ins := 0
	var cars: Array = []      # fixed capacity (pool), first n used
	var n := 0
	var gateJ := -1           # -1 = undefined in JS
	var control := ""         # "" = undefined in JS
	var sig := -1
	var axis := ""
	var greenPh := ""
	var yellowPh := ""
	var barS := 0.0
	var hasBar := false       # false = barS undefined in JS (use path.len)
	var junction := -1
	var fromArm := ""
	var turn := ""
	var arm := ""

class Junction:
	var id := 0
	var kind := ""
	var x := 0.0
	var z := 0.0
	var sig := -1
	var sx := 0.0
	var incoming: Array = []  # Dictionaries {edge, arm, rightness, pos{x,z}, dir{x,z}, street}
	var outgoing: Array = []
	var internal: Array = []

class Blk:
	var o = null
	var g := 0.0
	var vo := 0.0

class SimCar:
	var i := 0
	var edge: Edge
	var s := 0.0
	var v := 0.0
	var route: Array = []
	var stopT := 0.0
	var gateOk := false
	var gateEdge := -1
	var committed := -1
	var fromArm := ""
	var acc := 0.0
	var kind := "sedan"
	var L := 4.7
	var W := 1.8
	var hl := 2.35
	var hw := 0.9
	var v0f := 1.0
	var lightOff := 0
	var blk: Array = []
	var nBlk := 0
	var accBase := 0.0
	var v0 := 0.0
	var minGap := 1e9

# ---------------------------------------------------------------- polylines
static func hypot(x: float, z: float) -> float:
	return sqrt(x * x + z * z)

## Resample dense points [{x,z}] into an even-arc-length path.
static func makePath(pts: Array, step: float = 0.5) -> Path:
	var cum := PackedFloat64Array([0.0])
	for i in range(1, pts.size()):
		cum.append(cum[i - 1] + hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z))
	var len: float = cum[cum.size() - 1]
	var n: int = maxi(1, ceili(len / step))
	var ds: float = len / n
	var p := Path.new()
	p.X.resize(n + 1); p.Z.resize(n + 1); p.Hd.resize(n + 1)
	var j := 0
	for i in n + 1:
		var s: float = i * ds
		while j < pts.size() - 2 and cum[j + 1] < s: j += 1
		var seg: float = cum[j + 1] - cum[j]
		if seg == 0.0: seg = 1.0
		var t: float = minf(1.0, maxf(0.0, (s - cum[j]) / seg))
		p.X[i] = pts[j].x + (pts[j + 1].x - pts[j].x) * t
		p.Z[i] = pts[j].z + (pts[j + 1].z - pts[j].z) * t
	for i in n + 1:
		var a: int = maxi(0, i - 1); var b: int = mini(n, i + 1)
		p.Hd[i] = atan2(p.X[b] - p.X[a], p.Z[b] - p.Z[a])
	var kMax := 0.0
	for i in range(1, n):
		var d: float = p.Hd[i + 1] - p.Hd[i - 1]; d = atan2(sin(d), cos(d))
		kMax = maxf(kMax, absf(d) / (2.0 * ds))
	p.n = n; p.ds = ds; p.len = len; p.kMax = kMax
	return p

# pose output (poseAt writes here: no allocation)
var px := 0.0
var pz := 0.0
var ph := 0.0
func poseAt(path: Path, s: float) -> void:
	var f: float = minf(path.n, maxf(0.0, s / path.ds))
	var i: int = mini(path.n - 1, floori(f)); var t: float = f - i
	px = path.X[i] + (path.X[i + 1] - path.X[i]) * t
	pz = path.Z[i] + (path.Z[i + 1] - path.Z[i]) * t
	var d: float = path.Hd[i + 1] - path.Hd[i]; d = atan2(sin(d), cos(d))
	ph = path.Hd[i] + d * t

static func bezierPts(a: Dictionary, da: Dictionary, b: Dictionary, db: Dictionary, k0: float, k1: float, n: int = 24) -> Array:
	var p1x: float = a.x + da.x * k0; var p1z: float = a.z + da.z * k0
	var p2x: float = b.x - db.x * k1; var p2z: float = b.z - db.z * k1
	var pts: Array = []
	for i in n + 1:
		var t: float = float(i) / n; var u: float = 1.0 - t
		pts.append({"x": u * u * u * a.x + 3 * u * u * t * p1x + 3 * u * t * t * p2x + t * t * t * b.x,
			"z": u * u * u * a.z + 3 * u * u * t * p1z + 3 * u * t * t * p2z + t * t * t * b.z})
	return pts

static func rightOf(d: Dictionary) -> Dictionary:   # right-hand side of a travel direction (layout convention)
	return {"x": -d.z, "z": d.x}

static func jsSign(v: float) -> float:
	return 1.0 if v > 0.0 else (-1.0 if v < 0.0 else 0.0)

# ---------------------------------------------------------------- lane graph
var net := {}   # {edges: Array[Edge], junctions: Array[Junction], entries: Array[Edge]}

func _addEdge(edges: Array, e: Edge) -> Edge:
	e.id = edges.size(); e.cars.resize(POOL); e.n = 0
	edges.append(e)
	return e

func _newEdge(type: String, street: String, lane, path: Path, vmax: float) -> Edge:
	var e := Edge.new()
	e.type = type; e.street = street; e.lane = lane; e.path = path; e.vmax = vmax
	return e

func _junction(junctions: Array, kind: String, x: float, z: float) -> Junction:
	var j := Junction.new()
	j.id = junctions.size(); j.kind = kind; j.x = x; j.z = z
	junctions.append(j)
	return j

func buildNetwork(layout) -> Dictionary:
	var STREET: Dictionary = layout.STREET; var SP: Dictionary = layout.SP; var BLOCK: Dictionary = layout.BLOCK
	var streets: Array = layout.streets
	var HW: float = STREET.halfWidth; var S: float = SP.straightHalf
	var MK: Dictionary = layout.MARKINGS
	var edges: Array = []; var junctions: Array = []

	var zStreets: Array = streets.filter(func(s): return s.axis == "z")
	var xStreets: Array = streets.filter(func(s): return s.axis == "x")
	var sigJ := {}
	for a in zStreets:
		for b in xStreets:
			var sig := -1
			for gi in layout.signals.size():
				var g = layout.signals[gi]
				if g.x == a.at and g.z == b.at: sig = gi; break
			var J := _junction(junctions, "signal" if sig >= 0 else "open", a.at, b.at)
			J.sig = sig
			sigJ[a.id + "|" + b.id] = J
	var teeJ := {}; var capJ := {}
	for a in zStreets:
		var sx := jsSign(a.at)
		var T := _junction(junctions, "tee", a.at, 0.0); T.sx = sx; teeJ[a.id] = T
		var C := _junction(junctions, "cap", sx * (S + (SP.innerCurb + SP.outerCurb) / 2.0), 0.0); C.sx = sx; capJ[a.id] = C

	# outer-street lanes, cut at junctions
	for lane in layout.lanes:
		if lane.kind != "line": continue
		var st: Dictionary = layout.streetById[lane.street]
		var d := {"x": jsSign(lane.p1.x - lane.p0.x), "z": jsSign(lane.p1.z - lane.p0.z)}
		var cross_list: Array = xStreets if st.axis == "z" else zStreets
		var E := -1e9
		for c in cross_list: E = maxf(E, absf(c.at))
		E += P.spawnMargin
		var dir: float = d.z if st.axis == "z" else d.x
		var offVec := {"x": lane.offset, "z": 0.0} if st.axis == "z" else {"x": 0.0, "z": lane.offset}
		var r := rightOf(d)
		var rightness: float = offVec.x * r.x + offVec.z * r.z
		var vmax: float = P.vStreet
		var events: Array = []
		for c in cross_list:
			var J: Junction = sigJ[st.id + "|" + c.id] if st.axis == "z" else sigJ[c.id + "|" + st.id]
			events.append({"J": J, "c": float(c.at), "e": HW, "kind": "cross"})
		if st.axis == "z": events.append({"J": teeJ[st.id], "c": 0.0, "e": float(SP.stub.walkHalf), "kind": "tee"})
		events.sort_custom(func(p, q): return (p.c - q.c) * dir < 0.0)
		var a: float = -E * dir
		var pendThr: Edge = null; var pendRec = null
		for ev in events:
			var aIn: float = ev.c - ev.e * dir; var aOut: float = ev.c + ev.e * dir
			var inE := _addEdge(edges, _newEdge("lane", st.id, lane.id, makePath([_pt(st, lane, a), _pt(st, lane, aIn)], 1), vmax))
			if pendThr != null: pendThr.outs.append(inE); pendRec.edge = inE
			else: inE.entry = true
			var arm: String = st.id + ":" + str(int(-dir)); var armOut: String = st.id + ":" + str(int(dir))
			var thr := _addEdge(edges, _newEdge("through", st.id, lane.id, makePath([_pt(st, lane, aIn), _pt(st, lane, aOut)], 1), vmax))
			var J: Junction = ev.J
			thr.junction = J.id; thr.fromArm = arm
			inE.outs.append(thr); inE.gateJ = J.id
			J.incoming.append({"edge": inE, "arm": arm, "rightness": rightness, "pos": _pt(st, lane, aIn), "dir": d, "street": st.id})
			J.internal.append(thr)
			var outRec := {"edge": null, "arm": armOut, "rightness": rightness, "pos": _pt(st, lane, aOut), "dir": d, "street": st.id}
			J.outgoing.append(outRec)
			pendThr = thr; pendRec = outRec
			if J.kind == "signal":
				inE.control = "signal"; inE.sig = J.sig; inE.axis = "ns" if st.axis == "z" else "ew"
				inE.greenPh = inE.axis + "-green"; inE.yellowPh = inE.axis + "-yellow"
				inE.barS = inE.path.len - MK.signalBarFromBox - 0.2; inE.hasBar = true
			else: inE.control = "none"
			a = aOut
		var last := _addEdge(edges, _newEdge("lane", st.id, lane.id, makePath([_pt(st, lane, a), _pt(st, lane, E * dir)], 1), vmax))
		last.exit = true
		if pendThr != null: pendThr.outs.append(last); pendRec.edge = last
		else: last.entry = true

	# stubs: two lanes each, between the loop cap and the outer street
	var stubZ: float = SP.lane / 2.0
	for st in zStreets:
		var sx := jsSign(st.at)
		var T: Junction = teeJ[st.id]; var C: Junction = capJ[st.id]
		var xCap: float = sx * (S + SP.outerCurb); var xCurb: float = st.at - sx * HW
		var dOut := {"x": sx, "z": 0.0}; var zOut: float = rightOf(dOut).z * stubZ
		var out := _addEdge(edges, _newEdge("lane", "stub", null, makePath([{"x": xCap, "z": zOut}, {"x": xCurb, "z": zOut}], 0.5), P.vStub))
		out.control = "stop"; out.gateJ = T.id
		out.barS = absf(xCurb - xCap) - (absf(xCurb) - (BLOCK.x - MK.stubBarInset)) - 0.2; out.hasBar = true
		T.incoming.append({"edge": out, "arm": "stub", "rightness": 0.0, "pos": {"x": xCurb, "z": zOut}, "dir": dOut, "street": "stub"})
		C.outgoing.append({"edge": out, "arm": "stub", "rightness": 0.0, "pos": {"x": xCap, "z": zOut}, "dir": dOut, "street": "stub"})
		var dIn := {"x": -sx, "z": 0.0}; var zIn: float = rightOf(dIn).z * stubZ
		var inn := _addEdge(edges, _newEdge("lane", "stub", null, makePath([{"x": xCurb, "z": zIn}, {"x": xCap, "z": zIn}], 0.5), P.vStub))
		inn.control = "stop"; inn.gateJ = C.id
		inn.barS = inn.path.len - 0.6; inn.hasBar = true
		T.outgoing.append({"edge": inn, "arm": "stub", "rightness": 0.0, "pos": {"x": xCurb, "z": zIn}, "dir": dIn, "street": "stub"})
		C.incoming.append({"edge": inn, "arm": "stub", "rightness": 0.0, "pos": {"x": xCap, "z": zIn}, "dir": dIn, "street": "stub"})

	# South Park loop lanes, cut at the two caps
	var capDl := 6.5
	var capE: Junction = null; var capW: Junction = null
	for k in capJ:
		if capE == null and capJ[k].sx > 0: capE = capJ[k]
		if capW == null and capJ[k].sx < 0: capW = capJ[k]
	for lane in layout.lanes:
		if lane.kind != "loop": continue
		var r: float = lane.r; var L: float = layout.stadiumLength(r)
		var capS := func(t: float) -> float: return (1.0 - t) * L if lane.reverse else t * L
		var sE: float = capS.call((2 * S + PI * r / 2.0) / L); var sW: float = capS.call((4 * S + 1.5 * PI * r) / L)
		var caps: Array = [{"s": sE, "J": capE}, {"s": sW, "J": capW}]
		caps.sort_custom(func(p, q): return p.s < q.s)
		var pieces: Array = []
		for k in 2:
			var c: Dictionary = caps[k]; var nn: Dictionary = caps[(k + 1) % 2]
			var sNextIn: float = nn.s - capDl + (L if k == 1 else 0.0)
			var thr := _addEdge(edges, _newEdge("through", "southpark", lane.id, _loopPath(layout, lane, L, c.s - capDl, c.s + capDl), P.vLoop))
			thr.junction = c.J.id
			var run := _addEdge(edges, _newEdge("lane", "southpark", lane.id, _loopPath(layout, lane, L, c.s + capDl, sNextIn), P.vLoop))
			run.control = "none"; run.gateJ = nn.J.id
			pieces.append({"c": c, "thr": thr, "run": run})
		for k in 2:
			var c: Dictionary = pieces[k].c; var thr: Edge = pieces[k].thr; var run: Edge = pieces[k].run
			var prevRun: Edge = pieces[(k + 1) % 2].run
			var arm: String = str(lane.id)
			poseAt(prevRun.path, prevRun.path.len); var pIn := {"x": px, "z": pz, "h": ph}
			poseAt(run.path, 0.0); var pOut := {"x": px, "z": pz, "h": ph}
			prevRun.outs.append(thr); thr.outs.append(run); thr.fromArm = arm + ":in"
			var J: Junction = c.J
			J.internal.append(thr)
			J.incoming.append({"edge": prevRun, "arm": arm + ":in", "rightness": 0.0, "pos": {"x": pIn.x, "z": pIn.z}, "dir": {"x": sin(pIn.h), "z": cos(pIn.h)}, "street": "southpark"})
			J.outgoing.append({"edge": run, "arm": arm + ":out", "rightness": 0.0, "pos": {"x": pOut.x, "z": pOut.z}, "dir": {"x": sin(pOut.h), "z": cos(pOut.h)}, "street": "southpark"})

	# turn connectors at every junction
	for J in junctions:
		for i in J.incoming:
			for o in J.outgoing:
				if o.edge == null or i.arm == o.arm or i.street == o.street: continue
				var cross: float = i.dir.x * o.dir.z - i.dir.z * o.dir.x; var dot: float = i.dir.x * o.dir.x + i.dir.z * o.dir.z
				var ang := atan2(cross, dot)
				if absf(ang) < 0.5 or absf(ang) > 2.6: continue    # straight is a through piece; no U-turns
				var turn := "right" if ang > 0 else "left"
				if i.rightness != _extreme(J.incoming, i.arm, turn == "right") or o.rightness != _extreme(J.outgoing, o.arm, turn == "right"): continue
				var dx: float = o.pos.x - i.pos.x; var dz: float = o.pos.z - i.pos.z
				var k0: float = 0.56 * absf(dx * i.dir.x + dz * i.dir.z); var k1: float = 0.56 * absf(dx * o.dir.x + dz * o.dir.z)
				var path := makePath(bezierPts(i.pos, i.dir, o.pos, o.dir, k0, k1), 0.5)
				var vmax: float = minf(P.vStreet * 0.8, sqrt(P.aLat / maxf(path.kMax, 1e-3)))
				var e := _addEdge(edges, _newEdge("turn", o.street, null, path, vmax))
				e.turn = turn; e.junction = J.id; e.fromArm = i.arm
				i.edge.outs.append(e); e.outs.append(o.edge)
				J.internal.append(e)
	for e in edges:
		for o in e.outs: o.ins += 1
	var entries: Array = edges.filter(func(e): return e.type == "lane" and e.entry)
	for e in edges: e.arm = ""
	for J in junctions:
		for i in J.incoming: i.edge.arm = i.arm
	return {"edges": edges, "junctions": junctions, "entries": entries}

static func _pt(st: Dictionary, lane: Dictionary, a: float) -> Dictionary:
	return {"x": float(lane.p0.x), "z": a} if st.axis == "z" else {"x": a, "z": float(lane.p0.z)}

static func _extreme(list: Array, arm: String, isMax: bool) -> float:
	var best := -INF if isMax else INF
	for r in list:
		if r.arm == arm: best = maxf(best, r.rightness) if isMax else minf(best, r.rightness)
	return best

func _loopPath(layout, lane: Dictionary, L: float, s0: float, s1: float) -> Path:
	var pts: Array = []
	var n: int = maxi(2, ceili((s1 - s0) / 0.5))
	for i in n + 1:
		var s: float = s0 + (s1 - s0) * i / n
		var t: float = fmod(fmod(s / L, 1.0) + 1.0, 1.0)
		var p: Dictionary = layout.stadiumPoint(lane.r, 1.0 - t if lane.reverse else t)
		pts.append({"x": p.x, "z": p.z})
	return makePath(pts, 0.5)

# ---------------------------------------------------------------- parked cars
static func buildParked(layout, rng) -> Array:
	var STREET: Dictionary = layout.STREET; var SP: Dictionary = layout.SP
	var maxX := -INF; var maxZ := -INF
	for s in layout.streets:
		if s.axis == "z": maxX = maxf(maxX, absf(s.at))
		else: maxZ = maxf(maxZ, absf(s.at))
	var hydrants: Array = layout.furniture.filter(func(f): return f.kind == "hydrant")
	var bus: Array = layout.furniture.filter(func(f): return f.kind == "busstop")
	var parked: Array = []
	for slot in layout.parking:
		var st = layout.streetById.get(slot.street)
		var occ: float
		if st == null: occ = 0.9                                                  # South Park: full curbs
		else:
			var a: float = absf(slot.z if st.axis == "z" else slot.x)
			var near: float = (maxZ if st.axis == "z" else maxX) + STREET.propertyOffset + 4
			occ = 0.9 if a < near else (0.55 if a < near + P.spawnMargin else 0.0)
		var skip := false
		for h in hydrants:
			if hypot(h.x - slot.x, h.z - slot.z) < 4.2: skip = true; break     # red curb at hydrants
		if skip: continue
		for b in bus:
			if hypot(b.x - slot.x, b.z - slot.z) < 11.5: skip = true; break    # bus zone
		if skip: continue
		if not rng.chance(occ): continue
		var kind: String = rng.weighted(PARKED_MIX)
		var color: int = PALETTE[rng.weighted(COLOR_MIX[kind])]
		var along: float = rng.range(-0.28, 0.28); var lat: float = rng.range(0, 0.14); var dh: float = rng.range(-0.022, 0.022)
		var fx: float = sin(slot.heading); var fz: float = cos(slot.heading)
		var rx := 0.0; var rz := 0.0
		if st != null:
			var o: float = (slot.x if st.axis == "z" else slot.z) - st.at
			if st.axis == "z": rx = jsSign(o)
			else: rz = jsSign(o)
		else:
			var cx: float = maxf(-SP.straightHalf, minf(SP.straightHalf, slot.x)); var dx: float = slot.x - cx; var dz: float = slot.z
			var dl := hypot(dx, dz)
			if dl == 0.0: dl = 1.0
			var inner: bool = layout.stadiumDist(slot.x, slot.z) < (SP.innerCurb + SP.outerCurb) / 2.0
			rx = (-dx if inner else dx) / dl; rz = (-dz if inner else dz) / dl
		var k: Dictionary = KINDS[kind]
		var latOff: float = maxf(0.0, (STREET.parking - k.W) / 2.0 - 0.08 - lat if st != null else (SP.parking - k.W) / 2.0 - 0.02 - lat * 0.4)
		parked.append({"id": parked.size(), "x": slot.x + fx * along + rx * latOff, "z": slot.z + fz * along + rz * latOff, "heading": slot.heading + dh, "kind": kind, "color": color})
	# one faded-red car, parked where the player first looks
	var sp: Dictionary = layout.spawn
	var best = null; var bd := 1e9
	for p in parked:
		if p.kind == "van" or p.kind == "cab": continue
		var dx: float = p.x - sp.x; var dz: float = p.z - sp.z; var d := hypot(dx, dz)
		var ahead: float = dx * sin(sp.heading) + dz * cos(sp.heading)
		if ahead > 5 and d < bd: bd = d; best = p
	for p in parked:
		if p.color == PALETTE.fadedRed: p.color = PALETTE.darkRed
	if best != null: best.color = PALETTE.fadedRed; best.kind = "boxy"
	return parked

# ---------------------------------------------------------------- traffic
var layout
var parked: Array = []
var cars: Array = []     # state.cars (plain data)
var sim: Array = []      # internals, same index
var rRoute
var rSpawn
var stopWait := STOP_WAIT
var wScratch := PackedFloat64Array()
var laneEdges: Array = []
var spEdges: Array = []
var outerEdges: Array = []
var spLen := 0.0
var outerLen := 0.0
var spawnAvoid: Array = []
var lookPts := PackedFloat64Array()
var nPts := 0
var curHw := 0.0
var curX := 0.0
var curZ := 0.0
var bx0 := 0.0   # corridor bounds (look points inflated by curHw + 0.15): exact pre-filter, same answers
var bx1 := 0.0
var bz0 := 0.0
var bz1 := 0.0
var placedAgainstPeds := false
var posX := PackedFloat64Array()   # car positions at the start of the step (exact copies of cars[i].x / z)
var posZ := PackedFloat64Array()
var posHl := PackedFloat64Array()
var tSim := 0.0

static func createTraffic(layout_, rng):
	var t = new()
	t._setup(layout_, rng)
	return t

func _setup(layout_, rng) -> void:
	layout = layout_
	net = buildNetwork(layout)
	parked = buildParked(layout, rng.fork("parked"))
	rRoute = rng.fork("route"); rSpawn = rng.fork("spawn")
	wScratch.resize(8)
	lookPts.resize(64 * 3)
	posX.resize(POOL); posZ.resize(POOL); posHl.resize(POOL)
	for e in net.edges:
		if e.type == "lane": laneEdges.append(e)
	for e in laneEdges:
		if e.street == "southpark" or e.street == "stub": spEdges.append(e); spLen += e.path.len
		else: outerEdges.append(e); outerLen += e.path.len
	spawnAvoid = [layout.spawn]
	for i in POOL:
		cars.append({"id": i, "x": 0.0, "z": 0.0, "heading": 0.0, "speed": 0.0, "kind": "sedan", "color": 0, "braking": false, "signalLeft": false, "signalRight": false, "lights": false})
		var c := SimCar.new(); c.i = i
		sim.append(c)
		newIdentity(i, rSpawn)
		spawnCar(i, spawnAvoid)
	for c in sim:
		for j in POOL: c.blk.append(Blk.new())
	# initialise poses
	for c in sim:
		poseAt(c.edge.path, c.s)
		var car: Dictionary = cars[c.i]
		car.x = px; car.z = pz; car.heading = ph; car.speed = c.v

func chooseNext(edge: Edge, car: SimCar) -> Edge:
	var outs: Array = edge.outs
	if outs.is_empty(): return null
	if outs.size() == 1: return outs[0]
	var sum := 0.0
	for i in outs.size():
		var o: Edge = outs[i]
		var w: float
		if o.type == "through": w = 0.55 if edge.street == "southpark" else 0.64
		else:
			var intoStub: bool = not o.outs.is_empty() and o.outs[0].street == "stub"
			var base := 0.2 if o.turn == "right" else 0.16
			w = (base * 1.8 + (0.1 if car.kind == "cab" else 0.0)) if intoStub else (0.45 if edge.street == "southpark" else base)
		wScratch[i] = w; sum += w
	var x: float = rRoute.next() * sum
	for i in outs.size():
		x -= wScratch[i]
		if x <= 0: return outs[i]
	return outs[outs.size() - 1]

func planRoute(c: SimCar) -> void:
	while c.route.size() < 3:
		var last: Edge = c.route[c.route.size() - 1] if not c.route.is_empty() else c.edge
		var n := chooseNext(last, c)
		if n == null: break
		c.route.append(n)

func placeCar(i: int, edge: Edge, s: float, v: float) -> void:
	var c: SimCar = sim[i]
	c.edge = edge; c.s = s; c.v = v; c.route = []; c.stopT = 0; c.gateOk = false; c.gateEdge = -1; c.committed = -1
	c.fromArm = ""; c.acc = 0
	planRoute(c)

func newIdentity(i: int, r) -> void:
	var kind: String = r.weighted(MOVING_MIX)
	var k: Dictionary = KINDS[kind]
	var c: SimCar = sim[i]
	c.kind = kind; c.L = k.L; c.W = k.W; c.hl = k.L / 2.0; c.hw = k.W / 2.0
	c.v0f = r.range(0.86, 1.08); c.lightOff = r.int(-12, 12)
	cars[i].kind = kind; cars[i].color = PALETTE[r.weighted(COLOR_MIX[kind])]

## True when a car of half-size (hw, hl) at (edge, s) would come within 1 m of any point in pts ({x,z}).
func footprintHits(e: Edge, s: float, hw: float, hl: float, pts: Array) -> bool:
	poseAt(e.path, s)
	var fx := sin(ph); var fz := cos(ph)
	for p in pts:
		if p == null: continue
		var dx: float = p.x - px; var dz: float = p.z - pz
		if absf(dx * fx + dz * fz) < hl + 1 and absf(dx * fz - dz * fx) < hw + 1: return true
	return false

func pickEdge(list: Array, total: float) -> Edge:
	var x: float = rSpawn.next() * total
	for e in list:
		x -= e.path.len
		if x <= 0: return e
	return list[list.size() - 1]

func spawnCar(i: int, avoid: Array) -> void:
	var c: SimCar = sim[i]
	c.edge = null
	for tries in 80:
		var sp_share: bool = i < roundi(POOL * 0.22)
		var e := pickEdge(spEdges if sp_share else outerEdges, spLen if sp_share else outerLen)
		var maxS: float = e.path.len - 18 if (e.control != "" and e.control != "none") else e.path.len - 3
		if maxS < 4: continue
		var s: float = rSpawn.range(3, maxS)
		var clash := false
		for j in sim.size():
			var o: SimCar = sim[j]
			if j != i and o.edge == e and absf(o.s - s) < 14: clash = true; break
		if clash: continue
		if footprintHits(e, s, c.hw, c.hl, avoid): continue
		placeCar(i, e, s, e.vmax * 0.6)
		return
	placeCar(i, net.entries[i % net.entries.size()], 0, 6)

# ---------------------------------------------------------------- helpers
static func dist2(ax: float, az: float, bx: float, bz: float) -> float:
	return (ax - bx) * (ax - bx) + (az - bz) * (az - bz)

static func idm(v: float, gap: float, dv: float, s0: float) -> float:
	var sStar := s0 + maxf(0.0, v * T_HEAD + v * dv / (2.0 * sqrt(A_MAX * B_COMF)))
	var g := maxf(gap, 0.05)
	return -A_MAX * (sStar / g) * (sStar / g)

static func freeAcc(v: float, v0: float) -> float:
	return A_MAX * (1.0 - pow(maxf(0.0, v) / maxf(v0, 0.1), 4.0))

static func routeEdge(c: SimCar, k: int) -> Edge:
	return c.edge if k < 0 else c.route[k]

func conflictClear(c: SimCar, J: Junction, inEdge: Edge, gapWin: float = GAP_TIME) -> bool:
	for rec in J.incoming:
		var re: Edge = rec.edge
		if re == inEdge or rec.arm == inEdge.arm: continue
		for q in re.n:
			var o: SimCar = re.cars[q]
			var d: float = re.path.len - o.s
			if d > 50 or o.v < 0.6: continue
			if o.gateEdge == re.id and not o.gateOk: continue   # that car will stop
			if d / maxf(o.v, 0.1) < gapWin: return false
	for e in J.internal:
		for q in e.n:
			if e.cars[q] != c and e.fromArm != inEdge.arm: return false
	return true

func roomAfter(c: SimCar, k: int) -> bool:
	# first lane edge after the junction starting at route[k]
	var ahead := 0.0
	for q in range(k, c.route.size()):
		var e: Edge = c.route[q]
		if e.type == "lane":
			var minS := 1e9
			for qq in e.n:
				var o: SimCar = e.cars[qq]
				if o != c: minS = minf(minS, o.s - o.hl)
			return minS - ahead > c.L + 1.5 or minS > 1e8
		for qq in e.n:
			var o: SimCar = e.cars[qq]
			if o != c and o.v < 1: ahead += o.L + 1
	return true

## Distance along the corridor to an obstacle of radius rad at (qx, qz), minus margin; 1e9 if clear.
func corridor(qx: float, qz: float, rad: float, margin: float) -> float:
	if qx < bx0 - rad or qx > bx1 + rad or qz < bz0 - rad or qz > bz1 + rad: return 1e9
	if dist2(qx, qz, curX, curZ) > R2: return 1e9
	var lat := curHw + rad + 0.15
	for q in nPts:
		var dx: float = qx - lookPts[q * 3]; var dz: float = qz - lookPts[q * 3 + 1]
		if dx * dx + dz * dz < lat * lat: return lookPts[q * 3 + 2] - rad - margin
	return 1e9

# first step: move any car that started on a pedestrian or the player
func clearInitial(peds: Array, player) -> void:
	placedAgainstPeds = true
	var avoid: Array = [player]; avoid.append_array(peds)
	for c in sim:
		if footprintHits(c.edge, c.s, c.hw, c.hl, avoid):
			spawnCar(c.i, avoid)
			poseAt(c.edge.path, c.s)
			var car: Dictionary = cars[c.i]
			car.x = px; car.z = pz; car.heading = ph; car.speed = c.v

# ---------------------------------------------------------------- step
func step(dt: float, world) -> void:
	var st = world.state
	tSim += dt
	var minutes := 990.0
	var tm = st.get("time")
	if tm != null and tm.get("minutes") != null: minutes = tm.minutes
	var peds: Array = st.get("peds", []) if st.get("peds") != null else []
	var player = st.get("player")
	var signals: Array = st.get("signals", [])
	if not placedAgainstPeds: clearInitial(peds, player)
	# where a moving player will be in PLAYER_LEAD seconds: cars brake before the player steps into their lane
	var plSpeed: float = float(player.get("speed", 0.0)) if player != null else 0.0
	var plMove := plSpeed > 0.15
	var plX: float = player.x + sin(player.heading) * plSpeed * PLAYER_LEAD if plMove else 0.0
	var plZ: float = player.z + cos(player.heading) * plSpeed * PLAYER_LEAD if plMove else 0.0
	var edges: Array = net.edges
	# cars per edge, sorted by s (fixed-capacity arrays + count, insertion sort)
	for e in edges: e.n = 0
	for c in sim:
		var e: Edge = c.edge
		e.cars[e.n] = c; e.n += 1
	for e in edges:
		var a: Array = e.cars
		for p in range(1, e.n):
			var x: SimCar = a[p]; var q := p - 1
			while q >= 0 and a[q].s > x.s: a[q + 1] = a[q]; q -= 1
			a[q + 1] = x

	for c in sim:
		var cc: Dictionary = cars[c.i]
		posX[c.i] = cc.x; posZ[c.i] = cc.z; posHl[c.i] = c.hl
	# pass 1: obstacles and acceleration
	for c in sim:
		var car: Dictionary = cars[c.i]
		var v: float = c.v
		var v0: float = c.edge.vmax * c.v0f
		var acc := freeAcc(v, v0)
		var minGap := 1e9
		# anticipate slower edges (turns, loop)
		var k := 0; var d: float = c.edge.path.len - c.s
		while k < c.route.size() and d <= ROUTE_REACH:
			var e: Edge = c.route[k]; var dd := maxf(0.0, d - c.hl)
			var vAllow := sqrt(e.vmax * e.vmax * c.v0f * c.v0f + 2.0 * B_COMF * 0.7 * dd)
			if vAllow < v0: v0 = vAllow; acc = minf(acc, freeAcc(v, v0))
			d += e.path.len; k += 1
		# path leader
		k = -1; d = -c.s
		while k < c.route.size() and (k < 0 or d <= ROUTE_REACH):
			var e := routeEdge(c, k)
			var best: SimCar = null
			for q in e.n:
				var o: SimCar = e.cars[q]
				if o == c: continue
				if k < 0 and o.s <= c.s: continue
				if best == null or o.s < best.s: best = o
			if best != null:
				var gap: float = (best.s - c.s if k < 0 else d + best.s) - c.hl - best.hl
				acc = minf(acc, freeAcc(v, v0) + idm(v, gap, v - best.v, S0))
				minGap = minf(minGap, gap)
				break
			d = c.edge.path.len - c.s if k < 0 else d + e.path.len
			k += 1
		# gates: the next controlled junction entry along the route
		c.gateEdge = -1; c.gateOk = true
		k = -1; d = -c.s
		while k < c.route.size() and (k < 0 or d <= ROUTE_REACH):
			var e := routeEdge(c, k)
			var dNext: float = c.edge.path.len - c.s if k < 0 else d + e.path.len
			if e.type != "lane" or e.gateJ < 0: d = dNext; k += 1; continue
			if dNext - c.hl > LOOK: break
			var nextIdx := k + 1
			if nextIdx >= c.route.size(): break
			var nxt: Edge = c.route[nextIdx]
			var J: Junction = net.junctions[e.gateJ]
			var bar: float = e.barS if e.hasBar else e.path.len
			var barD: float = (bar - c.s if k < 0 else d + bar) - c.hl   # front bumper → bar
			var ok := true
			if e.control == "signal":
				var phs := "all-red"
				if e.sig >= 0 and e.sig < signals.size() and signals[e.sig] != null:
					var pp = signals[e.sig].get("phase")
					if pp != null and pp != "": phs = pp
				var green := phs == e.greenPh; var yellow := phs == e.yellowPh
				if barD < -0.5: ok = true
				elif green: ok = true
				elif yellow: ok = c.committed == e.id or barD < v * v / (2.0 * 3.2) + 0.5
				else: ok = c.committed == e.id and barD < 1.5
				if ok and (green or yellow) and barD < v * v / (2.0 * 3.2) + 1: c.committed = e.id
			elif e.control == "stop" and barD > -0.5:
				if k < 0 and barD < 1.6 and v < 0.25: c.stopT += dt
				ok = c.stopT >= STOP_WAIT and conflictClear(c, J, e)
			if ok and nxt.type == "turn" and nxt.turn == "left" and e.control != "stop" and barD > -0.5:
				ok = conflictClear(c, J, e)
			if ok and barD > -0.5: ok = roomAfter(c, nextIdx)
			if k < 0 and barD < -0.5: ok = true
			c.gateEdge = e.id; c.gateOk = ok
			if not ok:
				acc = minf(acc, freeAcc(v, v0) + idm(v, barD, v, S0_STOP))
				minGap = minf(minGap, barD)
			break
		# corridor: player, pedestrians and crossing cars in the swept path ahead
		nPts = 0; curHw = c.hw; curX = car.x; curZ = car.z
		var lim := minf(LOOK, 8.0 + v * 3.2)
		var sEdge: float = c.s + c.hl; var ce: Edge = c.edge; var ck := -1; var cd := 0.0
		while cd <= lim and nPts < 60:
			while ce != null and sEdge > ce.path.len:
				sEdge -= ce.path.len; ck += 1
				ce = c.route[ck] if ck < c.route.size() else null
			if ce == null: break
			var pth: Path = ce.path   # poseAt without the heading (same x, z)
			var f: float = minf(pth.n, maxf(0.0, sEdge / pth.ds))
			var ii: int = mini(pth.n - 1, floori(f)); var tt: float = f - ii
			lookPts[nPts * 3] = pth.X[ii] + (pth.X[ii + 1] - pth.X[ii]) * tt
			lookPts[nPts * 3 + 1] = pth.Z[ii] + (pth.Z[ii + 1] - pth.Z[ii]) * tt
			lookPts[nPts * 3 + 2] = cd; nPts += 1
			sEdge += 1.5; cd += 1.5
		bx0 = INF; bx1 = -INF; bz0 = INF; bz1 = -INF
		for q in nPts:
			var lx: float = lookPts[q * 3]; var lz: float = lookPts[q * 3 + 1]
			bx0 = minf(bx0, lx); bx1 = maxf(bx1, lx); bz0 = minf(bz0, lz); bz1 = maxf(bz1, lz)
		var infl := curHw + 0.15
		bx0 -= infl; bx1 += infl; bz0 -= infl; bz1 += infl
		c.nBlk = 0
		if player != null:
			var g := corridor(player.x, player.z, 0.35, 1.2)
			if g < 1e9: acc = minf(acc, freeAcc(v, v0) + idm(v, g, v, S0_STOP)); minGap = minf(minGap, g)
			# the corridor starts at the front bumper: a player beside the front half (stepped in from the side) holds the car
			var bx: float = player.x - curX; var bz: float = player.z - curZ; var br: float = c.hl + 1.0
			if bx * bx + bz * bz < br * br:
				var hfx := sin(float(car.heading)); var hfz := cos(float(car.heading)); var along := bx * hfx + bz * hfz
				if along >= 0.0 and along <= c.hl and absf(bx * hfz - bz * hfx) < c.hw + 0.5:
					var gb: float = along - c.hl - 1.55
					acc = minf(acc, freeAcc(v, v0) + idm(v, gb, v, S0_STOP)); minGap = minf(minGap, gb)
			# a player walking or running into the lane: brake for where they will be (no hard stop: they may turn back)
			if plMove:
				var gp := corridor(plX, plZ, 0.35, 1.2)
				if gp < 1e9: acc = minf(acc, freeAcc(v, v0) + idm(v, gp, v, S0_STOP))
		var qx0 := bx0 - 0.3; var qx1 := bx1 + 0.3; var qz0 := bz0 - 0.3; var qz1 := bz1 + 0.3
		for p in peds:
			var ppx: float = p.x
			if ppx < qx0 or ppx > qx1: continue
			var ppz: float = p.z
			if ppz < qz0 or ppz > qz1: continue
			var g := corridor(ppx, ppz, 0.3, 1.2)
			if g < 1e9: acc = minf(acc, freeAcc(v, v0) + idm(v, g, v, S0_STOP)); minGap = minf(minGap, g)
		for j in POOL:
			# cheap exact rejections first (bounds of the corridor, from packed positions), then the JS checks
			var ox: float = posX[j]; var orr: float = posHl[j]
			if ox < bx0 - orr or ox > bx1 + orr: continue
			var oz: float = posZ[j]
			if oz < bz0 - orr or oz > bz1 + orr: continue
			var o: SimCar = sim[j]
			if o == c or o.edge == c.edge or c.route.has(o.edge): continue   # same flow: handled by the leader
			var oc: Dictionary = cars[j]
			if dist2(ox, oz, curX, curZ) > R2: continue
			var fx: float = sin(oc.heading); var fz: float = cos(oc.heading); var off: float = o.hl - o.hw
			var g := 1e9
			for t in range(-1, 2): g = minf(g, corridor(oc.x + fx * t * off, oc.z + fz * t * off, o.hw, 0.6))
			if g < 1e9:
				var b: Blk = c.blk[c.nBlk]; c.nBlk += 1
				b.o = o; b.g = g; b.vo = maxf(0.0, o.v * cos(oc.heading - car.heading))
		c.accBase = acc; c.v0 = v0; c.minGap = minGap
	# pass 2: crossing cars — if two cars see each other, the one further from the conflict (then higher id) yields
	for c in sim:
		var acc: float = c.accBase
		for q in c.nBlk:
			var b: Blk = c.blk[q]
			var o: SimCar = b.o
			var mg := -1.0
			for r in o.nBlk:
				if o.blk[r].o == c: mg = o.blk[r].g; break
			if mg >= 0 and (mg > b.g + 0.5 or (absf(mg - b.g) <= 0.5 and o.i > c.i)): continue   # they yield to us
			acc = minf(acc, freeAcc(c.v, c.v0) + idm(c.v, b.g, c.v - b.vo, S0_STOP))
			c.minGap = minf(c.minGap, b.g)
		c.acc = maxf(-B_MAX, minf(A_MAX, acc))
	# pass 3: integrate and move
	for c in sim:
		var car: Dictionary = cars[c.i]
		var v := maxf(0.0, c.v + c.acc * dt)
		var ds := v * dt
		if c.minGap < 1e8 and ds > c.minGap - 0.05: ds = maxf(0.0, c.minGap - 0.05); v = minf(v, ds / dt)
		c.v = v
		c.s += ds
		var respawn := false
		while c.s > c.edge.path.len:
			if c.route.is_empty(): respawn = true; break
			var nx: Edge = c.route.pop_front()
			c.s -= c.edge.path.len
			if c.edge.type == "lane": c.fromArm = c.edge.arm; c.stopT = 0; c.committed = -1
			c.edge = nx
			planRoute(c)
		if respawn:
			# pooled: reappear at a free entry with a new identity (rare: allocation here is fine)
			var free: Array = []
			for e in net.entries:
				if hypot(e.path.X[0] - car.x, e.path.Z[0] - car.z) <= 60: continue   # not a visible U-turn
				var busy := false
				for o in sim:
					if o != c and o.edge == e and o.s < 25: busy = true; break
				if not busy: free.append(e)
			if not free.is_empty():
				newIdentity(c.i, rSpawn)
				placeCar(c.i, free[floori(rSpawn.next() * free.size())], 0, 7)
			else: c.s = c.edge.path.len
		poseAt(c.edge.path, c.s)
		car.x = px; car.z = pz; car.heading = atan2(sin(ph), cos(ph))
		car.speed = c.v
		car.braking = c.acc < -0.45 or c.v < 0.3
		# indicators: an upcoming turn within 40 m, or on it
		var sig := ""
		if c.edge.type == "turn": sig = c.edge.turn
		else:
			var k := 0; var d: float = c.edge.path.len - c.s
			while k < c.route.size():
				var e: Edge = c.route[k]
				if d - c.hl > 40: break
				if e.type == "turn": sig = e.turn; break
				if e.type == "lane": break
				d += e.path.len; k += 1
		car.signalLeft = sig == "left"; car.signalRight = sig == "right"
		car.lights = minutes >= P.dusk + c.lightOff or minutes < P.dawn + c.lightOff

# ---------------------------------------------------------------- read-only helpers
## internal per-car view for tests / debugging (read-only use)
func debug() -> Array:
	var out: Array = []
	for c in sim:
		out.append({"edge": c.edge.id, "type": c.edge.type, "control": c.edge.control, "barS": c.edge.barS if c.edge.hasBar else null,
			"hl": c.hl, "s": c.s, "v": c.v, "gateOk": c.gateOk, "gateEdge": c.gateEdge, "stopT": c.stopT, "committed": c.committed})
	return out

## Break the reference cycles (edges ↔ edges via outs, edges ↔ cars, cars → route / blk) so the RefCounted graph is
## freed with the world. sim/world.gd calls this on NOTIFICATION_PREDELETE. The object is unusable afterwards.
func dispose() -> void:
	for c in sim:
		c.edge = null; c.route = []
		for b in c.blk: b.o = null
		c.blk = []
	if not net.is_empty():
		for e in net.edges: e.outs = []; e.cars = []; e.path = null
		for J in net.junctions: J.incoming = []; J.outgoing = []; J.internal = []
	net = {}
	sim = []; laneEdges = []; spEdges = []; outerEdges = []; spawnAvoid = []
	cars = []; parked = []

func colliders(add) -> void:
	for p in parked:
		var k: Dictionary = KINDS[p.kind]
		if add.has_method("addOrientedBox"): add.addOrientedBox(p.x, p.z, k.W / 2.0, k.L / 2.0, p.heading, k.H, "parked")
		else:   # collide.gd without oriented boxes: the footprint's AABB
			var ex: float = absf(sin(p.heading)) * k.L / 2.0 + absf(cos(p.heading)) * k.W / 2.0
			var ez: float = absf(cos(p.heading)) * k.L / 2.0 + absf(sin(p.heading)) * k.W / 2.0
			add.addBox(p.x - ex, p.z - ez, p.x + ex, p.z + ez, "parked")

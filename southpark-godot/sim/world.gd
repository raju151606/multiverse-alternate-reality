## The world simulation. Deterministic, headless, no nodes, no wall clock. Port of ../southpark/src/sim/world.mjs.
## See ../southpark/RULEBOOK.md §5 and RULEBOOK-GODOT.md §G2.
##
##   var world = preload("res://sim/world.gd").new({"seed": 2000, "startMinutes": 990, "timeScale": 30})
##   world.step(dt, {"moveX": x, "moveZ": z, "run": bool, "fastTime": bool})
##   world.raycast(origin: Vector3, dir: Vector3, max: float) -> float   # hit distance, −1 for no hit (ignores the player)
##   world.place_player(x, z, heading)                                   # (alias placePlayer)
##   world.state   { t, time{day, month, year, minutes, weekday}, timeScale,
##                   player{x, z, y, heading, speed, moving, running, radius},
##                   cars, parked, signals[{id, x, z, phase, remaining}], peds }
##   world.layout (sim/layout.gd instance), world.colliders (Colliders below), world.rng
##   static: signalPhase(t, offset) -> {phase, remaining}, SIGNAL_CYCLE, CYCLE_LEN, FIXED_DT
##
## Physics: instead of Rapier, a private PhysicsServer3D space (RIDs only, no scene nodes) holds the same shapes:
## ground (rays only), lot boxes, furniture / tree cylinders, stoops, benches, parked cars (oriented boxes) and
## moving-car boxes updated each step. The player capsule (r 0.32, half-height 0.58) moves with
## body_test_motion + slide along the hit normal (Rapier's character controller); curbs/lawn height comes from
## layout.groundHeight (Rapier's autostep), as in JS.
##
## Traffic and pedestrians (sim/traffic.gd, sim/pedestrians.gd) are called through the world.mjs interface:
##   TrafficScript.createTraffic(layout, rng) -> obj with cars, parked, step(dt, world), colliders(colliders) (optional)
##   PedScript.createPedestrians(layout, rng, {minutes}) -> obj with step(dt, world) and peds (or state)
## If a file does not exist yet, it is skipped and state.cars / parked / peds stay empty.
extends RefCounted

const LayoutLib = preload("res://sim/layout.gd")
const RngLib = preload("res://sim/rng.gd")
const CollideLib = preload("res://sim/collide.gd")
const TRAFFIC_PATH := "res://sim/traffic.gd"
const PEDS_PATH := "res://sim/pedestrians.gd"

const FIXED_DT := 1.0 / 60.0
const WEEKDAYS := ["Sat", "Sun", "Mon", "Tue", "Wed", "Thu", "Fri"]  # Jan 1 2000 was a Saturday
const SIGNAL_CYCLE := LayoutLib.SIGNAL_CYCLE
const CYCLE_LEN := 68.0  # sum of SIGNAL_CYCLE seconds (28 + 4 + 2 + 28 + 4 + 2)
const DEFAULT_KIND := {"L": 4.7, "W": 1.8, "H": 1.4}  # traffic KINDS.sedan, used when traffic.gd has no KINDS
const PLAYER_RADIUS := 0.32
const PLAYER_HALF := 0.58  # capsule half-height of the cylinder part (Rapier capsule(0.58, 0.32))
# collision layers: 1 = solid (player + rays), 2 = ground (rays only), 4 = the player itself
const L_SOLID := 1
const L_GROUND := 2
const L_PLAYER := 4

static func signalPhase(t: float, offset: float) -> Dictionary:
	var s := fmod(fmod(t + offset, CYCLE_LEN) + CYCLE_LEN, CYCLE_LEN)
	for e in SIGNAL_CYCLE:
		if s < e[1]: return {"phase": e[0], "remaining": e[1] - s}
		s -= e[1]
	return {"phase": "all-red", "remaining": 0.0}

## Static colliders: physics shapes on the world's static body + the cheap 2D grid mirror (collide.gd) for
## sim-internal queries (traffic, peds). Same API as the JS `colliders` object.
class Colliders extends RefCounted:
	var grid
	var body: RID                      # the static body all static shapes hang on
	var shapes: Array[RID] = []
	var dirty := false                 # shapes added since the last query (see flush())
	var count: int:
		get: return grid.count
	func _init(grid_, body_: RID) -> void:
		grid = grid_; body = body_
	func _add(shape: RID, xf: Transform3D) -> void:
		shapes.append(shape)
		PhysicsServer3D.body_add_shape(body, shape, xf)
		dirty = true
	## GodotPhysics3D only registers shapes added to a static body with the broadphase when the body's transform
	## is set, so re-set it once before the next query (rays / test_motion would miss the new shapes otherwise).
	func flush() -> void:
		if not dirty: return
		dirty = false
		PhysicsServer3D.body_set_state(body, PhysicsServer3D.BODY_STATE_TRANSFORM, Transform3D())
	func addBox(x0: float, z0: float, x1: float, z1: float, tag = null, height: float = 20.0) -> Dictionary:
		var s := PhysicsServer3D.box_shape_create()
		PhysicsServer3D.shape_set_data(s, Vector3((x1 - x0) / 2, height / 2, (z1 - z0) / 2))
		_add(s, Transform3D(Basis(), Vector3((x0 + x1) / 2, height / 2, (z0 + z1) / 2)))
		return grid.addBox(x0, z0, x1, z1, tag)
	func addCircle(x: float, z: float, r: float, tag = null, height: float = 3.0) -> Dictionary:
		var s := PhysicsServer3D.cylinder_shape_create()
		PhysicsServer3D.shape_set_data(s, {"radius": r, "height": height})
		_add(s, Transform3D(Basis(), Vector3(x, height / 2, z)))
		return grid.addCircle(x, z, r, tag)
	## Oriented box (e.g. a parked car). heading per RULEBOOK §10.
	func addOrientedBox(x: float, z: float, halfW: float, halfL: float, heading: float, height: float, tag = null) -> Dictionary:
		var s := PhysicsServer3D.box_shape_create()
		PhysicsServer3D.shape_set_data(s, Vector3(halfW, height / 2, halfL))
		_add(s, Transform3D(Basis(Vector3.UP, heading), Vector3(x, height / 2, z)))
		# grid: a row of circles along the length, so the long sides are covered too
		var n := maxi(1, ceili(halfL / halfW)); var sx := sin(heading); var cz := cos(heading)
		var last: Dictionary
		for i in n:
			var o := 0.0 if n == 1 else -halfL + halfW + (i * (2 * halfL - 2 * halfW)) / (n - 1)
			last = grid.addCircle(x + sx * o, z + cz * o, halfW, tag)
		return last
	func resolve(x: float, z: float, r: float) -> Dictionary:
		return grid.resolve(x, z, r)

var layout
var rng
var colliders: Colliders
var state: Dictionary
var traffic = null
var pedsSim = null
var BOUND: Dictionary
var KINDS: Dictionary = {}

var _space: RID
var _ground: RID          # static body: ground box (rays only)
var _ground_shape: RID
var _static: RID          # static body: every other static shape
var _pBody: RID
var _pShape: RID
var _carBodies: Array[RID] = []
var _carShapes: Array[RID] = []
var _carKinds: Array = []
var _boxGrid             # lot + stoop boxes only (collide.gd): the final clamp after the slide
var _motion := PhysicsTestMotionParameters3D.new()
var _motionResult := PhysicsTestMotionResult3D.new()
var _ray := PhysicsRayQueryParameters3D.new()

## opts: { seed, startMinutes, timeScale } — timeScale = game seconds per real second (default 30: 1 game min = 2 s).
func _init(opts: Dictionary = {}) -> void:
	var PS := PhysicsServer3D
	var seed_: int = opts.get("seed") if opts.get("seed") != null else 2000
	layout = LayoutLib.createLayout(seed_)
	rng = RngLib.makeRng(seed_ * 7 + 1)
	# Physics: a private space with simple invisible shapes (boxes for buildings, cylinders for poles/trees).
	# Queries (test_motion, rays) read the shapes directly, so the space never needs to be stepped.
	_space = PS.space_create()
	PS.space_set_active(_space, false)
	_ground = _makeBody(PS.BODY_MODE_STATIC, L_GROUND)
	_ground_shape = PS.box_shape_create()
	PS.shape_set_data(_ground_shape, Vector3(600, 0.5, 600))
	PS.body_add_shape(_ground, _ground_shape, Transform3D(Basis(), Vector3(0, -0.5, 0)))
	_setBody(_ground, Vector3.ZERO)  # registers the shape with the broadphase (see Colliders.flush)
	_static = _makeBody(PS.BODY_MODE_STATIC, L_SOLID)
	# curbs/sidewalks are handled as smooth height in groundHeight(); the controller "autosteps" by following it.
	BOUND = {"x": 125 + LayoutLib.STREET.propertyOffset, "z": 84 + LayoutLib.STREET.propertyOffset}  # far property lines of the outer streets
	colliders = Colliders.new(CollideLib.createColliders(), _static)  # cheap 2D mirror for sim-internal queries (traffic, peds)
	_boxGrid = CollideLib.createColliders()
	for l in layout.lots:
		if l.arch != "parking":
			colliders.addBox(l.x0, l.z0, l.x1, l.z1, "lot:" + l.id); _boxGrid.addBox(l.x0, l.z0, l.x1, l.z1, "lot:" + l.id)
	var R := {"streetlight": 0.2, "parklamp": 0.15, "hydrant": 0.25, "streettree": 0.35, "trashcan": 0.35, "mailbox": 0.35, "payphone": 0.4, "newsbox": 0.3, "busstop": 0.6, "stopsign": 0.08, "meter": 0.08}
	# poles and trees stand 7 m tall so the camera ray meets them too (the camera rides at ~3 m)
	for f in layout.furniture:
		if R.has(f.kind): colliders.addCircle(f.x, f.z, R[f.kind], f.kind, 7)
	for t in layout.park.trees: colliders.addCircle(t.x, t.z, 0.45, "tree", 7)
	# Victorian stoops stand 0.58 m out past the property line, 1.56 m wide, centred on lot.entry (buildings draws them there)
	for l in layout.lots:
		if l.arch == "victorian" and l.get("entry") != null:
			var out := 0.58; var hw := 0.78; var e: Dictionary = l.entry
			var bx: Array   # [x0, z0, x1, z1]
			if l.front == "+z": bx = [e.x - hw, e.z, e.x + hw, e.z + out]
			elif l.front == "-z": bx = [e.x - hw, e.z - out, e.x + hw, e.z]
			elif l.front == "+x": bx = [e.x, e.z - hw, e.x + out, e.z + hw]
			else: bx = [e.x - out, e.z - hw, e.x, e.z + hw]
			colliders.addBox(bx[0], bx[1], bx[2], bx[3], "stoop", 1.5)
			_boxGrid.addBox(bx[0], bx[1], bx[2], bx[3], "stoop")
	# park benches: 1.8 m × 0.6 m seat, knee high (the player could walk through them)
	for b in layout.park.benches: colliders.addOrientedBox(b.x, b.z, 0.3, 0.9, b.get("heading", 0.0) + PI / 2, 0.9, "bench")

	var startMin: float = opts.get("startMinutes") if opts.get("startMinutes") != null else 16 * 60 + 30
	var cars: Array = []; var parked: Array = []; var peds: Array = []
	var TS = _optionalScript(TRAFFIC_PATH, "createTraffic")
	if TS != null:
		KINDS = TS.get_script_constant_map().get("KINDS", {})
		traffic = TS.createTraffic(layout, rng.fork("traffic"))
		if traffic.has_method("colliders"): traffic.colliders(colliders)
		cars = traffic.cars; parked = traffic.parked
	var PD = _optionalScript(PEDS_PATH, "createPedestrians")
	if PD != null:
		pedsSim = PD.createPedestrians(layout, rng.fork("peds"), {"minutes": startMin})
		var pp = pedsSim.get("peds")
		if pp == null: pp = pedsSim.get("state")
		if pp is Array: peds = pp

	var sp: Dictionary = layout.spawn
	state = {
		"t": 0.0,                     # sim seconds since start (real-time seconds, not game time)
		"time": {"day": 14, "month": 1, "year": 2000, "minutes": startMin, "weekday": WEEKDAYS[(14 - 1) % 7]},
		"timeScale": float(opts.get("timeScale")) if opts.get("timeScale") != null else 30.0,
		"player": {"x": sp.x, "z": sp.z, "y": layout.groundHeight(sp.x, sp.z), "heading": sp.heading, "speed": 0.0, "moving": false, "running": false, "radius": PLAYER_RADIUS},
		"cars": cars,
		"parked": parked,
		"signals": layout.signals.map(func(s): return {"id": s.id, "x": s.x, "z": s.z, "phase": "ns-green", "remaining": 0.0}),
		"peds": peds,
	}
	# Player: kinematic capsule (Rapier capsule(0.58, 0.32): total height 1.8, centre 0.9 above the feet).
	var P: Dictionary = state.player
	_pBody = _makeBody(PS.BODY_MODE_KINEMATIC, L_PLAYER, L_SOLID)
	_pShape = PS.capsule_shape_create()
	PS.shape_set_data(_pShape, {"radius": PLAYER_RADIUS, "height": 2 * (PLAYER_HALF + PLAYER_RADIUS)})
	PS.body_add_shape(_pBody, _pShape)
	_setBody(_pBody, Vector3(P.x, P.y + 0.9, P.z))
	_motion.margin = 0.02            # Rapier controller offset
	_motion.max_collisions = 1
	_ray.exclude = [_pBody]
	_ray.hit_from_inside = true      # Rapier castRay(solid = true): an origin inside a shape hits at 0
	_ray.collision_mask = L_SOLID | L_GROUND

## A parallel builder's script (traffic / pedestrians), or null while it does not exist or does not parse yet.
static func _optionalScript(path: String, factory: String):
	if not ResourceLoader.exists(path): return null
	var sc = load(path)
	if sc == null or not sc.can_instantiate(): return null
	for m in sc.get_script_method_list():
		if m.name == factory: return sc
	return null

func _makeBody(mode: int, layer: int, mask: int = 0) -> RID:
	var b := PhysicsServer3D.body_create()
	PhysicsServer3D.body_set_mode(b, mode)
	PhysicsServer3D.body_set_collision_layer(b, layer)
	PhysicsServer3D.body_set_collision_mask(b, mask)
	PhysicsServer3D.body_set_space(b, _space)
	return b

func _setBody(b: RID, pos: Vector3, heading: float = 0.0) -> void:
	PhysicsServer3D.body_set_state(b, PhysicsServer3D.BODY_STATE_TRANSFORM, Transform3D(Basis(Vector3.UP, heading), pos))

func _notification(what: int) -> void:
	if what != NOTIFICATION_PREDELETE: return
	for sim_part in [traffic, pedsSim]:   # break the sims' internal reference cycles (RefCounted graphs)
		if sim_part != null and sim_part.has_method("dispose"): sim_part.dispose()
	var PS := PhysicsServer3D
	for b in [_pBody, _ground, _static] + Array(_carBodies):
		if b.is_valid(): PS.free_rid(b)
	for s in [_pShape, _ground_shape] + Array(_carShapes) + (Array(colliders.shapes) if colliders else []):
		if s.is_valid(): PS.free_rid(s)
	if _space.is_valid(): PS.free_rid(_space)

## Moving cars: bodies the traffic sim positions each step (pool grows as needed).
func syncCars() -> void:
	var PS := PhysicsServer3D
	var cars: Array = state.cars
	for i in cars.size():
		var c: Dictionary = cars[i]
		if i >= _carBodies.size():
			# static, not kinematic: in a space that never steps, GodotPhysics3D applies a kinematic body's new transform
			# only on the first set, so the car colliders stayed where the cars started and the player walked through cars
			_carBodies.append(_makeBody(PS.BODY_MODE_STATIC, L_SOLID)); _carShapes.append(RID()); _carKinds.append(null)
		var b := _carBodies[i]
		if _carKinds[i] != c.kind:  # pooled car respawned as another kind: resize its collider to that kind
			var k: Dictionary = KINDS.get(c.kind, KINDS.get("sedan", DEFAULT_KIND))
			if _carShapes[i].is_valid():
				PS.body_clear_shapes(b); PS.free_rid(_carShapes[i])
			var s := PS.box_shape_create()
			PS.shape_set_data(s, Vector3(k.W / 2, k.H / 2, k.L / 2))
			PS.body_add_shape(b, s, Transform3D(Basis(), Vector3(0, k.H / 2, 0)))
			_carShapes[i] = s; _carKinds[i] = c.kind
		_setBody(b, Vector3(c.x, 0, c.z), c.heading)
	for i in range(cars.size(), _carBodies.size()): _setBody(_carBodies[i], Vector3(0, -50, 0))

## Ray cast against static + dynamic shapes (not the player). Returns the hit distance in units of |dir|, or −1.
func raycast(origin: Vector3, dir: Vector3, max_t: float) -> float:
	var dl := dir.length()
	if dl < 1e-9: return -1.0
	colliders.flush()
	_ray.from = origin
	_ray.to = origin + dir * max_t
	var hit := PhysicsServer3D.space_get_direct_state(_space).intersect_ray(_ray)
	if hit.is_empty(): return -1.0
	return (hit.position - origin).length() / dl

## The capsule's horizontal move with sliding (Rapier's computeColliderMovement on the x/z part).
func _slide(from: Vector3, motion: Vector3) -> Vector3:
	var pos := from
	colliders.flush()
	for i in 4:
		if motion.length_squared() < 1e-12: break
		_motion.from = Transform3D(Basis(), pos)
		_motion.motion = motion
		if not PhysicsServer3D.body_test_motion(_pBody, _motion, _motionResult):
			pos += motion; break
		pos += _motionResult.get_travel()
		var n := _motionResult.get_collision_normal()
		n.y = 0.0
		if n.length_squared() < 1e-12: break
		n = n.normalized()
		motion = _motionResult.get_remainder()
		motion -= n * minf(0.0, motion.dot(n))   # drop the part into the wall, keep the slide
		motion.y = 0.0
	return pos - from

func stepPlayer(dt: float, input: Dictionary) -> void:
	var p: Dictionary = state.player
	var dx: float = input.get("moveX", 0.0); var dz: float = input.get("moveZ", 0.0)
	var len := sqrt(dx * dx + dz * dz)
	var running: bool = input.get("run", false) == true
	var target := ((4.6 if running else 1.55) * minf(1.0, len)) if len > 0.01 else 0.0
	if len > 0.01: dx /= len; dz /= len
	# accelerate toward target speed, turn smoothly toward input direction
	p.speed += (target - p.speed) * minf(1.0, dt * (6.0 if target > p.speed else 10.0))
	if len > 0.01:
		var want := atan2(dx, dz)
		var d: float = want - p.heading; d = atan2(sin(d), cos(d))
		p.heading += d * minf(1.0, dt * 12)
	var vx: float = sin(p.heading) * p.speed; var vz: float = cos(p.heading) * p.speed
	# desired motion incl. following the ground height (curbs, lawn) and a little gravity
	var gy: float = layout.groundHeight(p.x + vx * dt, p.z + vz * dt)
	var dy: float = (gy - p.y) * minf(1.0, dt * 20) - 0.002
	var t := Vector3(p.x, p.y + 0.9, p.z)
	var m := _slide(t, Vector3(vx * dt, 0, vz * dt))
	# final clamp against lot and stoop boxes at radius + Rapier's 0.02 offset: test_motion sliding along a facade
	# at an angle (box seams, edge normals) can end up to ~0.1 m inside it; this keeps the JS distance (−30.16).
	var c: Dictionary = _boxGrid.resolve(t.x + m.x, t.z + m.z, PLAYER_RADIUS + 0.02)
	m.x = c.x - t.x; m.z = c.z - t.z
	m.y = dy
	# play area: the block and its four outer streets, out to the far property lines (beyond is context only)
	var nx := clampf(t.x + m.x, -BOUND.x, BOUND.x); var nz := clampf(t.z + m.z, -BOUND.z, BOUND.z)
	var ny := maxf(gy, t.y - 0.9 + m.y)
	_setBody(_pBody, Vector3(nx, ny + 0.9, nz))
	p.x = nx; p.z = nz; p.y = ny
	p.moving = p.speed > 0.15; p.running = running and p.moving

## Put the player somewhere (quality reload keeps the player's place).
func place_player(x: float, z: float, heading = null) -> void:
	var p: Dictionary = state.player
	p.x = clampf(x, -BOUND.x, BOUND.x); p.z = clampf(z, -BOUND.z, BOUND.z)
	p.y = layout.groundHeight(p.x, p.z)
	if heading != null: p.heading = float(heading)
	_setBody(_pBody, Vector3(p.x, p.y + 0.9, p.z))

func placePlayer(x: float, z: float, heading = null) -> void:
	place_player(x, z, heading)

func step(dt: float, input: Dictionary = {}) -> void:
	state.t += dt
	state.time.minutes += dt * state.timeScale * (20 if input.get("fastTime", false) else 1) / 60.0
	if state.time.minutes >= 1440:
		state.time.minutes -= 1440; state.time.day += 1; state.time.weekday = WEEKDAYS[(state.time.day - 1) % 7]
	var sigs: Array = layout.signals
	for i in sigs.size():
		var r := signalPhase(state.t, sigs[i].offset)
		state.signals[i].phase = r.phase; state.signals[i].remaining = r.remaining
	stepPlayer(dt, input)
	if traffic != null: traffic.step(dt, self)
	if pedsSim != null: pedsSim.step(dt, self)
	syncCars()

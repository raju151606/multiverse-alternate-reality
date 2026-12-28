## TEMPORARY stand-in until the sim port lands (see RULEBOOK-GODOT.md §G2). Same API as the real one.
extends RefCounted
var layout
var state := {}
class StubLayout:
	func groundHeight(_x: float, _z: float) -> float: return 0.0
func _init(opts := {}) -> void:
	layout = StubLayout.new()
	var sm = opts.get("startMinutes")
	state = {"t": 0.0, "time": {"day": 14, "month": 1, "year": 2000, "minutes": float(sm if sm != null else 16 * 60 + 30), "weekday": "Fri"},
		"player": {"x": 0.0, "z": -29.0, "y": 0.0, "heading": PI / 2, "speed": 0.0, "moving": false, "running": false}, "cars": [], "parked": [], "peds": [], "signals": []}
func step(dt: float, _input: Dictionary) -> void:
	state.t += dt; state.time.minutes += dt * 30.0 / 60.0
func raycast(_o: Vector3, _d: Vector3, _max: float) -> float: return -1.0
func place_player(x: float, z: float, h: float) -> void:
	state.player.x = x; state.player.z = z; state.player.heading = h

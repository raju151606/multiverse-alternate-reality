## Static colliders for the sim: axis-aligned boxes (buildings) and circles (poles, trees).
## A simple uniform grid keeps queries cheap. Port of ../southpark/src/sim/collide.mjs.
##   var grid = preload("res://sim/collide.gd").createColliders()
##   grid.addBox(x0, z0, x1, z1, tag); grid.addCircle(x, z, r, tag); grid.resolve(x, z, r) -> {x, z, hit}; grid.count
## Colliders are Dictionaries {type: "box"|"circle", x0, z0, x1, z1 | x, z, r, tag, id}; `id` (insertion index)
## stands in for JS object identity in resolve()'s `seen` set.
extends RefCounted

const CELL := 16.0

var grid := {}     # cell key -> Array of colliders
var count := 0

static func createColliders():
	return new()

static func key(i: int, j: int) -> int:
	return i * 100003 + j

func insert(c: Dictionary, x0: float, z0: float, x1: float, z1: float) -> void:
	for i in range(floori(x0 / CELL), floori(x1 / CELL) + 1):
		for j in range(floori(z0 / CELL), floori(z1 / CELL) + 1):
			var k := key(i, j)
			if not grid.has(k): grid[k] = []
			grid[k].append(c)

func addBox(x0: float, z0: float, x1: float, z1: float, tag = null) -> Dictionary:
	var c := {"type": "box", "x0": x0, "z0": z0, "x1": x1, "z1": z1, "tag": tag, "id": count}
	insert(c, x0, z0, x1, z1); count += 1
	return c

func addCircle(x: float, z: float, r: float, tag = null) -> Dictionary:
	var c := {"type": "circle", "x": x, "z": z, "r": r, "tag": tag, "id": count}
	insert(c, x - r, z - r, x + r, z + r); count += 1
	return c

## Push a circle (x,z,r) out of all static colliders. Returns {x, z, hit}.
func resolve(x: float, z: float, r: float) -> Dictionary:
	var hit := false
	for iter in 3:
		var seen := {}; var moved := false
		for i in range(floori((x - r) / CELL), floori((x + r) / CELL) + 1):
			for j in range(floori((z - r) / CELL), floori((z + r) / CELL) + 1):
				for c in grid.get(key(i, j), []):
					if seen.has(c.id): continue
					seen[c.id] = true
					if c.type == "box":
						var px := maxf(c.x0, minf(x, c.x1)); var pz := maxf(c.z0, minf(z, c.z1))
						var dx := x - px; var dz := z - pz; var d := sqrt(dx * dx + dz * dz)
						if d < r:
							if d < 1e-6:  # centre inside box: push out the nearest face (first of equals, like the stable JS sort)
								var opts := [[c.x0 - r - x, 0.0], [c.x1 + r - x, 0.0], [0.0, c.z0 - r - z], [0.0, c.z1 + r - z]]
								var best: Array = opts[0]
								for o in opts:
									if absf(o[0] + o[1]) < absf(best[0] + best[1]): best = o
								x += best[0]; z += best[1]
							else:
								x = px + dx / d * r; z = pz + dz / d * r
							hit = true; moved = true
					else:
						var dx: float = x - c.x; var dz: float = z - c.z; var d := sqrt(dx * dx + dz * dz); var m: float = r + c.r
						if d < m and d > 1e-6:
							x = c.x + dx / d * m; z = c.z + dz / d * m; hit = true; moved = true
		if not moved: break
	return {"x": x, "z": z, "hit": hit}

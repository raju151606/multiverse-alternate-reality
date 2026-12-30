# South Park 2000: Godot build (addendum to ../southpark/RULEBOOK.md)

The Godot build is the **same game** as the three.js build in `../southpark`: the same block, the same layout, the same simulation rules, the same look and the same quality bar. It exists so Raju can compare the two engines on real numbers, memory first. Everything in `../southpark/RULEBOOK.md` applies unless this file says otherwise. Read that first.

## G1. What carries over unchanged
- The vision (§1), the 15 layers (§7a), the quality bar and judge scoring (§7), the standard cameras (§8), and the asset rules (CC0/credited, nothing paid).
- Real names from `../southpark/src/sim/names.mjs`.
- Axes, units and heading: metres, Y up, +X toward 2nd St, +Z toward Bryant, origin at the park centre, direction = (sin h, cos h), models face +Z. Godot and three.js share these axes, so numbers copy across unchanged.
- The clock: Fri 14 Jan 2000 16:30, timeScale 30, fixed step 1/60.
- The play rules from the play test: camera follows only forward motion, 3 camera rays plus camera boxes, play area clamped to the far property lines, Q keeps place and clock, controls hint.
- Process: builder → Judge A (look) + Judge B (engineering) → REVISE loop; Judge C plays the whole game at the end. Log decisions in `DECISIONS.md` (this folder).

## G2. Simulation (`sim/`, GDScript)
- A line-by-line port of `../southpark/src/sim/*.mjs`. Plain `RefCounted` classes; no scene nodes, no rendering, no `randf()` and no wall-clock time. The only engine service it may use is a private `PhysicsServer3D` space for the player and camera rays.
- **The RNG must be bit-identical** to `rng.mjs` (mulberry32 and the FNV hash, masked to 32 bits), so **the layout is identical** to the JS build: same lots, furniture, parking slots, curbs, signals and spawn. `test/` holds a parity test against a JSON dump from the JS layout.
- Traffic and pedestrians follow the same rules and constants. Small float differences may make individual cars diverge from the JS run after a while; that is accepted. Same seed in Godot must still give the same run every time.
- Tests: `godot --headless --path . -s res://test/run_tests.gd`, the port of `../southpark/test/sim.test.mjs` (all 20), plus the layout parity test.

## G3. View (`view/`, GDScript, Godot 4.8)
- One script per part, as before: `textures.gd`, `roads.gd`, `buildings.gd`, `cars.gd`, `people.gd`, `finishing.gd`. Each part `extends Node3D` and has `build(ctx)` and optionally `update(state, dt, camera)`. `ctx` holds `quality`, `off`, `layout`, `camera`, `tex` and `root`. `view/main.gd` is the coordinator's.
- Everything stays procedural, as in the JS build: build meshes in code (`SurfaceTool`/`ArrayMesh`, `MultiMeshInstance3D` for repeats). No model files, except people may use a small glTF if that is lighter than code (same ≤ 1 MB rule).
- Materials: `StandardMaterial3D` where it fits; `ShaderMaterial` (Godot shading language) for what the TSL nodes did. Textures come from the Poly Haven sources in `../southpark/assets-src/polyhaven` (CC0, md5-verified), imported by Godot with VRAM compression.
- Lighting and post use Godot's own features where they match the spec: DirectionalLight3D with PSSM shadows, a sky shader or `PhysicalSkyMaterial`, SSAO, SSR, glow, volumetric or height fog, TAA/FXAA, tonemap and colour adjust.
- **Renderers:** desktop runs **Forward+**. The web export must run on **Compatibility** (Godot's only web renderer). Every part must look acceptable in both; features Compatibility lacks (SSR, SSAO, SDFGI, volumetric fog) fall back cleanly. `tools/shots.sh --gl` renders with Compatibility.
- Quality tiers low/medium/high as before. Q reloads the scene and keeps place and clock.

## G4. Budgets
- **Draw calls:** the same caps as §2 (high ≤ 400, low ≤ 200, with the same per-part low shares). Count with `RENDER_TOTAL_DRAW_CALLS_IN_FRAME`.
- **Memory:** measure every part's cost from the JSON that `tools/shots.sh` writes (`video_mem_MB`, `texture_mem_MB`, `buffer_mem_MB`, `engine_static_MB`, `VmRSS`). There is no hard cap yet: this build exists to measure. But no part may be wasteful, for example keeping CPU copies of meshes after upload or using uncompressed textures.
- **Size:** desktop export ≤ 150 MB; the web export's download should stay as small as Godot allows (engine wasm plus a compressed pck).
- **Frame:** GDScript per-frame work in `update()` must not allocate in loops. Use `MultiMesh` buffers and `PackedFloat32Array` writes.

## G5. Tools
- `tools/shots.sh [cams] --t= --q= --off= --seq= --every= --gl --out=/abs/path`: screenshots plus a JSON of stats and memory per camera. The scene must render under the virtual display with software Vulkan (Forward+) or OpenGL (`--gl`).
- `tools/memory.sh`: the memory comparison run for both builds (coordinator).
- Godot 4.8 stable is at `/usr/local/bin/godot`.

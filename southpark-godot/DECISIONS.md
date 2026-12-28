# Decisions (Godot build)

| Date | Layer/Part | Decision | Why | Cost |
|---|---|---|---|---|
| 2026-12-28 | all | Godot 4.8 stable; Forward+ on desktop, Compatibility on web; sim ported to GDScript with a bit-identical RNG and layout parity test | Raju asked for a Godot rebuild to compare memory with the three.js build | — |
| 2026-12-28 | finishing | One sky shader drives the background and the radiance map that lights the scene; desaturated, scaled with the sun, carries the night fill (no hemisphere light) | same look as three.js with 0 extra lights | +1 radiance map (128 high, 64 low) |
| 2026-12-28 | finishing | Sun shadows: 2048 atlas on every tier, 4 splits/160 m high, 2 splits/100 m low | §2 ruling; Godot fits the camera | ~16 MB |
| 2026-12-28 | finishing | Light energy = three.js intensity ÷ π | matches three's Lambert scale | — |
| 2026-12-28 | finishing | Compatibility ambient = 35% sky + 65% a colour from the same sky keys | night was black there with sky ambient alone | — |
| 2026-12-28 | finishing | No god rays or grain | not built into Godot; a custom post pass costs draws and memory | look |
| 2026-12-28 | people (sim) | pedestrians.gd line-by-line port; per-step data in packed arrays; sorts get an index tie-break | GDScript speed (1.5 ms/step for 150 peds vs 0.18 ms in JS); JS sort is stable, sort_custom isn't | — |
| 2026-12-28 | people (view) | Bone animation baked into a 45×216 float texture read in a spatial shader; 3 body LODs + SHADOWS_ONLY proxy + contact blobs; per-instance data in MultiMesh transform columns | same design as three.js; full float32 in both renderers | ~0.35 MB video memory, ~8 draws high |
| 2026-12-28 | roads | One MeshInstance3D per material bucket + MultiMeshes (leaf clusters, twigs, signal lenses); overlays use a view-space depth pull instead of polygon offset; only poles, signals, trees and leaves cast shadows; exports steam_vents, manholes, driveways, curb_conflicts | Godot has no polygon offset; keep shadow calls inside the share | low ≤ 48 calls, high ≤ 74; +4.8–6.4 MB buffers |
| 2026-12-28 | roads | Not ported yet: grass blades, ageing/litter/leaf dressing | time; revisit after judging | look |
| 2026-12-28 | buildings | Window atlas replaced by procedural interiors in one ShaderMaterial (JS staging curves kept); shop interiors as a world-space box-room raycast (flat on low) | no extra texture memory, same day/night behaviour | look of interiors |
| 2026-12-28 | buildings | Sign atlas drawn once in a SubViewport, baked to a compressed texture with mipmaps; one merged ArrayMesh per material × chunk; far ring = boxes + window-grid shader | same atlas on every tier; 91 calls high, 30 low | 1.4 MB atlas, ~13 MB buffers high |
| 2026-12-28 | buildings | Not ported yet: wall decals (soot, rust, stains), gables, true arches | time; revisit after judging | look |
| 2026-12-28 | coordinator | main.gd: --off=<part> skips building a whole part | measure memory per part | — |
| 2026-12-28 | textures | 72 materials with the JS names; procedural canvases baked to PNG by running textures.mjs's own drawing code in headless Chromium; everything VRAM-compressed with mipmaps | same pixels as the web build, compressed (JS kept them uncompressed) | 29.8 MB texture memory high, 19.3 low; 26 MB on disk |
| 2026-12-28 | textures | Recipe features are uniform switches: one shader per template, 11 total (was 31) | each compiled shader costs ~15 MB on the software driver | a few unused branches per pixel |
| 2026-12-28 | textures | Compatibility: tint shaders convert sRGB↔linear themselves | the web renderer hands shaders sRGB values | a few ops per pixel, web only |
| 2026-12-28 | textures | Puddle/water mirrors its own dim tone | Godot has no SSR on transparent surfaces | not view-accurate |
| 2026-12-28 | cars sim | traffic.gd line-by-line port, same rng call order; 333 parked cars and a 20 s run match JS to 1e-6 (test/traffic_2000.json); exact pre-filters for speed | parity for the comparison; GDScript was 4.5 ms | step 1.4–1.9 ms (JS ~1 ms) |
| 2026-12-28 | cars view | own paint/glass/plastic/plate shaders fed from tex.mat; MultiMesh buffers written in place with CPU frustum cull; rounded boxes become plain boxes | same look, no per-frame allocation | high 30–34 draws, ~3.5 MB |
| 2026-12-28 | tests | run_tests.gd keeps hook objects alive | bound tests failed with a null instance | — |
| 2026-12-28 | sim (cost) | Full GDScript sim step is 3.2 ms avg / 3.7 ms p95 (traffic 1.6 + peds 1.5) against ~1.2 ms in JS: about 19% of a 60 Hz frame | recorded openly (Judge B); GDScript is slower than V8 for this kind of loop | CPU time |
| 2026-12-28 | memory tool | Headline "ours" = engine static + video memory; empty-scene baselines per renderer; quality manager off (--off=qm); pipeline counts logged; audio Dummy | a like-for-like comparison: on software drivers ~15–19 MB per compiled pipeline is the driver's, not the game's | — |
| 2026-12-28 | export | Web ships desktop texture formats only; export/.gdignore so exports are never imported | index.pck was 69 MB with S3TC + ETC2 | phones on web get uncompressed fallback |
| 2026-12-28 | roads | Grass: one mesh, one triangle per blade, wrapped around the camera in the shader (48k high, 27k medium, none on low), hidden off the lawn, no shadows; blades calibrated darker for Godot's sun | same method as roads.mjs, one draw | +~5 MB buffers on high |
| 2026-12-28 | roads | Ageing, litter and leaf dressing ported; litter, crosswalk bars and wires share existing draws | stay inside 48/74 calls | — |
| 2026-12-28 | buildings | Vertex colours stored ÷4 and read ×4 by every buildings material (library shaders cloned with COLOR×4) | Godot keeps COLOR at 8 bits, so tints up to 3.4 were clamped (flat walls, black roofs) | a few extra pipelines |
| 2026-12-28 | buildings | Windows use the library windowLit atlas with the JS staging; roofs and far ring ported in full; far ring dissolves 430–560 m | exact JS look; no slab above the fog | +14k tris high |
| 2026-12-28 | buildings | Sign atlas baked by view/bake_sign_atlas.gd to a committed PNG, VRAM-compressed with mipmaps | exports can't compress at run time (Judge B) | 1.4 MB (was ~11 MB uncompressed in exports) |
| 2026-12-28 | finishing | Lamp OmniLight3D energy 1.0 (range 28, inverse square), calibrated to three.js luma; lamp-head glow ramps 0.15→6 | ÷π gave a 5× blow-out | — |
| 2026-12-28 | finishing | Fog colour = horizon colour from the clock; sky-colour fog off; Compatibility sky does exposure/ACES/sRGB itself; ambient colours converted to sRGB | aerial slab, navy/black sky and 10× dark ambient on Compatibility | — |
| 2026-12-28 | finishing | Soft sun shadows off; at 16:30 (sun 6.9°) the park and sp_street sit in building shadow, as in three.js | Judge A item 1 checked: same as the three.js reference | — |
| 2026-12-28 | finishing | Quality manager only lowers the render scale (0.9/0.8/0.7) | toggling effects compiled new pipelines (+420 MB on Compatibility) | less headroom on slow GPUs |
| 2026-12-28 | cars view | Compatibility: car shaders decode/encode sRGB; paint folds the missing clear coat into a Fresnel reflectance term | dark paint was black on Compatibility at night (luma 2 vs 19) | approximation, Compatibility only |
| 2026-12-28 | buildings | Shop interiors: open-by-day emission 0.12 (JS 0.02); Compatibility 0.6 day / 0.35 closed night light; glass specular 0.3; glass UV height from shop floor as JS | Compatibility lights shaded facades far more weakly, so shop glass went black | look departs from JS |
| 2026-12-28 | finishing | Compatibility ambient includes the warm horizon and fades at −11° | dusk was too dark by 17:20 on the web build (Judge C) | — |
| 2026-12-28 | memory tool | Headline = 'ours' minus the same renderer's empty-scene 'ours'; three.js ours = JS heap + renderer.info textures + geometry; Godot web ours = wasm heap + video counter; GL pipelines shown n/a (GL reports 0) | like for like (Judge B r2) | — |
| 2026-12-28 | memory tool | The WebGL backend has a constant ~4 MB of buffer overhead (web empty scene 10.2 MB vs desktop 6.1 MB); per-part buffers are identical on web and desktop | read web vs desktop buffer figures correctly | — |
| 2026-12-28 | finishing | Depth fog thins with camera height (8→120 m): start +250 m, end 1100 m, max 0.75 | aerial washed to cream; matches three.js height keying (cap 0.72) | — |
| 2026-12-28 | roads | Far ground runs to ±2600 m (past the 2000 m far plane), same draw; streets still end at 600 m | no ground edge whatever the fog density | — |
| 2026-12-28 | buildings | Shop interiors use the 3D room on low too; closed shops' albedo ×0.12 at night; far-ring roof noise in 3 octaves | the low flat card read as a huge poster (Judge A); smeared aerial roofs | a few shader ops on low shop glass |
| 2026-12-28 | buildings | Far-ring fade: per-frame interleaved-gradient dither on Forward+ medium/high (TAA); transparent variant with depth pre-pass on Compatibility and low | the 4×4 dither showed as dots without TAA; a fog-colour fade didn't match the rendered fog | +2 calls on low |

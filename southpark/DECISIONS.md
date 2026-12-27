# Decision log: South Park, January 2000

Each accepted layer change gets one line: date, layer, what changed, why, and the measured numbers before → after (draw calls, triangles, ms on the shots machine). Failed tries are logged too.

| Date | Layer | Change | Why | Before → after |
|---|---|---|---|---|
| 2026-12-25 | infra | three r188 WebGPURenderer, Rapier wasm as an asset | research stack; base64 wasm was 4 MB | main.js 5.4 MB → 1.4 MB (359 KB gz) |
| 2026-12-25 | infra | bare `three` resolved to the WebGPU build | add-ons pulled in a second copy of three | +161 KB avoided |
| 2026-12-25 | 2 Real materials | 14 Poly Haven CC0 sets → KTX2 | real photo PBR replaces flat colours | download 4.48 MB (high), GPU ≈ 50 MB |
| 2026-12-25 | 1 Shape | painted curbs as a vertex tint on the one curb mesh; more payphone parts | fewer draws, same look | painted-curb draws 3 → 0 |
| 2026-12-25 | 2 Materials | bark tubes with continuous metre UVs; fresh and old road patches, trenches, lane oil lines | bark stretched; patches didn't read | stretched bark → none; patch materials 1 → 2 |
| 2026-12-25 | 5 AO | contact-AO mesh under furniture, benches, poles and trees; darker road edges at curbs | furniture floated without contact shadow | +1 draw, +0.8k tris |
| 2026-12-25 | 7 Wet | irregular wetAsphalt at drains, ramps and sags; runoff flows into drains; South Park drains | wetAsphalt unused, flow arbitrary | wetAsphalt 0 → 2 meshes (~1.9k tris) |
| 2026-12-25 | 8 Trees/grass | branching trees with clusters at branch ends; grass colour and lighting fixed | blobby canopies, blue-green grass | leaves 20k → 37k tris; bark 11.5k → 21k; grass 48k → 60k blades (1 draw) |
| 2026-12-25 | budget | merged tiny chunk pieces, fixed the wire shadow bug, trimmed shadow casters, cheaper low tier | roads were over 90 calls; low ≈ high | calls 94 → 86 (high), 93 → 75 (low); tris 200k → 243k (high), 153k → 143k (low) |
| 2026-12-25 | 10 Small movers | steamVents = 2 fixed manholes | particles need fixed visible spots | random ≤4 → 2 fixed |
| 2026-12-25 | 2 Materials | asphalt albedo lifted (#4f4d4b), aggregate grain, texture bombing; wetness ≤12% colour | judge A: asphalt black, std-dev 2.6 | neutral luma 72 → 88, std 0.7 → 2.6; in-game shade 12.6 → 19.1 |
| 2026-12-25 | 7 Wet | puddle dark base, noise soft edge, Fresnel opacity, envMapIntensity 0.45 | puddles read as bright slabs | — |
| 2026-12-25 | 8 Trees | CC0 bark_platanus scan with soft world mottle; dithered foliage alpha, back-light translucency, foliageBare for January | cartoon bark, aliased blotchy leaves | download 4.48 → 4.76 MB |
| 2026-12-25 | 2 Materials | sidewalk per-slab variation, 7% replaced slabs, gum, stains, cracks, joint grime | sterile cool sidewalk | neutral #979789 → #a7a59b, std 3.2 → 10.2 |
| 2026-12-25 | 8 Grass | lawn albedo lifted, dry and dirt patches, grassColor uniforms | too dark and saturated | lit luma 54 → 84 |
| 2026-12-25 | 3 Sky light | interim scene.environment = tex.envMap, hemisphere 0.9 → 0.25 (placeholder finishing) | no IBL meant shaded ground stayed dark | shaded asphalt luma 19 → 35, lawn 30 → 54 |
| 2026-12-26 | 7 Wet | tyre polish darker (×0.93) and only slightly glossier; puddle ≈ damp asphalt ×0.85, envMap 0.9, Fresnel opacity 0.6→0.97 | tracks read as pale glare; puddles read as oil holes | Brannan asphalt std 13.9 → 7.5 |
| 2026-12-26 | 7 Wet | gutter water film 25–40 cm, widening to ~85 cm at drains; drains moved into the gutter | gutter water not visible; drains were on the sidewalk (sign bug) | +4k tris, draws unchanged |
| 2026-12-26 | 8 Trees | bare January planes from foliageBare twig cards + seed balls; 12 of 30 park trees evergreen ficus; warm grey-brown fill, no navy | pom-poms on sticks | tree tris 70k → 55k |
| 2026-12-26 | 8 Grass | blades only near the camera, tinted to the lawn beneath, fading into it by 15 m (9 m low); baked coverage mask, one fetch per blade | stubble on a dark carpet; per-blade loop over 30+ shapes | 48k high / 14k low blades |
| 2026-12-26 | 8 Park | one swept clipped hedge per park end | row of faceted balls | 4.8k → 3.5k tris |
| 2026-12-26 | 1 Roads | irregular chipped patches of mixed age, sealed trench strips, tracks stop at crosswalks, stub seam closed | hard rectangles, seam across the road | ~40k → 31k tris |
| 2026-12-26 | Budget | only poles, signal heads and trees cast; low tier merges paints and chunks | shadow share 55%; low barely cheaper | casters 20% high / 11% low; low 75 → 50 calls |
| 2026-12-26 | Layout | driveways and painted curbs in layout.curbs; parking keeps them clear; MARKINGS shared | 50 parked cars over driveways and red/yellow curbs | conflicts 50 → 0 |
| 2026-12-26 | Phase 1 | **textures PASS, roads PASS** (Judge A look round 3, Judge B engineering round 3) | — | high 87 calls / 236k, low 50 / 153k; first load ≈ 6.9 MB |
| 2026-12-26 | 8 Grass | no grass blades on low; the lawn texture carries the park | sparse blades read as green spikes (dense-ring variant tried, still spiky) | low 50 → 49 calls, 153k → 139k tris |
| 2026-12-26 | Code | roads.dispose() leaves library-cached track materials alone | rebuild would reuse a disposed material | — |
| 2026-12-26 | 1/2/6/14 Buildings | corner lots get a second facade; exposed sides get one deliberate treatment (light court, party wall with ghost sign, clerestory); neighbouring lofts forced to differ; parallax shop interiors from the library's shop image; glass fades to reflection at grazing angles | blank corner walls, random side windows, repeated lofts, opaque shop glass | — |
| 2026-12-26 | Budget | buildings fold near-identical materials on low with vertex-colour rescale; L-shaped context chunks; signs/ghost signs/awnings one mesh each | low whole frame had no headroom | low 104 → 26 calls; high 132 → 88 |
| 2026-12-26 | Phase 2 | **buildings PASS** (Judge A look round 2, Judge B engineering round 2) | — | whole frame low 81–93 main calls, high 182–202 |
| 2026-12-26 | 6/13/14 Cars | see-through Fresnel glass over one interior shell per kind; closed underside; deep-red unlit tails with reverse lenses; 16-plate atlas; per-car paint age | cars read as toys; tyre slivers; parked cars looked braked; one plate on every car | +~60k tris high, 0 extra draws |
| 2026-12-26 | Cars LOD | far loft: hard edge under the sill, level side normals, crisp profile stations | low far cars had near-black sides | low ≤ 18 calls |
| 2026-12-26 | Phase 2 | **cars PASS** (Judge A look round 3, Judge B engineering round 2) | — | whole frame low 81–94 main calls; main.js 509 KB gz |
| 2026-12-26 | Open notes | cars: white slivers at far wheel arches on low, far pickup cab all dark glass; buildings polish 326df1e not yet re-judged; roads: puddle under a parked car reflects sky | for the next round | — |
| 2026-12-26 | Buildings polish | box-room shop interiors, varied context windows, clean window steel, tier-independent signs, stone piers — **PASS** (Judge A polish check) | judge notes A–E | high 88 / low 26 calls unchanged |
| 2026-12-26 | 13 Life | coded rigged humans (15 bones, baked animation texture, 5 clips), contact shadows, per-garment cloth; 150 pedestrians on a signal-aware waypoint graph (not Recast: sync start, ~300 KB, determinism) | capsule player, no crowd | +4 draws; ≤105k tris high; ped step ~0.13–0.23 ms |
| 2026-12-26 | 13 Life | ped–car deadlock fix: peds slide round stopped cars, turn back after 4 s stuck; 600 s no-gridlock test | seed 2000 gridlocked all 32 cars | 32/32 → 19/32 stopped at 600 s |
| 2026-12-26 | 3/4/9/12 | analytic sky + baked env map, SF sun position, snapped camera-following shadow box, sky-coloured height fog keyed to the world edge | placeholder fixed sun and flat fog | low whole frame 99–118 → 118–135 draws |
| 2026-12-26 | 5/6/11/15 | RenderPipeline: AO, SSR (high), bloom, god rays (high), TRAA/SMAA, grade, grain | spec | post ≈34% of frame (software); main.js 526 → 579 KB gz |
| 2026-12-26 | Open notes | finishing: not yet judged; WebGPU unverified in a real browser; night building walls read too bright (exposure 2.4); main.js 579 of 600 KB gz; people round 2 + deadlock fix not yet re-judged, per-step allocation left; textures: overlay roughness 0, wet spots saturate above 0.45; shots.mjs --off= wanted | for the 1 AM IST session | — |
| 2026-12-27 | Cars LOD | far underside, wells, wheels and bumpers in matte plastic, glossy dark only for glass; far pickup roof edges and pillars stay paint | white slivers at far arches (sky mirrored in glossy dark), dome cab | low max 21 calls |
| 2026-12-27 | 13/14 | people r3–r4: doors at layout lot.entry (shared with buildings), staged bus stop, bench sitters at spawn, per-pixel faces on all LODs, garment bands and folds, clear spawn and player space, lane and speed spread | conga line at spawn, flat clothes, oval heads, empty benches | Judge A PASS r4 (all §7 scores 4) |
| 2026-12-27 | 9 | coordinator ruling: the sun stays real (6.9° WSW at 16:30, so most sidewalks are in building shade); people's cast shadows are judged at 14:00, the 16:30 look must work with warm bounce light in shade | judges asked for visible shadows at 16:30 | — |
| 2026-12-27 | 13 Life | people PASS on both judges (Judge B r3–r4: 0 ped–car overlaps on 5 seeds × 600 s, longest car stop 36 s, deterministic, 4 draws) | — | people low tris 22.6–33.2k; main.js 588 of 600 KB gz |
| 2026-12-27 | 3/12 | env bake 128×64, 8 rows/frame into a back buffer, skipped in fast-time; IBL desaturated, warm bounce; env and reflection strength fall with the sun | bake hitch, blue shade, day reflections at night | full bake 5–10 ms → ~1 ms slices; shaded asphalt (27,33,48) → (36,36,41) |
| 2026-12-27 | 4/budget | 2048 shadow map on every tier; FXAA on low | GPU and JS caps | textures + targets 229 → 181 MB high (targets ≈70 MB), low 83 MB; main.js 581 → 548 KB gz |
| 2026-12-27 | 5/11 | overlays no longer write zeros into the post's normal target | AO wedge under steam, black blob at lamp pools | artefacts gone |
| 2026-12-27 | 12 | night exposure 2.4 → 1.7, sodium-tinted tight bloom, varied soft lamp pools, stars from 18:00, quality manager | judge A L5–L7, §2 ruling | finishing low share ~15 |
| 2026-12-27 | 6/12 | materials cloned before finishing ran (car paint/glass, gutter film) re-pointed at the clock-driven sky map before the first frame; their reflections fall to 4% by −9°; traa/fxaa wrapper targets disposed on rebuild; steam and dust write ground normal and zero motion; shop interiors follow per-shop hours | night cars and glass reflected the day sky; one target leaked per quality-manager step | white car at 19:30 luma 139 → 13; targets 24 → 22 → 21 across QM steps |
| 2026-12-27 | 11/12 | night: reflection floor 9%, cool hemisphere night fill 0.27, 5 real lamp lights 85 cd / 28 m always visible (no dusk recompile); frame dt clamped ≥ 0 in main.mjs and finishing (negative first dt kept the lamp lights at the origin for ~2 s) | judge A: night crushed, cab unlit | 19:30 high cab luma 7 → 64, low parked body 3 → 13 |
| 2026-12-27 | 12 | finishing PASS (Judge B r2 engineering; Judge A r4 looks); low-tier night fill 0.32 (high 0.27) | low parked cars 11–15 luma | — |

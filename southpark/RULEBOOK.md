# South Park, San Francisco — January 2000
## Shared rulebook for every builder and judge

This is the contract for this scene. It follows the Multiverse-wide rules in [`../RULEBOOK.md`](../RULEBOOK.md), especially **Rule 1, the layer method**, of which §7a below is the worked example. If code and this file disagree, this file wins until the coordinator changes it. Builders may propose changes; only the coordinator edits this file.

---

## 1. The vision (what a judge checks against)

One real-feeling city block you can walk around in a browser. It is **South Park, San Francisco, on a weekday in mid-January 2000**, at the top of the dot-com boom. The late-afternoon light is low and gold, with a little fog coming in off the bay. Old brick warehouses and wooden Victorian flats ring a small oval park. New startups have moved into the old lofts, so you see hand-painted signs and vinyl banners. Some windows show the blue glow of CRT monitors. People in fleece vests and khakis share the sidewalks with older residents, couriers and delivery drivers. The cars are late-80s and 90s sedans, pickups, a courier van and a yellow cab, and the curbs are full.

**The look we are aiming for is "GTA 6 at golden hour", made light.** That means:
- **Light does the work.** A low, warm sun, long soft shadows, a cool sky fill, gentle bloom on hot spots, and atmospheric haze that turns distance blue-grey. A filmic tone map (ACES), slightly lifted blacks, a warm-highlights and teal-shadows grade, and a vignette.
- **Believable scale and density.** Real proportions (see §3), curbs, gutters, manholes, cracks, parked cars nose to tail, street furniture, wires overhead, and trees in the park.
- **Materials that read.** Brick looks like brick, asphalt shows tyre-polish streaks and patching, glass reflects the sky, and painted wood has trim. Hero surfaces use real CC0 photo textures (Poly Haven, KTX2); atlases, decals and markings are procedural.
- **Life.** Cars drive and stop at signals, people walk, sit and wait at crossings, and the clock moves.
- It is **not** cartoon low-poly. Shapes can be simple, but edges get bevels, trim, cornices or sills, so silhouettes are never plain boxes.

**How we get there (from the research doc "Browser 3D games and demos to aim for", Tech toolkit):** Three.js on **WebGPU** with automatic WebGL2 fallback. **TSL** node shaders and a TSL post stack (GTAO ambient occlusion, bloom, screen-space reflections on wet or glossy surfaces where affordable, TRAA or SMAA anti-aliasing, a colour grade, and god rays when the sun is behind buildings). **Real CC0 PBR textures** (Poly Haven), GPU-compressed as **KTX2**. Models as **GLB with meshopt** compression, either built by rules in code or authored in Blender (the `bpy` module) and baked with **ambient occlusion painted in ahead of time**. **One copy drawn many times** (instancing) for every repeated thing. **LOD and culling**: chunked statics, simpler far away, nothing drawn off-camera. **A quality manager** that watches frame time and quietly lowers resolution, shadows and effects. **A real grass system** in the park (instanced blades with wind, Bruno Simon / False Earth style; we do not buy Grassworks). **Rapier** physics with simple invisible shapes. **Recast** navigation for crowds. **Rigged human characters** with baked-animation crowds (full skeletons only near the player). **Simulation kept separate** from drawing.

**Real names:** early versions use the real names of companies, startups, shops and people that were here in January 2000 (Multiverse rulebook, Rule 5). All of them come from `src/sim/names.mjs` (coordinator-owned), looked up by key, so they can be renamed later in one place.

**Not allowed:** copied game assets or a recreation of any specific game's look or HUD; runtime requests to any server other than the game's own folder; assets whose licence is not CC0, public domain, or our own (every third-party asset is listed in `public/assets/CREDITS.md`); paid assets without the user's yes (Grassworks is $100: not bought).

## 2. Weight budget (hard limits a judge enforces)

"As light as possible but as good as GTA 6 goes." For reference, the research shows Bricelab's first load at 3 MB and Shopify's game under 20 MB.

| Item | Limit |
|---|---|
| JS bundle (`main.js`) | ≤ 600 KB gzipped (currently three r188 WebGPU + sim ≈ 360 KB) |
| Physics wasm (Rapier, loaded as an asset) | ≈ 1.2 MB gzipped (accepted cost) |
| **First playable load, everything transferred** | **≤ 8 MB** (code + wasm + KTX2 textures + GLB models for the block) |
| Whole build folder | ≤ 20 MB |
| Draw calls in any view | ≤ 400 (high), ≤ 200 (low) |
| Triangles in view | ≤ 1.5 M (high), ≤ 500 k (low) |
| Textures | KTX2 (Basis: UASTC for normals, ETC1S for colour); 1k by default, 2k only for asphalt, sidewalk and brick; GPU memory ≤ 160 MB |
| Load to first frame | < 4 s on a laptop on a fast connection |
| Frame rate | 60 fps on a 2020 integrated GPU at 1080p on "high". Quality tiers `low`, `medium`, `high` are chosen automatically by the quality manager and can be overridden with Q |

**How budgets are counted (coordinator ruling):** a part's draw-call and triangle limits count the **main pass** (the sum of its visible meshes). The shadow pass is counted separately: **shadow-casting triangles must stay at or under 40% of the part's main-pass triangles**, and only things whose shadow reads may cast (poles, signal heads, trees, buildings, cars, people), never small props, grass, wires or decals.

**Draw-call shares on low (coordinator ruling):** the low whole-frame cap of 200 main-pass calls is split so every part fits with headroom: roads ≤ 55, buildings ≤ 50, cars ≤ 30, people ≤ 25, finishing (sky, post, particles, HUD) ≤ 20, total ≤ 180. On high the shares may double, but the whole frame must stay ≤ 400. A part over its share on low is REVISE.

**First-load split (coordinator ruling):** code, wasm, transcoder and textures already take about 6.9 MB of the 8 MB. Buildings and cars stay procedural (no model files). The remaining ~1.1 MB goes to people: rigged body meshes and animation clips, meshopt-compressed GLB, at most 1 MB in all. Anything else (extra outfits, far-LOD crowds, night-only assets) loads after the first frame and does not count toward first load.

**GPU memory (coordinator ruling):** the 160 MB cap is for textures and geometry. Render targets (post passes, shadow map) have their own cap of 160 MB at 1080p on high and 80 MB on low. main.mjs never renders more than 1920×1080 worth of pixels (the pixel ratio is lowered on big or high-DPI screens). Use a 2048 shadow map on every tier unless a judge sees a real gain from 4096.

**Quality manager (coordinator ruling):** finishing owns a simple frame-time watcher: when the average frame time stays over 20 ms for 3 s, it lowers the render scale in steps down to 0.7, and only then turns off the most expensive pass (SSR, then god rays). It never raises the tier by itself, and Q still overrides it.

**Shader-only materials (coordinator ruling):** a part may own TSL materials that use no texture (for example grass blades or contact-shadow discs), provided they are declared at the top of its file. Anything textured comes from `tex.mat`. A data texture the part bakes in code from layout data (for example a grass coverage mask) counts as shader-only; photo or painted textures do not.

How to stay light: **instance everything repeated** with `InstancedMesh`, or **merge static geometry per material per chunk** (`BufferGeometryUtils.mergeGeometries`). Share materials through the texture library, and never build one material per building. Use one shadow-casting sun with shadows limited to the play area. Static AO is baked, not computed per frame, wherever possible. Pool cars and people.

## 3. Units, axes and sizes

- **1 unit = 1 metre.** Y is up. Ground (road surface) is **y = 0**. Curb tops and sidewalks are at **y = 0.15**, and the park lawn is at y = 0.2.
- **Origin = centre of the South Park oval.**
- **+X = toward 2nd Street** (we call it "east" in-game); −X = toward 3rd Street ("west").
- **+Z = toward Bryant Street** ("south"); −Z = toward Brannan Street ("north").
- The sun in January at 16:30 sits low in the south-west: azimuth ≈ 235°, elevation ≈ 12°. In world terms the light comes from (−X, +Z) and is low. The lighting module owns the exact numbers.

**Reference sizes (use these):**

| Thing | Size |
|---|---|
| Person | 1.55–1.90 m tall, shoulders ~0.45 m; walk 1.3–1.5 m/s, run 4.5 m/s |
| Door | 1.0 × 2.2 m (storefront 1.8 × 2.6 m, garage or loading door 3.6 × 3.6 m) |
| Storey: brick warehouse / loft | 4.2 m ground floor, 3.8 m upper |
| Storey: Victorian flat | 3.3 m, raised 1.2 m above the sidewalk on a stoop |
| Window: Victorian | 0.9 × 1.9 m, usually in a 3-sided bay |
| Window: warehouse | 1.4 × 2.4 m, steel multi-pane or arched brick head |
| Sedan | 4.7 × 1.8 × 1.4 m; compact 4.2 × 1.7 × 1.4; pickup 5.2 × 1.9 × 1.8; van 5.0 × 2.0 × 2.1; cab = sedan |
| Traffic lane | 3.3 m (South Park St lanes 3.0 m) |
| Parking lane | 2.4 m (South Park St 2.0 m) |
| Curb | 0.15 m high, 0.3 m wide; gutter 0.4 m darker strip |
| Street light (cobra head) | pole 8.5 m, arm 2 m, every ~30 m on outer streets |
| Park lamp (post-top) | 4 m |
| Tree (park) | 6–12 m tall: London plane and ficus mix |
| Parking meter | 1.3 m, single head, every 6 m along metered curbs |
| Traffic signal | pole 4 m with mast arm on outer streets, 3-lamp heads |

## 4. The map (where each part goes)

All numbers are defined in code in `src/sim/layout.mjs`, which is the single source of truth. Do not hard-code map numbers anywhere else; import them from the layout.

```
                    BRANNAN ST  (two-way, z = -84)
   +-------------------------------------------------------------+
   |  Brannan-facing lots                                        |
 3 |  ---------------------------------------------------------  | 2
 R |  wedge  |  north South-Park-facing lots          | wedge    | N
 D | ====\ (( =========== SOUTH PARK STREET ========= )) /===== | D
   | stub   (   (    PARK: lawn, paths, trees    )    )  stub   |
 S | ====/ (( =================================== )) \=====    | S
 T |  wedge  |  south South-Park-facing lots          | wedge    | T
   |  ---------------------------------------------------------  |
(1-way |  Bryant-facing lots                                   | (two-way)
 -Z)   +-------------------------------------------------------------+
                    BRYANT ST  (one-way toward -X, z = +84)
```

- **Outer streets:** centrelines at 2nd St x = +125, 3rd St x = −125, Brannan z = −84 and Bryant z = +84. Each is **18 m curb to curb** (4 × 3.3 m lanes plus 2 × 2.4 m parking), with **3.6 m sidewalks**. The property line sits 12.6 m from the centreline. 3rd St is one-way toward −Z, Bryant is one-way toward −X, and 2nd and Brannan are two-way (two lanes each way).
- **Signalled intersections** at all four corners, with ladder crosswalks.
- **South Park Street** is a stadium-shaped loop (two straights plus two half-circle caps) around the park. Its straights run x ∈ [−58, 58]. The park lawn has a half-width of 15. Moving outward: a 2.5 m park-side sidewalk, a 10 m road (2 × 3.0 lanes, two-way, plus 2 × 2.0 parking), a 3 m outer sidewalk, then the property line at a half-width of 30.5.
- **Stubs:** South Park St leaves each cap along z = 0 and joins 2nd and 3rd Streets, with a 10 m road and 3 m sidewalks, and a stop sign where it meets the outer street.
- **Lots** form a ring between the South Park property line and the block's property line. Lots are listed in `layout.lots` with a footprint rectangle, the direction the front faces, the street they face, an archetype and a seed.
- **Context frontage** is one row of lots across each outer street, facing in, flagged `context: true`. Render it with less detail (no interiors and coarser windows), but it must still look right from the play area.
- **Beyond the context frontage** is a distant skyline silhouette (the downtown towers to the north, and the bridge approach and bay to the east), plus fog. Its geometry is cheap and owned by finishing.

## 5. Code layout (who owns what)

```
southpark/
  RULEBOOK.md            coordinator
  build.mjs              coordinator: esbuild → dist/ (index.html, main.js, assets/)
  shell.html             coordinator (HUD markup: finishing may edit)
  tools/shots.mjs        coordinator: headless screenshots + perf stats for judges
  tools/serve.mjs        coordinator: static server for dist/
  tools/fetch-*.mjs      asset fetchers (download into assets-src/, gitignored)
  tools/pack-*.mjs       asset packers (KTX2 / GLB+meshopt into public/assets/, committed)
  public/assets/         shipped assets: tex/*.ktx2, models/*.glb, basis/ transcoder, CREDITS.md
  src/sim/               THE WORLD SIMULATION: plain JS, no three.js, no DOM
    rng.mjs              coordinator: seeded RNG
    layout.mjs           coordinator: map data (roads, lots, park, lanes, signals)
    world.mjs            coordinator: createWorld(seed) (async: Rapier init), step(dt, input), clock, signals, player controller
    collide.mjs          coordinator: 2D collider grid mirror for cheap sim queries
    traffic.mjs          CARS builder: vehicles, lanes, parked cars list
    pedestrians.mjs      PEOPLE builder: walkers on a Recast navmesh, crossings, idlers
  src/view/              THE VISUALS: reads sim state, never writes it
    main.mjs             coordinator: WebGPURenderer, loop, camera, input → sim
    textures.mjs         TEXTURES builder: PBR (KTX2) + procedural atlases → material library
    roads.mjs            ROADS builder: streets, sidewalks, curbs, markings, park ground, grass, trees, street furniture
    buildings.mjs        BUILDINGS builder: all lot buildings and context frontage
    cars.mjs             CARS builder: vehicle meshes (instanced), driven by sim traffic
    people.mjs           PEOPLE builder: characters (rigged, baked-animation crowd) and the player avatar
    finishing.mjs        FINISHING builder: sun, sky, fog, skyline, TSL post stack, quality manager, HUD
  test/sim.test.mjs      sim tests (node --test)
```

**The hard rule: separate the simulation from the visuals.**
- `src/sim/**` must not import three.js, touch `window` or `document`, or read the wall-clock time. It is deterministic: the same seed and the same inputs give the same state. It runs headless in node (`npm test`).
- `src/view/**` reads `world.state` every frame and draws it. It never changes the sim state. Visual-only randomness (window glow, litter) uses its own seeded RNG and never the sim's.
- Communication runs one way: input → `world.step(dt, input)` → `world.state` → view `update(state, dt)`.

**The view-module contract.** Every view module exports:
```js
export async function build(ctx) → { group?: THREE.Object3D, update?(state, dt, ctx), dispose?() }   // may be async (asset loading)
// ctx = { THREE, scene, renderer, camera, layout, tex, quality, rng(seed) , addCollider? }
```
`THREE` is the `three/webgpu` namespace. `tex` is the object returned by `await textures.mjs → createTextureLibrary(THREE, renderer, quality)`. Builders get materials from `tex.mat.<name>` and do not make their own textures. If a material is missing, the texture builder adds it.

**The `world.state` shape** (builders may add fields in their own section):
```js
state = {
  time: { day: 14, month: 1, year: 2000, minutes: 990 /* 16:30 */, weekday: 'Fri' },
  player: { x, z, y, heading, speed, moving, running },
  cars:   [{ id, x, z, heading, speed, kind, color, braking, signalLeft, signalRight }],  // traffic.mjs
  parked: [{ id, x, z, heading, kind, color }],                                        // traffic.mjs (static after init)
  signals:[{ id, x, z, phase: 'ns-green'|'ns-yellow'|'ew-green'|'ew-yellow'|'all-red' }],
  peds:   [{ id, x, z, heading, speed, look, pose: 'walk'|'stand'|'sit'|'wait' }],        // pedestrians.mjs
}
```

## 6. Style sheet

- **Palette** (base colours before lighting). Brick: oxblood `#7a3b2e`, common red `#8e4a36`, painted cream brick `#d8cbb0`. Victorian paint: sage `#8f9e83`, dusty blue `#7d8fa3`, butter `#d9c48a`, rose `#b98179`, white trim `#ece6d8`. Asphalt: `#3a3a3c` for new, `#4a4846` for worn. Concrete sidewalk: `#a9a49a`. Lawn: `#5d7a3a`, dry patches `#8a8a52`. Park paths: decomposed granite `#b8a27c`. Signage paint is muted and sun-faded, never neon, except for one or two lit signs at dusk.
- **Every building gets a base, a body and a top.** That means a plinth or storefront base, a body with a window rhythm, and a cornice or parapet with coping. Windows are recessed 0.15–0.25 m with sills. Fire escapes on lofts. Roofs carry HVAC boxes, water heaters and some tar-paper texture.
- **Ground is never one flat colour.** It has patches, stains, tyre polish, crack lines, manholes and storm drains.
- **Text and signs:** names come from `src/sim/names.mjs` (real names from January 2000 in early versions; made-up stand-ins where we don't know the real tenant), for example startups, the café, a liquor-and-deli corner store, a print shop and an auto body shop. Draw them on canvas inside `textures.mjs`, or in a per-module sign atlas made with a `tex.makeSignAtlas` helper.
- **Night and dusk:** windows glow warm (residential) or cool blue (offices with CRTs). Street lights are sodium orange (`#ffb15a`), and sim time drives the dusk transition.

## 7. Quality bar (each judge scores 1–5 per item; a part passes only if every item is ≥ 4 and there are no rule breaks)

1. **Fidelity to the vision:** it reads as SoMa in 2000 and not as a generic city.
2. **Scale and placement:** it matches §3 and §4, nothing floats or clips, and everything sits on the right y-plane.
3. **Material and detail:** no flat untextured surfaces in view, and silhouettes are broken up.
4. **Lighting response:** it looks good in the golden-hour light, shadows read, and nothing is blown out or crushed.
5. **Performance:** it fits the §2 budget, and its share of draw calls is reasonable.
6. **Code contract:** it keeps the sim/view separation, uses the layout and tex libraries, and has no magic map numbers.

Judges review using `npm run shots` (screenshots of the standard viewpoints plus a stats JSON) and by reading the code. Every verdict is either `PASS` or `REVISE` with a numbered list of concrete fixes.


### 7a. Minimum visual bar: our quality layers (judges reject anything that looks like the flat low-poly baseline)

**The method** is Rule 1 of the Multiverse rulebook ([`../RULEBOOK.md`](../RULEBOOK.md)): list what the scene contains, turn it into its own layers, start from a rough draft, add the layers one at a time, and have judges tick each one. This is the first worked example. The video's ten layers were what a floating island needed. **Ours come from what this block actually contains:** streets, brick and wooden buildings, glass, signs, cars, people, a park, January weather, and a clock that runs from golden hour into night. **The grey-box screenshots from the skeleton are the baseline, and none of it may survive.**

| # | Layer | What it means in South Park, January 2000 | Owner |
|---|---|---|---|
| 1 | **Shape and depth** | True scale, with silhouettes broken up: recessed windows with sills, cornices, bay windows, stoops, fire escapes, parapets, rooftop clutter, a real curb profile, and car bodies with shape rather than boxes | buildings, roads, cars |
| 2 | **Real materials** | Photo-based PBR (Poly Haven) that never stretches (world-space or triplanar mapping): brick with mortar relief, painted wood siding, worn asphalt, concrete slabs. Ageing on top: soot streaks, water stains, rust, sun-faded paint, gum spots, oil stains | textures, + every builder |
| 3 | **Sky light and colour** | The golden-hour sky lights everything (image-based lighting), with filmic tone mapping and a warm-highlight, cool-shadow grade | finishing, textures |
| 4 | **Sun and shadows** | A low January sun, long shadows across the street, sharp at contact and softer with distance, covering the whole play area | finishing |
| 5 | **Ambient occlusion** | Darker where things crowd: corners, window reveals, under cars, along curbs. Baked into geometry, plus live GTAO | finishing, + every builder |
| 6 | **Glass and reflections** | Windows that reflect the sky and street, storefronts with believable interiors behind the glass, and car clearcoat and chrome that catch the light | textures, buildings, cars |
| 7 | **Wet January streets** | Damp darker asphalt, puddles that mirror lamps and buildings, water trickling along gutters into storm drains | roads, textures |
| 8 | **Trees and grass** | Branching park trees (trunk, limbs, leaf clusters, never lollipops), street trees in wells, grass blades and hedges, all moving in the wind | roads |
| 9 | **Air and distance** | Bay fog lying low over the streets, haze turning distance blue-grey, the downtown skyline fading out, and light shafts down the street canyons and through the trees when the sun is low | finishing |
| 10 | **Small moving things** | Steam from a manhole, drifting leaves and litter, pigeons, banners and flags stirring. Particles are soft and never hard-edged | finishing, roads |
| 11 | **Lights that glow** | Sodium street lamps, traffic signals, neon and lit signs, warm and CRT-blue windows, car headlights and tail lights, all with bloom, plus pools of light on the ground at dusk | finishing, + emissive materials from every builder |
| 12 | **Day into night** | The clock drives the sun, sky, fog colour and exposure. Lamps switch on at dusk, windows light up in a believable pattern, and car lights come on | finishing |
| 13 | **Life** | Cars that drive, brake, signal and queue at lights. People who walk with real animation, wait at crossings, sit on benches and walk dogs, dressed for 2000 and varied in build, age and clothing | cars, people |
| 14 | **The year 2000** | Dot-com banners and hand-painted signs (names from `names.mjs`), payphones, news boxes, single-head parking meters, CRT glow, cars from the late 80s and 90s, and period clothing. Nothing anachronistic, such as smartphones or modern cars | every builder |
| 15 | **Clean image** | No jaggies, shimmer or flicker (temporal anti-aliasing), stable shadows, and a subtle lens finish: vignette and light grain. Nothing gimmicky | finishing |

**What we keep from the video's ten, and what we changed:** kept sky lighting with tone mapping, soft shadows, ambient occlusion, wind in the foliage, height fog, god rays (folded into layer 9), soft particles and glow with bloom. The rock displacement became *shape and depth* plus *real materials*, and the waterfall's flow-map water became *wet January streets*. Added for our scene: glass and reflections, day into night, life, the year 2000, and clean image.

**Judging rule:** for each layer that applies to the part under review, a judge must say whether it is *present and convincing* in the screenshots. Any part whose shots still show flat-coloured boxes, stretched or untextured surfaces, lollipop trees, hard uniform shadows, no AO, dead lights or anachronisms gets `REVISE`, whatever its other scores. Performance still counts: the finished block must hold at least 40 fps on a laptop integrated GPU on "high" and 60 fps on "medium", with the quality manager making up the difference.

**Weight:** there is no single-file limit any more (see §2). Weight is spent where it buys visible quality, and nowhere else.

### 7b. Judges' checklist (every review, in addition to §7 scores and §7a layers)

Adapted from Serion89/gamedev (MIT; see the Multiverse rulebook's Credits).

**Look, from eye-height shots** (the standard cams, plus near a wall, under a lamp, and at night with `?t=19:30`):

| Looks… | Usual cause | Expected fix |
|---|---|---|
| blocky | hard 90° edges, one plane per wall | bevels, trims, real parts (sills, frames, cornices), broken silhouette |
| plastic | even roughness, wrong metalness | roughness variation, detail normals, correct PBR values |
| flat | one ambient colour, no contact shadow | IBL, GTAO, contact or baked AO |
| repeated | visible texture tiling | macro variation, decals, a second material blended in, vertex paint |
| stretched | bad UVs on generated shapes | metre UVs or triplanar, constant texel density |
| floating | no contact, wrong height | snap to the §3 y-planes, sink a few cm, contact shadow |
| empty | large surface without a story | dressing in three sizes: anchors (dumpster, newsstand), helpers (crates, bikes), traces (stains, litter, cables) |
| cheap / "AI made" | default sky, one even light, same spacing everywhere, effects over weak basics | one key light, varied grouping with a reason, remove unneeded effects |
| noisy / crawling | thin geometry, sharp specular | LOD, mipmaps, temporal AA |

Plus three quick tests: the **squint test** (blurred, the focal point still stands out), the **greyscale value check** (player, path and landmarks stay distinct), and the **200 px thumbnail** (still reads as SoMa in 2000).

**Speed** (from `stats.json`, and code reading):
- **Triangles per pixel** under about 2 (1280×720 ≈ 0.9 M pixels). More than that means LOD is missing.
- **Drawn but not seen**: behind the camera (are statics split into chunks?), beyond fog, back faces, plants smaller than a pixel.
- **Shadows nobody sees**: grass, small props and far trees must not cast.
- **Pixels paid twice**: leaf and particle overdraw, and full-size effects that would look the same at half size.
- **Worked out every frame but never changing**: static AO and lighting that doesn't move should be baked.
- **Frame time in ms**, not fps. The `?off=` switches (§9) give a one-feature-off table, so the largest cost gets worked first.

**Regression:** after each change, look next to it for floating, clipping, blocked paths and unreadable text.

**Decision log:** each accepted layer change adds a line to `DECISIONS.md`: what changed, why, and the before and after numbers.

## 8. Standard viewpoints (for screenshots)

Defined in `tools/shots.mjs` and reachable through `?cam=<name>`:
`aerial` (high overview of the whole block), `park` (eye level in the park looking down the long axis), `sp_street` (eye level on South Park St north side), `corner_2nd_bryant` (street corner), `brannan` (eye level along Brannan), `player` (the default third-person game camera).

## 9. Controls (the coordinator owns main.mjs)

WASD or arrow keys to move, Shift to run, mouse drag (or pointer lock on click) to orbit the camera, wheel to zoom, **T** to toggle fast time, **Q** to cycle quality, **H** to hide the HUD. Debug: `?off=shadow,fog,ao,bloom,grass,post,…` switches features off one at a time (main.mjs exposes the set as `ctx.off`; every builder honours the names that apply to its part), for the one-feature-off speed table. Touch: left half of the screen is a virtual stick, right half drags the camera.

## 10. Conventions every builder must follow

- **Headings:** a direction is `(sin h, cos h)` in (x, z). Build every model facing **+Z**, and orient it with `rotation.y = h`.
- **UVs are in metres.** One UV unit equals one metre of surface. The texture library sets each map's `repeat` to `1 / tileSizeMetres`, so builders never scale textures themselves. Decal and atlas materials (signs, markings, windows) are the exception and use 0–1 UVs inside their atlas cell. Each one is documented in `textures.mjs`.
- **Instance colours:** car paint, clothing, skin, awnings and paint variants use one shared white-based material plus `InstancedMesh.setColorAt` or vertex colours. Do not clone a material per colour.
- **Signals** are computed in `world.mjs` (coordinator) from `layout.signals` and `SIGNAL_CYCLE`. Traffic and pedestrians read `state.signals`.
- **Colliders:** buildings collide as their lot footprint, so facades sit on the lot's front edge with zero setback. Bays, stoops, awnings and fire escapes may project up to 0.9 m over the sidewalk. Parking lots don't collide. Furniture and park-tree positions come from `layout.furniture` and `layout.park`, and the roads view must render exactly those.
- **Rendering tech:** `WebGPURenderer` with automatic WebGL2 fallback. **No `onBeforeCompile`, `ShaderMaterial` or `EffectComposer`.** Custom shading uses TSL (`three/tsl`, node materials). Post-processing uses `THREE.RenderPipeline` with nodes from `three/addons/tsl/display/*`. Import add-ons as `three/addons/...`.
- **Assets:** textures ship as KTX2 (`KTX2Loader`, transcoder in `assets/basis/`), and models as GLB with meshopt (`GLTFLoader` + `MeshoptDecoder`). Fetch scripts download sources into `assets-src/` (gitignored, never shipped raw). Pack scripts write `public/assets/`. Every third-party asset gets a line in `public/assets/CREDITS.md` (name, source URL, licence).
- **Chunks, LOD and culling:** static geometry is merged per material **per chunk** (the block is split into 4 quadrants, plus the park, plus the 4 context sides), so frustum culling works. Context and distant geometry use simpler LODs. InstancedMesh bounding spheres must be computed. Expose `group.userData.lod?(cameraPos)` if you swap detail by distance.
- **Quality tiers:** `ctx.quality` is `'low' | 'medium' | 'high'`. Every builder must make its part cheaper on lower tiers (fewer instances, no normal maps, simpler LOD).
- **Physics:** sim colliders are Rapier shapes created through `world.colliders` (`addBox`, `addCircle`, `addOrientedBox`). Characters collide with simple shapes only.
- **Environment map:** `tex.envMap` (a PMREM of a procedural sky) is used for glass and car reflections. Finishing may replace it and sets `scene.environment`.

## 11. Material catalogue (`tex.mat.<name>`): the textures builder must provide all of these

Hero surfaces (asphalt, sidewalk, brick, siding, plaster, metal, roofs, lawn and gravel) use real Poly Haven CC0 PBR sets: colour, normal and roughness (or ARM). Atlases (signs, lit windows, ground decals) and markings stay procedural on canvas.

Ground: `asphalt`, `asphaltWorn`, `asphaltPatch`, `markWhite`, `markYellow`, `crosswalk`, `sidewalk` (slabs with joints about every 1.5 m), `curb`, `gutter`, `lawn`, `lawnDry`, `path` (decomposed granite), `lotPaving` (cracked concrete), `manhole`, `stormDrain`, `groundDecals` (atlas: oil stains, cracks, tyre marks, gum spots).
Buildings: `brickRed`, `brickOxblood`, `brickPainted`, `woodSiding` (white base, tinted by vertex colour), `trim`, `stucco`, `concrete`, `corrugated`, `roofTar`, `roofGravel`, `glass`, `glassDark`, `windowLit` (atlas: lit interiors, warm and CRT-blue variants), `storefrontGlass`, `awning` (white base, tinted), `metalDark`, `metalPaint`, `rollupDoor`, `signs` (atlas made with `tex.makeSignAtlas(entries)`).
Street furniture: `metalPole`, `signalHousing`, `signalLamp` (emissive), `streetLamp` (emissive sodium), `wood`, `paintGreen`, `paintRed`, `paintBlue`, `paintYellow`.
Vegetation: `foliage`, `foliageFicus`, `bark`, `hedge`.
Cars: `carPaint` (white, instance-tinted, clearcoat), `carGlass`, `tire`, `chrome`, `plasticBlack`, `headlight` (emissive), `taillight` (emissive), `plate`.
People: `skin` (instance-tinted), `cloth` (instance-tinted), `denim`, `hair`, `shoe`.

## 12. Builder workflow

1. Edit only your own files (§5). If you need something from another part (a material, a layout field or a state field), use a fallback and list the request in your final report. The coordinator routes it.
2. `npm test` must pass. Build with `npm run build` (output: `dist/`; play it with `node tools/serve.mjs`). For screenshots, run `node tools/shots.mjs --out=shots/<your-part> [cams…]` and **look at the PNGs yourself** before reporting. Screenshots use the WebGL2 fallback (headless WebGPU screenshots come out blank). Rendering is software, so the fps number means nothing; judge performance by draw calls and triangles.
3. Don't commit or push. The coordinator commits after each part passes review.
4. Your final report states what you built, the draw-call and triangle cost of your part, known gaps, and any requests.

## 13. Toolkit decisions (research doc → this slice)

| Research item | Decision for this slice |
|---|---|
| Three.js + WebGPU (WebGL fallback), TSL | **Used** (three r188 `WebGPURenderer`) |
| Babylon.js 9 (thousands of night lights) | Not used: one engine only. Night windows are emissive atlases, and street lights use a few real lights near the camera plus emissive heads |
| Gaussian splats (Spark, PlayCanvas) | Not used: no landmark in this block looked the same in 2000 and was scanned |
| Load by neighbourhood / chunks, LOD, culling, pooling | **Used** at block scale (chunked statics, context LOD, pooled cars and people). The layout is chunk-ready for neighbouring blocks |
| Light painted in ahead of time | **Partly**: AO baked into building and street geometry (vertex AO or Blender bake). The sun stays live because the clock moves |
| Squeezed files: KTX2, glTF/GLB, meshopt, glTF Transform | **Used** (`tools/pack-*.mjs`) |
| Quality that adjusts itself | **Used** (finishing's quality manager) |
| Poly Haven (CC0) | **Used** for PBR textures (and HDRI reference for the sky tones) |
| Grassworks ($100) | **Not bought** (needs the user's yes). A free equivalent is built in roads.mjs |
| Rapier | **Used** in the sim (player controller and colliders; vehicles later) |
| Recast Navigation | **Used** by pedestrians.mjs (navmesh built from layout surfaces in the sim, headless) |
| Blender (`bpy` from PyPI), Geometry Nodes | **Allowed** for offline modelling and AO bakes in `tools/` (never needed at runtime) |
| MPFB 2 / MakeHuman (CC0 assets on GitHub), Mixamo, Quaternius | People: MakeHuman/MPFB 2 CC0 assets through Blender if feasible. Mixamo needs an Adobe login, and Quaternius downloads only through itch.io's purchase flow, so both need the user. A coded rigged-human fallback is acceptable for this slice |
| Baked-animation crowds (VAT) | **Used**: animation baked to a texture, with full skeletons only near the player |
| Forma/Sculta (GPL-3.0) | Not used (licence would bind our code) |
| OpenHistoricalMap / OSM | Reference only for this block's real 2000 layout. Our geometry is our own |

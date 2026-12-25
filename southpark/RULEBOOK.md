# South Park, San Francisco — January 2000
## Shared rulebook for every builder and judge

This is the contract. If code and this file disagree, this file wins until the coordinator changes it. Builders may propose changes; only the coordinator edits this file.

---

## 1. The vision (what a judge checks against)

One real-feeling city block you can walk around in a browser. It is **South Park, San Francisco, on a weekday in mid-January 2000**, at the top of the dot-com boom. The late-afternoon light is low and gold, with a little fog coming in off the bay. Old brick warehouses and wooden Victorian flats ring a small oval park. New startups have moved into the old lofts, so you see hand-painted signs and vinyl banners. Some windows show the blue glow of CRT monitors. People in fleece vests and khakis share the sidewalks with older residents, couriers and delivery drivers. The cars are late-80s and 90s sedans, pickups, a courier van and a yellow cab, and the curbs are full.

**The look we are aiming for is "GTA 6 at golden hour", made light.** That means:
- **Light does the work.** A low, warm sun, long soft shadows, a cool sky fill, gentle bloom on hot spots, and atmospheric haze that turns distance blue-grey. A filmic tone map (ACES), slightly lifted blacks, a warm-highlights and teal-shadows grade, and a vignette.
- **Believable scale and density.** Real proportions (see §3), curbs, gutters, manholes, cracks, parked cars nose to tail, street furniture, wires overhead, and trees in the park.
- **Materials that read.** Brick looks like brick, asphalt shows tyre-polish streaks and patching, glass reflects the sky, and painted wood has trim. Everything is procedural; there are no image files.
- **Life.** Cars drive and stop at signals, people walk, sit and wait at crossings, and the clock moves.
- It is **not** cartoon low-poly. Shapes can be simple, but edges get bevels, trim, cornices or sills, so silhouettes are never plain boxes.

**Not allowed:** real brand names, logos or trademarks, including real company names on signs (startups, shops and car makes must be invented); copied game assets or a recreation of any specific game's look or HUD; external network requests at runtime; image or model files. Everything is generated in code.

## 2. Weight budget (hard limits a judge enforces)

| Item | Limit |
|---|---|
| Built `SouthPark2000.html` (single file, all code inline) | ≤ 1.5 MB |
| Draw calls in any view | ≤ 350 |
| Triangles in view | ≤ 600k |
| Procedural texture size | ≤ 1024² each, ≤ 40 MB GPU total |
| Load to first frame | < 3 s on a laptop |
| Frame rate | 60 fps on a 2020 integrated GPU at 1080p on "high"; quality "low" must exist |

How to stay light: **instance everything repeated** (windows, cars, people, trees, lamps, meters, parked cars) with `InstancedMesh`, or **merge static geometry per material** (`BufferGeometryUtils.mergeGeometries`). Share materials through the texture library, and never build one material per building. Use one shadow-casting sun with shadows limited to the play area (an orthographic shadow camera about 260 m wide, 2048 map).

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
  build.mjs              coordinator: esbuild bundle → ../SouthPark2000.html
  shell.html             coordinator (HUD markup: finishing may edit)
  tools/shots.mjs        coordinator: headless screenshots + perf stats for judges
  src/sim/               THE WORLD SIMULATION: plain JS, no three.js, no DOM
    rng.mjs              coordinator: seeded RNG
    layout.mjs           coordinator: map data (roads, lots, park, lanes, signals)
    world.mjs            coordinator: createWorld(seed), step(dt, input), clock, player
    collide.mjs          coordinator: static colliders
    traffic.mjs          CARS builder: vehicles, lanes, signals, parked cars list
    pedestrians.mjs      PEOPLE builder: walkers, crossings, idlers
  src/view/              THE VISUALS: reads sim state, never writes it
    main.mjs             coordinator: renderer, loop, camera, input → sim
    textures.mjs         TEXTURES builder: procedural texture and material library
    roads.mjs            ROADS builder: streets, sidewalks, curbs, markings, park ground, street furniture
    buildings.mjs        BUILDINGS builder: all lot buildings and context frontage
    cars.mjs             CARS builder: vehicle meshes (instanced), driven by sim traffic
    people.mjs           PEOPLE builder: person meshes (instanced) and the player avatar
    finishing.mjs        FINISHING builder: sun, sky, fog, skyline, post-processing, HUD, quality
  test/sim.test.mjs      sim tests (node --test)
```

**The hard rule: separate the simulation from the visuals.**
- `src/sim/**` must not import three.js, touch `window` or `document`, or read the wall-clock time. It is deterministic: the same seed and the same inputs give the same state. It runs headless in node (`npm test`).
- `src/view/**` reads `world.state` every frame and draws it. It never changes the sim state. Visual-only randomness (window glow, litter) uses its own seeded RNG and never the sim's.
- Communication runs one way: input → `world.step(dt, input)` → `world.state` → view `update(state, dt)`.

**The view-module contract.** Every view module exports:
```js
export function build(ctx) → { group?: THREE.Object3D, update?(state, dt, ctx), dispose?() }
// ctx = { THREE, scene, renderer, camera, layout, tex, quality, rng(seed) , addCollider? }
```
`tex` is the object returned by `textures.mjs → createTextureLibrary(THREE, renderer, quality)`. Builders get materials from `tex.mat.<name>` and do not make their own textures. If a material is missing, the texture builder adds it.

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
- **Text and signs:** fictional names in a 2000 flavour (for example "Pixelvault.com", "Fogline Networks", "South Park Café"-style local names, a liquor-and-deli corner store, a print shop, an auto body shop). Draw them on canvas inside `textures.mjs`, or in a per-module sign atlas made with a `tex.makeSignAtlas` helper.
- **Night and dusk:** windows glow warm (residential) or cool blue (offices with CRTs). Street lights are sodium orange (`#ffb15a`), and sim time drives the dusk transition.

## 7. Quality bar (each judge scores 1–5 per item; a part passes only if every item is ≥ 4 and there are no rule breaks)

1. **Fidelity to the vision:** it reads as SoMa in 2000 and not as a generic city.
2. **Scale and placement:** it matches §3 and §4, nothing floats or clips, and everything sits on the right y-plane.
3. **Material and detail:** no flat untextured surfaces in view, and silhouettes are broken up.
4. **Lighting response:** it looks good in the golden-hour light, shadows read, and nothing is blown out or crushed.
5. **Performance:** it fits the §2 budget, and its share of draw calls is reasonable.
6. **Code contract:** it keeps the sim/view separation, uses the layout and tex libraries, and has no magic map numbers.

Judges review using `npm run shots` (screenshots of the standard viewpoints plus a stats JSON) and by reading the code. Every verdict is either `PASS` or `REVISE` with a numbered list of concrete fixes.

## 8. Standard viewpoints (for screenshots)

Defined in `tools/shots.mjs` and reachable through `?cam=<name>`:
`aerial` (high overview of the whole block), `park` (eye level in the park looking down the long axis), `sp_street` (eye level on South Park St north side), `corner_2nd_bryant` (street corner), `brannan` (eye level along Brannan), `player` (the default third-person game camera).

## 9. Controls (the coordinator owns main.mjs)

WASD or arrow keys to move, Shift to run, mouse drag (or pointer lock on click) to orbit the camera, wheel to zoom, **T** to toggle fast time, **Q** to cycle quality, **H** to hide the HUD. Touch: left half of the screen is a virtual stick, right half drags the camera.

## 10. Conventions every builder must follow

- **Headings:** a direction is `(sin h, cos h)` in (x, z). Build every model facing **+Z**, and orient it with `rotation.y = h`.
- **UVs are in metres.** One UV unit equals one metre of surface. The texture library sets each map's `repeat` to `1 / tileSizeMetres`, so builders never scale textures themselves. Decal and atlas materials (signs, markings, windows) are the exception and use 0–1 UVs inside their atlas cell. Each one is documented in `textures.mjs`.
- **Instance colours:** car paint, clothing, skin, awnings and paint variants use one shared white-based material plus `InstancedMesh.setColorAt` or vertex colours. Do not clone a material per colour.
- **Signals** are computed in `world.mjs` (coordinator) from `layout.signals` and `SIGNAL_CYCLE`. Traffic and pedestrians read `state.signals`.
- **Colliders:** buildings collide as their lot footprint, so facades sit on the lot's front edge with zero setback. Bays, stoops, awnings and fire escapes may project up to 0.9 m over the sidewalk. Parking lots don't collide. Furniture and park-tree positions come from `layout.furniture` and `layout.park`, and the roads view must render exactly those.
- **Environment map:** `tex.envMap` (a PMREM of a procedural sky) is used for glass and car reflections. Finishing may replace it and sets `scene.environment`.

## 11. Material catalogue (`tex.mat.<name>`): the textures builder must provide all of these

Ground: `asphalt`, `asphaltWorn`, `asphaltPatch`, `markWhite`, `markYellow`, `crosswalk`, `sidewalk` (slabs with joints about every 1.5 m), `curb`, `gutter`, `lawn`, `lawnDry`, `path` (decomposed granite), `lotPaving` (cracked concrete), `manhole`, `stormDrain`, `groundDecals` (atlas: oil stains, cracks, tyre marks, gum spots).
Buildings: `brickRed`, `brickOxblood`, `brickPainted`, `woodSiding` (white base, tinted by vertex colour), `trim`, `stucco`, `concrete`, `corrugated`, `roofTar`, `roofGravel`, `glass`, `glassDark`, `windowLit` (atlas: lit interiors, warm and CRT-blue variants), `storefrontGlass`, `awning` (white base, tinted), `metalDark`, `metalPaint`, `rollupDoor`, `signs` (atlas made with `tex.makeSignAtlas(entries)`).
Street furniture: `metalPole`, `signalHousing`, `signalLamp` (emissive), `streetLamp` (emissive sodium), `wood`, `paintGreen`, `paintRed`, `paintBlue`, `paintYellow`.
Vegetation: `foliage`, `foliageFicus`, `bark`, `hedge`.
Cars: `carPaint` (white, instance-tinted, clearcoat), `carGlass`, `tire`, `chrome`, `plasticBlack`, `headlight` (emissive), `taillight` (emissive), `plate`.
People: `skin` (instance-tinted), `cloth` (instance-tinted), `denim`, `hair`, `shoe`.

## 12. Builder workflow

1. Edit only your own files (§5). If you need something from another part (a material, a layout field or a state field), use a fallback and list the request in your final report. The coordinator routes it.
2. `npm test` must pass. Build with `npm run build`. For screenshots, run `node tools/shots.mjs --out=shots/<your-part> [cams…]` and **look at the PNGs yourself** before reporting. Headless WebGL is software-rendered, so its fps number means nothing; judge performance by draw calls and triangles.
3. Don't commit or push. The coordinator commits after each part passes review.
4. Your final report states what you built, the draw-call and triangle cost of your part, known gaps, and any requests.

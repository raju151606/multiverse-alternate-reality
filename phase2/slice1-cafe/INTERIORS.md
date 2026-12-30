# Interiors

How building insides work in the South Park game (decision row 60 and rows 61 onward). There is one general system. The café, the Delgados' flat, Errandly's office and Halloran Properties are its first users, not special cases.

## In one paragraph

Each building has a few plain facts read off the street layout: footprint, floors, storey heights, style, purpose, where the street door is, and how deep its recess goes. A seeded generator turns those facts into rooms, doors, stairs and furniture. It gives the same result every time, so nothing has to be stored. A hand-made interior is a short list of hints applied on top of the generated one (tag this desk, give that bed an owner, rename a room). It never replaces it. The life simulation owns everything inside: who is in which room, which doors are locked, what can be bought, who saw what. Only changes are saved (a forced lock, a moved chair, a taken letter), as part of the replayable event log. The 3D view draws insides from a small pool near the player, and the sim never waits for one to load.

## Where the code is

| Part | File | Notes |
|---|---|---|
| Building facts from the street | `southpark/src/sim/sites.mjs` | `siteFacts(lot)` and `allSites(layout)`; `lotFrame` / `toWorld` / `toLocal` map building centimetres to world metres. No three.js. |
| Keeping the scenario in step | `southpark/tools/sync-sites.mjs` | Rewrites the `site.facts` of the story places in `cafe-lease.json` from the layout. `--check` is also a test. |
| Furniture catalogue | `life/src/interiors/catalog.mjs` | Size, use (sit, sleep, use, open), spots where people stand or sit, wall-mounted or not, portable or not |
| Generator | `life/src/interiors/generate.mjs` | `generateInterior(facts, hints)`, `GEN_VERSION` |
| Places, access, who is where | `life/src/interiors/index.mjs` | `siteOf`, `doorState`, `access`, `placements`, `sightOf`/`witnessesOf`, `strangerDoor`, and a cache of 48 generated interiors |
| Verbs | `life/src/interiors/verbs.mjs`, `life/src/rules-life.mjs` | buy, serve, sit, stand, use, open, close, lock, unlock, force, put; `go` takes a `room` |
| Indoor paths | `life/src/interiors/nav.mjs` | A 25 cm grid per floor; you can only cross between rooms at doors; stairs link floors; A* that prefers clear aisles (steps beside furniture or walls cost more); cache of 8 |
| What it looks like, what is solid | `southpark/src/game/interiors-geo.mjs` | Plain arrays: shell, glass, furniture placements, door leaves, colliders, standing heights |
| Which insides are drawn | `southpark/src/game/interiors-stream.mjs` | `planStream`: pure; 3 slots, 120k-triangle budget, hysteresis, one build per call |
| Drawing and joining up | `southpark/src/game/interiors-view.mjs`, `southpark/src/game/index.mjs` | Pool, shared instanced furniture, door leaves, ground and collider hooks, indoor bodies, prompts |
| Facade hooks | `southpark/src/view/buildings.mjs` | Records each lot's wall openings and floor levels, and hides the painted window rooms and street-door leaf of a building whose real inside is drawn (`userData.setLive`) |

## Data model

Building coordinates are whole centimetres. x runs along the front from its left end as seen from the street. z runs from the facade into the building. Floor 0 is the floor you walk in on.

- **facts**: `{ key, w, d, floors, seed, period, style, purpose, storeys[], base, entry: { a, w, recess }, garage?, real?, named?, context? }`
  - style is one of victorian, loft, shop, office, industrial.
  - `base` is the height of the first floor above the sidewalk (a Victorian's stoop).
- **interior**: `{ v, key, provenance, w, d, style, entry, floors[], rooms[], doors[], stairs[], holes[], fixtures[], units[] }`
  - **room**: `{ id 'f0.front', floor, kind, name, x0, z0, x1, z1, unit, access, notch?, cut?, glass?, light, windows[] }`
    - access is one of public, staff, private, common, office.
    - A room's unit is its flat or firm. `common` is shared stairs and halls.
  - **door**: `{ id, a, b ('outside' or a room), floor, axis, x, z, w, kind, closed }`
    - kind is one of street, unit, interior, staff, back, open.
  - **stair**: flights `{ x0, z0, x1, z1, dir, y0, y1 }`, landings, and the hole it cuts in the floor above.
  - **fixture**: `{ id, kind, room, floor, x, z, rot (quarter turns), w?, on? (stands on another fixture), tags[], owner? }`
- **place → building**: a life place carries `site: { building, unit, facts, hints }`. Several places can share one building (two flats in one Victorian).
- **changes** (the only stored part): `state.interiors[building] = { doors: { id: { locked, open, forced, by, t } }, fx: { id: { x, z, rot, room, taken, broken, open } } }`.
  - Only buildings where something changed appear.
  - Each change is made by an action event, so a replay rebuilds it.

## Generator rules (GEN_VERSION 1)

- **Everything comes from the facts plus a seed.** The random stream is keyed by building and version. The maths is integer only, so every engine gets the same interior.
- **Shops and cafés.** The front room has a notch at the recessed entry. A café keeps a bigger back of house than other shops (42% of the depth, at most 8.6 m, against 33% and 6.6 m), so its front room is café-sized. It gets a counter room 2.4 m deep, joined to the front by an open counter, with a till on the counter, a pastry case, and a back bar with espresso machine, grinder and menu board.
  - Tables are set at the windows (tagged `window`). A banquette runs along one side wall with small tables in front and a chair opposite each. Rows of two-seat tables (chairs front and back, rows 2.4 m apart so about 80 cm is left between chair backs) fill the middle, always keeping a 1.6 m aisle from the door to the counter. There is a newspaper rack, a plant and a lamp.
  - A back zone holds the kitchen or office, a back room (desk, filing, safe, shelving), WC, passage, stair, and a back door. Upstairs is storage or office.
- **Offices.** Same frame: reception at the front, offices behind.
- **Victorians.** A stair hall runs along the entry side, from the party wall to just past the street door, with stacked straight flights.
  - Each floor is one flat: parlour at the front, study, bedroom, bath with passage, kitchen, and a rear bedroom when the house is deep enough. Narrow flats lose the passage (the bath opens off the bedroom).
  - Flats are units `u0`, `u1` and so on; the hall is `common`.
- **Lofts.** A lobby and a dog-leg stair core at the front, then open offices with desk pods (CRT and chair), glass meeting rooms, and a staff kitchenette at the back.
- **Industrial.** One tall floor: workshop or garage, with an office and WC.
- **Stairs** follow real limits: risers up to 19 cm, 26 cm treads, 110 cm landings, 115 cm flights. The floor above gets a hole and a rail.
- **Furniture** goes against walls or in the open, only where its footprint fits and keeps clear of door swings. Things that stand on other things (till, espresso machine, CRT) are placed on their parent.
- **Seating follows the floor.** The rows are laid out from the room's own size (deterministic, no extra random draws). The Oval Park Café's front room is 91 m² and seats 31: 25 chairs and 6 places on the banquette, about 3 m² a seat with the aisle and the counter queue.
- **Dressing** (`dress()` in generate.mjs, runs last, for every generated building). It uses catalog `decor` kinds with no uses, so they never get in the way of play, and it makes no random draws, so the working fixtures and their ids stay as they were:
  - ceiling lights by room: a grid of strip lights in fluorescent rooms (offices, kitchens, WCs), pendants over a café's tables, one fitting elsewhere (a ceiling rose in Victorians);
  - radiators under the windows of homes and offices;
  - framed photographs on the long walls, and a clock where people wait or work;
  - coat racks and corner plants in cafés, receptions and lobbies;
  - napkin holders on every café table and cups on every other one;
  - boxes in offices and stores.
  - A second layer by purpose (`dressMore()`):
    - café: a gallery of framed prints over the banquette, a large print, a mirror, wall lights, a notice board with flyers by the door, a specials board, a milk-and-sugar station, coffee shelves behind the counter, a painted sign over a tall counter;
    - offices: posters and notice boards;
    - homes: a large print over the sofa, wall lights in Victorian parlours and halls.
  - Props on working furniture: cups, a tip jar and a cake stand on a café counter; papers, an in-tray, a mug and a phone on every desk; a kettle, toaster and bread bin on a kitchen counter; a lamp on every nightstand.
  - Boards hung above door height, or beside an open counter, ignore the door check. Boards keep clear of things mounted on other fixtures, such as the menu board.
- **Trim and surfaces** (the view, `TRIM()` in interiors-geo.mjs, by style and room kind):
  - Victorian: painted skirting, picture rail and cornice, with a panelled wainscot and dado rail in halls, front rooms and kitchens;
  - café: dark wood wainscot to counter height, deep terracotta walls, a dark rail and a cream frieze under the cornice;
  - offices: rubber skirting and suspended ceiling tiles;
  - lofts: timber skirting against painted brick.
  Surfaces use Poly Haven CC0 colour maps already on the GPU: plaster walls, worn floorboards, office carpet, painted brick, concrete, and grime on tile. Each map is divided by its mean colour, so each room's own tint stays.
  - Floors: worn boards in a café's front room and in homes, 15 cm black-and-white tile (with grout) behind a counter, in WCs and in bathrooms, carpet in offices, concrete in workshops.
  - Ceilings: pressed tin (61 cm stamped squares) in non-Victorian café and shop rooms, suspended tiles in offices, plaster elsewhere.
  - Victorian wainscot is drawn as panelled fields between stiles.
  - Boards carry pictures from one canvas atlas (1024×1408): the chalk menu with the counter's January 2000 prices, four sepia city photographs, a cork notice board with flyers, three office posters, a specials board, a gold-leaf counter sign and a round wall-clock face.
  - A partition between two rooms shows each room its own wall colour (the café's terracotta on the counter side, the back office's cream on the other).
- **Provenance.** `generated`, or `generated+hints` when hints were applied. Interiors are **never presented as historical**. No real interior records were used for any building. Real businesses that traded on the block in January 2000 (`facts.real`) are never invented inside: their doors stay shut with a plain reason.

## Adding a hand-made interior

1. Give the life place a `site` with `building: 'lot:<id>'` and a `unit`, then run `node southpark/tools/sync-sites.mjs` to fill in `facts`.
2. Add `hints` only for what the story needs:
   - `rooms: { 'f0.back': { name, kind, access, light } }` renames or retypes a room.
   - `remove: [fixtureId]` takes a fixture out.
   - `fixtures: [{ match: { room, kind, n? }, tags, owner }]` tags or gives an owner to a generated fixture. This is how the renewal letter's desk and Luis's bed are set.
   - `fixtures: [{ room, kind, side | x,z, rot, tags, owner }]` pins a new fixture.
3. Put things in it with holdings: `holder: <place>`, `at: { tag | fixture | room }`. For example, Monica's letter is `at: { tag: 'letter-desk' }`.
4. Business details live on the organisation, not the room: `sells: [{ id, name, cents, energy?, mood?, keep? }]`, hours, staff roles (`front`, `kitchen`).

Nothing else is needed. The view, paths, access, buying and witnessing all read the same data.

## Access, buying, witnesses

- **Doors** (`doorState`):
  - Back doors are locked.
  - Street and unit doors of a private home are locked.
  - A business's street door is locked when it is closed.
  - Other firms' doors are locked when nobody from the firm is in.
  - Saved changes (unlocked, forced) override all of these.
- **Locked-door reasons** are plain: "Oval Park Café is closed. It opens at 07:00 tomorrow.", "… is a private home. The door is locked.", "The door of … is locked: nobody from … is in."
  - Buildings that no story place covers get `strangerDoor` reasons (a private home; locked; a real business's door stays shut).
- **Keys.** Key holders (residents, owners, signatories, staff with an active job) pass their own doors. The view opens the leaf for them, and the life world records a lawful entry.
- **Forcing a lock** is always possible.
  - It is a `force` action: the lock is marked forced.
  - Anyone who can see (inside the room, or on the street for a street door) may notice, and that counts as a seen wrong (severity 35).
  - A `break-in` law applies.
  - The owners find the damage when they next arrive (a `discover` event, a memory, and a mood drop).
  - Walking where you have no permission is legal to do but breaches `trespass` (the `withoutPermission` condition), and people who see you remember it.
- **Buying** is one general rule. The seller is the business at the place (open, with staff present) or a person with a `sells` list.
  - The money moves to the till or the seller, and the day's takings and customers change.
  - The ware's energy and mood apply, and `keep` creates an item.
  - There is no café-specific code.
- **Working is done at the post** (`stationOf`, `atStation`): a front job's post is a serve spot, a kitchen job's a cook spot, any other a work spot, in the job's place. `work` and `serve` are refused elsewhere, and a clocked-in worker who walks off stops counting as staff present. The view walks the body to the post before a shift starts.
- **Serving on a shift**: `serve` takes the customer at the front of the queue (`frontWaiting`); with nobody waiting it is refused. The sale is one ledger record (life/src/trade.mjs) that settles when the order is ready; the tip goes to staff who are not the owner. `serve` with `until` serves whoever comes until then.
- **Witnessing** goes by room. Someone sees you if they are in the room, can see through an open doorway, or (from the street) can see through a ground-floor shop window. Closing a door takes away the doorway sightline.

## Real and generated

- **No building on the block has a real interior record in this project.** Every inside is generated from the building's outside (footprint, storeys, style, purpose, door, recess), plus a period of January 2000. The generator's rules come from how such buildings were commonly laid out: Victorian flats stacked one per floor off a stair hall, storefronts with a back of house and a stair at the rear, loft floors open plan behind a lobby and stair core.
- Every interior carries `provenance: 'generated'` (or `'generated+hints'` when a story place adds hints). Nothing in the game calls an inside historical, and the life world never cites one as a source.
- Real businesses that traded on the block in January 2000 (`facts.real`, from the street's names list) are never invented inside. Their doors stay shut with a plain reason, even with `?interiors=all`.
- The story's own businesses (the Oval Park Café, Halloran Properties, Pixelvault, Errandly) are fiction (`provenance.kind: 'fiction'` on their places), so their insides can be invented freely.
- If real records turn up later (a 1999 floor plan, a photograph), they enter as hints on the same building: renamed rooms, pinned fixtures, removed ones. The provenance would then name the source. The generator stays underneath, so a partial record still gives a whole building.

## Scaling

- **No per-building work.** Every building in the layout (120 with facts) gets an interior from its facts. The test `southpark/test/interiors.test.mjs` generates and builds geometry for all of them. With both dressing layers and trim this takes about 1.0 s for all 120 in node, the slowest about 68 ms (the test allows 4 s and 250 ms); before any dressing it was about 330 ms and 20 ms. A shell is about 2,100 triangles (median), 5,800 at most. Furniture is 450 boxes (median), 4,900 at most. Across all 120 buildings there are 28,566 fixtures, 13,050 of them dressing.
- **Memory does not grow with the number of buildings:**
  - At most 3 insides exist as meshes and colliders at once.
  - Generated interiors are cached (48), as are nav grids (8).
  - Nothing generated is saved.
  - Saves hold only changes.
- **Drawing per frame:**
  - 1 instanced box mesh for all furniture of all live insides.
  - 2 instanced meshes for door leaves (wood, glass).
  - 1 instanced quad for decals (menu, photographs, notice boards, posters, specials, sign, clocks; up to 128 at once, from one canvas atlas).
  - 2 meshes per live inside (shell, glass).
  - The worst case is 10 draw calls. The furniture instance cap is 8,192 boxes, enough for the three largest story interiors at once (Pixelvault 3,000, Errandly 2,100 and the café 890 come to about 6,000). If three of the very largest generated buildings were live together (debug only), the boxes past the cap are not drawn.
  - Outside the pool, the facade keeps its cheap painted window rooms. When a building's inside joins the pool, the painted rooms and its street-door leaf are discarded by a mask in the facade shader. The real geometry, already behind the glass, takes over, so there is no pop and no loading screen.
- **Simulation** never needs an inside to be drawn. Placements, access, witnesses and buying all run on the data. The life step costs the same with or without interiors (see PERF-INTERIORS.md).
- **Indoor walking:**
  - Named people walk grid paths from the street door to their spot.
  - Customers are the business's visits (life/src/trade.mjs): each walks in, queues along the counter, pays, waits, takes the order and sits or leaves. The view only reads the visits, so a save or replay shows the same café.
  - At most 24 indoor bodies are drawn.
- **To make more buildings enterable**, give them a life place, or open them for debugging with `?interiors=all` (every building that is not a real business). No geometry is authored.

## Known limits

- Furniture is still built from boxes (now detailed shapes with procedural grain, weave, print and leaf patterns), not models. Quaternius CC0 models were considered: each model kind would be its own instanced mesh, so a dozen kinds would add a dozen draw calls and their downloads. Boxes keep all furniture to one draw call.
- Indoor light is baked vertex light plus a lamp level that follows the clock. At night a building's lamps are on only while somebody is in it; an empty one reads dark (DECISIONS row 75). Real lights would recompile every street material, so there are none.
- Sleeping people are not drawn.
- The player sitting is shown; lying down is not.
- Upstairs of a building you are not in is visible only through its windows.
- In the Delgados' upper rooms a thin dark line can cross a side wall. It comes from street geometry outside (it was there before this round's changes too) and was not traced in time.
- Light indoors is even: there are no real lamps, so rooms do not darken toward corners or brighten near windows beyond what the street's sun gives.
- Victorian bay windows are not opened into: the room's front wall has the facade's flat windows only, and the bay is seen from the street.
- A building's frame is mirrored relative to the world, so asymmetric layouts appear mirrored left to right inside (accepted; it is consistent everywhere).
- Headless WebGPU could not be measured (row 73); all performance numbers are WebGL2 in software (PERF-INTERIORS.md).
- Offices are open only while someone who works there is in. On the first afternoon the cast starts at home: Halloran Properties is staffed from about 17:04 (Monica's commute) until 17:30, and Pixelvault from about 17:04 into the evening. Before then the door gives the plain reason and offers to force the lock.
- The dense café: about 80 cm is left between chair backs, enough for the player, but walking into the room diagonally can still catch on a chair corner; the indoor paths (used for clicks and NPCs) go round.
- Context buildings (Errandly's, across Bryant) are entered by travelling there. Walking out of the door takes you back to South Park.

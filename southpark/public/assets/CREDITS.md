# Asset credits: South Park, San Francisco, January 2000

Every third-party asset shipped with this scene is listed here or in a file linked from here. The Multiverse rulebook (Rule 5) allows only CC0, public-domain, or our own assets.

- Textures: [tex/CREDITS.md](tex/CREDITS.md) (Poly Haven, CC0)
- Physics: Rapier (`assets/rapier.wasm`), Apache-2.0, https://rapier.rs
- Basis Universal transcoder (`assets/basis/`), Apache-2.0, shipped with three.js

## Interiors (phase2)

Three Poly Haven CC0 texture sets were added for the insides of buildings (listed with their authors in
[tex/CREDITS.md](tex/CREDITS.md)): `painted_plaster_wall` (walls and ceilings), `wood_floor_worn` (floorboards and the
café's wood wainscot) and `dirty_carpet` (office carpet). Lofts reuse `whitewashed_brick`, concrete floors reuse
`brushed_concrete_03` and tiled floors take grime from `cracked_concrete`. All of these were already in the texture pipeline.
No models were added. Walls, trim, stairs, furniture, lamps and door leaves are built in code from boxes, with vertex colours
and small procedural patterns in TSL. The café menu and the framed photographs are drawn on a canvas at runtime.
Room layouts are generated (life/src/interiors/generate.mjs) and marked "generated". No real interior records or
photographs were used.

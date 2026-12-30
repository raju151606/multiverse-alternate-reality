# South Park, San Francisco — Friday 14 January 2000, 4:30 PM

One playable city block of SoMa in the browser: South Park and its oval street, the four streets around it (2nd, 3rd, Brannan and Bryant), with traffic, pedestrians, real sun position and the evening turning into night. It is the first slice of the Multiverse game.

## Run it

You need Node 20 or newer.

```sh
cd southpark
npm install
npm run build              # writes dist/
node tools/serve.mjs dist 8080
```

Open http://localhost:8080 in a current desktop browser. Chrome or Edge use WebGPU; add `?gl=1` to force the WebGL2 fallback. The game needs a local server, because it streams textures and the physics engine as separate files; opening `index.html` straight from disk will not work.

## Controls

| Key | Action |
|---|---|
| W A S D / arrows | walk (relative to the camera) |
| Shift | run |
| Mouse drag | look around |
| Mouse wheel | zoom the camera |
| T | fast time (×20) on and off |
| Q | cycle quality: low, medium, high (reloads; you keep your place and the time) |
| H | hide the HUD |
| F1 | show or hide the controls hint |
| E / F / J | talk, things to do here (or use what is in reach, or try a door), journal |

Touch: the left half of the screen is a stick, the right half turns the camera.

Useful URL options: `?q=low|medium|high`, `?t=19:30` (start time), `?seed=77`, `?gl=1`, `?off=ssr,bloom` (switch features off; see RULEBOOK §9), `?newgame`, `?interiors=all` (debug: walk into any non-real building's generated inside).

## What is in it

- **World simulation** (`src/sim/`): deterministic, separate from the visuals. Layout of the block and streets, signal-timed traffic, 150 pedestrians on a waypoint graph, the clock, and Rapier physics for the player.
- **Visuals** (`src/view/`): three.js r188 with WebGPU (WebGL2 fallback) and TSL node materials only.
  - roads, buildings, cars and people are all built in code, with no model files;
  - textures are CC0 sets from Poly Haven, compressed to KTX2;
  - sky, sun, shadows, fog and post effects are in `finishing.mjs`.
- **Budgets** (RULEBOOK §2): main.js is about 553 KB gzipped (cap 600). On low the whole frame is about 110–140 draw calls (cap 200); on high about 230–290 (cap 400). A quality manager lowers resolution and then effects if the frame time stays above 20 ms.

- **Interiors** (`src/game/interiors-*.mjs`, phase2/slice1-cafe/INTERIORS.md): the café, the Delgados' flat, Halloran Properties, Pixelvault and Errandly can be walked into through their doors, with no loading screen. Up to 3 insides near the player are drawn from the life world's generated interiors; furniture is one instanced mesh and every picture, board and sign is one more, from a canvas atlas. Surfaces reuse the Poly Haven sets already loaded (plaster, worn boards, carpet, brick, concrete). Every other building stays shut with a plain reason. `node tools/sync-sites.mjs` keeps the scenario's building facts in step with the layout, and `node tools/perf-interiors.mjs` measures before and after (results: phase2/slice1-cafe/PERF-INTERIORS.md).

## How it was built

A coordinator split the work into parts: textures, roads, buildings, cars, people and finishing. Each part had its own builder. Every part was then reviewed by Judge A (looks against the vision and the quality bar) and Judge B (engineering, budgets and determinism), and sent back until both passed. A third judge then played the whole game as a first-time player. `RULEBOOK.md` is the shared rulebook; `DECISIONS.md` logs every decision, with its reason and its cost.

```sh
npm test                    # 20 sim tests, including 600 s no-gridlock runs
node tools/shots.mjs        # standard screenshots plus draw-call stats (--q=low --t=19:30 --off=... --seq=4)
```

## Known limits

- WebGPU has only been checked in code; the judges rendered with WebGL2 in software. Real-GPU frame rate is untested.
- The play area ends at the far sidewalks of the four outer streets with an invisible stop; past that is distant city only.
- No audio yet.
- Faces are stylised and read best at a few metres.
- At night the far city's windows read slightly grey.

## Credits

Textures: Poly Haven (CC0); see `public/assets/CREDITS.md` and `public/assets/tex/manifest.json`. Libraries: three.js (MIT), Rapier (Apache-2.0), esbuild (MIT). Some checklist ideas were borrowed with credit from Serion89/gamedev (MIT); see the root `RULEBOOK.md`.

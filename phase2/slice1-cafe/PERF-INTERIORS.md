# Interiors: performance before and after

**In short.** Walking into buildings costs little, and the cost does not grow with the number of buildings.
- **Draw calls and triangles.** An interior on screen adds 5 or 6 draw calls and 8,000 to 14,000 triangles. The budget is 10 calls and 30,000 triangles (DECISIONS rows 69, 70, 75).
- **Memory.** The JavaScript heap goes from about 111 MB on the street to at most 117 MB while walking through twelve interiors one after another. At most three interiors are ever loaded at once, and their geometry is about 1 MB.
- **Load time.** Loading the game takes as long as before (about 45 s here), because nothing indoors is built at load.
- **Life simulation.** Its step cost is the same with and without interiors in the world. The new life rules as a whole made a step about 9% slower (0.27 to 0.29 ms per 5-minute step).
- **What these numbers are.** They come from headless Chromium drawing in software, at well under one frame per second, so they are useful only for comparing before with after on this machine. They say nothing about frame rate on a real GPU.
- **The working café** (customers, props, speech; section below) adds no draw call. The café frame has about 22,000 more triangles, mostly the extra people. The heap is about 4 MB larger everywhere, from Friday's history in the life world. The life step is about a third slower (0.25 to 0.33 ms).
- **WebGPU.** WebGPU could not be measured headless: every WebGPU frame is blank, before and after. All numbers are WebGL2 (`?gl=1`).

## How it was measured

- **Tool:** `southpark/tools/perf-interiors.mjs`. It builds the game, opens it in Playwright's Chromium (default launch options, 1280×720, device scale 1), starts a new game with life seed 7 at "high" quality, and visits five fixed viewpoints. It samples 8 s of frames at each one and records frame time (median and 90th percentile), draw calls, triangles, texture and geometry memory, and the JS heap.
- **Before.** The game at commit 35d1eae (no interiors), built from a clean checkout of that commit. Only the measuring tool was copied in.
- **After.** The current working tree.
- **Which frames count.** A frame counts only if it drew something (draw calls > 0), and each scene's screenshot was looked at (the `perf/*.png` files). Headless WebGPU loses its device in the first frames ("A valid external Instance reference no longer exists"), so all its frames are blank, as `perf/*-webgpu-*.png` shows. Those are marked invalid in the JSON and left out of this report (DECISIONS row 73).
- **Heap.** The heap is read through the DevTools protocol after a forced garbage collection. `performance.memory` without special launch flags is rounded and refreshed rarely: it read 189.8 MB in every scene, before and after, so it is not used.
- **What the interiors themselves add.** At each viewpoint the tool reads one frame with interiors shown and the next with the interiors group hidden. People indoors are drawn by the people system, so they are not part of this difference.
- **Which code each run measured.** Run 2 includes this round's last look changes (partition colours, round clocks, the bigger atlas). The counter and reception desk were turned round after it (DECISIONS row 85). That moves no geometry in or out, so it costs nothing.
- **Runs.** Two complete runs were made of each build: run 1 (`perf/*-run1.json`, with the screenshots) and run 2 (`perf/before.json`, `perf/after.json`, with the exact heap and the shown/hidden difference). With 3 to 5 software frames per sample, frame time moves by 10 to 20% between runs of the same build. Both runs are given so the spread is visible.

## Scenes

| Scene | What the camera sees |
|---|---|
| street | Eye level on the north sidewalk of South Park St (the spawn point) |
| café windows | Across the sidewalk from Oval Park Café, looking at its windows. After: the café's inside is streamed in and seen through the glass |
| in café | Inside the café's front room, looking toward the counter |
| in flat | Inside the Delgados' flat, in the hall by the stairs |
| in office | Inside Halloran Properties' office, facing the street windows |

## Results (WebGL2, software rendering: compare only before with after)

| Scene | Build | Frame median, run 1 / run 2 (ms) | Draw calls | Triangles | Interiors add (calls / triangles) | JS heap (MB) | Textures (MB) | Geometry (MB) |
|---|---|---|---|---|---|---|---|---|
| street | before | 1,850 / 2,133 | 267 | 896,213 | – | 110.2 | 176.3 | 33.9 |
| street | after | 1,783 / 2,167 | 267 | 895,062 | (none loaded) | 110.9 | 180.9 | 35.0 |
| café windows | before | 1,683 / 1,950 | 256 | 712,322 | – | 110.1 | 176.3 | 33.9 |
| café windows | after | 1,717 / 1,917 | 261 | 745,439 | 6 / 11,760 | 112.6 | 180.9 | 35.0 |
| in café | after | 2,167 / 2,417 | 243 | 642,303 | 6 / 13,944 | 112.6 | 180.9 | 35.0 |
| in flat | after | 2,267 / 2,917 | 286 | 909,530 | 5 / 9,438 | 113.9 | 182.4 | 35.5 |
| in office | after | 2,367 / 2,000 | 296 | 921,505 | 5 / 8,126 | 113.3 | 182.4 | 35.5 |

The "before" build has no interiors, so it has no indoor scenes.

- **Load time** (page open to first playable frame): 44.4 s / 46.5 s before, 44.6 s / 45.3 s after. No change.
- **Texture memory** rises by 4.6 MB at the street. This is the decal atlas (menu, sign, photos, posters, notice board, clock), made once. It rises by another 1.5 MB the first time you stand indoors. The walls, floors and carpets have detail textures, which reach the GPU the first time something draws with them. GPU texture memory as counted by the game's budget check: 63.3 MB before, 65.1 MB after.
- **Draw calls in the whole frame** are higher in the flat and the office than on the street. That is because those cameras see more of the street through windows, not because of the interior. Hiding the interior at the same viewpoint removes only 5 calls.
- **Triangles at the café windows.** The whole frame goes up by 33,000 triangles there. 11,760 of them are the café's inside. The rest are the customers now visible through the glass, plus the usual change from one frame to the next as cars and people move.
- **Noise in the shown/hidden difference.** At the street, with nothing loaded, it still reads 4 calls and about 1,100 triangles. That is how much two frames differ on their own, so the real per-interior figures can be that much lower.

## Life simulation step cost

`life/tools/bench-step.mjs`: two game days in 5-minute steps (576 steps) from the slice's start, seed 7, best of three. It runs the scenario as shipped, and again with every building's interior description removed. Node v22, no view.

| Build | Run | With interiors (ms per step) | Without interiors (ms per step) |
|---|---|---|---|
| before (no interiors exist) | run 1 | 0.259 | 0.268 |
| before | run 2 | 0.277 | 0.266 |
| after | run 1 | 0.299 | 0.290 |
| after | run 2 | 0.316 | 0.339 |
| before | 5 more runs: median (range) | 0.266 (0.260–0.319) | 0.265 (0.255–0.350) |
| after | 5 more runs: median (range) | 0.290 (0.285–0.297) | 0.291 (0.290–0.297) |

- **With and without interiors.** In the after build they are the same: 0.290 against 0.291 ms per step over five runs. The worst single step is 2–4 ms either way.
- **After against before.** The after build is about 0.025 ms per step (9%) slower than the before build, whether or not interiors are present. So the cost is not the interiors. Most likely it is the life core's other new rules (buying, access, objects, witnesses), which are checked on every step either way (not profiled). Two game days still simulate in about 0.17 s. The simulation never needs an interior to be drawn or loaded: rooms come from the same facts the view uses, through a capped cache.

## Memory while streaming through interiors

The `--stream` pass enters, one after another, the six story places and six generated buildings on Brannan St, then walks back out to the street. Run 2:

| After entering | JS heap (MB) | Interiors loaded | Their triangles | Furniture boxes | Build time (ms) |
|---|---|---|---|---|---|
| café | 114.6 | 2 | 3,654 | 1,307 | 8.8 |
| Delgados' flat | 114.7 | 2 | 6,006 | 1,332 | 11.4 |
| Eleanor's flat | 115.0 | 2 | 7,692 | 898 | 26.1 |
| Errandly (across Bryant) | 116.0 | 1 | 3,654 | 2,085 | 15.6 |
| Halloran Properties | 115.4 | 1 | 1,494 | 423 | 6.7 |
| Pixelvault | 115.3 | 1 | 3,724 | 2,979 | 17.8 |
| Brannan 1 (generated) | 116.4 | 1 | 5,358 | 2,661 | 45.3 |
| Brannan 2 (generated) | 115.6 | 2 | 7,502 | 3,588 | 12.0 |
| Brannan 3 (generated) | 116.7 | 3 | 11,122 | 4,448 | 19.9 |
| Brannan 4 (generated) | 115.4 | 2 | 4,234 | 987 | 3.9 |
| Brannan 5 (generated) | 115.5 | 2 | 2,046 | 1,330 | 10.5 |
| Brannan 6 (generated) | 114.9 | 3 | 2,682 | 1,503 | 4.8 |
| back on the street | 114.6 | 0 | 0 | 0 | – |

- **Loaded interiors.** Never more than three (the pool), and their triangles stay far under the 120,000 budget. Leaving the last building drops everything.
- **Heap.** It stays within 6 MB of the street figure throughout. After the walk it is 3.7 MB above where it started. That is the cache of generated interior descriptions (most recently used, capped at 48) and the per-building facts. Both are bounded and do not grow with the size of the city.
- **Geometry memory** rose from 35.5 to 43.7 MB at the Errandly step and stayed there. That step travels to Bryant St, and it is street geometry for that area. Interior geometry is at most about 1.2 MB, for three interiors with 22,000 vertices.
- **Indoor paths.** They are built when needed. The cache held one grid at a time here (it holds up to 8).

## The working café (30 Dec 2026, DECISIONS rows 86–96)

Customers now queue, pay, collect and sit as bodies; servers reach and hand over; cups, money, trays and the till drawer are drawn; speech labels show what people say. Same tool, same machine, WebGL2, one run each: `perf/before-immersive.json` (commit 7c201e7 checked out clean) and `perf/after-immersive.json` (this working tree).

| Scene | Build | Frame median (ms) | Draw calls | Triangles | Interiors add (calls / triangles) | People indoors | JS heap (MB) | Textures (MB) | Geometry (MB) |
|---|---|---|---|---|---|---|---|---|---|
| street | before | 1,750 | 267 | 895,062 | (none loaded) | 0 | 110.9 | 180.9 | 35.0 |
| street | after | 1,617 | 267 | 895,062 | (none loaded) | 0 | 115.0 | 180.1 | 35.0 |
| café windows | before | 1,567 | 260 | 745,263 | 4 / 10,788 | 5 | 112.9 | 180.9 | 35.0 |
| café windows | after | 1,550 | 262 | 762,007 | 6 / 12,998 | 9 | 116.2 | 180.1 | 35.0 |
| in café | before | 1,767 | 243 | 636,987 | 6 / 12,902 | 5 | 112.8 | 182.4 | 35.5 |
| in café | after | 1,783 | 243 | 658,847 | 6 / 18,286 | 9 | 117.1 | 180.1 | 35.0 |
| in flat | before | 2,750 | 286 | 907,602 | 5 / 9,438 | 0 | 113.6 | 182.4 | 35.5 |
| in flat | after | 2,067 | 286 | 909,168 | 5 / 9,438 | 0 | 117.7 | 182.5 | 35.5 |
| in office | before | 1,633 | 296 | 920,593 | 5 / 5,992 | 0 | 113.7 | 182.4 | 35.5 |
| in office | after | 2,400 | 296 | 919,461 | 5 / 6,712 | 1 | 118.3 | 182.5 | 35.5 |

- **Draw calls in the café: unchanged** (243, and the interior still adds 6). Props are extra instances of the furniture's box mesh, placed after the furniture (at most 96), and only that range is uploaded each frame; speech labels are HUD text, not geometry.
- **Triangles in the café: +21,900 for the whole frame.** Most of it is people: 9 bodies indoors instead of 5, because customers now queue and wait at the counter as well as sit. The shown/hidden difference for the interior rose from 12,900 to 18,300, still under the 30,000 budget; that figure also moves by a few thousand between two frames when people walk.
- **JS heap: +4.1 to +4.6 MB in every scene, the street included,** so it is not the interior view. It is the life world now holding Friday's real history: about 360 sales, their visits and the day's events made by the prelude (row 90).
- **Frame time** moved by −8% to +47% across scenes with no pattern (the flat got faster, the office slower, the café is the same). With 2–3 software frames per sample this is within the run-to-run spread noted above; nothing here is measured on a GPU.
- **Load time** 40.1 s before, 40.0 s after. Creating the world now also simulates Friday up to 16:30, which costs about 150 ms in node.
- **Life step:** `bench-step.mjs`, five runs each, idle machine. Before: 0.24–0.26 ms per 5-minute step with or without interiors. After: 0.31–0.35 ms as shipped, 0.27–0.30 ms with interiors removed. Per-visit trade (each customer planned, assigned, seated and settled; small talk and overhearing at the tables) costs about 0.08 ms a step, about a third more. Two game days still simulate in about 0.2 s.

## Files

- `perf/before.json`, `perf/after.json`: run 2 (exact heap, interiors shown/hidden, streaming pass).
- `perf/before-run1.json`, `perf/after-run1.json`: run 1.
- `perf/*-webgl2-*.png`: the run 1 frame for each scene, each checked by eye.
- `perf/*-webgpu-*.png`: blank, kept to show why WebGPU is not reported.
- `perf/before-immersive.json`, `perf/after-immersive.json`: the working café comparison (WebGL2, one run each).
- To repeat: from `southpark/`, `node tools/perf-interiors.mjs --label=after --backends=webgl2 --stream --shots`. For "before", copy the tool into a checkout of 35d1eae and run it with `--label=before`.

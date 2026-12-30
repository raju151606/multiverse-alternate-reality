# Game-making references (reference only)

**Rule from Raju, Dec 30, 2026: these are reference material. Before any of them is used in the build, ask Raju first.**

These are 12 skills from [awesome-gamedev-agent-skills](https://github.com/gamedev-skills/awesome-gamedev-agent-skills), picked for a light browser game built with three.js and WebGPU. Why these 12: see the doc "Game-making techniques for Multiverse, and where to learn them".

They sit here, outside any tool's skills folder, so coding tools don't pick them up on their own. Don't move them into `.claude/skills`, `.agents/skills` or a similar folder without Raju's yes.

| Reference | What it could help with, after Raju's yes |
| --- | --- |
| [threejs-scene-setup](threejs-scene-setup/REFERENCE.md) | Setting up the three.js renderer (including WebGPU), the drawing loop and resizing. |
| [threejs-gltf-loading](threejs-gltf-loading/REFERENCE.md) | Use when loading 3D models for the South Park block: compress models (Draco or Meshopt) and textures (KTX2) so the game downloads fast, and use InstancedMesh for repeated street objects (lamp posts, parking meters, windows) to cut draw calls. |
| [threejs-materials-lighting](threejs-materials-lighting/REFERENCE.md) | Use for the sky light, shadows and materials layers of RULEBOOK section 7a. |
| [web-game-playtest](web-game-playtest/REFERENCE.md) | Use for the judges' automatic replays of the browser build: real keys and clicks, screenshots from the same spots, and a check for browser errors. |
| [performance-optimization](performance-optimization/REFERENCE.md) | The method holds for us: 60 fps means 16.7 ms per frame, measure first, fix the single biggest cost, measure again. |
| [physics-tuning](physics-tuning/REFERENCE.md) | Use for the fixed time step, which also keeps our simulation core separate from drawing, and for stopping fast objects passing through walls. |
| [game-ai](game-ai/REFERENCE.md) | Use for how people and cars on the block choose what to do and find their way (A*). |
| [procedural-gen](procedural-gen/REFERENCE.md) | Use the seeded-random parts so the same world comes back every time, which our deterministic simulation core needs. |
| [save-systems](save-systems/REFERENCE.md) | Use for what to save, autosave, and saves that survive a crash or an update (life progress, debt clock, jail time, timeline branches). |
| [camera-systems](camera-systems/REFERENCE.md) | Use for the third-person and first-person views of the explorable 3D world. |
| [game-visuals](game-visuals/REFERENCE.md) | Use to turn plain requests (wet streets, morning fog over South Park, neon signs) into lighting and effects that suit the player's device. |
| [shader-programming](shader-programming/REFERENCE.md) | Explains how screen effects work, in GLSL. |

## Source and licence

- Source: gamedev-skills/awesome-gamedev-agent-skills, commit `87a50afff22be42be0deb8f60c85fac1189794e4`, copied on 2026-12-30.
- Licence: Apache 2.0. The original `LICENSE` and `NOTICE` are kept in this folder; keep them with any part you copy elsewhere.

## What was changed

- Each `SKILL.md` was renamed to `REFERENCE.md`.
- Each skill's header (name and description used by coding tools) was turned into a plain "Original description" line.
- A note at the top of each `REFERENCE.md` says it is reference only and how it applies to Multiverse.
- Left out: `agents/openai.yaml` in `web-game-playtest` and `game-visuals` (settings for one coding app).
- Everything else, including the files under `references/`, `scripts/` and `assets/`, is unchanged.
- Links in the text to other skills of the original library point to skills that are not copied here.

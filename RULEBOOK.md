# Multiverse rulebook

Rules for every scene, area or block we build in Multiverse. Each scene also has its own rulebook with sizes, map, file owners and budget (the first is [`southpark/RULEBOOK.md`](southpark/RULEBOOK.md)). If the two disagree, the scene rulebook wins on scene details, and this one wins on method.

## Rule 1: The layer method (how every scene reaches its quality)

We never jump straight to "finished", and we never copy another project's checklist. Every scene goes through these five steps.

1. **List what the scene actually contains.** Before any building, write down what is really there in that place and year: ground and streets, buildings and their materials, glass and signs, vehicles, people, plants, water, weather, light across the day, sounds of the era, and small things that move. Use research and reference (photos, maps, period sources), not a generic city list.
2. **Turn that list into the scene's own quality layers.** Each layer is one visible quality that a player would notice if it were missing, for example "wet January streets" or "lights that glow". Write each layer as one line in plain words: what it means *in this scene*, and who owns it. Take ideas from references (such as the floating-island video's ten layers) only where they fit the scene. Change or drop the rest, and add what this scene needs that the reference didn't.
3. **Start from a rough draft.** Block out the whole scene quickly in grey shapes at the right scale, so the layout, sizes and camera can be checked. This draft is the **baseline**, and none of it may survive in the finished scene.
4. **Add the layers one at a time.** Build each layer on top of the last. After each one, take the standard screenshots and check that it adds what it promised, without breaking the earlier layers or the performance budget.
   How each layer is added (the review loop, adapted from Serion89/gamedev, see Credits):
   - **See it.** Run the real build and take pictures from the fixed cameras. Never judge from code alone.
   - **Name the fault in plain words** ("the wall is one flat colour", "the trees look like lollipops").
   - **Pick the smallest change with the largest effect.** For looks, the order is light, then materials, then shapes, then dressing, then post-processing. For speed, measure first, then take the largest cost first.
   - **Change one thing** at a time, keeping the old version so both can be compared.
   - **Prove it** with the same cameras before and after (`shots/before`, `shots/after`), plus frame time in ms at the same places. If there is no gain, take the change out and write down that it failed.
   - **Optimisation pass, always**, even after pure looks work: report triangles, draw calls and ms before and after.
   - **Regression round**: look next to the change for new faults (floating, clipping, blocked paths, unreadable text).
   - **Log** the decision, the reason and the measured number in the scene's `DECISIONS.md`.
5. **Judges tick every layer before the scene passes.** For each layer, a judge says *present and convincing*, or not, from the screenshots, and checks the code against the scene rulebook. A scene, or a part of one, passes only when every layer that applies is ticked. Anything that still looks like the baseline (flat boxes, stretched or untextured surfaces, lollipop trees, hard flat shadows, dead lights, things from the wrong year) is sent back with a numbered list of fixes.

**Ground rules for every layer:**
- **Don't stack effects to hide weak basics.** Bloom, grain and fog over flat materials look worse. Light, materials and shape come first.
- **"Optimise without loss" means removing only work nobody can see.** Lowering resolution, distance, texture size or an effect is a quality setting. It belongs in a lower preset, never silently in the highest.
- **The low preset is a designed look:** the same mood and readability, with fewer shadow casters, lights, samples and pixels.
- **Text in the world** (signs, posters, notes) must look made by a person of that place and time: the right hand, material, wear and spelling, and a reason to exist.
- **Report honestly:** real numbers even when the gain is small, never "the best possible" or "fully optimised", and say what was not checked (other hardware, long play, night).

**Where it is written down:** each scene rulebook has a "quality layers" section holding that scene's list, owners and judging notes. The first worked example is South Park, San Francisco, January 2000: [`southpark/RULEBOOK.md` §7a](southpark/RULEBOOK.md), with 15 layers.

## Rule 2: Light, but as good as it gets

As light as possible, and as close to a modern open-world game as the browser allows. Spend weight (download size, draw calls, frame time) only where it buys visible quality. Every scene states its own budget, and judges enforce it.

## Rule 3: The simulation stays separate

The world's people, traffic, money, time and events run as plain code with no graphics, which can be tested without a screen. The visuals only read the simulation's state and never change it. This keeps a later desktop version (for example in Unreal or Godot) possible without starting over.

## Rule 4: Team roles

A **coordinator** writes the scene rulebook, routes work, and commits. **Builders** each own one part (for example roads, buildings, cars, people, textures, finishing) and edit only their own files. **Judges** only review: two or three per phase, each with a different lens (vision and look, engineering and budget, player experience). They send each part back until it passes.

## Rule 5: Assets and honesty

Only use assets we made, or that are CC0 or public domain, and credit every third-party asset in the scene's `CREDITS.md`. No copied game assets, and nothing paid without the user's yes.

**Real names:** as the design doc ("Multiverse: how the game plays", section "Who you play") decides, early versions use the real names of people and companies as they were at that time, so players recognise them. Later versions rename them to made-up ones. To keep that switch easy, every real name a scene uses lives in one names file (for South Park, `southpark/src/sim/names.mjs`) and is looked up by key, never typed straight into geometry or textures.

## Rule 6: Sound

Sound comes in a later phase, but these rules hold from the start (adapted from Serion89/gamedev):
- **Real recordings only**: CC0 or public domain unless the user says otherwise, with a credit for each file. Never generate noise, beeps or synthetic clicks as game sounds. If no recording fits, leave the sound out and say which one is missing.
- **One file per event**, fired on the matching animation or sim event. Use at least 3–4 takes (round robin) for anything heard often, with small random pitch and level changes. Ambience loops longer than 30 s, cross-faded.
- **Mix order**: voice, then danger, then what the player does, then ambience, then music. Duck the lower ones rather than raising the upper ones. Hold one loudness target with true peak below −1 dBTP, and give separate sliders for master, music, effects and voice.
- **Claude cannot hear.** It measures (clipping, loudness, clicks, loop seams, sync under 30 ms) and then asks the user to listen with headphones and with speakers, naming exactly what to judge.

## Credits

The review loop, the ground rules above, the judges' checklist ideas in each scene rulebook, and Rule 6 are adapted from **Serion89/gamedev** (https://github.com/Serion89/gamedev, MIT License, © 2026 Sahil Bhatt), a Claude Code skill for game graphics, animation, sound and performance. We read it as a reference and adapted its engine-neutral parts to our three.js/WebGPU build. It is not installed as a skill, and its Godot and Unity scripts are not used.

# Multiverse rulebook

Rules for every scene, area or block we build in Multiverse. Each scene also has its own rulebook with sizes, map, file owners and budget (the first is [`southpark/RULEBOOK.md`](southpark/RULEBOOK.md)). If the two disagree, the scene rulebook wins on scene details, and this one wins on method.

## Rule 1: The layer method (how every scene reaches its quality)

We never jump straight to "finished", and we never copy another project's checklist. Every scene goes through these five steps.

1. **List what the scene actually contains.** Before any building, write down what is really there in that place and year: ground and streets, buildings and their materials, glass and signs, vehicles, people, plants, water, weather, light across the day, sounds of the era, and small things that move. Use research and reference (photos, maps, period sources), not a generic city list.
2. **Turn that list into the scene's own quality layers.** Each layer is one visible quality that a player would notice if it were missing, for example "wet January streets" or "lights that glow". Write each layer as one line in plain words: what it means *in this scene*, and who owns it. Take ideas from references (such as the floating-island video's ten layers) only where they fit the scene. Change or drop the rest, and add what this scene needs that the reference didn't.
3. **Start from a rough draft.** Block out the whole scene quickly in grey shapes at the right scale, so the layout, sizes and camera can be checked. This draft is the **baseline**, and none of it may survive in the finished scene.
4. **Add the layers one at a time.** Build each layer on top of the last. After each one, take the standard screenshots and check that it adds what it promised, without breaking the earlier layers or the performance budget.
5. **Judges tick every layer before the scene passes.** For each layer, a judge says *present and convincing*, or not, from the screenshots, and checks the code against the scene rulebook. A scene, or a part of one, passes only when every layer that applies is ticked. Anything that still looks like the baseline (flat boxes, stretched or untextured surfaces, lollipop trees, hard flat shadows, dead lights, things from the wrong year) is sent back with a numbered list of fixes.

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

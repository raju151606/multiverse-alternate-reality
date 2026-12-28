# Decisions (Godot build)

| Date | Layer/Part | Decision | Why | Cost |
|---|---|---|---|---|
| 2026-12-28 | all | Godot 4.8 stable; Forward+ on desktop, Compatibility on web; sim ported to GDScript with a bit-identical RNG and layout parity test | Raju asked for a Godot rebuild to compare memory with the three.js build | — |
| 2026-12-28 | finishing | One sky shader drives the background and the radiance map that lights the scene; desaturated, scaled with the sun, carries the night fill (no hemisphere light) | same look as three.js with 0 extra lights | +1 radiance map (128 high, 64 low) |
| 2026-12-28 | finishing | Sun shadows: 2048 atlas on every tier, 4 splits/160 m high, 2 splits/100 m low | §2 ruling; Godot fits the camera | ~16 MB |
| 2026-12-28 | finishing | Light energy = three.js intensity ÷ π | matches three's Lambert scale | — |
| 2026-12-28 | finishing | Compatibility ambient = 35% sky + 65% a colour from the same sky keys | night was black there with sky ambient alone | — |
| 2026-12-28 | finishing | No god rays or grain | not built into Godot; a custom post pass costs draws and memory | look |

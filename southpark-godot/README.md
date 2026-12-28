# South Park, San Francisco, January 2000: the Godot version

This is the same city block as `../southpark/` (the three.js browser version), rebuilt in Godot 4.8 so the two can be compared, above all for memory. It has the same layout, the same cars and people doing the same things, the same textures and the same look, judged by the same judges. The browser version is unchanged.

The memory comparison, in plain words, is in [MEMORY-COMPARISON.md](MEMORY-COMPARISON.md).

## Run it

**Easiest: from the Godot editor**

1. Download Godot 4.8 (standard, not .NET) from godotengine.org. It is free, about 60 MB, and needs no installer.
2. Open it, choose **Import**, and pick `southpark-godot/project.godot`.
3. The first import takes a minute or two while it compresses the textures.
4. Press **F5** (Play).

**As a finished app or a browser page**

Install the export templates once: in the editor, choose **Editor → Manage Export Templates → Download**. Then either export from **Project → Export**, or run:

```sh
godot --headless --path southpark-godot --export-release Windows   # or Linux, macOS, Web
```

The builds go to `southpark-godot/export/`:

| Build | Size | What it is |
|---|---|---|
| Windows | 135 MB | `southpark2000.exe` |
| macOS | 75 MB | zip |
| Linux | 107 MB | `southpark2000.x86_64` |
| Web | 66 MB | a folder |

To play the web build, serve its folder and open it in Chrome or Edge:

```sh
node southpark/tools/serve.mjs southpark-godot/export/web 8081
```

Then open http://localhost:8081.

## Controls and options

The controls are the same as the browser version: WASD to walk, Shift to run, drag to look, wheel to zoom, T for fast time, Q to cycle quality (you keep your place), H to hide the HUD, F1 for help.

Options go after `--` on the command line, for example `godot --path southpark-godot -- --q=low --t=19:30`. On the web build they go in the address, for example `?q=low&t=19:30`.

| Option | Meaning |
|---|---|
| `q=low\|medium\|high` | quality |
| `t=HH:MM` | start time |
| `seed=N` | world seed |
| `cam=<name>` | fixed camera |
| `off=a,b` | switch parts off (`roads`, `buildings`, `cars`, `people`, `finishing`, `textures`, `qm`) |

## How it is built

- **`sim/`**: the world simulation in GDScript, ported line by line from the JavaScript. The random numbers are bit-identical, and the layout, parked cars and the first seconds of traffic match the JavaScript to a millionth of a metre (`test/`). It has no nodes, no clock and no unseeded random numbers.
- **`view/`**: one script per part (textures, roads, buildings, cars, people, finishing), all built in code, with no model files.
- **Renderers:** Forward+ for desktop. Compatibility (OpenGL / WebGL2) for the web, and as a desktop fallback.
- **Rules:** [RULEBOOK-GODOT.md](RULEBOOK-GODOT.md). **Decisions and their costs:** [DECISIONS.md](DECISIONS.md).

## Tools

| Command | What it does |
|---|---|
| `godot --headless --path southpark-godot -s res://test/run_tests.gd` | runs the 30 tests: sim parity, traffic, pedestrians, leaks |
| `bash southpark-godot/tools/shots.sh [cams] [--t=19:30] [--q=low] [--gl]` | takes screenshots, with draw calls and memory in JSON |
| `node southpark-godot/tools/memory.mjs --baseline` | runs the memory comparison against the browser version (same scripted walk, empty-scene baselines) |

## Known differences from the browser version

- Godot has no built-in sun rays or film grain, so they are left out.
- Water mirrors a dim tone of its own, because Godot has no screen-space reflections on transparent surfaces.
- In the Compatibility renderer, car paint has no real clear coat, so a stand-in reflection is used.
- The sim runs in GDScript, about 3 ms a step against about 1 ms in JavaScript: about a fifth of a frame.
- Shop interiors use the 3D room on low too, where the browser version drew a flat picture.

## Credits

Textures are CC0 from Poly Haven (see `assets/textures/CREDITS.md`). Everything else is our own code.

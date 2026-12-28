# Multiverse

## South Park, San Francisco, January 2000 (3D, in progress)

One city block of SoMa, playable in the browser with WebGPU/three.js: traffic, pedestrians, the real sun, and dusk turning into night. See [southpark/README.md](southpark/README.md) to build and run it.

The same block is also rebuilt in Godot 4.8, for desktop and web, to compare memory with the browser version. See [southpark-godot/README.md](southpark-godot/README.md), and [southpark-godot/MEMORY-COMPARISON.md](southpark-godot/MEMORY-COMPARISON.md) for the comparison in plain words.

The shared rulebook for every Multiverse scene is [RULEBOOK.md](RULEBOOK.md).

---

## Amaltas Lane (2D prototype)

A top-down life simulation prototype set in a fictional Delhi neighbourhood during January 1–7, 2007. You inhabit one person while neighbours walk their routes, go to work, and make offers on their own schedules.

## Play offline

Download [Multiverse.html](https://raw.githubusercontent.com/raju151606/multiverse-alternate-reality/main/Multiverse.html), save it as an HTML file, and open the saved file in a current desktop browser. It is self-contained. There is no installation, HTTP server, game account, or AI service. The external links in historical notices are optional.

- **WASD / arrow keys** walk. You can also click the ground to walk there, or click a doorway or person to approach and interact. Touch devices have directional controls.
- **E** uses the prompt for a nearby person, door, or object.
- **L** switches lives. **T** waits or schedules a routine and starts or stops fast-forward. **J** opens your pocket, where you can read notes, call contacts, and fork or compare timelines.
- A branch stores its simulation state and the character's physical location in the browser when local saves are available.

Try a referral with Neha near Batra & Co., a depot shift or shipment in the market, or documenting a complaint at the Ward Office. The bank transfers money between your cash and account. The public square and chai stall are open to all lives. Enter Home to eat, rest, or make a call.

## Source

The neighbourhood and interiors are procedural Canvas 2D art. The simulation is deterministic and runs locally. A build script combines the source and shell into the offline file.

```sh
node game/build.mjs
```

This slice uses fictional playable characters and local institutions, with optional sourced historical notices. It models a week of local activity. It does not simulate the rest of civilization.

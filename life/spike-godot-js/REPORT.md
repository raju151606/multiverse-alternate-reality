# Spike: one JavaScript simulation core in the browser, Godot Web and Godot desktop

Date: 2026-12-28. Everything lives in `life/spike-godot-js/`. Nothing in `southpark/`,
`southpark-godot/` or the rest of `life/` was changed. Nothing was committed.

## Short answer

**Yes, it works where it could be tested.** The same JavaScript file gave the same result
(hash `bd8dc2d8`, 4974 events after 10,000 steps from seed 42) in:

- Node 22 (V8)
- headless Chromium 159 (V8)
- the Godot 4.8 **Web** export, through `JavaScriptBridge` (browser's own JS engine)
- the Godot 4.8 **Linux** export, through the **QuickJS-ng** JavaScript engine in a small GDExtension

The **Windows** and **macOS** exports were built and contain the JS engine library, but
neither could be run here: Wine is installed but crashes before it can start any program,
and macOS cannot run in this cloud machine. A macOS zip is ready for the owner to test.

The best-known "JavaScript for Godot" add-on, **GodotJS**, was **not** used: it is an engine
module, not a plug-in, so it needs a custom-compiled Godot, and its newest release targets
Godot 4.6.1, not 4.8 (details below). Instead the spike uses QuickJS-ng (the JS engine that
GodotJS itself can use) wrapped in a 60-line GDExtension built with the official godot-cpp.

## What was tried

1. **Test core** `core/core.mjs` (87 lines, no dependencies): mulberry32 RNG (same as
   `southpark/src/sim/rng.mjs`), 50 people with integer money and mood, one random trade per
   step, 5% wage chance, 0.5% windfall chance, a tax every 100 steps, an append-only event log,
   and `hash(state)` = FNV-1a over canonical JSON (sorted keys). All state is integers; the only
   floats are RNG outputs `k / 2^32`, which are exact. `core/core.bundle.js` is the same code as
   one classic script (esbuild IIFE, 3.7 KB) that sets `globalThis.SpikeCore`.
2. **Reference**: `ref/node-ref.mjs` and `ref/chromium-ref.cjs` → `bd8dc2d8`, 4974 events,
   total money 60386. ESM and bundle give the same answer.
3. **Choosing the add-on** (only official repositories, via git):
   - GodotJS (`github.com/godotjs/GodotJS`): rejected for now, see next section.
   - Building a small GDExtension around QuickJS-ng with godot-cpp: chosen. It is small, runs
     on stock Godot 4.8 with the stock export templates, and needs no engine changes.
4. **GDExtension** `ext/src/quickjs_host.{h,cpp}`: class `QuickJSHost` (RefCounted) with
   `eval(code, filename) -> String`, `memory_usage() -> Dictionary`, `engine_version()`.
   One JS runtime per instance, 256 MB memory limit, 1 MB stack limit, **no Godot API exposed
   to JS** (JS can only compute and return strings). Built with SCons and a build profile
   (only the few Godot classes godot-cpp needs) so each platform builds in 30-70 s:
   - Linux x86_64: system g++.
   - Windows x86_64: MinGW-w64 from Ubuntu apt. The DLL only imports `KERNEL32.dll` and `msvcrt.dll`.
   - macOS arm64: cross-compiled on Linux with Zig's bundled clang (PyPI package `ziglang` 0.17.1)
     posing as osxcross (`tools/zig-osxcross/`). No Apple SDK used. Imports only `libSystem`.
5. **Godot project** `godot/` (throwaway): `main.gd` loads `core.bundle.js`; on Web it uses
   `JavaScriptBridge.eval`, on desktop it uses `QuickJSHost`. It runs the test 3 times, also
   runs a GDScript port of the same core (`core_port.gd`, for alternative ii), shows the
   result on screen, writes `spike-result.txt` next to the app, and quits when headless.
6. **Exports** with the stock 4.8 templates (Linux, Windows, macOS ad-hoc signed, Web nothreads).
   All four exported without errors. The Web export warns that there is no wasm build of the
   extension; that is expected, because Web uses the browser's JS engine instead.
7. **Wine**: installed from Ubuntu apt (`wine64`, then `wine` + `wine32:i386`, which required
   adding the i386 architecture). Wine 9.0 crashes immediately here (`free(): invalid pointer`
   for 64-bit, segfault in libc for 32-bit), even for `wine cmd /c echo hi`. So the Windows
   build was **not run**. I did not try to work around this further.

## The add-on(s) used, with versions and licences

| Component | Version | Source | Licence | Its own dependencies |
|---|---|---|---|---|
| QuickJS-ng (JS engine) | v0.19.0 (tag, commit 1be9d97) | github.com/quickjs-ng/quickjs | MIT | none beyond the C library (C11); files used: quickjs.c, libregexp.c, libunicode.c, dtoa.c + headers |
| godot-cpp (official C++ bindings) | 10.0.1-stable (commit 7d69bf2), `api_version=4.8` | github.com/godotengine/godot-cpp | MIT | C++17 compiler, Python 3 + SCons to build |
| QuickJSHost GDExtension (written in this spike) | spike | `ext/src/` | ours | the two above |
| Build tools only (not shipped) | SCons (PyPI), Zig 0.17.1 (PyPI `ziglang`, MIT), MinGW-w64 GCC (apt, GPL tools; runtime exception), esbuild (already in southpark/node_modules) | | | |

GodotJS, recorded because it was the first candidate:

| | |
|---|---|
| Name | GodotJS (godotjs/GodotJS) |
| Latest tag seen | `v1.1.0.beta1-4.6.1` (earlier: `v1.0.0`) - built for **Godot 4.6.1** |
| Licence | MIT (Copyright 2024 huliangjie) |
| Form | **Godot engine module** (`config.py`, `SCsub`, `register_types.cpp`): must be compiled into the engine, not dropped into a project |
| JS engines | V8 (default, prebuilt download), QuickJS, QuickJS-ng, JavaScriptCore (Apple), or the browser's JS on Web |
| Engine module deps | Godot `regex` module; TypeScript tooling (npm/pnpm) for the typings |

Why not GodotJS now: using it means replacing the stock Godot 4.8 editor and **all** export
templates (Linux, Windows, macOS, Web) with versions compiled from source with the module,
and its current release is for 4.6.1. Building macOS templates needs Apple's SDK, and Web
templates need Emscripten. That is a change of the game's toolchain, which the owner said not
to do before viability is shown. It also gives much more than needed (full scripting
language integration) when the requirement is "run one pure simulation file".

Note: the GitHub releases web page and API for GodotJS were refused by this session's network
policy (HTTP 403). I did not work around it; tag names and source were read with plain `git`
from the official repository, which was allowed. So release asset names/sizes were not checked.

## Results

Expected everywhere: hash `bd8dc2d8`, 4974 events, total money 60386.
"Time" = one run of 10,000 steps plus the final hash, as measured inside that host
(3-5 runs; this is a shared 4-core cloud VM, so times vary by about +-30%).

| Target | Exported | Tested where | Hash matches | Time per 10k steps | Memory added |
|---|---|---|---|---|---|
| Node 22 (reference) | n/a | native Linux | yes | 15-36 ms | +381 KB JS heap with the 10k-step state alive |
| Chromium 159 (reference) | n/a | headless browser on Linux | yes | 36 ms | (not measured separately) |
| Godot 4.8 **Web** (nothreads) | yes | headless Chromium on Linux (real Godot web build, WebGL via SwiftShader) | **yes**, 3/3 runs | 13-31 ms | +0 bytes of engine (uses the browser's JS); JS heap +~4 MB during the test (Chromium counter, includes garbage; GC-noisy) |
| Godot 4.8 **Linux** x86_64 | yes, `.so` next to the binary | **native Linux** (headless, and also with a window under Xvfb) | **yes**, 3/3 runs, 4 launches | 92-160 ms (QuickJS is an interpreter, ~5x slower than V8) | +1.43 MB library on disk; QuickJS heap 118 KB idle, 1.08 MB with the 10k-step state alive; process RSS +2.4 MB |
| Godot 4.8 **Windows** x86_64 | yes, `.dll` next to the `.exe` (export checks: DLL present, exports `quickjs_host_init`, bundle inside the exe) | **not tested** (Wine installed but crashes on any program here; no Windows machine) | unknown | unknown | +2.46 MB library on disk |
| Godot 4.8 **macOS** (universal app, ad-hoc signed) | yes, framework in `Contents/Frameworks`, signed by Godot's built-in ad-hoc signer | **not tested** (needs the owner's Mac) | unknown | unknown | +1.46 MB library (arm64 only) |
| GDScript port (for comparison) | inside all builds above | native Linux / browser | yes on both | 93-134 ms Linux, 368 ms Web | none (no extra library) |

Repeat runs inside one process always gave the same hash (determinism within a host), and
all hosts that ran gave the same hash (determinism across V8 and QuickJS).

## Risks and open points

1. **Windows and macOS are unproven.** They are exported correctly as far as can be checked
   from Linux, but nothing has executed there. The macOS library was cross-compiled with Zig,
   which is less common than Xcode; code signing was done by Godot's ad-hoc signer and could not
   be verified with Apple's `codesign` here.
2. **macOS library is arm64 only.** Intel Macs would open the app but fail to load the engine.
   A universal library is possible (build x86_64 too and merge with `lipo`) but was not done.
3. **Determinism depends on discipline in the core.** It worked because the core uses integers
   and exact RNG values. Math functions like `Math.sin`, `Math.exp`, `Math.pow` with fractions
   may differ in the last bit between V8 and QuickJS. Also avoid `Date`, `Intl`/locale
   functions, `Math.random`, and relying on unsorted object iteration of numeric-like keys.
   A golden-hash test on every host is the safety net.
4. **Speed on desktop**: QuickJS ran 10k steps in ~0.1 s, roughly 5x slower than V8 and about
   the same as the GDScript port. Fine for a life sim ticking a few times a second; a much
   bigger core would need measuring.
5. **Editor quirk**: the first `godot --import` of the project after adding the extension
   aborts at exit (code 134) after finishing its work; the second run is clean. Likely because
   only a release build of the library exists and the editor loads it as its debug library.
   A proper `template_debug`/`editor` build would probably fix it; not investigated.
6. **Two JS engines** (V8 on Web, QuickJS on desktop) means two engines to trust. The parity
   test above covers the features used; new language features in the core should be checked
   against QuickJS-ng (it supports ES2023+, but not everything V8 has).
7. **Maintenance**: we would own ~60 lines of C++ plus a build for three platforms (godot-cpp
   and QuickJS-ng are both active, MIT). GodotJS would be less of our code but a custom engine.
8. Machine changes made for this spike (outside the repo): apt packages
   `g++-mingw-w64-x86-64`, `wine64`, `wine`, `wine32:i386` (and the i386 architecture was added);
   pip packages `scons`, `ziglang`. Wine can be removed since it does not work here.

## Alternatives, if the add-on route is rejected

| | (i) separate JS process (Node or QuickJS `qjs`) talking to Godot | (ii) GDScript port + parity tests | (iii) core in C or Rust, compiled native + wasm |
|---|---|---|---|
| Determinism | Same as the engine used (Node = V8 = same as browser). Good. | Proven here: same hash on Linux and Web. Needs care with int32 maths (`imul`, `>>>`) and exact JSON for the hash. Good if tested. | Very good with integer maths; one compiled codebase. |
| Web | Not possible (a web page cannot start processes); Web would still use the browser JS, so you still have two paths | Works (368 ms per 10k steps in the browser, slower but OK) | wasm in browser and three.js; Godot Web needs a GDExtension-enabled web template or a JavaScriptBridge call into the wasm |
| Effort | Medium: process launch, pipes/JSON protocol, packaging a runtime per OS, macOS signing/notarising of a helper binary | Low per feature, but **every rule is written twice** (JS for three.js, GDScript for Godot) and must be kept in sync forever. The street sim already works this way. | High: rewrite the core, bindings for JS (wasm) and Godot (GDExtension), toolchains for 4 targets |
| Size | Node ~100 MB per OS (too big) or `qjs` ~1-2 MB | 0 | ~0.1-1 MB per target |
| Speed | V8 fast (~15-36 ms), plus IPC cost per call | ~100 ms desktop, ~370 ms web | Fastest (native) |
| Licences | Node MIT (+ bundled MIT/BSD deps); QuickJS MIT | none | ours; Rust/C toolchains permissive |
| Main risk | Process management, antivirus/Gatekeeper on helper binaries; no mobile/console | Drift between two copies of the rules | Biggest up-front cost; three.js prototype would need to call wasm |

## Recommendation

1. **The QuickJS-ng GDExtension route looks viable** and is the cheapest way to have one
   simulation file for three.js and Godot: identical results on Node, Chromium, Godot Web and
   Godot Linux, ~1.5-2.5 MB extra per desktop build, ~1 MB of JS heap for the test state, and
   no change to Godot itself.
2. **Do not integrate yet.** First: (a) the owner runs the macOS zip and sends back
   `spike-result.txt`; (b) someone runs the Windows zip on a real Windows PC (Wine does not work
   in this cloud machine). If both say `RESULT: PASS`, the approach is proven on all targets.
3. Do **not** adopt GodotJS at this stage (custom engine build, 4.6.1 not 4.8).
4. If Windows or macOS fail and can't be fixed quickly, fall back to **(ii) GDScript port with
   golden-hash parity tests** - this spike shows it already gives the same hash - and keep (iii)
   as the long-term option if the core grows large.
5. Whatever route: keep the core integer-only, and make "same hash in every host" an automatic
   test.

## Files

- `core/core.mjs`, `core/bundle-entry.mjs`, `core/core.bundle.js` - test core and classic-script bundle
- `ref/node-ref.mjs`, `ref/chromium-ref.cjs`, `ref/web-test.cjs` - reference runs and the Godot Web test
- `ext/SConstruct`, `ext/build_profile.json`, `ext/src/` - the QuickJSHost GDExtension
- `ext/vendor/` - downloaded godot-cpp and QuickJS-ng sources (git-ignored; `tools/build-all.sh` re-downloads)
- `tools/zig-osxcross/` - wrapper that lets godot-cpp's SCons cross-compile for macOS with Zig
- `tools/build-all.sh` - rebuilds and re-tests everything
- `godot/` - the throwaway Godot project (`main.gd`, `core_port.gd`, `export_presets.cfg`)
- `export/` - the four exports and `web-screenshot.png` (git-ignored)
- Zips: `/tmp/claude-0/s/968863670142/scratchpad/spike/JS-Core-Spike-macOS.zip` (with
  `HOW-TO-TEST.txt` inside), `JS-Core-Spike-windows.zip`, `JS-Core-Spike-linux.zip`,
  `JS-Core-Spike-web.zip` in the same folder

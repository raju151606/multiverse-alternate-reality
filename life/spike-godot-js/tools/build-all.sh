#!/bin/bash
# Rebuilds the whole spike from scratch. Run from anywhere. Needs: git, python3 + pip (scons, ziglang),
# g++, g++-mingw-w64-x86-64, node, Godot 4.8 at /usr/local/bin/godot with export templates.
set -euo pipefail
S="$(cd "$(dirname "$0")/.." && pwd)"
V="$S/ext/vendor"; mkdir -p "$V"
if [ ! -d "$V/godot-cpp" ]; then
  git clone -q --depth 1 --branch 10.0.1-stable https://github.com/godotengine/godot-cpp "$V/godot-cpp"
fi
if [ ! -d "$V/quickjs-ng" ]; then
  tmp=$(mktemp -d); git clone -q --depth 1 --branch v0.19.0 https://github.com/quickjs-ng/quickjs "$tmp/q"
  mkdir -p "$V/quickjs-ng"; (cd "$tmp/q" && cp LICENSE quickjs.[ch] libregexp*.[ch] libregexp-opcode.h libunicode*.[ch] dtoa.[ch] cutils.h list.h quickjs-atom.h quickjs-opcode.h quickjs-c-atomics.h builtin-*.h "$V/quickjs-ng/")
fi
pip install -q scons ziglang
# 1) JS core bundle + references
"$S/../../southpark/node_modules/.bin/esbuild" "$S/core/bundle-entry.mjs" --bundle --format=iife --target=es2019 --outfile="$S/core/core.bundle.js"
cp "$S/core/core.bundle.js" "$S/godot/core.bundle.js"
node "$S/ref/node-ref.mjs"
NODE_PATH=$(npm root -g) node "$S/ref/chromium-ref.cjs"
# 2) GDExtension for three desktop targets
cd "$S/ext"
scons -j4 platform=linux target=template_release build_profile=build_profile.json
scons -j4 platform=windows use_mingw=yes target=template_release build_profile=build_profile.json
OSXCROSS_ROOT="$S/tools/zig-osxcross" scons -j4 platform=macos arch=arm64 target=template_release build_profile=build_profile.json
# 3) Export all four presets (headless Godot can hang on script errors, hence timeout)
cd "$S/godot"; mkdir -p ../export/{linux,windows,macos,web}
timeout 120 godot --headless --path . --import || true   # first import with a new GDExtension aborts at exit (see REPORT)
for p in Linux Windows macOS Web; do timeout 300 godot --headless --path . --export-release "$p"; done
# 4) Run what can run here
timeout 120 "$S/export/linux/jsspike.x86_64" --headless
NODE_PATH=$(npm root -g) timeout 150 node "$S/ref/web-test.cjs"

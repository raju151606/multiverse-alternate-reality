#!/usr/bin/env bash
# Judges' tool (Godot): capture standard viewpoints + stats/memory JSON.
# Usage: tools/shots.sh [cam ...] [--t=16:30] [--q=low] [--out=/abs/dir] [--off=a,b] [--seq=4 --every=700] [--gl] [--w=1280 --h=720]
# Renders through a virtual display. Default renderer Forward+ (software Vulkan here); --gl = Compatibility (the web renderer).
set -e
HERE="$(cd "$(dirname "$0")/.." && pwd)"
GODOT="${GODOT:-$(command -v godot || echo /tmp/claude-0/s/968863670142/scratchpad/godot/Godot_v4.8-stable_linux.x86_64)}"
CAMS=(); PASS=(); OUT="$HERE/shots"; W=1280; H=720; DRV=(--rendering-driver vulkan)
for a in "$@"; do case "$a" in
  --out=*) OUT="${a#--out=}";; --w=*) W="${a#--w=}";; --h=*) H="${a#--h=}";;
  --gl) DRV=(--rendering-method gl_compatibility --rendering-driver opengl3);;
  --*) PASS+=("$a");; *) CAMS+=("$a");; esac; done
[ ${#CAMS[@]} -eq 0 ] && CAMS=(aerial park sp_street corner_2nd_bryant brannan player)
mkdir -p "$OUT"
[ -d "$HERE/.godot" ] || timeout 600 "$GODOT" --headless --path "$HERE" --import >/dev/null 2>&1 || true
for c in "${CAMS[@]}"; do
  CA=(); [ "$c" != player ] && CA=(--cam="$c")
  timeout 600 xvfb-run -a -s "-screen 0 ${W}x${H}x24" "$GODOT" --path "$HERE" --audio-driver Dummy "${DRV[@]}" --resolution ${W}x${H} -- --shot --pause --out="$OUT" --name="$c" "${CA[@]}" "${PASS[@]}" 2>&1 | grep -E "^SHOT|SCRIPT ERROR|ERROR:" | grep -v "ERR_CANT_OPEN" | head -20 || true
done
echo "shots in $OUT"

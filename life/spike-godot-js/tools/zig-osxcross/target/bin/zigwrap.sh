#!/bin/bash
# Pretend to be an osxcross clang/ar for godot-cpp's SCons, but run Zig's bundled clang
# (pip package "ziglang") so we can cross-compile an arm64 macOS dylib on Linux without the Apple SDK.
export ZIG_GLOBAL_CACHE_DIR="${ZIG_GLOBAL_CACHE_DIR:-/tmp/zig-cache-spike}" ZIG_LOCAL_CACHE_DIR="${ZIG_LOCAL_CACHE_DIR:-/tmp/zig-cache-spike}"
tool="$1"; shift
args=()
skip=0
for a in "$@"; do
  if [ $skip = 1 ]; then skip=0; continue; fi
  case "$a" in
    -arch) skip=1 ;;            # zig uses -target instead
    *.os)                       # zig only links known object extensions: pass .os objects via a .o symlink
      tmpd="${tmpd:-$(mktemp -d)}"; l="$tmpd/$(echo "$a" | tr / _).o"; ln -sf "$(realpath "$a")" "$l"; args+=("$l") ;;
    *) args+=("$a") ;;
  esac
done
case "$tool" in
  cc)  exec /usr/local/bin/python3 -m ziglang cc  -target aarch64-macos.11.0 "${args[@]}" ;;
  c++) exec /usr/local/bin/python3 -m ziglang c++ -target aarch64-macos.11.0 "${args[@]}" ;;
  ar)  exec /usr/local/bin/python3 -m ziglang ar "${args[@]}" ;;
  ranlib) exec /usr/local/bin/python3 -m ziglang ranlib "${args[@]}" ;;
esac

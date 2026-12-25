#!/usr/bin/env bash
# Builds the engine for Android into app/src/main/jniLibs. Needs the NDK in ANDROID_NDK_HOME.
#   ./engine.sh [--features demo] -- arm64-v8a x86_64
# Without any named: for every kind of device the current app runs on, as a release needs.
set -euo pipefail
cd "$(dirname "$0")"
FEATURES=jni
if [ "${1:-}" = --features ]; then FEATURES="jni,$2"; shift 2; fi
[ "${1:-}" = -- ] && shift
[ $# -gt 0 ] || set -- arm64-v8a armeabi-v7a x86 x86_64
BIN="$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin"
for abi in "$@"; do
  case "$abi" in
    arm64-v8a) target=aarch64-linux-android; clang=aarch64-linux-android24-clang ;;
    armeabi-v7a) target=armv7-linux-androideabi; clang=armv7a-linux-androideabi24-clang ;;
    x86) target=i686-linux-android; clang=i686-linux-android24-clang ;;
    x86_64) target=x86_64-linux-android; clang=x86_64-linux-android24-clang ;;
    *) echo "Unknown ABI: $abi" >&2; exit 1 ;;
  esac
  rustup target add "$target"
  up="${target//-/_}"
  export "CXXFLAGS_$up=-include $PWD/older.h"
  export "CC_$up=$BIN/$clang" "CXX_$up=$BIN/$clang++" "AR_$up=$BIN/llvm-ar" "CARGO_TARGET_${up^^}_LINKER=$BIN/$clang"
  cargo build --release --locked --features "$FEATURES" --target "$target" --manifest-path ../core/Cargo.toml
  mkdir -p "app/src/main/jniLibs/$abi"
  cp "../core/target/$target/release/libnimbus_core.so" "app/src/main/jniLibs/$abi/"
done

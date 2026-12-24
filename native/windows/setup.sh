#!/usr/bin/env bash
# Makes the Windows installer, of Nimbus and of Nimbus TV:  setup.sh NAME VERSION FOLDER ICON OUT.exe
# FOLDER has the app as it was published, with NAME.exe in it. Works on Windows and on Linux.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
name="$1" version="$2" files="$(cd "$3" && pwd)" icon="$(cd "$(dirname "$4")" && pwd)/$(basename "$4")" out="$(cd "$(dirname "$5")" && pwd)/$(basename "$5")"
[ -f "$files/$name.exe" ] || { echo "There's no $name.exe in $files"; exit 1; }
make=makensis; command -v makensis >/dev/null || make="/c/Program Files (x86)/NSIS/makensis.exe"
path() { if command -v cygpath >/dev/null; then cygpath -w "$1"; else echo "$1"; fi; }
# What the uninstaller removes: these files, and their folders if they're empty then.
list="$(mktemp)"
(cd "$files"; find . -type f | sed 's|^\./||; s|/|\\|g; s|.*|Delete "$INSTDIR\\&"|'; find . -mindepth 1 -depth -type d | sed 's|^\./||; s|/|\\|g; s|.*|RMDir "$INSTDIR\\&"|') > "$list"
export MSYS2_ARG_CONV_EXCL='*'
"$make" -V2 -WX "-DNAME=$name" "-DVERSION=$version" "-DFILES=$(path "$files")" "-DICON=$(path "$icon")" "-DOUT=$(path "$out")" "-DREMOVE=$(path "$list")" "$(path "$here/setup.nsi")"
rm -f "$list"
ls -l "$out"

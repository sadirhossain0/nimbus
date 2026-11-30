#!/usr/bin/env bash
# Downloads the libraries listed in libs-tv.txt into libs-tv/ and checks every SHA-256.
# Used by build-apk.sh for Nimbus TV (native player). Nothing is downloaded twice.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p libs-tv
grep -v '^#' libs-tv.txt | while read -r sum url; do
  [ -z "$sum" ] && continue
  f="libs-tv/$(basename "$url")"
  if [ ! -f "$f" ] || [ "$(sha256sum "$f" | cut -d' ' -f1)" != "$sum" ]; then
    curl -fsSL --retry 3 -o "$f.part" "$url"
    mv "$f.part" "$f"
  fi
  if [ "$(sha256sum "$f" | cut -d' ' -f1)" != "$sum" ]; then
    echo "Checksum mismatch for $f" >&2
    rm -f "$f"
    exit 1
  fi
done
echo "Libraries ready ($(ls libs-tv | wc -l) files)"

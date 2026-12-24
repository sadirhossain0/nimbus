#!/usr/bin/env bash
# Installs the package on an Ubuntu that has nothing else, starts the app there, and removes it again:  try-deb.sh PACKAGE.deb COMMAND ID
set -euo pipefail
docker run --rm -v "$(cd "$(dirname "$1")" && pwd)/$(basename "$1"):/app.deb:ro" -e "RUN=$2" -e "ID=$3" "${ON:-ubuntu:24.04}" bash -euc '
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  # First only what the package asks for by itself: if something is missing from its list, the app does not start.
  apt-get install -y -qq --no-install-recommends /app.deb > /dev/null
  if ldd "/usr/bin/$RUN" | grep "not found"; then exit 1; fi
  apt-get install -y -qq --no-install-recommends xvfb xauth dbus desktop-file-utils > /dev/null
  desktop-file-validate "/usr/share/applications/$ID.desktop"
  useradd -m someone
  code=0
  su someone -c "timeout 15 dbus-run-session -- xvfb-run -a $RUN" > /tmp/out.txt 2>&1 || code=$?
  # Still open after 15 seconds is what it should be.
  if [ $code != 124 ]; then cat /tmp/out.txt; echo "It ended by itself, with $code"; exit 1; fi
  apt-get remove -y -qq "$RUN" > /dev/null
  [ ! -e "/usr/bin/$RUN" ]
  echo "$RUN: installed, started and removed again"
'

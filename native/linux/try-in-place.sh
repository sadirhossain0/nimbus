#!/usr/bin/env bash
# Installs the app people use now on an Ubuntu that has nothing else, and the native one over it:  try-in-place.sh OLD.deb NEW.deb PACKAGE COMMAND ID
set -euo pipefail
full() { echo "$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"; }
docker run --rm -v "$(full "$1"):/old.deb:ro" -v "$(full "$2"):/new.deb:ro" -e "PACKAGE=$3" -e "RUN=$4" -e "ID=$5" ubuntu:24.04 bash -euc '
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends /old.deb xvfb xauth dbus > /dev/null
  was=$(dpkg-query -W -f "\${Version}" "$PACKAGE")
  readlink -f "/usr/bin/$RUN" | grep -q ^/opt/ || { echo "The current app is not where it was thought to be"; exit 1; }
  apt-get install -y -qq --no-install-recommends /new.deb > /dev/null
  [ -f "/usr/bin/$RUN" ] && [ ! -L "/usr/bin/$RUN" ] || { ls -l "/usr/bin/$RUN" || true; echo "The command is not the new app"; exit 1; }
  if [ -L "/etc/alternatives/$RUN" ] || update-alternatives --query "$RUN" > /dev/null 2>&1; then echo "The system still has the earlier command"; exit 1; fi
  if ls -A /opt | grep .; then echo "The earlier app is still in /opt"; exit 1; fi
  [ "$(ls /usr/share/applications | grep -ci nimbus)" = 1 ] && [ -f "/usr/share/applications/$ID.desktop" ] || { ls /usr/share/applications; echo "The menu has another one"; exit 1; }
  useradd -m someone
  code=0
  su someone -c "timeout 15 dbus-run-session -- xvfb-run -a $RUN" > /tmp/out.txt 2>&1 || code=$?
  if [ $code != 124 ]; then cat /tmp/out.txt; echo "It ended by itself, with $code"; exit 1; fi
  now=$(dpkg-query -W -f "\${Version}" "$PACKAGE")
  apt-get remove -y -qq "$PACKAGE" > /dev/null
  [ ! -e "/usr/bin/$RUN" ]
  echo "$PACKAGE $was, replaced by $now, started and removed"
'

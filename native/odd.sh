#!/usr/bin/env bash
# Makes films the systems' own players can't do, for trying the converter.  odd.sh FFMPEG FOLDER
set -euo pipefail
mkdir -p "$2"
make() { "$1" -hide_banner -loglevel error -nostdin -y -f lavfi -i testsrc2=s=640x360:r=25:d=40 -f lavfi -i sine=440:d=40 -f lavfi -i sine=880:d=40 "${@:2}"; }
make "$1" -map 0 -map 1 -map 2 -c:v libx264 -preset veryfast -bf 2 -g 60 -pix_fmt yuv420p -c:a ac3 -metadata:s:a:0 language=eng -metadata:s:a:1 language=ben "$2/Night train.mkv"
make "$1" -map 0 -map 1 -c:v mpeg2video -q:v 5 -c:a mp2 -f mpeg "$2/Disc.mpg"
make "$1" -map 0 -map 1 -c:v mpeg4 -vtag XVID -q:v 5 -c:a libmp3lame "$2/Old holiday.avi"

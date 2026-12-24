#!/usr/bin/env bash
# Makes the AppImage, of Nimbus and of Nimbus TV: one file with everything in it that a Linux desktop may not have.
#   appimage.sh PROGRAM COMMAND ID NAME "WHAT IT IS" CATEGORIES PICTURES LIBAV OUT.AppImage
# LIBAV is the folder libav.sh filled. It runs where the C library is as new as here (Ubuntu 24.04), or newer.
set -euo pipefail
program="$1" command="$2" id="$3" name="$4" about="$5" categories="$6" pictures="$7" libav="$(cd "$8" && pwd)" out="$9"
libs=/usr/lib/$(uname -m)-linux-gnu
at="$(mktemp -d)"; trap 'rm -rf "$at"' EXIT
app="$at/app"; lib="$app/usr/lib"
mkdir -p "$lib/gstreamer-1.0" "$lib/loaders" "$lib/gio" "$app/usr/share/glib-2.0"
install -Dm755 "$program" "$app/usr/bin/$command"
strip --strip-unneeded "$app/usr/bin/$command"

# What plays films and music. Nothing that's under the GPL.
for p in coreelements playback typefindfunctions app pbtypes audioconvert audioresample audiofx volume level autodetect videoconvertscale videofilter \
  soup gio id3demux icydemux apetag audioparsers rawparse subparse matroska isomp4 avi flv wavparse ogg flac vorbis opus theora vpx mpg123 speex wavpack auparse alaw mulaw \
  deinterlace encoding libav pulseaudio; do
  [ -f "$libs/gstreamer-1.0/libgst$p.so" ] || { echo "There's no libgst$p.so"; exit 1; }
  cp "$libs/gstreamer-1.0/libgst$p.so" "$lib/gstreamer-1.0/"
done
cp "$libs/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner" "$app/usr/bin/"
cp "$libs/gdk-pixbuf-2.0/2.10.0/loaders/libpixbufloader-svg.so" "$lib/loaders/"
cp -L "$libs/libsoup-3.0.so.0" "$lib/"
cp "$libs/gio/modules/libgiognutls.so" "$lib/gio/" # secure connections, for the map

# Everything those need, and what that needs. Not what belongs to the system's own drivers: theirs may be newer.
theirs='^(ld-linux.*|lib(c|m|dl|rt|pthread|resolv|util|anl|nsl)|lib(stdc\+\+|gcc_s)|lib(GL|EGL|GLX|GLdispatch|OpenGL|GLESv2|drm|gbm|glapi)|libX11(-xcb)?|libxcb(-(dri2|dri3|present|sync|xfixes|randr|glx))?|libwayland-(client|egl|server)|libexpat|libz|libzstd|libelf|libasound|libfontconfig|libfreetype)\.so.*'
for _ in 1 2 3; do
  find "$app" -type f \( -name '*.so*' -o -perm -u+x \) -print0 | LD_LIBRARY_PATH="$libav/lib:$libs/pulseaudio" xargs -0 -n1 ldd 2>/dev/null | awk '$2 == "=>" && $3 ~ /^\// {print $1, $3}' | sort -u > "$at/needs"
  while read -r so from; do
    [[ "$so" =~ $theirs ]] || [ -e "$lib/$so" ] || cp -L "$from" "$lib/$so"
  done < "$at/needs"
done
for so in avcodec.so.60 avformat.so.60 avutil.so.58; do cmp -s "$libav/lib/lib$so" "$lib/lib$so" || { echo "That isn't our lib$so"; exit 1; }; done
if ls "$lib" | grep -E "x264|x265|postproc|readline"; then echo "That's under the GPL"; exit 1; fi
chmod -R u+w "$app"
find "$lib" -name '*.so*' -type f | while read -r f; do patchelf --set-rpath "$([ "$(dirname "$f")" = "$lib" ] && echo '$ORIGIN' || echo '$ORIGIN/..')" "$f"; done
patchelf --set-rpath '$ORIGIN/../lib' "$app/usr/bin/$command" "$app/usr/bin/gst-plugin-scanner"

mkdir -p "$app/usr/share/glib-2.0/schemas" "$app/usr/share/icons/hicolor" "$app/usr/share/licenses"
cp /usr/share/glib-2.0/schemas/{org.gtk.gtk4.*,org.gnome.desktop.interface.*,org.gnome.desktop.enums.xml} "$app/usr/share/glib-2.0/schemas/"
glib-compile-schemas "$app/usr/share/glib-2.0/schemas"
cp -r /usr/share/icons/Adwaita "$app/usr/share/icons/"
rm -rf "$app/usr/share/icons/Adwaita/cursors"
cp /usr/share/icons/hicolor/index.theme "$app/usr/share/icons/hicolor/"
install -Dm644 "$pictures/icon-light.svg" "$app/usr/share/icons/hicolor/scalable/apps/$id.svg"
cp "$pictures/icon-light.png" "$app/$id.png"; ln -s "$id.png" "$app/.DirIcon"
# Whose libraries these are.
for so in "$lib"/*.so* "$lib"/gstreamer-1.0/*.so "$lib"/loaders/*.so "$lib"/gio/*.so; do dpkg -S "*/$(basename "$so")" 2>/dev/null | head -1 | cut -d: -f1; done | sort -u | while read -r p; do
  [ ! -f "/usr/share/doc/$p/copyright" ] || cp -L "/usr/share/doc/$p/copyright" "$app/usr/share/licenses/$p.txt"
done
cat > "$app/$id.desktop" <<D
[Desktop Entry]
Type=Application
Name=$name
Comment=$about
Exec=$command
Icon=$id
Categories=$categories
StartupWMClass=$id
D
printf '"%s"\n%s\n%s\n%s\n%s\n\n' "LOADERS/libpixbufloader-svg.so" '"svg" 6 "gdk-pixbuf" "Scalable Vector Graphics" "LGPL"' '"image/svg+xml" "image/svg" "image/svg-xml" "image/vnd.adobe.svg+xml" "text/xml-svg" "image/svg+xml-compressed" ""' '"svg" "svgz" "svg.gz" ""' '" <svg" "*    " 100
" <!DOCTYPE svg" "*             " 100' > "$lib/loaders/loaders.cache"
cat > "$app/AppRun" <<D
#!/bin/sh
here="\$(dirname "\$(readlink -f "\$0")")"
keep="\${XDG_CACHE_HOME:-\$HOME/.cache}/$command"
mkdir -p "\$keep" 2>/dev/null
# Where the pictures' reader is has to be a whole address, and that's another one at every start.
sed "s|LOADERS|\$here/usr/lib/loaders|" "\$here/usr/lib/loaders/loaders.cache" > "\$keep/loaders.cache" 2>/dev/null
# When the app from before this one starts it, after replacing itself, that one's libraries come first here, and they're about to be gone.
if [ -n "\$LD_LIBRARY_PATH" ]; then
  LD_LIBRARY_PATH="\$(echo "\$LD_LIBRARY_PATH" | tr ':' '\\n' | grep -v '/\.mount_' | grep . | paste -sd: -)"
  [ -n "\$LD_LIBRARY_PATH" ] && export LD_LIBRARY_PATH || unset LD_LIBRARY_PATH
fi
export GDK_PIXBUF_MODULE_FILE="\$keep/loaders.cache"
export GST_PLUGIN_SYSTEM_PATH_1_0="\$here/usr/lib/gstreamer-1.0" GST_PLUGIN_PATH_1_0= GST_PLUGIN_SCANNER_1_0="\$here/usr/bin/gst-plugin-scanner" GST_REGISTRY_1_0="\$keep/players.bin"
export GSETTINGS_SCHEMA_DIR="\$here/usr/share/glib-2.0/schemas" GIO_MODULE_DIR="\$here/usr/lib/gio"
for f in /etc/ssl/certs/ca-certificates.crt /etc/pki/ca-trust/extracted/pem/tls-ca-bundle.pem /etc/ssl/ca-bundle.pem /etc/ssl/cert.pem; do
  [ -n "\$SSL_CERT_FILE" ] || { [ -r "\$f" ] && export SSL_CERT_FILE="\$f"; }
done
export XDG_DATA_DIRS="\$here/usr/share:\${XDG_DATA_DIRS:-/usr/local/share:/usr/share}"
exec "\$here/usr/bin/$command" "\$@"
D
chmod +x "$app/AppRun"

# The part that starts it (type2-runtime of the AppImage project), then everything else, packed.
start="${RUNTIME:-}"
if [ -z "$start" ]; then start="$at/start"; curl -sfL --retry 3 -o "$start" "https://github.com/AppImage/type2-runtime/releases/download/20251108/runtime-$(uname -m)"
  [ "$(uname -m)" != x86_64 ] || echo "2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d  $start" | sha256sum -c --quiet
fi
mksquashfs "$app" "$at/packed" -root-owned -noappend -quiet -no-progress -comp zstd -b 256K > /dev/null
cat "$start" "$at/packed" > "$out"
chmod +x "$out"
ls -l "$out"

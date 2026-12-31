// Photo map: where your photos were taken, grouped into markers that show a photo and a count.
// Map: OpenFreeMap (free, no key; data © OpenStreetMap contributors) drawn with MapLibre.
import { PlaceRounded } from "@mui/icons-material";
import { Box, LinearProgress, Typography, useTheme } from "@mui/material";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLibrary } from "../core/library";
import { SCAN_BYTES, placeOf, scanPlaces, stopPlaces, usePlaces } from "../core/places";
import { Button } from "@mui/material";
import { TIGHT } from "./store";
import { fmtSize } from "./common";
import { cachedThumb, thumbUrl } from "../core/thumbs";
import type { CloudFile } from "../core/types";
import { openFile } from "./viewers/open";

const STYLE = { dark: "https://tiles.openfreemap.org/styles/dark", light: "https://tiles.openfreemap.org/styles/positron" };

/** Position in "world pixels" at a zoom level (Web Mercator, 512 px tiles), for grouping nearby photos. */
function world([lat, lon]: [number, number], z: number) {
  const s = 512 * 2 ** z;
  const r = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
  return { x: ((lon + 180) / 360) * s, y: ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * s };
}

function pin(files: CloudFile[], onClick: () => void) {
  const el = document.createElement("div");
  el.className = "nimbus-pin";
  el.setAttribute("data-testid", "map-pin");
  el.title = `${files.length} photo${files.length > 1 ? "s" : ""}`;
  const img = document.createElement("img");
  img.alt = "";
  const cover = files.find((f) => f.category === "photo") || files[0];
  const set = (u: string | null | undefined) => u && (img.src = u);
  set(cachedThumb(cover));
  if (!img.src) thumbUrl(cover).then(set);
  el.appendChild(img);
  if (files.length > 1) {
    const n = document.createElement("span");
    n.textContent = files.length > 999 ? "999+" : String(files.length);
    el.appendChild(n);
  }
  el.addEventListener("click", (e) => {
    e.stopPropagation();
    onClick();
  });
  return el;
}

/** MapLibre draws with WebGL; some computers (no graphics driver, some remote desktops) don't have it. */
function webglOk() {
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch {
    return false;
  }
}

export default function PlacesMap({ files }: { files: CloudFile[] }) {
  const [gl] = useState(webglOk);
  if (!gl) return <NoMap files={files} />;
  return <TheMap files={files} />;
}

function NoMap({ files }: { files: CloudFile[] }) {
  const found = usePlaces((s) => s.found);
  const withPlace = useMemo(() => files.filter((f) => f.category === "photo" && !f.trashed && placeOf(f)), [files, found]);
  return (
    <Box sx={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", bgcolor: "action.hover", borderRadius: { xs: 0, md: "14px" } }} data-testid="places-nomap">
      <Box sx={{ textAlign: "center", maxWidth: 380, px: 3 }}>
        <PlaceRounded color="primary" sx={{ fontSize: 40 }} />
        <Typography fontWeight={700}>The map can't be shown on this device</Typography>
        <Typography fontSize={13.5} color="text.secondary" sx={{ mt: 0.5 }}>It needs WebGL graphics, which this computer's browser or graphics driver doesn't offer. Updating the graphics driver usually fixes it.</Typography>
        {withPlace.length > 0 && <Button sx={{ mt: 2 }} variant="outlined" onClick={() => openFile(withPlace[0], withPlace)}>Show the {withPlace.length} photos with a location</Button>}
      </Box>
    </Box>
  );
}

function TheMap({ files }: { files: CloudFile[] }) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const markers = useRef<maplibregl.Marker[]>([]);
  const dark = useTheme().palette.mode === "dark";
  const found = usePlaces((s) => s.found);
  const { scanning, total } = usePlaces();
  const offline = useLibrary((s) => s.offline);
  const [ready, setReady] = useState(false);
  const photos = useMemo(() => files.filter((f) => f.category === "photo" && !f.trashed), [files]);
  const points = useMemo(() => photos.map((f) => ({ f, p: placeOf(f) })).filter((x): x is { f: CloudFile; p: [number, number] } => !!x.p), [photos, found]);

  useEffect(() => {
    scanPlaces(photos);
  }, [photos]);
  useEffect(() => () => stopPlaces(), []);
  const waiting = usePlaces((s) => s.waiting);

  useEffect(() => {
    const m = new maplibregl.Map({
      container: box.current!, style: dark ? STYLE.dark : STYLE.light, center: [20, 20], zoom: 1.2,
      attributionControl: { compact: true }, dragRotate: false, pitchWithRotate: false,
    });
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-left");
    m.touchZoomRotate.disableRotation();
    m.on("load", () => setReady(true));
    map.current = m;
    (box.current as any).__map = m;
    const ro = new ResizeObserver(() => m.resize());
    ro.observe(box.current!);
    return () => {
      ro.disconnect();
      m.remove();
      map.current = null;
    };
  }, []);

  useEffect(() => {
    map.current?.setStyle(dark ? STYLE.dark : STYLE.light);
  }, [dark]);

  // Group nearby photos (within ~70 px at the current zoom) into one marker.
  const fitted = useRef(false);
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const draw = () => {
      for (const mk of markers.current) mk.remove();
      markers.current = [];
      const z = Math.round(m.getZoom());
      const cells = new Map<string, { files: CloudFile[]; lat: number; lon: number }>();
      for (const { f, p } of points) {
        const w = world(p, z);
        const k = `${Math.floor(w.x / 70)}:${Math.floor(w.y / 70)}`;
        const c = cells.get(k) || { files: [], lat: 0, lon: 0 };
        c.files.push(f);
        c.lat += p[0];
        c.lon += p[1];
        cells.set(k, c);
      }
      for (const c of cells.values()) {
        const open = () => {
          const pts = c.files.map((f) => placeOf(f)!);
          const b = new maplibregl.LngLatBounds();
          for (const [lat, lon] of pts) b.extend([lon, lat]);
          const spread = b.getNorthEast().distanceTo(b.getSouthWest());
          if (c.files.length > 1 && m.getZoom() < 16 && spread > 30) m.fitBounds(b, { padding: 80, maxZoom: 17, duration: 600 });
          else openFile(c.files[0], c.files);
        };
        markers.current.push(new maplibregl.Marker({ element: pin(c.files, open) }).setLngLat([c.lon / c.files.length, c.lat / c.files.length]).addTo(m));
        (m.getContainer() as any).__pins = markers.current;
      }
    };
    // Fit to the photos once the map knows its real size (after loading), not before.
    if (ready && points.length && !fitted.current) {
      fitted.current = true;
      m.resize();
      const b = new maplibregl.LngLatBounds();
      for (const { p } of points) b.extend([p[1], p[0]]);
      m.fitBounds(b, { padding: 80, maxZoom: 12, duration: 0 });
    }
    draw();
    m.on("zoomend", draw);
    return () => {
      m.off("zoomend", draw);
    };
  }, [points, ready]);

  return (
    <Box sx={{ position: "absolute", inset: 0, borderRadius: { xs: 0, md: "14px" }, overflow: "hidden" }} data-testid="places-map" data-ready={ready || undefined}>
      <Box ref={box} sx={{ position: "absolute !important", inset: 0, width: "100%", height: "100%", bgcolor: dark ? "#1b1c20" : "#e9eef2",
        "& .nimbus-pin": { width: 56, height: 56, borderRadius: "14px", border: "3px solid #fff", boxShadow: "0 4px 14px rgba(0,0,0,.45)", overflow: "hidden", bgcolor: "#333", cursor: "pointer" },
        "& .nimbus-pin:hover": { boxShadow: "0 6px 20px rgba(0,0,0,.55)", outline: "2px solid #4b8df8" },
        "& .nimbus-pin img": { width: "100%", height: "100%", objectFit: "cover", display: "block" },
        "& .nimbus-pin span": { position: "absolute", right: 2, bottom: 2, minWidth: 20, px: "5px", height: 20, borderRadius: "10px", bgcolor: "#4b8df8", color: "#fff", fontSize: 11.5, fontWeight: 700, display: "grid", placeItems: "center", fontFamily: "system-ui, sans-serif" } }} />
      {scanning > 0 && (
        <Box sx={{ position: "absolute", top: 12, left: "50%", transform: "translateX(-50%)", zIndex: 5, bgcolor: "background.paper", borderRadius: "12px", px: 2, py: 1.25, boxShadow: 6, minWidth: 260 }} data-testid="places-scanning">
          <Typography fontSize={13.5} fontWeight={600}>Finding places in your photos… {total - scanning} of {total}</Typography>
          <LinearProgress variant="determinate" value={((total - scanning) / total) * 100} sx={{ mt: 0.75, height: 4 }} />
        </Box>
      )}
      {waiting > 0 && !scanning && (
        <Box sx={{ position: "absolute", top: 12, left: "50%", transform: "translateX(-50%)", zIndex: 5, bgcolor: "background.paper", borderRadius: "12px", px: 2, py: 1.5, boxShadow: 6, maxWidth: 440, display: "flex", gap: 2, alignItems: "center", [TIGHT]: { flexWrap: "wrap", width: "calc(100% - 112px)", gap: 1 } }} data-testid="places-ask">
          <Typography fontSize={13.5}>{waiting} older photos may have a location. Finding it reads the start of each one (about {fmtSize(waiting * SCAN_BYTES)}).</Typography>
          <Button variant="contained" size="small" sx={{ flexShrink: 0 }} onClick={() => scanPlaces(photos, true)} data-testid="places-find">Find places</Button>
        </Box>
      )}
      {!points.length && !scanning && !waiting && (
        <Box sx={{ position: "absolute", inset: 0, zIndex: 4, display: "grid", placeItems: "center", pointerEvents: "none" }}>
          <Box sx={{ textAlign: "center", bgcolor: "background.paper", borderRadius: "16px", px: 3, py: 2.5, boxShadow: 6, maxWidth: 360 }} data-testid="places-empty">
            <PlaceRounded color="primary" sx={{ fontSize: 36 }} />
            <Typography fontWeight={700}>{offline ? "The map needs internet" : "No photos with a location yet"}</Typography>
            <Typography fontSize={13.5} color="text.secondary" sx={{ mt: 0.5 }}>Photos taken with location turned on (most phones do this) show up here.</Typography>
          </Box>
        </Box>
      )}
      <Typography sx={{ position: "absolute", left: 10, bottom: 8, zIndex: 3, fontSize: 11, color: "text.secondary", bgcolor: "background.paper", px: 1, py: 0.25, borderRadius: 1, opacity: 0.9, maxWidth: "60%", [TIGHT]: { bottom: 66, maxWidth: "calc(100% - 20px)" } }}>
        Map from OpenFreeMap, which sees the area you look at, never your photos.
      </Typography>
    </Box>
  );
}

// Photo map: where your photos were taken, grouped into markers that show a photo and a count.
import { PlaceRounded } from "@mui/icons-material";
import { Box, LinearProgress, Typography, useTheme } from "@mui/material";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { useEffect, useMemo, useRef } from "react";
import { placeOf, scanPlaces, usePlaces } from "../core/places";
import { cachedThumb, thumbUrl } from "../core/thumbs";
import type { CloudFile } from "../core/types";
import { useLibrary } from "../core/library";
import { openFile } from "./viewers/open";

const TILES = {
  dark: "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png",
  light: "https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png",
};
const ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>';

function pin(files: CloudFile[]) {
  const el = document.createElement("div");
  el.className = "nimbus-pin";
  el.setAttribute("data-testid", "map-pin");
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
  return el;
}

export default function PlacesMap({ files }: { files: CloudFile[] }) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const tiles = useRef<L.TileLayer | null>(null);
  const dark = useTheme().palette.mode === "dark";
  const found = usePlaces((s) => s.found);
  const { scanning, total } = usePlaces();
  const offline = useLibrary((s) => s.offline);
  const photos = useMemo(() => files.filter((f) => f.category === "photo" && !f.trashed), [files]);
  const points = useMemo(() => photos.map((f) => ({ f, p: placeOf(f) })).filter((x): x is { f: CloudFile; p: [number, number] } => !!x.p), [photos, found]);

  useEffect(() => {
    scanPlaces(photos);
  }, [photos]);

  useEffect(() => {
    const m = L.map(box.current!, { worldCopyJump: true, zoomControl: true, attributionControl: true, minZoom: 2 }).setView([20, 10], 2);
    m.attributionControl.setPrefix(false);
    map.current = m;
    layer.current = L.layerGroup().addTo(m);
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(box.current!);
    return () => {
      ro.disconnect();
      m.remove();
      map.current = null;
    };
  }, []);

  useEffect(() => {
    const m = map.current!;
    tiles.current?.remove();
    tiles.current = L.tileLayer(dark ? TILES.dark : TILES.light, { attribution: ATTRIBUTION, subdomains: "abcd", maxZoom: 19, detectRetina: true }).addTo(m);
  }, [dark]);

  // Group nearby photos (within ~70 px at the current zoom) into one marker.
  const fitted = useRef(false);
  useEffect(() => {
    const m = map.current!;
    const draw = () => {
      const g = layer.current!;
      g.clearLayers();
      const z = m.getZoom();
      const cells = new Map<string, { files: CloudFile[]; lat: number; lon: number }>();
      for (const { f, p } of points) {
        const pt = m.project(L.latLng(p[0], p[1]), z);
        const k = `${Math.floor(pt.x / 70)}:${Math.floor(pt.y / 70)}`;
        const c = cells.get(k) || { files: [], lat: 0, lon: 0 };
        c.files.push(f);
        c.lat += p[0];
        c.lon += p[1];
        cells.set(k, c);
      }
      for (const c of cells.values()) {
        const at = L.latLng(c.lat / c.files.length, c.lon / c.files.length);
        const icon = L.divIcon({ html: pin(c.files), className: "", iconSize: [56, 56], iconAnchor: [28, 28] });
        L.marker(at, { icon, title: `${c.files.length} photo${c.files.length > 1 ? "s" : ""}` })
          .on("click", () => {
            const b = L.latLngBounds(c.files.map((f) => placeOf(f)!));
            if (c.files.length > 1 && m.getZoom() < 16 && b.getNorthEast().distanceTo(b.getSouthWest()) > 30) m.fitBounds(b, { padding: [60, 60], maxZoom: 17 });
            else openFile(c.files[0], c.files);
          })
          .addTo(g);
      }
    };
    if (points.length && !fitted.current) {
      fitted.current = true;
      m.fitBounds(L.latLngBounds(points.map((x) => x.p)), { padding: [60, 60], maxZoom: 12 });
    }
    draw();
    m.on("zoomend", draw);
    return () => {
      m.off("zoomend", draw);
    };
  }, [points]);

  return (
    <Box sx={{ position: "relative", height: "100%", minHeight: 360, borderRadius: { xs: 0, md: "14px" }, overflow: "hidden" }} data-testid="places-map">
      <Box ref={box} sx={{ position: "absolute", inset: 0, bgcolor: dark ? "#1b1c20" : "#e9eef2",
        "& .nimbus-pin": { width: 56, height: 56, borderRadius: "14px", border: "3px solid #fff", boxShadow: "0 4px 14px rgba(0,0,0,.45)", overflow: "hidden", position: "relative", bgcolor: "#333", cursor: "pointer", transition: "transform .15s", "&:hover": { transform: "scale(1.08)" } },
        "& .nimbus-pin img": { width: "100%", height: "100%", objectFit: "cover", display: "block" },
        "& .nimbus-pin span": { position: "absolute", right: 2, bottom: 2, minWidth: 20, px: "5px", height: 20, borderRadius: "10px", bgcolor: "#4b8df8", color: "#fff", fontSize: 11.5, fontWeight: 700, display: "grid", placeItems: "center" },
        "& .leaflet-control-attribution": { fontSize: 10.5 } }} />
      {scanning > 0 && (
        <Box sx={{ position: "absolute", top: 12, left: "50%", transform: "translateX(-50%)", zIndex: 500, bgcolor: "background.paper", borderRadius: "12px", px: 2, py: 1.25, boxShadow: 6, minWidth: 260 }} data-testid="places-scanning">
          <Typography fontSize={13.5} fontWeight={600}>Finding places in your photos… {total - scanning} of {total}</Typography>
          <LinearProgress variant="determinate" value={((total - scanning) / total) * 100} sx={{ mt: 0.75, height: 4 }} />
        </Box>
      )}
      {!points.length && !scanning && (
        <Box sx={{ position: "absolute", inset: 0, zIndex: 400, display: "grid", placeItems: "center", pointerEvents: "none" }}>
          <Box sx={{ textAlign: "center", bgcolor: "background.paper", borderRadius: "16px", px: 3, py: 2.5, boxShadow: 6, maxWidth: 360 }} data-testid="places-empty">
            <PlaceRounded color="primary" sx={{ fontSize: 36 }} />
            <Typography fontWeight={700}>{offline ? "The map needs internet" : "No photos with a location yet"}</Typography>
            <Typography fontSize={13.5} color="text.secondary" sx={{ mt: 0.5 }}>Photos taken with location turned on (most phones do this) show up here.</Typography>
          </Box>
        </Box>
      )}
      <Typography sx={{ position: "absolute", left: 10, bottom: 6, zIndex: 450, fontSize: 11, color: "text.secondary", bgcolor: "background.paper", px: 1, py: 0.25, borderRadius: 1, opacity: 0.9, maxWidth: "60%" }}>
        Map pictures come from CARTO, which sees the area you look at, never your photos.
      </Typography>
    </Box>
  );
}

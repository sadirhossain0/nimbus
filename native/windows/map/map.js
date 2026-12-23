// What the app says: { dark, accent } { fit: [south, west, north, east], closest, moving } { pins }.
// What it hears: "ready", "failed", { zoom } and { open: [keys] }.
const say = (m) => window.chrome.webview.postMessage(m);
let map, pins = [], shown = false, zoom = -1;

function fit([south, west, north, east], closest, moving) {
  map.fitBounds([[west, south], [east, north]], { padding: 80, maxZoom: closest, animate: moving });
}
// Pins are grouped anew for each step closer, once it's reached.
function zoomed() {
  const now = Math.round(map.getZoom());
  if (now !== zoom) say({ zoom: (zoom = now) });
}
function start(style) {
  try {
    map = new maplibregl.Map({ container: "map", style, center: [10, 30], zoom: 1, maxZoom: 18, dragRotate: false, pitchWithRotate: false, attributionControl: { compact: false } });
  } catch {
    return say("unable");
  }
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }));
  map.on("zoomend", zoomed);
  map.on("load", () => { shown = true; say("ready"); });
  map.on("error", (e) => { if (!shown) say("failed"); else console.warn(e.error); });
}
function put(all) {
  for (const p of pins) p.remove();
  pins = all.map((p) => {
    const b = document.createElement("button");
    const words = p.count === 1 ? p.cover.name : `${p.count} photos`;
    b.className = "pin";
    b.title = words;
    b.setAttribute("aria-label", words);
    const i = new Image();
    i.alt = "";
    i.src = `thumb?${encodeURIComponent(p.cover.key)}`;
    b.append(i);
    if (p.count > 1) {
      const n = document.createElement("span");
      n.textContent = p.count > 999 ? "999+" : p.count;
      b.append(n);
    }
    b.addEventListener("click", (e) => { e.stopPropagation(); if (p.bounds) fit(p.bounds, 17, true); else say({ open: p.keys }); });
    return new maplibregl.Marker({ element: b }).setLngLat([p.lon, p.lat]).addTo(map);
  });
}
window.chrome.webview.addEventListener("message", ({ data }) => {
  if ("dark" in data) {
    document.body.classList.toggle("dark", data.dark);
    document.body.style.setProperty("--accent", data.accent);
    const style = `https://tiles.openfreemap.org/styles/${data.dark ? "dark" : "positron"}`;
    if (map) map.setStyle(style); else start(style);
  }
  if (data.fit) fit(data.fit, data.closest, false);
  if (data.pins) put(data.pins);
});
// Pressed by the walk through the screens.
window.press = (n) => document.querySelectorAll(".pin")[n].click();
say("loaded");

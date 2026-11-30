import {
  AddRounded, AnimationRounded, HomeRounded, LiveTvRounded, MovieRounded, SearchRounded, SettingsRounded,
} from "@mui/icons-material";
import { Box, ButtonBase, CssBaseline, ThemeProvider, Typography } from "@mui/material";
import { useLibrary } from "@core/library";
import { restore } from "@core/session";
import { initServiceWorker } from "@core/stream";
import { loadTransferState } from "@core/transfers";
import { autoCheck, useUpdates } from "@core/updates";
import { SignIn } from "./SignIn";
import { useEffect, useState } from "react";
import { AddMedia } from "./AddMedia";
import { installHistory, section, useNav, type Route } from "./nav";
import { Player } from "./Player";
import { Browse, Home, Search, SettingsPage, TitlePage } from "./screens";
import { focusFirst, installSpatialNav } from "./spatial";
import { ACCENT, theme } from "./theme";
import { back } from "./nav";
import { useWide } from "./ui";
import { useAutoArt } from "./autoart";
import { installNativeBridge } from "./nativeMedia";
import { useTitles } from "./data";

let bootPromise: Promise<void> | null = null;
function boot() {
  return (bootPromise ||= (async () => {
    installHistory();
    installNativeBridge();
    installSpatialNav(() => back());
    await initServiceWorker();
    await loadTransferState();
    setTimeout(autoCheck, 5000);
    try {
      await restore();
    } catch (e) {
      console.error(e);
    }
  })());
}

const NAV: { route: Route; label: string; Icon: any; match: (r: Route) => boolean }[] = [
  { route: { name: "search" }, label: "Search", Icon: SearchRounded, match: (r) => r.name === "search" },
  { route: { name: "home" }, label: "Home", Icon: HomeRounded, match: (r) => r.name === "home" },
  { route: { name: "browse", cat: "movies" }, label: "Movies", Icon: MovieRounded, match: (r) => r.name === "browse" && r.cat === "movies" },
  { route: { name: "browse", cat: "series" }, label: "TV Series", Icon: LiveTvRounded, match: (r) => r.name === "browse" && r.cat === "series" },
  { route: { name: "browse", cat: "anime" }, label: "Anime", Icon: AnimationRounded, match: (r) => r.name === "browse" && r.cat === "anime" },
  { route: { name: "add" }, label: "Add", Icon: AddRounded, match: (r) => r.name === "add" },
  { route: { name: "settings" }, label: "Settings", Icon: SettingsRounded, match: (r) => r.name === "settings" },
];

/** TVs and computers: a slim rail on the left, like TV apps. */
function Rail({ route }: { route: Route }) {
  const update = useUpdates((s) => s.available && s.latest?.version !== s.dismissed);
  return (
    <Box component="nav" sx={{ position: "fixed", left: 0, top: 0, bottom: 0, width: 88, zIndex: 20, display: "flex", flexDirection: "column", alignItems: "center", gap: 0.5, py: 3,
      background: "linear-gradient(90deg, rgba(11,10,16,0.96) 0%, rgba(11,10,16,0.75) 70%, transparent 100%)" }}>
      <Box component="img" src="./icon.svg" alt="" sx={{ width: 40, height: 40, mb: 3, borderRadius: 1.5 }} />
      {NAV.map((n) => {
        const on = n.match(route);
        return (
          <ButtonBase key={n.label} data-nav data-testid={`nav-${n.label.toLowerCase().replace(/ /g, "-")}`} onClick={() => section(n.route)} aria-label={n.label}
            sx={{ width: 68, py: 1, borderRadius: 2.5, flexDirection: "column", gap: 0.25, color: on ? "#fff" : "rgba(255,255,255,0.55)",
              "&:hover, &:focus-visible": { bgcolor: "rgba(255,255,255,0.1)", color: "#fff", outline: "2px solid #fff" },
              ...(n.label === "Settings" ? { mt: "auto" } : {}) }}>
            <Box sx={{ position: "relative", display: "grid", placeItems: "center" }}>
              <n.Icon sx={{ fontSize: 28 }} />
              {update && n.label === "Settings" && <Box data-testid="update-dot" sx={{ position: "absolute", top: -2, right: -4, width: 9, height: 9, borderRadius: "50%", bgcolor: "#ff4d7d" }} />}
              {on && <Box sx={{ position: "absolute", bottom: -6, width: 18, height: 3, borderRadius: 2, background: ACCENT }} />}
            </Box>
            <Typography sx={{ fontSize: 11, fontWeight: 700, mt: 0.5 }}>{n.label}</Typography>
          </ButtonBase>
        );
      })}
    </Box>
  );
}

/** Phones: tabs at the bottom. */
function Tabs({ route }: { route: Route }) {
  const items = NAV; // all sections, Settings included (updates, sign-out, player)
  const update = useUpdates((s) => s.available && s.latest?.version !== s.dismissed);
  return (
    <Box component="nav" sx={{ position: "fixed", left: 0, right: 0, bottom: 0, zIndex: 20, display: "flex", justifyContent: "space-around",
      pb: "max(8px, env(safe-area-inset-bottom))", pt: 1, bgcolor: "rgba(11,10,16,0.94)", backdropFilter: "blur(16px)", borderTop: "1px solid rgba(255,255,255,0.06)" }}>
      {items.map((n) => {
        const on = n.match(route);
        return (
          <ButtonBase key={n.label} data-nav data-testid={`nav-${n.label.toLowerCase().replace(/ /g, "-")}`} onClick={() => section(n.route)}
            sx={{ flexDirection: "column", flex: 1, minWidth: 0, px: 0.25, py: 0.5, borderRadius: 2, color: on ? "#fff" : "rgba(255,255,255,0.55)" }}>
            <Box sx={{ position: "relative", display: "grid", placeItems: "center" }}>
              <n.Icon />
              {update && n.label === "Settings" && <Box data-testid="update-dot" sx={{ position: "absolute", top: -2, right: -4, width: 8, height: 8, borderRadius: "50%", bgcolor: "#ff4d7d" }} />}
            </Box>
            <Typography sx={{ fontSize: 10.5, fontWeight: 700 }}>{n.label === "TV Series" ? "Series" : n.label}</Typography>
          </ButtonBase>
        );
      })}
    </Box>
  );
}

function Screen({ route }: { route: Route }) {
  switch (route.name) {
    case "home":
      return <Home />;
    case "browse":
      return <Browse cat={route.cat} />;
    case "title":
      return <TitlePage id={route.id} />;
    case "search":
      return <Search />;
    case "settings":
      return <SettingsPage />;
    case "add":
      return <AddMedia cat={route.cat} />;
    default:
      return null;
  }
}

function Shell() {
  const stack = useNav((s) => s.stack);
  const titles = useTitles();
  useAutoArt(titles, true);
  const route = stack[stack.length - 1];
  const wide = useWide();
  const player = route.name === "player" ? route : null;
  // The screen under the player stays mounted, so Back returns to exactly where you were.
  const below = [...stack].reverse().find((r) => r.name !== "player")!;

  useEffect(() => {
    if (player) return;
    window.scrollTo({ top: 0 });
    const id = setTimeout(focusFirst, 60);
    return () => clearTimeout(id);
  }, [route]);

  return (
    <Box sx={{ minHeight: "100dvh", pl: wide ? "88px" : 0, pb: wide ? 0 : "72px" }}>
      {!player && (wide ? <Rail route={below} /> : <Tabs route={below} />)}
      <Box component="main" sx={{ display: player ? "none" : "block" }}>
        <Screen route={below} />
      </Box>
      {player && <Player titleId={player.titleId} fileKey={player.key} fromStart={player.fromStart} />}
    </Box>
  );
}

function Splash() {
  return (
    <Box sx={{ minHeight: "100dvh", display: "grid", placeItems: "center" }}>
      <Box component="img" src="./icon.svg" alt="" sx={{ width: 96, height: 96, borderRadius: 4, animation: "pulse 1.6s ease-in-out infinite",
        "@keyframes pulse": { "0%,100%": { opacity: 0.6, transform: "scale(0.96)" }, "50%": { opacity: 1, transform: "scale(1)" } } }} />
    </Box>
  );
}

export function App() {
  const backend = useLibrary((s) => s.backend);
  const [booted, setBooted] = useState(false);
  useEffect(() => {
    boot().finally(() => setBooted(true));
  }, []);
  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      {!booted ? <Splash /> : backend ? <Shell /> : <SignIn />}
    </ThemeProvider>
  );
}

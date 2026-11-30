import {
  AddRounded, CheckCircleRounded, DeleteOutlineRounded, DriveFileMoveRounded, LogoutRounded, MovieRounded, PlayArrowRounded,
  ReplayRounded, SearchRounded, SubtitlesRounded,
} from "@mui/icons-material";
import {
  Box, Button, ButtonBase, Chip, Dialog, DialogActions, DialogContent, DialogTitle, InputBase, List, ListItemButton, ListItemText, Typography,
} from "@mui/material";
import { APP_NAME, APP_VERSION } from "@config";
import { deleteForever, moveFiles, sync, useLibrary } from "@core/library";
import { logout } from "@core/session";
import { useSettings } from "@core/settings";
import { checkForUpdates, installUpdate, platformName, useUpdates } from "@core/updates";
import { NATIVE_PREF, nativePlayerExists } from "./nativeMedia";
import { useMemo, useState } from "react";
import { useVideoPicture } from "./art";
import { useTitle, useTitles } from "./data";
import { CATS, continueWatching, episodeLabel, fmtDuration, isFinished, nextUp, type Cat, type Title, type Video } from "./model";
import { go, back, replace } from "./nav";
import { clearLocalProgress } from "./progress";
import { ACCENT } from "./theme";
import { Card, GUTTER, Hero, Img, ProgressLine, Row, progressOf, titleMeta } from "./ui";

export function playTitle(t: Title, fromStart = false) {
  const up = nextUp(t);
  go({ name: "player", titleId: t.id, key: up.video.file.key, fromStart: fromStart || up.how === "done" });
}

export function playVideo(t: Title, v: Video, fromStart = false) {
  go({ name: "player", titleId: t.id, key: v.file.key, fromStart });
}

// ---- Home -------------------------------------------------------------------------------

export function Home() {
  const titles = useTitles();
  const syncing = useLibrary((s) => s.syncing);
  const cont = useMemo(() => continueWatching(titles), [titles]);
  if (!titles.length) return syncing ? <Loading text="Loading your library…" /> : <Welcome />;
  const featured = cont[0]?.title || titles[0];
  const byCat = (c: Cat) => titles.filter((t) => t.cat === c);
  const unsorted = byCat("unsorted");
  return (
    <Box sx={{ pb: 8 }}>
      <Hero title={featured} onPlay={() => playTitle(featured)} onInfo={() => go({ name: "title", id: featured.id })} />
      <Box sx={{ mt: { xs: -2, md: -10 }, position: "relative" }}>
        {cont.length > 0 && (
          <Row title="Continue watching" testid="row-continue">
            {cont.map(({ title, up }) => (
              <Card key={title.id} title={title} video={up.video} onClick={() => playVideo(title, up.video)}
                label={title.name}
                sub={title.kind === "show" ? `${up.how === "next" ? "Next: " : ""}${episodeLabel(up.video)} · ${up.video.name}` : up.video.progress ? `${fmtDuration(up.video.progress.d - up.video.progress.t)} left` : undefined}
                progress={up.how === "resume" ? progressOf(up.video) : undefined} />
            ))}
          </Row>
        )}
        <Row title="Recently added" testid="row-recent">
          {titles.slice(0, 20).map((t) => <Card key={t.id} title={t} onClick={() => go({ name: "title", id: t.id })} sub={titleMeta(t)} />)}
        </Row>
        {CATS.map((c) => {
          const list = byCat(c.key);
          return list.length ? (
            <Row key={c.key} title={c.label} testid={`row-${c.key}`}>
              {list.map((t) => <Card key={t.id} title={t} onClick={() => go({ name: "title", id: t.id })} sub={titleMeta(t)} />)}
            </Row>
          ) : null;
        })}
        {unsorted.length > 0 && (
          <Row title="Unsorted · from your downloads" testid="row-unsorted">
            {unsorted.map((t) => <Card key={t.id} title={t} onClick={() => go({ name: "title", id: t.id })} sub="Open to sort into Movies, TV Series or Anime" />)}
          </Row>
        )}
      </Box>
    </Box>
  );
}

function Loading({ text }: { text: string }) {
  return <Box sx={{ minHeight: "70vh", display: "grid", placeItems: "center", color: "text.secondary" }}>{text}</Box>;
}

function Welcome() {
  return (
    <Box sx={{ minHeight: "88vh", display: "grid", placeItems: "center", px: 3, textAlign: "center",
      background: "radial-gradient(60% 50% at 50% 30%, rgba(139,92,255,0.18), transparent 70%)" }}>
      <Box sx={{ maxWidth: 620 }}>
        <MovieRounded sx={{ fontSize: 72, color: "#b393ff" }} />
        <Typography variant="h3" sx={{ mt: 1, fontSize: { xs: 30, md: 44 } }}>Your cinema, on your Telegram</Typography>
        <Typography color="text.secondary" sx={{ mt: 1.5, fontSize: { xs: 15, md: 18 } }}>
          Add movies, TV series and anime. They're stored in a private channel in your Telegram, with posters and seek previews made on
          this device, and stream to every screen you use {APP_NAME} on.
        </Typography>
        <Button data-nav data-nav-autofocus data-testid="welcome-add" size="large" startIcon={<AddRounded />} onClick={() => go({ name: "add" })}
          sx={{ mt: 3, px: 4, py: 1.5, fontSize: 18, background: ACCENT, color: "#fff" }}>
          Add movies & shows
        </Button>
      </Box>
    </Box>
  );
}

// ---- Browse a category ------------------------------------------------------------------

export function Browse({ cat }: { cat: Cat }) {
  const titles = useTitles();
  const [sort, setSort] = useState<"added" | "name" | "year">("added");
  const label = cat === "unsorted" ? "Unsorted" : CATS.find((c) => c.key === cat)!.label;
  const list = useMemo(() => {
    const l = titles.filter((t) => t.cat === cat);
    if (sort === "name") l.sort((a, b) => a.name.localeCompare(b.name));
    if (sort === "year") l.sort((a, b) => (b.year || 0) - (a.year || 0));
    return l;
  }, [titles, cat, sort]);
  return (
    <Box sx={{ px: GUTTER, pt: { xs: 2, md: 5 }, pb: 10 }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 2, flexWrap: "wrap", mb: 3 }}>
        <Typography variant="h3" sx={{ fontSize: { xs: 30, md: 44 }, flex: 1 }}>{label}</Typography>
        {(["added", "name", "year"] as const).map((s) => (
          <Chip key={s} data-nav clickable label={{ added: "Recently added", name: "A–Z", year: "Year" }[s]} onClick={() => setSort(s)}
            color={sort === s ? "primary" : "default"} variant={sort === s ? "filled" : "outlined"} sx={{ "&:focus-visible": { outline: "3px solid #fff" } }} />
        ))}
        {cat !== "unsorted" && <Button data-nav startIcon={<AddRounded />} onClick={() => go({ name: "add", cat })}>Add</Button>}
      </Box>
      {list.length ? (
        <Box sx={{ display: "grid", gridTemplateColumns: { xs: "repeat(2, 1fr)", sm: "repeat(3, 1fr)", md: "repeat(auto-fill, minmax(260px, 1fr))" }, gap: { xs: 1.5, md: 2.5 } }}>
          {list.map((t, i) => <Card key={t.id} title={t} width="100%" autofocus={i === 0} onClick={() => go({ name: "title", id: t.id })} sub={titleMeta(t)} />)}
        </Box>
      ) : (
        <Typography color="text.secondary" sx={{ mt: 6 }}>Nothing here yet.</Typography>
      )}
    </Box>
  );
}

// ---- Title page -------------------------------------------------------------------------

function EpisodeRow({ title, v }: { title: Title; v: Video }) {
  const url = useVideoPicture(v);
  const done = isFinished(v.progress);
  return (
    <ButtonBase data-nav data-testid="episode" onClick={() => playVideo(title, v)} focusRipple={false}
      sx={{ display: "flex", width: "100%", gap: { xs: 1.5, md: 2.5 }, p: { xs: 1, md: 1.5 }, borderRadius: 3, textAlign: "left", alignItems: "center",
        "&:hover, &:focus-visible": { bgcolor: "rgba(255,255,255,0.07)", boxShadow: "inset 0 0 0 2px rgba(255,255,255,0.9)" } }}>
      <Typography sx={{ width: 28, textAlign: "center", fontSize: { xs: 18, md: 24 }, fontWeight: 800, color: "text.secondary", display: { xs: "none", sm: "block" } }}>{v.episode ?? ""}</Typography>
      <Box sx={{ position: "relative", width: { xs: 140, md: 220 }, flexShrink: 0, aspectRatio: "16/9", borderRadius: 2, overflow: "hidden", bgcolor: "#1d1a27" }}>
        <Img url={url} name={v.name} />
        <Box sx={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", opacity: 0.9 }}>
          <PlayArrowRounded sx={{ fontSize: 36, bgcolor: "rgba(0,0,0,0.45)", borderRadius: "50%", p: 0.5 }} />
        </Box>
        {progressOf(v) !== undefined && <ProgressLine value={progressOf(v)!} />}
      </Box>
      <Box sx={{ minWidth: 0, flex: 1 }}>
        <Typography sx={{ fontWeight: 700, fontSize: { xs: 15, md: 18 } }} noWrap>
          {v.episode !== undefined ? `${v.episode}. ` : ""}{v.name}
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
          {done && <CheckCircleRounded sx={{ fontSize: 16, color: "#7ee0a1" }} />}
          {[v.progress?.d ? fmtDuration(v.progress.d) : "", v.sidecars.length + v.art.subs.length ? "Subtitles" : ""].filter(Boolean).join(" · ") || v.file.name}
        </Typography>
      </Box>
    </ButtonBase>
  );
}

export function TitlePage({ id }: { id: string }) {
  const t = useTitle(id);
  const [season, setSeason] = useState<number | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [moving, setMoving] = useState(false);
  const allFiles = useLibrary((s) => s.files);
  if (!t) return <Loading text="This title isn't in your library any more." />;
  const up = nextUp(t);
  const cur = season ?? up.video.season ?? t.seasons[0];
  const eps = t.kind === "show" ? t.videos.filter((v) => (v.season ?? 1) === cur) : [];
  const subs = t.videos.some((v) => v.sidecars.length || v.art.subs.length);

  // Everything stored for this title: videos, their artwork and subtitle files.
  const related = () => {
    const refs = new Set(t.videos.flatMap((v) => [v.ref, v.file.key]));
    return [
      ...t.videos.map((v) => v.file),
      ...t.videos.flatMap((v) => v.sidecars.map((s) => s.file)),
      ...allFiles.filter((f) => f.parts[0]?.meta?.as && refs.has(f.parts[0].meta.as.of)),
    ];
  };

  return (
    <Box sx={{ pb: 10 }}>
      <Hero compact title={t} onPlay={() => playTitle(t)} />
      <Box sx={{ px: GUTTER, mt: 1 }}>
        <Box sx={{ display: "flex", gap: 1.25, flexWrap: "wrap", mb: 3 }}>
          {up.how === "resume" && <Button data-nav startIcon={<ReplayRounded />} onClick={() => playVideo(t, up.video, true)} sx={{ bgcolor: "rgba(255,255,255,0.08)", color: "#fff" }}>Start over</Button>}
          {t.cat === "unsorted" && <Button data-nav data-testid="sort-title" startIcon={<DriveFileMoveRounded />} onClick={() => setMoving(true)} sx={{ bgcolor: "rgba(255,255,255,0.08)", color: "#fff" }}>Move to Movies / Series / Anime</Button>}
          <Button data-nav startIcon={<DeleteOutlineRounded />} onClick={() => setConfirm(true)} sx={{ bgcolor: "rgba(255,255,255,0.08)", color: "#fff" }}>Remove</Button>
          {subs && <Chip icon={<SubtitlesRounded />} label="Subtitles" variant="outlined" sx={{ alignSelf: "center" }} />}
        </Box>

        {t.kind === "show" && (
          <>
            {t.seasons.length > 1 && (
              <Box sx={{ display: "flex", gap: 1, mb: 2, flexWrap: "wrap" }}>
                {t.seasons.map((s) => (
                  <Chip key={s} data-nav clickable label={`Season ${s}`} onClick={() => setSeason(s)} color={s === cur ? "primary" : "default"}
                    variant={s === cur ? "filled" : "outlined"} sx={{ fontSize: 15, py: 2, px: 0.5, "&:focus-visible": { outline: "3px solid #fff" } }} />
                ))}
              </Box>
            )}
            <Typography variant="h6" sx={{ mb: 1 }}>{t.seasons.length > 1 ? `Season ${cur}` : "Episodes"}</Typography>
            <Box sx={{ maxWidth: 1100 }}>{eps.map((v) => <EpisodeRow key={v.file.key} title={t} v={v} />)}</Box>
          </>
        )}
        {t.kind === "movie" && (
          <Box sx={{ maxWidth: 900, color: "text.secondary" }}>
            <Typography variant="body2">File: {t.videos[0].file.name}</Typography>
          </Box>
        )}
      </Box>

      <Dialog open={confirm} onClose={() => setConfirm(false)} PaperProps={{ "data-nav-layer": true } as any}>
        <DialogTitle>Remove “{t.name}”?</DialogTitle>
        <DialogContent>
          <Typography color="text.secondary">
            {t.videos.length === 1 ? "The video" : `All ${t.videos.length} videos`}, its artwork and subtitles are deleted from your Telegram. This can't be undone.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button data-nav data-nav-autofocus onClick={() => setConfirm(false)}>Cancel</Button>
          <Button data-nav color="error" variant="contained" onClick={async () => {
            setConfirm(false);
            const files = related();
            t.videos.forEach((v) => clearLocalProgress(v.file.key));
            await deleteForever(files);
            back();
          }}>Remove</Button>
        </DialogActions>
      </Dialog>
      <Dialog open={moving} onClose={() => setMoving(false)} PaperProps={{ "data-nav-layer": true } as any}>
        <DialogTitle>What is “{t.name}”?</DialogTitle>
        <List>
          {CATS.map((c, i) => (
            <ListItemButton key={c.key} data-nav data-nav-autofocus={i === 0 || undefined} onClick={async () => {
              setMoving(false);
              const dest = c.key === "movies" ? `${c.folder}/${t.name}${t.year ? ` (${t.year})` : ""}` : `${c.folder}/${t.name}`;
              const files = [...t.videos.map((v) => v.file), ...t.videos.flatMap((v) => v.sidecars.map((s) => s.file))];
              await moveFiles(files, dest);
              replace({ name: "browse", cat: c.key });
            }}>
              <ListItemText primary={c.label} secondary={c.key === "movies" ? `Moves to ${c.folder}/${t.name}` : `Moves to ${c.folder}/${t.name}`} />
            </ListItemButton>
          ))}
        </List>
      </Dialog>
    </Box>
  );
}

// ---- Search -----------------------------------------------------------------------------

export function Search() {
  const titles = useTitles();
  const [q, setQ] = useState("");
  const results = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return [];
    return titles.filter((t) => t.name.toLowerCase().includes(s) || t.videos.some((v) => v.name.toLowerCase().includes(s)));
  }, [titles, q]);
  return (
    <Box sx={{ px: GUTTER, pt: { xs: 2, md: 5 }, pb: 10 }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, px: 2, py: 1.25, borderRadius: 3, bgcolor: "rgba(255,255,255,0.08)", maxWidth: 820, mb: 4,
        "&:focus-within": { boxShadow: "0 0 0 2px #fff" } }}>
        <SearchRounded sx={{ fontSize: 30, color: "text.secondary" }} />
        <InputBase autoFocus fullWidth placeholder="Titles, shows, episodes" value={q} onChange={(e) => setQ(e.target.value)}
          inputProps={{ "data-nav": true, "data-testid": "tv-search", "aria-label": "Search" }} sx={{ fontSize: { xs: 20, md: 26 } }} />
      </Box>
      {q && !results.length && <Typography color="text.secondary">No titles match “{q}”.</Typography>}
      <Box sx={{ display: "grid", gridTemplateColumns: { xs: "repeat(2, 1fr)", sm: "repeat(3, 1fr)", md: "repeat(auto-fill, minmax(260px, 1fr))" }, gap: { xs: 1.5, md: 2.5 } }}>
        {results.map((t) => <Card key={t.id} title={t} width="100%" onClick={() => go({ name: "title", id: t.id })} sub={titleMeta(t)} />)}
      </Box>
    </Box>
  );
}

// ---- Settings ---------------------------------------------------------------------------

export function SettingsPage() {
  const { account, backend, syncing, lastSync } = useLibrary();
  const demo = backend?.kind === "demo";
  const rows: [string, string][] = [
    ["Account", demo ? "Demo (stored in this browser)" : account?.name || ""],
    ["Library", backend?.destinationLabel() || ""],
    ["Last synced", lastSync ? new Date(lastSync).toLocaleString() : "—"],
    ["Version", `${APP_NAME} ${APP_VERSION}`],
  ];
  return (
    <Box sx={{ px: GUTTER, pt: { xs: 2, md: 5 }, pb: 10, maxWidth: 900 }}>
      <Typography variant="h3" sx={{ fontSize: { xs: 30, md: 44 }, mb: 3 }}>Settings</Typography>
      {rows.map(([k, v]) => (
        <Box key={k} sx={{ display: "flex", gap: 2, py: 1.5, borderBottom: "1px solid", borderColor: "divider" }}>
          <Typography sx={{ width: 160, color: "text.secondary" }}>{k}</Typography>
          <Typography sx={{ fontWeight: 600 }}>{v}</Typography>
        </Box>
      ))}
      <Box sx={{ display: "flex", gap: 1.5, mt: 3, flexWrap: "wrap" }}>
        <Button data-nav data-nav-autofocus variant="outlined" onClick={() => sync()} disabled={syncing}>{syncing ? "Syncing…" : "Sync now"}</Button>
        <Button data-nav color="error" variant="outlined" startIcon={<LogoutRounded />} onClick={() => logout()}>{demo ? "Leave demo" : "Log out"}</Button>
      </Box>
      <PlayerCard />
      <UpdateCard />
      <BotCard />
      <Typography variant="body2" color="text.secondary" sx={{ mt: 4 }}>
        Your library is a private channel called “Nimbus TV” in your Telegram. Posters and seek previews are stored there too, in the
        hidden .art folder, so every device sees them.
      </Typography>
    </Box>
  );
}

/** The downloader bot can post straight into the Nimbus TV channel; files land in "Unsorted" (or Movies, with NIMBUS_FOLDER=Movies). */
function BotCard() {
  const backend = useLibrary((s) => s.backend);
  const [name, setName] = useState("");
  const [msg, setMsg] = useState("");
  const id = backend?.channelId();
  if (!backend || backend.kind === "demo" || !id) return null;
  return (
    <Box sx={{ mt: 5, p: 3, borderRadius: 3, bgcolor: "rgba(255,255,255,0.04)", border: "1px solid", borderColor: "divider" }}>
      <Typography variant="h6">Downloader bot</Typography>
      <Typography color="text.secondary" sx={{ mt: 0.5, mb: 2 }}>Let your Telegram downloader bot post movies and episodes straight into Nimbus TV.</Typography>
      <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", alignItems: "center" }}>
        <InputBase value={name} onChange={(e) => setName(e.target.value)} placeholder="@your_downloader_bot" inputProps={{ "data-nav": true, "aria-label": "Bot username" }}
          sx={{ px: 2, py: 1, borderRadius: 2, bgcolor: "rgba(255,255,255,0.08)", minWidth: 260 }} />
        <Button data-nav variant="outlined" disabled={name.replace(/[@\s]/g, "").length < 4} onClick={async () => {
          setMsg("Adding…");
          try {
            setMsg(`${await backend.addBotAdmin(name)} can now post into Nimbus TV.`);
          } catch (e: any) {
            setMsg(String(e?.message || e));
          }
        }}>Make admin</Button>
      </Box>
      {msg && <Typography sx={{ mt: 1 }}>{msg}</Typography>}
      <Typography sx={{ mt: 2 }}>Then put these in the bot's .env and restart it:</Typography>
      <Box component="pre" sx={{ mt: 1, p: 1.5, borderRadius: 2, bgcolor: "rgba(0,0,0,0.35)", fontSize: 14, overflowX: "auto" }}>
        {`LEECH_CHAT_ID=${id}\nNIMBUS_CAPTIONS=true\nNIMBUS_FOLDER=Movies`}
      </Box>
      <Typography variant="body2" color="text.secondary">Use NIMBUS_FOLDER=TV Series or Anime for shows, or leave it out to sort downloads yourself from “Unsorted”.</Typography>
    </Box>
  );
}

function UpdateCard() {
  const { checking, latest, available, error } = useUpdates();
  const auto = useSettings((s) => s.autoUpdate);
  const [msg, setMsg] = useState("");
  return (
    <Box data-testid="tv-update" sx={{ mt: 4, p: 3, borderRadius: 3, bgcolor: "rgba(255,255,255,0.04)", border: "1px solid", borderColor: "divider" }}>
      <Typography variant="h6">App updates</Typography>
      <Typography color="text.secondary" sx={{ mt: 0.5 }}>
        {checking ? "Checking…" : available && latest ? `Nimbus TV ${latest.version} is available.` : latest ? `You're up to date (${APP_VERSION}).` : `${APP_NAME} ${APP_VERSION} · ${platformName()}`}
      </Typography>
      {error && <Typography color="warning.main" sx={{ mt: 1 }}>{error}</Typography>}
      <Box sx={{ display: "flex", gap: 1.5, mt: 2 }}>
        {available && latest ? (
          <Button data-nav variant="contained" onClick={async () => setMsg(await installUpdate(latest))}>Update</Button>
        ) : (
          <Button data-nav variant="outlined" disabled={checking} onClick={() => checkForUpdates()}>Check for updates</Button>
        )}
      </Box>
      {msg && <Typography sx={{ mt: 1 }}>{msg}</Typography>}
      <Button data-nav data-testid="auto-update" sx={{ mt: 1.5 }} onClick={() => useSettings.getState().set({ autoUpdate: !auto })}>
        {auto ? "✓ Checking automatically when the app starts (tap to turn off)" : "Automatic check is off (tap to turn on)"}
      </Button>
    </Box>
  );
}

/** Android / Android TV: choose the app's own player (all formats, audio tracks) or the browser's. */
function PlayerCard() {
  const [on, setOn] = useState(() => localStorage.getItem(NATIVE_PREF) !== "off");
  if (!nativePlayerExists()) return null;
  return (
    <Box data-testid="player-card" sx={{ mt: 4, p: 3, borderRadius: 3, bgcolor: "rgba(255,255,255,0.04)", border: "1px solid", borderColor: "divider" }}>
      <Typography variant="h6">Video player</Typography>
      <Typography color="text.secondary" sx={{ mt: 0.5 }}>
        {on
          ? "Using this device's own player: plays HEVC and MKV files the device can decode, and switches audio tracks."
          : "Using the built-in web player (fewer formats, no audio-track switching)."}
      </Typography>
      <Button data-nav variant="outlined" sx={{ mt: 2 }} onClick={() => {
        const next = !on;
        localStorage.setItem(NATIVE_PREF, next ? "on" : "off");
        setOn(next);
      }}>{on ? "Use the web player instead" : "Use the device's player"}</Button>
    </Box>
  );
}

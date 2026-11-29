import { AnimationRounded, CheckCircleRounded, ErrorOutlineRounded, LiveTvRounded, MovieRounded, UploadFileRounded } from "@mui/icons-material";
import { Box, Button, ButtonBase, LinearProgress, TextField, Typography } from "@mui/material";
import { useLibrary } from "@core/library";
import { useRef, useState } from "react";
import { addVideos, clearFinished, folderFor, useAdder, type AddItem } from "./adder";
import { CATS, type Cat } from "./model";
import { back } from "./nav";
import { isVideoName, parseName } from "./parse";
import { ACCENT } from "./theme";
import { GUTTER } from "./ui";

const ICONS = { movies: MovieRounded, series: LiveTvRounded, anime: AnimationRounded };
const HINT = {
  movies: "One video per movie. Subtitle files with the same name come along.",
  series: "Pick the episodes; names like Show.S01E02 are understood.",
  anime: "Pick the episodes; names like [Group] Title - 05 are understood.",
};

export function AddMedia({ cat: initial }: { cat?: Cat }) {
  const [cat, setCat] = useState<Exclude<Cat, "unsorted"> | null>(initial && initial !== "unsorted" ? initial : null);
  const [items, setItems] = useState<AddItem[]>([]);
  const [show, setShow] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const jobs = useAdder((s) => s.jobs);
  const offline = useLibrary((s) => s.offline);

  const pick = (list: FileList | null) => {
    if (!list || !cat) return;
    const all = Array.from(list);
    const vids = all.filter((f) => isVideoName(f.name) || f.type.startsWith("video/"));
    const subs = all.filter((f) => /\.(srt|vtt)$/i.test(f.name));
    const next = vids.map<AddItem>((f) => {
      const p = parseName(f.name);
      const base = f.name.replace(/\.[^.]+$/, "").toLowerCase();
      const mine = subs.filter((s) => s.name.toLowerCase().startsWith(base) || vids.length === 1);
      return { file: f, subs: mine, cat, title: p.title, year: p.year, season: p.season ?? (cat === "movies" ? undefined : 1), episode: p.episode, episodeName: p.episodeName };
    });
    next.sort((a, b) => (a.season ?? 0) - (b.season ?? 0) || (a.episode ?? 0) - (b.episode ?? 0));
    setItems(next);
    if (cat !== "movies") setShow(next[0]?.title || "");
  };

  const set = (i: number, p: Partial<AddItem>) => setItems((l) => l.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const start = () => {
    addVideos(items.map((it) => (cat !== "movies" && show.trim() ? { ...it, title: show.trim() } : it)));
    setItems([]);
  };

  return (
    <Box sx={{ px: GUTTER, pt: { xs: 2, md: 5 }, pb: 10, maxWidth: 1100 }}>
      <Typography variant="h3" sx={{ fontSize: { xs: 30, md: 44 }, mb: 1 }}>Add movies & shows</Typography>
      <Typography color="text.secondary" sx={{ mb: 3 }}>
        Previews are made on this device, then everything is uploaded to your private “Nimbus TV” channel in Telegram.
      </Typography>
      {offline && <Typography color="warning.main" sx={{ mb: 2 }}>You're offline. Connect to add videos.</Typography>}

      <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "repeat(3, 1fr)" }, gap: 2, mb: 3 }}>
        {CATS.map((c, i) => {
          const Icon = ICONS[c.key];
          const on = cat === c.key;
          return (
            <ButtonBase key={c.key} data-nav data-nav-autofocus={i === 0 || undefined} data-testid={`add-cat-${c.key}`} onClick={() => { setCat(c.key); setItems([]); }}
              sx={{ p: 2.5, borderRadius: 3, justifyContent: "flex-start", gap: 2, textAlign: "left", border: "2px solid", borderColor: on ? "transparent" : "rgba(255,255,255,0.12)",
                background: on ? ACCENT : "rgba(255,255,255,0.04)", "&:hover, &:focus-visible": { outline: "3px solid #fff", outlineOffset: 2 } }}>
              <Icon sx={{ fontSize: 40 }} />
              <Box>
                <Typography sx={{ fontWeight: 800, fontSize: 20 }}>{c.label}</Typography>
                <Typography variant="body2" sx={{ opacity: 0.8 }}>{HINT[c.key]}</Typography>
              </Box>
            </ButtonBase>
          );
        })}
      </Box>

      {cat && (
        <>
          <input ref={input} type="file" multiple hidden accept="video/*,.mkv,.avi,.ts,.m2ts,.srt,.vtt" data-testid="add-input" onChange={(e) => { pick(e.target.files); e.target.value = ""; }} />
          <Button data-nav size="large" variant="outlined" startIcon={<UploadFileRounded />} onClick={() => input.current?.click()} disabled={offline} data-testid="add-pick">
            Choose video files{cat !== "movies" ? " (all episodes)" : ""}
          </Button>
        </>
      )}

      {items.length > 0 && (
        <Box sx={{ mt: 3 }}>
          {cat !== "movies" && (
            <TextField label="Show name" value={show} onChange={(e) => setShow(e.target.value)} sx={{ mb: 2, maxWidth: 520 }} fullWidth
              inputProps={{ "data-nav": true, "data-testid": "add-show" }} />
          )}
          {items.map((it, i) => (
            <Box key={i} data-testid="add-item" sx={{ display: "flex", gap: 1.5, alignItems: "center", flexWrap: "wrap", py: 1.25, borderBottom: "1px solid", borderColor: "divider" }}>
              <Typography sx={{ flex: "1 1 240px", minWidth: 0 }} noWrap title={it.file.name}>
                {it.file.name}
                {it.subs.length > 0 && <Typography component="span" color="text.secondary"> · +{it.subs.length} subtitle file{it.subs.length > 1 ? "s" : ""}</Typography>}
              </Typography>
              {cat === "movies" ? (
                <>
                  <TextField size="small" label="Title" value={it.title} onChange={(e) => set(i, { title: e.target.value })} inputProps={{ "data-nav": true }} sx={{ width: 260 }} />
                  <TextField size="small" label="Year" value={it.year || ""} onChange={(e) => set(i, { year: Number(e.target.value) || undefined })} inputProps={{ "data-nav": true, inputMode: "numeric" }} sx={{ width: 90 }} />
                </>
              ) : (
                <>
                  <TextField size="small" label="Season" value={it.season ?? ""} onChange={(e) => set(i, { season: Number(e.target.value) || undefined })} inputProps={{ "data-nav": true, inputMode: "numeric" }} sx={{ width: 90 }} />
                  <TextField size="small" label="Episode" value={it.episode ?? ""} onChange={(e) => set(i, { episode: Number(e.target.value) || undefined })} inputProps={{ "data-nav": true, inputMode: "numeric" }} sx={{ width: 90 }} />
                </>
              )}
              <Typography variant="body2" color="text.secondary" sx={{ flexBasis: "100%" }}>
                → {folderFor(cat !== "movies" && show.trim() ? { ...it, title: show.trim() } : it)}
              </Typography>
            </Box>
          ))}
          <Box sx={{ display: "flex", gap: 1.5, mt: 2.5 }}>
            <Button data-nav data-testid="add-start" size="large" onClick={start} disabled={offline} sx={{ background: ACCENT, color: "#fff", px: 3 }}>
              Add {items.length} video{items.length > 1 ? "s" : ""}
            </Button>
            <Button data-nav size="large" onClick={() => setItems([])}>Cancel</Button>
          </Box>
        </Box>
      )}

      {jobs.length > 0 && (
        <Box sx={{ mt: 5 }}>
          <Box sx={{ display: "flex", alignItems: "center", mb: 1 }}>
            <Typography variant="h6" sx={{ flex: 1 }}>Adding</Typography>
            {jobs.some((j) => j.stage === "done") && <Button data-nav onClick={clearFinished}>Clear finished</Button>}
          </Box>
          {jobs.map((j) => (
            <Box key={j.id} data-testid="add-job" data-stage={j.stage} sx={{ py: 1.25, borderBottom: "1px solid", borderColor: "divider" }}>
              <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                {j.stage === "done" ? <CheckCircleRounded sx={{ color: "#7ee0a1" }} /> : j.stage === "error" ? <ErrorOutlineRounded color="error" /> : null}
                <Typography noWrap sx={{ flex: 1 }}>{j.name}</Typography>
                <Typography variant="body2" color="text.secondary">
                  {{ waiting: "Waiting", previews: "Making previews", uploading: "Uploading", art: "Saving artwork", done: "Added", error: "Failed" }[j.stage]}
                  {j.stage === "previews" || j.stage === "uploading" ? ` · ${Math.round(j.progress * 100)}%` : ""}
                </Typography>
              </Box>
              {(j.stage === "previews" || j.stage === "uploading") && <LinearProgress variant="determinate" value={j.progress * 100} sx={{ mt: 1, borderRadius: 2 }} />}
              {j.note && <Typography variant="body2" color={j.stage === "error" ? "error" : "text.secondary"} sx={{ mt: 0.5 }}>{j.note}</Typography>}
            </Box>
          ))}
          <Button data-nav sx={{ mt: 2 }} onClick={() => back()}>Done</Button>
        </Box>
      )}
    </Box>
  );
}

// People in photos: everyone found in your photos, and each person's photos.
// Works on this device only (see core/people.ts).
import { ArrowBackRounded, CheckCircleRounded, FaceRetouchingNaturalRounded, MoreVertRounded, PersonOffRounded, VisibilityOffRounded, VisibilityRounded } from "@mui/icons-material";
import { Alert, Box, Button, ButtonBase, Dialog, DialogContent, DialogTitle, IconButton, LinearProgress, List, ListItemButton, ListItemIcon, ListItemText, Menu, MenuItem, Typography } from "@mui/material";
import { useMemo, useState, type CSSProperties } from "react";
import { useLibrary } from "../core/library";
import { hidePerson, mergePeople, notThisPerson, PEOPLE_MODELS_MB, peopleAvailable, renamePerson, setPeople, buildPeople, usePeople, type Person, type PersonFace } from "../core/people";
import { useEngines } from "../core/engines";
import { usePhotoAI } from "../core/photoAI";
import type { CloudFile } from "../core/types";
import { useThumb } from "./common";
import { confirm, notify, prompt } from "./store";
import { openFile } from "./viewers/open";

export function usePeopleList(): Person[] {
  const groups = usePeople((s) => s.groups);
  const names = usePeople((s) => s.names);
  const rev = usePeople((s) => s.rev);
  const files = useLibrary((s) => s.files);
  return useMemo(() => buildPeople(groups, names, files), [groups, names, files, rev]);
}

/** A round picture of one face, cut from the photo's thumbnail. */
export function FaceAvatar({ face, size = 88 }: { face: PersonFace; size?: number }) {
  const url = useThumb(face.file);
  const [dim, setDim] = useState<{ w: number; h: number } | null>(null);
  let style: CSSProperties = { width: "100%", height: "100%", objectFit: "cover" };
  if (dim) {
    const [x, y, w, h] = face.b;
    // a square around the face, a bit bigger than it
    const side = Math.max(w * dim.w, h * dim.h) * 1.5;
    const cx = (x + w / 2) * dim.w, cy = (y + h / 2) * dim.h;
    const k = size / side;
    style = { position: "absolute", width: dim.w * k, height: dim.h * k, left: size / 2 - cx * k, top: size / 2 - cy * k, maxWidth: "none" };
  }
  return (
    <Box sx={{ width: size, height: size, borderRadius: "50%", overflow: "hidden", position: "relative", bgcolor: "action.hover", flexShrink: 0 }}>
      {url && <img src={url} alt="" style={style} onLoad={(e) => setDim({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} />}
    </Box>
  );
}

const mb = (n: number) => `${Math.round(n / 1e6)} MB`;

function Status() {
  const { phase, got, size, done, total, error } = usePeople();
  const inside = useEngines((s) => s.bundled);
  if (error) return <Alert severity="warning" sx={{ mb: 2 }} action={<Button color="inherit" size="small" onClick={() => setPeople(true)}>Try again</Button>}>{error}</Alert>;
  if (phase !== "download" && phase !== "index") return null;
  return (
    <Box sx={{ mb: 2 }} data-testid="people-status">
      <Typography variant="body2" color="text.secondary">
        {phase === "download" ? (size ? `${inside ? "Loading" : "Downloading"} the face finder… ${mb(got)} of ${mb(size)}` : "Getting ready…") : `Looking for faces… ${done} of ${total} photos`}
      </Typography>
      <LinearProgress sx={{ mt: 1, maxWidth: 420 }} variant={phase === "download" && !size ? "indeterminate" : "determinate"} value={phase === "download" ? (size ? (got / size) * 100 : 0) : total ? (done / total) * 100 : 0} />
    </Box>
  );
}

function TurnOn() {
  const runtimeKept = usePhotoAI((s) => s.on);
  const inside = useEngines((s) => s.bundled);
  return (
    <Box sx={{ maxWidth: 520, mx: "auto", textAlign: "center", py: 6, px: 2 }} data-testid="people-intro">
      <FaceRetouchingNaturalRounded sx={{ fontSize: 56, color: "primary.main" }} />
      <Typography variant="h6" sx={{ mt: 1 }}>See your photos by who's in them</Typography>
      <Typography color="text.secondary" sx={{ mt: 1 }}>
        Nimbus finds the faces in your photos and puts photos of the same person together. It all happens on this device: your photos and faces aren't sent anywhere.
        {inside ? " The face finder comes with the app." : ` The first time, about ${runtimeKept ? PEOPLE_MODELS_MB : PEOPLE_MODELS_MB + 21} MB is downloaded once.`}
      </Typography>
      <Button variant="contained" sx={{ mt: 3 }} onClick={() => setPeople(true)} data-testid="people-on">Turn on</Button>
    </Box>
  );
}

/** Everyone, as round faces. `open` shows one person. */
export function PeopleGrid({ open, compact }: { open: (pid: string) => void; compact?: boolean }) {
  const on = usePeople((s) => s.on);
  const phase = usePeople((s) => s.phase);
  const people = usePeopleList();
  const [showHidden, setShowHidden] = useState(false);
  if (!peopleAvailable()) return <Typography color="text.secondary" sx={{ p: 3 }}>People in photos doesn't work in this browser.</Typography>;
  if (!on) return <TurnOn />;
  const shown = people.filter((p) => showHidden || !p.hidden);
  const hidden = people.filter((p) => p.hidden).length;
  const size = compact ? 84 : 112;
  return (
    <Box data-testid="people-grid">
      <Status />
      {!people.length && phase !== "download" && (
        <Typography color="text.secondary" sx={{ py: 4, textAlign: "center" }}>
          {phase === "ready" ? "No one yet. People seen in at least two photos show up here." : "People show up here as their faces are found."}
        </Typography>
      )}
      <Box sx={{ display: "grid", gridTemplateColumns: `repeat(auto-fill, minmax(${size + 16}px, 1fr))`, gap: 2 }}>
        {shown.map((p) => (
          <ButtonBase key={p.pid} onClick={() => open(p.pid)} data-testid="person" sx={{ flexDirection: "column", gap: 1, p: 1, borderRadius: 3, opacity: p.hidden ? 0.5 : 1 }}>
            <FaceAvatar face={p.cover} size={size} />
            <Typography fontWeight={600} fontSize={14.5} noWrap sx={{ maxWidth: "100%", color: p.name ? "text.primary" : "text.secondary" }}>{p.name || "Add a name"}</Typography>
            <Typography variant="caption" color="text.secondary" sx={{ mt: -1 }}>{p.files.length} photo{p.files.length === 1 ? "" : "s"}</Typography>
          </ButtonBase>
        ))}
      </Box>
      {hidden > 0 && (
        <Button size="small" sx={{ mt: 2 }} startIcon={showHidden ? <VisibilityOffRounded /> : <VisibilityRounded />} onClick={() => setShowHidden(!showHidden)} data-testid="people-hidden">
          {showHidden ? "Don't show hidden people" : `Show hidden people (${hidden})`}
        </Button>
      )}
      <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 3 }}>
        Faces are found on this device and stay here. Names you give are only on this device too.
      </Typography>
    </Box>
  );
}

function PhotoTile({ file, list, picking, picked, onPick }: { file: CloudFile; list: CloudFile[]; picking: boolean; picked: boolean; onPick: () => void }) {
  const url = useThumb(file);
  return (
    <Box onClick={() => (picking ? onPick() : openFile(file, list))} data-testid="person-photo" data-pic={file.key}
      sx={{ aspectRatio: "1", bgcolor: "action.hover", cursor: "pointer", overflow: "hidden", borderRadius: 1.5, position: "relative", outline: picked ? "3px solid" : "none", outlineColor: "primary.main", outlineOffset: -3 }}>
      {url && <Box component="img" src={url} alt={file.name} loading="lazy" sx={{ width: "100%", height: "100%", objectFit: "cover", opacity: picking && !picked ? 0.75 : 1 }} />}
      {picked && <CheckCircleRounded color="primary" sx={{ position: "absolute", top: 6, right: 6, bgcolor: "background.paper", borderRadius: "50%" }} />}
    </Box>
  );
}

/** One person's photos, with naming and fixing mistakes. */
export function PersonView({ pid, back, onGone }: { pid: string; back: () => void; onGone?: (pid: string) => void }) {
  const people = usePeopleList();
  const p = people.find((x) => x.pid === pid);
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [merging, setMerging] = useState(false);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  if (!p) {
    return (
      <Box sx={{ py: 4 }}>
        <Button startIcon={<ArrowBackRounded />} onClick={back}>People</Button>
        <Typography color="text.secondary" sx={{ mt: 2 }}>This person isn't in your photos any more.</Typography>
      </Box>
    );
  }
  const rename = async () => {
    setMenu(null);
    const name = await prompt(p.name ? "Rename" : "Add a name", "Name", p.name, { ok: "Save", message: "If someone else already has this name, they're joined into one person." });
    if (name === null) return;
    const same = name.trim() && people.find((o) => o.pid !== p.pid && o.name.toLowerCase() === name.trim().toLowerCase());
    await renamePerson(p, name, people);
    if (same) onGone?.(same.pid);
  };
  const fix = async () => {
    const faces = p.faces.filter((f) => picked.has(f.file.key)).map((f) => f.id);
    if (!faces.length) return;
    await notThisPerson(p, faces);
    notify(`${picked.size} photo${picked.size === 1 ? "" : "s"} removed from ${p.name || "this person"}`);
    setPicked(new Set());
    setPicking(false);
  };
  const others = people.filter((o) => o.pid !== p.pid && !o.hidden);
  return (
    <Box data-testid="person-view">
      <Box sx={{ display: "flex", alignItems: "center", gap: 2, mb: 2, flexWrap: "wrap" }}>
        <IconButton onClick={back} aria-label="Back to people" data-testid="person-back"><ArrowBackRounded /></IconButton>
        <FaceAvatar face={p.cover} size={56} />
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <ButtonBase onClick={rename} sx={{ borderRadius: 1, px: 0.5, mx: -0.5 }} data-testid="person-name">
            <Typography variant="h6" noWrap sx={{ color: p.name ? "text.primary" : "primary.main" }}>{p.name || "Add a name"}</Typography>
          </ButtonBase>
          <Typography variant="body2" color="text.secondary">{p.files.length} photo{p.files.length === 1 ? "" : "s"}{p.hidden ? " · Hidden" : ""}</Typography>
        </Box>
        {picking ? (
          <>
            <Button onClick={() => (setPicking(false), setPicked(new Set()))}>Cancel</Button>
            <Button variant="contained" disabled={!picked.size} onClick={fix} data-testid="person-fix-done">Not {p.name || "this person"} ({picked.size})</Button>
          </>
        ) : (
          <IconButton onClick={(e) => setMenu(e.currentTarget)} aria-label="More" data-testid="person-more"><MoreVertRounded /></IconButton>
        )}
      </Box>
      <Menu anchorEl={menu} open={!!menu} onClose={() => setMenu(null)}>
        <MenuItem onClick={rename}>{p.name ? "Rename" : "Add a name"}</MenuItem>
        <MenuItem onClick={() => (setMenu(null), setMerging(true))} disabled={!others.length} data-testid="person-merge">Same person as…</MenuItem>
        <MenuItem onClick={() => (setMenu(null), setPicking(true))} data-testid="person-fix">Remove photos that aren't {p.name || "them"}</MenuItem>
        <MenuItem onClick={async () => {
          setMenu(null);
          if (!p.hidden && !(await confirm(`Hide ${p.name || "this person"}?`, "They won't be shown in People. Their photos stay where they are.", "Hide"))) return;
          await hidePerson(p, !p.hidden);
          if (!p.hidden) back();
        }} data-testid="person-hide">{p.hidden ? "Show in People" : "Hide from People"}</MenuItem>
      </Menu>
      {picking && <Alert severity="info" icon={<PersonOffRounded />} sx={{ mb: 2 }}>Tap the photos that aren't {p.name || "this person"}.</Alert>}
      <Box sx={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(120px, 1fr))", gap: 0.5 }}>
        {p.files.map((f) => (
          <PhotoTile key={f.key} file={f} list={p.files} picking={picking} picked={picked.has(f.key)}
            onPick={() => setPicked((s) => { const n = new Set(s); if (n.has(f.key)) n.delete(f.key); else n.add(f.key); return n; })} />
        ))}
      </Box>
      <Dialog open={merging} onClose={() => setMerging(false)} fullWidth maxWidth="xs">
        <DialogTitle>Same person as…</DialogTitle>
        <DialogContent sx={{ px: 1 }}>
          <List>
            {others.map((o) => (
              <ListItemButton key={o.pid} data-testid="merge-into" onClick={async () => {
                setMerging(false);
                await mergePeople(p, o);
                notify(`Joined with ${o.name || "that person"}`);
                onGone?.(o.pid);
              }}>
                <ListItemIcon sx={{ mr: 1.5 }}><FaceAvatar face={o.cover} size={40} /></ListItemIcon>
                <ListItemText primary={o.name || "No name yet"} secondary={`${o.files.length} photos`} />
              </ListItemButton>
            ))}
          </List>
        </DialogContent>
      </Dialog>
    </Box>
  );
}

/** The whole People area: everyone, or one person. Keeps which one is open itself unless told. */
export function PeoplePage({ pid, setPid, compact }: { pid?: string | null; setPid?: (pid: string | null) => void; compact?: boolean }) {
  const [own, setOwn] = useState<string | null>(null);
  const cur = setPid ? pid ?? null : own;
  const go = setPid || setOwn;
  return cur ? <PersonView pid={cur} back={() => go(null)} onGone={(into) => go(into)} /> : <PeopleGrid open={go} compact={compact} />;
}

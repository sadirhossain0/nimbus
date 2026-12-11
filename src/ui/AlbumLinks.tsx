/** Album links: the per-folder dialog and the Settings list. */
import ContentCopyRounded from "@mui/icons-material/ContentCopyRounded";
import IosShareRounded from "@mui/icons-material/IosShareRounded";
import PhotoLibraryRounded from "@mui/icons-material/PhotoLibraryRounded";
import {
  Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, ListItem, ListItemIcon, ListItemText,
  Radio, RadioGroup, TextField, Typography,
} from "@mui/material";
import { useEffect, useState } from "react";
import {
  type AlbumLink, addNewToAlbum, albumFiles, albumsSupported, createAlbumLink, loadAlbumLinks, newSince, setAlbumPublic,
  stopAlbumLink, useAlbumLinks, webPage,
} from "../core/albumLinks";
import { useLibrary } from "../core/library";
import { baseName } from "../core/meta";
import { busy, confirm, notify, setUI, useUI } from "./store";

const PUBLIC_WARNING =
  "Anyone who gets the link, or finds it, can see these photos in a web browser without Telegram. The link may be forwarded or picked up by search engines. Videos keep their file names and any location stored in them.";

function copy(url: string) {
  navigator.clipboard?.writeText(url).then(() => notify("Link copied"), () => notify(url));
}

function share(url: string, title: string) {
  if (navigator.share) navigator.share({ title, url }).catch(() => {});
  else copy(url);
}

const progress = (verb: string) => (done: number, total: number) => setUI({ busy: `${verb} ${done} of ${total}…` });

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** What the link does, in one line. */
const kind = (a: AlbumLink) => (a.username ? "Public: opens in any browser" : "Private: opens in Telegram");

async function makePublic(a: AlbumLink) {
  if (!(await confirm("Make this album public?", PUBLIC_WARNING, "Make public", true))) return a;
  return (await busy("Making the album public…", () => setAlbumPublic(a, true))) || a;
}

async function makePrivate(a: AlbumLink) {
  if (!(await confirm("Make this album private?", "The public link stops working. You get a new private link that opens in Telegram.", "Make private"))) return a;
  return (await busy("Making the album private…", () => setAlbumPublic(a, false))) || a;
}

async function stop(a: AlbumLink) {
  if (!(await confirm("Stop sharing this album?", `The link for “${a.title}” stops working and the copies in it are deleted. Your own files stay.`, "Stop sharing", true))) return false;
  return (await busy("Stopping the album link…", () => stopAlbumLink(a).then(() => true))) === true;
}

function LinkBox({ a }: { a: AlbumLink }) {
  return (
    <>
      <Box data-testid="album-link" sx={{ p: 1.5, borderRadius: 2, bgcolor: "action.hover", fontFamily: "ui-monospace, Menlo, monospace", fontSize: 13, wordBreak: "break-all" }}>
        {a.link}
      </Box>
      <Box sx={{ display: "flex", gap: 1, mt: 1.5, flexWrap: "wrap" }}>
        <Button variant="contained" startIcon={<ContentCopyRounded />} onClick={() => copy(a.link)}>Copy</Button>
        <Button startIcon={<IosShareRounded />} onClick={() => share(a.link, a.title)}>Share</Button>
      </Box>
      {webPage(a) && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5 }}>
          In a browser the photos are at <Box component="span" sx={{ wordBreak: "break-all" }}>{webPage(a)}</Box>
        </Typography>
      )}
    </>
  );
}

/** "Album link" for one folder: make one, or manage the one made before. */
export function AlbumLinkDialog() {
  const folder = useUI((s) => s.albumFolder);
  const links = useAlbumLinks((s) => s.links);
  const loaded = useAlbumLinks((s) => s.loaded);
  const error = useAlbumLinks((s) => s.error);
  useLibrary((s) => s.files); // count new photos as they arrive
  const [title, setTitle] = useState("");
  const [pub, setPub] = useState("private");
  // Fresh each time it opens: another device may have changed the list.
  useEffect(() => {
    if (folder !== null) void loadAlbumLinks();
  }, [folder]);
  if (folder === null) return null;
  const folderName = folder === "/" ? "Home" : baseName(folder);
  const album = links.find((l) => l.folder === folder);
  const close = () => {
    setUI({ albumFolder: null });
    setTitle("");
    setPub("private");
  };
  const count = albumFiles(folder).length;
  const fresh = album ? newSince(album).length : 0;

  return (
    <Dialog open onClose={close} fullWidth maxWidth="xs" data-testid="album-link-dialog">
      <DialogTitle>Album link for “{folderName}”</DialogTitle>
      <DialogContent>
        {!albumsSupported() ? (
          <Typography color="text.secondary">Album links are available when you're logged in with Telegram.</Typography>
        ) : !loaded ? (
          <Typography color="text.secondary">{error ? `Can't read your album links right now: ${error}` : "Loading…"}</Typography>
        ) : album ? (
          <>
            <Typography color="text.secondary" sx={{ mb: 1.5 }}>{kind(album)} · {plural(album.count, "item")}</Typography>
            <LinkBox a={album} />
            {album.username && <Alert severity="warning" sx={{ mt: 1.5 }}>{PUBLIC_WARNING}</Alert>}
            <Box sx={{ display: "flex", gap: 1, mt: 2, flexWrap: "wrap" }}>
              {fresh > 0 && (
                <Button variant="outlined" data-testid="album-add-new" onClick={() => busy("Adding…", () => addNewToAlbum(album, progress("Adding")))}>
                  Add {plural(fresh, "new one")}
                </Button>
              )}
              <Button variant="outlined" data-testid="album-toggle-public" onClick={() => (album.username ? makePrivate(album) : makePublic(album))}>
                {album.username ? "Make private" : "Make public"}
              </Button>
              <Button color="error" data-testid="album-stop" onClick={async () => { if (await stop(album)) close(); }}>Stop sharing</Button>
            </Box>
          </>
        ) : count === 0 ? (
          <Typography color="text.secondary">There are no photos or videos directly in this folder.</Typography>
        ) : (
          <>
            <Typography color="text.secondary" sx={{ mb: 2 }}>
              Nimbus copies the photos and videos in this folder ({count}) into an album you can send to people. Your notes and tags stay private. Photos added later can be added with one tap.
            </Typography>
            <TextField fullWidth size="small" label="Album name" placeholder={folderName} value={title} onChange={(e) => setTitle(e.target.value)} inputProps={{ maxLength: 100 }} />
            <RadioGroup value={pub} onChange={(e) => setPub(e.target.value)} sx={{ mt: 1.5 }}>
              <FormControlLabel value="private" control={<Radio />} data-testid="album-private"
                label={<ListItemText primary="Private link" secondary="Opens in Telegram. Only people you send it to can join." />} />
              <FormControlLabel value="public" control={<Radio />} data-testid="album-public" sx={{ mt: 1 }}
                label={<ListItemText primary="Public link" secondary="Opens in any web browser, no Telegram needed." />} />
            </RadioGroup>
            {pub === "public" && <Alert severity="warning" sx={{ mt: 1 }}>{PUBLIC_WARNING}</Alert>}
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={close}>{album || !count ? "Done" : "Cancel"}</Button>
        {albumsSupported() && loaded && !album && count > 0 && (
          <Button variant="contained" data-testid="make-album-link" onClick={async () => {
            const r = await busy("Making the album…", () => createAlbumLink(folder, title.trim() || folderName, { public: pub === "public", onProgress: progress("Copying") }));
            if (r?.publicError) notify(`The album was made with a private link. It couldn't be made public: ${r.publicError}`);
          }}>Make link</Button>
        )}
      </DialogActions>
    </Dialog>
  );
}

/** Settings → Album links. */
export function AlbumLinksSettings() {
  const links = useAlbumLinks((s) => s.links);
  const backend = useLibrary((s) => s.backend);
  useEffect(() => {
    if (backend) void loadAlbumLinks();
  }, [backend]);
  return (
    <>
      <ListItem>
        <ListItemIcon><PhotoLibraryRounded /></ListItemIcon>
        <ListItemText primary="Share a folder as an album"
          secondary="Open a folder's menu and choose Album link. Private links open in Telegram; public ones open in any browser." />
      </ListItem>
      {!albumsSupported() ? (
        <ListItem><ListItemText inset secondary="Available when you're logged in with Telegram." /></ListItem>
      ) : !links.length ? (
        <ListItem disablePadding><Typography variant="body2" color="text.secondary" sx={{ pl: 9, pr: 2, pb: 1.5 }}>No album links yet.</Typography></ListItem>
      ) : (
        links.map((a) => (
          <ListItem key={a.id} sx={{ pl: 9 }} data-testid="album-link-row"
            secondaryAction={<Button size="small" onClick={() => setUI({ albumFolder: a.folder })}>Manage</Button>}>
            <ListItemText sx={{ pr: 10 }} primary={a.title} secondary={`${a.folder} · ${kind(a)} · ${plural(a.count, "item")}`}
              primaryTypographyProps={{ noWrap: true }} secondaryTypographyProps={{ noWrap: true }} />
          </ListItem>
        ))
      )}
    </>
  );
}

// Settings → Import from Google Photos.
import { FolderZipRounded } from "@mui/icons-material";
import { Alert, Box, Button, LinearProgress, Link, ListItem, Typography } from "@mui/material";
import { useRef } from "react";
import { create } from "zustand";
import { missing, readTakeout, ROOT, runTakeout, stopTakeout, useTakeout, type ZipEntry } from "../core/takeoutImport";
import type { Found, Item } from "../core/takeout";
import { fmtSize } from "./common";
import { go, notifyError } from "./store";

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** Kept outside the page, so leaving Settings doesn't lose it. */
const usePick = create<{ reading: number | null; found: Found<ZipEntry> | null; todo: Item<ZipEntry>[] }>(() => ({ reading: null, found: null, todo: [] }));

async function read(zips: File[]) {
  usePick.setState({ reading: 0, found: null });
  try {
    const found = await readTakeout(zips, (n) => usePick.setState({ reading: n }));
    usePick.setState({ reading: null, found, todo: missing(found.items) });
  } catch (e) {
    usePick.setState({ reading: null });
    notifyError(e);
  }
}

function Summary({ found, todo }: { found: Found<ZipEntry>; todo: Item<ZipEntry>[] }) {
  const n = found.items.length;
  const count = (f: (i: Item<ZipEntry>) => unknown) => found.items.filter(f).length;
  const lines = [
    `${count((i) => i.taken !== undefined).toLocaleString()} with a date, ${count((i) => i.gps).toLocaleString()} with a place`,
    found.albums.length ? `${plural(found.albums.length, "album")}: ${found.albums.slice(0, 5).join(", ")}${found.albums.length > 5 ? "…" : ""}` : "No albums",
    n > todo.length && `${plural(n - todo.length, "file")} already in Nimbus, left as ${n - todo.length === 1 ? "it is" : "they are"}`,
    found.trashed && `${plural(found.trashed, "file")} in Google's trash, left out`,
    found.locked && `${plural(found.locked, "file")} in Google's locked folder, left out`,
  ].filter(Boolean);
  return (
    <ListItem sx={{ display: "block" }} data-testid="takeout-summary">
      <Typography fontWeight={600}>{plural(n, "photo or video", "photos and videos")} found</Typography>
      {lines.map((l) => <Typography key={String(l)} variant="body2" color="text.secondary">{l}</Typography>)}
      <Box sx={{ mt: 1.5, display: "flex", flexWrap: "wrap", gap: 1 }}>
        <Button variant="contained" disabled={!todo.length} data-testid="takeout-start" onClick={() => { usePick.setState({ found: null }); runTakeout(todo); }}>
          {todo.length ? `Import ${todo.length.toLocaleString()} (${fmtSize(todo.reduce((s, i) => s + i.entry.size, 0))})` : "Nothing new to import"}
        </Button>
        <Button onClick={() => usePick.setState({ found: null })}>Cancel</Button>
      </Box>
    </ListItem>
  );
}

export function TakeoutSettings() {
  const input = useRef<HTMLInputElement>(null);
  const { reading, found, todo } = usePick();
  const s = useTakeout();
  const running = s.state === "running";
  const at = s.done + s.failed;
  return (
    <>
      <ListItem>
        <Typography variant="body2" color="text.secondary">
          Brings in your Google Photos with their dates, places, albums, favorites and descriptions. At{" "}
          <Link href="https://takeout.google.com" target="_blank" rel="noopener noreferrer">takeout.google.com</Link>, choose only Google Photos and the
          .zip file type. When Google sends you the download, choose all of its ZIP files here together. No need to unpack them.
        </Typography>
      </ListItem>
      {s.state !== "idle" && !found && reading === null && (
        <ListItem sx={{ display: "block" }} data-testid="takeout-progress">
          <Typography variant="body2" sx={{ mb: 1 }}>
            {running ? `Importing ${Math.min(at + 1, s.total).toLocaleString()} of ${s.total.toLocaleString()}. Keep Nimbus open.`
              : s.state === "stopped" ? `Stopped after ${s.done.toLocaleString()} of ${s.total.toLocaleString()}. Choose the same ZIP files again to carry on.`
              : `${plural(s.done, "file")} imported into ${ROOT}`}
          </Typography>
          {running && <LinearProgress variant="determinate" value={(at / Math.max(1, s.total)) * 100} sx={{ borderRadius: 1, height: 6 }} />}
          {s.failed > 0 && <Alert severity="warning" sx={{ mt: 1 }}>{plural(s.failed, "file")} didn't upload: {s.why} Choose the ZIP files again to retry.</Alert>}
        </ListItem>
      )}
      {reading !== null && (
        <ListItem sx={{ display: "block" }}>
          <Typography variant="body2" sx={{ mb: 1 }}>Looking through the ZIP files…</Typography>
          <LinearProgress variant={reading ? "determinate" : "indeterminate"} value={reading * 100} sx={{ borderRadius: 1, height: 6 }} />
        </ListItem>
      )}
      {found && <Summary found={found} todo={todo} />}
      {!found && reading === null && (
        <ListItem sx={{ gap: 1, flexWrap: "wrap" }}>
          {running ? <Button variant="outlined" data-testid="takeout-stop" onClick={stopTakeout}>Stop</Button>
            : <Button variant="outlined" startIcon={<FolderZipRounded />} data-testid="takeout-pick" onClick={() => input.current?.click()}>Choose ZIP files…</Button>}
          {s.state === "done" && s.done > 0 && <Button onClick={() => go("files", { mode: "browse", folder: ROOT, category: "all", query: "", searchOpen: false, page: null })}>Open the folder</Button>}
        </ListItem>
      )}
      <input ref={input} type="file" multiple hidden accept=".zip,application/zip,application/x-zip-compressed" data-testid="takeout-input"
        onChange={(e) => { const l = Array.from(e.target.files || []); e.target.value = ""; if (l.length) read(l); }} />
    </>
  );
}

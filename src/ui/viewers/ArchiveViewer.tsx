import { plainText } from "../../core/plainError";
import { ArrowBackRounded, CloudUploadRounded, DownloadRounded, FolderRounded, InsertDriveFileRounded, LockRounded, VisibilityRounded } from "@mui/icons-material";
import { Alert, Box, Button, Checkbox, CircularProgress, Dialog, IconButton, List, ListItemButton, ListItemIcon, ListItemText, Typography } from "@mui/material";
import { useEffect, useMemo, useState } from "react";
import { extract, openArchive, PasswordError, unlockRar, type ArchiveSession } from "../../core/archive";
import { categoryOf, extOf, joinPath } from "../../core/meta";
import { saveBlob } from "../../core/stream";
import { enqueueUploads } from "../../core/transfers";
import type { CloudFile } from "../../core/types";
import { fmtSize } from "../common";
import { busy, go, notify, pickFolder, prompt, setUI, ui } from "../store";
import { TextViewer } from "./TextViewer";
import { TEXT_EXT } from "./open";

const dirOf = (p: string) => p.replace(/\/+$/, "").split("/").slice(0, -1).join("/");
const nameOf = (p: string) => p.replace(/\/+$/, "").split("/").pop() || p;

export function ArchiveViewer({ file }: { file: CloudFile }) {
  const [s, setS] = useState<ArchiveSession | null>(null);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState(0);
  const [dir, setDir] = useState("");
  const [sel, setSel] = useState<string[]>([]);
  const [password, setPassword] = useState<string | undefined>();
  const [preview, setPreview] = useState<{ name: string; blob: Blob } | null>(null);

  useEffect(() => {
    openArchive(file, (n) => setProgress(n / file.size)).then(async (session) => {
      if (session.type === "rar" && session.encrypted && !session.entries.length) {
        const pw = await prompt("Password needed", "Archive password", "", { password: true, ok: "Unlock" });
        if (pw === null) return setError("This archive is password protected.");
        try {
          await unlockRar(session, pw);
          setPassword(pw);
        } catch {
          return setError("Wrong password.");
        }
      }
      setS(session);
    }).catch((e) => setError(plainText(e)));
  }, [file.key]);

  // Show the archive's folder tree, including folders only implied by file paths.
  const listing = useMemo(() => {
    if (!s) return { dirs: [] as string[], files: [] as any[] };
    const dirs = new Set<string>();
    const files: any[] = [];
    for (const e of s.entries) {
      const path = e.path.replace(/\/+$/, "");
      const parent = dirOf(path);
      if (parent === dir) (e.dir ? dirs.add(path) : files.push(e));
      else if (parent.startsWith(dir ? dir + "/" : "")) {
        const rest = parent.slice(dir ? dir.length + 1 : 0).split("/")[0];
        if (rest) dirs.add(dir ? `${dir}/${rest}` : rest);
      }
    }
    return { dirs: [...dirs].sort(), files: files.sort((a, b) => a.path.localeCompare(b.path)) };
  }, [s, dir]);

  async function withPassword<T>(fn: (pw?: string) => Promise<T>): Promise<T | undefined> {
    let pw = password;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await fn(pw);
        if (pw) setPassword(pw);
        return r;
      } catch (e) {
        if (!(e instanceof PasswordError)) throw e;
        const label = ui().busy;
        setUI({ busy: "" }); // the busy overlay would cover the password dialog
        const got = await prompt(e.message, "Archive password", "", { password: true, ok: "Unlock" });
        setUI({ busy: label });
        if (got === null) return undefined;
        pw = got;
      }
    }
    notify("Wrong password");
  }

  const extractToCloud = async (paths: string[] | null) => {
    const dest = await pickFolder("Extract to…", "Extract here");
    if (dest == null) return;
    const target = joinPath(dest, file.name.replace(/\.[^.]+$/, ""));
    const out = await busy("Extracting…", () => withPassword((pw) => extract(s!, paths, pw, (p) => setUI({ busy: `Extracting ${nameOf(p)}…` }))));
    if (!out) return;
    for (const { path, blob } of out) {
      const folder = joinPath(target, dirOf(path));
      enqueueUploads([new File([blob], nameOf(path), { lastModified: Date.now() })], folder);
    }
    notify(`Uploading ${out.length} extracted file${out.length === 1 ? "" : "s"} to ${target}`, { label: "View", run: () => go("transfers") });
  };

  const saveToDevice = async (paths: string[]) => {
    const out = await busy("Extracting…", () => withPassword((pw) => extract(s!, paths, pw)));
    out?.forEach(({ path, blob }) => saveBlob(blob, nameOf(path)));
  };

  const open = async (path: string) => {
    const out = await busy("Opening…", () => withPassword((pw) => extract(s!, [path], pw)));
    if (!out?.[0]) return;
    const cat = categoryOf(path);
    if (cat === "photo" || TEXT_EXT.includes(extOf(path))) setPreview({ name: nameOf(path), blob: out[0].blob });
    else saveBlob(out[0].blob, nameOf(path));
  };

  const toggle = (p: string) => setSel((v) => (v.includes(p) ? v.filter((x) => x !== p) : [...v, p]));
  const total = s?.entries.filter((e) => !e.dir).length || 0;

  return (
    <Box className="nb-view" sx={{ position: "fixed", inset: 0, zIndex: 1300, bgcolor: "background.default", display: "flex", flexDirection: "column" }} data-testid="archive-viewer">
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, p: 1, pt: "max(8px, var(--top-inset))", borderBottom: 1, borderColor: "divider" }}>
        <IconButton onClick={() => (dir ? setDir(dirOf(dir)) : setUI({ viewer: null }))} aria-label="Back"><ArrowBackRounded /></IconButton>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography noWrap fontWeight={600}>{dir ? nameOf(dir) : file.name}</Typography>
          <Typography variant="caption" color="text.secondary">{s ? `${s.type.toUpperCase()} · ${total} files${s.encrypted ? " · 🔒 encrypted" : ""}` : "Opening…"}</Typography>
        </Box>
      </Box>
      {s && (
        <Box sx={{ display: "flex", gap: 1, p: 1.5, flexWrap: "wrap" }}>
          <Button variant="contained" startIcon={<CloudUploadRounded />} onClick={() => extractToCloud(sel.length ? sel : null)}>
            {sel.length ? `Extract ${sel.length} to cloud` : "Extract all to cloud"}
          </Button>
          {sel.length > 0 && <Button variant="outlined" startIcon={<DownloadRounded />} onClick={() => saveToDevice(sel)}>Save to device</Button>}
        </Box>
      )}
      <Box sx={{ flex: 1, overflow: "auto" }}>
        {!s && !error && <Box sx={{ textAlign: "center", mt: 8 }}><CircularProgress /><Typography sx={{ mt: 1 }}>{progress ? `Reading ${Math.round(progress * 100)}%` : "Reading archive…"}</Typography></Box>}
        {error && <Alert severity="error" sx={{ m: 2 }}>{error}</Alert>}
        <List>
          {listing.dirs.map((d) => (
            <ListItemButton key={d} onClick={() => setDir(d)}>
              <ListItemIcon><FolderRounded color="primary" /></ListItemIcon>
              <ListItemText primary={nameOf(d)} />
            </ListItemButton>
          ))}
          {listing.files.map((e) => (
            <ListItemButton key={e.path} onClick={() => open(e.path)} data-testid="archive-entry">
              <Checkbox edge="start" checked={sel.includes(e.path)} onClick={(ev) => { ev.stopPropagation(); toggle(e.path); }} />
              <ListItemIcon sx={{ minWidth: 36 }}>{e.encrypted ? <LockRounded fontSize="small" /> : <InsertDriveFileRounded fontSize="small" />}</ListItemIcon>
              <ListItemText primary={nameOf(e.path)} secondary={fmtSize(e.size)} primaryTypographyProps={{ noWrap: true }} />
              <VisibilityRounded fontSize="small" color="disabled" />
            </ListItemButton>
          ))}
        </List>
      </Box>
      {preview && categoryOf(preview.name) === "photo" && (
        <Dialog open fullScreen onClose={() => setPreview(null)}>
          <Box sx={{ bgcolor: "#000", height: "100%", display: "grid", placeItems: "center", position: "relative" }} onClick={() => setPreview(null)}>
            <Box component="img" src={URL.createObjectURL(preview.blob)} sx={{ maxWidth: "100%", maxHeight: "100%" }} />
            <Typography sx={{ position: "absolute", top: 16, left: 16, color: "#fff" }}>{preview.name}</Typography>
          </Box>
        </Dialog>
      )}
      {preview && categoryOf(preview.name) !== "photo" && <TextViewer blob={preview.blob} title={preview.name} onClose={() => setPreview(null)} />}
    </Box>
  );
}


// Rename many files at once: replace text, name + number, or add text. Extensions are kept.
import { plainText } from "../core/plainError";
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, LinearProgress, MenuItem, TextField, ToggleButton, ToggleButtonGroup, Typography } from "@mui/material";
import { useMemo, useState } from "react";
import { renameFile, useLibrary } from "../core/library";
import { extOf } from "../core/meta";
import type { CloudFile } from "../core/types";
import { notify, setUI, useUI } from "./store";

type Mode = "replace" | "number" | "add";

function split(name: string) {
  const e = extOf(name);
  return e && name.length > e.length + 1 ? { base: name.slice(0, -(e.length + 1)), ext: "." + name.slice(-e.length) } : { base: name, ext: "" };
}

export function newNames(files: CloudFile[], mode: Mode, o: { find: string; repl: string; text: string; start: number; order: "date" | "name"; where: "before" | "after" }) {
  if (mode === "number") {
    const sorted = [...files].sort((a, b) => (o.order === "name" ? a.name.localeCompare(b.name, undefined, { numeric: true }) : (a.taken || a.date) - (b.taken || b.date)));
    const digits = String(o.start + files.length - 1).length;
    const by = new Map(sorted.map((f, i) => [f.key, `${o.text.trim() || "File"} ${String(o.start + i).padStart(digits, "0")}${split(f.name).ext}`]));
    return files.map((f) => by.get(f.key)!);
  }
  return files.map((f) => {
    const { base, ext } = split(f.name);
    if (mode === "add") return o.where === "before" ? `${o.text}${base}${ext}` : `${base}${o.text}${ext}`;
    if (!o.find) return f.name;
    const re = new RegExp(o.find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    return `${base.replace(re, o.repl)}${ext}`;
  });
}

export function RenameManyDialog() {
  const target = useUI((s) => s.renameMany);
  const all = useLibrary((s) => s.files);
  const [mode, setMode] = useState<Mode>("number");
  const [o, setO] = useState({ find: "", repl: "", text: "", start: 1, order: "date" as "date" | "name", where: "after" as "before" | "after" });
  const [run, setRun] = useState<{ done: number; error?: string } | null>(null);
  const files = target || [];
  const names = useMemo(() => newNames(files, mode, o), [files, mode, o]);
  const problems = useMemo(() => {
    const out = new Map<string, string>();
    const chosen = new Set(files.map((f) => f.key));
    const taken = new Map<string, number>();
    files.forEach((f, i) => {
      const k = `${f.folder}\n${names[i].toLowerCase()}`;
      taken.set(k, (taken.get(k) || 0) + 1);
    });
    files.forEach((f, i) => {
      const n = names[i];
      if (!n.trim() || /[\\/]/.test(n)) out.set(f.key, "Not a valid name");
      else if ((taken.get(`${f.folder}\n${n.toLowerCase()}`) || 0) > 1) out.set(f.key, "Two files would get this name");
      else if (all.some((x) => !x.trashed && !chosen.has(x.key) && x.folder === f.folder && x.name.toLowerCase() === n.toLowerCase())) out.set(f.key, "A file with this name is already in the folder");
    });
    return out;
  }, [files, names, all]);
  if (!target) return null;
  const changes = files.filter((f, i) => names[i] !== f.name).length;
  const close = () => {
    if (run && run.done < files.length && !run.error) return;
    setUI({ renameMany: null });
    setRun(null);
  };
  const apply = async () => {
    setRun({ done: 0 });
    let done = 0;
    for (let i = 0; i < files.length; i++) {
      if (names[i] === files[i].name) {
        setRun({ done: ++done });
        continue;
      }
      try {
        await renameFile(files[i], names[i]);
        setRun({ done: ++done });
      } catch (e: any) {
        setRun({ done, error: `Renamed ${done} of ${files.length}. Stopped at “${files[i].name}”: ${plainText(e)}` });
        return;
      }
    }
    notify(`Renamed ${files.length} file${files.length === 1 ? "" : "s"}`);
    setUI({ renameMany: null, selected: [] });
    setRun(null);
  };
  const field = (k: keyof typeof o, label: string, extra: object = {}) => (
    <TextField size="small" label={label} value={o[k]} onChange={(e) => setO({ ...o, [k]: k === "start" ? Math.max(0, parseInt(e.target.value) || 0) : e.target.value })} {...extra} />
  );
  return (
    <Dialog open onClose={close} fullWidth maxWidth="sm" data-testid="rename-many">
      <DialogTitle>Rename {files.length} files</DialogTitle>
      <DialogContent>
        <ToggleButtonGroup exclusive size="small" fullWidth value={mode} onChange={(_, v) => v && setMode(v)} sx={{ mb: 2, mt: 0.5 }}>
          <ToggleButton value="number">Name + number</ToggleButton>
          <ToggleButton value="replace">Replace text</ToggleButton>
          <ToggleButton value="add">Add text</ToggleButton>
        </ToggleButtonGroup>
        <Box sx={{ display: "flex", gap: 1.5, flexWrap: "wrap", "& > *": { flex: "1 1 140px" } }}>
          {mode === "number" && <>{field("text", "Name", { autoFocus: true, placeholder: "Sylhet trip", inputProps: { "data-testid": "rename-text" } })}{field("start", "Start at", { type: "number" })}
            <TextField size="small" select label="Number in order of" value={o.order} onChange={(e) => setO({ ...o, order: e.target.value as any })}><MenuItem value="date">Date taken</MenuItem><MenuItem value="name">Current name</MenuItem></TextField></>}
          {mode === "replace" && <>{field("find", "Find", { autoFocus: true, inputProps: { "data-testid": "rename-find" } })}{field("repl", "Replace with", { inputProps: { "data-testid": "rename-repl" } })}</>}
          {mode === "add" && <>{field("text", "Text", { autoFocus: true, inputProps: { "data-testid": "rename-add" } })}
            <TextField size="small" select label="Where" value={o.where} onChange={(e) => setO({ ...o, where: e.target.value as any })}><MenuItem value="before">Before the name</MenuItem><MenuItem value="after">After the name</MenuItem></TextField></>}
        </Box>
        <Typography fontSize={13} color="text.secondary" sx={{ mt: 2, mb: 0.75 }}>Preview · file extensions stay the same</Typography>
        <Box sx={{ maxHeight: 260, overflow: "auto", border: 1, borderColor: "divider", borderRadius: 2 }} data-testid="rename-preview">
          {files.slice(0, 200).map((f, i) => (
            <Box key={f.key} sx={{ display: "grid", gridTemplateColumns: "1fr auto 1fr", gap: 1, alignItems: "center", px: 1.5, py: 0.75, borderBottom: 1, borderColor: "divider", fontSize: 13.5 }}>
              <Box sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "text.secondary" }}>{f.name}</Box>
              <Box sx={{ color: "text.disabled" }}>→</Box>
              <Box sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 600, color: problems.has(f.key) ? "error.main" : undefined }} title={problems.get(f.key)}>{names[i]}</Box>
            </Box>
          ))}
        </Box>
        {problems.size > 0 && <Alert severity="error" sx={{ mt: 1.5 }}>{[...problems.values()][0]} ({problems.size} file{problems.size > 1 ? "s" : ""}).</Alert>}
        {run && <Box sx={{ mt: 2 }}><LinearProgress variant="determinate" value={(run.done / files.length) * 100} /><Typography fontSize={13} color="text.secondary" sx={{ mt: 0.5 }}>{run.done} of {files.length}</Typography></Box>}
        {run?.error && <Alert severity="warning" sx={{ mt: 1.5 }}>{run.error}</Alert>}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={close} disabled={!!run && !run.error}>{run?.error ? "Close" : "Cancel"}</Button>
        {!run?.error && <Button variant="contained" onClick={apply} disabled={!changes || problems.size > 0 || !!run} data-testid="rename-apply">Rename {changes || ""}</Button>}
      </DialogActions>
    </Dialog>
  );
}

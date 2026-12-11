import { ArrowBackRounded, ChevronRightRounded, CleaningServicesRounded, DeleteSweepRounded, FolderCopyRounded, HistoryRounded, OfflinePinRounded, VideoFileRounded, WarningAmberRounded } from "@mui/icons-material";
import { Box, Button, Card, IconButton, List, ListItemButton, ListItemIcon, ListItemText, Typography } from "@mui/material";
import { useEffect, useMemo, useState } from "react";
import { useBackups } from "../core/backup";
import { CAMERA_ID } from "../core/cameraRoll";
import { MAX_VERSIONS, deleteAllVersions, sync, useLibrary } from "../core/library";
import { backupsLine, filesLine, telegramLine, type Line, type Tone } from "../core/libraryHealth";
import { chunkCacheSize, clearChunkCache } from "../core/reader";
import { clearThumbCache, thumbCacheSize } from "../core/thumbs";
import { useHealth } from "../core/backupHealth";
import { allVerdicts } from "./BackupHealth";
import { useOffline } from "../core/offline";
import type { Category, CloudFile } from "../core/types";
import { CATEGORIES, FileRow, fmtSize, useCategoryColor } from "./common";
import { busyOk, confirm, go, notify, searchFor, setUI, useUI } from "./store";
import { openFile } from "./viewers/open";

function Bar({ value, max, color }: { value: number; max: number; color?: string }) {
  return (
    <Box sx={{ height: 8, borderRadius: 4, bgcolor: "action.hover", overflow: "hidden", mt: 0.5 }}>
      <Box sx={{ width: `${max ? Math.max(2, (value / max) * 100) : 0}%`, height: "100%", bgcolor: color || "primary.main", borderRadius: 4 }} />
    </Box>
  );
}

function CatRow({ cat, size, count, max }: { cat: Category; size: number; count: number; max: number }) {
  const { bar } = useCategoryColor(cat);
  const label = CATEGORIES.find((c) => c.key === cat)!.label;
  return (
    <Box sx={{ mb: 1.25 }}>
      <Box sx={{ display: "flex", justifyContent: "space-between" }}>
        <Typography variant="body2">{label} <Box component="span" sx={{ color: "text.secondary" }}>· {count}</Box></Typography>
        <Typography variant="body2" fontWeight={700}>{fmtSize(size)}</Typography>
      </Box>
      <Bar value={size} max={max} color={bar} />
    </Box>
  );
}

const TONE: Record<Tone, string> = { ok: "success.main", busy: "info.main", warn: "warning.main", bad: "error.main" };
const TONE_WORD: Record<Tone, string> = { ok: "Fine", busy: "Working", warn: "Needs a look", bad: "Problem" };

function HealthRow({ id, label, line, action, onClick, last }: { id: string; label: string; line: Line; action?: React.ReactNode; onClick?: () => void; last?: boolean }) {
  const body = (
    <>
      <Box role="img" aria-label={TONE_WORD[line.tone]} sx={{ width: 10, height: 10, borderRadius: "50%", bgcolor: TONE[line.tone], flexShrink: 0, mt: 0.75 }} />
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography variant="caption" color="text.secondary" sx={{ display: "block", lineHeight: 1.4 }}>{label}</Typography>
        <Typography variant="body2" fontWeight={600}>{line.title}</Typography>
        {line.detail && <Typography variant="body2" color="text.secondary">{line.detail}</Typography>}
      </Box>
    </>
  );
  const sx = { display: "flex", alignItems: "flex-start", gap: 1.5, px: 2, py: 1.25, borderBottom: last ? 0 : 1, borderColor: "divider" };
  return onClick ? (
    <ListItemButton data-testid={`health-${id}`} data-tone={line.tone} onClick={onClick} sx={sx}>{body}<ChevronRightRounded color="disabled" sx={{ alignSelf: "center" }} /></ListItemButton>
  ) : (
    <Box data-testid={`health-${id}`} data-tone={line.tone} sx={{ ...sx, alignItems: "center" }}>{body}{action}</Box>
  );
}

function HealthCard({ missing, dupCount, dupSize }: { missing: number; dupCount: number; dupSize: number }) {
  const demo = useLibrary((s) => s.backend?.kind === "demo");
  const syncing = useLibrary((s) => s.syncing);
  const lastSync = useLibrary((s) => s.lastSync);
  const error = useLibrary((s) => s.error);
  const offline = useLibrary((s) => s.offline);
  useBackups((s) => s.status);
  useBackups((s) => s.list);
  useHealth((s) => s.byId);
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 30_000); return () => clearInterval(t); }, []);
  const [cache, setCache] = useState<number | null>(null);
  const measure = async () => setCache((await thumbCacheSize()) + chunkCacheSize());
  useEffect(() => { measure().catch(() => setCache(0)); }, []);

  const tg = telegramLine({ demo, offline, syncing, error, lastSync });
  const backups = backupsLine(allVerdicts().map(({ b, v }) => ({ name: b.id === CAMERA_ID ? "Camera backup" : b.name, v })));
  const filesL = filesLine({ missing, dupCount, dupSize: fmtSize(dupSize) });
  const fileMode = missing ? "missing" : dupCount ? "duplicates" : null;
  const cacheLine: Line = { tone: "ok", title: cache == null ? "Measuring…" : `${fmtSize(cache)} of thumbnails and video`, detail: "Saved on this device to open things faster. Clearing it is safe." };

  return (
    <Card sx={{ mb: 3 }} data-testid="library-health">
      <List disablePadding>
        <HealthRow id="telegram" label="Telegram" line={tg}
          action={!demo && !syncing ? <Button size="small" onClick={() => sync().catch(() => {})} data-testid="health-sync">Check now</Button> : undefined} />
        {backups && <HealthRow id="backups" label="Backups" line={backups} onClick={() => setUI({ backupHealth: true })} />}
        <HealthRow id="files" label="Files" line={filesL}
          onClick={fileMode ? () => go("files", { mode: fileMode, category: "all", query: "", page: null }) : undefined} />
        <HealthRow id="cache" label="Cache on this device" line={cacheLine} last
          action={cache ? <Button size="small" data-testid="health-clear-cache" onClick={async () => { await clearThumbCache(); clearChunkCache(); await measure(); notify("Cache cleared"); }}>Clear</Button> : undefined} />
      </List>
    </Card>
  );
}

const monthKey = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };
const monthLabel = (k: string, long = false) => new Date(Number(k.slice(0, 4)), Number(k.slice(5)) - 1, 1).toLocaleDateString("en-GB", { month: long ? "long" : "short", year: "numeric" });

export function Insights() {
  const files = useLibrary((s) => s.files);
  const offlineKeys = useOffline((s) => s.keys);
  const live = useMemo(() => files.filter((f) => !f.trashed), [files]);
  const total = live.reduce((s, f) => s + f.size, 0);

  const versions = useLibrary((s) => s.versions);
  const data = useMemo(() => {
    const cats = CATEGORIES.map((c) => {
      const l = live.filter((f) => f.category === c.key);
      return { cat: c.key, count: l.length, size: l.reduce((s, f) => s + f.size, 0) };
    }).filter((c) => c.count).sort((a, b) => b.size - a.size);

    const months = new Map<string, { size: number; count: number }>();
    for (const f of live) {
      const k = monthKey(f.date);
      const m = months.get(k) || { size: 0, count: 0 };
      m.size += f.size;
      m.count++;
      months.set(k, m);
    }
    const monthList = [...months.entries()].sort((a, b) => b[0].localeCompare(a[0])).slice(0, 12);

    const top = new Map<string, number>();
    for (const f of live) {
      const parts = f.folder.split("/").filter(Boolean);
      const key = parts.length ? "/" + parts[0] : "Home (no folder)";
      top.set(key, (top.get(key) || 0) + f.size);
    }
    const folderList = [...top.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);

    const largest = [...live].sort((a, b) => b.size - a.size).slice(0, 10);

    const by = new Map<string, CloudFile[]>();
    for (const f of live) {
      const k = f.hash ? `h:${f.hash}` : `n:${f.name.toLowerCase()}|${f.size}`;
      by.set(k, [...(by.get(k) || []), f]);
    }
    const dupGroups = [...by.values()].filter((g) => g.length > 1);
    const dupSize = dupGroups.reduce((s, g) => s + g[0].size * (g.length - 1), 0);
    const dupCount = dupGroups.reduce((s, g) => s + g.length - 1, 0);
    const trash = files.filter((f) => f.trashed);
    const missing = live.filter((f) => f.missing.length);
    const bigVideos = live.filter((f) => f.category === "video" && f.size >= 1024 ** 3);
    const offline = live.filter((f) => offlineKeys.has(f.key));
    return { cats, monthList, folderList, largest, dupGroups, dupSize, dupCount, trash, missing, bigVideos, offline };
  }, [live, files, offlineKeys]);

  const thisMonth = data.monthList[0];
  const tips: { icon: React.ReactNode; title: string; text: string; run: () => void }[] = [];
  if (data.dupCount) tips.push({ icon: <FolderCopyRounded color="warning" />, title: `${data.dupCount} duplicate file${data.dupCount > 1 ? "s" : ""} use ${fmtSize(data.dupSize)}`, text: "Review them and delete the copies you don't need.", run: () => go("files", { mode: "duplicates", category: "all", query: "", page: null }) });
  if (data.trash.length) tips.push({ icon: <DeleteSweepRounded color="warning" />, title: `Trash has ${fmtSize(data.trash.reduce((s, f) => s + f.size, 0))}`, text: `${data.trash.length} file${data.trash.length > 1 ? "s" : ""} waiting to be deleted for good.`, run: () => go("files", { mode: "trash", category: "all", query: "", page: null }) });
  if (data.missing.length) tips.push({ icon: <WarningAmberRounded color="error" />, title: `${data.missing.length} file${data.missing.length > 1 ? "s are" : " is"} missing parts`, text: "Re-upload the originals to repair them.", run: () => go("files", { mode: "missing", category: "all", query: "", page: null }) });
  if (data.bigVideos.length) tips.push({ icon: <VideoFileRounded color="primary" />, title: `${data.bigVideos.length} video${data.bigVideos.length > 1 ? "s" : ""} over 1 GB`, text: `${fmtSize(data.bigVideos.reduce((s, f) => s + f.size, 0))} in total. Check which ones you still need.`, run: () => searchFor("videos over 1gb") });
  if (versions.length) tips.push({
    icon: <HistoryRounded color="primary" />, title: `Earlier versions use ${fmtSize(versions.reduce((s, f) => s + f.size, 0))}`,
    text: `${versions.length} earlier version${versions.length > 1 ? "s" : ""} of replaced files (up to ${MAX_VERSIONS} are kept per file). Tap to delete them all.`,
    run: async () => {
      if (!(await confirm("Delete all earlier versions?", "Current files stay. Earlier versions are deleted from Telegram; this can't be undone.", "Delete all", true))) return;
      if (await busyOk("Deleting earlier versions…", () => deleteAllVersions())) notify("Earlier versions deleted");
    },
  });
  if (data.offline.length) tips.push({ icon: <OfflinePinRounded color="primary" />, title: `${fmtSize(data.offline.reduce((s, f) => s + f.size, 0))} kept offline on this phone`, text: `${data.offline.length} file${data.offline.length > 1 ? "s" : ""}. Remove copies you no longer need offline.`, run: () => go("files", { mode: "offline", category: "all", query: "", page: null }) });

  const close = () => setUI({ page: null });
  const desk = useUI((s) => s.desk);
  const maxMonth = Math.max(0, ...data.monthList.map(([, m]) => m.size));
  const maxFolder = Math.max(0, ...data.folderList.map(([, s]) => s));

  return (
    <Box sx={{ position: desk ? "absolute" : "fixed", inset: 0, zIndex: desk ? 30 : 1200, bgcolor: "background.default", overflow: "auto" }} data-testid="insights">
      <Box sx={{ position: "sticky", top: 0, zIndex: 2, bgcolor: "background.default", display: "flex", alignItems: "center", gap: 1, px: 1, py: 1, pt: "max(8px, env(safe-area-inset-top))" }}>
        <IconButton onClick={close} aria-label="Close"><ArrowBackRounded /></IconButton>
        <Typography variant="h6">Library health</Typography>
      </Box>
      <Box sx={{ px: 2, pb: 6, maxWidth: 720, mx: "auto" }}>
        <HealthCard missing={data.missing.length} dupCount={data.dupCount} dupSize={data.dupSize} />
        <Typography variant="subtitle1" fontWeight={700} sx={{ mb: 1 }}>Storage</Typography>
        <Card sx={{ p: 2.5 }}>
          <Typography variant="h4" fontWeight={800} data-testid="insights-total">{fmtSize(total)}</Typography>
          <Typography color="text.secondary">{live.length} files{thisMonth ? ` · ${fmtSize(thisMonth[1].size)} uploaded in ${monthLabel(thisMonth[0], true)}` : ""}</Typography>
          <Box sx={{ mt: 2 }}>
            {data.cats.map((c) => <CatRow key={c.cat} cat={c.cat} size={c.size} count={c.count} max={data.cats[0].size} />)}
          </Box>
        </Card>

        {tips.length > 0 && (
          <>
            <Typography variant="subtitle1" fontWeight={700} sx={{ mt: 3, mb: 1, display: "flex", alignItems: "center", gap: 1 }}><CleaningServicesRounded fontSize="small" /> Cleanup tips</Typography>
            <Card>
              <List disablePadding data-testid="cleanup-tips">
                {tips.map((t, i) => (
                  <ListItemButton key={i} onClick={t.run} divider={i < tips.length - 1}>
                    <ListItemIcon>{t.icon}</ListItemIcon>
                    <ListItemText primary={t.title} secondary={t.text} primaryTypographyProps={{ fontWeight: 600 }} />
                    <ChevronRightRounded color="disabled" />
                  </ListItemButton>
                ))}
              </List>
            </Card>
          </>
        )}

        <Typography variant="subtitle1" fontWeight={700} sx={{ mt: 3, mb: 1 }}>Uploaded per month</Typography>
        <Card sx={{ p: 2 }} data-testid="per-month">
          {data.monthList.map(([k, m]) => (
            <Box key={k} sx={{ mb: 1.25 }}>
              <Box sx={{ display: "flex", justifyContent: "space-between" }}>
                <Typography variant="body2">{monthLabel(k)} <Box component="span" sx={{ color: "text.secondary" }}>· {m.count} files</Box></Typography>
                <Typography variant="body2" fontWeight={700}>{fmtSize(m.size)}</Typography>
              </Box>
              <Bar value={m.size} max={maxMonth} />
            </Box>
          ))}
          {!data.monthList.length && <Typography color="text.secondary">Nothing uploaded yet.</Typography>}
        </Card>

        <Typography variant="subtitle1" fontWeight={700} sx={{ mt: 3, mb: 1 }}>Biggest folders</Typography>
        <Card sx={{ p: 2 }} data-testid="per-folder">
          {data.folderList.map(([p, size]) => (
            <Box key={p} sx={{ mb: 1.25, cursor: p.startsWith("/") ? "pointer" : "default" }}
              onClick={() => p.startsWith("/") && go("files", { folder: p, mode: "browse", category: "all", query: "", page: null })}>
              <Box sx={{ display: "flex", justifyContent: "space-between" }}>
                <Typography variant="body2" noWrap>{p.startsWith("/") ? p.slice(1) : p}</Typography>
                <Typography variant="body2" fontWeight={700}>{fmtSize(size)}</Typography>
              </Box>
              <Bar value={size} max={maxFolder} color="#9ccaff" />
            </Box>
          ))}
        </Card>

        <Typography variant="subtitle1" fontWeight={700} sx={{ mt: 3, mb: 0.5 }}>Largest files</Typography>
        <List disablePadding data-testid="largest-files">
          {data.largest.map((f) => (
            <FileRow key={f.key} file={f} onOpen={() => openFile(f)} onMore={() => setUI({ sheet: f })}
              secondary={`${fmtSize(f.size)} · ${f.folder === "/" ? "Home" : f.folder}`} />
          ))}
        </List>
      </Box>
    </Box>
  );
}


import { CheckCircleRounded, CloseRounded, ContentCopyRounded, ErrorOutlineRounded, FolderRounded, HourglassTopRounded, PauseRounded, PlayArrowRounded } from "@mui/icons-material";
import {
  Box, Button, Card, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, IconButton, LinearProgress, Typography,
} from "@mui/material";
import { useEffect, useState } from "react";
import { type CopyJob, copyProgress, dismissCopy, pauseCopy, resumeCopy, startCopyAll, stopCopy, useCopyJobs } from "../core/chatCopy";
import { useLibrary } from "../core/library";
import { normPath } from "../core/meta";
import type { ChatMediaKind, ChatRef, ChatTopic } from "../core/types";
import { notify, pickFolder } from "./store";

const KIND_WORD: Record<ChatMediaKind, string> = { all: "files", video: "videos", photo: "photos", file: "files", music: "songs" };
const where = (f: string) => (f === "/" ? "Home" : f);

function status(j: CopyJob, now: number) {
  const n = `${j.copied.toLocaleString()}${j.total ? ` of ${j.total.toLocaleString()}` : ""} copied`;
  const skip = (j.skipped ? ` · ${j.skipped} couldn't be copied` : "") + (j.unfiled ? ` · ${j.unfiled} left in Home (couldn't be filed)` : "");
  switch (j.state) {
    case "done": return `Done · ${j.copied.toLocaleString()} copied${skip}`;
    case "paused": return `Paused · ${n}${skip}`;
    case "waiting": return `Telegram asked to slow down · going on in ${Math.max(1, Math.ceil(((j.waitUntil || now) - now) / 1000))} s · ${n}`;
    case "error": return j.error || "Stopped";
    default: return `${n}${skip}`;
  }
}

/** Progress of "copy everything" jobs, with pause / resume / stop. */
export function CopyJobCards({ chatId }: { chatId?: string }) {
  const account = useLibrary((s) => s.account?.id);
  const jobs = useCopyJobs((s) => s.jobs).filter((j) => (!chatId || j.chatId === chatId) && (!account || !j.account || j.account === account));
  const [now, setNow] = useState(Date.now());
  const waiting = jobs.some((j) => j.state === "waiting");
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [waiting]);
  if (!jobs.length) return null;
  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1, mb: 1.5 }}>
      {jobs.map((j) => {
        const p = copyProgress(j);
        const Icon = j.state === "done" ? CheckCircleRounded : j.state === "error" ? ErrorOutlineRounded : j.state === "waiting" ? HourglassTopRounded : ContentCopyRounded;
        return (
          <Card key={j.id} variant="outlined" sx={{ p: 1.5, borderRadius: 3 }} data-testid="copy-job" data-state={j.state}>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
              <Icon color={j.state === "error" ? "warning" : j.state === "done" ? "success" : "primary"} />
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography fontWeight={700} noWrap>
                  {j.title}{j.topic && j.topics[j.topic] ? ` · ${j.topics[j.topic]}` : ""} → {where(j.folder)}{j.perTopic ? " (a folder per topic)" : ""}
                </Typography>
                <Typography variant="body2" color="text.secondary" data-testid="copy-job-status">{status(j, now)}</Typography>
              </Box>
              {(j.state === "running" || j.state === "waiting") && <IconButton aria-label="Pause copying" onClick={() => pauseCopy(j.id)}><PauseRounded /></IconButton>}
              {(j.state === "paused" || j.state === "error") && <IconButton aria-label="Resume copying" onClick={() => resumeCopy(j.id)}><PlayArrowRounded /></IconButton>}
              <IconButton aria-label={j.state === "done" ? "Hide" : "Stop copying"} onClick={() => (j.state === "done" ? dismissCopy(j.id) : stopCopy(j.id))}><CloseRounded /></IconButton>
            </Box>
            {j.state !== "done" && j.state !== "error" && (
              <LinearProgress sx={{ mt: 1.25, borderRadius: 1 }} variant={p === null ? "indeterminate" : "determinate"} value={(p || 0) * 100} />
            )}
          </Card>
        );
      })}
    </Box>
  );
}

/** Ask where to copy everything to, then start. */
export function CopyAllDialog(props: {
  open: boolean; onClose: () => void; chat: ChatRef; kind: ChatMediaKind; query: string; topic?: number; topics: ChatTopic[]; count?: number;
}) {
  const { open, onClose, chat, kind, query, topic, topics, count } = props;
  const [folder, setFolder] = useState("/");
  const [perTopic, setPerTopic] = useState(true);
  useEffect(() => {
    if (!open) return;
    const t = topic ? topics.find((x) => x.id === topic)?.title : "";
    setFolder(normPath(`/${(t ? `${chat.title} - ${t}` : chat.title).replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 80)}`));
  }, [open]);
  const byTopic = topics.length > 0 && !topic;
  const what = `${count !== undefined ? `${count.toLocaleString()} ` : "all "}${KIND_WORD[kind]}`;
  const start = () => {
    startCopyAll({ chatId: chat.id, title: chat.title, kind, query, topic, topics, folder, perTopic: byTopic && perTopic });
    notify("Copying… you can keep using Nimbus, and it carries on after a restart.");
    onClose();
  };
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="xs" data-testid="copy-all-dialog">
      <DialogTitle fontWeight={800}>Copy {what}</DialogTitle>
      <DialogContent>
        <Typography color="text.secondary" sx={{ mb: 2 }}>
          From {chat.title}{topic ? ` · ${topics.find((t) => t.id === topic)?.title || "topic"}` : ""}{query ? `, matching “${query}”` : ""}.
          Nothing is uploaded again, and files already copied aren't copied twice if it's interrupted.
        </Typography>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, p: 1.25, borderRadius: 2, bgcolor: "action.hover" }}>
          <FolderRounded color="primary" />
          <Typography fontWeight={600} sx={{ flex: 1, minWidth: 0 }} noWrap data-testid="copy-all-folder">{where(folder)}</Typography>
          <Button onClick={async () => { const f = await pickFolder("Copy everything to…", "Copy here"); if (f !== null) setFolder(f); }}>Change</Button>
        </Box>
        {byTopic && (
          <FormControlLabel sx={{ mt: 1.5 }} control={<Checkbox checked={perTopic} onChange={(e) => setPerTopic(e.target.checked)} data-testid="copy-per-topic" />}
            label={`Each topic in its own folder (${topics.length} topics)`} />
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" onClick={start} data-testid="copy-all-start">Copy all</Button>
      </DialogActions>
    </Dialog>
  );
}

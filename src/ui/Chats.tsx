import { plainText } from "../core/plainError";
import {
  ArrowBackRounded, CampaignRounded, CloseRounded, ContentCopyRounded, DownloadRounded, ForumRounded, GroupsRounded, PersonRounded,
  LibraryAddRounded, SearchRounded, SmartToyRounded,
} from "@mui/icons-material";
import {
  Alert, Avatar, Box, Button, Chip, CircularProgress, IconButton, InputBase, List, ListItemAvatar, ListItemButton, ListItemText, ListSubheader,
  Tab, Tabs, Typography,
} from "@mui/material";
import { useEffect, useMemo, useRef, useState } from "react";
import { type ChatFile, chatFiles, chatTopics, copyToNimbus, telegramChats } from "../core/chats";
import { downloadFile } from "../core/stream";
import type { ChatMediaKind, ChatRef, ChatTopic } from "../core/types";
import { CopyAllDialog, CopyJobCards } from "./CopyJobs";
import { Empty, FileRow, FileTile, fileSecondary } from "./common";
import { notify, pickFolder, setUI, useUI } from "./store";
import { useTight } from "./desk/parts";
import { openFile } from "./viewers/open";

const KINDS: { key: ChatMediaKind; label: string }[] = [
  { key: "all", label: "All" },
  { key: "video", label: "Videos" },
  { key: "photo", label: "Photos" },
  { key: "file", label: "Files" },
  { key: "music", label: "Music" },
];
const ICON = { group: GroupsRounded, channel: CampaignRounded, user: PersonRounded, bot: SmartToyRounded, saved: ForumRounded };
const KIND_LABEL = { group: "Group", channel: "Channel", user: "Chat", bot: "Bot", saved: "Saved Messages" };
const errText = (e: any) => plainText(e);

/** Telegram chats: browse any group, channel or chat's media; open, download or copy into Nimbus. */
export function Chats() {
  const desk = useUI((s) => s.desk);
  // The list next to the chat, where there's room for both.
  const both = !useTight() && desk;
  const [chats, setChats] = useState<ChatRef[] | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState<ChatRef | null>(null);
  const close = () => setUI({ page: null });
  // A chat picked in search.
  const target = useUI((s) => s.chatTarget);
  useEffect(() => {
    if (!target) return;
    setOpen(target);
    setUI({ chatTarget: null });
  }, [target]);

  useEffect(() => {
    telegramChats().then(setChats, (e) => setError(errText(e)));
  }, []);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const list = (chats || []).filter((c) => !q || c.title.toLowerCase().includes(q));
    return { rooms: list.filter((c) => c.kind === "group" || c.kind === "channel"), people: list.filter((c) => c.kind === "user" || c.kind === "bot") };
  }, [chats, filter]);

  const chatList = (
    <Box sx={{ display: "flex", flexDirection: "column", minHeight: 0, height: "100%" }}>
      <Box sx={{ px: 1.5, pb: 1 }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: 1.25, height: 40, borderRadius: 2.5, bgcolor: "action.hover" }}>
          <SearchRounded fontSize="small" sx={{ color: "text.secondary" }} />
          <InputBase value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find a group or channel" fullWidth
            inputProps={{ "aria-label": "Find a chat", "data-testid": "chats-filter" }} />
        </Box>
      </Box>
      {!chats && !error && <Box sx={{ display: "grid", placeItems: "center", py: 6 }}><CircularProgress size={28} /></Box>}
      {error && <Alert severity="warning" sx={{ mx: 1.5 }}>{error}</Alert>}
      {chats && (
        <List sx={{ overflowY: "auto", flex: 1, py: 0 }} data-testid="chat-list">
          {[["Groups & channels", shown.rooms], ["People & bots", shown.people]].map(([title, list]) =>
            (list as ChatRef[]).length ? (
              <Box key={title as string}>
                <ListSubheader sx={{ bgcolor: "background.default", lineHeight: "36px", fontWeight: 700 }}>{title as string}</ListSubheader>
                {(list as ChatRef[]).map((c) => {
                  const Icon = ICON[c.kind];
                  return (
                    <ListItemButton key={c.id} selected={open?.id === c.id} onClick={() => setOpen(c)} data-testid="chat-row" sx={{ py: 0.75 }}>
                      <ListItemAvatar sx={{ minWidth: 52 }}>
                        <Avatar sx={{ width: 40, height: 40, bgcolor: "action.selected", color: "text.primary" }}><Icon fontSize="small" /></Avatar>
                      </ListItemAvatar>
                      <ListItemText primary={c.title} secondary={KIND_LABEL[c.kind]} primaryTypographyProps={{ noWrap: true, fontWeight: 600 }} />
                    </ListItemButton>
                  );
                })}
              </Box>
            ) : null,
          )}
          {!shown.rooms.length && !shown.people.length && <Typography color="text.secondary" sx={{ p: 3, textAlign: "center" }}>No chats match.</Typography>}
        </List>
      )}
    </Box>
  );

  return (
    <Box sx={{ position: desk ? "absolute" : "fixed", inset: 0, zIndex: desk ? 30 : 1200, bgcolor: "background.default", display: "flex", flexDirection: "column" }} data-testid="chats">
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: 1, py: 1, pt: "max(8px, env(safe-area-inset-top))", flex: "0 0 auto" }}>
        <IconButton onClick={() => (!both && open ? setOpen(null) : close())} aria-label={!both && open ? "Back to chats" : "Close"}><ArrowBackRounded /></IconButton>
        <Typography variant="h6" fontWeight={800} noWrap sx={{ flex: 1 }}>{!both && open ? open.title : "Telegram chats"}</Typography>
      </Box>
      <Box sx={{ flex: 1, minHeight: 0, display: "flex" }}>
        {(both || !open) && <Box sx={{ width: both ? 320 : "100%", flex: "0 0 auto", borderRight: both ? 1 : 0, borderColor: "divider", minHeight: 0 }}>{chatList}</Box>}
        {open && <ChatMedia key={open.id} chat={open} desk={desk} named={both} />}
        {both && !open && (
          <Box sx={{ flex: 1, display: "grid", placeItems: "center", p: 4 }}>
            <Empty icon={<ForumRounded />} title="Pick a group or channel" text="See its videos, photos and files, open them here, or copy them into Nimbus without uploading again." />
          </Box>
        )}
      </Box>
    </Box>
  );
}

function ChatMedia({ chat, desk, named }: { chat: ChatRef; desk: boolean; /** Says which chat it is. */ named: boolean }) {
  const [kind, setKind] = useState<ChatMediaKind>("all");
  const [query, setQuery] = useState("");
  const [asked, setAsked] = useState("");
  const [files, setFiles] = useState<ChatFile[] | null>(null);
  const [next, setNext] = useState<number | undefined>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [topics, setTopics] = useState<ChatTopic[]>([]);
  const [topic, setTopic] = useState<number | undefined>();
  const [count, setCount] = useState<number | undefined>();
  const [copyAll, setCopyAll] = useState(false);
  const run = useRef(0);
  useEffect(() => {
    if (chat.forum) chatTopics(chat.id).then(setTopics, () => setTopics([]));
  }, [chat.id]);

  const load = async (more = false) => {
    const id = ++run.current;
    setLoading(true);
    setError("");
    try {
      const page = await chatFiles(chat.id, kind, asked, more ? next : undefined, topic);
      if (id !== run.current) return;
      if (!more) setCount(page.count);
      setFiles((f) => (more && f ? [...f, ...page.files] : page.files));
      setNext(page.next);
    } catch (e) {
      if (id === run.current) setError(errText(e));
    } finally {
      if (id === run.current) setLoading(false);
    }
  };
  useEffect(() => {
    setFiles(null);
    setPicked(new Set());
    load();
  }, [kind, asked, topic]);

  const selecting = picked.size > 0;
  const chosen = (files || []).filter((f) => picked.has(f.key));
  const toggle = (f: ChatFile) => setPicked((p) => {
    const n = new Set(p);
    if (n.has(f.key)) n.delete(f.key);
    else n.add(f.key);
    return n;
  });
  const tap = (f: ChatFile) => (selecting ? toggle(f) : openFile(f, files || []));
  const copy = async () => {
    const folder = await pickFolder(`Copy ${chosen.length} file${chosen.length === 1 ? "" : "s"} to…`, "Copy here");
    if (folder === null) return;
    notify(`Copying ${chosen.length} file${chosen.length === 1 ? "" : "s"}…`);
    try {
      const n = await copyToNimbus(chosen, folder);
      setPicked(new Set());
      notify(n === chosen.length ? `Copied to ${folder === "/" ? "Home" : folder}` : `Copied ${n} of ${chosen.length}`);
    } catch (e) {
      notify(errText(e));
    }
  };
  const download = async () => {
    for (const f of chosen) await downloadFile(f);
    setPicked(new Set());
  };
  const grid = kind === "all" || kind === "photo" || kind === "video";

  return (
    <Box sx={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", minHeight: 0, position: "relative" }} data-testid="chat-media">
      <Box sx={{ px: 2, pt: desk ? 0.5 : 0, display: "flex", flexDirection: "column", gap: 1 }}>
        {named && <Typography variant="h6" fontWeight={800} noWrap>{chat.title}</Typography>}
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
          <Tabs value={kind} onChange={(_, v) => setKind(v)} variant="scrollable" scrollButtons={false} sx={{ minHeight: 40, flex: "1 1 320px" }}>
            {KINDS.map((k) => <Tab key={k.key} value={k.key} label={k.label} data-testid={`chat-kind-${k.key}`} sx={{ minHeight: 40, textTransform: "none", fontWeight: 700 }} />)}
          </Tabs>
          <Box component="form" onSubmit={(e) => { e.preventDefault(); setAsked(query.trim()); }}
            sx={{ display: "flex", alignItems: "center", gap: 1, px: 1.25, height: 38, borderRadius: 2.5, bgcolor: "action.hover", flex: "1 1 220px", maxWidth: 360 }}>
            <SearchRounded fontSize="small" sx={{ color: "text.secondary" }} />
            <InputBase value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search this chat" fullWidth inputProps={{ "aria-label": "Search this chat", "data-testid": "chat-search" }} />
            {asked && <IconButton size="small" aria-label="Clear search" onClick={() => { setQuery(""); setAsked(""); }}><CloseRounded fontSize="small" /></IconButton>}
          </Box>
        </Box>
        {topics.length > 0 && (
          <Box sx={{ display: "flex", gap: 0.75, overflowX: "auto", pb: 0.5, "&::-webkit-scrollbar": { display: "none" } }} data-testid="chat-topics">
            {[{ id: 0, title: "All topics" }, ...topics].map((t) => (
              <Chip key={t.id} label={t.title} clickable color={(topic || 0) === t.id ? "primary" : "default"} variant={(topic || 0) === t.id ? "filled" : "outlined"}
                onClick={() => setTopic(t.id || undefined)} data-testid="chat-topic" sx={{ fontWeight: 600, flex: "0 0 auto" }} />
            ))}
          </Box>
        )}
        {files && files.length > 0 && !selecting && (
          <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
            <Typography variant="body2" color="text.secondary" sx={{ flex: 1 }} data-testid="chat-count">
              {count !== undefined ? `${count.toLocaleString()} ${count === 1 ? "item" : "items"}` : ""}
            </Typography>
            <Button size="small" startIcon={<LibraryAddRounded />} onClick={() => setCopyAll(true)} data-testid="chat-copy-all">
              Copy all to Nimbus
            </Button>
          </Box>
        )}
      </Box>

      <Box sx={{ flex: 1, minHeight: 0, overflowY: "auto", px: 2, pt: 1.5, pb: selecting ? 12 : 4 }}>
        <CopyJobCards chatId={chat.id} />
        {error && <Alert severity="warning" sx={{ mb: 2 }}>{error}</Alert>}
        {!files && !error && <Box sx={{ display: "grid", placeItems: "center", py: 6 }}><CircularProgress size={28} /></Box>}
        {files && !files.length && !loading && (
          <Empty icon={<ForumRounded />} title={asked ? "Nothing found" : "Nothing here yet"} text={asked ? `No ${kind === "all" ? "files" : KINDS.find((k) => k.key === kind)!.label.toLowerCase()} matching “${asked}”.` : "This chat has no files of this kind."} />
        )}
        {files && files.length > 0 && (
          grid ? (
            <Box sx={{ display: "grid", gridTemplateColumns: `repeat(auto-fill, minmax(${desk ? 168 : 112}px, 1fr))`, gap: 1.25 }}>
              {files.map((f) => <FileTile key={f.key} file={f} onOpen={() => tap(f)} onLongPress={() => toggle(f)} selecting={selecting} selected={picked.has(f.key)} />)}
            </Box>
          ) : (
            <List disablePadding>
              {files.map((f) => <FileRow key={f.key} file={f} onOpen={() => tap(f)} onLongPress={() => toggle(f)} selecting={selecting} selected={picked.has(f.key)}
                secondary={f.text ? `${fileSecondary(f)} · ${f.text.split("\n")[0]}` : fileSecondary(f)} />)}
            </List>
          )
        )}
        {files && next !== undefined && (
          <Box sx={{ display: "grid", placeItems: "center", py: 2 }}>
            <Button onClick={() => load(true)} disabled={loading} data-testid="chat-more">{loading ? "Loading…" : "Load more"}</Button>
          </Box>
        )}
        {files && files.length > 0 && !selecting && (
          <Typography variant="caption" color="text.secondary" sx={{ display: "block", textAlign: "center", mt: 1 }}>
            {desk ? "Click to open · right-click to select" : "Tap to open · long-press to select"}
          </Typography>
        )}
      </Box>

      {selecting && (
        <Box sx={{ position: "absolute", left: 12, right: 12, bottom: "max(12px, env(safe-area-inset-bottom))", mx: "auto", maxWidth: 640, display: "flex", alignItems: "center", gap: 1,
          p: 1, pl: 2, borderRadius: 4, bgcolor: "background.paper", boxShadow: 8, border: 1, borderColor: "divider" }} data-testid="chat-selection">
          <Typography fontWeight={700} sx={{ flex: 1 }}>{picked.size} selected</Typography>
          <Button startIcon={<DownloadRounded />} onClick={download}>Download</Button>
          <Button variant="contained" startIcon={<ContentCopyRounded />} onClick={copy} data-testid="chat-copy">Copy to Nimbus</Button>
          <IconButton aria-label="Clear selection" onClick={() => setPicked(new Set())}><CloseRounded /></IconButton>
        </Box>
      )}
      <CopyAllDialog open={copyAll} onClose={() => setCopyAll(false)} chat={chat} kind={kind} query={asked} topic={topic} topics={topics} count={count} />
    </Box>
  );
}

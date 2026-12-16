import { plainText } from "../core/plainError";
import { rememberNames } from "../core/problems";
import { BookmarkRounded, CampaignRounded, CloseRounded, GroupsRounded, PersonRounded, SearchRounded, SmartToyRounded } from "@mui/icons-material";
import {
  Alert, Avatar, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, InputBase, List,
  ListItemAvatar, ListItemButton, ListItemText, Typography,
} from "@mui/material";
import { useEffect, useMemo, useState } from "react";
import { sendFilesToChat, useLibrary } from "../core/library";
import type { ChatRef } from "../core/types";
import { fmtSize } from "./common";
import { busyOk, notify, setUI, useUI } from "./store";

const KIND: Record<ChatRef["kind"], { label: string; Icon: any }> = {
  saved: { label: "Your cloud notes", Icon: BookmarkRounded },
  user: { label: "Person", Icon: PersonRounded },
  bot: { label: "Bot", Icon: SmartToyRounded },
  group: { label: "Group", Icon: GroupsRounded },
  channel: { label: "Your channel", Icon: CampaignRounded },
};

/** Send files to one of your Telegram chats, as your own message (no Nimbus captions). */
export function SendDialog() {
  const target = useUI((s) => s.sendTarget);
  const backend = useLibrary((s) => s.backend);
  const [chats, setChats] = useState<ChatRef[] | null>(null);
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [pick, setPick] = useState<ChatRef | null>(null);

  useEffect(() => {
    if (!target || !backend) return;
    setChats(null);
    setErr("");
    setQ("");
    setPick(null);
    backend.listChats().then((c) => { rememberNames(c.map((x) => x.title)); setChats(c); }, (e) => setErr(plainText(e)));
  }, [target]);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (chats || []).filter((c) => !s || c.title.toLowerCase().includes(s));
  }, [chats, q]);

  if (!target) return null;
  const close = () => setUI({ sendTarget: null });
  const files = target.filter((f) => !f.vault);
  const split = files.filter((f) => f.partCount > 1);
  const total = files.reduce((s, f) => s + f.size, 0);
  const what = files.length === 1 ? `“${files[0].name}”` : `${files.length} files`;

  const send = async () => {
    const chat = pick!;
    close();
    if (await busyOk(`Sending to ${chat.title}…`, () => sendFilesToChat(files, chat.id))) notify(`Sent ${what} to ${chat.title}`);
  };

  return (
    <Dialog open onClose={close} fullWidth maxWidth="xs" PaperProps={{ sx: { height: pick ? undefined : "80vh" } }}>
      <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1, pr: 1 }}>
        <Box sx={{ flex: 1 }}>
          Send to a chat
          <Typography variant="body2" color="text.secondary" noWrap>{what} · {fmtSize(total)}</Typography>
        </Box>
        <IconButton onClick={close} aria-label="Close"><CloseRounded /></IconButton>
      </DialogTitle>
      {pick ? (
        <>
          <DialogContent>
            <Typography>Send {what} to <b>{pick.title}</b>?</Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
              It arrives as your own message, straight from Telegram's cloud (nothing is uploaded again).
            </Typography>
            {split.length > 0 && (
              <Alert severity="info" sx={{ mt: 2 }}>
                {split.length === 1 ? `“${split[0].name}” is` : `${split.length} files are`} stored in parts (over Telegram's size limit), so{" "}
                {pick.title} gets {split.reduce((s, f) => s + f.partCount, 0)} pieces. They can be joined with 7-Zip.
              </Alert>
            )}
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setPick(null)}>Back</Button>
            <Button variant="contained" onClick={send} data-testid="send-confirm">Send</Button>
          </DialogActions>
        </>
      ) : (
        <DialogContent sx={{ px: 1, display: "flex", flexDirection: "column" }}>
          {target.length > files.length && (
            <Alert severity="info" sx={{ mx: 1, mb: 1 }}>Vault files stay private and aren't sent.</Alert>
          )}
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, mx: 1, px: 1.5, py: 0.5, borderRadius: 4, bgcolor: "action.hover" }}>
            <SearchRounded color="action" />
            <InputBase fullWidth placeholder="Search chats" value={q} onChange={(e) => setQ(e.target.value)} inputProps={{ "aria-label": "Search chats" }} />
          </Box>
          {err ? (
            <Alert severity="error" sx={{ m: 1 }}>{err}</Alert>
          ) : !chats ? (
            <Box sx={{ display: "grid", placeItems: "center", flex: 1, py: 6 }}><CircularProgress /></Box>
          ) : (
            <List sx={{ overflowY: "auto", flex: 1 }} data-testid="chat-list">
              {shown.map((c) => {
                const K = KIND[c.kind];
                return (
                  <ListItemButton key={c.id} onClick={() => setPick(c)} disabled={!files.length} sx={{ borderRadius: 3 }}>
                    <ListItemAvatar>
                      <Avatar sx={{ bgcolor: c.kind === "saved" ? "primary.main" : "action.selected", color: c.kind === "saved" ? "primary.contrastText" : "text.primary" }}>
                        {c.kind === "saved" || c.kind === "bot" ? <K.Icon /> : c.title.slice(0, 1).toUpperCase()}
                      </Avatar>
                    </ListItemAvatar>
                    <ListItemText primary={c.title} secondary={K.label} primaryTypographyProps={{ noWrap: true, fontWeight: 600 }} />
                  </ListItemButton>
                );
              })}
              {!shown.length && <Typography color="text.secondary" sx={{ p: 2 }}>No chats match “{q}”.</Typography>}
            </List>
          )}
        </DialogContent>
      )}
    </Dialog>
  );
}

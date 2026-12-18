/** Upload links: Settings section (connect the bot, list of links) and the per-folder dialog. */
import CheckCircleRounded from "@mui/icons-material/CheckCircleRounded";
import ContentCopyRounded from "@mui/icons-material/ContentCopyRounded";
import DeleteOutlineRounded from "@mui/icons-material/DeleteOutlineRounded";
import ErrorRounded from "@mui/icons-material/ErrorRounded";
import IosShareRounded from "@mui/icons-material/IosShareRounded";
import LinkRounded from "@mui/icons-material/LinkRounded";
import SmartToyRounded from "@mui/icons-material/SmartToyRounded";
import {
  Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, List, ListItem, ListItemIcon, ListItemText,
  MenuItem, Switch, TextField, Tooltip, Typography,
} from "@mui/material";
import { useMemo, useState } from "react";
import { useLibrary } from "../core/library";
import { baseName } from "../core/meta";
import type { UploadLink } from "../core/types";
import { type CheckLine, checkUploadBot, connectUploadBot, disconnectUploadBot, ensureBotAdmin, useUploadBot } from "../core/uploadBot";
import { createLink, linkLabel, linkList, linkState, linkUrl, linksFor, updateLink } from "../core/uploadLinks";
import { openSetting } from "./finder";
import { busy, busyOk, confirm, notify, setUI, useUI } from "./store";

const STATUS: Record<string, string> = {
  running: "Answering on this device",
  elsewhere: "Another device or tab is answering",
  retrying: "Can't reach Telegram right now, trying again",
  starting: "Starting…",
  rejected: "Telegram doesn't accept the bot's key any more",
  off: "Not answering on this device",
};

const DAY = 86400000;

function stateText(l: UploadLink) {
  const st = linkState(l);
  if (st === "off") return "Off";
  if (st === "expired") return "Expired";
  if (!l.x) return "No end date";
  const days = Math.ceil((l.x - Date.now()) / DAY);
  return days <= 1 ? "Ends within a day" : `Ends in ${days} days`;
}

function copyLink(url: string) {
  navigator.clipboard?.writeText(url).then(() => notify("Link copied"), () => notify(url));
}

function shareLink(url: string, label: string) {
  if (navigator.share) navigator.share({ title: label, text: `Send me files for “${label}”`, url }).catch(() => {});
  else copyLink(url);
}

const useLinks = () => {
  const items = useLibrary((s) => s.items);
  return useMemo(() => linkList(items).links, [items]);
};

function LinkRow({ link, bot }: { link: UploadLink; bot: string }) {
  const url = linkUrl(bot, link.c);
  const label = linkLabel(link);
  const st = linkState(link);
  return (
    <ListItem sx={{ pl: 7, pr: 1 }} data-testid="upload-link-row"
      secondaryAction={
        <Box sx={{ display: "flex", alignItems: "center" }}>
          <Tooltip title="Copy link"><IconButton aria-label={`Copy link for ${label}`} onClick={() => copyLink(url)} disabled={st !== "on"}><ContentCopyRounded fontSize="small" /></IconButton></Tooltip>
          <Tooltip title={link.off ? "Turn on" : "Turn off"}>
            <Switch checked={!link.off} inputProps={{ "aria-label": `${label} link on` }}
              onChange={(e) => busy(e.target.checked ? "Turning the link on…" : "Turning the link off…", () => updateLink(link.c, { off: e.target.checked ? undefined : 1 }))} />
          </Tooltip>
          <Tooltip title="Delete link"><IconButton aria-label={`Delete link for ${label}`} onClick={async () => {
            if (await confirm("Delete this upload link?", `People who have the link for “${label}” won't be able to send files with it any more. Files already sent stay.`, "Delete", true)) {
              await busy("Deleting the link…", () => updateLink(link.c, null));
            }
          }}><DeleteOutlineRounded fontSize="small" /></IconButton></Tooltip>
        </Box>
      }>
      <ListItemText sx={{ pr: 16 }} primary={label} secondary={`${link.p === "/" ? "Home" : link.p} · ${stateText(link)}`}
        primaryTypographyProps={{ noWrap: true }} secondaryTypographyProps={{ noWrap: true }} />
    </ListItem>
  );
}

function CheckDialog({ lines, onClose }: { lines: CheckLine[] | null; onClose: () => void }) {
  return (
    <Dialog open={!!lines} onClose={onClose} fullWidth maxWidth="xs">
      <DialogTitle>Upload bot check</DialogTitle>
      <DialogContent>
        <List dense disablePadding data-testid="bot-check">
          {(lines || []).map((l, i) => (
            <ListItem key={i} disableGutters>
              <ListItemIcon sx={{ minWidth: 34, color: l.ok ? "success.main" : "error.main" }}>{l.ok ? <CheckCircleRounded fontSize="small" /> : <ErrorRounded fontSize="small" />}</ListItemIcon>
              <ListItemText primary={l.text} />
            </ListItem>
          ))}
        </List>
      </DialogContent>
      <DialogActions><Button onClick={onClose}>Done</Button></DialogActions>
    </Dialog>
  );
}

/** Settings → Upload links. */
export function UploadLinksSettings() {
  const backend = useLibrary((s) => s.backend);
  const info = useUploadBot((s) => s.info);
  const status = useUploadBot((s) => s.status);
  const saved = useUploadBot((s) => s.saved);
  const links = useLinks();
  const [token, setToken] = useState("");
  const [check, setCheck] = useState<CheckLine[] | null>(null);
  const channel = backend?.channelId() || null;
  const usable = !!backend?.pin;

  return (
    <>
      <ListItem>
        <ListItemIcon><LinkRounded /></ListItemIcon>
        <ListItemText primary="Let people send you files"
          secondary="Anyone with a link can send files into one of your folders through your own Telegram bot. They only need Telegram. Files arrive while Nimbus or Nimbus TV is open on one of your devices; Telegram holds them for up to a day." />
      </ListItem>
      {!usable || (backend?.kind === "demo" && !channel) ? (
        <ListItem><ListItemText inset secondary="Available when you're logged in with Telegram." /></ListItem>
      ) : !channel ? (
        <ListItem><ListItemText inset secondary="Needs the private channel as storage destination (above)." /></ListItem>
      ) : !info ? (
        <Box sx={{ pl: 7, pr: 1, pb: 1.5 }}>
          <Typography variant="body2" fontWeight={700}>1. Copy your bot's token</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>In Telegram, on the account that made the bot: @BotFather → /mybots → your bot → API Token.</Typography>
          <Typography variant="body2" fontWeight={700} sx={{ mt: 2 }}>2. Paste it here</Typography>
          <Box sx={{ display: "flex", gap: 1, mt: 1 }}>
            <TextField size="small" fullWidth type="password" placeholder="123456789:AAH…" value={token} autoComplete="off"
              onChange={(e) => setToken(e.target.value)} inputProps={{ "aria-label": "Bot token", "data-testid": "bot-token" }} />
            <Button variant="contained" disabled={token.trim().length < 30} onClick={async () => {
              const bot = await busy("Connecting the bot…", () => connectUploadBot(token));
              if (bot) {
                setToken("");
                notify(`@${bot.username} is ready. Make a link from a folder's menu.`);
              }
            }}>Connect</Button>
          </Box>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            The token stays on your devices and in a note in your Saved Messages, so your other devices and Nimbus TV pick it up. It's never in settings backups.
          </Typography>
        </Box>
      ) : (
        <>
          <ListItem sx={{ pl: 7 }} data-testid="bot-connected">
            <ListItemIcon sx={{ minWidth: 40 }}><SmartToyRounded color={status === "rejected" ? "error" : status === "running" || status === "elsewhere" ? "success" : "inherit"} /></ListItemIcon>
            <ListItemText primary={`@${info.username}`}
              secondary={`${STATUS[status] || status}${saved ? ` · ${saved} file${saved > 1 ? "s" : ""} saved by this device` : ""}`} />
          </ListItem>
          {status === "rejected" && (
            <Typography variant="body2" color="error" sx={{ pl: 7, pr: 2, pb: 1 }}>Was the token changed in BotFather? Disconnect, then connect again with the new token.</Typography>
          )}
          <Box sx={{ pl: 7, pr: 1, pb: 1, display: "flex", gap: 1, flexWrap: "wrap" }}>
            <Button size="small" variant="outlined" onClick={async () => { const r = await busy("Checking…", () => checkUploadBot()); if (r) setCheck(r); }}>Check setup</Button>
            <Button size="small" color="error" onClick={async () => {
              if (await confirm("Disconnect the bot?", "On every device and in both apps. Your upload links stop working until you connect a bot again. Files already sent stay.", "Disconnect", true)) {
                await busyOk("Disconnecting…", () => disconnectUploadBot());
              }
            }}>Disconnect</Button>
          </Box>
          {links.length ? links.map((l) => <LinkRow key={l.c} link={l} bot={info.username} />) : (
            <Typography variant="body2" color="text.secondary" sx={{ pl: 7, pr: 2, pb: 1.5 }}>No links yet. Open a folder's menu and choose Upload link.</Typography>
          )}
        </>
      )}
      <CheckDialog lines={check} onClose={() => setCheck(null)} />
    </>
  );
}

const LENGTHS = [
  { days: 0, label: "Until I turn it off" },
  { days: 1, label: "1 day" },
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
];

/** "Upload link" for one folder: make a link, or copy one made before. */
export function UploadLinkDialog() {
  const folder = useUI((s) => s.linkFolder);
  const info = useUploadBot((s) => s.info);
  const links = useLinks();
  const [name, setName] = useState("");
  const [days, setDays] = useState(7);
  const [made, setMade] = useState<UploadLink | null>(null);
  if (folder === null) return null;
  const folderName = folder === "/" ? "Home" : baseName(folder);
  const mine = linksFor(links, folder).filter((l) => linkState(l) === "on" && l.c !== made?.c);
  const close = () => {
    setUI({ linkFolder: null });
    setMade(null);
    setName("");
  };
  return (
    <Dialog open onClose={close} fullWidth maxWidth="xs" data-testid="upload-link-dialog">
      <DialogTitle>Upload link for “{folderName}”</DialogTitle>
      <DialogContent>
        {!info ? (
          <Typography color="text.secondary">
            People send files to your own Telegram bot, and they land in this folder. Connect the bot first: it takes a minute.
          </Typography>
        ) : made ? (
          <>
            <Typography color="text.secondary" sx={{ mb: 1.5 }}>Send this link to the people who should add files. They open it in Telegram and send their photos, videos or files to @{info.username}.</Typography>
            <Box data-testid="new-upload-link" sx={{ p: 1.5, borderRadius: 2, bgcolor: "action.hover", fontFamily: "ui-monospace, Menlo, monospace", fontSize: 13, wordBreak: "break-all" }}>{linkUrl(info.username, made.c)}</Box>
            <Box sx={{ display: "flex", gap: 1, mt: 1.5 }}>
              <Button variant="contained" startIcon={<ContentCopyRounded />} onClick={() => copyLink(linkUrl(info.username, made.c))}>Copy</Button>
              <Button startIcon={<IosShareRounded />} onClick={() => shareLink(linkUrl(info.username, made.c), linkLabel(made))}>Share</Button>
            </Box>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5 }}>{stateText(made)}. Turn it off or delete it any time in Settings → Sharing → Upload links.</Typography>
          </>
        ) : (
          <>
            <Typography color="text.secondary" sx={{ mb: 2 }}>Anyone with the link can send files into this folder through @{info.username}. They can't see what's already here.</Typography>
            <TextField fullWidth size="small" label="Name people see" placeholder={folderName} value={name} onChange={(e) => setName(e.target.value)} inputProps={{ maxLength: 60 }} />
            <TextField select fullWidth size="small" label="Link works for" value={days} onChange={(e) => setDays(Number(e.target.value))} sx={{ mt: 2 }}>
              {LENGTHS.map((l) => <MenuItem key={l.days} value={l.days}>{l.label}</MenuItem>)}
            </TextField>
          </>
        )}
        {info && mine.length > 0 && (
          <Box sx={{ mt: 2.5 }}>
            <Typography variant="body2" fontWeight={700}>Links already made for this folder</Typography>
            {mine.map((l) => (
              <Box key={l.c} sx={{ display: "flex", alignItems: "center", gap: 1, mt: 0.5 }}>
                <Typography variant="body2" sx={{ flex: 1, minWidth: 0 }} noWrap>{linkLabel(l)} · {stateText(l)}</Typography>
                <Button size="small" startIcon={<ContentCopyRounded />} onClick={() => copyLink(linkUrl(info.username, l.c))}>Copy</Button>
              </Box>
            ))}
          </Box>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={close}>{made ? "Done" : "Cancel"}</Button>
        {!info ? (
          <Button variant="contained" onClick={() => { close(); openSetting("Upload links"); }}>Set up</Button>
        ) : !made && (
          <Button variant="contained" data-testid="make-upload-link" onClick={async () => {
            const link = await busy("Making the link…", async () => {
              await ensureBotAdmin();
              return createLink(folder, { name: name || folderName, days: days || undefined });
            });
            if (link) setMade(link);
          }}>Make link</Button>
        )}
      </DialogActions>
    </Dialog>
  );
}

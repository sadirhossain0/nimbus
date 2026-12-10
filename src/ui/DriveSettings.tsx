// Settings → Nimbus as a drive (Windows, Mac and Linux apps).
import { ContentCopyRounded, LanRounded } from "@mui/icons-material";
import { Alert, Box, Button, ListItem, ListItemIcon, ListItemText, Switch, TextField, Typography } from "@mui/material";
import { newDriveAddress, setDrive, useDrive } from "../core/drive";
import { confirm, notify } from "./store";

const platform: string = (globalThis as any).NimbusDesktop?.platform || "";
const mac = /Mac/i.test(navigator.platform || "") || platform === "darwin";
const linux = platform === "linux";

export function DriveSettings() {
  const { on, url, error, busy } = useDrive();
  const copy = () => navigator.clipboard?.writeText(url).then(() => notify("Address copied"), () => notify(url)) ?? notify(url);
  return (
    <>
      <ListItem secondaryAction={<Switch edge="end" checked={on} disabled={busy} onChange={(e) => setDrive(e.target.checked)} inputProps={{ "aria-label": "Open Nimbus as a drive", "data-testid": "drive-on" } as any} />}>
        <ListItemIcon><LanRounded /></ListItemIcon>
        <ListItemText primary="Open Nimbus as a drive" secondary={`Your folders show up in ${linux ? "your file manager" : "File Explorer or Finder"}, and other apps can open files straight from Nimbus.`} />
      </ListItem>
      {error && <Box sx={{ px: 2, pb: 1 }}><Alert severity="warning">{error}</Alert></Box>}
      {on && url && (
        <Box sx={{ px: 2, pb: 2 }} data-testid="drive-info">
          <Box sx={{ display: "flex", gap: 1, mb: 1.5 }}>
            <TextField size="small" fullWidth value={url} label="Drive address" InputProps={{ readOnly: true }} inputProps={{ "data-testid": "drive-url" }} onFocus={(e) => e.target.select()} />
            <Button variant="outlined" startIcon={<ContentCopyRounded />} onClick={copy}>Copy</Button>
          </Box>
          <Typography variant="body2" color="text.secondary" component="div">
            {linux ? (
              <>In Files (GNOME) choose <b>Other Locations</b> and paste the address under <b>Connect to Server</b>, with <b>dav://</b> in place of <b>http://</b>. In Dolphin (KDE), type it in the address bar with <b>webdav://</b> in place of <b>http://</b>.</>
            ) : mac ? (
              <>In Finder choose <b>Go → Connect to Server</b> (⌘K), paste the address and choose <b>Connect</b>. If it asks, connect as <b>Guest</b>.</>
            ) : (
              <>In File Explorer, right-click <b>This PC</b> → <b>Map network drive</b>, paste the address as the folder and choose <b>Finish</b>. Windows opens files up to 50 MB this way unless its limit is raised; apps like RaiDrive or rclone have no such limit.</>
            )}
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            It's read-only for now: open and copy files from it, and add or change files in Nimbus. It works while Nimbus is open, only on this
            computer. Trash, earlier versions and your vault aren't in it, and it's closed while Nimbus is locked.
          </Typography>
          <Button size="small" sx={{ mt: 1, ml: -1 }} data-testid="drive-new-address" onClick={async () => {
            if (await confirm("New drive address?", "The current address stops working. Drives you mapped with it need the new one.", "New address")) {
              await newDriveAddress();
              notify("The drive has a new address");
            }
          }}>New address</Button>
        </Box>
      )}
    </>
  );
}

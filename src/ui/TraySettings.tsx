// Settings → Running in the background (Windows/Mac/Linux app only).
import { LoginRounded, WebAssetOffRounded } from "@mui/icons-material";
import { ListItem, ListItemIcon, ListItemText, Switch } from "@mui/material";
import { useEffect, type ReactNode } from "react";
import { loadTray, setTray, useTray, type TrayState } from "../core/tray";
import { notifyError } from "./store";

const where = () => ({ darwin: "in the menu bar", win32: "by the clock" })[(window as any).NimbusDesktop?.platform as string] || "in the tray";

function Row({ icon, primary, secondary, checked, disabled, set }: { icon: ReactNode; primary: string; secondary: string; checked: boolean; disabled?: boolean; set: (on: boolean) => Partial<TrayState> }) {
  return (
    <ListItem secondaryAction={<Switch edge="end" checked={checked} disabled={disabled} inputProps={{ "aria-label": primary }}
      onChange={(e) => setTray(set(e.target.checked)).catch((err) => notifyError(err, "Couldn't change that"))} />}>
      <ListItemIcon>{icon}</ListItemIcon>
      <ListItemText primary={primary} secondary={secondary} />
    </ListItem>
  );
}

export function TraySettings() {
  const s = useTray();
  useEffect(() => {
    loadTray();
  }, []);
  return (
    <>
      <Row icon={<WebAssetOffRounded />} primary="Keep running when the window is closed" checked={s.keep} set={(keep) => ({ keep })}
        secondary={`Folder backup, uploads and the drive carry on. Open or quit Nimbus from its icon ${where()}.`} />
      <Row icon={<LoginRounded />} primary="Start when I log in" checked={s.login} disabled={!s.keep} set={(login) => ({ login })}
        secondary={s.keep ? "Starts without a window." : "Turn on “Keep running” first."} />
    </>
  );
}

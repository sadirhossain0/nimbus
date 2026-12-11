/** Keeps the Android home-screen widget's line (what the backups are doing) up to date while the app runs. */
import { useEffect } from "react";
import { native } from "../core/android";
import { useBackups } from "../core/backup";
import { CAMERA_ID } from "../core/cameraRoll";
import { useHealth, verdict } from "../core/backupHealth";
import { useLibrary } from "../core/library";
import { widgetLine } from "../core/widgetLine";

function line() {
  const { list, status } = useBackups.getState();
  const byId = useHealth.getState().byId;
  const backups = list.map((b) => ({
    name: b.name,
    camera: b.id === CAMERA_ID,
    v: verdict(b, status[b.id], byId[b.id], b.id === CAMERA_ID),
    lastOk: byId[b.id]?.lastOk,
  }));
  return widgetLine(backups, useLibrary.getState().files.length);
}

export function useWidgetStatus() {
  useEffect(() => {
    const send = (native as any)?.widgetStatus;
    if (typeof send !== "function") return;
    let last = "", timer: ReturnType<typeof setTimeout> | undefined;
    const push = () => {
      clearTimeout(timer);
      // Backups report progress often; the widget only needs the settled line.
      timer = setTimeout(() => {
        const l = line();
        if (l === last) return;
        last = l;
        try {
          send.call(native, l);
        } catch {
          /* an older app shell without the widget */
        }
      }, 1500);
    };
    push();
    const offs = [useBackups.subscribe(push), useHealth.subscribe(push), useLibrary.subscribe((s, p) => s.files !== p.files && push())];
    return () => {
      clearTimeout(timer);
      offs.forEach((off) => off());
    };
  }, []);
}

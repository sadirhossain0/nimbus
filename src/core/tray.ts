/** Staying in the tray (Windows, Mac and Linux apps, from 1.12): the shell's side is desktop/tray.js. */
import { create } from "zustand";

export interface TrayState {
  /** Closing the window leaves Nimbus running. */
  keep: boolean;
  /** Starts by itself, without a window, at login. */
  login: boolean;
}
interface TrayBridge {
  get(): Promise<TrayState>;
  set(patch: Partial<TrayState>): Promise<TrayState>;
  status(text: string): void;
  onHidden(cb: () => void): void;
}
export const trayBridge = (): TrayBridge | undefined => (window as any).NimbusDesktop?.tray;
export const trayAvailable = () => !!trayBridge();

export const useTray = create<TrayState>(() => ({ keep: false, login: false }));
export const loadTray = async () => {
  const b = trayBridge();
  if (b) useTray.setState(await b.get());
};
export const setTray = async (patch: Partial<TrayState>) => useTray.setState(await trayBridge()!.set(patch));

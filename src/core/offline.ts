/** Which files are kept on this device for offline use (filled in by the offline store). */
import { create } from "zustand";

export const useOffline = create<{ keys: Set<string> }>(() => ({ keys: new Set() }));
export const isOffline = (fileKey: string) => useOffline.getState().keys.has(fileKey);

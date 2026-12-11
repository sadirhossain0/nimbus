// The on-device engines (photo search, people in photos, text in photos) come inside the desktop and
// Android apps (scripts/engines.cjs puts them in engines/). The web app downloads them once instead,
// from the same pinned addresses, and keeps them on the device.
import { create } from "zustand";

/** Whether the engines came with the app; null until checked. */
export const useEngines = create<{ bundled: boolean | null }>(() => ({ bundled: null }));

let probe: Promise<boolean> | null = null;

/** Checks once whether engines/ is inside the app (a web server's fallback page doesn't count). */
export function enginesBundled(): Promise<boolean> {
  probe ??= (async () => {
    try {
      const res = await fetch(engineUrl("index.json"), { cache: "no-store" });
      const j = res.ok ? await res.json() : null;
      return Array.isArray(j?.files) && j.files.length > 0;
    } catch {
      return false;
    }
  })().then((b) => (useEngines.setState({ bundled: b }), b));
  return probe;
}

/** Where a bundled engine file is: engines/<path> next to the app. */
export const engineUrl = (rel: string) => new URL("engines/" + rel, document.baseURI).href;

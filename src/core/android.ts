/**
 * Bridge to the Android app shell (android/src/.../MainActivity.java).
 * window.NimbusAndroid only exists when the web app runs inside the APK.
 */
interface NativeBridge {
  takeShared(): string;
  startDownload(name: string, mime: string): string;
  writeChunk(id: string, base64: string): boolean;
  finishDownload(id: string, ok: boolean): string;
  downloadsLocation(): string;
  share(uri: string, mime: string): void;
  toast(message: string): void;
  /** The system's own light touch feedback ("tap", "hold" or "done"); follows the phone's setting. */
  haptic?(kind: string): void;
  setBars(color: string, light: boolean): void;
  setFullscreenOrientation(orientation: "landscape" | "portrait"): void;
  keepAwake?(on: boolean): void;
  /** What's running and how far along (percent -1: unknown), so it goes on when the app isn't on screen; "" when done. */
  working?(title: string, text: string, percent: number): void;
  installUpdate?(url: string, version: string): void;
  /** New screens over the air: fetched by the app itself, answered with window.__nimbusOta(json). */
  otaFetch?(): void;
  otaState?(): string;
  otaBooted?(): void;
  /** Starts the app again (new screens are used from a fresh start). */
  restartApp?(): void;
  /** Small secrets in the Android Keystore (see SecureStore.java); null when absent or unreadable. */
  secureAvailable?(): boolean;
  secureGet?(name: string): string | null;
  secureSet?(name: string, value: string): boolean;
  secureRemove?(name: string): void;
  /** Notifications (Android 13+ asks first). */
  notifyAllowed?(): boolean;
  askNotify?(): void;
  /** "Finished" notification for a long job; tapping it opens Transfers. */
  notifyDone?(title: string, text: string): void;
  biometricAvailable(): boolean;
  authenticate(id: string, title: string): void;
}

export const native: NativeBridge | undefined = (window as any).NimbusAndroid;
export const isAndroidApp = !!native;

const RAW_CHUNK = 768 * 1024; // becomes ~1 MB of base64 per bridge call

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/**
 * Save bytes to Downloads/Nimbus through the native side, reading them piece by piece
 * so even multi-GB files never sit in memory. Returns a content:// URI (for sharing).
 */
export async function nativeSave(
  name: string,
  mime: string,
  size: number,
  read: (start: number, end: number) => Promise<Uint8Array>,
  onProgress?: (done: number) => void,
): Promise<string> {
  const id = native!.startDownload(name, mime || "application/octet-stream");
  if (!id) throw new Error("Couldn't create the file in Downloads.");
  try {
    for (let pos = 0; pos < size; pos += RAW_CHUNK) {
      const end = Math.min(size, pos + RAW_CHUNK);
      if (!native!.writeChunk(id, toBase64(await read(pos, end)))) throw new Error("Writing to Downloads failed (storage full?).");
      onProgress?.(end);
    }
  } catch (e) {
    native!.finishDownload(id, false);
    throw e;
  }
  return native!.finishDownload(id, true);
}

export function nativeSaveBlob(blob: Blob, name: string) {
  return nativeSave(name, blob.type, blob.size, async (a, b) => new Uint8Array(await blob.slice(a, b).arrayBuffer()));
}

/** Files that arrived through Android's Share menu. */
/** Files shared to the app; pick is true when they came through "Save to Nimbus" (ask for a folder). */
export async function nativeSharedFiles(): Promise<{ files: File[]; pick: boolean }> {
  const list: { url: string; name: string; type: string; pick?: boolean }[] = JSON.parse(native!.takeShared() || "[]");
  const out: File[] = [];
  for (const s of list) {
    const res = await fetch(s.url);
    if (res.ok) out.push(new File([await res.blob()], s.name, { type: s.type || res.headers.get("Content-Type") || "", lastModified: Date.now() }));
  }
  return { files: out, pick: list.some((s) => s.pick) };
}

const bioWaiters = new Map<string, (ok: boolean) => void>();
(window as any).__nimbusBio = (id: string, ok: boolean) => {
  bioWaiters.get(id)?.(ok);
  bioWaiters.delete(id);
};

/** The phone's own fingerprint / face prompt. */
export function nativeBiometric(title: string): Promise<boolean> {
  const id = Math.random().toString(36).slice(2);
  return new Promise((resolve) => {
    bioWaiters.set(id, resolve);
    native!.authenticate(id, title);
  });
}

// "Free up space on this phone": which camera photos and videos can be deleted from the phone because
// they're safely in Nimbus. Pure, so it can be tested without a phone (tests/freeSpace.test.ts).

export interface PhoneItem {
  id: number;
  video: boolean;
  name: string;
  size: number;
  taken: number;
  dir: string;
}

export interface FreeRules {
  /** Ids camera backup recorded as uploaded (or found already in Nimbus). */
  done: Set<number>;
  /** Whether Nimbus still has it right now: same name and size in its month folder, not in the trash. */
  inCloud: (m: PhoneItem) => boolean;
  /** Whether camera backup looks at it at all (DCIM, screenshots if on, videos if on). */
  wanted: (m: PhoneItem) => boolean;
  /** Keep everything taken after this time on the phone (0: keep nothing back). */
  keepAfter: number;
}

/** What can go, and how many bytes that frees. Both checks must agree: recorded as done AND still in Nimbus. */
export function pickFreeable(items: PhoneItem[], r: FreeRules): { items: PhoneItem[]; bytes: number; photos: number; videos: number } {
  const out: PhoneItem[] = [];
  let bytes = 0;
  let videos = 0;
  for (const m of items) {
    if (!r.wanted(m)) continue;
    if (r.keepAfter && m.taken >= r.keepAfter) continue;
    if (!r.done.has(m.id)) continue;
    if (!r.inCloud(m)) continue;
    out.push(m);
    bytes += m.size;
    if (m.video) videos++;
  }
  return { items: out, bytes, photos: out.length - videos, videos };
}

/** "120 photos and 4 videos" / "1 photo" / "3 videos". */
export function countLine(photos: number, videos: number) {
  const p = photos ? `${photos.toLocaleString()} photo${photos === 1 ? "" : "s"}` : "";
  const v = videos ? `${videos.toLocaleString()} video${videos === 1 ? "" : "s"}` : "";
  return p && v ? `${p} and ${v}` : p || v || "nothing";
}

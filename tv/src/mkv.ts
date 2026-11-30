/**
 * Reads the text subtitle tracks inside an MKV file (SRT/UTF-8, ASS/SSA, WebVTT) and returns
 * them as WebVTT, because browsers don't show subtitles embedded in MKV. Image subtitles
 * (PGS/VobSub) are skipped. Reads the file in large windows, skipping video and audio data.
 */

export interface MkvTrack {
  number: number;
  type: number; // 1 video, 2 audio, 17 subtitle
  codec: string;
  lang: string;
  name?: string;
  forced?: boolean;
}

export interface MkvSubtitle {
  lang: string;
  label: string;
  vtt: string;
  cues: number;
}

const ID = {
  Segment: 0x18538067, Info: 0x1549a966, TimecodeScale: 0x2ad7b1, Tracks: 0x1654ae6b, TrackEntry: 0xae,
  TrackNumber: 0xd7, TrackType: 0x83, CodecID: 0x86, Language: 0x22b59c, LanguageIETF: 0x22b59d, Name: 0x536e,
  FlagForced: 0x55aa, Cluster: 0x1f43b675, Timecode: 0xe7, SimpleBlock: 0xa3, BlockGroup: 0xa0, Block: 0xa1, BlockDuration: 0x9b,
};
const MASTER = new Set([ID.Segment, ID.Info, ID.Tracks, ID.TrackEntry, ID.Cluster, ID.BlockGroup]);
const WINDOW = 4 * 1024 * 1024;

class Reader {
  buf = new Uint8Array(0);
  start = 0; // file offset of buf[0]
  constructor(private blob: Blob) {}
  get size() {
    return this.blob.size;
  }
  async ensure(pos: number, n: number) {
    if (pos >= this.start && pos + n <= this.start + this.buf.length) return true;
    if (pos >= this.blob.size) return false;
    const end = Math.min(this.blob.size, pos + Math.max(WINDOW, n));
    this.buf = new Uint8Array(await this.blob.slice(pos, end).arrayBuffer());
    this.start = pos;
    return pos + n <= end;
  }
  byte(pos: number) {
    return this.buf[pos - this.start];
  }
  bytes(pos: number, n: number) {
    return this.buf.subarray(pos - this.start, pos - this.start + n);
  }
}

/** Element id (marker bits kept) or size (marker removed). */
async function vint(r: Reader, pos: number, keepMarker: boolean): Promise<{ value: number; len: number; unknown: boolean } | null> {
  if (!(await r.ensure(pos, 1))) return null;
  const first = r.byte(pos);
  let len = 1;
  while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
  if (len > 8 || !(await r.ensure(pos, len))) return null;
  let value = keepMarker ? first : first & (0xff >> len);
  let allOnes = value === (0xff >> len);
  for (let i = 1; i < len; i++) {
    const b = r.byte(pos + i);
    value = value * 256 + b;
    if (b !== 0xff) allOnes = false;
  }
  return { value, len, unknown: !keepMarker && allOnes };
}

const uint = (b: Uint8Array) => b.reduce((v, x) => v * 256 + x, 0);
const str = (b: Uint8Array) => new TextDecoder().decode(b).replace(/\0+$/, "");

function vttTime(ms: number) {
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const x = Math.floor(ms % 1000);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(x).padStart(3, "0")}`;
}

function cleanText(codec: string, text: string) {
  let t = text;
  if (/ASS|SSA/.test(codec)) {
    // "ReadOrder,Layer,Style,Name,MarginL,MarginR,MarginV,Effect,Text"
    const parts = t.split(",");
    t = parts.length > 8 ? parts.slice(8).join(",") : t;
    t = t.replace(/\{[^}]*\}/g, "").replace(/\\N/gi, "\n").replace(/\\h/g, " ");
  }
  return t.replace(/-->/g, "→").trim();
}

const LANG: Record<string, string> = {
  eng: "English", en: "English", spa: "Spanish", es: "Spanish", fre: "French", fra: "French", fr: "French", ger: "German", deu: "German", de: "German",
  ita: "Italian", it: "Italian", por: "Portuguese", pt: "Portuguese", jpn: "Japanese", ja: "Japanese", kor: "Korean", ko: "Korean",
  chi: "Chinese", zho: "Chinese", zh: "Chinese", ara: "Arabic", ar: "Arabic", hin: "Hindi", hi: "Hindi", ben: "Bengali", bn: "Bengali",
  rus: "Russian", ru: "Russian", tur: "Turkish", tr: "Turkish", ind: "Indonesian", id: "Indonesian", und: "Subtitles",
};

export async function readMkvSubtitles(blob: Blob, onProgress?: (p: number) => void): Promise<{ tracks: MkvTrack[]; subtitles: MkvSubtitle[] }> {
  const r = new Reader(blob);
  const tracks: MkvTrack[] = [];
  let scale = 1_000_000; // ns per timecode unit
  const subs = new Map<number, { start: number; end?: number; text: string }[]>();
  let clusterTime = 0;
  let wanted = new Set<number>();
  let tracksSeen = false;

  // Walk elements; masters are entered, everything else skipped (except what we need).
  const ends: number[] = [];
  let pos = 0;
  let cur: Partial<MkvTrack> | null = null;
  // Absolute start is fixed when the block is read: a later cluster changes clusterTime.
  let group: { track: number; start: number; data: Uint8Array; dur?: number } | null = null;
  let lastReport = 0;

  const finishGroup = () => {
    if (group && wanted.has(group.track)) {
      const list = subs.get(group.track)!;
      const start = group.start;
      list.push({ start, end: group.dur !== undefined ? start + (group.dur * scale) / 1e6 : undefined, text: str(group.data) });
    }
    group = null;
  };

  while (pos < r.size) {
    while (ends.length && pos >= ends[ends.length - 1]) {
      const closed = ends.pop();
      if (cur && ends.length < 3) {
        // leaving a TrackEntry
      }
      void closed;
    }
    const id = await vint(r, pos, true);
    if (!id) break;
    const sz = await vint(r, pos + id.len, false);
    if (!sz) break;
    const dataPos = pos + id.len + sz.len;
    const size = sz.unknown ? r.size - dataPos : sz.value;
    const end = dataPos + size;

    if (id.value === ID.TrackEntry) {
      if (cur?.number) tracks.push(cur as MkvTrack);
      cur = { lang: "eng", codec: "" };
    }
    if (id.value === ID.Cluster) {
      if (cur?.number) {
        tracks.push(cur as MkvTrack);
        cur = null;
      }
      if (!tracksSeen) {
        tracksSeen = true;
        wanted = new Set(tracks.filter((t) => t.type === 17 && /^S_TEXT\/(UTF8|ASS|SSA|WEBVTT)/.test(t.codec)).map((t) => t.number));
        if (!wanted.size) break; // no text subtitles: no need to read the rest
        for (const n of wanted) subs.set(n, []);
      }
    }
    if (id.value === ID.BlockGroup) finishGroup();

    if (MASTER.has(id.value)) {
      ends.push(end);
      pos = dataPos;
      continue;
    }

    const small = size <= 64;
    if (small && (await r.ensure(dataPos, size))) {
      const b = r.bytes(dataPos, size);
      switch (id.value) {
        case ID.TimecodeScale: scale = uint(b); break;
        case ID.TrackNumber: if (cur) cur.number = uint(b); break;
        case ID.TrackType: if (cur) cur.type = uint(b); break;
        case ID.CodecID: if (cur) cur.codec = str(b); break;
        case ID.Language: if (cur) cur.lang = str(b); break;
        case ID.LanguageIETF: if (cur) cur.lang = str(b); break;
        case ID.Name: if (cur) cur.name = str(b); break;
        case ID.FlagForced: if (cur) cur.forced = uint(b) === 1; break;
        case ID.Timecode: clusterTime = uint(b); break;
        case ID.BlockDuration: if (group) group.dur = uint(b); break;
      }
    } else if (id.value === ID.Name && cur && (await r.ensure(dataPos, size))) {
      cur.name = str(r.bytes(dataPos, size));
    }

    if (id.value === ID.SimpleBlock || id.value === ID.Block) {
      const tn = await vint(r, dataPos, false);
      if (tn && wanted.has(tn.value) && (await r.ensure(dataPos, size))) {
        const b = r.bytes(dataPos, size);
        const rel = (b[tn.len] << 8) | b[tn.len + 1];
        const time = rel > 0x7fff ? rel - 0x10000 : rel;
        const data = b.slice(tn.len + 3);
        const start = ((clusterTime + time) * scale) / 1e6;
        if (id.value === ID.Block) group = { track: tn.value, start, data };
        else {
          group = { track: tn.value, start, data };
          finishGroup();
        }
      }
    }

    pos = end;
    if (onProgress && pos - lastReport > 32 * 1024 * 1024) {
      lastReport = pos;
      onProgress(pos / r.size);
    }
  }
  finishGroup();
  if (cur?.number && !tracks.includes(cur as MkvTrack)) tracks.push(cur as MkvTrack);

  const subtitles: MkvSubtitle[] = [];
  for (const t of tracks) {
    const list = subs.get(t.number);
    if (!list?.length) continue;
    list.sort((a, b) => a.start - b.start);
    const lines = ["WEBVTT", ""];
    list.forEach((c, i) => {
      const end = c.end ?? Math.min(c.start + 4000, list[i + 1]?.start ?? c.start + 4000);
      const text = cleanText(t.codec, c.text);
      if (!text) return;
      lines.push(`${vttTime(c.start)} --> ${vttTime(Math.max(end, c.start + 300))}`, text, "");
    });
    const lang = (t.lang || "und").toLowerCase();
    const label = (t.name && t.name.trim()) || (LANG[lang] || LANG[lang.slice(0, 2)] || lang) + (t.forced ? " (forced)" : "");
    subtitles.push({ lang: lang.length === 3 && LANG[lang] ? lang : lang, label, vtt: lines.join("\n"), cues: list.length });
  }
  onProgress?.(1);
  return { tracks, subtitles };
}

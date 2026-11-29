/** Understand video file and folder names: "Show.Name.S01E02.1080p.mkv", "Movie (2019).mp4", "[Grp] Anime - 05.mkv". */

export interface Parsed {
  title: string;
  year?: number;
  season?: number;
  episode?: number;
  /** Words after the episode marker that look like an episode name. */
  episodeName?: string;
}

const QUALITY =
  /\b(2160p|1080p|1080i|720p|576p|480p|4k|uhd|hdr10\+?|hdr|dv|dolby ?vision|x26[45]|h\.?26[45]|hevc|avc|av1|xvid|divx|10bit|8bit|web[- .]?dl|web[- .]?rip|webrip|web|bluray|blu[- .]?ray|bdrip|brrip|dvdrip|dvd|hdtv|hdrip|remux|proper|repack|extended|unrated|imax|aac(?:2\.0)?|ac3|eac3|dd[p+]?5\.1|ddp|dts(?:-hd)?|truehd|atmos|flac|opus|5\.1|7\.1|2\.0|multi|dual[- .]?audio|subbed|dubbed|esub|nf|amzn|dsnp|hmax|atvp)\b/i;

const VIDEO_EXT = /\.(mkv|mp4|m4v|webm|mov|avi|wmv|flv|ts|m2ts|mpg|mpeg|3gp)$/i;

export const isVideoName = (n: string) => VIDEO_EXT.test(n);

function clean(s: string) {
  return s
    .replace(/\[[^\]]*\]|\{[^}]*\}/g, " ") // [group] {tags}
    .replace(/[._]+/g, " ")
    .replace(/\s+-\s*$/, "")
    .replace(/\s{2,}/g, " ")
    .trim()
    .replace(/^[-–\s]+|[-–\s]+$/g, "");
}

function titleCase(s: string) {
  // Leave names that already have capitals alone ("iCarly", "WALL-E").
  if (/[A-Z]/.test(s)) return s;
  return s.replace(/\b([a-z])/g, (m) => m.toUpperCase());
}

/** Cut a name at the first quality/release tag. */
function beforeTags(s: string) {
  const m = QUALITY.exec(s);
  return m ? s.slice(0, m.index) : s;
}

export function parseName(fileName: string): Parsed {
  let base = fileName.replace(VIDEO_EXT, "").replace(/\.(srt|vtt|ass|ssa)$/i, "");
  // Remove the leading [Group] tag common in anime releases, keep the rest.
  base = base.replace(/^\s*\[[^\]]*\]\s*/, "");
  const spaced = base.replace(/[._]+/g, " ");

  const ep =
    /\bS(\d{1,2})\s?E(\d{1,3})(?:\s?-?\s?E?\d{1,3})?\b/i.exec(spaced) ||
    /\b(\d{1,2})x(\d{2,3})\b/.exec(spaced) ||
    /\bSeason\s?(\d{1,2})\s?Episode\s?(\d{1,3})\b/i.exec(spaced);
  if (ep) {
    const before = clean(beforeTags(spaced.slice(0, ep.index)));
    const after = clean(beforeTags(spaced.slice(ep.index + ep[0].length)));
    const y = /\((\d{4})\)|\b(19\d\d|20\d\d)\b\s*$/.exec(before);
    const title = clean(y ? before.slice(0, y.index) : before);
    return {
      title: titleCase(title),
      year: y ? Number(y[1] || y[2]) : undefined,
      season: Number(ep[1]),
      episode: Number(ep[2]),
      episodeName: after && !/^\d+$/.test(after) ? after : undefined,
    };
  }

  // Anime style: "Title - 05", "Title - 05v2", "Title Episode 5", "Title E05", "Title Ep 5"
  const anime =
    /\s-\s(\d{1,4})(?:v\d)?(?=\s|$|\s*[([])/.exec(spaced) ||
    /\b(?:Episode|Ep\.?|E)\s?(\d{1,4})\b/i.exec(spaced);
  if (anime && !/\b(19|20)\d\d\b/.test(anime[1])) {
    const before = clean(beforeTags(spaced.slice(0, anime.index)));
    const s = /\bS(?:eason)?\s?(\d{1,2})\s*$/i.exec(before);
    return {
      title: titleCase(clean(s ? before.slice(0, s.index) : before)),
      season: s ? Number(s[1]) : 1,
      episode: Number(anime[1]),
    };
  }

  // Movie: "Title (2019)" or "Title 2019 1080p"
  const tagless = beforeTags(spaced);
  const years = [...tagless.matchAll(/\(?\b(19[2-9]\d|20[0-4]\d)\b\)?/g)];
  // The last year-looking number is the release year ("2001 A Space Odyssey 1968").
  const y = years.length ? years[years.length - 1] : null;
  if (y && y.index! > 0) {
    return { title: titleCase(clean(tagless.slice(0, y.index))), year: Number(y[1]) };
  }
  return { title: titleCase(clean(tagless)) || clean(base) };
}

/** A folder like "Season 2", "S02", "Staffel 2" → 2. */
export function seasonFromFolder(name: string): number | undefined {
  const m = /^(?:season|series|staffel|saison|temporada|s)\s?(\d{1,2})$/i.exec(name.trim());
  return m ? Number(m[1]) : undefined;
}

/** A folder like "Inception (2010)" → title + year. */
export function titleFromFolder(name: string): { title: string; year?: number } {
  const p = parseName(name + ".mkv");
  return { title: p.title, year: p.year };
}

/** Subtitle language from "Movie.en.srt", "Movie.English.srt", "Movie.pt-BR.forced.srt". */
export function subtitleLanguage(fileName: string): { lang: string; label: string; forced: boolean } {
  const parts = fileName.replace(/\.(srt|vtt|ass|ssa)$/i, "").split(".");
  const forced = parts.some((p) => /^forced$/i.test(p));
  const NAMES: Record<string, string> = {
    en: "English", eng: "English", english: "English", es: "Spanish", spa: "Spanish", spanish: "Spanish",
    fr: "French", fre: "French", fra: "French", french: "French", de: "German", ger: "German", deu: "German", german: "German",
    it: "Italian", ita: "Italian", italian: "Italian", pt: "Portuguese", por: "Portuguese", "pt-br": "Portuguese (Brazil)",
    ja: "Japanese", jpn: "Japanese", japanese: "Japanese", ko: "Korean", kor: "Korean", zh: "Chinese", chi: "Chinese", zho: "Chinese",
    ar: "Arabic", ara: "Arabic", hi: "Hindi", hin: "Hindi", bn: "Bengali", ben: "Bengali", bangla: "Bengali", ru: "Russian", rus: "Russian",
    tr: "Turkish", tur: "Turkish", id: "Indonesian", ind: "Indonesian", nl: "Dutch", dut: "Dutch", pl: "Polish", pol: "Polish",
  };
  for (let i = parts.length - 1; i > 0; i--) {
    const k = parts[i].toLowerCase();
    if (NAMES[k]) return { lang: k.length === 3 ? k : k.slice(0, 2), label: NAMES[k] + (forced ? " (forced)" : ""), forced };
  }
  return { lang: "und", label: forced ? "Subtitles (forced)" : "Subtitles", forced };
}

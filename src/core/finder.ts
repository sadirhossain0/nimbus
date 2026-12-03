/**
 * Global search ranking: settings, actions, chats, titles… matched by name and by other words
 * people use for them ("dark mode" finds Appearance). Pure functions only, so they can be tested
 * on their own; files keep their own search (parseQuery + matches), which understands phrases.
 */
export interface Entry {
  label: string;
  /** Other words that should find this entry. */
  keywords?: string[];
}

export const normText = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** One letter missing, extra, changed or two letters swapped ("setings", "pasword", "udpate"). */
export function nearly(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

/**
 * How well a query matches an entry; 0 is no match, higher is better. Every word typed has to match
 * something: the start of the name scores most, then the start of a word in it, then a keyword,
 * then letters inside a word, then a near miss in the name (one typo, for words of 4+ letters).
 */
export function score(query: string, e: Entry): number {
  const words = normText(query).split(" ").filter(Boolean);
  if (!words.length) return 0;
  const label = normText(e.label);
  const lw = label.split(" ");
  const kw = (e.keywords || []).map(normText);
  const kwWords = kw.flatMap((k) => k.split(" "));
  let total = 0;
  for (const [i, w] of words.entries()) {
    let s = 0;
    if (i === 0 && label.startsWith(w)) s = 10;
    else if (lw.some((x) => x.startsWith(w))) s = 7;
    else if (kwWords.includes(w)) s = 6;
    else if (kwWords.some((x) => x.startsWith(w))) s = w.length >= 2 ? 5 : 0;
    else if (w.length >= 3 && label.includes(w)) s = 3;
    else if (w.length >= 3 && kw.some((k) => k.includes(w))) s = 2;
    else if (w.length >= 4 && lw.some((x) => nearly(w, x) || (x.length > w.length && [0, 1, -1].some((d) => nearly(w, x.slice(0, w.length + d)))))) s = 1;
    if (!s) return 0;
    total += s;
  }
  if (label === words.join(" ")) total += 5;
  return total;
}

/** The best matches, best first (ties keep their order), at most `limit`. */
export function rank<T extends Entry>(query: string, entries: T[], limit = 5): T[] {
  return entries
    .map((e, i) => ({ e, i, s: score(query, e) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.e);
}

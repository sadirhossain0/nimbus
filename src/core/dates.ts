/**
 * Date formatting with the formatters kept: `toLocaleDateString` builds a new one on every call,
 * which takes most of a second over a library of tens of thousands of files.
 */
const cache = new Map<string, Intl.DateTimeFormat>();

export function formatDate(t: number | Date, locale: string | undefined, opts: Intl.DateTimeFormatOptions): string {
  const key = `${locale || ""}|${JSON.stringify(opts)}`;
  let f = cache.get(key);
  if (!f) cache.set(key, (f = new Intl.DateTimeFormat(locale, opts)));
  return f.format(t);
}

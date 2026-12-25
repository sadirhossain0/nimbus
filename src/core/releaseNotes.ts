/**
 * Release notes, split per version and read into simple blocks the apps show as "What's new".
 * Two sources: RELEASE_NOTES.md built into the app, and the text of GitHub releases (which, before
 * 1.5, held the whole file plus a list of commits).
 */

export interface NoteSection {
  /** "1.5.0", or "" for a heading without a number ("Nimbus (next version)"). */
  version: string;
  title: string;
  text: string;
}

/** A heading line: "**Nimbus TV 1.5.0**", "**Nimbus TV 1.5.0** (not released yet)", "**Nimbus (next version)**". */
function heading(line: string, app: string): { version: string; title: string } | null {
  const m = line.match(/^\*\*(.+?)\*\*/);
  if (!m || !m[1].startsWith(app + " ")) return null;
  const rest = m[1].slice(app.length + 1).trim();
  const v = rest.match(/^v?(\d+(?:\.\d+)+)$/);
  if (v) return { version: v[1], title: m[1] };
  return /^\(.*\)$/.test(rest) ? { version: "", title: m[1] } : null;
}

/** RELEASE_NOTES.md split at its version headings, in the file's order (newest first). */
export function splitNotes(md: string, app: string): NoteSection[] {
  const out: NoteSection[] = [];
  let cur: NoteSection | null = null;
  for (const line of md.replace(/\r/g, "").split("\n")) {
    const h = heading(line, app);
    if (h) out.push((cur = { ...h, text: "" }));
    else if (cur) cur.text += line + "\n";
  }
  return out.map((s) => ({ ...s, text: s.text.trim() }));
}

/** What a GitHub release says about its own version: its section if it holds several, without the commit list. */
export function releaseText(body: string, app: string, version: string): string {
  body = (body || "").replace(/<!--[\s\S]*?-->/g, ""); // notes to the apps, not to people (updates.ts: needs)
  const own = splitNotes(body, app).find((s) => s.version === version);
  if (own) return own.text;
  return body.replace(/\r/g, "").split(/\n(?=#+ What's Changed|\*\*Full Changelog\*\*)/)[0].trim();
}

export interface Inline {
  text: string;
  bold?: boolean;
  code?: boolean;
  href?: string;
}
export interface Block {
  kind: "item" | "para";
  parts: Inline[];
}

/** The bits of Markdown the notes use: "- " items, paragraphs, **bold**, `code` and [links](https://…). */
export function noteBlocks(text: string): Block[] {
  const raw: { kind: Block["kind"]; text: string }[] = [];
  let cur: { kind: Block["kind"]; text: string } | null = null;
  for (const line of (text || "").replace(/\r/g, "").split("\n")) {
    if (/^[-*]\s+/.test(line)) raw.push((cur = { kind: "item", text: line.replace(/^[-*]\s+/, "") }));
    else if (!line.trim()) cur = null;
    else if (cur) cur.text += " " + line.trim();
    else raw.push((cur = { kind: "para", text: line.trim() }));
  }
  return raw.map((b) => ({ kind: b.kind, parts: inline(b.text) }));
}

function inline(s: string): Inline[] {
  const out: Inline[] = [];
  const re = /\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;
  let at = 0;
  for (let m: RegExpExecArray | null; (m = re.exec(s)); ) {
    if (m.index > at) out.push({ text: s.slice(at, m.index) });
    if (m[1] !== undefined) out.push({ text: m[1], bold: true });
    else if (m[2] !== undefined) out.push({ text: m[2], code: true });
    else out.push({ text: m[3], href: m[4] });
    at = m.index + m[0].length;
  }
  if (at < s.length) out.push({ text: s.slice(at) });
  return out;
}

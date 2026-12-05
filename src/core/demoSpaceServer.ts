// Demo stand-in for Telegram's side of shared spaces: groups, their messages and who may do what.
// It keeps Telegram's rules, so the demo (and the two-browser test, which runs one of these for
// both browsers) refuses what real Telegram refuses:
//  - anyone in the group can post, unless the owner allows only themselves;
//  - only the sender can edit a message's caption, and only for a while (MESSAGE_EDIT_TIME_EXPIRED);
//  - the sender or the owner can delete a message;
//  - people who left or were never in it can't read it, and a deleted group is gone for everyone.
// Pure data in and out (JSON-safe, files as base64), so it runs in a browser or in Node.

export interface Me {
  id: string;
  name: string;
}
export interface SpaceMsg {
  id: number;
  date: number;
  by: string;
  byName: string;
  name: string;
  size: number;
  mime: string;
  caption: string;
  hasThumb: boolean;
  media?: { w?: number; h?: number; dur?: number };
  /** File contents and its picture (base64). */
  b64: string;
  thumb64?: string;
}
interface Group {
  id: string;
  title: string;
  owner: string;
  open: boolean;
  links: string[];
  members: Record<string, { name: string; left?: boolean }>;
  msgs: SpaceMsg[];
  seq: number;
  deleted?: boolean;
}
export interface ServerState {
  groups: Group[];
  editWindowMs: number;
}

const err = (t: string) => Object.assign(new Error(t), { errorMessage: t });

export class SpaceServer {
  s: ServerState;
  constructor(state?: ServerState) {
    this.s = state || { groups: [], editWindowMs: 48 * 3600 * 1000 };
  }

  private group(id: string, me: Me, opts: { member?: boolean } = { member: true }) {
    const g = this.s.groups.find((x) => x.id === id);
    if (!g || g.deleted) throw err("CHANNEL_INVALID");
    if (opts.member && (!g.members[me.id] || g.members[me.id].left)) throw err("CHANNEL_PRIVATE");
    return g;
  }
  private info(g: Group, me: Me) {
    return { id: g.id, hash: "demo", title: g.title, mine: g.owner === me.id, open: g.open };
  }

  create(me: Me, title: string) {
    const id = String(2_000_000_000 + Math.floor(Math.random() * 1_000_000_000));
    const g: Group = { id, title, owner: me.id, open: true, links: [], members: { [me.id]: { name: me.name } }, msgs: [], seq: 0 };
    this.s.groups.push(g);
    return { ...this.info(g, me), link: this.link(me, id) };
  }
  link(me: Me, id: string) {
    const g = this.group(id, me);
    if (g.owner !== me.id) throw err("CHAT_ADMIN_REQUIRED");
    const l = `https://t.me/+space${id}x${g.links.length}`;
    g.links.push(l);
    return l;
  }
  find(me: Me) {
    return this.s.groups.filter((g) => !g.deleted && g.members[me.id] && !g.members[me.id].left).map((g) => this.info(g, me));
  }
  join(me: Me, link: string) {
    const l = link.trim().replace(/^https?:\/\//, "");
    const g = this.s.groups.find((x) => x.links.some((y) => y.replace(/^https?:\/\//, "") === l));
    if (!g || g.deleted) throw err("INVITE_HASH_EXPIRED");
    g.members[me.id] = { name: me.name };
    return this.info(g, me);
  }
  people(me: Me, id: string) {
    const g = this.group(id, me);
    return Object.entries(g.members).filter(([, m]) => !m.left).map(([uid, m]) => ({ id: uid, name: m.name, owner: uid === g.owner }));
  }
  items(me: Me, id: string) {
    return this.group(id, me).msgs.map(({ b64, thumb64, ...m }) => m);
  }
  file(me: Me, id: string, msg: number, thumb = false) {
    const m = this.group(id, me).msgs.find((x) => x.id === msg);
    if (!m) throw err("MESSAGE_ID_INVALID");
    return thumb ? m.thumb64 || null : m.b64;
  }
  post(me: Me, id: string, m: Omit<SpaceMsg, "id" | "date" | "by" | "byName">) {
    const g = this.group(id, me);
    if (!g.open && g.owner !== me.id) throw err("CHAT_WRITE_FORBIDDEN");
    const msg: SpaceMsg = { ...m, id: ++g.seq, date: Date.now(), by: me.id, byName: me.name.split(" ")[0] };
    g.msgs.push(msg);
    const { b64, thumb64, ...out } = msg;
    return out;
  }
  edit(me: Me, id: string, msg: number, caption: string) {
    const m = this.group(id, me).msgs.find((x) => x.id === msg);
    if (!m) throw err("MESSAGE_ID_INVALID");
    if (m.by !== me.id) throw err("MESSAGE_AUTHOR_REQUIRED");
    if (Date.now() - m.date > this.s.editWindowMs) throw err("MESSAGE_EDIT_TIME_EXPIRED");
    if (m.caption === caption) throw err("MESSAGE_NOT_MODIFIED");
    m.caption = caption;
    const { b64, thumb64, ...out } = m;
    return out;
  }
  /** Send an existing message's file again (Telegram: sendMedia with the same document). */
  repost(me: Me, id: string, msg: number, caption: string) {
    const g = this.group(id, me);
    const m = g.msgs.find((x) => x.id === msg);
    if (!m) throw err("MESSAGE_ID_INVALID");
    const { id: _i, date: _d, by: _b, byName: _n, ...rest } = m;
    return this.post(me, id, { ...rest, caption });
  }
  remove(me: Me, id: string, ids: number[]) {
    const g = this.group(id, me);
    for (const i of ids) {
      const m = g.msgs.find((x) => x.id === i);
      if (m && m.by !== me.id && g.owner !== me.id) throw err("MESSAGE_DELETE_FORBIDDEN");
    }
    g.msgs = g.msgs.filter((m) => !ids.includes(m.id));
  }
  setOpen(me: Me, id: string, open: boolean) {
    const g = this.group(id, me);
    if (g.owner !== me.id) throw err("CHAT_ADMIN_REQUIRED");
    g.open = open;
  }
  leave(me: Me, id: string) {
    const g = this.group(id, me, { member: false });
    if (g.members[me.id]) g.members[me.id].left = true;
  }
  remove_group(me: Me, id: string) {
    const g = this.group(id, me, { member: false });
    if (g.owner !== me.id) throw err("CHAT_ADMIN_REQUIRED");
    g.deleted = true;
    g.msgs = [];
  }
  config(_me: Me, o: { editWindowMs?: number }) {
    if (o.editWindowMs !== undefined) this.s.editWindowMs = o.editWindowMs;
  }

  /** One call by name (how the browsers reach the test's shared server). */
  call(op: string, me: Me, args: any[]): any {
    const f = (this as any)[op];
    if (typeof f !== "function" || op === "call" || op.startsWith("_")) throw err("METHOD_INVALID");
    return f.call(this, me, ...args);
  }
}

// Copy of your library (Nimbus only): the app writes your files into a folder on this computer or
// an external drive. This side does the disk work, and only inside the folder picked in the dialog.
// It never deletes a file, and only ever replaces or moves one the app says it wrote itself.
//
// The folder holds ".nimbus-copy": whose copy it is (so another drive that gets the same letter or
// path isn't mistaken for it, and nothing is written while the drive is unplugged), what's been
// copied, and unfinished files, which carry on where they stopped.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const OWN = ".nimbus-copy";
const MiB = 1024 * 1024;
const fsp = fs.promises;

class Problem extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}
const away = () => new Problem("away", "The folder isn't there right now. If it's on an external drive, plug it in and the copy carries on.");

/** What the disk said, in words. `kind` tells the app whether to go on with other files. */
function plain(e, size = 0) {
  if (e instanceof Problem) return { kind: e.kind, error: e.message };
  if (e?.code === "ENOSPC" || e?.code === "EDQUOT") return { kind: "full", error: "The drive is full." };
  if (e?.code === "EROFS" || e?.code === "EACCES" || e?.code === "EPERM") return { kind: "readonly", error: "Nimbus isn't allowed to write there." };
  if (size >= 4096 * MiB && (e?.code === "EFBIG" || e?.code === "EINVAL")) return { kind: "file", error: "This drive can't hold files of 4 GB or more (it's formatted as FAT32)." };
  if (["EIO", "ENXIO", "ENODEV"].includes(e?.code)) return { kind: "away", error: away().message };
  return { kind: "file", error: String(e?.message || e) };
}

const readJson = async (f) => {
  try {
    return JSON.parse(await fsp.readFile(f, "utf8"));
  } catch {
    return null;
  }
};
async function writeJson(f, v) {
  await fsp.writeFile(`${f}.tmp`, JSON.stringify(v));
  await fsp.rename(`${f}.tmp`, f);
}

/** `file`: where the choice is remembered (in the app's own data). */
function createMirror(file) {
  let conf = null;
  let picked = null;
  const open = new Map(); // key → the unfinished file being written
  const ready = (async () => void (conf = await readJson(file)))();
  const own = (...p) => path.join(conf.dir, OWN, ...p);

  /** The folder, once it's sure to be the one that was chosen. */
  async function root() {
    await ready;
    if (!conf) throw new Problem("off", "No folder chosen.");
    const about = await readJson(own("about.json"));
    if (!about || about.id !== conf.id) throw away();
    return conf.dir;
  }
  function parts(rel) {
    const p = String(rel).split("/");
    if (!p.length || p.some((s) => !s || s === "." || s === ".." || /[\0\\]/.test(s)) || p[0].toLowerCase() === OWN) throw new Error("Not a path in the copy");
    if (process.platform === "win32" && p.some((s) => /[<>:"|?*]/.test(s))) throw new Error("Not a path in the copy");
    return p;
  }
  /** The full path of `rel`. Folders on the way are made if asked; a link out of the copy is refused. */
  async function at(rel, make = false) {
    const p = parts(rel);
    let dir = await root();
    for (const s of p.slice(0, -1)) {
      dir = path.join(dir, s);
      let st = await fsp.lstat(dir).catch((e) => (e.code === "ENOENT" ? null : Promise.reject(e)));
      if (!st && make) {
        await fsp.mkdir(dir, { recursive: false }).catch((e) => (e.code === "EEXIST" ? null : Promise.reject(e)));
        st = await fsp.lstat(dir);
      }
      if (st && !st.isDirectory()) throw new Error(`“${s}” isn't a folder there`);
    }
    return path.join(dir, p[p.length - 1]);
  }
  /** Unfinished files nobody has carried on with for a month (deleted in Nimbus since) go. */
  async function tidy() {
    const dir = own("unfinished");
    for (const n of await fsp.readdir(dir).catch(() => [])) {
      if (!/^[0-9a-f]{40}$/.test(n)) continue;
      const st = await fsp.lstat(path.join(dir, n)).catch(() => null);
      if (st && Date.now() - st.mtimeMs > 30 * 86400000) await fsp.rm(path.join(dir, n), { force: true }).catch(() => {});
    }
  }

  async function walk(dir, base, out) {
    for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
      if (!base && e.name.toLowerCase() === OWN) continue;
      const rel = base ? `${base}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(path.join(dir, e.name), rel, out);
      else {
        const st = await fsp.lstat(path.join(dir, e.name)).catch(() => null);
        if (st) out.push([rel, st.isFile() ? st.size : -1, Math.floor(st.mtimeMs)]);
      }
    }
    return out;
  }
  async function free() {
    const s = await fsp.statfs(conf.dir);
    return s.bavail * s.bsize;
  }
  const partFile = (key, size) => own("unfinished", crypto.createHash("sha1").update(`${key}|${size}`).digest("hex"));
  async function closeAll() {
    for (const [k, h] of open) {
      open.delete(k);
      await h.fh.close().catch(() => {});
    }
  }

  const api = {
    get: async () => {
      await ready;
      return conf && { dir: conf.dir, paused: !!conf.paused };
    },
    /** A folder was picked in the dialog. The copy goes into its own folder in there. */
    picked: async (dir) => {
      dir = await fsp.realpath(dir);
      const its = await readJson(path.join(dir, OWN, "about.json")); // picked an earlier copy itself
      picked = its ? dir : path.join(dir, "Nimbus library");
      const about = its || (await readJson(path.join(picked, OWN, "about.json")));
      const s = await fsp.statfs(dir);
      return { dir: picked, free: s.bavail * s.bsize, again: !!about };
    },
    start: async (account) => {
      await ready;
      if (!picked) throw new Error("Choose a folder first.");
      const f = path.join(picked, OWN, "about.json");
      let about = await readJson(f);
      if (about && about.account !== account) throw new Problem("other", "That folder already holds the copy of another Telegram account. Choose another one.");
      if (!about) {
        about = { id: crypto.randomUUID(), account, note: "Nimbus keeps track of this copy here. Without this folder it can't add to it." };
        await fsp.mkdir(path.join(picked, OWN), { recursive: true });
        await writeJson(f, about);
      }
      await closeAll();
      conf = { dir: picked, id: about.id };
      picked = null;
      await writeJson(file, conf);
      return api.get();
    },
    pause: async (paused) => {
      await ready;
      if (conf) await writeJson(file, (conf = { ...conf, paused: !!paused }));
      return api.get();
    },
    /** Stops copying. What's been copied stays. */
    stop: async () => {
      await ready;
      await closeAll();
      conf = null;
      await fsp.rm(file, { force: true });
    },
    /** What's in the folder now, and what the app noted about it. */
    load: async () => {
      const dir = await root();
      const about = await readJson(own("about.json"));
      await tidy();
      return { account: about.account, index: (await readJson(own("index.json"))) || {}, disk: await walk(dir, "", []), free: await free() };
    },
    save: async (index) => {
      await root();
      await writeJson(own("index.json"), index);
    },
    /** Starts (or carries on with) a file; says from which byte. */
    begin: async (key, size) => {
      await root();
      await fsp.mkdir(own("unfinished"), { recursive: true });
      await open.get(key)?.fh.close().catch(() => {});
      const f = partFile(key, size);
      const fh = await fsp.open(f, fs.constants.O_RDWR | fs.constants.O_CREAT, 0o644);
      const have = (await fh.stat()).size;
      // (The last few megabytes may not have reached the drive if it was pulled out.)
      const from = Math.max(0, Math.floor((Math.min(have, size) - 8 * MiB) / MiB) * MiB);
      await fh.truncate(from);
      open.set(key, { fh, f, size });
      return from;
    },
    write: async (key, offset, bytes) => {
      const h = open.get(key);
      if (!h) throw new Error("Not being written");
      let done = 0;
      while (done < bytes.length) done += (await h.fh.write(bytes, done, bytes.length - done, offset + done)).bytesWritten;
    },
    /** All of it is there: puts it in its place. `replace`: [size, time] of the copied older version
     *  it goes over; if that has been changed since, it stays. */
    finish: async (key, rel, mtime, replace) => {
      const h = open.get(key);
      if (!h) throw new Error("Not being written");
      try {
        const got = (await h.fh.stat()).size;
        if (got !== h.size) throw new Error(`Only ${got} of ${h.size} bytes arrived`);
        await h.fh.sync();
      } finally {
        open.delete(key);
        await h.fh.close();
      }
      const to = await at(rel, true);
      const now = await fsp.lstat(to).catch((e) => (e.code === "ENOENT" ? null : Promise.reject(e)));
      if (now && !(replace && now.isFile() && now.size === replace[0] && Math.floor(now.mtimeMs) === replace[1])) throw new Error("Something with that name is already there");
      const t = new Date(mtime);
      await fsp.utimes(h.f, t, t).catch(() => {});
      await fsp.rename(h.f, to);
      return Math.floor((await fsp.stat(to)).mtimeMs);
    },
    /** Stopped part-way: kept, to carry on later. */
    leave: async (key) => {
      const h = open.get(key);
      open.delete(key);
      await h?.fh.close();
    },
    /** Renamed or moved in Nimbus: the same here. Folders left empty go. */
    move: async (from, to) => {
      const a = await at(from);
      const b = await at(to, true);
      // (A change of capitals only: the same file on most drives, another one on some.)
      const [x, y] = await Promise.all([a, b].map((f) => fsp.lstat(f, { bigint: true }).catch((e) => (e.code === "ENOENT" ? null : Promise.reject(e)))));
      if (y && !(x && from.toLowerCase() === to.toLowerCase() && x.ino === y.ino && x.dev === y.dev)) throw new Error("Something with that name is already there");
      await fsp.rename(a, b);
      const p = parts(from).slice(0, -1);
      for (; p.length; p.pop()) if (!(await fsp.rmdir(path.join(conf.dir, ...p)).then(() => true, () => false))) break;
    },
    dir: () => conf?.dir,
  };
  return api;
}

/** Whether a folder is such a copy (folder backup leaves it out, or the two would feed each other). */
const isCopy = (dir) => fs.existsSync(path.join(dir, OWN));
/** …or is inside one. */
function inCopy(dir) {
  for (let d = dir; ; d = path.dirname(d)) {
    if (isCopy(d)) return true;
    if (path.dirname(d) === d) return false;
  }
}

function mirrorIpc({ app, ipcMain, dialog, shell, getWindow }) {
  const m = createMirror(path.join(app.getPath("userData"), "library-copy.json"));
  const on = (name, fn, size = () => 0) =>
    ipcMain.handle(`mirror:${name}`, async (_e, ...a) => {
      try {
        return { value: await fn(...a) };
      } catch (e) {
        return plain(e, size(...a));
      }
    });
  on("get", m.get);
  on("pick", async () => {
    let dir = process.env.NIMBUS_TEST_COPY_DIR;
    if (!dir) {
      const r = await dialog.showOpenDialog(getWindow(), { title: "Choose where the copy goes", properties: ["openDirectory", "createDirectory"] });
      if (r.canceled || !r.filePaths[0]) return null;
      dir = r.filePaths[0];
    }
    return m.picked(dir);
  });
  on("start", (account) => m.start(String(account)));
  on("pause", m.pause);
  on("stop", m.stop);
  on("load", m.load);
  on("save", m.save);
  on("begin", (key, size) => m.begin(String(key), Number(size)));
  on("write", (key, offset, bytes) => m.write(String(key), Number(offset), Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)), (_k, o, b) => o + b.length);
  on("finish", (key, rel, mtime, replace) => m.finish(String(key), String(rel), Number(mtime), Array.isArray(replace) && replace.map(Number)));
  on("leave", (key) => m.leave(String(key)));
  on("move", (from, to) => m.move(String(from), String(to)));
  on("show", () => m.dir() && shell.openPath(m.dir()));
}

module.exports = { createMirror, mirrorIpc, isCopy, inCopy };

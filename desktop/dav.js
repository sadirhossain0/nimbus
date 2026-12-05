// "Nimbus as a drive": a small read-only WebDAV server for this computer only (127.0.0.1), so
// Explorer, Finder and other apps can open Nimbus files like a network drive. Every address
// starts with a secret code (http://127.0.0.1:<port>/<code>/...); anything else is "not found".
// The server knows nothing about Telegram: it asks the app window, through `ask(op, args)`:
//   ask("stat", { path })                  -> { dir, name, size, mtime, mime, etag } | null
//   ask("list", { path })                  -> [entry, ...] | null   (the folder's contents)
//   ask("read", { path, start, end })      -> Uint8Array of bytes [start, end)
const http = require("http");

const CHUNK = 1024 * 1024; // read from the app this much at a time
const head = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "MS-Author-Via": "DAV" };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);
// Finder and Explorer look for these in every folder; there are none, so don't ask the app.
const noise = (name) => name.startsWith("._") || /^(\.DS_Store|\.localized|\.hidden|\.metadata_never_index.*|\.Spotlight-V100|\.Trashes|\.fseventsd|desktop\.ini|Thumbs\.db|folder\.jpg|folder\.gif|autorun\.inf)$/i.test(name);

function encodePath(p) {
  return p.split("/").map((s) => encodeURIComponent(s)).join("/");
}

function propXml(href, e) {
  const t = new Date(e.mtime || 0);
  const props = [
    `<d:displayname>${esc(e.name)}</d:displayname>`,
    `<d:getlastmodified>${t.toUTCString()}</d:getlastmodified>`,
    `<d:creationdate>${t.toISOString()}</d:creationdate>`,
    e.dir ? "<d:resourcetype><d:collection/></d:resourcetype>" : "<d:resourcetype/>",
    ...(e.dir ? [] : [`<d:getcontentlength>${e.size}</d:getcontentlength>`, `<d:getcontenttype>${esc(e.mime || "application/octet-stream")}</d:getcontenttype>`]),
    ...(e.etag ? [`<d:getetag>"${esc(e.etag)}"</d:getetag>`] : []),
    "<d:supportedlock/>",
  ];
  return `<d:response><d:href>${esc(href)}</d:href><d:propstat><d:prop>${props.join("")}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
}

/** The request handler (exported for tests); `token` is the secret first path segment. */
function handler(token, ask) {
  const base = `/${token}`;
  return async (req, res) => {
    const send = (code, extra = {}, body) => {
      if (!res.headersSent) res.writeHead(code, { ...head, ...extra });
      res.end(body);
    };
    try {
      // Only this computer's own apps (a web page elsewhere can't reach 127.0.0.1 with this Host).
      const host = String(req.headers.host || "").replace(/:\d+$/, "");
      if (!/^(127\.0\.0\.1|localhost|\[::1\])$/i.test(host)) return send(403);
      const raw = (req.url || "/").split("?")[0];
      if (req.method === "OPTIONS") return send(200, { DAV: "1", Allow: "OPTIONS, PROPFIND, GET, HEAD", "Content-Length": "0" });
      if (raw !== base && !raw.startsWith(base + "/")) return send(404);
      let rel;
      try {
        rel = decodeURIComponent(raw.slice(base.length)) || "/";
      } catch {
        return send(400);
      }
      if (rel.includes("\0") || rel.split("/").some((s) => s === "." || s === "..")) return send(400);
      const path = "/" + rel.split("/").filter(Boolean).join("/");
      const name = path.split("/").pop() || "";

      if (req.method === "PROPFIND") {
        if (noise(name)) return send(404);
        const depth = String(req.headers.depth ?? "1");
        req.resume(); // the request body (which properties) doesn't matter: all are sent
        const self = await ask("stat", { path });
        if (!self) return send(404);
        const href = base + encodePath(path) + (self.dir && path !== "/" ? "/" : path === "/" ? "/" : "");
        const parts = [propXml(href, self)];
        if (self.dir && depth !== "0") {
          const kids = (await ask("list", { path })) || [];
          const dirHref = path === "/" ? base + "/" : base + encodePath(path) + "/";
          for (const k of kids) parts.push(propXml(dirHref + encodeURIComponent(k.name) + (k.dir ? "/" : ""), k));
        }
        const body = `<?xml version="1.0" encoding="utf-8"?>\n<d:multistatus xmlns:d="DAV:">${parts.join("")}</d:multistatus>`;
        return send(207, { "Content-Type": "application/xml; charset=utf-8", "Content-Length": Buffer.byteLength(body) }, body);
      }

      if (req.method === "GET" || req.method === "HEAD") {
        if (noise(name)) return send(404);
        const e = await ask("stat", { path });
        if (!e) return send(404);
        if (e.dir) {
          // A browser opening the address: a plain list of links.
          const kids = (await ask("list", { path })) || [];
          const dirHref = path === "/" ? base + "/" : base + encodePath(path) + "/";
          const body = `<!doctype html><meta charset="utf-8"><title>${esc(e.name)}</title><h1>${esc(e.name)}</h1><ul>${kids
            .map((k) => `<li><a href="${esc(dirHref + encodeURIComponent(k.name) + (k.dir ? "/" : ""))}">${esc(k.name)}${k.dir ? "/" : ""}</a></li>`)
            .join("")}</ul>`;
          return send(200, { "Content-Type": "text/html; charset=utf-8", "Content-Length": Buffer.byteLength(body) }, req.method === "HEAD" ? undefined : body);
        }
        let start = 0;
        let end = e.size; // exclusive
        let code = 200;
        const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || "").trim());
        if (range && (range[1] || range[2])) {
          if (range[1]) {
            start = Number(range[1]);
            end = range[2] ? Math.min(e.size, Number(range[2]) + 1) : e.size;
          } else {
            start = Math.max(0, e.size - Number(range[2]));
          }
          if (start >= e.size || end <= start) return send(416, { "Content-Range": `bytes */${e.size}` });
          code = 206;
        }
        const h = {
          "Content-Type": e.mime || "application/octet-stream",
          "Content-Length": String(end - start),
          "Accept-Ranges": "bytes",
          "Last-Modified": new Date(e.mtime || 0).toUTCString(),
          ...(e.etag ? { ETag: `"${e.etag}"` } : {}),
          ...(code === 206 ? { "Content-Range": `bytes ${start}-${end - 1}/${e.size}` } : {}),
        };
        if (req.method === "HEAD") return send(code, h);
        // Read the first piece before answering, so a file that can't be read is an error, not a cut-off.
        let pos = start;
        let gone = false;
        res.on("close", () => (gone = true));
        const first = await ask("read", { path, start: pos, end: Math.min(end, pos + CHUNK) });
        res.writeHead(code, { ...head, ...h });
        for (let buf = first; ; ) {
          if (gone) return;
          if (!buf || !buf.length) return res.destroy(); // shorter than it said
          pos += buf.length;
          if (!res.write(Buffer.from(buf.buffer, buf.byteOffset, buf.length))) await new Promise((r) => res.once("drain", r));
          if (pos >= end) return res.end();
          if (gone) return;
          buf = await ask("read", { path, start: pos, end: Math.min(end, pos + CHUNK) });
        }
      }

      // Read-only for now: no uploading, renaming or deleting through the drive.
      if (["PUT", "DELETE", "MKCOL", "MOVE", "COPY", "PROPPATCH", "LOCK", "UNLOCK", "POST"].includes(req.method)) {
        req.resume();
        return send(403, { "Content-Type": "text/plain; charset=utf-8" }, "Nimbus drive is read-only. Upload and change files in the Nimbus app.");
      }
      req.resume();
      return send(405, { Allow: "OPTIONS, PROPFIND, GET, HEAD" });
    } catch (e) {
      if (res.headersSent) return res.destroy();
      send(e && e.code === "ENOENT" ? 404 : 502, { "Content-Type": "text/plain; charset=utf-8" }, String((e && e.message) || e));
    }
  };
}

/** Start serving on 127.0.0.1:port (another free port if that one is taken). */
function startDav(token, port, ask) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return Promise.resolve({ error: "Not a valid code." });
  const server = http.createServer(handler(token, ask));
  server.keepAliveTimeout = 30000;
  return new Promise((resolve) => {
    const listen = (p) => {
      server.once("error", (e) => {
        if (p && e.code === "EADDRINUSE") return listen(0);
        resolve({ error: String(e.message || e) });
      });
      server.listen(p, "127.0.0.1", () => {
        const at = server.address().port;
        resolve({ server, port: at, url: `http://127.0.0.1:${at}/${token}/` });
      });
    };
    listen(port);
  });
}

module.exports = { startDav, handler };

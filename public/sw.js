/* Nimbus service worker: offline app shell, media streaming, streamed downloads, share target. */
// Cache names belong to one app ("?ns=" on the worker URL), so apps on the same site never clear each other's.
const NS = new URL(self.location.href).searchParams.get("ns") || "nimbus";
const SHELL = `${NS}-shell-v1`;
const SHARED = `${NS}-shared`;
const scope = self.registration.scope;
const STREAM = new URL("./__stream/", scope).pathname;
const SHARE = new URL("./share-target", scope).pathname;
const SLICE = 1024 * 1024; // bytes per page round-trip

let current = null; // files of the version being installed

// Cache the app itself on install, so it opens without internet from the very first visit.
self.addEventListener("install", (e) =>
  e.waitUntil(
    (async () => {
      try {
        const c = await caches.open(SHELL);
        const root = new URL("./", scope).href;
        const res = await fetch(root, { cache: "no-cache" });
        if (res.ok) {
          const html = await res.clone().text();
          await c.put(root, res);
          let list = [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css|webmanifest|png|svg|ico))"/g)].map((m) => m[1]);
          try {
            list = list.concat(await (await fetch(new URL("precache.json", root), { cache: "no-cache" })).json());
          } catch {
            /* dev server: no list */
          }
          const urls = [...new Set(list.map((u) => new URL(u, root).href))];
          current = urls;
          await Promise.all(urls.map((u) => fetch(u).then((r) => (r.ok ? c.put(u, r) : null)).catch(() => {})));
        }
      } catch {
        /* offline during install: cached on the next visit instead */
      }
      await self.skipWaiting();
    })(),
  ),
);
self.addEventListener("activate", (e) =>
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k.startsWith(`${NS}-`) && k !== SHELL && k !== SHARED) await caches.delete(k);
      // Drop files of older versions (asset names change with every build).
      if (current) {
        const c = await caches.open(SHELL);
        const keep = new Set(current);
        for (const req of await c.keys()) if (req.url.includes("/assets/") && !keep.has(req.url)) await c.delete(req);
      }
      await self.clients.claim();
    })(),
  ),
);

// Pages ping while transfers run so the worker isn't stopped mid-download.
self.addEventListener("message", (e) => {
  if (e.data?.type === "ping") e.waitUntil(new Promise((r) => setTimeout(r, 25000)));
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.includes("/__android_shared/")) return; // served by the Android app itself
  if (url.pathname.includes("/__local/")) return; // desktop folder backup: local files, never cached
  if (url.pathname.includes("/__media/")) return; // camera backup: photos served by the Android app itself
  if (url.pathname.startsWith(STREAM)) return event.respondWith(stream(event, url));
  if (url.pathname === SHARE && req.method === "POST") return event.respondWith(receiveShare(req));
  if (req.method === "GET") event.respondWith(shell(req));
});

/** Network first, cached copy when offline. */
async function shell(req) {
  try {
    const res = await fetch(req);
    if (res.ok && res.type === "basic") {
      const copy = res.clone();
      caches.open(SHELL).then((c) => c.put(req, copy)).catch(() => {});
    }
    return res;
  } catch (e) {
    const hit = (await caches.match(req)) || (req.mode === "navigate" ? await caches.match(new URL("./", scope)) : null);
    if (hit) return hit;
    throw e;
  }
}

async function pageClient(event) {
  if (event.clientId) {
    const c = await self.clients.get(event.clientId);
    if (c) return c;
  }
  const all = await self.clients.matchAll({ type: "window" });
  const pages = all.filter((c) => !c.url.includes("/__stream/"));
  return pages.find((c) => c.focused) || pages.find((c) => c.visibilityState === "visible") || pages[0];
}

/** Ask the page (which holds the Telegram connection) for bytes [start, end). */
function ask(client, msg) {
  return new Promise((resolve, reject) => {
    const ch = new MessageChannel();
    const timer = setTimeout(() => reject(new Error("timeout")), 120000);
    ch.port1.onmessage = (e) => {
      clearTimeout(timer);
      if (e.data.ok) resolve(e.data.data);
      else reject(new Error(e.data.error));
    };
    client.postMessage(msg, [ch.port2]);
  });
}

async function stream(event, url) {
  const key = decodeURIComponent(url.pathname.slice(STREAM.length));
  const p = url.searchParams;
  const size = Number(p.get("size"));
  const mime = p.get("mime") || "application/octet-stream";
  const name = p.get("name") || "download";
  const dl = p.get("dl");
  const client = await pageClient(event);
  if (!client) return new Response("The app isn't open", { status: 503 });

  const range = event.request.headers.get("range");
  if (range && !dl) {
    const m = /bytes=(\d*)-(\d*)/.exec(range) || [];
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2] || 0));
    const end = Math.min(m[1] && m[2] ? Number(m[2]) : size - 1, size - 1);
    if (start >= size || end < start) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    // The whole range that was asked for, read on demand: the player stops reading (and cancels)
    // when it has enough or seeks. Answering with less than asked made newer Chromium (Electron
    // 45, Chrome 156) treat the gap after a seek as the end of the video.
    return new Response(pieces(client, key, start, end + 1), {
      status: 206,
      headers: {
        "Content-Type": mime,
        "Content-Range": `bytes ${start}-${end}/${size}`,
        "Content-Length": String(end + 1 - start),
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-store",
      },
    });
  }

  // Whole file as a stream: downloads (dl=...) and plain <img>/<a> loads.
  const headers = { "Content-Type": dl ? "application/octet-stream" : mime, "Content-Length": String(size), "Accept-Ranges": "bytes", "Cache-Control": "no-store" };
  if (dl) headers["Content-Disposition"] = `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;
  return new Response(pieces(client, key, 0, size, dl), { status: 200, headers });
}

/** Bytes [from, to) of a file as a stream, asked from the page one SLICE at a time as they're read. */
function pieces(client, key, from, to, dl) {
  let pos = from;
  return new ReadableStream(
    {
      async pull(ctrl) {
        if (pos >= to) return ctrl.close();
        const end = Math.min(to, pos + SLICE);
        try {
          const data = await ask(client, { type: "range", key, start: pos, end, dl });
          ctrl.enqueue(new Uint8Array(data));
          pos = end;
          if (pos >= to) ctrl.close();
        } catch (e) {
          if (dl) client.postMessage({ type: "dl-error", dl, error: String(e.message || e) });
          ctrl.error(e);
        }
      },
      cancel() {
        if (dl) client.postMessage({ type: "dl-cancel", dl });
      },
    },
    { highWaterMark: 2 },
  );
}

/** Android "Share → Nimbus": keep the files, then open the app to upload them. */
async function receiveShare(req) {
  const form = await req.formData();
  const cache = await caches.open(SHARED);
  let i = 0;
  for (const f of form.getAll("files")) {
    if (typeof f === "string") continue;
    await cache.put(new URL(`./__shared/${Date.now()}-${i++}`, scope), new Response(f, {
      headers: { "Content-Type": f.type || "application/octet-stream", "X-Name": encodeURIComponent(f.name), "X-Modified": String(f.lastModified || Date.now()) },
    }));
  }
  const text = [form.get("title"), form.get("text"), form.get("url")].filter(Boolean).join("\n");
  if (text && !i) {
    await cache.put(new URL(`./__shared/${Date.now()}-text`, scope), new Response(text, { headers: { "Content-Type": "text/plain", "X-Name": encodeURIComponent("Shared note.txt"), "X-Modified": String(Date.now()) } }));
  }
  return Response.redirect(new URL("./?shared=1", scope).href, 303);
}

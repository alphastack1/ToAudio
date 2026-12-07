const cacheName = "folio-shell-" + "__VERSION__";
const files = "__FILES__";
self.addEventListener("install", (e) =>
  e.waitUntil(
    caches
      .open(cacheName)
      .then((c) =>
        c.addAll(files.map((name) => new Request(name, { cache: "reload" }))),
      )
      .then(() => self.skipWaiting()),
  ),
);
self.addEventListener("activate", (e) =>
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys())
        if (k.startsWith("folio-shell-") && k !== cacheName)
          await caches.delete(k);
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  if (
    e.request.mode === "navigate" &&
    url.origin === self.location.origin &&
    [
      new URL(".", self.location.href).pathname,
      new URL("index.html", self.location.href).pathname,
    ].includes(url.pathname)
  ) {
    e.respondWith(
      fetch(e.request, { cache: "no-cache" }).catch(() =>
        caches.open(cacheName).then((c) => c.match("index.html")),
      ),
    );
  } else if (
    url.origin === self.location.origin &&
    ["localhost", "127.0.0.1"].includes(url.hostname) &&
    files.includes(url.pathname.split("/").pop())
  ) {
    e.respondWith(
      fetch(e.request, { cache: "no-cache" }).catch(() =>
        caches.open(cacheName).then((c) => c.match(e.request)),
      ),
    );
  } else if (
    url.origin === self.location.origin &&
    (files.includes(url.pathname.split("/").pop()) ||
      url.pathname === new URL(".", self.location.href).pathname)
  ) {
    e.respondWith(
      caches
        .open(cacheName)
        .then(
          async (c) =>
            (await c.match(
              url.pathname.endsWith("/") ? "index.html" : e.request,
            )) || fetch(e.request),
        ),
    );
  } else if (
    url.hostname === "cdn.jsdelivr.net" &&
    url.pathname.startsWith("/npm/") &&
    /(?:\.m?js|\.wasm)$/.test(url.pathname)
  ) {
    e.respondWith(
      (async () => {
        const c = await caches.open("folio-public-runtimes-v1"),
          r = await c.match(e.request);
        if (r) return r;
        const fresh = await fetch(e.request);
        if (fresh.ok) await c.put(e.request, fresh.clone());
        return fresh;
      })(),
    );
  }
});

/*
 * RIFQ service worker (PWA). Deliberately small:
 *  - it caches NOTHING the server sends for a signed-in person: pages and every /api answer go to
 *    the network untouched (the API's answers are `no-store`, and stay that way);
 *  - when a page navigation fails because the device is offline, it answers with a small offline
 *    page it builds itself, under its own strict policy, whose only data is the personal reminder
 *    this device already holds (IndexedDB, ADR-006), shown only when the person asks for it.
 * It is not registered in mock builds, where the MSW worker owns this scope.
 */
const CACHE = "rifq-offline-v1";
const ASSETS = ["/offline.js", "/offline.css"];

const OFFLINE_HTML = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>رِفق</title>
<link rel="stylesheet" href="/offline.css">
</head>
<body>
<main>
<span class="orb" aria-hidden="true"></span>
<h1>لا يوجد اتصال الآن</h1>
<p>ستعود الصفحات عند رجوع الاتصال. إلى ذلك الحين، تذكيرك الشخصي محفوظ على هذا الجهاز.</p>
<button type="button" id="show">أظهر تذكيري</button>
<p id="reminder" class="reminder" role="status" hidden></p>
<button type="button" id="retry" class="secondary">أعد المحاولة</button>
</main>
<script src="/offline.js"></script>
</body>
</html>`;

const offlineResponse = () =>
  new Response(OFFLINE_HTML, {
    status: 503,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy":
        "default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // The two files of the offline page, from the cache when the network is gone.
  if (request.method === "GET" && ASSETS.includes(url.pathname)) {
    event.respondWith(fetch(request).catch(() => caches.match(url.pathname)));
    return;
  }
  // A page the device cannot reach: the offline page. Everything else is left to the network.
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(() => offlineResponse()));
  }
});

// 버전은 등록 주소(sw.js?v=...)에서 받습니다.
const CACHE = `sermon-notes-${new URL(self.location.href).searchParams.get("v") || "0"}`;
const FILES = [
  "./",
  "index.html",
  "style.css",
  "app.js",
  "db.js",
  "gemini.js",
  "claude.js",
  "organize.js",
  "kinds.js",
  "backup.js",
  "prep.js",
  "recorder.js",
  "transcriber.js",
  "md.js",
  "manifest.webmanifest",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/maskable-512.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" })))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// 앱 파일은 새 버전을 먼저 받고, 인터넷이 없으면 저장해 둔 것을 씁니다. AI 호출은 건드리지 않습니다.
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  e.respondWith(
    fetch(e.request, { cache: "no-cache" }) // 브라우저에 남은 옛 파일을 그냥 쓰지 않고 서버에 확인합니다.
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true })
        .then((hit) => hit || caches.match("index.html"))),
  );
});

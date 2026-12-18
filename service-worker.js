// 只快取網站本身的檔案（讓 App 沒網路也能開）；資料永遠走雲端，不快取。
// 更新網站時，把 VERSION 加 1，同事把 App 完全關掉再開就會拿到新版。
const VERSION = 13;
const CACHE = 'drink-app-v' + VERSION;
const FILES = ['./', 'index.html', 'app.js', 'style.css', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'];

self.addEventListener('install', e => {
  // cache:'reload' → 一定向伺服器拿最新的，不吃瀏覽器 10 分鐘的舊快取
  e.waitUntil(
    caches.open(CACHE)
      .then(c => Promise.all(FILES.map(f => fetch(f, { cache: 'reload' }).then(r => { if (!r.ok) throw new Error(f); return c.put(f, r); }))))
      .then(() => self.skipWaiting())
  );
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;   // 雲端 API（script.google.com）不經過這裡
  e.respondWith(
    fetch(req, { cache: 'no-cache' }).then(res => {                     // 有網路：向伺服器確認是不是最新（沒變就很快），順便更新快取
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {});
      return res;
    }).catch(() => caches.match(req).then(r => r || caches.match('index.html')))   // 沒網路：用快取
  );
});

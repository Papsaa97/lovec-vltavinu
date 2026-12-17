// Service worker: aplikace se spustí i bez signálu.
// - stránka a vlastní soubory: nejdřív síť (kvůli aktualizacím), při výpadku z cache
// - knihovny z CDN (Leaflet, Tailwind, ikony, písma): z cache, na pozadí se obnoví
// - mapové dlaždice se necachují (řídí je běžná cache prohlížeče)
const CACHE = 'lovec-vltavinu-v2';
const SHELL = ['./', './index.html', './manifest.webmanifest', './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png'];
const CDN_HOSTS = ['cdn.tailwindcss.com', 'unpkg.com', 'cdnjs.cloudflare.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', e => {
    e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
    e.waitUntil(
        caches.keys()
            .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', e => {
    const req = e.request;
    if (req.method !== 'GET') return;
    const url = new URL(req.url);

    if (url.origin === self.location.origin) {
        e.respondWith(
            fetch(req)
                .then(res => { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); return res; })
                .catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('./index.html')))
        );
        return;
    }

    if (CDN_HOSTS.includes(url.hostname)) {
        e.respondWith(
            caches.open(CACHE).then(cache => cache.match(req).then(cached => {
                const network = fetch(req).then(res => { cache.put(req, res.clone()); return res; }).catch(() => cached);
                return cached || network;
            }))
        );
    }
});

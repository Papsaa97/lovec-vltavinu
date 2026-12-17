// Service worker v4: kompletní offline UI shell + podpora stažených offline mapových výřezů
const CACHE = 'lovec-vltavinu-v4';
const TILE_CACHE = 'lovec-vltavinu-tiles-v1';
const SHELL = [
    './',
    './index.html',
    './assets/styles.css',
    './manifest.webmanifest',
    './vendor/leaflet/leaflet.css',
    './vendor/leaflet/leaflet.js',
    './vendor/leaflet/images/marker-icon.png',
    './vendor/leaflet/images/marker-icon-2x.png',
    './vendor/leaflet/images/marker-shadow.png',
    './vendor/leaflet/images/layers.png',
    './vendor/leaflet/images/layers-2x.png',
    './icons/sprite.svg',
    './icons/icon.svg',
    './icons/icon-192.png',
    './icons/icon-512.png',
    './icons/apple-touch-icon.png',
    './js/data.js',
    './js/geo.js',
    './js/weather.js',
    './js/tiles.js',
    './js/storage.js',
    './js/io.js',
    './js/app.js'
];
const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];
const TILE_HOSTS = [
    'tile.openstreetmap.org',
    'server.arcgisonline.com',
    'tile.opentopomap.org',
    'a.tile.opentopomap.org',
    'b.tile.opentopomap.org',
    'c.tile.opentopomap.org'
];

self.addEventListener('install', (e) => {
    e.waitUntil(
        caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (e) => {
    e.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(
                keys
                    .filter((k) => k !== CACHE && k !== TILE_CACHE)
                    .map((k) => caches.delete(k))
            ))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (e) => {
    const req = e.request;
    if (req.method !== 'GET') return;
    const url = new URL(req.url);

    if (url.origin === self.location.origin) {
        e.respondWith(
            fetch(req)
                .then((res) => {
                    if (res && res.ok) {
                        const copy = res.clone();
                        e.waitUntil(caches.open(CACHE).then((c) => c.put(req, copy)));
                    }
                    return res;
                })
                .catch(async () => {
                    const cached = await caches.match(req, { ignoreSearch: true });
                    if (cached) return cached;
                    if (req.mode === 'navigate') {
                        return caches.match('./index.html');
                    }
                    return new Response('', { status: 504, statusText: 'Offline' });
                })
        );
        return;
    }

    if (TILE_HOSTS.includes(url.hostname)) {
        e.respondWith(
            caches.open(TILE_CACHE).then(async (tileCache) => {
                const cachedTile = await tileCache.match(req.url);
                if (cachedTile) return cachedTile;
                return fetch(req);
            })
        );
        return;
    }

    if (FONT_HOSTS.includes(url.hostname)) {
        e.respondWith(
            caches.open(CACHE).then(async (cache) => {
                const cached = await cache.match(req);
                const network = fetch(req)
                    .then((res) => {
                        if (res && (res.ok || res.type === 'opaque')) {
                            cache.put(req, res.clone());
                        }
                        return res;
                    })
                    .catch(() => {
                        if (cached) return cached;
                        if (url.hostname === 'fonts.googleapis.com') {
                            return new Response('', { status: 200, headers: { 'Content-Type': 'text/css' } });
                        }
                        return Response.error();
                    });
                if (cached) {
                    e.waitUntil(network);
                    return cached;
                }
                return network;
            })
        );
    }
});

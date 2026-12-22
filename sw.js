// @ts-check
// Service worker v10: offline shell, AOPK gzip dataset, české GIS dlaždice a bezpečný bypass API/WMS dotazů

const sw = /** @type {ServiceWorkerGlobalScope} */ (/** @type {unknown} */ (self));

const CACHE = 'lovec-vltavinu-v10';
const TILE_CACHE = 'lovec-vltavinu-tiles-v1';
const SHELL = [
    './',
    './index.html',
    './manifest.webmanifest',
    './assets/styles.css',
    './assets/data/aopk-protected.json.gz',
    './assets/fonts/inter-latin-wght-normal.woff2',
    './assets/fonts/inter-latin-ext-wght-normal.woff2',
    './assets/fonts/rajdhani-latin-500-normal.woff2',
    './assets/fonts/rajdhani-latin-ext-500-normal.woff2',
    './assets/fonts/rajdhani-latin-600-normal.woff2',
    './assets/fonts/rajdhani-latin-ext-600-normal.woff2',
    './assets/fonts/rajdhani-latin-700-normal.woff2',
    './assets/fonts/rajdhani-latin-ext-700-normal.woff2',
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
    './js/haptics.js',
    './js/state.js',
    './js/dialogs.js',
    './js/aopk.js',
    './js/cluster.js',
    './js/compass.js',
    './js/map.js',
    './js/tracker.js',
    './js/heatmap.js',
    './js/polygons.js',
    './js/sites.js',
    './js/card.js',
    './js/zip.js',
    './js/cloud.js',
    './js/vault.js',
    './js/google.js',
    './js/autobackup.js',
    './js/crosshair.js',
    './js/parking.js',
    './js/fields.js',
    './js/rows.js',
    './js/fieldsheet.js',
    './js/rowguide.js',
    './js/quickphoto.js',
    './js/places.js',
    './js/group.js',
    './js/intro.js',
    './js/lock.js',
    './js/logbook.js',
    './js/stats.js',
    './js/lightbox.js',
    './js/app.js'
];
const TILE_HOSTS = [
    'tile.openstreetmap.org',
    'server.arcgisonline.com',
    'tile.opentopomap.org',
    'a.tile.opentopomap.org',
    'b.tile.opentopomap.org',
    'c.tile.opentopomap.org',
    'ags.cuzk.gov.cz',
    'mapy.geology.cz',
    'gis.nature.cz',
    'services.cuzk.gov.cz',
    'mze.gov.cz',
    'eagri.cz'
];
const NO_STORE_WMS_HOSTS = new Set([
    'services.cuzk.gov.cz',
    'mze.gov.cz',
    'eagri.cz'
]);

/**
 * @param {URL} url
 * @returns {boolean}
 */
function isGisApiRequest(url) {
    const p = url.pathname.toLowerCase();
    if (p.includes('/identify') || p.includes('/query')) return true;
    const reqParam = url.searchParams.get('REQUEST') || url.searchParams.get('request') || '';
    return reqParam.toLowerCase() === 'getfeatureinfo';
}

/**
 * @param {URL} url
 * @param {Request} req
 * @returns {boolean}
 */
function isNoStoreWms(url, req) {
    return NO_STORE_WMS_HOSTS.has(url.hostname) || req.cache === 'no-store';
}

sw.addEventListener('install', (e) => {
    e.waitUntil(
        caches.open(CACHE).then((c) => c.addAll(SHELL))
    );
});

sw.addEventListener('activate', (e) => {
    e.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(
                keys
                    .filter((k) => k !== CACHE && k !== TILE_CACHE)
                    .map((k) => caches.delete(k))
            ))
            .then(() => sw.clients.claim())
    );
});

sw.addEventListener('message', (e) => {
    if (e.data && e.data.type === 'SKIP_WAITING') {
        e.waitUntil(sw.skipWaiting());
    }
});

sw.addEventListener('fetch', (e) => {
    const req = e.request;
    if (req.method !== 'GET') return;
    const url = new URL(req.url);

    if (url.origin === sw.location.origin) {
        const matchCachedShell = async () => {
            const appCache = await caches.open(CACHE);
            const cached = (await appCache.match(req, { ignoreSearch: true }))
                || (await caches.match(req, { ignoreSearch: true }));
            if (cached) return cached;
            if (req.mode === 'navigate') {
                return (await appCache.match('./index.html'))
                    || (await caches.match('./index.html'))
                    || null;
            }
            return null;
        };

        e.respondWith((async () => {
            if (sw.navigator && sw.navigator.onLine === false) {
                const offlineCached = await matchCachedShell();
                if (offlineCached) return offlineCached;
            }
            try {
                const res = await fetch(req);
                if (res && res.ok) {
                    const copy = res.clone();
                    e.waitUntil(caches.open(CACHE).then((c) => c.put(req, copy)));
                }
                return res;
            } catch {
                const cached = await matchCachedShell();
                return cached || new Response('', { status: 504, statusText: 'Offline' });
            }
        })());
        return;
    }

    if (TILE_HOSTS.includes(url.hostname)) {
        if (isGisApiRequest(url) || isNoStoreWms(url, req)) {
            return;
        }
        e.respondWith(
            caches.open(TILE_CACHE).then(async (tileCache) => {
                const cachedTile = await tileCache.match(req.url, { ignoreVary: true });
                if (cachedTile) return cachedTile;
                try {
                    return await fetch(req);
                } catch {
                    return Response.error();
                }
            })
        );
    }
});

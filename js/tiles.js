// Výpočet mapových dlaždic (XYZ) a stahování výřezu mapy do offline Cache Storage

export const TILE_CACHE_NAME = 'lovec-vltavinu-tiles-v1';
export const MAX_OFFLINE_TILES_PER_BATCH = 160;

export const MAP_LAYERS = {
    osm: {
        id: 'osm',
        name: 'Základní',
        urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
        maxZoom: 19,
        offlineMaxZoom: 17,
        className: 'osm-tiles',
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>'
    },
    sat: {
        id: 'sat',
        name: 'Satelitní',
        urlTemplate: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        maxZoom: 19,
        offlineMaxZoom: 17,
        className: '',
        attribution: 'Snímky &copy; Esri'
    },
    topo: {
        id: 'topo',
        name: 'Vrstevnice',
        urlTemplate: 'https://tile.opentopomap.org/{z}/{x}/{y}.png',
        maxZoom: 17,
        offlineMaxZoom: 16,
        className: 'topo-tiles',
        attribution: '&copy; <a href="https://opentopomap.org" target="_blank" rel="noopener">OpenTopoMap</a> (CC-BY-SA)'
    }
};

export function latLngToTile(lat, lng, zoom) {
    const z = Math.max(0, Math.floor(zoom));
    const n = 2 ** z;
    const clampedLat = Math.max(-85.0511, Math.min(85.0511, Number(lat)));
    const latRad = (clampedLat * Math.PI) / 180;
    let x = Math.floor(((Number(lng) + 180) / 360) * n);
    let y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
    x = ((x % n) + n) % n;
    y = Math.max(0, Math.min(n - 1, y));
    return { x, y, z };
}

export function buildTileUrl(layerId, z, x, y) {
    const layer = MAP_LAYERS[layerId] || MAP_LAYERS.osm;
    return layer.urlTemplate
        .replace('{z}', String(z))
        .replace('{x}', String(x))
        .replace('{y}', String(y));
}

export function getTilesForBounds(bounds, minZoom, maxZoom, layerId = 'osm') {
    const layer = MAP_LAYERS[layerId] || MAP_LAYERS.osm;
    const zStart = Math.max(5, Math.min(layer.offlineMaxZoom, Math.floor(minZoom)));
    const zEnd = Math.max(zStart, Math.min(layer.offlineMaxZoom, Math.floor(maxZoom)));

    const urls = [];
    for (let z = zStart; z <= zEnd; z++) {
        const nw = latLngToTile(bounds.north, bounds.west, z);
        const se = latLngToTile(bounds.south, bounds.east, z);
        const minX = Math.min(nw.x, se.x);
        const maxX = Math.max(nw.x, se.x);
        const minY = Math.min(nw.y, se.y);
        const maxY = Math.max(nw.y, se.y);

        for (let x = minX; x <= maxX; x++) {
            for (let y = minY; y <= maxY; y++) {
                urls.push(buildTileUrl(layerId, z, x, y));
                if (urls.length > MAX_OFFLINE_TILES_PER_BATCH) {
                    return { urls: urls.slice(0, MAX_OFFLINE_TILES_PER_BATCH), capped: true, zStart, zEnd };
                }
            }
        }
    }
    return { urls, capped: false, zStart, zEnd };
}

export async function getCachedTileCount() {
    if (typeof caches === 'undefined') return 0;
    try {
        const cache = await caches.open(TILE_CACHE_NAME);
        const keys = await cache.keys();
        return keys.length;
    } catch {
        return 0;
    }
}

export async function clearCachedTiles() {
    if (typeof caches === 'undefined') return false;
    try {
        return await caches.delete(TILE_CACHE_NAME);
    } catch {
        return false;
    }
}

export async function downloadTilesToCache(urls, onProgress = null) {
    if (typeof caches === 'undefined' || !Array.isArray(urls) || !urls.length) {
        return { saved: 0, failed: 0 };
    }
    const cache = await caches.open(TILE_CACHE_NAME);
    let saved = 0;
    let failed = 0;
    const total = urls.length;

    // Stahovat šetrně po malých dávkách (4 souběžně)
    const concurrency = 4;
    let index = 0;

    async function worker() {
        while (index < total) {
            const i = index++;
            const url = urls[i];
            try {
                const existing = await cache.match(url);
                if (existing) {
                    saved++;
                } else {
                    const req = new Request(url, { mode: 'cors', credentials: 'omit' });
                    const res = await fetch(req).catch(() => fetch(new Request(url, { mode: 'no-cors' })));
                    if (res && (res.ok || res.type === 'opaque')) {
                        await cache.put(url, res);
                        saved++;
                    } else {
                        failed++;
                    }
                }
            } catch {
                failed++;
            }
            onProgress?.({ done: saved + failed, saved, failed, total });
        }
    }

    await Promise.all(Array.from({ length: Math.min(concurrency, total) }, () => worker()));
    return { saved, failed };
}

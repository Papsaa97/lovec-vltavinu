// @ts-check
// České GIS mapové vrstvy (ČÚZK, ČGS, AOPK, LPIS), BBOX projekce EPSG:3857 a offline stahování dlaždic (Tier 0)

import { TILE_CACHE_NAME } from './data.js';

export { TILE_CACHE_NAME };
export const MAX_OFFLINE_TILES_PER_BATCH = 400;
const MERCATOR_HALF_CIRCUMFERENCE = 20037508.342789244;

const AOPK_DYNAMIC_LAYERS = JSON.stringify([
    {
        id: 0,
        source: { type: 'mapLayer', mapLayerId: 0 },
        drawingInfo: {
            renderer: {
                type: 'simple',
                symbol: {
                    type: 'esriSFS',
                    style: 'esriSFSSolid',
                    color: [220, 38, 38, 75],
                    outline: { type: 'esriSLS', style: 'esriSLSSolid', color: [185, 28, 28, 220], width: 1.5 }
                }
            }
        }
    },
    {
        id: 1,
        source: { type: 'mapLayer', mapLayerId: 1 },
        drawingInfo: {
            renderer: {
                type: 'simple',
                symbol: {
                    type: 'esriSFS',
                    style: 'esriSFSSolid',
                    color: [239, 68, 68, 40],
                    outline: { type: 'esriSLS', style: 'esriSLSDash', color: [220, 38, 38, 170], width: 1 }
                }
            }
        }
    },
    {
        id: 3,
        source: { type: 'mapLayer', mapLayerId: 3 },
        drawingInfo: {
            renderer: {
                type: 'simple',
                symbol: {
                    type: 'esriSFS',
                    style: 'esriSFSSolid',
                    color: [220, 38, 38, 30],
                    outline: { type: 'esriSLS', style: 'esriSLSSolid', color: [185, 28, 28, 180], width: 1.5 }
                }
            }
        }
    }
]);

/** @type {Record<string, MapLayerConfig>} */
export const MAP_LAYERS = {
    osm: {
        id: 'osm',
        kind: 'base',
        name: 'Základní (OSM)',
        badge: 'OSM',
        urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
        minZoom: 0,
        maxZoom: 19,
        offlineMaxZoom: 17,
        cors: true,
        offlineSupported: true,
        protocol: 'xyz',
        className: 'osm-tiles',
        avgTileKB: 18,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>'
    },
    ortofoto: {
        id: 'ortofoto',
        kind: 'base',
        name: 'Ortofoto ČR (ČÚZK)',
        badge: 'ORTO',
        urlTemplate: 'https://ags.cuzk.gov.cz/arcgis1/rest/services/ORTOFOTO_WM/MapServer/tile/{z}/{y}/{x}',
        minZoom: 6,
        maxZoom: 20,
        offlineMinZoom: 6,
        offlineMaxZoom: 18,
        cors: true,
        offlineSupported: true,
        protocol: 'xyz',
        className: '',
        avgTileKB: 28,
        attribution: 'Ortofoto &copy; <a href="https://ags.cuzk.gov.cz/opendata/" target="_blank" rel="noopener">ČÚZK</a> (CC BY 4.0)'
    },
    dmr5g: {
        id: 'dmr5g',
        kind: 'base',
        name: 'LiDAR DMR 5G (ČÚZK)',
        badge: 'DMR',
        urlTemplate: 'https://ags.cuzk.gov.cz/arcgis2/rest/services/dmr5g/ImageServer/exportImage',
        minZoom: 8,
        maxZoom: 19,
        offlineMinZoom: 8,
        offlineMaxZoom: 18,
        cors: true,
        offlineSupported: true,
        protocol: 'esri-export',
        exportParams: {
            bboxSR: '3857',
            imageSR: '3857',
            size: '256,256',
            format: 'png',
            renderingRule: '{"rasterFunction":"GrayscaleHillshade"}',
            f: 'image'
        },
        className: '',
        avgTileKB: 25,
        attribution: 'DMR 5G &copy; <a href="https://ags.cuzk.gov.cz/opendata/" target="_blank" rel="noopener">ČÚZK</a> (CC BY 4.0)'
    },
    sat: {
        id: 'sat',
        kind: 'base',
        name: 'Satelitní (Esri)',
        badge: 'SAT',
        urlTemplate: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        minZoom: 0,
        maxZoom: 19,
        offlineMaxZoom: 17,
        cors: true,
        offlineSupported: true,
        protocol: 'xyz',
        className: '',
        avgTileKB: 28,
        attribution: 'Snímky &copy; Esri'
    },
    topo: {
        id: 'topo',
        kind: 'base',
        name: 'Vrstevnice (TOPO)',
        badge: 'TOPO',
        urlTemplate: 'https://tile.opentopomap.org/{z}/{x}/{y}.png',
        minZoom: 0,
        maxZoom: 17,
        offlineMaxZoom: 16,
        cors: false,
        offlineSupported: true,
        protocol: 'xyz',
        className: 'topo-tiles',
        avgTileKB: 32,
        attribution: '&copy; <a href="https://opentopomap.org" target="_blank" rel="noopener">OpenTopoMap</a> (CC-BY-SA)'
    },
    ztm: {
        id: 'ztm',
        kind: 'base',
        name: 'Státní mapa ČR (ZTM)',
        badge: 'ZTM',
        urlTemplate: 'https://ags.cuzk.gov.cz/arcgis1/rest/services/ZTM_WM/MapServer/tile/{z}/{y}/{x}',
        minZoom: 6,
        maxZoom: 19,
        offlineMinZoom: 6,
        offlineMaxZoom: 18,
        cors: true,
        offlineSupported: true,
        protocol: 'xyz',
        className: '',
        avgTileKB: 27,
        attribution: 'ZTM &copy; <a href="https://ags.cuzk.gov.cz/opendata/" target="_blank" rel="noopener">ČÚZK</a> (CC BY 4.0)'
    }
};

/** @type {Record<string, MapOverlay>} */
export const MAP_OVERLAYS = {
    geology: {
        id: 'geology',
        kind: 'overlay',
        name: 'Geologie 1:50 000 (ČGS)',
        urlTemplate: 'https://mapy.geology.cz/arcgis/rest/services/Geologie/GEOCR50_mobil/MapServer/export',
        minZoom: 6,
        maxZoom: 20,
        offlineMinZoom: 6,
        offlineMaxZoom: 16,
        cors: true,
        offlineSupported: true,
        defaultOpacity: 0.65,
        protocol: 'esri-export',
        exportParams: {
            bboxSR: '3857',
            imageSR: '3857',
            size: '256,256',
            format: 'png32',
            transparent: 'true',
            layers: 'show:0,1,2',
            f: 'image'
        },
        className: '',
        avgTileKB: 24,
        attribution: 'Geologie 1:50 000 &copy; <a href="https://www.geology.cz/" target="_blank" rel="noopener">ČGS</a>'
    },
    protected: {
        id: 'protected',
        kind: 'overlay',
        name: 'Chráněná území (AOPK)',
        urlTemplate: 'https://gis.nature.cz/arcgis/rest/services/UzemniOchrana/ChranUzemi/MapServer/export',
        minZoom: 6,
        maxZoom: 20,
        offlineMinZoom: 6,
        offlineMaxZoom: 16,
        cors: true,
        offlineSupported: true,
        defaultOpacity: 0.7,
        protocol: 'esri-export',
        exportParams: {
            bboxSR: '3857',
            imageSR: '3857',
            size: '256,256',
            format: 'png32',
            transparent: 'true',
            layers: 'show:0,1,3',
            f: 'image',
            dynamicLayers: AOPK_DYNAMIC_LAYERS
        },
        className: '',
        avgTileKB: 12,
        attribution: 'Chráněná území &copy; <a href="https://nature.cz/" target="_blank" rel="noopener">AOPK ČR</a>'
    },
    katastr: {
        id: 'katastr',
        kind: 'overlay',
        name: 'Katastrální mapa (ČÚZK)',
        urlTemplate: 'https://services.cuzk.gov.cz/wms/local-km-wms.asp',
        minZoom: 16,
        maxZoom: 21,
        offlineMaxZoom: 16,
        cors: true,
        offlineSupported: false,
        defaultOpacity: 0.8,
        protocol: 'wms',
        wmsLayers: 'hranice_parcel,parcelni_cisla,char_vl',
        format: 'image/png',
        transparent: true,
        wmsVersion: '1.3.0',
        styles: '',
        zoomHint: 'Viditelné od z16 · pouze online',
        className: '',
        avgTileKB: 10,
        attribution: 'Katastr &copy; <a href="https://www.cuzk.cz/" target="_blank" rel="noopener">ČÚZK</a>'
    },
    lpis: {
        id: 'lpis',
        kind: 'overlay',
        name: 'LPIS půdní bloky (MZe)',
        urlTemplate: 'https://mze.gov.cz/public/app/wms/public_DPB_PB_OPV.fcgi',
        minZoom: 15,
        maxZoom: 20,
        offlineMaxZoom: 15,
        cors: true,
        offlineSupported: false,
        defaultOpacity: 0.7,
        protocol: 'wms',
        wmsLayers: 'DPB_UCINNE,DPB_KUL',
        format: 'image/png',
        transparent: true,
        wmsVersion: '1.3.0',
        styles: '',
        zoomHint: 'Viditelné od z15 · pouze online',
        className: '',
        avgTileKB: 16,
        attribution: 'LPIS &copy; <a href="https://mze.gov.cz/" target="_blank" rel="noopener">MZe ČR</a>'
    }
};

/**
 * @param {string} layerId
 * @returns {MapLayerConfig}
 */
export function resolveLayerConfig(layerId) {
    if (Object.hasOwn(MAP_LAYERS, layerId)) return MAP_LAYERS[layerId];
    if (Object.hasOwn(MAP_OVERLAYS, layerId)) return MAP_OVERLAYS[layerId];
    return MAP_LAYERS.osm;
}

/**
 * @param {number} z
 * @param {number} x
 * @param {number} y
 * @returns {{ xmin: number, ymin: number, xmax: number, ymax: number }}
 */
export function tileToMercatorBbox(z, x, y) {
    const zoom = Math.max(0, Math.floor(z));
    const n = 2 ** zoom;
    const tileSpan = (2 * MERCATOR_HALF_CIRCUMFERENCE) / n;
    const xmin = -MERCATOR_HALF_CIRCUMFERENCE + Number(x) * tileSpan;
    const xmax = xmin + tileSpan;
    const ymax = MERCATOR_HALF_CIRCUMFERENCE - Number(y) * tileSpan;
    const ymin = ymax - tileSpan;
    return { xmin, ymin, xmax, ymax };
}

/**
 * @param {number} lat
 * @param {number} lng
 * @param {number} zoom
 * @returns {{ x: number, y: number, z: number }}
 */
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

/**
 * @param {string} layerId
 * @param {number} z
 * @param {number} x
 * @param {number} y
 * @returns {string}
 */
export function buildTileUrl(layerId, z, x, y) {
    const layer = resolveLayerConfig(layerId);
    if (layer.protocol === 'esri-export') {
        const { xmin, ymin, xmax, ymax } = tileToMercatorBbox(z, x, y);
        const params = new URLSearchParams({
            bbox: `${xmin.toFixed(4)},${ymin.toFixed(4)},${xmax.toFixed(4)},${ymax.toFixed(4)}`
        });
        if (layer.exportParams) {
            for (const [k, v] of Object.entries(layer.exportParams)) {
                params.set(k, v);
            }
        }
        return `${layer.urlTemplate}?${params.toString()}`;
    }
    return layer.urlTemplate
        .replace('{z}', String(z))
        .replace('{x}', String(x))
        .replace('{y}', String(y));
}

/** @type {LeafletTileLayerConstructor | null} */
let cachedBboxTileLayerClass = null;

/**
 * @returns {LeafletTileLayerConstructor}
 */
export function getBboxTileLayerClass() {
    if (cachedBboxTileLayerClass) return cachedBboxTileLayerClass;
    if (typeof L === 'undefined') {
        throw new Error('Leaflet (L) is not available');
    }
    const BboxTileLayerImpl = L.TileLayer.extend({
        /**
         * @param {L.Coords} coords
         * @returns {string}
         */
        getTileUrl(coords) {
            const tileLayer = /** @type {L.TileLayer & { _url?: string }} */ (/** @type {unknown} */ (this));
            const layerId = String(tileLayer._url || 'dmr5g');
            // Ověření hranic přes rozšířený typ _tileCoordsToBounds pro typovou bezpečnost Leafletu
            void tileLayer._tileCoordsToBounds(coords);
            return buildTileUrl(layerId, coords.z, coords.x, coords.y);
        }
    });
    cachedBboxTileLayerClass = /** @type {LeafletTileLayerConstructor} */ (/** @type {unknown} */ (BboxTileLayerImpl));
    return cachedBboxTileLayerClass;
}

/**
 * @param {MapLayerConfig} layerDef
 * @param {number} [opacity]
 * @returns {L.TileLayer}
 */
export function createTileLayerInstance(layerDef, opacity = 1) {
    /** @type {L.TileLayerOptions} */
    const baseOpts = {
        minZoom: layerDef.minZoom ?? 0,
        maxZoom: layerDef.maxZoom ?? 19,
        className: layerDef.className || '',
        attribution: layerDef.attribution || '',
        opacity
    };

    if (layerDef.protocol === 'esri-export') {
        const BboxCtor = getBboxTileLayerClass();
        return new BboxCtor(layerDef.id, baseOpts);
    }

    if (layerDef.protocol === 'wms') {
        /** @type {L.WMSOptions} */
        const wmsOpts = {
            ...baseOpts,
            layers: layerDef.wmsLayers || '',
            format: layerDef.format || 'image/png',
            transparent: layerDef.transparent !== false,
            version: layerDef.wmsVersion || layerDef.version || '1.3.0',
            styles: layerDef.styles ?? ''
        };
        return L.tileLayer.wms(layerDef.urlTemplate, wmsOpts);
    }

    return L.tileLayer(layerDef.urlTemplate, baseOpts);
}

/**
 * @param {number} tileCount
 * @param {string | string[]} [layerIds]
 * @returns {number}
 */
export function estimateTilesBytes(tileCount, layerIds = ['osm']) {
    const count = Math.max(0, Number(tileCount) || 0);
    if (!count) return 0;
    const ids = Array.isArray(layerIds) ? layerIds : [layerIds];
    const validIds = ids.length ? ids : ['osm'];
    let sumKB = 0;
    for (const id of validIds) {
        const cfg = resolveLayerConfig(id);
        sumKB += cfg.avgTileKB ?? cfg.estimatedTileKB ?? 24;
    }
    const avgKB = sumKB / validIds.length;
    return Math.round(count * avgKB * 1024);
}

/**
 * @param {{ north: number, south: number, east: number, west: number }} bounds
 * @param {number} minZoom
 * @param {number} maxZoom
 * @param {string} [layerId]
 * @param {number} [maxTiles]
 * @returns {TilesBoundsPlan}
 */
export function getTilesForBounds(bounds, minZoom, maxZoom, layerId = 'osm', maxTiles = MAX_OFFLINE_TILES_PER_BATCH) {
    const layer = resolveLayerConfig(layerId);
    if (layer.offlineSupported === false) {
        return { urls: [], items: [], capped: false, zStart: 0, zEnd: 0 };
    }

    const minAllowed = Math.max(5, layer.offlineMinZoom ?? layer.minZoom ?? 0);
    const maxAllowed = Math.max(minAllowed, layer.offlineMaxZoom ?? layer.maxZoom ?? 17);
    const zStart = Math.max(minAllowed, Math.min(maxAllowed, Math.floor(minZoom)));
    const zEnd = Math.max(zStart, Math.min(maxAllowed, Math.floor(maxZoom)));
    const useCors = layer.cors !== false;

    /** @type {string[]} */
    const urls = [];
    /** @type {TileDownloadItem[]} */
    const items = [];

    for (let z = zStart; z <= zEnd; z++) {
        const nw = latLngToTile(bounds.north, bounds.west, z);
        const se = latLngToTile(bounds.south, bounds.east, z);
        const minX = Math.min(nw.x, se.x);
        const maxX = Math.max(nw.x, se.x);
        const minY = Math.min(nw.y, se.y);
        const maxY = Math.max(nw.y, se.y);

        for (let x = minX; x <= maxX; x++) {
            for (let y = minY; y <= maxY; y++) {
                const url = buildTileUrl(layer.id, z, x, y);
                urls.push(url);
                items.push({ url, cors: useCors });
                if (urls.length > maxTiles) {
                    return {
                        urls: urls.slice(0, maxTiles),
                        items: items.slice(0, maxTiles),
                        capped: true,
                        zStart,
                        zEnd
                    };
                }
            }
        }
    }
    return { urls, items, capped: false, zStart, zEnd };
}

/**
 * @returns {Promise<number>}
 */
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

/**
 * @returns {Promise<boolean>}
 */
export async function clearCachedTiles() {
    if (typeof caches === 'undefined') return false;
    try {
        return await caches.delete(TILE_CACHE_NAME);
    } catch {
        return false;
    }
}

/**
 * @param {string} url
 * @returns {boolean}
 */
function inferCorsModeForUrl(url) {
    if (url.includes('opentopomap.org')) return false;
    return true;
}

/**
 * @param {Array<string | TileDownloadItem>} items
 * @param {((progress: TileDownloadProgress) => void) | null} [onProgress]
 * @returns {Promise<{ saved: number, failed: number, total: number, savedUrls: string[] }>}
 */
export async function downloadTilesToCache(items, onProgress = null) {
    if (typeof caches === 'undefined' || !Array.isArray(items) || !items.length) {
        return { saved: 0, failed: 0, total: 0, savedUrls: [] };
    }
    const cache = await caches.open(TILE_CACHE_NAME);
    let saved = 0;
    let failed = 0;
    const total = items.length;
    /** @type {string[]} */
    const savedUrls = [];

    const concurrency = 4;
    let index = 0;

    async function worker() {
        while (index < total) {
            const i = index++;
            const entry = items[i];
            const url = typeof entry === 'string' ? entry : entry.url;
            const useCors = typeof entry === 'string'
                ? inferCorsModeForUrl(url)
                : entry.cors !== false;

            try {
                const existing = await cache.match(url, { ignoreVary: true });
                if (existing) {
                    saved++;
                    savedUrls.push(url);
                } else if (!useCors) {
                    const res = await fetch(new Request(url, { mode: 'no-cors' }));
                    if (res && (res.ok || res.type === 'opaque')) {
                        await cache.put(url, res);
                        saved++;
                        savedUrls.push(url);
                    } else {
                        failed++;
                    }
                } else {
                    const res = await fetch(new Request(url, { mode: 'cors', credentials: 'omit' }));
                    if (res && res.ok) {
                        await cache.put(url, res);
                        saved++;
                        savedUrls.push(url);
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
    return { saved, failed, total, savedUrls };
}

// @ts-check
// Čistý prostorový mřížkový algoritmus shlukování bodů pro mapu (Tier 2)

import { isValidCoord } from './geo.js';

/**
 * Převod zeměpisných souřadnic na globální Web Mercator pixely pro daný zoom.
 * @param {number} lat
 * @param {number} lng
 * @param {number} zoom
 * @returns {{ x: number, y: number }}
 */
export function latLngToWorldPixel(lat, lng, zoom) {
    const z = Math.max(0, Number(zoom) || 0);
    const worldSize = 256 * (2 ** z);
    const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, Number(lat)));
    const sinLat = Math.sin((clampedLat * Math.PI) / 180);
    const x = ((Number(lng) + 180) / 360) * worldSize;
    const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * worldSize;
    return { x, y };
}

/**
 * @template {{ lat: number, lng: number, type?: SiteType }} T
 * @param {T[]} items
 * @returns {SiteType}
 */
function pickDominantType(items) {
    /** @type {Record<string, number>} */
    const counts = {};
    /** @type {SiteType} */
    let best = 'safe';
    let bestCount = -1;
    for (const item of items) {
        const t = item.type || 'safe';
        counts[t] = (counts[t] || 0) + 1;
        if (counts[t] > bestCount) {
            bestCount = counts[t];
            best = t;
        }
    }
    return best;
}

/**
 * Vypočítá shluky pro zadaný zoom. Při `zoom <= clusterMaxZoom` (výchozí 12) slučuje
 * blízké body v mřížce `cellSizePx × cellSizePx`; při `zoom >= 13` vrací jednotlivé body
 * (a blízké překrývající se body při `zoom >= 15` jemně rozprostře do kruhu).
 * @template {{ lat: number, lng: number, type?: SiteType }} T
 * @param {T[]} items
 * @param {number} zoom
 * @param {{ cellSizePx?: number, clusterMaxZoom?: number, spiderfyAtZoom?: number }} [options]
 * @returns {ClusterNode<T>[]}
 */
export function computeClusters(items, zoom, options = {}) {
    if (!Array.isArray(items) || !items.length) return [];
    const z = Number.isFinite(Number(zoom)) ? Number(zoom) : 9;
    const cellSizePx = Math.max(16, Number(options.cellSizePx) || 48);
    const clusterMaxZoom = Number.isFinite(Number(options.clusterMaxZoom)) ? Number(options.clusterMaxZoom) : 12;
    const spiderfyAtZoom = Number.isFinite(Number(options.spiderfyAtZoom)) ? Number(options.spiderfyAtZoom) : 15;

    const valid = items.filter((it) => it && isValidCoord(it.lat, it.lng));
    if (!valid.length) return [];

    if (z > clusterMaxZoom) {
        if (z < spiderfyAtZoom) {
            return valid.map((item) => ({
                type: 'single',
                lat: Number(item.lat),
                lng: Number(item.lng),
                item
            }));
        }

        // Rozpoznat téměř totožné body (do 4 px) a jemně je rozprostřít pro snazší kliknutí
        /** @type {Map<string, T[]>} */
        const overlapBuckets = new Map();
        for (const item of valid) {
            const px = latLngToWorldPixel(item.lat, item.lng, z);
            const key = `${Math.round(px.x / 4)}:${Math.round(px.y / 4)}`;
            let list = overlapBuckets.get(key);
            if (!list) {
                list = [];
                overlapBuckets.set(key, list);
            }
            list.push(item);
        }

        /** @type {ClusterNode<T>[]} */
        const expanded = [];
        for (const group of overlapBuckets.values()) {
            if (group.length === 1) {
                const it = group[0];
                expanded.push({ type: 'single', lat: Number(it.lat), lng: Number(it.lng), item: it });
                continue;
            }
            const radiusDeg = 0.00018 * Math.min(2.2, 1 + group.length * 0.12);
            const step = (2 * Math.PI) / group.length;
            group.forEach((it, idx) => {
                const angle = idx * step;
                const cosLat = Math.max(0.2, Math.cos((Number(it.lat) * Math.PI) / 180));
                expanded.push({
                    type: 'single',
                    lat: Number(it.lat) + Math.sin(angle) * radiusDeg,
                    lng: Number(it.lng) + (Math.cos(angle) * radiusDeg) / cosLat,
                    item: it
                });
            });
        }
        return expanded;
    }

    /** @type {Map<string, T[]>} */
    const cells = new Map();
    for (const item of valid) {
        const px = latLngToWorldPixel(item.lat, item.lng, z);
        const key = `${Math.floor(px.x / cellSizePx)}:${Math.floor(px.y / cellSizePx)}`;
        let bucket = cells.get(key);
        if (!bucket) {
            bucket = [];
            cells.set(key, bucket);
        }
        bucket.push(item);
    }

    /** @type {ClusterNode<T>[]} */
    const nodes = [];
    for (const bucket of cells.values()) {
        if (bucket.length === 1) {
            const it = bucket[0];
            nodes.push({
                type: 'single',
                lat: Number(it.lat),
                lng: Number(it.lng),
                item: it
            });
            continue;
        }

        let sumLat = 0;
        let sumLng = 0;
        let north = -90;
        let south = 90;
        let east = -180;
        let west = 180;

        for (const it of bucket) {
            const la = Number(it.lat);
            const ln = Number(it.lng);
            sumLat += la;
            sumLng += ln;
            if (la > north) north = la;
            if (la < south) south = la;
            if (ln > east) east = ln;
            if (ln < west) west = ln;
        }

        nodes.push({
            type: 'cluster',
            count: bucket.length,
            lat: sumLat / bucket.length,
            lng: sumLng / bucket.length,
            bounds: { north, south, east, west },
            dominantType: pickDominantType(bucket),
            items: bucket
        });
    }

    return nodes;
}

/**
 * @param {number} count
 * @returns {'sm' | 'md' | 'lg'}
 */
export function getClusterSizeClass(count) {
    if (count >= 50) return 'lg';
    if (count >= 10) return 'md';
    return 'sm';
}

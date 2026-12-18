// @ts-check
// Geografické výpočty: vzdálenost, azimut, nejbližší lokalita, délka trasy a formátování

const EARTH_RADIUS_M = 6371000;
const CARDINALS = ['S', 'SV', 'V', 'JV', 'J', 'JZ', 'Z', 'SZ'];

/**
 * @param {unknown} value
 * @returns {number}
 */
function parseCoordNumber(value) {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : NaN;
    }
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (trimmed === '') return NaN;
        const num = Number(trimmed);
        return Number.isFinite(num) ? num : NaN;
    }
    return NaN;
}

/**
 * @param {unknown} lat
 * @param {unknown} lng
 * @returns {boolean}
 */
export function isValidCoord(lat, lng) {
    const la = parseCoordNumber(lat);
    const ln = parseCoordNumber(lng);
    return Number.isFinite(la) && Number.isFinite(ln) && la >= -90 && la <= 90 && ln >= -180 && ln <= 180;
}

/**
 * @param {number} lat1
 * @param {number} lng1
 * @param {number} lat2
 * @param {number} lng2
 * @returns {number}
 */
export function haversineDistance(lat1, lng1, lat2, lng2) {
    /** @param {number} deg */
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * @param {number} lat1
 * @param {number} lng1
 * @param {number} lat2
 * @param {number} lng2
 * @returns {number}
 */
export function calculateBearing(lat1, lng1, lat2, lng2) {
    if (!isValidCoord(lat1, lng1) || !isValidCoord(lat2, lng2)) return 0;
    /** @param {number} deg */
    const toRad = (deg) => (deg * Math.PI) / 180;
    /** @param {number} rad */
    const toDeg = (rad) => (rad * 180) / Math.PI;
    const phi1 = toRad(Number(lat1));
    const phi2 = toRad(Number(lat2));
    const dLambda = toRad(Number(lng2) - Number(lng1));
    const y = Math.sin(dLambda) * Math.cos(phi2);
    const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
    return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/**
 * @param {number} deg
 * @returns {string}
 */
export function bearingToCardinal(deg) {
    if (!Number.isFinite(deg)) return 'S';
    const normalized = ((deg % 360) + 360) % 360;
    const idx = Math.round(normalized / 45) % 8;
    return CARDINALS[idx];
}

/**
 * @param {number} lat
 * @param {number} lng
 * @param {Site[]} sites
 * @param {number} [maxDistM]
 * @returns {NearestSiteResult | null}
 */
export function findNearestSite(lat, lng, sites, maxDistM = Infinity) {
    if (!isValidCoord(lat, lng) || !Array.isArray(sites) || !sites.length) return null;
    /** @type {Site | null} */
    let bestSite = null;
    let bestIndex = -1;
    let bestDist = Infinity;

    for (let i = 0; i < sites.length; i++) {
        const s = sites[i];
        if (!s || !isValidCoord(s.lat, s.lng)) continue;
        const d = haversineDistance(Number(lat), Number(lng), Number(s.lat), Number(s.lng));
        if (d < bestDist) {
            bestDist = d;
            bestSite = s;
            bestIndex = i;
        }
    }

    if (!bestSite || bestDist > maxDistM) return null;
    const bearing = calculateBearing(Number(lat), Number(lng), Number(bestSite.lat), Number(bestSite.lng));
    return {
        site: bestSite,
        index: bestIndex,
        distance: bestDist,
        bearing,
        cardinal: bearingToCardinal(bearing)
    };
}

/**
 * @param {TrackPoint[]} points
 * @returns {number}
 */
export function computeTrackDistance(points) {
    if (!Array.isArray(points) || points.length < 2) return 0;
    let total = 0;
    for (let i = 1; i < points.length; i++) {
        const prev = points[i - 1];
        const curr = points[i];
        const pLat = Array.isArray(prev) ? prev[0] : prev?.lat;
        const pLng = Array.isArray(prev) ? prev[1] : prev?.lng;
        const cLat = Array.isArray(curr) ? curr[0] : curr?.lat;
        const cLng = Array.isArray(curr) ? curr[1] : curr?.lng;
        if (isValidCoord(pLat, pLng) && isValidCoord(cLat, cLng)) {
            total += haversineDistance(Number(pLat), Number(pLng), Number(cLat), Number(cLng));
        }
    }
    return total;
}

/**
 * @param {number} px
 * @param {number} py
 * @param {number[][]} ring
 * @returns {boolean}
 */
export function pointInRing(px, py, ring) {
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Array.isArray(ring) || ring.length < 3) {
        return false;
    }
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const pi = ring[i];
        const pj = ring[j];
        if (!Array.isArray(pi) || !Array.isArray(pj) || pi.length < 2 || pj.length < 2) continue;
        const xi = Number(pi[0]);
        const yi = Number(pi[1]);
        const xj = Number(pj[0]);
        const yj = Number(pj[1]);
        if (!Number.isFinite(xi) || !Number.isFinite(yi) || !Number.isFinite(xj) || !Number.isFinite(yj)) continue;

        const dy = yj - yi;
        const intersects = ((yi > py) !== (yj > py)) &&
            (px < ((xj - xi) * (py - yi)) / (dy === 0 ? 1e-18 : dy) + xi);
        if (intersects) inside = !inside;
    }
    return inside;
}

/**
 * @param {number} lat
 * @param {number} lng
 * @param {GeoJsonPolygonGeometry | number[][][] | number[][][][]} geometry
 * @param {boolean} [isGeoJsonLngLat]
 * @returns {boolean}
 */
export function pointInPolygon(lat, lng, geometry, isGeoJsonLngLat = true) {
    if (!isValidCoord(lat, lng) || !geometry) return false;
    const px = isGeoJsonLngLat ? Number(lng) : Number(lat);
    const py = isGeoJsonLngLat ? Number(lat) : Number(lng);

    /** @param {number[][][]} rings */
    const inSinglePoly = (rings) => {
        if (!Array.isArray(rings) || !rings.length) return false;
        if (!pointInRing(px, py, rings[0])) return false;
        for (let h = 1; h < rings.length; h++) {
            if (pointInRing(px, py, rings[h])) return false;
        }
        return true;
    };

    if (Array.isArray(geometry)) {
        if (!geometry.length) return false;
        const first = geometry[0];
        if (Array.isArray(first) && Array.isArray(first[0]) && typeof first[0][0] === 'number') {
            return inSinglePoly(/** @type {number[][][]} */ (geometry));
        }
        for (const poly of /** @type {number[][][][]} */ (geometry)) {
            if (inSinglePoly(poly)) return true;
        }
        return false;
    }

    if (geometry.type === 'Polygon' && Array.isArray(geometry.coordinates)) {
        return inSinglePoly(geometry.coordinates);
    }
    if (geometry.type === 'MultiPolygon' && Array.isArray(geometry.coordinates)) {
        for (const poly of geometry.coordinates) {
            if (inSinglePoly(poly)) return true;
        }
        return false;
    }
    return false;
}

/**
 * @param {number} lat
 * @param {number} lng
 * @param {number} [digits]
 * @returns {string}
 */
export function fmtCoord(lat, lng, digits = 5) {
    if (!isValidCoord(lat, lng)) return '-';
    return `${Number(lat).toFixed(digits)}, ${Number(lng).toFixed(digits)}`;
}

/**
 * @param {number} m
 * @param {boolean} [compact]
 * @returns {string}
 */
export function fmtDist(m, compact = false) {
    if (!Number.isFinite(m) || m < 0) return '-';
    const sep = compact ? '' : ' ';
    return m >= 1000
        ? (m / 1000).toFixed(compact ? 1 : 2) + sep + 'km'
        : Math.round(m) + sep + 'm';
}

/**
 * @param {number} sec
 * @returns {string}
 */
export function fmtDuration(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    /** @param {number} n */
    const pad = (n) => String(n).padStart(2, '0');
    return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

/**
 * @param {number} lat
 * @param {number} lng
 * @returns {string}
 */
export function buildMapyCzUrl(lat, lng) {
    const la = Number(lat).toFixed(6);
    const ln = Number(lng).toFixed(6);
    return `https://mapy.cz/zakladni?x=${ln}&y=${la}&z=16&source=coor&id=${ln}%2C${la}`;
}

/**
 * @param {number} lat
 * @param {number} lng
 * @returns {string}
 */
export function buildNavigationUrl(lat, lng) {
    const la = Number(lat).toFixed(6);
    const ln = Number(lng).toFixed(6);
    return `https://www.google.com/maps/dir/?api=1&destination=${la},${ln}`;
}

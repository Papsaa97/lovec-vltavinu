// Geografické výpočty: vzdálenost, azimut, nejbližší lokalita, délka trasy a formátování

const EARTH_RADIUS_M = 6371000;
const CARDINALS = ['S', 'SV', 'V', 'JV', 'J', 'JZ', 'Z', 'SZ'];

export function isValidCoord(lat, lng) {
    if (lat === null || lng === null || lat === '' || lng === '' || typeof lat === 'boolean' || typeof lng === 'boolean') {
        return false;
    }
    const la = Number(lat);
    const ln = Number(lng);
    return Number.isFinite(la) && Number.isFinite(ln) && la >= -90 && la <= 90 && ln >= -180 && ln <= 180;
}

export function haversineDistance(lat1, lng1, lat2, lng2) {
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function calculateBearing(lat1, lng1, lat2, lng2) {
    if (!isValidCoord(lat1, lng1) || !isValidCoord(lat2, lng2)) return 0;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const toDeg = (rad) => (rad * 180) / Math.PI;
    const phi1 = toRad(Number(lat1));
    const phi2 = toRad(Number(lat2));
    const dLambda = toRad(Number(lng2) - Number(lng1));
    const y = Math.sin(dLambda) * Math.cos(phi2);
    const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
    return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

export function bearingToCardinal(deg) {
    if (!Number.isFinite(deg)) return 'S';
    const normalized = ((deg % 360) + 360) % 360;
    const idx = Math.round(normalized / 45) % 8;
    return CARDINALS[idx];
}

export function findNearestSite(lat, lng, sites, maxDistM = Infinity) {
    if (!isValidCoord(lat, lng) || !Array.isArray(sites) || !sites.length) return null;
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

export function fmtCoord(lat, lng, digits = 5) {
    if (!isValidCoord(lat, lng)) return '-';
    return `${Number(lat).toFixed(digits)}, ${Number(lng).toFixed(digits)}`;
}

export function fmtDist(m, compact = false) {
    if (!Number.isFinite(m) || m < 0) return '-';
    const sep = compact ? '' : ' ';
    return m >= 1000
        ? (m / 1000).toFixed(compact ? 1 : 2) + sep + 'km'
        : Math.round(m) + sep + 'm';
}

export function fmtDuration(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

export function buildMapyCzUrl(lat, lng) {
    const la = Number(lat).toFixed(6);
    const ln = Number(lng).toFixed(6);
    return `https://mapy.cz/zakladni?x=${ln}&y=${la}&z=16&source=coor&id=${ln}%2C${la}`;
}

export function buildNavigationUrl(lat, lng) {
    const la = Number(lat).toFixed(6);
    const ln = Number(lng).toFixed(6);
    return `https://www.google.com/maps/dir/?api=1&destination=${la},${ln}`;
}

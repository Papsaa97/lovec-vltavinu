// Geografické výpočty a formátování souřadnic / vzdáleností

const EARTH_RADIUS_M = 6371000;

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

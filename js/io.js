// @ts-check
// Bezpečná sanitizace, validace, zpětně kompatibilní import záloh a export JSON / GPX (nálezy + trasy)

import { SITE_TYPES } from './data.js';
import { MAX_SWATH_M, computeTrackDistance, isValidCoord, limitVertices } from './geo.js';

const SAFE_DATA_IMAGE_RE = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/i;

/** @type {Record<string, string>} */
const HTML_ENTITIES = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
};

/**
 * @param {unknown} v
 * @returns {string}
 */
export function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, (c) => HTML_ENTITIES[c] || c);
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isSafeImageDataUrl(value) {
    if (typeof value !== 'string') return false;
    const trimmed = value.trim();
    const match = SAFE_DATA_IMAGE_RE.exec(trimmed);
    if (!match) return false;
    const payload = match[2].replace(/\s+/g, '');
    return payload.length >= 8;
}

/**
 * @param {unknown} dataUrl
 * @returns {{ mimeType: string, bytes: Uint8Array } | null}
 */
export function dataUrlToBytes(dataUrl) {
    if (typeof dataUrl !== 'string' || !isSafeImageDataUrl(dataUrl)) return null;
    const trimmed = dataUrl.trim();
    const commaIdx = trimmed.indexOf(',');
    const header = trimmed.slice(5, commaIdx);
    const semiIdx = header.indexOf(';');
    let mimeType = (semiIdx > -1 ? header.slice(0, semiIdx) : header).toLowerCase();
    if (mimeType === 'image/jpg') mimeType = 'image/jpeg';
    const b64 = trimmed.slice(commaIdx + 1).replace(/\s+/g, '');
    try {
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return { mimeType, bytes };
    } catch {
        return null;
    }
}

/**
 * @param {unknown} dataUrl
 * @returns {Blob | null}
 */
export function dataUrlToBlob(dataUrl) {
    const decoded = dataUrlToBytes(dataUrl);
    if (!decoded) return null;
    return new Blob([new Uint8Array(decoded.bytes)], { type: decoded.mimeType });
}

const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * @param {unknown} text
 * @returns {string}
 */
export function normalizeSearchText(text) {
    return String(text ?? '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
}

/**
 * @param {unknown} name
 * @returns {string}
 */
export function generateSiteSlug(name) {
    const slug = normalizeSearchText(name)
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
    return slug || 'site';
}

/**
 * @param {any} raw
 * @returns {Site | null}
 */
export function sanitizeSite(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const name = String(raw.name ?? '').trim();
    if (!name || !isValidCoord(raw.lat, raw.lng)) return null;

    /** @type {Record<string, any>} */
    const clean = {};
    for (const key of Object.keys(raw)) {
        if (UNSAFE_OBJECT_KEYS.has(key)) continue;
        clean[key] = raw[key];
    }
    clean.name = name;
    clean.lat = Number(raw.lat);
    clean.lng = Number(raw.lng);
    clean.type = (typeof raw.type === 'string' && Object.hasOwn(SITE_TYPES, raw.type)) ? raw.type : 'safe';

    if (typeof raw.id === 'number' && Number.isFinite(raw.id) && raw.id > 0) {
        clean.id = Math.trunc(raw.id);
    } else if (typeof raw.id === 'string' && raw.id.trim() !== '') {
        clean.id = raw.id.trim();
    } else {
        clean.id = generateSiteSlug(name);
    }
    clean.isPrivate = Boolean(raw.isPrivate);

    for (const key of ['short', 'desc', 'color', 'texture', 'sediment', 'shape', 'depth', 'history', 'risks', 'qty']) {
        if (clean[key] !== undefined && clean[key] !== null) {
            clean[key] = String(clean[key]).trim();
        }
    }
    return /** @type {Site} */ (clean);
}

/**
 * @param {any} raw
 * @param {number} fallbackId
 * @returns {SanitizeFindResult}
 */
export function sanitizeFind(raw, fallbackId) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { find: null, inlineImage: null, blockedImage: false };
    }
    if (!isValidCoord(raw.lat, raw.lng)) {
        return { find: null, inlineImage: null, blockedImage: false };
    }

    const rawId = Number(raw.id);
    const id = Number.isFinite(rawId) && rawId > 0 ? Math.trunc(rawId) : fallbackId;

    /** @type {string | null} */
    let inlineImage = null;
    let blockedImage = false;
    if (typeof raw.image === 'string' && raw.image.trim() !== '') {
        if (isSafeImageDataUrl(raw.image)) {
            inlineImage = raw.image.trim();
        } else {
            blockedImage = true;
        }
    }

    const accuracyNum = raw.accuracy !== undefined && raw.accuracy !== null && raw.accuracy !== ''
        ? Number(raw.accuracy)
        : null;

    const rawTrackId = Number(raw.trackId);
    const trackId = Number.isFinite(rawTrackId) && rawTrackId > 0 ? Math.trunc(rawTrackId) : null;
    const rawLen = raw.lengthMm !== undefined && raw.lengthMm !== null && raw.lengthMm !== '' ? Number(String(raw.lengthMm).replace(',', '.')) : null;
    const rawWid = raw.widthMm !== undefined && raw.widthMm !== null && raw.widthMm !== '' ? Number(String(raw.widthMm).replace(',', '.')) : null;
    const rawThk = raw.thicknessMm !== undefined && raw.thicknessMm !== null && raw.thicknessMm !== '' ? Number(String(raw.thicknessMm).replace(',', '.')) : null;

    /** @type {FindPhotoRef[] | undefined} */
    let photos;
    if (Array.isArray(raw.photos)) {
        const cleanPhotos = raw.photos
            .filter((/** @type {any} */ p) => p && typeof p.photoId === 'string' && p.photoId.trim() !== '')
            .slice(0, 5)
            .map((/** @type {any} */ p) => ({
                photoId: String(p.photoId).trim(),
                role: /** @type {PhotoRole} */ (String(p.role || 'other')),
                createdAt: Number.isFinite(Number(p.createdAt)) ? Math.trunc(Number(p.createdAt)) : id
            }));
        if (cleanPhotos.length) photos = cleanPhotos;
    }

    const tags = Array.isArray(raw.tags)
        ? raw.tags.map((/** @type {any} */ t) => String(t ?? '').trim()).filter(Boolean)
        : undefined;

    /** @type {Find} */
    const find = {
        id,
        date: raw.date ? String(raw.date).trim() : new Date(id).toLocaleDateString('cs-CZ'),
        lat: Number(raw.lat),
        lng: Number(raw.lng),
        accuracy: accuracyNum !== null && Number.isFinite(accuracyNum) && accuracyNum >= 0 ? Math.round(accuracyNum) : null,
        customName: String(raw.customName ?? raw.name ?? 'Nález').trim() || 'Nález',
        weight: raw.weight !== undefined && raw.weight !== null ? String(raw.weight).trim() : '',
        state: raw.state ? String(raw.state).trim() : 'Celotvar',
        color: raw.color ? String(raw.color).trim() : 'Lahvově zelená',
        shape: raw.shape ? String(raw.shape).trim() : '',
        note: raw.note ? String(raw.note).trim() : '',
        nearestSite: raw.nearestSite ? String(raw.nearestSite).trim() : '',
        hasPhoto: Boolean(inlineImage || (photos && photos.length > 0) || (!blockedImage && raw.hasPhoto === true)),
        trackId,
        needsDetails: raw.needsDetails === true
    };
    if (photos) find.photos = photos;
    if (rawLen !== null && Number.isFinite(rawLen) && rawLen > 0 && rawLen <= 1000) find.lengthMm = Math.round(rawLen * 10) / 10;
    if (rawWid !== null && Number.isFinite(rawWid) && rawWid > 0 && rawWid <= 1000) find.widthMm = Math.round(rawWid * 10) / 10;
    if (rawThk !== null && Number.isFinite(rawThk) && rawThk > 0 && rawThk <= 1000) find.thicknessMm = Math.round(rawThk * 10) / 10;
    if (raw.damageGrade) find.damageGrade = String(raw.damageGrade).trim();
    if (tags && tags.length) find.tags = Array.from(new Set(tags));
    if (Number.isFinite(Number(raw.updatedAt)) && Number(raw.updatedAt) > 0) find.updatedAt = Math.trunc(Number(raw.updatedAt));

    return { find, inlineImage, blockedImage };
}

/**
 * @param {any} raw
 * @param {number} fallbackId
 * @returns {Track | null}
 */
export function sanitizeTrack(raw, fallbackId) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.points)) return null;
    /** @type {TrackTuplePoint[]} */
    const points = [];
    for (const pt of raw.points) {
        const lat = Array.isArray(pt) ? pt[0] : pt?.lat;
        const lng = Array.isArray(pt) ? pt[1] : pt?.lng;
        const ts = Array.isArray(pt) ? pt[2] : pt?.t;
        if (!isValidCoord(lat, lng)) continue;
        const cleanLat = Number(Number(lat).toFixed(6));
        const cleanLng = Number(Number(lng).toFixed(6));
        const tsNum = Number(ts);
        /** @type {TrackTuplePoint} */
        const cleanPt = Number.isFinite(tsNum) && tsNum > 0
            ? [cleanLat, cleanLng, Math.trunc(tsNum)]
            : [cleanLat, cleanLng];
        points.push(cleanPt);
    }
    if (points.length < 2) return null;

    const rawId = Number(raw.id);
    const id = Number.isFinite(rawId) && rawId > 0 ? Math.trunc(rawId) : fallbackId;
    const distanceM = raw.distanceM !== undefined && raw.distanceM !== null && Number.isFinite(Number(raw.distanceM)) && Number(raw.distanceM) >= 0
        ? Math.round(Number(raw.distanceM))
        : Math.round(computeTrackDistance(points));
    const durationSec = raw.durationSec !== undefined && raw.durationSec !== null && Number.isFinite(Number(raw.durationSec)) && Number(raw.durationSec) >= 0
        ? Math.round(Number(raw.durationSec))
        : 0;

    /** @type {Track} */
    const track = {
        id,
        name: String(raw.name ?? 'Výprava').trim() || 'Výprava',
        date: raw.date ? String(raw.date).trim() : new Date(id).toLocaleDateString('cs-CZ'),
        startedAt: Number.isFinite(Number(raw.startedAt)) ? Math.trunc(Number(raw.startedAt)) : id,
        endedAt: Number.isFinite(Number(raw.endedAt)) ? Math.trunc(Number(raw.endedAt)) : id + durationSec * 1000,
        durationSec,
        distanceM,
        nearestSite: raw.nearestSite ? String(raw.nearestSite).trim() : '',
        findsCount: Number.isFinite(Number(raw.findsCount)) && Number(raw.findsCount) >= 0 ? Math.trunc(Number(raw.findsCount)) : 0,
        visibleOnMap: raw.visibleOnMap !== false,
        points
    };
    if (raw.source === 'gps' || raw.source === 'gpx_import') track.source = raw.source;
    if (Number.isFinite(Number(raw.swathWidthM)) && Number(raw.swathWidthM) >= 0) track.swathWidthM = Math.min(MAX_SWATH_M, Number(raw.swathWidthM));
    return track;
}

/**
 * @param {string} str
 * @returns {string}
 */
function decodeXmlEntities(str) {
    return String(str ?? '').replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (full, ent) => {
        const low = ent.toLowerCase();
        if (low === 'amp') return '&';
        if (low === 'lt') return '<';
        if (low === 'gt') return '>';
        if (low === 'quot') return '"';
        if (low === 'apos') return "'";
        if (low.startsWith('#x')) {
            const cp = parseInt(low.slice(2), 16);
            return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
        }
        if (low.startsWith('#')) {
            const cp = parseInt(low.slice(1), 10);
            return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
        }
        return full;
    });
}

/**
 * @param {string} attrs
 * @returns {{ lat: number, lng: number } | null}
 */
function extractGpxPointCoords(attrs) {
    const latMatch = /\blat\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(attrs);
    const lonMatch = /\blon\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(attrs);
    const rawLat = latMatch ? (latMatch[1] ?? latMatch[2]) : null;
    const rawLon = lonMatch ? (lonMatch[1] ?? lonMatch[2]) : null;
    if (!isValidCoord(rawLat, rawLon)) return null;
    return { lat: Number(rawLat), lng: Number(rawLon) };
}

/**
 * @param {string} block
 * @param {string} tagName
 * @returns {string}
 */
function extractXmlTagText(block, tagName) {
    const re = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i');
    const m = re.exec(block);
    if (!m) return '';
    let inner = m[1].trim();
    inner = inner.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
    return decodeXmlEntities(inner).trim();
}

/**
 * Bezpečný bezknihovní parser GPX 1.0/1.1 (<trk>, <rte>, <wpt>) pro prohlížeč i Node.js.
 * @param {string} xmlText
 * @param {number} [nowBase]
 * @returns {GpxParseResult}
 */
export function parseGpx(xmlText, nowBase = Date.now()) {
    if (typeof xmlText !== 'string') return { tracks: [], waypoints: [] };
    const trimmed = xmlText.trim();
    if (!trimmed || /<html\b/i.test(trimmed) || !/<gpx\b/i.test(trimmed)) {
        return { tracks: [], waypoints: [] };
    }

    /** @type {GpxWaypoint[]} */
    const waypoints = [];
    const wptRe = /<wpt\b([^>]*?)(?:\/>|>([\s\S]*?)<\/wpt>)/gi;
    let wptMatch;
    while ((wptMatch = wptRe.exec(trimmed)) !== null) {
        const coords = extractGpxPointCoords(wptMatch[1] || '');
        if (!coords) continue;
        const body = wptMatch[2] || '';
        const name = extractXmlTagText(body, 'name') || 'Importovaný bod';
        const desc = extractXmlTagText(body, 'desc') || extractXmlTagText(body, 'cmt');
        const timeStr = extractXmlTagText(body, 'time');
        const timeIso = timeStr && Number.isFinite(Date.parse(timeStr)) ? new Date(timeStr).toISOString() : null;
        waypoints.push({
            lat: Number(coords.lat.toFixed(6)),
            lng: Number(coords.lng.toFixed(6)),
            name,
            desc,
            timeIso
        });
    }

    /** @type {Track[]} */
    const tracks = [];
    let seq = 0;

    /**
     * @param {string} body
     * @param {'trkpt' | 'rtept'} ptTag
     * @param {string} fallbackPrefix
     */
    const parsePointSequence = (body, ptTag, fallbackPrefix) => {
        const name = extractXmlTagText(body, 'name') || `${fallbackPrefix} ${seq + 1}`;
        const ptRe = new RegExp(`<${ptTag}\\b([^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/${ptTag}>)`, 'gi');
        /** @type {TrackTuplePoint[]} */
        const pts = [];
        let ptMatch;
        while ((ptMatch = ptRe.exec(body)) !== null) {
            const coords = extractGpxPointCoords(ptMatch[1] || '');
            if (!coords) continue;
            const ptBody = ptMatch[2] || '';
            const tStr = extractXmlTagText(ptBody, 'time');
            const ms = tStr ? Date.parse(tStr) : NaN;
            const la = Number(coords.lat.toFixed(6));
            const ln = Number(coords.lng.toFixed(6));
            pts.push(Number.isFinite(ms) && ms > 0 ? [la, ln, Math.trunc(ms)] : [la, ln]);
        }
        if (pts.length < 2) return;

        const firstTs = pts[0].length >= 3 && typeof pts[0][2] === 'number' ? pts[0][2] : nowBase + seq * 1000;
        const lastPt = pts[pts.length - 1];
        const lastTs = lastPt.length >= 3 && typeof lastPt[2] === 'number' ? lastPt[2] : firstTs;
        const durationSec = lastTs >= firstTs ? Math.round((lastTs - firstTs) / 1000) : 0;
        const id = nowBase + seq++;
        const clean = sanitizeTrack({
            id,
            name,
            date: new Date(firstTs).toLocaleDateString('cs-CZ'),
            startedAt: firstTs,
            endedAt: lastTs,
            durationSec,
            distanceM: Math.round(computeTrackDistance(pts)),
            findsCount: 0,
            visibleOnMap: true,
            source: 'gpx_import',
            points: pts
        }, id);
        if (clean) tracks.push(clean);
    };

    const trkRe = /<trk\b[^>]*>([\s\S]*?)<\/trk>/gi;
    let trkMatch;
    while ((trkMatch = trkRe.exec(trimmed)) !== null) {
        parsePointSequence(trkMatch[1] || '', 'trkpt', 'Importovaná trasa');
    }

    const rteRe = /<rte\b[^>]*>([\s\S]*?)<\/rte>/gi;
    let rteMatch;
    while ((rteMatch = rteRe.exec(trimmed)) !== null) {
        parsePointSequence(rteMatch[1] || '', 'rtept', 'Plánovaná trasa');
    }

    return { tracks, waypoints };
}

/**
 * @param {any} item
 * @returns {boolean}
 */
function isLikelyFindRecord(item) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
    if ('customName' in item || 'weight' in item || 'note' in item || 'date' in item) return true;
    if ('id' in item && !('type' in item && typeof item.type === 'string' && Object.hasOwn(SITE_TYPES, item.type))) return true;
    return false;
}

/**
 * @param {string} jsonText
 * @param {number} [nowBase]
 * @returns {BackupPayload}
 */
export function parseBackupPayload(jsonText, nowBase = Date.now()) {
    const parsed = JSON.parse(jsonText);

    /** @type {any[] | null} */
    let rawSites = null;
    /** @type {any[] | null} */
    let rawFinds = null;
    /** @type {any[] | null} */
    let rawTracks = null;
    /** @type {any[] | null} */
    let rawPolygons = null;
    /** @type {any} */
    let rawSiteMeta = null;

    if (Array.isArray(parsed)) {
        const hasFindLike = parsed.some(isLikelyFindRecord);
        if (hasFindLike) rawFinds = parsed;
        else rawSites = parsed;
    } else if (parsed && typeof parsed === 'object') {
        const combinedSites = [];
        if (Array.isArray(parsed.sites)) combinedSites.push(...parsed.sites);
        if (Array.isArray(parsed.privateSites)) {
            for (const ps of parsed.privateSites) {
                if (ps && typeof ps === 'object') combinedSites.push({ ...ps, isPrivate: true });
            }
        }
        if (Array.isArray(parsed.sites) || Array.isArray(parsed.privateSites)) rawSites = combinedSites;
        if (Array.isArray(parsed.finds)) rawFinds = parsed.finds;
        if (Array.isArray(parsed.tracks)) rawTracks = parsed.tracks;
        if (Array.isArray(parsed.polygons)) rawPolygons = parsed.polygons;
        if (parsed.siteMeta && typeof parsed.siteMeta === 'object' && !Array.isArray(parsed.siteMeta)) {
            rawSiteMeta = parsed.siteMeta;
        }
    }

    let skippedCount = 0;
    let blockedImages = 0;
    /** @type {Map<number | string, string>} */
    const inlinePhotos = new Map();

    /** @type {Site[] | null} */
    let sites = null;
    if (rawSites !== null) {
        /** @type {Site[]} */
        const validSites = [];
        for (const item of rawSites) {
            const clean = sanitizeSite(item);
            if (clean) validSites.push(clean);
            else skippedCount++;
        }
        if (validSites.length) sites = validSites;
    }

    /** @type {Find[] | null} */
    let finds = null;
    if (rawFinds !== null) {
        /** @type {Find[]} */
        const validFinds = [];
        /** @type {Set<number>} */
        const usedIds = new Set();
        rawFinds.forEach((item, ix) => {
            const { find, inlineImage, blockedImage } = sanitizeFind(item, nowBase + ix);
            if (blockedImage) blockedImages++;
            if (!find) {
                skippedCount++;
                return;
            }
            let uniqueId = find.id;
            while (usedIds.has(uniqueId)) uniqueId++;
            usedIds.add(uniqueId);
            find.id = uniqueId;
            if (item && typeof item.photosData === 'object' && item.photosData !== null && !Array.isArray(item.photosData)) {
                for (const pid of Object.keys(item.photosData)) {
                    if (UNSAFE_OBJECT_KEYS.has(pid)) continue;
                    const rawVal = item.photosData[pid];
                    if (typeof rawVal === 'string' && rawVal.trim()) {
                        if (isSafeImageDataUrl(rawVal)) {
                            inlinePhotos.set(pid, rawVal.trim());
                            find.hasPhoto = true;
                        } else {
                            blockedImages++;
                        }
                    }
                }
            }
            if (inlineImage) {
                inlinePhotos.set(uniqueId, inlineImage);
                if (Array.isArray(find.photos) && find.photos.length && !inlinePhotos.has(find.photos[0].photoId)) {
                    inlinePhotos.set(find.photos[0].photoId, inlineImage);
                }
                find.hasPhoto = true;
            }
            validFinds.push(find);
        });
        if (validFinds.length) finds = validFinds;
    }

    /** @type {Track[] | null} */
    let tracks = null;
    if (rawTracks !== null) {
        /** @type {Track[]} */
        const validTracks = [];
        /** @type {Set<number>} */
        const usedTrackIds = new Set();
        rawTracks.forEach((item, ix) => {
            const clean = sanitizeTrack(item, nowBase + 10000 + ix);
            if (!clean) {
                skippedCount++;
                return;
            }
            while (usedTrackIds.has(clean.id)) clean.id++;
            usedTrackIds.add(clean.id);
            validTracks.push(clean);
        });
        if (validTracks.length) tracks = validTracks;
    }

    /** @type {FieldPolygon[] | null} */
    let polygons = null;
    if (rawPolygons !== null) {
        /** @type {FieldPolygon[]} */
        const validPolys = [];
        /** @type {Set<number>} */
        const usedPolyIds = new Set();
        rawPolygons.forEach((item, ix) => {
            const clean = sanitizePolygon(item, nowBase + 20000 + ix);
            if (!clean) {
                skippedCount++;
                return;
            }
            while (usedPolyIds.has(clean.id)) clean.id++;
            usedPolyIds.add(clean.id);
            validPolys.push(clean);
        });
        if (validPolys.length) polygons = validPolys;
    }

    const sanitizedMeta = rawSiteMeta ? sanitizeSiteMetaMap(rawSiteMeta) : null;
    const siteMeta = sanitizedMeta && Object.keys(sanitizedMeta).length ? sanitizedMeta : null;

    return {
        sites,
        finds,
        tracks,
        polygons,
        siteMeta,
        inlinePhotos,
        blockedImages,
        skippedCount,
        emptyWarning: !sites && !finds && !tracks && !polygons && !siteMeta
    };
}

/**
 * @param {unknown} ts
 * @returns {string | null}
 */
export function formatSafeIsoTime(ts) {
    if (ts === null || ts === undefined || ts === '') return null;
    const n = Number(ts);
    if (!Number.isFinite(n) || n < 0 || n > 8.64e15) return null;
    const d = new Date(n);
    if (Number.isNaN(d.getTime())) return null;
    return d.toISOString();
}

/**
 * @param {Partial<Find>[]} [finds]
 * @param {Track[]} [tracks]
 * @returns {string}
 */
export function buildGpx(finds = [], tracks = []) {
    const validFinds = Array.isArray(finds) ? finds.filter((f) => f && isValidCoord(f.lat, f.lng)) : [];
    const validTracks = Array.isArray(tracks)
        ? tracks.filter((t) => t && Array.isArray(t.points) && t.points.length >= 2)
        : [];

    let gpx = `<?xml version="1.0" encoding="UTF-8" standalone="no" ?>\n<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="Lovec Vltavinu"><metadata><name>Moje nálezy a výpravy</name></metadata>`;

    for (const f of validFinds) {
        const iso = formatSafeIsoTime(f.id);
        const timeTag = iso ? `<time>${iso}</time>` : '';
        const weightLabel = f.weight ? `${f.weight}g` : '?g';
        const extra = [weightLabel, f.state || '', f.color || '', f.nearestSite ? `oblast: ${f.nearestSite}` : ''].filter(Boolean).join(', ');
        const desc = `${f.note || ''} (${extra})`.trim();
        gpx += `\n<wpt lat="${Number(f.lat)}" lon="${Number(f.lng)}">${timeTag}<name>${esc(f.customName || 'Nález')}</name><desc>${esc(desc)}</desc></wpt>`;
    }

    for (const t of validTracks) {
        gpx += `\n<trk><name>${esc(t.name || 'Výprava')}</name><trkseg>`;
        for (const pt of t.points) {
            const lat = Array.isArray(pt) ? pt[0] : /** @type {any} */ (pt)?.lat;
            const lng = Array.isArray(pt) ? pt[1] : /** @type {any} */ (pt)?.lng;
            const ts = Array.isArray(pt) ? pt[2] : /** @type {any} */ (pt)?.t;
            if (!isValidCoord(lat, lng)) continue;
            const iso = formatSafeIsoTime(ts);
            const timeTag = iso ? `<time>${iso}</time>` : '';
            gpx += `\n<trkpt lat="${Number(lat)}" lon="${Number(lng)}">${timeTag}</trkpt>`;
        }
        gpx += `\n</trkseg></trk>`;
    }

    gpx += '\n</gpx>';
    return gpx;
}

/**
 * @param {{
 *   sites?: Site[] | null,
 *   privateSites?: Site[] | null,
 *   finds?: Partial<Find>[],
 *   tracks?: Track[] | null,
 *   polygons?: FieldPolygon[] | null,
 *   siteMeta?: Record<string, SiteMeta> | null,
 *   photoDataUrls?: Map<number | string, string> | null,
 *   includeSites?: boolean
 * }} [opts]
 * @returns {{
 *   app: string,
 *   version: number,
 *   exportedAt: string,
 *   sites?: Site[],
 *   privateSites?: Site[],
 *   finds: Partial<Find>[],
 *   tracks?: Track[],
 *   polygons?: FieldPolygon[],
 *   siteMeta?: Record<string, SiteMeta>
 * }}
 */
export function buildBackupObject({
    sites = null,
    privateSites = null,
    finds = [],
    tracks = null,
    polygons = null,
    siteMeta = null,
    photoDataUrls = null,
    includeSites = true
} = {}) {
    const exportedFinds = finds.map((f) => {
        const copy = { ...f };
        delete copy.image;
        if (photoDataUrls instanceof Map) {
            const firstPid = Array.isArray(f.photos) && f.photos.length ? f.photos[0].photoId : null;
            const primaryUrl = (firstPid ? photoDataUrls.get(firstPid) : undefined)
                || (f.id !== undefined ? photoDataUrls.get(f.id) : undefined)
                || (isSafeImageDataUrl(f.image) ? f.image : null);
            if (Array.isArray(f.photos) && f.photos.length) {
                /** @type {Record<string, string>} */
                const photosData = {};
                for (const p of f.photos) {
                    const u = photoDataUrls.get(p.photoId) || (p.photoId === String(f.id) && primaryUrl ? primaryUrl : undefined);
                    if (u) photosData[p.photoId] = u;
                }
                if (Object.keys(photosData).length) {
                    /** @type {any} */ (copy).photosData = photosData;
                }
            }
            if (primaryUrl) {
                copy.image = primaryUrl;
                copy.hasPhoto = true;
            } else {
                copy.hasPhoto = false;
            }
        } else {
            copy.hasPhoto = false;
        }
        return copy;
    });

    /** @type {{ app: string, version: number, exportedAt: string, sites?: Site[], privateSites?: Site[], finds: Partial<Find>[], tracks?: Track[], polygons?: FieldPolygon[], siteMeta?: Record<string, SiteMeta> }} */
    const payload = {
        app: 'lovec-vltavinu',
        version: 4,
        exportedAt: new Date().toISOString(),
        finds: exportedFinds
    };
    if (includeSites && Array.isArray(sites)) payload.sites = sites;
    if (Array.isArray(privateSites) && privateSites.length) payload.privateSites = privateSites;
    if (Array.isArray(tracks) && tracks.length) payload.tracks = tracks;
    if (Array.isArray(polygons) && polygons.length) payload.polygons = polygons;
    if (siteMeta && typeof siteMeta === 'object' && Object.keys(siteMeta).length) payload.siteMeta = siteMeta;
    return payload;
}

/**
 * Spočítá geodetickou plochu polygonu v m² (lokální equirectangular projekce kolem centroidu).
 * @param {Array<[number, number] | { lat: number, lng: number }>} points
 * @returns {number}
 */
export function computePolygonAreaM2(points) {
    if (!Array.isArray(points) || points.length < 3) return 0;
    const R = 6371008.8;
    let latSum = 0;
    let lngSum = 0;
    let count = 0;
    /** @type {Array<[number, number]>} */
    const valid = [];
    for (const pt of points) {
        const lat = Array.isArray(pt) ? Number(pt[0]) : Number(pt?.lat);
        const lng = Array.isArray(pt) ? Number(pt[1]) : Number(pt?.lng);
        if (!isValidCoord(lat, lng)) continue;
        valid.push([lat, lng]);
        latSum += lat;
        lngSum += lng;
        count++;
    }
    if (count < 3) return 0;
    const lat0 = latSum / count;
    const lng0 = lngSum / count;
    const degToRad = Math.PI / 180;
    const cosLat0 = Math.cos(lat0 * degToRad);
    /** @type {Array<[number, number]>} */
    const xy = valid.map(([lat, lng]) => [
        (lng - lng0) * degToRad * R * cosLat0,
        (lat - lat0) * degToRad * R
    ]);
    let sum = 0;
    for (let i = 0; i < xy.length; i++) {
        const [x1, y1] = xy[i];
        const [x2, y2] = xy[(i + 1) % xy.length];
        sum += x1 * y2 - x2 * y1;
    }
    return Math.round(Math.abs(sum) * 0.5 * 10) / 10;
}

/**
 * @param {any} raw
 * @param {number} [fallbackId]
 * @returns {FieldPolygon | null}
 */
export function sanitizePolygon(raw, fallbackId = Date.now()) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.points)) return null;
    /** @type {[number, number][]} */
    const allPoints = [];
    for (const pt of raw.points) {
        const lat = Array.isArray(pt) ? Number(pt[0]) : Number(pt?.lat);
        const lng = Array.isArray(pt) ? Number(pt[1]) : Number(pt?.lng);
        if (!isValidCoord(lat, lng)) continue;
        allPoints.push([Number(lat.toFixed(6)), Number(lng.toFixed(6))]);
    }
    if (allPoints.length < 3) return null;
    const points = limitVertices(allPoints);

    const rawId = Number(raw.id);
    const id = Number.isFinite(rawId) && rawId > 0 ? Math.trunc(rawId) : fallbackId;
    const createdAt = Number.isFinite(Number(raw.createdAt)) && Number(raw.createdAt) > 0
        ? Math.trunc(Number(raw.createdAt))
        : id;
    const updatedAt = Number.isFinite(Number(raw.updatedAt)) && Number(raw.updatedAt) > 0
        ? Math.trunc(Number(raw.updatedAt))
        : createdAt;
    const areaM2 = Number.isFinite(Number(raw.areaM2)) && Number(raw.areaM2) > 0
        ? Math.round(Number(raw.areaM2) * 10) / 10
        : computePolygonAreaM2(points);

    return {
        id,
        name: String(raw.name ?? '').trim() || 'Pole / oblast',
        category: String(raw.category ?? 'Ornice').trim() || 'Ornice',
        points,
        areaM2,
        visibleOnMap: raw.visibleOnMap !== false,
        createdAt,
        updatedAt
    };
}

const VALID_FIELD_STATUSES = new Set(['', 'zorano', 'strniste', 'kukurice', 'repka', 'zatravneno', 'zastaveno']);

/**
 * @param {any} rawStatus
 * @returns {SiteFieldStatus}
 */
export function normalizeFieldStatus(rawStatus) {
    const s = String(rawStatus ?? '').trim().toLowerCase();
    return /** @type {SiteFieldStatus} */ (VALID_FIELD_STATUSES.has(s) ? s : '');
}

/**
 * @param {any} rawMap
 * @returns {Record<string, SiteMeta>}
 */
export function sanitizeSiteMetaMap(rawMap) {
    /** @type {Record<string, SiteMeta>} */
    const out = {};
    if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return out;
    for (const key of Object.keys(rawMap)) {
        if (UNSAFE_OBJECT_KEYS.has(key)) continue;
        const entry = rawMap[key];
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const status = normalizeFieldStatus(entry.status ?? entry.fieldStatus);
        const rawRating = Number(entry.rating);
        const rating = Number.isFinite(rawRating) ? Math.max(0, Math.min(5, Math.round(rawRating))) : 0;
        /** @type {SiteVisitEntry[]} */
        const visits = Array.isArray(entry.visits)
            ? entry.visits
                .filter((/** @type {any} */ v) => v && typeof v === 'object')
                .slice(0, 100)
                .map((/** @type {any} */ v) => ({
                    date: String(v.date ?? '').trim() || new Date().toLocaleDateString('cs-CZ'),
                    status: normalizeFieldStatus(v.status ?? v.fieldStatus),
                    note: v.note ? String(v.note).trim() : ''
                }))
            : [];
        out[key] = {
            siteId: typeof entry.siteId === 'number' || typeof entry.siteId === 'string' ? entry.siteId : key,
            status,
            rating,
            visits,
            updatedAt: Number.isFinite(Number(entry.updatedAt)) ? Math.trunc(Number(entry.updatedAt)) : Date.now()
        };
    }
    return out;
}

/**
 * @param {unknown} rawVal
 * @returns {string}
 */
function escapeCsvCell(rawVal) {
    let s = rawVal === null || rawVal === undefined ? '' : String(rawVal);
    if (s && /^[=+\-@\t\r]/.test(s) && !/^-?\d+([.,]\d+)?$/.test(s)) {
        s = `'${s}`;
    }
    if (/[;"\r\n]/.test(s)) {
        s = `"${s.replace(/"/g, '""')}"`;
    }
    return s;
}

/**
 * Sestaví RFC-4180 CSV se středníkem a UTF-8 BOM pro Excel.
 * @param {Partial<Find>[]} finds
 * @param {{ includeCoords?: boolean, privateMode?: boolean }} [opts]
 * @returns {string}
 */
export function buildCsv(finds = [], opts = {}) {
    const includeCoords = Boolean(opts.includeCoords) && !opts.privateMode;
    const privateMode = Boolean(opts.privateMode);
    const headers = [
        'ID', 'Datum', 'Název', 'Váha (g)', 'Stav', 'Poškození',
        'Barva', 'Tvar', 'Délka (mm)', 'Šíře (mm)', 'Tloušťka (mm)',
        'Štítky', 'Lokalita', 'Poznámka'
    ];
    if (includeCoords) {
        headers.push('Lat', 'Lng');
    }

    const lines = [headers.map(escapeCsvCell).join(';')];
    for (const f of Array.isArray(finds) ? finds : []) {
        if (!f || typeof f !== 'object') continue;
        const locality = privateMode ? 'Skryto' : (f.nearestSite || '');
        /** @type {Array<string | number | null | undefined>} */
        const row = [
            f.id ?? '',
            f.date ?? '',
            f.customName ?? '',
            f.weight ?? '',
            f.state ?? '',
            f.damageGrade ?? '',
            f.color ?? '',
            f.shape ?? '',
            f.lengthMm ?? '',
            f.widthMm ?? '',
            f.thicknessMm ?? '',
            Array.isArray(f.tags) ? f.tags.join(', ') : '',
            locality,
            f.note ?? ''
        ];
        if (includeCoords) {
            row.push(f.lat ?? '', f.lng ?? '');
        }
        lines.push(row.map(escapeCsvCell).join(';'));
    }
    return '\uFEFF' + lines.join('\r\n');
}

/**
 * Sloučí stávající uživatelská data a importovanou zálohu bez duplicit (Položka 30).
 * @param {{
 *   privateSites: Site[],
 *   finds: Find[],
 *   tracks: Track[],
 *   polygons: FieldPolygon[],
 *   siteMeta: Record<string, SiteMeta>
 * }} existing
 * @param {{
 *   privateSites?: Site[],
 *   finds?: Find[] | null,
 *   tracks?: Track[] | null,
 *   polygons?: FieldPolygon[] | null,
 *   siteMeta?: Record<string, SiteMeta> | null
 * }} incoming
 * @returns {{
 *   privateSites: Site[],
 *   finds: Find[],
 *   tracks: Track[],
 *   polygons: FieldPolygon[],
 *   siteMeta: Record<string, SiteMeta>,
 *   addedFinds: number,
 *   addedTracks: number,
 *   addedPolygons: number
 * }}
 */
export function mergeBackupCollections(existing, incoming) {
    /** @param {Site} s */
    const siteKey = (s) => s.id !== undefined && String(s.id).trim()
        ? `id:${String(s.id).trim()}`
        : `geo:${normalizeSearchText(s.name)}|${Number(s.lat).toFixed(5)}|${Number(s.lng).toFixed(5)}`;

    /** @type {Map<string, Site>} */
    const privMap = new Map();
    for (const s of Array.isArray(existing.privateSites) ? existing.privateSites : []) {
        privMap.set(siteKey(s), { ...s, isPrivate: true });
    }
    for (const s of Array.isArray(incoming.privateSites) ? incoming.privateSites : []) {
        privMap.set(siteKey(s), { ...s, isPrivate: true });
    }

    /** @type {Map<number, Find>} */
    const findsMap = new Map();
    for (const f of Array.isArray(existing.finds) ? existing.finds : []) {
        findsMap.set(Number(f.id), f);
    }
    let addedFinds = 0;
    for (const f of Array.isArray(incoming.finds) ? incoming.finds : []) {
        const id = Number(f.id);
        const cur = findsMap.get(id);
        if (!cur) {
            addedFinds++;
            findsMap.set(id, f);
        } else if ((Number(f.updatedAt) || 0) >= (Number(cur.updatedAt) || 0)) {
            findsMap.set(id, f);
        }
    }

    /** @type {Map<number, Track>} */
    const tracksMap = new Map();
    for (const t of Array.isArray(existing.tracks) ? existing.tracks : []) {
        tracksMap.set(Number(t.id), t);
    }
    let addedTracks = 0;
    for (const t of Array.isArray(incoming.tracks) ? incoming.tracks : []) {
        const id = Number(t.id);
        if (!tracksMap.has(id)) addedTracks++;
        tracksMap.set(id, t);
    }

    /** @type {Map<number, FieldPolygon>} */
    const polysMap = new Map();
    for (const p of Array.isArray(existing.polygons) ? existing.polygons : []) {
        polysMap.set(Number(p.id), p);
    }
    let addedPolygons = 0;
    for (const p of Array.isArray(incoming.polygons) ? incoming.polygons : []) {
        const id = Number(p.id);
        const cur = polysMap.get(id);
        if (!cur) {
            addedPolygons++;
            polysMap.set(id, p);
        } else if ((Number(p.updatedAt) || 0) >= (Number(cur.updatedAt) || 0)) {
            polysMap.set(id, p);
        }
    }

    const siteMeta = sanitizeSiteMetaMap({
        ...(existing.siteMeta || {}),
        ...(incoming.siteMeta || {})
    });

    return {
        privateSites: Array.from(privMap.values()),
        finds: Array.from(findsMap.values()),
        tracks: Array.from(tracksMap.values()),
        polygons: Array.from(polysMap.values()),
        siteMeta,
        addedFinds,
        addedTracks,
        addedPolygons
    };
}



// Bezpečná sanitizace, validace, zpětně kompatibilní import záloh a export JSON / GPX (nálezy + trasy)

import { SITE_TYPES } from './data.js';
import { computeTrackDistance, isValidCoord } from './geo.js';

const SAFE_DATA_IMAGE_RE = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/i;

export function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, (c) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[c]));
}

export function isSafeImageDataUrl(value) {
    if (typeof value !== 'string') return false;
    const trimmed = value.trim();
    const match = SAFE_DATA_IMAGE_RE.exec(trimmed);
    if (!match) return false;
    const payload = match[2].replace(/\s+/g, '');
    return payload.length >= 8;
}

export function dataUrlToBytes(dataUrl) {
    if (!isSafeImageDataUrl(dataUrl)) return null;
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

export function dataUrlToBlob(dataUrl) {
    const decoded = dataUrlToBytes(dataUrl);
    if (!decoded) return null;
    return new Blob([decoded.bytes], { type: decoded.mimeType });
}

export function sanitizeSite(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const name = String(raw.name ?? '').trim();
    if (!name || !isValidCoord(raw.lat, raw.lng)) return null;

    const clean = {
        ...raw,
        name,
        lat: Number(raw.lat),
        lng: Number(raw.lng),
        type: SITE_TYPES[raw.type] ? raw.type : 'safe'
    };

    for (const key of ['short', 'desc', 'color', 'texture', 'sediment', 'shape', 'depth', 'history', 'risks', 'qty']) {
        if (clean[key] !== undefined && clean[key] !== null) {
            clean[key] = String(clean[key]).trim();
        }
    }
    return clean;
}

export function sanitizeFind(raw, fallbackId) {
    if (!raw || typeof raw !== 'object') {
        return { find: null, inlineImage: null, blockedImage: false };
    }
    if (!isValidCoord(raw.lat, raw.lng)) {
        return { find: null, inlineImage: null, blockedImage: false };
    }

    const rawId = Number(raw.id);
    const id = Number.isFinite(rawId) && rawId > 0 ? Math.trunc(rawId) : fallbackId;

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

    const find = {
        id,
        date: raw.date ? String(raw.date).trim() : new Date(id).toLocaleDateString('cs-CZ'),
        lat: Number(raw.lat),
        lng: Number(raw.lng),
        accuracy: Number.isFinite(accuracyNum) && accuracyNum >= 0 ? Math.round(accuracyNum) : null,
        customName: String(raw.customName ?? raw.name ?? 'Nález').trim() || 'Nález',
        weight: raw.weight !== undefined && raw.weight !== null ? String(raw.weight).trim() : '',
        state: raw.state ? String(raw.state).trim() : 'Celotvar',
        color: raw.color ? String(raw.color).trim() : 'Lahvově zelená',
        shape: raw.shape ? String(raw.shape).trim() : '',
        note: raw.note ? String(raw.note).trim() : '',
        nearestSite: raw.nearestSite ? String(raw.nearestSite).trim() : '',
        hasPhoto: Boolean(inlineImage || (!blockedImage && raw.hasPhoto === true))
    };

    return { find, inlineImage, blockedImage };
}

export function sanitizeTrack(raw, fallbackId) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.points)) return null;
    const points = [];
    for (const pt of raw.points) {
        const lat = Array.isArray(pt) ? pt[0] : pt?.lat;
        const lng = Array.isArray(pt) ? pt[1] : pt?.lng;
        const ts = Array.isArray(pt) ? pt[2] : pt?.t;
        if (!isValidCoord(lat, lng)) continue;
        const cleanPt = [Number(Number(lat).toFixed(6)), Number(Number(lng).toFixed(6))];
        if (Number.isFinite(Number(ts)) && Number(ts) > 0) cleanPt.push(Math.trunc(Number(ts)));
        points.push(cleanPt);
    }
    if (points.length < 2) return null;

    const rawId = Number(raw.id);
    const id = Number.isFinite(rawId) && rawId > 0 ? Math.trunc(rawId) : fallbackId;
    const distanceM = Number.isFinite(Number(raw.distanceM)) && Number(raw.distanceM) >= 0
        ? Math.round(Number(raw.distanceM))
        : Math.round(computeTrackDistance(points));
    const durationSec = Number.isFinite(Number(raw.durationSec)) && Number(raw.durationSec) >= 0
        ? Math.round(Number(raw.durationSec))
        : 0;

    return {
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
}

function isLikelyFindRecord(item) {
    if (!item || typeof item !== 'object') return false;
    if ('customName' in item || 'weight' in item || 'note' in item || 'date' in item) return true;
    if ('id' in item && !('type' in item && SITE_TYPES[item.type])) return true;
    return false;
}

export function parseBackupPayload(jsonText, nowBase = Date.now()) {
    const parsed = JSON.parse(jsonText);

    let rawSites = null;
    let rawFinds = null;
    let rawTracks = null;

    if (Array.isArray(parsed)) {
        const hasFindLike = parsed.some(isLikelyFindRecord);
        if (hasFindLike) rawFinds = parsed;
        else rawSites = parsed;
    } else if (parsed && typeof parsed === 'object') {
        if (Array.isArray(parsed.sites)) rawSites = parsed.sites;
        if (Array.isArray(parsed.finds)) rawFinds = parsed.finds;
        if (Array.isArray(parsed.tracks)) rawTracks = parsed.tracks;
    }

    let skippedCount = 0;
    let blockedImages = 0;
    const inlinePhotos = new Map();

    let sites = null;
    if (rawSites !== null) {
        sites = [];
        for (const item of rawSites) {
            const clean = sanitizeSite(item);
            if (clean) sites.push(clean);
            else skippedCount++;
        }
        if (!sites.length && rawSites.length) sites = null;
    }

    let finds = null;
    if (rawFinds !== null) {
        finds = [];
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
            if (inlineImage) {
                inlinePhotos.set(uniqueId, inlineImage);
                find.hasPhoto = true;
            }
            finds.push(find);
        });
    }

    let tracks = null;
    if (rawTracks !== null) {
        tracks = [];
        const usedTrackIds = new Set();
        rawTracks.forEach((item, ix) => {
            const clean = sanitizeTrack(item, nowBase + 10000 + ix);
            if (!clean) {
                skippedCount++;
                return;
            }
            while (usedTrackIds.has(clean.id)) clean.id++;
            usedTrackIds.add(clean.id);
            tracks.push(clean);
        });
    }

    return { sites, finds, tracks, inlinePhotos, blockedImages, skippedCount };
}

export function formatSafeIsoTime(ts) {
    const n = Number(ts);
    if (!Number.isFinite(n) || n < 0 || n > 8.64e15) return null;
    const d = new Date(n);
    if (Number.isNaN(d.getTime())) return null;
    return d.toISOString();
}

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
            const lat = Array.isArray(pt) ? pt[0] : pt?.lat;
            const lng = Array.isArray(pt) ? pt[1] : pt?.lng;
            const ts = Array.isArray(pt) ? pt[2] : pt?.t;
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

export function buildBackupObject({ sites = null, finds = [], tracks = null, photoDataUrls = null, includeSites = true }) {
    const exportedFinds = finds.map((f) => {
        const copy = { ...f };
        delete copy.image;
        if (photoDataUrls instanceof Map) {
            const dataUrl = photoDataUrls.get(f.id) || (isSafeImageDataUrl(f.image) ? f.image : null);
            if (dataUrl) {
                copy.image = dataUrl;
                copy.hasPhoto = true;
            } else {
                copy.hasPhoto = false;
            }
        } else {
            copy.hasPhoto = false;
        }
        return copy;
    });

    const payload = {
        app: 'lovec-vltavinu',
        version: 3,
        exportedAt: new Date().toISOString()
    };
    if (includeSites && Array.isArray(sites)) payload.sites = sites;
    payload.finds = exportedFinds;
    if (Array.isArray(tracks) && tracks.length) payload.tracks = tracks;
    return payload;
}

// @ts-check
// Správa úložiště: IndexedDB v3 (fotky, trasy, koncepty, polygony, offline oblasti) + localStorage metadata

import { sanitizeFieldExtras } from './fields.js';
import { STORAGE_OFFLINE_REGIONS, STORAGE_POLYGONS, STORAGE_TRACK_DRAFT, STORAGE_TRACKS, TILE_CACHE_NAME } from './data.js';
import { computePolygonAreaM2, dataUrlToBlob, isSafeImageDataUrl, sanitizeTrack } from './io.js';

const DB_NAME = 'lovecVltavinuDB';
const DB_VERSION = 3;
const PHOTO_STORE = 'photos';
const TRACK_STORE = 'tracks';
const DRAFT_STORE = 'drafts';
const POLYGON_STORE = 'polygons';
const OFFLINE_REGION_STORE = 'offlineRegions';

/** @type {IDBDatabase | null} */
let db = null;
let idbAvailable = false;
/** @type {Map<string | number, string>} */
const photoUrlCache = new Map();

/**
 * @param {string | number} id
 * @returns {string | number}
 */
function normalizeId(id) {
    const num = Number(id);
    return Number.isFinite(num) ? num : String(id);
}

/**
 * @returns {boolean}
 */
export function isIndexedDbAvailable() {
    return idbAvailable && db !== null;
}

/**
 * @returns {Promise<{ idbAvailable: boolean }>}
 */
export async function initStorage() {
    if (db) return { idbAvailable };
    if (typeof indexedDB === 'undefined') {
        idbAvailable = false;
        return { idbAvailable: false };
    }

    return new Promise((resolve) => {
        try {
            const req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = () => {
                const database = req.result;
                if (!database.objectStoreNames.contains(PHOTO_STORE)) {
                    database.createObjectStore(PHOTO_STORE, { keyPath: 'id' });
                }
                if (!database.objectStoreNames.contains(TRACK_STORE)) {
                    database.createObjectStore(TRACK_STORE, { keyPath: 'id' });
                }
                if (!database.objectStoreNames.contains(DRAFT_STORE)) {
                    database.createObjectStore(DRAFT_STORE, { keyPath: 'key' });
                }
                if (!database.objectStoreNames.contains(POLYGON_STORE)) {
                    database.createObjectStore(POLYGON_STORE, { keyPath: 'id' });
                }
                if (!database.objectStoreNames.contains(OFFLINE_REGION_STORE)) {
                    database.createObjectStore(OFFLINE_REGION_STORE, { keyPath: 'id' });
                }
            };
            req.onsuccess = () => {
                const database = req.result;
                db = database;
                idbAvailable = true;
                database.onversionchange = () => {
                    database.close();
                    if (db === database) db = null;
                    idbAvailable = false;
                };
                resolve({ idbAvailable: true });
            };
            req.onerror = () => {
                db = null;
                idbAvailable = false;
                resolve({ idbAvailable: false });
            };
            req.onblocked = () => {
                db = null;
                idbAvailable = false;
                resolve({ idbAvailable: false });
            };
        } catch {
            db = null;
            idbAvailable = false;
            resolve({ idbAvailable: false });
        }
    });
}

/**
 * @param {string | number} id
 * @returns {void}
 */
export function revokePhotoUrl(id) {
    const key = normalizeId(id);
    const existing = photoUrlCache.get(key);
    if (existing) {
        URL.revokeObjectURL(existing);
        photoUrlCache.delete(key);
    }
}

/**
 * @returns {void}
 */
export function revokeAllPhotoUrls() {
    for (const url of photoUrlCache.values()) {
        URL.revokeObjectURL(url);
    }
    photoUrlCache.clear();
}

/**
 * @param {string | number} id
 * @param {Blob} blob
 * @returns {Promise<boolean>}
 */
export async function savePhotoBlob(id, blob) {
    const database = db;
    if (!idbAvailable || !database || !(blob instanceof Blob)) return false;
    const key = normalizeId(id);
    revokePhotoUrl(key);

    return new Promise((resolve) => {
        try {
            const tx = database.transaction(PHOTO_STORE, 'readwrite');
            const store = tx.objectStore(PHOTO_STORE);
            store.put({
                id: key,
                blob,
                mimeType: blob.type || 'image/jpeg',
                size: blob.size,
                updatedAt: Date.now()
            });
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
            tx.onabort = () => resolve(false);
        } catch {
            resolve(false);
        }
    });
}

/**
 * @param {string | number} id
 * @returns {Promise<Blob | null>}
 */
export async function getPhotoBlob(id) {
    const database = db;
    if (!idbAvailable || !database) return null;
    const key = normalizeId(id);
    return new Promise((resolve) => {
        try {
            const tx = database.transaction(PHOTO_STORE, 'readonly');
            const req = tx.objectStore(PHOTO_STORE).get(key);
            req.onsuccess = () => resolve(req.result?.blob instanceof Blob ? req.result.blob : null);
            req.onerror = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
}

/**
 * @param {string | number} id
 * @returns {Promise<string | null>}
 */
export async function getPhotoUrl(id) {
    const key = normalizeId(id);
    const cached = photoUrlCache.get(key);
    if (cached) return cached;
    const blob = await getPhotoBlob(key);
    if (!blob) return null;
    const existing = photoUrlCache.get(key);
    if (existing) return existing;
    const url = URL.createObjectURL(blob);
    photoUrlCache.set(key, url);
    return url;
}

/**
 * @param {string | number} id
 * @returns {Promise<boolean>}
 */
export async function deletePhoto(id) {
    const key = normalizeId(id);
    revokePhotoUrl(key);
    const database = db;
    if (!idbAvailable || !database) return false;

    return new Promise((resolve) => {
        try {
            const tx = database.transaction(PHOTO_STORE, 'readwrite');
            tx.objectStore(PHOTO_STORE).delete(key);
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
            tx.onabort = () => resolve(false);
        } catch {
            resolve(false);
        }
    });
}

/**
 * @returns {Promise<Array<{ id: string | number, blob?: Blob, size?: number }>>}
 */
export async function getAllPhotoRecords() {
    const database = db;
    if (!idbAvailable || !database) return [];
    return new Promise((resolve) => {
        try {
            const tx = database.transaction(PHOTO_STORE, 'readonly');
            const req = tx.objectStore(PHOTO_STORE).getAll();
            req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
            req.onerror = () => resolve([]);
        } catch {
            resolve([]);
        }
    });
}

/**
 * @param {Iterable<string | number>} validIds
 * @returns {Promise<number>}
 */
export async function clearUnusedPhotos(validIds) {
    const database = db;
    if (!idbAvailable || !database) return 0;
    const validSet = new Set(Array.from(validIds, normalizeId));
    const records = await getAllPhotoRecords();
    const toDelete = records.filter((r) => !validSet.has(normalizeId(r.id)));
    if (!toDelete.length) return 0;

    for (const r of toDelete) revokePhotoUrl(r.id);

    return new Promise((resolve) => {
        try {
            const tx = database.transaction(PHOTO_STORE, 'readwrite');
            const store = tx.objectStore(PHOTO_STORE);
            for (const r of toDelete) store.delete(r.id);
            tx.oncomplete = () => resolve(toDelete.length);
            tx.onerror = () => resolve(0);
        } catch {
            resolve(0);
        }
    });
}

// --- GPS STOPY VÝPRAV (IndexedDB store 'tracks' + fallback localStorage) ---
/**
 * @returns {Promise<Track[]>}
 */
export async function getAllTracks() {
    const database = db;
    if (idbAvailable && database && database.objectStoreNames.contains(TRACK_STORE)) {
        /** @type {any[]} */
        const raw = await new Promise((resolve) => {
            try {
                const tx = database.transaction(TRACK_STORE, 'readonly');
                const req = tx.objectStore(TRACK_STORE).getAll();
                req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
                req.onerror = () => resolve([]);
            } catch {
                resolve([]);
            }
        });
        return raw
            .map((t, i) => sanitizeTrack(t, Date.now() + i))
            .filter(/** @returns {t is Track} */ (t) => t !== null)
            .sort((a, b) => b.id - a.id);
    }
    const fallback = readJSON(STORAGE_TRACKS);
    if (!Array.isArray(fallback)) return [];
    return fallback
        .map((t, i) => sanitizeTrack(t, Date.now() + i))
        .filter(/** @returns {t is Track} */ (t) => t !== null)
        .sort((a, b) => b.id - a.id);
}

/**
 * @param {any} track
 * @returns {Promise<boolean>}
 */
export async function saveTrackRecord(track) {
    const clean = sanitizeTrack(track, Date.now());
    if (!clean) return false;
    const database = db;
    if (idbAvailable && database && database.objectStoreNames.contains(TRACK_STORE)) {
        return new Promise((resolve) => {
            try {
                const tx = database.transaction(TRACK_STORE, 'readwrite');
                tx.objectStore(TRACK_STORE).put(clean);
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => resolve(false);
                tx.onabort = () => resolve(false);
            } catch {
                resolve(false);
            }
        });
    }
    const all = await getAllTracks();
    const ix = all.findIndex((t) => t.id === clean.id);
    if (ix > -1) all[ix] = clean;
    else all.push(clean);
    return safeSetItem(STORAGE_TRACKS, JSON.stringify(all));
}

/**
 * @param {any[]} tracks
 * @returns {Promise<boolean>}
 */
export async function replaceAllTracks(tracks) {
    const cleaned = Array.isArray(tracks)
        ? tracks
            .map((t, i) => sanitizeTrack(t, Date.now() + i))
            .filter(/** @returns {t is Track} */ (t) => t !== null)
        : [];
    const database = db;
    if (idbAvailable && database && database.objectStoreNames.contains(TRACK_STORE)) {
        return new Promise((resolve) => {
            try {
                const tx = database.transaction(TRACK_STORE, 'readwrite');
                const store = tx.objectStore(TRACK_STORE);
                store.clear();
                for (const t of cleaned) store.put(t);
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => resolve(false);
            } catch {
                resolve(false);
            }
        });
    }
    return safeSetItem(STORAGE_TRACKS, JSON.stringify(cleaned));
}

/**
 * @param {string | number} id
 * @returns {Promise<boolean>}
 */
export async function deleteTrackRecord(id) {
    const key = normalizeId(id);
    const database = db;
    if (idbAvailable && database && database.objectStoreNames.contains(TRACK_STORE)) {
        return new Promise((resolve) => {
            try {
                const tx = database.transaction(TRACK_STORE, 'readwrite');
                tx.objectStore(TRACK_STORE).delete(key);
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => resolve(false);
            } catch {
                resolve(false);
            }
        });
    }
    const all = await getAllTracks();
    return safeSetItem(STORAGE_TRACKS, JSON.stringify(all.filter((t) => t.id !== key)));
}

// --- KONCEPT ROZJETÉ VÝPRAVY (IndexedDB store 'drafts' + localStorage fallback) ---
/**
 * @param {any} raw
 * @returns {TrackDraft | null}
 */
export function sanitizeTrackDraft(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.points)) return null;
    /** @type {TrackTuplePoint[]} */
    const points = [];
    for (const pt of raw.points) {
        const lat = Array.isArray(pt) ? pt[0] : pt?.lat;
        const lng = Array.isArray(pt) ? pt[1] : pt?.lng;
        const ts = Array.isArray(pt) ? pt[2] : pt?.t;
        const la = Number(lat);
        const ln = Number(lng);
        if (!Number.isFinite(la) || !Number.isFinite(ln) || la < -90 || la > 90 || ln < -180 || ln > 180) continue;
        const t = Number(ts);
        points.push(Number.isFinite(t) && t > 0 ? [la, ln, Math.trunc(t)] : [la, ln]);
    }
    if (!points.length) return null;

    const rawId = Number(raw.id);
    const id = Number.isFinite(rawId) && rawId > 0 ? Math.trunc(rawId) : Date.now();
    const startedAt = Number.isFinite(Number(raw.startedAt)) && Number(raw.startedAt) > 0 ? Math.trunc(Number(raw.startedAt)) : id;
    const elapsedBeforePauseMs = Number.isFinite(Number(raw.elapsedBeforePauseMs)) && Number(raw.elapsedBeforePauseMs) >= 0
        ? Math.trunc(Number(raw.elapsedBeforePauseMs))
        : 0;
    const lastResumeMs = Number.isFinite(Number(raw.lastResumeMs)) && Number(raw.lastResumeMs) > 0
        ? Math.trunc(Number(raw.lastResumeMs))
        : startedAt;
    const distanceM = Number.isFinite(Number(raw.distanceM)) && Number(raw.distanceM) >= 0
        ? Number(raw.distanceM)
        : 0;
    const updatedAt = Number.isFinite(Number(raw.updatedAt)) && Number(raw.updatedAt) > 0
        ? Math.trunc(Number(raw.updatedAt))
        : Date.now();

    return {
        key: 'activeTrack',
        id,
        startedAt,
        elapsedBeforePauseMs,
        lastResumeMs,
        paused: Boolean(raw.paused),
        points,
        distanceM,
        updatedAt,
        ...(Number(raw.swathWidthM) >= 1 && Number(raw.swathWidthM) <= 10 ? { swathWidthM: Number(raw.swathWidthM) } : {})
    };
}

/**
 * @param {ActiveTrackState} draft
 * @returns {Promise<boolean>}
 */
export async function saveTrackDraft(draft) {
    const clean = sanitizeTrackDraft({ ...draft, updatedAt: Date.now() });
    if (!clean) return false;
    const database = db;
    if (idbAvailable && database && database.objectStoreNames.contains(DRAFT_STORE)) {
        return new Promise((resolve) => {
            try {
                const tx = database.transaction(DRAFT_STORE, 'readwrite');
                tx.objectStore(DRAFT_STORE).put(clean);
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => resolve(false);
                tx.onabort = () => resolve(false);
            } catch {
                resolve(false);
            }
        });
    }
    return safeSetItem(STORAGE_TRACK_DRAFT, JSON.stringify(clean));
}

/**
 * @returns {Promise<TrackDraft | null>}
 */
export async function getTrackDraft() {
    const database = db;
    if (idbAvailable && database && database.objectStoreNames.contains(DRAFT_STORE)) {
        const raw = await new Promise((resolve) => {
            try {
                const tx = database.transaction(DRAFT_STORE, 'readonly');
                const req = tx.objectStore(DRAFT_STORE).get('activeTrack');
                req.onsuccess = () => resolve(req.result || null);
                req.onerror = () => resolve(null);
            } catch {
                resolve(null);
            }
        });
        const clean = sanitizeTrackDraft(raw);
        if (clean) return clean;
    }
    return sanitizeTrackDraft(readJSON(STORAGE_TRACK_DRAFT));
}

/**
 * @returns {Promise<boolean>}
 */
export async function clearTrackDraft() {
    try {
        if (typeof localStorage !== 'undefined') localStorage.removeItem(STORAGE_TRACK_DRAFT);
    } catch {
        // Ignorovat
    }
    const database = db;
    if (idbAvailable && database && database.objectStoreNames.contains(DRAFT_STORE)) {
        return new Promise((resolve) => {
            try {
                const tx = database.transaction(DRAFT_STORE, 'readwrite');
                tx.objectStore(DRAFT_STORE).delete('activeTrack');
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => resolve(false);
                tx.onabort = () => resolve(false);
            } catch {
                resolve(false);
            }
        });
    }
    return true;
}

// --- OFFLINE OBLASTI MAPY (IndexedDB store 'offlineRegions' + localStorage fallback) ---
/**
 * @param {any} raw
 * @returns {OfflineRegion | null}
 */
export function sanitizeOfflineRegion(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const b = raw.bounds;
    if (!b || typeof b !== 'object') return null;
    const north = Number(b.north);
    const south = Number(b.south);
    const east = Number(b.east);
    const west = Number(b.west);
    if (![north, south, east, west].every(Number.isFinite)) return null;

    const rawId = Number(raw.id);
    const id = Number.isFinite(rawId) && rawId > 0 ? Math.trunc(rawId) : Date.now();
    const urls = Array.isArray(raw.urls)
        ? raw.urls.filter((/** @type {unknown} */ u) => typeof u === 'string' && u.length > 0)
        : [];
    const tileCount = Number.isFinite(Number(raw.tileCount))
        ? Math.max(0, Math.trunc(Number(raw.tileCount)))
        : urls.length;
    const approxBytes = Number.isFinite(Number(raw.approxBytes))
        ? Math.max(0, Math.round(Number(raw.approxBytes)))
        : 0;
    const createdAt = Number.isFinite(Number(raw.createdAt)) && Number(raw.createdAt) > 0
        ? Math.trunc(Number(raw.createdAt))
        : id;

    /** @type {OfflineRegion} */
    const clean = {
        id,
        name: String(raw.name ?? 'Oblast').trim() || 'Oblast',
        layerId: String(raw.layerId ?? 'osm').trim() || 'osm',
        minZoom: Number.isFinite(Number(raw.minZoom)) ? Math.trunc(Number(raw.minZoom)) : 11,
        maxZoom: Number.isFinite(Number(raw.maxZoom)) ? Math.trunc(Number(raw.maxZoom)) : 16,
        bounds: { north, south, east, west },
        urls,
        tileCount,
        approxBytes,
        createdAt
    };
    if (typeof raw.preset === 'string' && raw.preset.trim()) {
        clean.preset = raw.preset.trim();
    }
    if (Array.isArray(raw.overlayIds)) {
        clean.overlayIds = raw.overlayIds.filter((/** @type {unknown} */ x) => typeof x === 'string' && x.length > 0);
    }
    return clean;
}

/**
 * @returns {Promise<OfflineRegion[]>}
 */
export async function getAllOfflineRegions() {
    const database = db;
    if (idbAvailable && database && database.objectStoreNames.contains(OFFLINE_REGION_STORE)) {
        /** @type {any[]} */
        const raw = await new Promise((resolve) => {
            try {
                const tx = database.transaction(OFFLINE_REGION_STORE, 'readonly');
                const req = tx.objectStore(OFFLINE_REGION_STORE).getAll();
                req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
                req.onerror = () => resolve([]);
            } catch {
                resolve([]);
            }
        });
        return raw
            .map(sanitizeOfflineRegion)
            .filter(/** @returns {r is OfflineRegion} */ (r) => r !== null)
            .sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
    }
    const fallback = readJSON(STORAGE_OFFLINE_REGIONS);
    if (!Array.isArray(fallback)) return [];
    return fallback
        .map(sanitizeOfflineRegion)
        .filter(/** @returns {r is OfflineRegion} */ (r) => r !== null)
        .sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
}

/**
 * @param {any} region
 * @returns {Promise<boolean>}
 */
export async function saveOfflineRegion(region) {
    const clean = sanitizeOfflineRegion(region);
    if (!clean) return false;
    const database = db;
    if (idbAvailable && database && database.objectStoreNames.contains(OFFLINE_REGION_STORE)) {
        return new Promise((resolve) => {
            try {
                const tx = database.transaction(OFFLINE_REGION_STORE, 'readwrite');
                tx.objectStore(OFFLINE_REGION_STORE).put(clean);
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => resolve(false);
                tx.onabort = () => resolve(false);
            } catch {
                resolve(false);
            }
        });
    }
    const all = await getAllOfflineRegions();
    const ix = all.findIndex((r) => r.id === clean.id);
    if (ix > -1) all[ix] = clean;
    else all.push(clean);
    return safeSetItem(STORAGE_OFFLINE_REGIONS, JSON.stringify(all));
}

/**
 * @param {number | string} id
 * @returns {Promise<{ deleted: boolean, removedTiles: number, preservedTiles: number }>}
 */
export async function deleteOfflineRegion(id) {
    const targetId = Number(id);
    if (!Number.isFinite(targetId)) {
        return { deleted: false, removedTiles: 0, preservedTiles: 0 };
    }
    const regions = await getAllOfflineRegions();
    const target = regions.find((r) => r.id === targetId);
    if (!target) {
        return { deleted: false, removedTiles: 0, preservedTiles: 0 };
    }

    /** @type {Set<string>} */
    const protectedUrls = new Set();
    for (const r of regions) {
        if (r.id === targetId || !Array.isArray(r.urls)) continue;
        for (const u of r.urls) protectedUrls.add(u);
    }

    let deleted = false;
    const database = db;
    if (idbAvailable && database && database.objectStoreNames.contains(OFFLINE_REGION_STORE)) {
        deleted = await new Promise((resolve) => {
            try {
                const tx = database.transaction(OFFLINE_REGION_STORE, 'readwrite');
                tx.objectStore(OFFLINE_REGION_STORE).delete(targetId);
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => resolve(false);
                tx.onabort = () => resolve(false);
            } catch {
                resolve(false);
            }
        });
    } else {
        deleted = safeSetItem(STORAGE_OFFLINE_REGIONS, JSON.stringify(regions.filter((r) => r.id !== targetId)));
    }

    let removedTiles = 0;
    let preservedTiles = 0;
    if (deleted && typeof caches !== 'undefined' && Array.isArray(target.urls) && target.urls.length) {
        try {
            const cache = await caches.open(TILE_CACHE_NAME);
            for (const url of target.urls) {
                if (protectedUrls.has(url)) {
                    preservedTiles++;
                } else if (await cache.delete(url, { ignoreVary: true })) {
                    removedTiles++;
                }
            }
        } catch {
            // Ignorovat chybu CacheStorage
        }
    }

    return { deleted, removedTiles, preservedTiles };
}

/**
 * @returns {Promise<boolean>}
 */
export async function clearAllOfflineRegions() {
    const database = db;
    try {
        if (typeof localStorage !== 'undefined') localStorage.removeItem(STORAGE_OFFLINE_REGIONS);
    } catch {
        // Ignorovat
    }
    if (idbAvailable && database && database.objectStoreNames.contains(OFFLINE_REGION_STORE)) {
        return new Promise((resolve) => {
            try {
                const tx = database.transaction(OFFLINE_REGION_STORE, 'readwrite');
                tx.objectStore(OFFLINE_REGION_STORE).clear();
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => resolve(false);
                tx.onabort = () => resolve(false);
            } catch {
                resolve(false);
            }
        });
    }
    return true;
}

/**
 * @param {Blob} blob
 * @returns {Promise<string | null>}
 */
export function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(typeof r.result === 'string' ? r.result : null);
        r.onerror = () => reject(new Error('Failed to read blob'));
        r.readAsDataURL(blob);
    });
}

/**
 * @returns {Promise<Map<number | string, string>>}
 */
export async function getAllPhotosAsDataUrls() {
    /** @type {Map<number | string, string>} */
    const map = new Map();
    const records = await getAllPhotoRecords();
    for (const rec of records) {
        if (rec?.blob instanceof Blob) {
            try {
                const dataUrl = await blobToDataUrl(rec.blob);
                if (dataUrl && isSafeImageDataUrl(dataUrl)) map.set(normalizeId(rec.id), dataUrl);
            } catch {
                // Přeskočit poškozený záznam
            }
        }
    }
    return map;
}

// Jednorázová migrace starých base64 fotek z localStorage do IndexedDB
/**
 * @param {any[]} rawFinds
 * @returns {Promise<{ finds: any[], migratedCount: number }>}
 */
export async function migrateLegacyPhotos(rawFinds) {
    if (!Array.isArray(rawFinds) || !isIndexedDbAvailable()) {
        return { finds: Array.isArray(rawFinds) ? rawFinds : [], migratedCount: 0 };
    }

    let migratedCount = 0;
    /** @type {any[]} */
    const out = [];

    for (let i = 0; i < rawFinds.length; i++) {
        const f = rawFinds[i];
        if (!f || typeof f !== 'object') continue;
        const copy = { ...f };

        if (typeof copy.image === 'string' && isSafeImageDataUrl(copy.image)) {
            const id = Number.isFinite(Number(copy.id)) && Number(copy.id) > 0
                ? Math.trunc(Number(copy.id))
                : Date.now() + i;
            copy.id = id;
            const blob = dataUrlToBlob(copy.image);
            if (blob && await savePhotoBlob(id, blob)) {
                delete copy.image;
                copy.hasPhoto = true;
                migratedCount++;
            }
        }
        out.push(copy);
    }

    return { finds: out, migratedCount };
}

/**
 * @param {Blob} file
 * @param {number} [maxDim]
 * @param {number} [quality]
 * @returns {Promise<Blob>}
 */
export function compressImageToBlob(file, maxDim = 1200, quality = 0.78) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Nelze přečíst soubor.'));
        reader.onload = () => {
            const dataUrl = typeof reader.result === 'string' ? reader.result : '';
            if (!dataUrl) {
                reject(new Error('Tento formát fotky nelze načíst.'));
                return;
            }
            const img = new Image();
            img.onerror = () => reject(new Error('Tento formát fotky nelze načíst.'));
            img.onload = () => {
                const canvas = document.createElement('canvas');
                const ctx = canvas.getContext('2d');
                if (!ctx) {
                    reject(new Error('Komprese fotky selhala.'));
                    return;
                }
                let w = img.width;
                let h = img.height;
                if (w > maxDim || h > maxDim) {
                    const k = maxDim / Math.max(w, h);
                    w = Math.round(w * k);
                    h = Math.round(h * k);
                }
                canvas.width = w;
                canvas.height = h;
                ctx.drawImage(img, 0, 0, w, h);
                canvas.toBlob(
                    (blob) => {
                        if (blob) resolve(blob);
                        else reject(new Error('Komprese fotky selhala.'));
                    },
                    'image/jpeg',
                    quality
                );
            };
            img.src = dataUrl;
        };
        reader.readAsDataURL(file);
    });
}

/**
 * @param {string} key
 * @param {string} value
 * @returns {boolean}
 */
export function safeSetItem(key, value) {
    try {
        localStorage.setItem(key, value);
        return true;
    } catch {
        return false;
    }
}

/**
 * @param {string} key
 * @returns {any}
 */
export function readJSON(key) {
    try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : null;
    } catch {
        return null;
    }
}

/**
 * @returns {Promise<StorageStats>}
 */
export async function getStorageStats() {
    let localChars = 0;
    try {
        for (let k = 0; k < localStorage.length; k++) {
            const key = localStorage.key(k);
            if (!key) continue;
            localChars += key.length + (localStorage.getItem(key) || '').length;
        }
    } catch {
        localChars = 0;
    }
    const localBytes = localChars * 2;
    const records = await getAllPhotoRecords();
    const photoCount = records.length;
    const photoBytes = records.reduce((sum, r) => sum + (r.size || r.blob?.size || 0), 0);
    const tracks = await getAllTracks();
    const regions = await getAllOfflineRegions();

    /** @type {number | null} */
    let quotaBytes = null;
    /** @type {number | null} */
    let usageBytes = null;
    try {
        if (navigator.storage?.estimate) {
            const est = await navigator.storage.estimate();
            quotaBytes = typeof est.quota === 'number' && Number.isFinite(est.quota) ? est.quota : null;
            usageBytes = typeof est.usage === 'number' && Number.isFinite(est.usage) ? est.usage : null;
        }
    } catch {
        // Ignorovat
    }

    return {
        localChars,
        localBytes,
        localLimitChars: 5 * 1024 * 1024,
        photoCount,
        photoBytes,
        trackCount: tracks.length,
        offlineRegionCount: regions.length,
        quotaBytes,
        usageBytes,
        idbAvailable: isIndexedDbAvailable()
    };
}

/**
 * @param {any} raw
 * @param {number} fallbackId
 * @returns {FieldPolygon | null}
 */
function sanitizePolygonRecord(raw, fallbackId) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.points)) return null;
    /** @type {[number, number][]} */
    const points = [];
    for (const pt of raw.points) {
        const lat = Array.isArray(pt) ? Number(pt[0]) : Number(pt?.lat);
        const lng = Array.isArray(pt) ? Number(pt[1]) : Number(pt?.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) continue;
        points.push([Number(lat.toFixed(6)), Number(lng.toFixed(6))]);
    }
    if (points.length < 3) return null;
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
        updatedAt,
        ...sanitizeFieldExtras(raw)
    };
}

/**
 * @returns {Promise<FieldPolygon[]>}
 */
export async function getAllPolygons() {
    const database = db;
    if (idbAvailable && database && database.objectStoreNames.contains(POLYGON_STORE)) {
        /** @type {any[]} */
        const raw = await new Promise((resolve) => {
            try {
                const tx = database.transaction(POLYGON_STORE, 'readonly');
                const req = tx.objectStore(POLYGON_STORE).getAll();
                req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
                req.onerror = () => resolve([]);
            } catch {
                resolve([]);
            }
        });
        return raw
            .map((p, i) => sanitizePolygonRecord(p, Date.now() + i))
            .filter(/** @returns {p is FieldPolygon} */ (p) => p !== null)
            .sort((a, b) => b.id - a.id);
    }
    const fallback = readJSON(STORAGE_POLYGONS);
    if (!Array.isArray(fallback)) return [];
    return fallback
        .map((p, i) => sanitizePolygonRecord(p, Date.now() + i))
        .filter(/** @returns {p is FieldPolygon} */ (p) => p !== null)
        .sort((a, b) => b.id - a.id);
}

/**
 * @param {any} polygon
 * @returns {Promise<boolean>}
 */
export async function savePolygonRecord(polygon) {
    const clean = sanitizePolygonRecord(polygon, Date.now());
    if (!clean) return false;
    const database = db;
    if (idbAvailable && database && database.objectStoreNames.contains(POLYGON_STORE)) {
        return new Promise((resolve) => {
            try {
                const tx = database.transaction(POLYGON_STORE, 'readwrite');
                tx.objectStore(POLYGON_STORE).put(clean);
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => resolve(false);
                tx.onabort = () => resolve(false);
            } catch {
                resolve(false);
            }
        });
    }
    const all = await getAllPolygons();
    const ix = all.findIndex((p) => p.id === clean.id);
    if (ix > -1) all[ix] = clean;
    else all.push(clean);
    return safeSetItem(STORAGE_POLYGONS, JSON.stringify(all));
}

/**
 * @param {any[]} polygons
 * @returns {Promise<boolean>}
 */
export async function replaceAllPolygons(polygons) {
    const cleaned = Array.isArray(polygons)
        ? polygons
            .map((p, i) => sanitizePolygonRecord(p, Date.now() + i))
            .filter(/** @returns {p is FieldPolygon} */ (p) => p !== null)
        : [];
    const database = db;
    if (idbAvailable && database && database.objectStoreNames.contains(POLYGON_STORE)) {
        return new Promise((resolve) => {
            try {
                const tx = database.transaction(POLYGON_STORE, 'readwrite');
                const store = tx.objectStore(POLYGON_STORE);
                store.clear();
                for (const p of cleaned) store.put(p);
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => resolve(false);
            } catch {
                resolve(false);
            }
        });
    }
    return safeSetItem(STORAGE_POLYGONS, JSON.stringify(cleaned));
}

/**
 * @param {string | number} id
 * @returns {Promise<boolean>}
 */
export async function deletePolygonRecord(id) {
    const key = normalizeId(id);
    const database = db;
    if (idbAvailable && database && database.objectStoreNames.contains(POLYGON_STORE)) {
        return new Promise((resolve) => {
            try {
                const tx = database.transaction(POLYGON_STORE, 'readwrite');
                tx.objectStore(POLYGON_STORE).delete(key);
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => resolve(false);
            } catch {
                resolve(false);
            }
        });
    }
    const all = await getAllPolygons();
    return safeSetItem(STORAGE_POLYGONS, JSON.stringify(all.filter((p) => p.id !== key)));
}


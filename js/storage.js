// Správa úložiště: IndexedDB v2 pro fotografie (Blob) a GPS trasy výprav + localStorage pro metadata

import { STORAGE_TRACKS } from './data.js';
import { dataUrlToBlob, isSafeImageDataUrl, sanitizeTrack } from './io.js';

const DB_NAME = 'lovecVltavinuDB';
const DB_VERSION = 2;
const PHOTO_STORE = 'photos';
const TRACK_STORE = 'tracks';

let db = null;
let idbAvailable = false;
const photoUrlCache = new Map();

function normalizeId(id) {
    const num = Number(id);
    return Number.isFinite(num) ? num : String(id);
}

export function isIndexedDbAvailable() {
    return idbAvailable && db !== null;
}

export async function initStorage() {
    if (db) return { idbAvailable };
    if (typeof indexedDB === 'undefined') {
        idbAvailable = false;
        return { idbAvailable: false };
    }

    return new Promise((resolve) => {
        try {
            const req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = (e) => {
                const database = e.target.result;
                if (!database.objectStoreNames.contains(PHOTO_STORE)) {
                    database.createObjectStore(PHOTO_STORE, { keyPath: 'id' });
                }
                if (!database.objectStoreNames.contains(TRACK_STORE)) {
                    database.createObjectStore(TRACK_STORE, { keyPath: 'id' });
                }
            };
            req.onsuccess = (e) => {
                db = e.target.result;
                idbAvailable = true;
                db.onversionchange = () => {
                    db?.close();
                    db = null;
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

export function revokePhotoUrl(id) {
    const key = normalizeId(id);
    const existing = photoUrlCache.get(key);
    if (existing) {
        URL.revokeObjectURL(existing);
        photoUrlCache.delete(key);
    }
}

export function revokeAllPhotoUrls() {
    for (const url of photoUrlCache.values()) {
        URL.revokeObjectURL(url);
    }
    photoUrlCache.clear();
}

export async function savePhotoBlob(id, blob) {
    if (!isIndexedDbAvailable() || !(blob instanceof Blob)) return false;
    const key = normalizeId(id);
    revokePhotoUrl(key);

    return new Promise((resolve) => {
        try {
            const tx = db.transaction(PHOTO_STORE, 'readwrite');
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

export async function getPhotoBlob(id) {
    if (!isIndexedDbAvailable()) return null;
    const key = normalizeId(id);
    return new Promise((resolve) => {
        try {
            const tx = db.transaction(PHOTO_STORE, 'readonly');
            const req = tx.objectStore(PHOTO_STORE).get(key);
            req.onsuccess = () => resolve(req.result?.blob || null);
            req.onerror = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
}

export async function getPhotoUrl(id) {
    const key = normalizeId(id);
    if (photoUrlCache.has(key)) return photoUrlCache.get(key);
    const blob = await getPhotoBlob(key);
    if (!blob) return null;
    if (photoUrlCache.has(key)) return photoUrlCache.get(key);
    const url = URL.createObjectURL(blob);
    photoUrlCache.set(key, url);
    return url;
}

export async function deletePhoto(id) {
    const key = normalizeId(id);
    revokePhotoUrl(key);
    if (!isIndexedDbAvailable()) return false;

    return new Promise((resolve) => {
        try {
            const tx = db.transaction(PHOTO_STORE, 'readwrite');
            tx.objectStore(PHOTO_STORE).delete(key);
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
            tx.onabort = () => resolve(false);
        } catch {
            resolve(false);
        }
    });
}

export async function getAllPhotoRecords() {
    if (!isIndexedDbAvailable()) return [];
    return new Promise((resolve) => {
        try {
            const tx = db.transaction(PHOTO_STORE, 'readonly');
            const req = tx.objectStore(PHOTO_STORE).getAll();
            req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
            req.onerror = () => resolve([]);
        } catch {
            resolve([]);
        }
    });
}

export async function clearUnusedPhotos(validIds) {
    if (!isIndexedDbAvailable()) return 0;
    const validSet = new Set(Array.from(validIds, normalizeId));
    const records = await getAllPhotoRecords();
    const toDelete = records.filter((r) => !validSet.has(normalizeId(r.id)));
    if (!toDelete.length) return 0;

    for (const r of toDelete) revokePhotoUrl(r.id);

    return new Promise((resolve) => {
        try {
            const tx = db.transaction(PHOTO_STORE, 'readwrite');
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
export async function getAllTracks() {
    if (isIndexedDbAvailable() && db.objectStoreNames.contains(TRACK_STORE)) {
        const raw = await new Promise((resolve) => {
            try {
                const tx = db.transaction(TRACK_STORE, 'readonly');
                const req = tx.objectStore(TRACK_STORE).getAll();
                req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
                req.onerror = () => resolve([]);
            } catch {
                resolve([]);
            }
        });
        return raw.map((t, i) => sanitizeTrack(t, Date.now() + i)).filter(Boolean).sort((a, b) => b.id - a.id);
    }
    const fallback = readJSON(STORAGE_TRACKS);
    if (!Array.isArray(fallback)) return [];
    return fallback.map((t, i) => sanitizeTrack(t, Date.now() + i)).filter(Boolean).sort((a, b) => b.id - a.id);
}

export async function saveTrackRecord(track) {
    const clean = sanitizeTrack(track, Date.now());
    if (!clean) return false;
    if (isIndexedDbAvailable() && db.objectStoreNames.contains(TRACK_STORE)) {
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(TRACK_STORE, 'readwrite');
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

export async function replaceAllTracks(tracks) {
    const cleaned = Array.isArray(tracks)
        ? tracks.map((t, i) => sanitizeTrack(t, Date.now() + i)).filter(Boolean)
        : [];
    if (isIndexedDbAvailable() && db.objectStoreNames.contains(TRACK_STORE)) {
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(TRACK_STORE, 'readwrite');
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

export async function deleteTrackRecord(id) {
    const key = normalizeId(id);
    if (isIndexedDbAvailable() && db.objectStoreNames.contains(TRACK_STORE)) {
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(TRACK_STORE, 'readwrite');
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

export function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = () => reject(new Error('Failed to read blob'));
        r.readAsDataURL(blob);
    });
}

export async function getAllPhotosAsDataUrls() {
    const map = new Map();
    const records = await getAllPhotoRecords();
    for (const rec of records) {
        if (rec?.blob instanceof Blob) {
            try {
                const dataUrl = await blobToDataUrl(rec.blob);
                if (isSafeImageDataUrl(dataUrl)) map.set(normalizeId(rec.id), dataUrl);
            } catch {
                // Přeskočit poškozený záznam
            }
        }
    }
    return map;
}

// Jednorázová migrace starých base64 fotek z localStorage do IndexedDB
export async function migrateLegacyPhotos(rawFinds) {
    if (!Array.isArray(rawFinds) || !isIndexedDbAvailable()) {
        return { finds: Array.isArray(rawFinds) ? rawFinds : [], migratedCount: 0 };
    }

    let migratedCount = 0;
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

export function compressImageToBlob(file, maxDim = 1200, quality = 0.78) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Nelze přečíst soubor.'));
        reader.onload = (e) => {
            const img = new Image();
            img.onerror = () => reject(new Error('Tento formát fotky nelze načíst.'));
            img.onload = () => {
                const canvas = document.createElement('canvas');
                const ctx = canvas.getContext('2d');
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
            img.src = e.target.result;
        };
        reader.readAsDataURL(file);
    });
}

export function safeSetItem(key, value) {
    try {
        localStorage.setItem(key, value);
        return true;
    } catch {
        return false;
    }
}

export function readJSON(key) {
    try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : null;
    } catch {
        return null;
    }
}

export async function getStorageStats() {
    let localChars = 0;
    try {
        for (let k = 0; k < localStorage.length; k++) {
            const key = localStorage.key(k);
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

    let quotaBytes = null;
    let usageBytes = null;
    try {
        if (navigator.storage?.estimate) {
            const est = await navigator.storage.estimate();
            quotaBytes = Number.isFinite(est.quota) ? est.quota : null;
            usageBytes = Number.isFinite(est.usage) ? est.usage : null;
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
        quotaBytes,
        usageBytes,
        idbAvailable: isIndexedDbAvailable()
    };
}

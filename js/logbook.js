// @ts-check
// Zápisník nálezů, fotky v IndexedDB, seznam výprav a záloha / import / GPX (Tier 3)

import { DEFAULT_SITES, STORAGE_FINDS, STORAGE_PRIVATE_SITES, STORAGE_SITE_META, STORAGE_SITES } from './data.js';
import { openCatalogCardModal } from './card.js';
import { buildMapyCzUrl, fmtCoord, fmtDist, fmtDuration } from './geo.js';
import { vibrate } from './haptics.js';
import {
    buildBackupObject,
    buildCsv,
    buildGpx,
    dataUrlToBlob,
    esc,
    isSafeImageDataUrl,
    mergeBackupCollections,
    normalizeSearchText,
    parseBackupPayload,
    parseGpx,
    sanitizeFind,
    sanitizePolygon,
    sanitizeSiteMetaMap
} from './io.js';
import {
    clearUnusedPhotos,
    compressImageToBlob,
    deletePhoto,
    deleteTrackRecord,
    getAllPhotosAsDataUrls,
    getAllPolygons,
    getAllTracks,
    getPhotoBlob,
    getPhotoUrl,
    getStorageStats,
    isIndexedDbAvailable,
    readJSON,
    replaceAllPolygons,
    replaceAllTracks,
    safeSetItem,
    savePhotoBlob,
    saveTrackRecord
} from './storage.js';
import {
    DEFAULT_MAP_CENTER,
    byId,
    callAction,
    clearUnsavedChanges,
    downloadBlob,
    emit,
    iconSvg,
    imgEl,
    inputEl,
    markUnsavedChange,
    on,
    parseWeight,
    registerAction,
    resolveNearestSiteLabel,
    selectEl,
    state,
    textareaEl,
    toast,
    toastWithAction
} from './state.js';
import { closeModals, openModal, showAlert, showConfirm } from './dialogs.js';
import { createBackupZip, extractBackupZip } from './zip.js';

const MAX_PHOTOS_PER_FIND = 5;
/** @type {Record<string, string>} */
const PHOTO_ROLE_LABELS = {
    insitu: 'In situ (na místě)',
    surface: 'Povrch / skulptace',
    backlight: 'Proti světlu',
    scale: 'S měřítkem',
    other: 'Jiná'
};

/** @type {number | null} */
let editingFindId = null;
/**
 * @typedef {{
 *   photoId: string | null,
 *   legacyKey?: string | number | null,
 *   blob: Blob | null,
 *   url: string | null,
 *   ownObjectUrl?: boolean,
 *   role: PhotoRole
 * }} PendingPhotoDraft
 */
/** @type {PendingPhotoDraft[]} */
let pendingPhotos = [];
/** @type {Array<string | number>} */
let removedPhotoKeys = [];
let activeLocSource = 'gps';
let logbookSubTab = 'finds';
let logbookViewMode = 'list';
let logbookRenderSeq = 0;
let logbookInitialized = false;
/** @type {GpxParseResult | null} */
let pendingGpxImport = null;

const today = () => new Date().toISOString().slice(0, 10);

/**
 * @returns {void}
 */
export function revokePendingPreview() {
    for (const item of pendingPhotos) {
        if (item.ownObjectUrl && item.url) {
            URL.revokeObjectURL(item.url);
        }
    }
    pendingPhotos = [];
    removedPhotoKeys = [];
}

/**
 * @returns {void}
 */
export function loadFinds() {
    const raw = readJSON(STORAGE_FINDS);
    if (!Array.isArray(raw)) {
        state.finds = [];
        return;
    }
    /** @type {Set<number>} */
    const usedIds = new Set();
    /** @type {Find[]} */
    const cleaned = [];
    raw.forEach((item, ix) => {
        const { find } = sanitizeFind(item, Date.now() + ix);
        if (!find) return;
        while (usedIds.has(find.id)) find.id++;
        usedIds.add(find.id);
        if (!isIndexedDbAvailable() && isSafeImageDataUrl(item?.image)) {
            find.image = item.image;
            find.hasPhoto = true;
        }
        cleaned.push(find);
    });
    state.finds = cleaned;
}

/**
 * @param {Find[]} nextFinds
 * @returns {Promise<boolean>}
 */
export async function saveFinds(nextFinds) {
    if (!safeSetItem(STORAGE_FINDS, JSON.stringify(nextFinds))) {
        await showAlert({
            title: 'Plná paměť',
            message: 'Uložení metadat do prohlížeče se nezdařilo – paměť localStorage je plná.\n\nStáhněte zálohu a uvolněte místo.',
            tone: 'danger'
        });
        return false;
    }
    state.finds = nextFinds;
    emit('finds:changed');
    await renderLogbook();
    return true;
}

/**
 * Rychlé uložení nálezu (Položka 14 – Rychlý špendlík).
 * @param {Find} find
 * @returns {Promise<boolean>}
 */
export async function quickSaveFind(find) {
    const nextFinds = state.finds.slice();
    nextFinds.push(find);
    const ok = await saveFinds(nextFinds);
    if (ok) markUnsavedChange();
    return ok;
}

/**
 * @param {string} type
 * @returns {void}
 */
export function toggleLocationSource(type) {
    activeLocSource = type;
    const btnGps = byId('btn-loc-gps');
    const btnCross = byId('btn-loc-cross');
    if (!btnGps || !btnCross) return;
    const activeClasses = ['bg-white', 'dark:bg-gray-700', 'text-emerald-700', 'dark:text-emerald-400', 'shadow'];
    const inactiveClasses = ['text-gray-500', 'dark:text-gray-400'];
    const [onEl, offEl] = type === 'gps' ? [btnGps, btnCross] : [btnCross, btnGps];
    onEl.classList.add(...activeClasses);
    onEl.classList.remove(...inactiveClasses);
    offEl.classList.remove(...activeClasses);
    offEl.classList.add(...inactiveClasses);
    updateLocationPreview();
}

/**
 * @returns {void}
 */
export function updateLocationPreview() {
    const statusEl = byId('location-status');
    if (!statusEl || !byId('add-modal')?.classList.contains('open')) return;
    const base = 'text-[10px] text-center mb-3 p-1.5 rounded font-mono ';

    if (editingFindId) {
        const f = state.finds.find((x) => x.id === editingFindId);
        statusEl.innerText = f ? `Uložená poloha: ${fmtCoord(f.lat, f.lng)}` : '';
        statusEl.className = base + 'bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-gray-300';
    } else if (activeLocSource === 'gps') {
        if (state.userMarker) {
            const ll = state.userMarker.getLatLng();
            const acc = state.userAccuracy ? ` (±${Math.round(state.userAccuracy)} m)` : '';
            statusEl.innerText = `GPS (Poloha): ${fmtCoord(ll.lat, ll.lng)}${acc}`;
            statusEl.className = base + 'bg-sky-100 dark:bg-sky-950/70 text-sky-700 dark:text-sky-300';
        } else {
            statusEl.innerText = 'Čekám na GPS... (Nebo přepněte na Kříž)';
            statusEl.className = base + 'bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 animate-pulse';
        }
    } else {
        const c = state.map ? state.map.getCenter() : DEFAULT_MAP_CENTER;
        statusEl.innerText = `Kříž (Mapa): ${fmtCoord(c.lat, c.lng)}`;
        statusEl.className = base + 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300';
    }
}

/** @type {Array<{ value: PhotoRole, label: string }>} */
const PHOTO_ROLE_OPTIONS = [
    { value: 'insitu', label: 'In situ (na místě)' },
    { value: 'surface', label: 'Povrch / skulptace' },
    { value: 'backlight', label: 'Proti světlu' },
    { value: 'scale', label: 'Měřítko' },
    { value: 'other', label: 'Jiné' }
];

/**
 * @param {unknown} raw
 * @returns {PhotoRole}
 */
function normalizePhotoRole(raw) {
    const s = String(raw ?? '').trim().toLowerCase();
    if (s === 'insitu' || s.includes('situ') || s.includes('místě')) return 'insitu';
    if (s === 'surface' || s.includes('povrch') || s.includes('skulpt')) return 'surface';
    if (s === 'backlight' || s.includes('světl') || s.includes('prosvíc')) return 'backlight';
    if (s === 'scale' || s.includes('měřítk')) return 'scale';
    return 'other';
}

/**
 * @param {string} id
 * @returns {{ ok: boolean, value: number | null }}
 */
function parseOptionalDimensionMm(id) {
    const raw = (inputEl(id)?.value || '').trim().replace(',', '.');
    if (!raw) return { ok: true, value: null };
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0 || n > 1000) return { ok: false, value: null };
    return { ok: true, value: Math.round(n * 10) / 10 };
}

/**
 * Vykreslí náhledy až 5 fotek s rolí a tlačítky Hlavní / Odebrat v modálu nálezu.
 * @returns {void}
 */
function renderPendingPhotosList() {
    const listEl = byId('find-photos-list');
    const placeholder = byId('photo-placeholder');
    const removeBtn = byId('btn-remove-photo');
    if (removeBtn) removeBtn.classList.add('hidden');
    if (!listEl) return;

    if (!pendingPhotos.length) {
        listEl.innerHTML = '<img id="photo-preview" alt="" class="hidden">';
        if (placeholder) placeholder.classList.remove('hidden');
        return;
    }

    if (placeholder) placeholder.classList.remove('hidden');
    listEl.innerHTML = pendingPhotos.map((item, idx) => {
        const imgTag = item.url
            ? `<img ${idx === 0 ? 'id="photo-preview"' : ''} src="${esc(item.url)}" alt="Fotka ${idx + 1}" class="w-12 h-12 rounded-lg object-cover shrink-0 border">`
            : `<div class="w-12 h-12 rounded-lg bg-gray-100 dark:bg-gray-800 border flex items-center justify-center text-gray-400 shrink-0">${iconSvg('image', 'icon w-5 h-5')}</div>`;
        const roleOpts = PHOTO_ROLE_OPTIONS.map((opt) =>
            `<option value="${opt.value}"${item.role === opt.value ? ' selected' : ''}>${esc(opt.label)}</option>`
        ).join('');
        const primaryCtrl = idx === 0
            ? '<span class="px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 text-[10px] font-bold shrink-0">Hlavní</span>'
            : `<button type="button" data-photo-promote="${idx}" class="px-2 py-1 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[11px] font-bold shrink-0" title="Nastavit jako hlavní">Hlavní</button>`;
        return `
        <div class="surface-card p-2 rounded-xl flex items-center gap-2" data-photo-slot="${idx}">
            ${imgTag}
            <select data-photo-role="${idx}" class="field-input text-xs py-1 flex-1 min-w-0" aria-label="Role fotky ${idx + 1}">${roleOpts}</select>
            ${primaryCtrl}
            <button type="button" data-photo-remove="${idx}" class="px-2 py-1 rounded bg-red-50 dark:bg-red-950/50 text-red-600 dark:text-red-400 text-[11px] font-bold shrink-0" aria-label="Odebrat fotku ${idx + 1}">Odebrat</button>
        </div>`;
    }).join('');
}

/**
 * Naplní výběr výpravy (#find-track-id) pro spárování nálezu s výpravou.
 * @param {number | null | undefined} selectedTrackId
 * @returns {void}
 */
function populateFindTrackSelect(selectedTrackId) {
    const trackSel = selectEl('find-track-id');
    if (!trackSel) return;

    /** @type {string[]} */
    const opts = ['<option value="">Bez přiřazené výpravy</option>'];
    if (state.activeTrack) {
        opts.push(`<option value="${state.activeTrack.id}">Aktivní výprava (právě probíhá)</option>`);
    }
    for (const t of state.tracks) {
        if (state.activeTrack && t.id === state.activeTrack.id) continue;
        opts.push(`<option value="${t.id}">${esc(t.name)} (${esc(t.date)})</option>`);
    }
    trackSel.innerHTML = opts.join('');

    if (selectedTrackId && Array.from(trackSel.options).some((o) => o.value === String(selectedTrackId))) {
        trackSel.value = String(selectedTrackId);
    } else if (!editingFindId && state.activeTrack) {
        trackSel.value = String(state.activeTrack.id);
    } else {
        trackSel.value = '';
    }
}

/**
 * @param {number | null} [id]
 * @param {'gps' | 'cross' | null} [source] odkud vzít polohu nového nálezu
 * @returns {Promise<void>}
 */
export async function openAddModal(id = null, source = null) {
    const f = id ? state.finds.find((x) => x.id === id) || null : null;
    if (id && !f) return;

    revokePendingPreview();
    editingFindId = f ? f.id : null;

    const titleEl = byId('add-modal-title');
    if (titleEl) titleEl.innerText = f ? 'Upravit nález' : 'Zaevidovat nález';

    const nameInput = inputEl('find-name');
    const weightInput = inputEl('find-weight');
    const stateSelect = selectEl('find-state');
    const colorSelect = selectEl('find-color');
    const shapeInput = inputEl('find-shape');
    const lenInput = inputEl('find-length');
    const widInput = inputEl('find-width');
    const thkInput = inputEl('find-thickness');
    const damageSelect = selectEl('find-damage');
    const tagsInput = inputEl('find-tags');
    const noteArea = textareaEl('find-note');
    const photoInput = inputEl('find-photo');

    if (nameInput) nameInput.value = f?.customName || '';
    if (weightInput) weightInput.value = f?.weight || '';
    if (stateSelect) stateSelect.value = f?.state || 'Celotvar';
    if (colorSelect) colorSelect.value = f?.color || 'Lahvově zelená';
    if (shapeInput) shapeInput.value = f?.shape || '';
    if (lenInput) lenInput.value = f?.lengthMm ? String(f.lengthMm) : '';
    if (widInput) widInput.value = f?.widthMm ? String(f.widthMm) : '';
    if (thkInput) thkInput.value = f?.thicknessMm ? String(f.thicknessMm) : '';
    if (damageSelect) damageSelect.value = f?.damageGrade || '';
    if (tagsInput) tagsInput.value = Array.isArray(f?.tags) ? f.tags.join(', ') : '';
    if (noteArea) noteArea.value = f?.note || '';
    if (photoInput) photoInput.value = '';
    renderPendingPhotosList();
    populateFindTrackSelect(f ? f.trackId : null);

    byId('loc-source-toggle')?.classList.toggle('hidden', Boolean(f));
    byId('btn-delete-find')?.classList.toggle('hidden', !f);

    openModal(byId('add-modal'), '#find-name');
    // Kdo si GPS sám vypnul, míří křížem.
    toggleLocationSource(source || (!state.userMarker && state.gpsUserStopped ? 'cross' : 'gps'));

    const loadTargetId = editingFindId;
    if (f && Array.isArray(f.photos) && f.photos.length) {
        /** @type {PendingPhotoDraft[]} */
        const loaded = [];
        for (const p of f.photos.slice(0, MAX_PHOTOS_PER_FIND)) {
            const url = await getPhotoUrl(p.photoId)
                || (p === f.photos[0] ? await getPhotoUrl(f.id) : null)
                || (isSafeImageDataUrl(f.image) && p === f.photos[0] ? f.image || null : null);
            loaded.push({
                photoId: p.photoId,
                legacyKey: null,
                blob: null,
                url,
                ownObjectUrl: false,
                role: normalizePhotoRole(p.role)
            });
        }
        if (editingFindId === loadTargetId) {
            pendingPhotos = loaded;
            renderPendingPhotosList();
        }
    } else if (f && f.hasPhoto) {
        const legacyBlob = isIndexedDbAvailable() ? await getPhotoBlob(f.id) : null;
        const fallbackDataUrl = !legacyBlob && isSafeImageDataUrl(f.image) ? f.image || null : null;
        const blobToUse = legacyBlob || (fallbackDataUrl ? dataUrlToBlob(fallbackDataUrl) : null);
        const url = blobToUse ? URL.createObjectURL(blobToUse) : (fallbackDataUrl || await getPhotoUrl(f.id));
        if (url && editingFindId === loadTargetId) {
            pendingPhotos = [{
                photoId: `${f.id}_legacy`,
                legacyKey: f.id,
                blob: blobToUse,
                url,
                ownObjectUrl: Boolean(blobToUse),
                role: 'insitu'
            }];
            renderPendingPhotosList();
        }
    }

    if (!f && source !== 'cross' && !state.userMarker && !state.gpsUserStopped) {
        callAction('tracker:locateUser', false, false);
    }
}

/**
 * @returns {void}
 */
export function removeSelectedPhoto() {
    for (const item of pendingPhotos) {
        if (item.photoId) removedPhotoKeys.push(item.photoId);
        if (item.legacyKey !== undefined && item.legacyKey !== null) removedPhotoKeys.push(item.legacyKey);
        if (item.ownObjectUrl && item.url) URL.revokeObjectURL(item.url);
    }
    pendingPhotos = [];
    const photoInput = inputEl('find-photo');
    if (photoInput) photoInput.value = '';
    renderPendingPhotosList();
}

/**
 * @param {HTMLInputElement} input
 * @returns {Promise<void>}
 */
export async function handlePhotoSelected(input) {
    const files = Array.from(input.files || []);
    input.value = '';
    if (!files.length) return;

    const remaining = MAX_PHOTOS_PER_FIND - pendingPhotos.length;
    if (remaining <= 0) {
        toast(`Maximální počet je ${MAX_PHOTOS_PER_FIND} fotek na nález.`);
        return;
    }

    const batch = files.slice(0, remaining);
    if (files.length > remaining) {
        toast(`Limit je ${MAX_PHOTOS_PER_FIND} fotek – uloženo prvních ${MAX_PHOTOS_PER_FIND}.`);
    }

    for (const file of batch) {
        try {
            const blob = await compressImageToBlob(file, 1200, 0.78);
            const url = URL.createObjectURL(blob);
            const defaultRole = PHOTO_ROLE_OPTIONS[pendingPhotos.length]?.value || 'other';
            pendingPhotos.push({
                photoId: null,
                legacyKey: null,
                blob,
                url,
                ownObjectUrl: true,
                role: defaultRole
            });
        } catch (err) {
            toast(err?.message || 'Tento formát fotky nelze načíst.');
        }
    }
    renderPendingPhotosList();
}

/**
 * @param {number} idx
 * @returns {void}
 */
function handlePhotoSlotRemove(idx) {
    if (idx < 0 || idx >= pendingPhotos.length) return;
    const [removed] = pendingPhotos.splice(idx, 1);
    if (removed) {
        if (removed.photoId) removedPhotoKeys.push(removed.photoId);
        if (removed.legacyKey !== undefined && removed.legacyKey !== null) removedPhotoKeys.push(removed.legacyKey);
        if (removed.ownObjectUrl && removed.url) URL.revokeObjectURL(removed.url);
    }
    renderPendingPhotosList();
}

/**
 * @param {number} idx
 * @returns {void}
 */
function handlePhotoSlotPromote(idx) {
    if (idx <= 0 || idx >= pendingPhotos.length) return;
    const [slot] = pendingPhotos.splice(idx, 1);
    if (slot) pendingPhotos.unshift(slot);
    renderPendingPhotosList();
}

/**
 * @returns {Promise<void>}
 */
export async function confirmAddFind() {
    const name = (inputEl('find-name')?.value || '').trim() || 'Nález';
    const weight = (inputEl('find-weight')?.value || '').trim().replace(',', '.');
    const findState = selectEl('find-state')?.value || 'Celotvar';
    const color = selectEl('find-color')?.value || 'Lahvově zelená';
    const shape = (inputEl('find-shape')?.value || '').trim();
    const damageGrade = (selectEl('find-damage')?.value || '').trim();
    const tags = Array.from(new Set(
        (inputEl('find-tags')?.value || '').split(',').map((s) => s.trim()).filter(Boolean)
    ));
    const note = (textareaEl('find-note')?.value || '').trim();

    const lenRes = parseOptionalDimensionMm('find-length');
    const widRes = parseOptionalDimensionMm('find-width');
    const thkRes = parseOptionalDimensionMm('find-thickness');
    if (!lenRes.ok || !widRes.ok || !thkRes.ok) {
        toast('Neplatný rozměr: délka, šířka i tloušťka musí být kladné číslo 0,1–1000 mm.', 3500);
        inputEl('find-length')?.focus();
        return;
    }

    const rawTrackVal = selectEl('find-track-id')?.value || '';
    const parsedTrackId = Number(rawTrackVal);
    const trackId = Number.isFinite(parsedTrackId) && parsedTrackId > 0 ? Math.trunc(parsedTrackId) : null;
    const nextFinds = state.finds.slice();

    let targetId = editingFindId;

    if (editingFindId) {
        const ix = nextFinds.findIndex((f) => f.id === editingFindId);
        if (ix === -1) return;
        const updatedFind = {
            ...nextFinds[ix],
            customName: name,
            weight,
            state: findState,
            color,
            shape,
            note,
            nearestSite: nextFinds[ix].nearestSite || resolveNearestSiteLabel(nextFinds[ix].lat, nextFinds[ix].lng),
            hasPhoto: pendingPhotos.length > 0,
            trackId,
            needsDetails: false,
            updatedAt: Date.now()
        };
        if (lenRes.value !== null) updatedFind.lengthMm = lenRes.value; else delete updatedFind.lengthMm;
        if (widRes.value !== null) updatedFind.widthMm = widRes.value; else delete updatedFind.widthMm;
        if (thkRes.value !== null) updatedFind.thicknessMm = thkRes.value; else delete updatedFind.thicknessMm;
        if (damageGrade) updatedFind.damageGrade = damageGrade; else delete updatedFind.damageGrade;
        if (tags.length) updatedFind.tags = tags; else delete updatedFind.tags;
        nextFinds[ix] = updatedFind;
    } else {
        let lat;
        let lng;
        if (activeLocSource === 'gps' && state.userMarker) {
            ({ lat, lng } = state.userMarker.getLatLng());
        } else {
            if (activeLocSource === 'gps') {
                const useCross = await showConfirm({
                    title: 'GPS zatím nedostupná',
                    message: 'GPS poloha zatím není k dispozici. Uložit nález na střed mapy (kříž)?',
                    confirmLabel: 'Použít střed mapy'
                });
                if (!useCross) return;
            }
            if (!state.map) callAction('map:init');
            ({ lat, lng } = state.map ? state.map.getCenter() : DEFAULT_MAP_CENTER);
        }
        const now = new Date();
        let newId = now.getTime();
        while (nextFinds.some((f) => f.id === newId)) newId++;
        targetId = newId;
        /** @type {Find} */
        const createdFind = {
            id: newId,
            date: now.toLocaleDateString('cs-CZ'),
            lat,
            lng,
            accuracy: (activeLocSource === 'gps' && state.userMarker && state.userAccuracy !== null && Number.isFinite(state.userAccuracy))
                ? Math.round(state.userAccuracy)
                : null,
            customName: name,
            weight,
            state: findState,
            color,
            shape,
            note,
            nearestSite: resolveNearestSiteLabel(lat, lng),
            hasPhoto: pendingPhotos.length > 0,
            trackId,
            needsDetails: false,
            updatedAt: now.getTime()
        };
        if (lenRes.value !== null) createdFind.lengthMm = lenRes.value;
        if (widRes.value !== null) createdFind.widthMm = widRes.value;
        if (thkRes.value !== null) createdFind.thicknessMm = thkRes.value;
        if (damageGrade) createdFind.damageGrade = damageGrade;
        if (tags.length) createdFind.tags = tags;
        nextFinds.push(createdFind);
    }

    if (targetId === null) return;

    /** @type {FindPhotoRef[]} */
    const savedPhotos = [];
    /** @type {Set<string | number>} */
    const keysToDeleteAfterSave = new Set(removedPhotoKeys);
    const idbOk = isIndexedDbAvailable();
    const saveStamp = Date.now().toString(36);
    /** @type {string | null} */
    let firstInlineFallback = null;

    for (let idx = 0; idx < pendingPhotos.length && idx < MAX_PHOTOS_PER_FIND; idx++) {
        const slot = pendingPhotos[idx];
        const pid = (slot.photoId && String(slot.photoId).includes('_'))
            ? slot.photoId
            : `${targetId}_p${idx}_${saveStamp}`;

        if (slot.blob) {
            if (idbOk) {
                const ok = await savePhotoBlob(pid, slot.blob);
                if (!ok) {
                    await showAlert({ title: 'Chyba úložiště', message: 'Uložení fotky do IndexedDB se nezdařilo.', tone: 'danger' });
                    return;
                }
            } else if (idx === 0) {
                const blobToRead = slot.blob;
                firstInlineFallback = await new Promise((resolve) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
                    reader.onerror = () => resolve(null);
                    reader.readAsDataURL(blobToRead);
                });
            }
        }
        if (slot.legacyKey !== undefined && slot.legacyKey !== null && slot.legacyKey !== pid) {
            keysToDeleteAfterSave.add(slot.legacyKey);
        }
        savedPhotos.push({
            photoId: pid,
            role: slot.role,
            createdAt: Date.now() + idx
        });
    }

    const savedIx = nextFinds.findIndex((f) => f.id === targetId);
    if (savedIx > -1) {
        if (savedPhotos.length) {
            nextFinds[savedIx].photos = savedPhotos;
            nextFinds[savedIx].hasPhoto = true;
            if (idbOk) delete nextFinds[savedIx].image;
            else if (firstInlineFallback) nextFinds[savedIx].image = firstInlineFallback;
        } else {
            delete nextFinds[savedIx].photos;
            delete nextFinds[savedIx].image;
            nextFinds[savedIx].hasPhoto = false;
            if (editingFindId) keysToDeleteAfterSave.add(targetId);
        }
    }

    const wasEditing = Boolean(editingFindId);
    if (!await saveFinds(nextFinds)) {
        if (!wasEditing) {
            for (const p of savedPhotos) await deletePhoto(p.photoId);
        }
        return;
    }

    if (idbOk) {
        const activePids = new Set(savedPhotos.map((p) => p.photoId));
        for (const key of keysToDeleteAfterSave) {
            if (!activePids.has(String(key))) {
                await deletePhoto(key);
            }
        }
    }

    closeModals();
    vibrate(20, state.appSettings.hapticsEnabled !== false);
    toast(wasEditing ? 'Nález upraven.' : 'Nález uložen.');
    markUnsavedChange();
}

/** @type {{ timerId: number, cleanup: () => Promise<void> } | null} */
let pendingFindDeleteCommit = null;

/**
 * @returns {Promise<void>}
 */
async function flushPendingFindDeleteCleanup() {
    if (!pendingFindDeleteCommit) return;
    const job = pendingFindDeleteCommit;
    pendingFindDeleteCommit = null;
    window.clearTimeout(job.timerId);
    await job.cleanup();
}

/**
 * @param {number} id
 * @returns {Promise<void>}
 */
export async function deleteFind(id) {
    if (!id) return;
    const target = state.finds.find((f) => f.id === id);
    if (!target) return;
    const okConfirm = await showConfirm({
        title: 'Smazat nález?',
        message: 'Opravdu smazat tento nález?',
        confirmLabel: 'Smazat',
        danger: true
    });
    if (!okConfirm) return;

    await flushPendingFindDeleteCleanup();

    const snapshot = {
        ...target,
        photos: Array.isArray(target.photos) ? target.photos.map((p) => ({ ...p })) : undefined,
        tags: Array.isArray(target.tags) ? target.tags.slice() : undefined
    };
    /** @type {Array<string | number>} */
    const keysToDelete = [id];
    if (Array.isArray(target.photos)) {
        for (const p of target.photos) {
            if (p.photoId) keysToDelete.push(p.photoId);
        }
    }

    const prev = state.finds.slice();
    const ok = await saveFinds(prev.filter((f) => f.id !== id));
    if (!ok) return;

    await updateStorageIndicator();
    closeModals();
    markUnsavedChange();

    const commitCleanup = async () => {
        for (const key of keysToDelete) {
            await deletePhoto(key);
        }
        await updateStorageIndicator();
    };

    const timerId = window.setTimeout(() => {
        if (pendingFindDeleteCommit && pendingFindDeleteCommit.timerId === timerId) {
            pendingFindDeleteCommit = null;
            void commitCleanup();
        }
    }, 4850);

    pendingFindDeleteCommit = { timerId, cleanup: commitCleanup };

    toastWithAction('Nález smazán.', 'Zpět', async () => {
        if (pendingFindDeleteCommit && pendingFindDeleteCommit.timerId === timerId) {
            window.clearTimeout(timerId);
            pendingFindDeleteCommit = null;
        }
        const restored = state.finds.slice();
        if (!restored.some((f) => f.id === snapshot.id)) {
            restored.push(snapshot);
        }
        await saveFinds(restored);
        await updateStorageIndicator();
        toast('Nález obnoven.', 1800);
    }, 5000);
}

/**
 * @returns {Promise<void>}
 */
export async function deleteCurrentFind() {
    if (editingFindId) await deleteFind(editingFindId);
}

/**
 * @param {number | null} id
 * @returns {void}
 */
export function showFindOnMap(id) {
    if (id === null) return;
    const f = state.finds.find((x) => x.id === id);
    if (!f) return;
    closeModals();
    callAction('nav:switchTab', 'map');
    window.setTimeout(() => state.map?.setView([f.lat, f.lng], 18), 150);
}

/**
 * @param {string} subTab
 * @returns {void}
 */
export function setLogbookSubTab(subTab) {
    logbookSubTab = subTab;
    document.querySelectorAll('[data-logbook-tab]').forEach((btn) => {
        if (btn instanceof HTMLElement) {
            const active = btn.dataset.logbookTab === subTab;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-selected', active ? 'true' : 'false');
        }
    });
    byId('logbook-section-finds')?.classList.toggle('hidden', subTab !== 'finds');
    byId('logbook-section-tracks')?.classList.toggle('hidden', subTab !== 'tracks');
    byId('logbook-section-stats')?.classList.toggle('hidden', subTab !== 'stats');
    byId('logbook-view-toggle')?.classList.toggle('hidden', subTab !== 'finds');

    if (subTab === 'tracks') renderTracksList();
    else if (subTab === 'stats') callAction('stats:render');
}

/**
 * @param {number} bytes
 * @returns {string}
 */
function fmtSizeMB(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0,0 MB';
    return (bytes / (1024 * 1024)).toFixed(1).replace('.', ',') + ' MB';
}

/**
 * @returns {Promise<void>}
 */
export async function updateStorageIndicator() {
    const stats = await getStorageStats();
    const el = byId('storage-indicator');
    if (!el) return;
    const localPercent = Math.min(100, Math.round((stats.localChars / stats.localLimitChars) * 100));

    if (stats.idbAvailable) {
        const freeBytes = stats.quotaBytes && stats.usageBytes !== null
            ? Math.max(0, stats.quotaBytes - stats.usageBytes)
            : null;
        const freePart = freeBytes !== null ? ` • volné místo ~${Math.round(freeBytes / (1024 * 1024))} MB` : '';
        el.innerText = `IndexedDB: ${stats.photoCount} fotek (${fmtSizeMB(stats.photoBytes)}) • localStorage: ${localPercent}%${freePart}`;
        el.className = localPercent > 80
            ? 'text-[10px] font-mono text-right mb-3 text-red-500 font-bold'
            : 'text-[10px] font-mono text-right mb-3 text-gray-500 dark:text-gray-400';
    } else {
        el.innerText = `Využití paměti: ${localPercent}% (IndexedDB nedostupné)`;
        el.className = localPercent > 80
            ? 'text-[10px] font-mono text-right mb-3 text-red-500 font-bold'
            : 'text-[10px] font-mono text-right mb-3 text-gray-500 dark:text-gray-400';
    }
}

/**
 * @param {string} mode
 * @returns {void}
 */
export function setLogbookView(mode) {
    logbookViewMode = mode;
    const onCls = 'p-2 rounded-lg bg-emerald-600 text-white text-xs';
    const offCls = 'p-2 rounded-lg bg-gray-200 dark:bg-gray-800 text-gray-600 dark:text-gray-300 text-xs';
    const btnList = byId('btn-view-list');
    const btnGallery = byId('btn-view-gallery');
    if (btnList) btnList.className = mode === 'list' ? onCls : offCls;
    if (btnGallery) btnGallery.className = mode === 'gallery' ? onCls : offCls;
    renderLogbook();
}

/**
 * @returns {void}
 */
function populateTagFilterSelect() {
    const sel = selectEl('find-tag-filter');
    if (!sel) return;
    const prev = sel.value || 'all';
    /** @type {Set<string>} */
    const tagsSet = new Set();
    if (!state.appSettings.privateMode) {
        for (const f of state.finds) {
            if (Array.isArray(f.tags)) {
                for (const t of f.tags) {
                    if (t && String(t).trim()) tagsSet.add(String(t).trim());
                }
            }
        }
    }
    const sortedTags = Array.from(tagsSet).sort((a, b) => a.localeCompare(b, 'cs'));
    sel.innerHTML = [
        '<option value="all">Všechny štítky</option>',
        ...sortedTags.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`)
    ].join('');
    sel.value = sortedTags.includes(prev) ? prev : 'all';
}

/** Ukazovat jen nálezy, u kterých chybí detaily. */
let onlyDrafts = false;

/** @returns {void} */
function renderDraftsBanner() {
    const el = byId('finds-drafts');
    if (!el) return;
    const n = state.appSettings.privateMode ? 0 : state.finds.filter((f) => f.needsDetails).length;
    if (!n) onlyDrafts = false;
    el.classList.toggle('hidden', !n);
    const label = byId('finds-drafts-text');
    if (label) label.textContent = `${n} ${n === 1 ? 'nález čeká' : (n < 5 ? 'nálezy čekají' : 'nálezů čeká')} na doplnění`;
    const btn = byId('btn-finds-drafts');
    if (btn) {
        btn.textContent = onlyDrafts ? 'Zobrazit všechny' : 'Ukázat jen je';
        btn.setAttribute('aria-pressed', String(onlyDrafts));
    }
}

/**
 * @returns {Find[]}
 */
export function getFilteredSortedFinds() {
    if (state.appSettings.privateMode) return [];
    const q = normalizeSearchText(inputEl('find-search-input')?.value || '');
    const stateFilter = selectEl('find-state-filter')?.value || 'all';
    const tagFilter = selectEl('find-tag-filter')?.value || 'all';
    const sortBy = selectEl('find-sort-select')?.value || 'newest';

    const list = state.finds.filter((f) => {
        if (stateFilter !== 'all' && f.state !== stateFilter) return false;
        if (tagFilter !== 'all' && (!Array.isArray(f.tags) || !f.tags.includes(tagFilter))) return false;
        if (onlyDrafts && !f.needsDetails) return false;
        if (!q) return true;
        const nearest = f.nearestSite || resolveNearestSiteLabel(f.lat, f.lng);
        const tagStr = Array.isArray(f.tags) ? f.tags.join(' ') : '';
        const hay = normalizeSearchText(`${f.customName || ''} ${f.note || ''} ${f.shape || ''} ${f.color || ''} ${f.state || ''} ${f.damageGrade || ''} ${tagStr} ${nearest}`);
        return hay.includes(q);
    });

    if (sortBy === 'heaviest') {
        list.sort((a, b) => parseWeight(b.weight) - parseWeight(a.weight) || b.id - a.id);
    } else {
        list.sort((a, b) => b.id - a.id);
    }
    return list;
}

/**
 * @returns {Promise<void>}
 */
export async function renderLogbook() {
    const seq = ++logbookRenderSeq;
    callAction('home:updateSummary');
    populateTagFilterSelect();

    const filterBar = byId('find-filter-bar');
    if (filterBar) filterBar.classList.toggle('hidden', state.finds.length === 0 || state.appSettings.privateMode);

    renderDraftsBanner();

    const l = byId('logbook-list');
    if (!l) return;

    if (state.appSettings.privateMode) {
        l.className = 'space-y-2.5 pb-20';
        l.innerHTML = '<div class="text-center opacity-60 py-10 text-sm">Soukromý režim aktivní – nálezy jsou skryty.</div>';
        if (logbookSubTab === 'tracks') renderTracksList();
        if (logbookSubTab === 'stats') callAction('stats:render');
        await updateStorageIndicator();
        return;
    }

    const filtered = getFilteredSortedFinds();

    const emptyMsg = state.finds.length === 0
        ? `<div class="col-span-3 text-center opacity-65 py-10">Zatím žádné nálezy.<br><span class="text-xs">Přidejte je na mapě tlačítkem ${iconSvg('plus', 'icon inline')}.</span></div>`
        : '<div class="col-span-3 text-center opacity-65 py-8 text-sm">Žádný nález neodpovídá filtru.</div>';

    if (logbookViewMode === 'list') {
        l.className = 'space-y-2.5 pb-20';
        l.innerHTML = filtered.length ? filtered.map((i) => {
            const nearest = i.nearestSite || resolveNearestSiteLabel(i.lat, i.lng);
            const nearestChip = nearest
                ? `<span class="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/50 px-1.5 py-0.5 rounded">${iconSvg('map-pin', 'icon w-2.5 h-2.5')}${esc(nearest)}</span>`
                : '';
            const draftBadge = i.needsDetails
                ? '<span class="inline-flex items-center gap-1 text-[10px] font-bold text-amber-800 dark:text-amber-300 bg-amber-100 dark:bg-amber-950/60 px-1.5 py-0.5 rounded">Doplnit detaily</span>'
                : '';
            const linkedTrack = i.trackId ? state.tracks.find((t) => t.id === i.trackId) : null;
            const trackChip = linkedTrack
                ? `<span class="inline-flex items-center gap-1 text-[10px] font-medium text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/50 px-1.5 py-0.5 rounded">${iconSvg('route', 'icon w-2.5 h-2.5')}${esc(linkedTrack.name)}</span>`
                : '';
            const dimsPresent = [i.lengthMm, i.widthMm, i.thicknessMm].some((v) => v !== null && v !== undefined);
            const dimsChip = dimsPresent
                ? `<span class="inline-flex items-center text-[10px] font-mono tabular-nums text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-gray-800 px-1.5 py-0.5 rounded">${i.lengthMm ?? '–'} × ${i.widthMm ?? '–'} × ${i.thicknessMm ?? '–'} mm</span>`
                : '';
            const damageChip = i.damageGrade
                ? `<span class="inline-flex items-center text-[10px] font-medium text-purple-800 dark:text-purple-300 bg-purple-50 dark:bg-purple-950/50 px-1.5 py-0.5 rounded">${esc(i.damageGrade)}</span>`
                : '';
            const tagsChips = Array.isArray(i.tags) && i.tags.length
                ? i.tags.map((t) => `<span class="inline-flex items-center text-[10px] font-semibold text-teal-800 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/50 px-1.5 py-0.5 rounded">#${esc(t)}</span>`).join('')
                : '';
            const chipsHtml = (nearestChip || draftBadge || trackChip || dimsChip || damageChip || tagsChips)
                ? `<div class="flex items-center gap-1.5 flex-wrap mt-1.5">${draftBadge}${dimsChip}${damageChip}${nearestChip}${trackChip}${tagsChips}</div>`
                : '';
            const hasAnyPhoto = Boolean(i.hasPhoto || (Array.isArray(i.photos) && i.photos.length));
            const thumb = hasAnyPhoto
                ? `<button type="button" data-find-action="lightbox" data-id="${i.id}" class="w-16 h-16 bg-gray-100 dark:bg-gray-800 rounded-lg border mr-3 flex items-center justify-center text-gray-300 shrink-0 overflow-hidden relative cursor-pointer" title="Zvětšit fotku">${iconSvg('image', 'icon w-6 h-6')}<img data-photo-id="${i.id}" alt="" class="absolute inset-0 w-full h-full object-cover hidden"></button>`
                : `<div class="w-16 h-16 bg-gray-100 dark:bg-gray-800 rounded-lg mr-3 flex items-center justify-center text-gray-300 dark:text-gray-600 shrink-0">${iconSvg('gem', 'icon w-6 h-6')}</div>`;
            const meta = [i.weight ? esc(i.weight) + 'g' : '-', esc(i.state), esc(i.color), i.shape ? esc(i.shape) : ''].filter(Boolean).join(' • ');
            return `
            <div class="surface-card p-3.5 rounded-xl flex justify-between items-start">
                <div class="flex items-start w-full min-w-0">
                    ${thumb}
                    <div class="w-full min-w-0">
                        <div class="flex justify-between gap-2">
                            <div class="font-bold text-emerald-800 dark:text-emerald-400 truncate">${esc(i.customName || 'Nález')}</div>
                            <div class="text-xs text-gray-400 shrink-0 tabular-nums">${esc(i.date)}</div>
                        </div>
                        <div class="text-xs font-bold text-gray-800 dark:text-white mt-0.5 tabular-nums">${meta}</div>
                        <div class="text-xs opacity-75 mt-1 italic line-clamp-2">${esc(i.note || 'Bez poznámky')}</div>
                        ${chipsHtml}
                        <div class="text-[10px] text-sky-600 dark:text-sky-400 mt-1.5 font-mono tabular-nums flex items-center gap-2 flex-wrap">
                            <span>GPS: ${fmtCoord(i.lat, i.lng)}${i.accuracy ? ' ±' + Math.round(i.accuracy) + 'm' : ''}</span>
                            <a href="${buildMapyCzUrl(i.lat, i.lng)}" target="_blank" rel="noopener noreferrer" class="underline font-semibold">Mapy.cz</a>
                        </div>
                    </div>
                </div>
                <div class="flex flex-col gap-1.5 ml-2 shrink-0">
                    <button type="button" data-find-action="map" data-id="${i.id}" class="text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 w-8 h-8 rounded-lg flex items-center justify-center" title="Ukázat na mapě" aria-label="Ukázat na mapě">${iconSvg('crosshairs')}</button>
                    <button type="button" data-find-action="card" data-id="${i.id}" class="text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 w-8 h-8 rounded-lg flex items-center justify-center text-[10px] font-bold" title="Sbírková karta PNG" aria-label="Sbírková karta">Karta</button>
                    <button type="button" data-find-action="edit" data-id="${i.id}" class="text-sky-600 dark:text-sky-400 bg-sky-50 dark:bg-sky-950/40 w-8 h-8 rounded-lg flex items-center justify-center" title="Upravit" aria-label="Upravit">${iconSvg('edit')}</button>
                    <button type="button" data-find-action="delete" data-id="${i.id}" class="text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 w-8 h-8 rounded-lg flex items-center justify-center" title="Smazat" aria-label="Smazat">${iconSvg('trash')}</button>
                </div>
            </div>`;
        }).join('') : emptyMsg;
    } else {
        l.className = 'grid grid-cols-3 gap-2 pb-20';
        l.innerHTML = filtered.length ? filtered.map((i) => {
            const hasAnyPhoto = Boolean(i.hasPhoto || (Array.isArray(i.photos) && i.photos.length));
            const action = hasAnyPhoto ? 'lightbox' : 'edit';
            const media = hasAnyPhoto
                ? `<div class="w-full h-full flex items-center justify-center text-gray-300 dark:text-gray-600 relative">${iconSvg('gem', 'icon w-7 h-7')}<img data-photo-id="${i.id}" alt="" class="absolute inset-0 w-full h-full object-cover hidden"></div>`
                : `<div class="w-full h-full flex items-center justify-center text-gray-300 dark:text-gray-600">${iconSvg('gem', 'icon w-7 h-7')}</div>`;
            return `
            <div data-find-action="${action}" data-id="${i.id}" class="relative aspect-square rounded-xl overflow-hidden surface-card cursor-pointer">
                ${media}
                <div class="absolute bottom-0 left-0 w-full bg-black/65 p-1 text-[10px] text-white truncate text-center tabular-nums">
                    ${esc(i.weight ? i.weight + 'g' : (i.customName || 'Nález'))}
                </div>
            </div>`;
        }).join('') : emptyMsg;
    }

    if (logbookSubTab === 'tracks') renderTracksList();
    if (logbookSubTab === 'stats') callAction('stats:render');

    await updateStorageIndicator();

    const withPhotos = filtered.filter((f) => f.hasPhoto || (Array.isArray(f.photos) && f.photos.length > 0));
    await Promise.all(withPhotos.map(async (f) => {
        const primaryKey = Array.isArray(f.photos) && f.photos.length ? f.photos[0].photoId : f.id;
        const url = await getPhotoUrl(primaryKey)
            || await getPhotoUrl(f.id)
            || (isSafeImageDataUrl(f.image) ? f.image || null : null);
        if (seq !== logbookRenderSeq || !url) return;
        const targetImg = l.querySelector(`img[data-photo-id="${f.id}"]`);
        if (targetImg instanceof HTMLImageElement) {
            targetImg.src = url;
            targetImg.classList.remove('hidden');
        }
    }));
}

/**
 * @returns {void}
 */
export function renderTracksList() {
    const container = byId('tracks-list');
    if (!container) return;

    if (state.appSettings.privateMode) {
        container.innerHTML = '<div class="text-center opacity-60 py-10 text-sm">Soukromý režim aktivní – výpravy jsou skryty.</div>';
        return;
    }

    const searchQ = normalizeSearchText(inputEl('track-search-input')?.value || '');
    const list = searchQ
        ? state.tracks.filter((t) => normalizeSearchText(`${t.name} ${t.nearestSite || ''} ${t.date}`).includes(searchQ))
        : state.tracks;

    if (!list.length) {
        container.innerHTML = '<div class="text-center opacity-60 py-10 text-sm">Zatím žádné uložené výpravy.<br><span class="text-xs">Spusťte stopaře na mapě při hledání na poli nebo importujte GPX.</span></div>';
        return;
    }

    container.innerHTML = list.map((t) => {
        const visIcon = t.visibleOnMap !== false ? 'eye' : 'eye-off';
        const visClass = t.visibleOnMap !== false
            ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/50'
            : 'text-gray-500 bg-gray-100 dark:bg-gray-800';
        const linkedFindsCount = state.finds.filter((f) => f.trackId === t.id).length || t.findsCount || 0;
        const findsWord = linkedFindsCount === 1 ? 'vltavín' : (linkedFindsCount >= 2 && linkedFindsCount <= 4 ? 'vltavíny' : 'vltavínů');
        const gpxBadge = t.source === 'gpx_import'
            ? '<span class="ml-1.5 px-1.5 py-0.5 rounded bg-sky-100 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 text-[10px] font-bold">GPX</span>'
            : '';
        const findsBadge = `<span class="ml-1.5 px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[10px] font-bold tabular-nums">${linkedFindsCount} ${findsWord}</span>`;
        return `
        <div class="surface-card p-3.5 rounded-xl flex justify-between items-center gap-3">
            <div class="min-w-0">
                <div class="font-bold text-sm text-gray-800 dark:text-white truncate">${esc(t.name)}${findsBadge}${gpxBadge}</div>
                <div class="text-xs text-gray-500 dark:text-gray-400 mt-0.5 tabular-nums">
                    ${esc(t.date)} • <strong class="text-emerald-700 dark:text-emerald-400">${fmtDist(t.distanceM)}</strong> • ${fmtDuration(t.durationSec)} • <strong class="text-amber-700 dark:text-amber-300">${linkedFindsCount} ${findsWord}</strong> • ${t.points.length} bodů
                </div>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
                <button type="button" data-track-action="toggle-vis" data-id="${t.id}" class="${visClass} w-8 h-8 rounded-lg flex items-center justify-center" title="Zobrazit/skrýt stopu na mapě" aria-label="Zobrazit nebo skrýt stopu">${iconSvg(visIcon)}</button>
                <button type="button" data-track-action="zoom" data-id="${t.id}" class="text-sky-600 dark:text-sky-400 bg-sky-50 dark:bg-sky-950/40 w-8 h-8 rounded-lg flex items-center justify-center" title="Ukázat trasu na mapě" aria-label="Ukázat trasu na mapě">${iconSvg('map-pin')}</button>
                <button type="button" data-track-action="gpx" data-id="${t.id}" class="text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 w-8 h-8 rounded-lg flex items-center justify-center" title="Exportovat trasu do GPX" aria-label="Exportovat trasu do GPX">${iconSvg('download')}</button>
                <button type="button" data-track-action="delete" data-id="${t.id}" class="text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 w-8 h-8 rounded-lg flex items-center justify-center" title="Smazat výpravu" aria-label="Smazat výpravu">${iconSvg('trash')}</button>
            </div>
        </div>`;
    }).join('');
}

/**
 * @param {string} action
 * @param {number} id
 * @returns {Promise<void>}
 */
export async function handleTrackAction(action, id) {
    const t = state.tracks.find((x) => x.id === id);
    if (!t) return;

    if (action === 'toggle-vis') {
        t.visibleOnMap = t.visibleOnMap === false;
        await saveTrackRecord(t);
        state.tracks = await getAllTracks();
        emit('tracks:changed');
        renderTracksList();
        toast(t.visibleOnMap ? 'Stopa zobrazena na mapě.' : 'Stopa skryta z mapy.', 1400);
    } else if (action === 'zoom') {
        if (t.visibleOnMap === false) {
            t.visibleOnMap = true;
            await saveTrackRecord(t);
            state.tracks = await getAllTracks();
            emit('tracks:changed');
        }
        callAction('nav:switchTab', 'map');
        /** @type {[number, number][]} */
        const latLngs = t.points.map((p) => [p[0], p[1]]);
        window.setTimeout(() => {
            state.map?.invalidateSize();
            state.map?.fitBounds(latLngs, { padding: [45, 45], maxZoom: 17 });
        }, 150);
    } else if (action === 'gpx') {
        const gpx = buildGpx([], [t]);
        downloadBlob(gpx, 'application/gpx+xml', `vyprava_${t.id}.gpx`);
    } else if (action === 'delete') {
        const ok = await showConfirm({
            title: 'Smazat výpravu?',
            message: `Opravdu smazat výpravu „${t.name}“?`,
            confirmLabel: 'Smazat',
            danger: true
        });
        if (!ok) return;
        const snapshot = {
            ...t,
            points: t.points.map((p) => /** @type {TrackTuplePoint} */ (p.slice()))
        };
        await deleteTrackRecord(id);
        state.tracks = await getAllTracks();
        emit('tracks:changed');
        callAction('home:updateSummary');
        renderTracksList();
        toastWithAction('Výprava smazána.', 'Zpět', async () => {
            await saveTrackRecord(snapshot);
            state.tracks = await getAllTracks();
            emit('tracks:changed');
            callAction('home:updateSummary');
            renderTracksList();
            toast('Výprava obnovena.', 1800);
        }, 5000);
    }
}

/**
 * @param {HTMLInputElement} input
 * @returns {void}
 */
export function handleGpxSelected(input) {
    const file = input.files && input.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (e) => {
        input.value = '';
        const text = typeof e.target?.result === 'string' ? e.target.result : '';
        const parsed = parseGpx(text);
        if (!parsed.tracks.length && !parsed.waypoints.length) {
            await showAlert({
                title: 'Neplatný GPX soubor',
                message: 'Vybraný soubor neobsahuje žádné platné GPX trasy (<trk>/<rte> s alespoň 2 body) ani body (<wpt>).',
                tone: 'danger'
            });
            return;
        }
        pendingGpxImport = parsed;
        const summaryEl = byId('gpx-preview-summary');
        const listEl = byId('gpx-preview-list');
        if (summaryEl) {
            summaryEl.textContent = `Nalezeno ${parsed.tracks.length} tras a ${parsed.waypoints.length} bodů (<wpt>).`;
        }
        if (listEl) {
            /** @type {string[]} */
            const rows = [];
            for (const tr of parsed.tracks) {
                rows.push(`<div class="p-2 rounded-lg surface-card text-xs"><strong>Trasa:</strong> ${esc(tr.name)} (${tr.points.length} b., ${fmtDist(tr.distanceM)})</div>`);
            }
            for (const w of parsed.waypoints) {
                rows.push(`<div class="p-2 rounded-lg surface-card text-xs"><strong>Bod:</strong> ${esc(w.name)}${w.desc ? ' – ' + esc(w.desc) : ''}</div>`);
            }
            listEl.innerHTML = rows.join('');
        }
        const targetWrap = byId('gpx-wpt-target-wrap');
        if (targetWrap) targetWrap.classList.toggle('hidden', parsed.waypoints.length === 0);
        openModal(byId('gpx-preview-modal'));
    };
    reader.readAsText(file);
}

/**
 * @returns {Promise<void>}
 */
export async function confirmGpxImport() {
    const data = pendingGpxImport;
    pendingGpxImport = null;
    if (!data) {
        closeModals();
        return;
    }

    for (const tr of data.tracks) {
        await saveTrackRecord(tr);
    }
    state.tracks = await getAllTracks();

    const targetSel = selectEl('gpx-wpt-target')?.value || 'finds';
    if (data.waypoints.length > 0) {
        if (targetSel === 'sites') {
            callAction(
                'sites:addPrivateBatch',
                data.waypoints.map((w) => ({
                    name: w.name,
                    short: w.desc || 'Importováno z GPX',
                    lat: w.lat,
                    lng: w.lng,
                    type: /** @type {SiteType} */ ('safe'),
                    isPrivate: true
                }))
            );
        } else {
            const nextFinds = state.finds.slice();
            let baseId = Date.now();
            for (const w of data.waypoints) {
                while (nextFinds.some((f) => f.id === baseId)) baseId++;
                const tMs = w.timeIso ? Date.parse(w.timeIso) : NaN;
                const dStr = Number.isFinite(tMs) ? new Date(tMs).toLocaleDateString('cs-CZ') : new Date(baseId).toLocaleDateString('cs-CZ');
                nextFinds.push({
                    id: baseId++,
                    date: dStr,
                    lat: w.lat,
                    lng: w.lng,
                    accuracy: null,
                    customName: w.name || 'GPX bod',
                    weight: '',
                    state: 'Celotvar',
                    color: 'Lahvově zelená',
                    shape: '',
                    note: w.desc || '',
                    nearestSite: resolveNearestSiteLabel(w.lat, w.lng),
                    hasPhoto: false,
                    trackId: data.tracks[0]?.id ?? null,
                    needsDetails: false
                });
            }
            await saveFinds(nextFinds);
        }
    }

    closeModals();
    emit('tracks:changed');
    emit('finds:changed');
    renderTracksList();
    await renderLogbook();
    markUnsavedChange();
    toast(`GPX importováno (${data.tracks.length} tras, ${data.waypoints.length} bodů).`);
}

/**
 * @param {boolean} [includePhotos]
 * @returns {Promise<void>}
 */
export async function exportData(includePhotos = true) {
    const photoDataUrls = includePhotos ? await getAllPhotosAsDataUrls() : null;
    const payload = buildBackupObject({
        sites: state.sites,
        privateSites: state.privateSites,
        finds: state.finds,
        tracks: state.tracks,
        polygons: state.polygons,
        siteMeta: state.siteMeta,
        photoDataUrls,
        includeSites: true
    });
    const suffix = includePhotos ? 'zaloha' : 'zaloha_bez_fotek';
    downloadBlob(JSON.stringify(payload), 'application/json', `vltaviny_${suffix}_${today()}.json`);
    clearUnsavedChanges();
}

/**
 * @returns {void}
 */
export function openCsvExportModal() {
    const chk = inputEl('csv-include-coords');
    if (chk) chk.checked = false;
    openModal(byId('csv-export-modal'), '#btn-csv-confirm');
}

/**
 * @returns {Promise<void>}
 */
export async function confirmExportCsv() {
    if (!state.finds.length) {
        closeModals();
        await showAlert({ title: 'Žádné nálezy', message: 'V zápisníku zatím nemáte žádné nálezy k exportu.', tone: 'warn' });
        return;
    }
    const chk = inputEl('csv-include-coords');
    const includeCoords = Boolean(chk?.checked) && !state.appSettings.privateMode;
    const csv = buildCsv(state.finds, {
        includeCoords,
        privateMode: state.appSettings.privateMode
    });
    downloadBlob(csv, 'text/csv;charset=utf-8', `vltaviny_nalezy_${today()}.csv`);
    closeModals();
    toast(includeCoords ? 'CSV exportováno (včetně GPS).' : 'CSV exportováno (bez GPS souřadnic).');
}

/**
 * @returns {void}
 */
export function exportGPX() {
    if (!state.finds.length && !state.tracks.length) {
        toast('Zatím nemáte žádné nálezy ani výpravy k exportu.');
        return;
    }
    const gpx = buildGpx(state.finds, state.tracks);
    downloadBlob(gpx, 'application/gpx+xml', `vltaviny_export_${today()}.gpx`);
}

/**
 * Posbírá data a fotky pro zálohu (společné pro ZIP archiv i automatickou zálohu).
 * @returns {Promise<{ payload: ReturnType<typeof buildBackupObject>, photos: Record<string, Blob> }>}
 */
export async function collectBackupParts() {
    const payload = buildBackupObject({
        sites: state.sites,
        privateSites: state.privateSites,
        finds: state.finds,
        tracks: state.tracks,
        polygons: state.polygons,
        siteMeta: state.siteMeta,
        photoDataUrls: null,
        includeSites: true
    });

    /** @type {Record<string, Blob>} */
    const photos = {};
    /** @type {Set<string | number>} */
    const neededPhotoKeys = new Set();
    for (const f of state.finds) {
        if (Array.isArray(f.photos) && f.photos.length) {
            for (const p of f.photos) {
                if (p.photoId) neededPhotoKeys.add(p.photoId);
            }
        } else if (f.hasPhoto) {
            neededPhotoKeys.add(f.id);
        }
        if (isSafeImageDataUrl(f.image)) {
            const b = dataUrlToBlob(f.image);
            if (b) photos[String(f.id)] = b;
        }
    }

    for (const key of neededPhotoKeys) {
        const blob = await getPhotoBlob(key);
        if (blob) {
            photos[String(key)] = blob;
        }
    }
    return { payload, photos };
}

/**
 * Sestaví bajty kompletního ZIP archivu (`data.json` + `photos/*.jpg` + `tracks/*.gpx`).
 * @returns {Promise<Uint8Array>}
 */
export async function buildZipBytes() {
    const { payload, photos } = await collectBackupParts();

    /** @type {Record<string, string>} */
    const tracksGpx = {};
    state.tracks.forEach((t, idx) => {
        if (Array.isArray(t.points) && t.points.length >= 2) {
            tracksGpx[`track_${idx + 1}_${t.id}.gpx`] = buildGpx([], [t]);
        }
    });

    return createBackupZip({ dataObj: payload, photos, tracksGpx });
}

/**
 * @returns {Promise<void>}
 */
export async function exportZip() {
    try {
        const bytes = await buildZipBytes();
        downloadBlob(new Uint8Array(bytes), 'application/zip', `lovec_vltavinu_${today()}.zip`);
        clearUnsavedChanges();
        toast('Kompletní ZIP archiv zálohy byl vytvořen.');
    } catch (err) {
        await showAlert({
            title: 'Chyba exportu ZIP',
            message: err instanceof Error ? err.message : 'Vytvoření ZIP archivu se nezdařilo.',
            tone: 'danger'
        });
    }
}

/** @type {{ parsed: BackupPayload, zipPhotoBlobs: Record<string, Blob> } | null} */
let pendingImportData = null;
/** @type {Promise<boolean> | null} */
let pendingImportPromise = null;

/**
 * Připojí případné úpravy veřejných lokalit zpět na výchozích 199 lokalit bez jejich zkrácení.
 * @param {Site[]} baseSites
 * @param {Site[]} overrides
 * @returns {Site[]}
 */
function overlayPublicSites(baseSites, overrides) {
    /** @type {Map<string, Site>} */
    const byIdMap = new Map();
    /** @type {Map<string, Site>} */
    const byNameMap = new Map();
    for (const s of overrides) {
        if (s.id !== undefined) byIdMap.set(String(s.id), s);
        byNameMap.set(normalizeSearchText(s.name), s);
    }
    return baseSites.map((orig) => {
        const match = (orig.id !== undefined && byIdMap.get(String(orig.id)))
            || byNameMap.get(normalizeSearchText(orig.name));
        return match ? { ...orig, ...match, isPrivate: false } : orig;
    });
}

/**
 * Ověří zálohu (.json nebo .zip) a otevře výběr Sloučit / Nahradit vše (Položka 30).
 * @param {Uint8Array} rawBytes
 * @param {string} [filename]
 * @returns {Promise<boolean>}
 */
export async function stageImportBytes(rawBytes, filename = '') {
    const isZip = (rawBytes.length >= 2 && rawBytes[0] === 0x50 && rawBytes[1] === 0x4b)
        || /\.zip(?:$|[?#])/i.test(filename);

    let jsonText = '';
    /** @type {Record<string, Blob>} */
    let zipPhotoBlobs = {};

    if (isZip) {
        try {
            const unpacked = await extractBackupZip(rawBytes);
            jsonText = unpacked.dataJsonText;
            zipPhotoBlobs = unpacked.photoBlobs;
        } catch (err) {
            await showAlert({
                title: 'Chybný ZIP archiv',
                message: err instanceof Error ? err.message : 'ZIP záloha je poškozená nebo neúplná.',
                tone: 'danger'
            });
            return false;
        }
    } else {
        jsonText = new TextDecoder('utf-8').decode(rawBytes);
    }

    /** @type {BackupPayload} */
    let parsed;
    try {
        parsed = parseBackupPayload(jsonText);
    } catch {
        await showAlert({
            title: 'Chybný soubor',
            message: 'Soubor není platná záloha (poškozený JSON).',
            tone: 'danger'
        });
        return false;
    }

    if (!parsed.sites && !parsed.finds && !parsed.tracks && !parsed.polygons && !parsed.siteMeta) {
        await showAlert({
            title: 'Prázdná nebo neplatná záloha',
            message: 'V souboru nejsou žádná platná data aplikace. Stávající data nebyla změněna.',
            tone: 'warn'
        });
        return false;
    }

    pendingImportData = { parsed, zipPhotoBlobs };
    const summaryEl = byId('import-options-summary');
    if (summaryEl) {
        const parts = [
            `${parsed.finds ? parsed.finds.length : 0} nálezů`,
            `${parsed.tracks ? parsed.tracks.length : 0} výprav`,
            `${parsed.polygons ? parsed.polygons.length : 0} polygonů`,
            `${Object.keys(zipPhotoBlobs).length + parsed.inlinePhotos.size} fotek`
        ];
        if (parsed.sites?.length) parts.push(`${parsed.sites.length} lokalit`);
        summaryEl.textContent = `Připraveno k importu: ${parts.join(', ')}. Vyberte, zda chcete nové záznamy sloučit se stávajícími nebo vše nahradit.`;
    }
    if (!byId('import-options-modal')?.classList.contains('open')) {
        openModal(byId('import-options-modal'), '#btn-import-merge');
    }
    return true;
}

/**
 * @param {'merge' | 'replace'} mode
 * @returns {Promise<void>}
 */
export async function confirmImportMode(mode) {
    if (pendingImportPromise) {
        const okStage = await pendingImportPromise;
        if (!okStage) return;
    }
    const staged = pendingImportData;
    if (!staged) {
        closeModals();
        return;
    }

    pendingImportData = null;
    const { parsed, zipPhotoBlobs } = staged;

    /** @type {Set<string>} */
    const factoryIds = new Set();
    /** @type {Set<string>} */
    const factoryNames = new Set();
    for (const d of DEFAULT_SITES) {
        if (d.id !== undefined) factoryIds.add(String(d.id));
        factoryNames.add(normalizeSearchText(d.name));
    }
    const isFactorySite = (/** @type {Site} */ s) => !s.isPrivate
        && ((s.id !== undefined && factoryIds.has(String(s.id)))
            || factoryNames.has(normalizeSearchText(s.name)));

    const incomingSites = parsed.sites || [];
    const incomingPublic = incomingSites.filter(isFactorySite);
    const incomingPrivate = incomingSites
        .filter((s) => !isFactorySite(s))
        .map((s) => ({ ...s, isPrivate: true }));

    if (mode === 'merge') {
        const merged = mergeBackupCollections(
            {
                privateSites: state.privateSites,
                finds: state.finds,
                tracks: state.tracks,
                polygons: state.polygons,
                siteMeta: state.siteMeta
            },
            {
                privateSites: incomingPrivate,
                finds: parsed.finds,
                tracks: parsed.tracks,
                polygons: parsed.polygons,
                siteMeta: parsed.siteMeta
            }
        );

        if (isIndexedDbAvailable()) {
            for (const [pid, blob] of Object.entries(zipPhotoBlobs)) {
                await savePhotoBlob(pid, blob);
            }
            for (const [photoKey, dataUrl] of parsed.inlinePhotos.entries()) {
                const blob = dataUrlToBlob(dataUrl);
                if (blob) await savePhotoBlob(photoKey, blob);
            }
        }

        if (incomingPublic.length) {
            const nextPublic = overlayPublicSites(state.sites, incomingPublic);
            if (!safeSetItem(STORAGE_SITES, JSON.stringify(nextPublic))) {
                await showAlert({ title: 'Plná paměť', message: 'Nepodařilo se uložit lokality.', tone: 'danger' });
                return;
            }
        }
        if (merged.privateSites.length) {
            if (!safeSetItem(STORAGE_PRIVATE_SITES, JSON.stringify(merged.privateSites))) {
                await showAlert({ title: 'Plná paměť', message: 'Paměť localStorage je plná.', tone: 'danger' });
                return;
            }
        }
        if (!safeSetItem(STORAGE_FINDS, JSON.stringify(merged.finds))) {
            await showAlert({ title: 'Plná paměť', message: 'Nepodařilo se uložit nálezy.', tone: 'danger' });
            return;
        }
        await replaceAllTracks(merged.tracks);
        await replaceAllPolygons(merged.polygons);
        safeSetItem(STORAGE_SITE_META, JSON.stringify(merged.siteMeta));

        callAction('sites:reload');
        loadFinds();
        state.tracks = await getAllTracks();
        state.polygons = await getAllPolygons();
        state.siteMeta = sanitizeSiteMetaMap(merged.siteMeta);
    } else {
        if (incomingPublic.length) {
            const basePublic = /** @type {Site[]} */ (JSON.parse(JSON.stringify(DEFAULT_SITES)));
            const nextPublic = overlayPublicSites(basePublic, incomingPublic);
            if (!safeSetItem(STORAGE_SITES, JSON.stringify(nextPublic))) {
                await showAlert({ title: 'Plná paměť', message: 'Nepodařilo se uložit lokality.', tone: 'danger' });
                return;
            }
        } else if (parsed.sites) {
            localStorage.removeItem(STORAGE_SITES);
        }

        if (incomingPrivate.length) {
            safeSetItem(STORAGE_PRIVATE_SITES, JSON.stringify(incomingPrivate));
        } else {
            localStorage.removeItem(STORAGE_PRIVATE_SITES);
        }

        const nextFinds = parsed.finds || [];
        if (isIndexedDbAvailable()) {
            for (const [pid, blob] of Object.entries(zipPhotoBlobs)) {
                await savePhotoBlob(pid, blob);
            }
            for (const [photoKey, dataUrl] of parsed.inlinePhotos.entries()) {
                const blob = dataUrlToBlob(dataUrl);
                if (blob) await savePhotoBlob(photoKey, blob);
            }
            /** @type {Array<string | number>} */
            const validKeys = [];
            for (const f of nextFinds) {
                validKeys.push(f.id);
                if (Array.isArray(f.photos)) {
                    for (const p of f.photos) validKeys.push(p.photoId);
                }
            }
            for (const k of Object.keys(zipPhotoBlobs)) validKeys.push(k);
            await clearUnusedPhotos(validKeys);
        } else {
            for (const f of nextFinds) {
                const firstPid = Array.isArray(f.photos) && f.photos.length ? f.photos[0].photoId : null;
                const inline = (firstPid ? parsed.inlinePhotos.get(firstPid) : undefined)
                    || parsed.inlinePhotos.get(f.id);
                if (inline) f.image = inline;
            }
        }
        if (!safeSetItem(STORAGE_FINDS, JSON.stringify(nextFinds))) {
            await showAlert({ title: 'Plná paměť', message: 'Nepodařilo se uložit nálezy.', tone: 'danger' });
            return;
        }

        await replaceAllTracks(parsed.tracks || []);
        await replaceAllPolygons(parsed.polygons || []);
        safeSetItem(STORAGE_SITE_META, JSON.stringify(parsed.siteMeta || {}));

        callAction('sites:reload');
        loadFinds();
        state.tracks = await getAllTracks();
        state.polygons = await getAllPolygons();
        state.siteMeta = sanitizeSiteMetaMap(parsed.siteMeta || {});
    }

    emit('sites:changed');
    emit('finds:changed');
    emit('tracks:changed');
    emit('polygons:changed');
    callAction('sites:renderList');
    await renderLogbook();
    clearUnsavedChanges();
    closeModals();

    const skippedNote = parsed.skippedCount > 0 ? ` (přeskočeno ${parsed.skippedCount} neplatných)` : '';
    const extra = parsed.blockedImages > 0 ? ` (zablokováno ${parsed.blockedImages} nebezpečných obrázků)` : '';
    toast(`${mode === 'merge' ? 'Sloučeno se zálohou' : 'Záloha obnovena'}.${skippedNote}${extra}`);
    emit('import:finished');
}

/**
 * @param {HTMLInputElement} input
 * @returns {void}
 */
export function importData(input) {
    const file = input.files && input.files[0];
    if (!file) return;
    pendingImportData = null;
    const summaryEl = byId('import-options-summary');
    if (summaryEl) summaryEl.textContent = 'Načítám a ověřuji zálohu…';
    openModal(byId('import-options-modal'), '#btn-import-merge');
    pendingImportPromise = file.arrayBuffer().then(async (buf) => {
        input.value = '';
        return await stageImportBytes(new Uint8Array(buf), file.name);
    }).finally(() => {
        pendingImportPromise = null;
    });
}

/**
 * @returns {void}
 */
export function initLogbook() {
    if (logbookInitialized) return;
    logbookInitialized = true;

    registerAction('logbook:openAddModal', openAddModal);
    registerAction('logbook:getFilteredFinds', getFilteredSortedFinds);
    registerAction('logbook:quickSaveFind', quickSaveFind);
    registerAction('toggle-finds-drafts', () => {
        onlyDrafts = !onlyDrafts;
        void renderLogbook();
    });
    registerAction('logbook:renderTracks', renderTracksList);
    registerAction('logbook:buildZipBytes', buildZipBytes);
    registerAction('logbook:collectBackupParts', collectBackupParts);
    registerAction('logbook:exportZip', exportZip);
    registerAction('logbook:stageImportBytes', stageImportBytes);
    on('modals:closed', revokePendingPreview);
    on('map:moved', updateLocationPreview);
    on('gps:updated', updateLocationPreview);
    on('appSettings:changed', () => { void renderLogbook(); });
    on('tracks:changed', () => {
        if (logbookSubTab === 'tracks') renderTracksList();
    });

    const photosList = byId('find-photos-list');
    photosList?.addEventListener('click', (e) => {
        if (!(e.target instanceof Element)) return;
        const rmBtn = e.target.closest('[data-photo-remove]');
        if (rmBtn instanceof HTMLElement) {
            handlePhotoSlotRemove(Number(rmBtn.dataset.photoRemove));
            return;
        }
        const promBtn = e.target.closest('[data-photo-promote]');
        if (promBtn instanceof HTMLElement) {
            handlePhotoSlotPromote(Number(promBtn.dataset.photoPromote));
        }
    });
    photosList?.addEventListener('change', (e) => {
        if (!(e.target instanceof HTMLSelectElement)) return;
        if (e.target.dataset.photoRole !== undefined) {
            const idx = Number(e.target.dataset.photoRole);
            if (idx >= 0 && idx < pendingPhotos.length) {
                pendingPhotos[idx].role = normalizePhotoRole(e.target.value);
            }
        }
    });
}

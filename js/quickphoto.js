// @ts-check
// „Vyfotit“: poloha se vezme v okamžiku klepnutí, po vyfocení se nález sám uloží a detaily se doplní později

import { showConfirm } from './dialogs.js';
import { vibrate } from './haptics.js';
import { callAction, inputEl, registerAction, state, toast, toastWithAction } from './state.js';
import { blobToDataUrl, compressImageToBlob, deletePhoto, isIndexedDbAvailable, savePhotoBlob } from './storage.js';
import { buildQuickFind, getPositionNow } from './tracker.js';

/** @type {Promise<QuickPosition | null> | null} */
let position = null;

/** @returns {void} */
function openCamera() {
    const input = inputEl('quick-photo-input');
    if (!input) return;
    if (!state.map) callAction('map:init');
    position = getPositionNow();
    input.click();
}

/**
 * @param {File} file
 * @returns {Promise<void>}
 */
async function savePhotoFind(file) {
    toast('Ukládám nález…', 8000);
    const [blob, found] = await Promise.all([
        compressImageToBlob(file, 1200, 0.78).catch(() => null),
        position || getPositionNow()
    ]);
    position = null;
    let pos = found;
    if (!pos) {
        const ok = await showConfirm({
            title: 'Poloha se nezjistila',
            message: 'Uložit nález na místo pod křížem uprostřed mapy? Polohu pak můžete zkontrolovat v deníku.',
            confirmLabel: 'Uložit pod kříž',
            cancelLabel: 'Neukládat'
        });
        const c = state.map?.getCenter();
        if (!ok || !c) {
            toast('Nález se neuložil.');
            return;
        }
        pos = { lat: c.lat, lng: c.lng, acc: null };
    }

    const find = buildQuickFind(pos, 'Nález z fotky');
    const photoId = `${find.id}_p0_${find.id.toString(36)}`;
    let saved = false;
    if (blob && isIndexedDbAvailable()) {
        saved = await savePhotoBlob(photoId, blob);
        if (saved) find.photos = [{ photoId, role: 'insitu', createdAt: find.id }];
    } else if (blob) {
        const inline = await blobToDataUrl(blob);
        if (inline) find.image = inline;
        saved = Boolean(inline);
    }
    find.hasPhoto = saved;
    if (!await callAction('logbook:quickSaveFind', find)) {
        if (saved && find.photos) await deletePhoto(photoId);
        return;
    }
    vibrate(30, state.appSettings.hapticsEnabled !== false);
    toastWithAction(
        saved ? 'Nález s fotkou uložen.' : 'Nález uložen, fotku se nepodařilo načíst.',
        'Doplnit',
        () => callAction('logbook:openAddModal', find.id),
        5500
    );
}

/** @returns {void} */
export function initQuickPhoto() {
    registerAction('quick-photo', openCamera);
    inputEl('quick-photo-input')?.addEventListener('change', (e) => {
        if (!(e.target instanceof HTMLInputElement)) return;
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) void savePhotoFind(file);
    });
}

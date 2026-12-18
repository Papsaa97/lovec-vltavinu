// @ts-check
// Cloud zálohy: WebDAV (PUT/GET .zip), poctivé Google Drive OAuth Client ID nastavení a nativní sdílení (Položka 31)

import { STORAGE_APP_SETTINGS } from './data.js';
import { byId, callAction, clearUnsavedChanges, registerAction, state, toast } from './state.js';
import { safeSetItem } from './storage.js';

/**
 * @param {string} msg
 * @param {boolean} [isError]
 * @returns {void}
 */
function setWebdavStatus(msg, isError = false) {
    const el = byId('webdav-status');
    if (!el) return;
    el.textContent = msg;
    el.classList.toggle('hidden', !msg);
    el.className = isError
        ? 'text-xs font-semibold text-red-600 dark:text-red-400 mt-1'
        : 'text-xs font-semibold text-emerald-700 dark:text-emerald-400 mt-1';
}

/**
 * @returns {Record<string, string>}
 */
function buildAuthHeaders() {
    const user = /** @type {HTMLInputElement | null} */ (byId('webdav-user'))?.value?.trim() || '';
    const pass = /** @type {HTMLInputElement | null} */ (byId('webdav-password'))?.value || '';
    /** @type {Record<string, string>} */
    const headers = {};
    if (user || pass) {
        const raw = `${user}:${pass}`;
        const utf8 = new TextEncoder().encode(raw);
        let bin = '';
        for (let i = 0; i < utf8.length; i++) bin += String.fromCharCode(utf8[i]);
        headers['Authorization'] = `Basic ${btoa(bin)}`;
    }
    return headers;
}

/**
 * @returns {string}
 */
function getWebdavUrl() {
    const inp = /** @type {HTMLInputElement | null} */ (byId('webdav-url'));
    const val = (inp?.value || state.appSettings.webdavUrl || '').trim();
    if (val) {
        state.appSettings.webdavUrl = val;
        safeSetItem(STORAGE_APP_SETTINGS, JSON.stringify(state.appSettings));
    }
    return val;
}

/**
 * @returns {void}
 */
export function syncCloudInputsFromSettings() {
    const urlEl = /** @type {HTMLInputElement | null} */ (byId('webdav-url'));
    const gdriveEl = /** @type {HTMLInputElement | null} */ (byId('gdrive-client-id'));
    if (urlEl && state.appSettings.webdavUrl) urlEl.value = state.appSettings.webdavUrl;
    if (gdriveEl && state.appSettings.googleClientId) gdriveEl.value = state.appSettings.googleClientId;
    setWebdavStatus('', false);
}

/**
 * @returns {Promise<void>}
 */
export async function uploadBackupToWebdav() {
    const url = getWebdavUrl();
    if (!url || !/^https?:\/\//i.test(url)) {
        setWebdavStatus('Zadejte platnou HTTP/HTTPS adresu WebDAV (např. https://cloud.example.cz/lovec/backup.zip).', true);
        toast('Zadejte platnou WebDAV URL adresu.');
        return;
    }

    setWebdavStatus('Vytvářím ZIP archiv a odesílám na WebDAV…', false);
    try {
        /** @type {Uint8Array | null} */
        const zipBytes = await callAction('logbook:buildZipBytes');
        if (!zipBytes || !zipBytes.length) {
            throw new Error('Nepodařilo se sestavit ZIP archiv.');
        }

        const headers = buildAuthHeaders();
        headers['Content-Type'] = 'application/zip';

        const res = await fetch(url, {
            method: 'PUT',
            headers,
            body: new Uint8Array(zipBytes)
        });
        if (!res.ok) {
            const msg = `Chyba WebDAV (HTTP ${res.status}): nahrání na server selhalo (ověřte URL a oprávnění).`;
            setWebdavStatus(msg, true);
            toast(msg, 4000);
            return;
        }

        clearUnsavedChanges();
        const okMsg = `Záloha ZIP (${Math.round(zipBytes.length / 1024)} KB) byla úspěšně nahrána na WebDAV.`;
        setWebdavStatus(okMsg, false);
        toast(okMsg, 3200);
    } catch (err) {
        const msg = err instanceof Error && err.message
            ? `Chyba WebDAV připojení: ${err.message}`
            : 'Nahrání zálohy na WebDAV selhalo.';
        setWebdavStatus(msg, true);
        toast(msg, 4000);
    }
}

/**
 * @returns {Promise<void>}
 */
export async function downloadBackupFromWebdav() {
    const url = getWebdavUrl();
    if (!url || !/^https?:\/\//i.test(url)) {
        setWebdavStatus('Zadejte platnou HTTP/HTTPS adresu WebDAV.', true);
        toast('Zadejte platnou WebDAV URL adresu.');
        return;
    }

    setWebdavStatus('Stahuji zálohu ze serveru WebDAV…', false);
    try {
        const res = await fetch(url, {
            method: 'GET',
            headers: buildAuthHeaders()
        });
        if (!res.ok) {
            const msg = `Chyba WebDAV (HTTP ${res.status}): stažení zálohy selhalo.`;
            setWebdavStatus(msg, true);
            toast(msg, 4000);
            return;
        }

        const buf = await res.arrayBuffer();
        const ok = await callAction('logbook:stageImportBytes', new Uint8Array(buf), url);
        if (ok) {
            setWebdavStatus('Záloha stažena — vyberte způsob importu.', false);
        } else {
            setWebdavStatus('Stažený soubor ze serveru WebDAV není platná záloha.', true);
        }
    } catch (err) {
        const msg = err instanceof Error && err.message
            ? `Chyba WebDAV připojení: ${err.message}`
            : 'Stažení zálohy z WebDAV selhalo.';
        setWebdavStatus(msg, true);
        toast(msg, 4000);
    }
}

/**
 * @returns {Promise<void>}
 */
export async function shareBackupZip() {
    try {
        /** @type {Uint8Array | null} */
        const zipBytes = await callAction('logbook:buildZipBytes');
        if (!zipBytes || !zipBytes.length) return;
        const filename = `lovec-vltavinu-${new Date().toISOString().slice(0, 10)}.zip`;
        const file = new File([new Uint8Array(zipBytes)], filename, { type: 'application/zip' });
        if (navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) {
            await navigator.share({
                title: 'Lovec Vltavínů – Záloha ZIP',
                text: 'Kompletní záloha sbírky vltavínů, fotek a tras.',
                files: [file]
            });
            clearUnsavedChanges();
            toast('Záloha připravena ke sdílení.');
            return;
        }
        await callAction('logbook:exportZip');
    } catch {
        toast('Sdílení zálohy bylo zrušeno nebo není podporováno.');
    }
}

/**
 * @returns {void}
 */
export function saveGoogleClientId() {
    const inp = /** @type {HTMLInputElement | null} */ (byId('gdrive-client-id'));
    const val = (inp?.value || '').trim();
    state.appSettings.googleClientId = val;
    safeSetItem(STORAGE_APP_SETTINGS, JSON.stringify(state.appSettings));
    toast(val ? 'Google OAuth Client ID uloženo (vyžaduje konfiguraci OAuth v Google Cloud Console).' : 'Google Client ID vymazáno.');
}

/**
 * @returns {void}
 */
export function initCloud() {
    registerAction('webdav-upload', uploadBackupToWebdav);
    registerAction('webdav-download', downloadBackupFromWebdav);
    registerAction('share-zip', shareBackupZip);
    registerAction('save-gdrive-client', saveGoogleClientId);

    byId('webdav-url')?.addEventListener('change', () => {
        getWebdavUrl();
    });
    byId('gdrive-client-id')?.addEventListener('change', saveGoogleClientId);
    syncCloudInputsFromSettings();
}

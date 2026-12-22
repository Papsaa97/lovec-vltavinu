// @ts-check
// Automatická šifrovaná záloha: hlídá změny, sama je odesílá na server a umí je obnovit na jiném telefonu.

import { BACKUP_ENDPOINT, STORAGE_AUTO_BACKUP, STORAGE_SITES } from './data.js';
import { openModal, showConfirm } from './dialogs.js';
import { esc } from './io.js';
import {
    byId,
    callAction,
    clearUnsavedChanges,
    emit,
    inputEl,
    on,
    registerAction,
    state,
    toast
} from './state.js';
import { readJSON, safeSetItem } from './storage.js';
import {
    base64ToBytes,
    bytesToBase64,
    decryptBytes,
    deriveVaultKeys,
    encryptBytes,
    formatBackupCode,
    generateBackupCode,
    normalizeBackupCode,
    packJson,
    photoVaultName,
    sha256Hex,
    unpackJson
} from './vault.js';
import { createBackupZip } from './zip.js';

const DEBOUNCE_MS = 8000;
const RETRY_MS = [30000, 120000, 600000, 1800000];
const REQUEST_TIMEOUT_MS = 60000;
const MAX_SNAPSHOT_BYTES = 10 * 1024 * 1024;

/**
 * @typedef {{ code: string, enabled: boolean, lastAt: number, lastHash: string, lastSummary: string }} AutoBackupConfig
 * @typedef {{ id: string, created_at: string, bytes: number, meta: string }} RemoteSnapshot
 */

/** @type {AutoBackupConfig} */
let config = { code: '', enabled: false, lastAt: 0, lastHash: '', lastSummary: '' };
/** @type {{ code: string, keys: import('./vault.js').VaultKeys } | null} */
let keyCache = null;
/** @type {number | null} */
let timer = null;
let retryStep = 0;
let running = false;
let rerunWanted = false;
let lastError = '';
let progress = '';
let initialized = false;

class BackupError extends Error {
    /**
     * @param {string} message
     * @param {number} [status]
     */
    constructor(message, status = 0) {
        super(message);
        this.status = status;
    }
}

/** @returns {void} */
function persistConfig() {
    safeSetItem(STORAGE_AUTO_BACKUP, JSON.stringify(config));
}

/** @returns {boolean} */
export function isAutoBackupEnabled() {
    return config.enabled && Boolean(config.code);
}

/**
 * @param {string} code
 * @returns {Promise<import('./vault.js').VaultKeys>}
 */
async function keysFor(code) {
    if (keyCache?.code === code) return keyCache.keys;
    const keys = await deriveVaultKeys(code);
    keyCache = { code, keys };
    return keys;
}

/**
 * @param {import('./vault.js').VaultKeys} keys
 * @param {string} path
 * @param {{ method?: string, body?: Uint8Array }} [opts]
 * @returns {Promise<Response>}
 */
async function api(keys, path, { method = 'GET', body } = {}) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
    try {
        const res = await fetch(BACKUP_ENDPOINT + path, {
            method,
            headers: {
                Authorization: `Bearer ${keys.token}`,
                ...(body ? { 'Content-Type': 'application/octet-stream' } : {})
            },
            body: body ? new Uint8Array(body) : undefined,
            cache: 'no-store',
            signal: ctrl.signal
        });
        if (!res.ok) {
            const info = await res.json().catch(() => null);
            throw new BackupError(info?.chyba || `Server zálohy odpověděl chybou ${res.status}.`, res.status);
        }
        return res;
    } catch (err) {
        if (err instanceof BackupError) throw err;
        throw new BackupError('Server zálohy teď není dostupný.');
    } finally {
        clearTimeout(t);
    }
}

/**
 * @param {number} n
 * @param {string} one
 * @param {string} few
 * @param {string} many
 * @returns {string}
 */
function plural(n, one, few, many) {
    return `${n} ${n === 1 ? one : (n >= 2 && n <= 4 ? few : many)}`;
}

/**
 * @param {{ finds: number, tracks: number, photos: number }} c
 * @returns {string}
 */
function describeCounts(c) {
    return [
        plural(c.finds, 'nález', 'nálezy', 'nálezů'),
        plural(c.tracks, 'výprava', 'výpravy', 'výprav'),
        plural(c.photos, 'fotka', 'fotky', 'fotek')
    ].join(' · ');
}

/**
 * @param {number} ts
 * @returns {string}
 */
function describeAge(ts) {
    const min = Math.floor((Date.now() - ts) / 60000);
    if (min < 1) return 'právě teď';
    if (min < 60) return `před ${min} min`;
    if (min < 1440) return `před ${Math.floor(min / 60)} h`;
    return new Date(ts).toLocaleString('cs-CZ', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** @returns {boolean} */
function hasUserData() {
    return state.finds.length > 0
        || state.tracks.length > 0
        || state.polygons.length > 0
        || state.privateSites.length > 0
        || Object.keys(state.siteMeta || {}).length > 0
        // Uložené veřejné lokality existují jen tehdy, když je někdo upravil.
        || localStorage.getItem(STORAGE_SITES) !== null;
}

/**
 * Jeden průchod zálohy: nahraje chybějící fotky a potom nový snímek dat.
 * @param {{ force?: boolean }} [opts]
 * @returns {Promise<'saved' | 'unchanged' | 'empty'>}
 */
async function uploadSnapshot({ force = false } = {}) {
    // Prázdná aplikace nikdy nic nepřepisuje – po ztrátě dat musí stará záloha zůstat navrchu.
    if (!hasUserData()) return 'empty';

    const code = config.code;
    const keys = await keysFor(code);
    const unsavedAtStart = state.backupStatus.unsavedCount;
    /** @type {{ payload: Record<string, any>, photos: Record<string, Blob> }} */
    const parts = await callAction('logbook:collectBackupParts');
    const { exportedAt: _ignored, ...stable } = parts.payload;

    /** @type {Record<string, string>} */
    const photoNames = {};
    for (const [key, blob] of Object.entries(parts.photos)) {
        photoNames[key] = await photoVaultName(keys, key, blob.size);
    }
    const hash = await sha256Hex(JSON.stringify([stable, photoNames]));
    if (!force && hash === config.lastHash) {
        if (state.backupStatus.unsavedCount === unsavedAtStart) clearUnsavedChanges();
        return 'unchanged';
    }

    const remote = await (await api(keys, '/stav')).json();
    if (!remote.existuje) await api(keys, '/zalozit', { method: 'POST' });
    const known = new Set(remote.fotky);
    const missing = Object.entries(photoNames).filter(([, name]) => !known.has(name));
    let done = 0;
    for (const [key, name] of missing) {
        progress = `Nahrávám fotky ${++done}/${missing.length}…`;
        renderAutoBackupUi();
        const plain = new Uint8Array(await parts.photos[key].arrayBuffer());
        await api(keys, `/foto/${name}`, { method: 'PUT', body: await encryptBytes(keys, plain, `foto:${name}`) });
    }

    progress = 'Ukládám zálohu…';
    renderAutoBackupUi();
    const counts = {
        finds: state.finds.length,
        tracks: state.tracks.length,
        photos: Object.keys(photoNames).length
    };
    const data = await encryptBytes(keys, await packJson({ data: parts.payload, photos: photoNames }), 'snimek');
    if (data.length > MAX_SNAPSHOT_BYTES) throw new BackupError('Data jsou na automatickou zálohu příliš velká. Použijte archiv .zip.', 413);
    const meta = bytesToBase64(await encryptBytes(keys, new TextEncoder().encode(JSON.stringify(counts)), 'meta'));
    const head = new TextEncoder().encode(JSON.stringify({ meta, fotky: Object.values(photoNames) }));
    const body = new Uint8Array(4 + head.length + data.length);
    new DataView(body.buffer).setUint32(0, head.length, true);
    body.set(head, 4);
    body.set(data, 4 + head.length);
    await api(keys, '/snimek', { method: 'POST', body });

    if (config.code !== code) return 'saved';
    config.lastAt = Date.now();
    config.lastHash = hash;
    config.lastSummary = describeCounts(counts);
    persistConfig();
    if (state.backupStatus.unsavedCount === unsavedAtStart) clearUnsavedChanges();
    return 'saved';
}

/** @returns {void} */
function cancelTimer() {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
}

/**
 * @param {number} [delayMs]
 * @returns {void}
 */
function schedule(delayMs = DEBOUNCE_MS) {
    if (!isAutoBackupEnabled()) return;
    cancelTimer();
    timer = window.setTimeout(() => {
        timer = null;
        void runAutoBackup();
    }, delayMs);
}

/**
 * @param {{ manual?: boolean }} [opts]
 * @returns {Promise<boolean>}
 */
export async function runAutoBackup({ manual = false } = {}) {
    if (!isAutoBackupEnabled()) return false;
    if (running) {
        rerunWanted = true;
        return false;
    }
    if (navigator.onLine === false) {
        lastError = 'Bez signálu – odešlu, jakmile bude internet.';
        renderAutoBackupUi();
        if (manual) toast(lastError, 3000);
        return false;
    }
    cancelTimer();
    running = true;
    progress = 'Zálohuji…';
    renderAutoBackupUi();
    let ok = false;
    try {
        const res = await uploadSnapshot({ force: manual });
        lastError = '';
        retryStep = 0;
        ok = true;
        if (manual) toast(res === 'empty' ? 'Zatím není co zálohovat.' : 'Záloha je hotová.');
    } catch (err) {
        lastError = err instanceof Error ? err.message : 'Záloha se nezdařila.';
        const status = err instanceof BackupError ? err.status : 0;
        // Plné úložiště nebo příliš velká data opakování nespraví.
        if (status !== 413 && status !== 507) {
            schedule(RETRY_MS[Math.min(retryStep, RETRY_MS.length - 1)]);
            retryStep++;
        }
        if (manual) toast(lastError, 4000);
    } finally {
        running = false;
        progress = '';
        renderAutoBackupUi();
        if (rerunWanted) {
            rerunWanted = false;
            schedule();
        }
    }
    return ok;
}

/**
 * @param {string} code
 * @returns {void}
 */
function activate(code) {
    config = { code, enabled: true, lastAt: 0, lastHash: '', lastSummary: '' };
    lastError = '';
    retryStep = 0;
    persistConfig();
    renderAutoBackupUi();
    emit('autobackup:changed');
}

/** @returns {Promise<void>} */
async function enableAutoBackup() {
    const isNew = !config.code;
    if (isNew) activate(generateBackupCode());
    else {
        config.enabled = true;
        persistConfig();
        renderAutoBackupUi();
        emit('autobackup:changed');
    }
    void navigator.storage?.persist?.().catch(() => false);
    void runAutoBackup();
    if (isNew) openCodeModal();
    else toast('Automatická záloha je zapnutá.');
}

/** @returns {void} */
function openCodeModal() {
    const el = byId('backup-code-value');
    if (el) el.textContent = formatBackupCode(config.code);
    openModal(byId('backup-code-modal'), '#btn-backup-code-copy');
}

/** @returns {Promise<void>} */
async function copyCode() {
    try {
        await navigator.clipboard.writeText(formatBackupCode(config.code));
        toast('Záložní kód zkopírován. Uložte si ho třeba do poznámek.');
    } catch {
        toast('Kopírování se nepovedlo, opište si kód ručně.', 3500);
    }
}

/** @returns {Promise<void>} */
async function shareCode() {
    const text = `Záložní kód aplikace Lovec Vltavínů:\n${formatBackupCode(config.code)}`;
    if (!navigator.share) {
        await copyCode();
        return;
    }
    try {
        await navigator.share({ title: 'Záložní kód – Lovec Vltavínů', text });
    } catch {
        // Uživatel sdílení zavřel
    }
}

/** @returns {Promise<void>} */
async function disableAutoBackup() {
    const ok = await showConfirm({
        title: 'Vypnout automatickou zálohu?',
        message: 'Nové změny se přestanou odesílat. Uložené zálohy zůstanou a půjdou obnovit stejným kódem.',
        confirmLabel: 'Vypnout',
        danger: true
    });
    if (ok) {
        cancelTimer();
        config.enabled = false;
        persistConfig();
        toast('Automatická záloha je vypnutá.');
        emit('autobackup:changed');
    }
    reopenSettings();
}

/** @returns {Promise<void>} */
async function deleteRemoteBackup() {
    const ok = await showConfirm({
        title: 'Smazat zálohy ze serveru?',
        message: 'Smažou se všechny uložené verze i fotky na serveru a záloha se vypne. Data v tomto telefonu zůstanou. Smazání nejde vrátit.',
        confirmLabel: 'Smazat ze serveru',
        danger: true
    });
    if (ok) {
        cancelTimer();
        const wasEnabled = config.enabled;
        config.enabled = false;
        try {
            // Rozjetá záloha by po smazání nahrála data znovu.
            while (running) await new Promise((r) => setTimeout(r, 200));
            cancelTimer();
            await api(await keysFor(config.code), '', { method: 'DELETE' });
            config = { code: '', enabled: false, lastAt: 0, lastHash: '', lastSummary: '' };
            toast('Zálohy byly ze serveru smazány.');
        } catch (err) {
            config.enabled = wasEnabled;
            toast(err instanceof Error ? err.message : 'Smazání se nezdařilo.', 4000);
        }
        persistConfig();
        emit('autobackup:changed');
    }
    reopenSettings();
}

/** @returns {void} */
function reopenSettings() {
    callAction('app:openSettings', 'cloud');
}

// --- OBNOVA ---
/** @type {string} */
let restoreCode = '';

/** @returns {void} */
function openRestoreModal() {
    const input = inputEl('backup-restore-code');
    if (input) input.value = config.code ? formatBackupCode(config.code) : '';
    const list = byId('backup-versions-list');
    if (list) list.innerHTML = '';
    setRestoreStatus('');
    openModal(byId('backup-restore-modal'), '#backup-restore-code');
    if (config.code) void loadVersions();
}

/**
 * @param {string} msg
 * @param {boolean} [isError]
 * @returns {void}
 */
function setRestoreStatus(msg, isError = false) {
    const el = byId('backup-restore-status');
    if (!el) return;
    el.textContent = msg;
    el.classList.toggle('hidden', !msg);
    el.classList.toggle('is-error', isError);
}

/** @returns {Promise<void>} */
async function loadVersions() {
    const code = normalizeBackupCode(inputEl('backup-restore-code')?.value);
    const list = byId('backup-versions-list');
    if (list) list.innerHTML = '';
    if (!code) {
        setRestoreStatus('Kód má mít 25 znaků v pěti skupinách.', true);
        return;
    }
    restoreCode = code;
    setRestoreStatus('Hledám zálohy…');
    try {
        const keys = await keysFor(code);
        const remote = await (await api(keys, '/stav')).json();
        if (restoreCode !== code) return;
        /** @type {RemoteSnapshot[]} */
        const snaps = remote.snimky;
        if (!snaps.length) {
            setRestoreStatus('Pod tímto kódem žádná záloha není. Zkontrolujte, jestli je opsaný správně.', true);
            return;
        }
        const rows = await Promise.all(snaps.map(async (s) => {
            let info = '';
            try {
                const plain = await decryptBytes(keys, base64ToBytes(s.meta), 'meta');
                info = describeCounts(JSON.parse(new TextDecoder().decode(plain)));
            } catch {
                info = `${Math.max(1, Math.round(s.bytes / 1024))} kB`;
            }
            const when = new Date(s.created_at).toLocaleString('cs-CZ', { dateStyle: 'medium', timeStyle: 'short' });
            return `
            <button type="button" data-action="backup-restore-version" data-snapshot-id="${esc(s.id)}" class="version-row surface-card">
                <span class="version-when">${esc(when)}</span>
                <span class="version-info">${esc(info)}</span>
            </button>`;
        }));
        setRestoreStatus('Vyberte verzi. Pak se zeptám, jestli ji sloučit, nebo jí nahradit data v telefonu.');
        if (list) list.innerHTML = rows.join('');
    } catch (err) {
        setRestoreStatus(err instanceof Error ? err.message : 'Zálohy se nepodařilo načíst.', true);
    }
}

/**
 * @param {string} snapshotId
 * @returns {Promise<void>}
 */
async function restoreVersion(snapshotId) {
    const code = restoreCode;
    if (!code) return;
    const buttons = /** @type {NodeListOf<HTMLButtonElement>} */ (document.querySelectorAll('#backup-versions-list button'));
    buttons.forEach((b) => { b.disabled = true; });
    try {
        const keys = await keysFor(code);
        setRestoreStatus('Stahuji zálohu…');
        const raw = new Uint8Array(await (await api(keys, `/snimek/${snapshotId}`)).arrayBuffer());
        const snap = await unpackJson(await decryptBytes(keys, raw, 'snimek'));
        const entries = /** @type {[string, string][]} */ (Object.entries(snap.photos || {}));
        /** @type {Record<string, Uint8Array>} */
        const photos = {};
        let failed = 0;
        for (let i = 0; i < entries.length; i++) {
            const [key, name] = entries[i];
            setRestoreStatus(`Stahuji fotky ${i + 1}/${entries.length}…`);
            try {
                const enc = new Uint8Array(await (await api(keys, `/foto/${name}`)).arrayBuffer());
                photos[key] = await decryptBytes(keys, enc, `foto:${name}`);
            } catch (err) {
                // Chybějící jednotlivá fotka nesmí zablokovat obnovu zbytku; výpadek sítě ano.
                if (!(err instanceof BackupError) || err.status !== 404) throw err;
                failed++;
            }
        }
        const zip = await createBackupZip({ dataObj: snap.data, photos });
        const staged = await callAction('logbook:stageImportBytes', zip, 'zaloha.zip');
        if (staged && failed) toast(`${plural(failed, 'fotka', 'fotky', 'fotek')} se v záloze nenašlo.`, 4000);
        if (staged && code !== config.code) pendingAdoptCode = code;
    } catch (err) {
        buttons.forEach((b) => { b.disabled = false; });
        setRestoreStatus(err instanceof Error ? err.message : 'Obnova se nezdařila.', true);
    }
}

/** Kód z jiného telefonu, na který se po dokončené obnově nabídne navázat. */
let pendingAdoptCode = '';

/** @returns {Promise<void>} */
async function offerAdoptCode() {
    const code = pendingAdoptCode;
    pendingAdoptCode = '';
    if (!code || code === config.code) return;
    const ok = await showConfirm({
        title: 'Zálohovat dál pod tímto kódem?',
        message: 'Tento telefon bude nové změny automaticky ukládat do stejné zálohy, ze které jste právě obnovovali.',
        confirmLabel: 'Ano, zálohovat',
        cancelLabel: 'Teď ne'
    });
    if (!ok) return;
    activate(code);
    schedule(500);
    toast('Automatická záloha je zapnutá.');
}

// --- UI ---
/** @returns {void} */
export function renderAutoBackupUi() {
    const enabled = isAutoBackupEnabled();
    const hasCode = Boolean(config.code);
    /** @type {'off' | 'busy' | 'error' | 'ok'} */
    const mode = !enabled ? 'off' : (running ? 'busy' : (lastError ? 'error' : 'ok'));

    let title = 'Automatická záloha je vypnutá';
    let detail = 'Když telefon ztratíte nebo vymažete prohlížeč, přijdete o nálezy.';
    if (enabled) {
        title = mode === 'busy' ? (progress || 'Zálohuji…') : (config.lastAt ? `Zálohováno ${describeAge(config.lastAt)}` : 'Záloha je zapnutá');
        detail = lastError || (state.appSettings.privateMode ? 'Počty jsou v soukromém režimu skryté.' : config.lastSummary) || 'První záloha proběhne po uložení nálezu.';
        if (mode === 'error' && !config.lastAt) title = 'Zatím nezálohováno';
    }

    for (const prefix of ['auto-backup', 'home-backup']) {
        const box = byId(`${prefix}-status`);
        if (box) box.dataset.state = mode;
        const t = byId(`${prefix}-title`);
        if (t) t.textContent = title;
        const d = byId(`${prefix}-detail`);
        if (d) d.textContent = detail;
    }
    byId('btn-backup-enable')?.classList.toggle('hidden', enabled);
    byId('btn-backup-now')?.classList.toggle('hidden', !enabled);
    byId('btn-backup-code')?.classList.toggle('hidden', !hasCode);
    byId('btn-backup-disable')?.classList.toggle('hidden', !enabled);
    byId('btn-backup-delete')?.classList.toggle('hidden', !hasCode);
    const now = byId('btn-backup-now');
    if (now instanceof HTMLButtonElement) now.disabled = running;
}

/** @returns {void} */
export function initAutoBackup() {
    if (initialized) return;
    initialized = true;

    const raw = readJSON(STORAGE_AUTO_BACKUP);
    const code = raw && typeof raw === 'object' ? normalizeBackupCode(raw.code) : null;
    if (code) {
        config = {
            code,
            enabled: Boolean(raw.enabled),
            lastAt: Math.max(0, Number(raw.lastAt) || 0),
            lastHash: typeof raw.lastHash === 'string' ? raw.lastHash : '',
            lastSummary: typeof raw.lastSummary === 'string' ? raw.lastSummary : ''
        };
    }

    registerAction('backup-enable', enableAutoBackup);
    registerAction('backup-disable', disableAutoBackup);
    registerAction('backup-delete', deleteRemoteBackup);
    registerAction('backup-now', () => runAutoBackup({ manual: true }));
    registerAction('backup-show-code', openCodeModal);
    registerAction('backup-copy-code', copyCode);
    registerAction('backup-share-code', shareCode);
    registerAction('backup-open-restore', openRestoreModal);
    registerAction('backup-load-versions', loadVersions);

    byId('backup-versions-list')?.addEventListener('click', (e) => {
        const btn = e.target instanceof Element ? e.target.closest('[data-snapshot-id]') : null;
        if (btn instanceof HTMLElement && btn.dataset.snapshotId) {
            e.stopPropagation();
            void restoreVersion(btn.dataset.snapshotId);
        }
    });

    for (const ev of ['finds:changed', 'tracks:changed', 'polygons:changed', 'sites:changed', 'backup:status']) {
        on(ev, () => {
            // Oznámení o vynulování po hotové záloze nesmí spustit další.
            if (ev === 'backup:status' && state.backupStatus.unsavedCount === 0) return;
            if (running) rerunWanted = true;
            else schedule();
        });
    }
    on('import:finished', () => { void offerAdoptCode(); });
    on('appSettings:changed', renderAutoBackupUi);
    // Zavřený výběr importu ruší i nabídku navázat na cizí kód (dokončený import ji vyřídí dřív).
    on('modals:closed', () => window.setTimeout(() => { pendingAdoptCode = ''; }, 0));
    window.addEventListener('online', () => schedule(1500));
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            // Na cestě pryč z aplikace už se na uklidnění změn nečeká.
            if (timer !== null && !running) void runAutoBackup();
        } else {
            renderAutoBackupUi();
            if (lastError || state.backupStatus.unsavedCount > 0) schedule(1500);
        }
    });
    window.setInterval(renderAutoBackupUi, 60000);
    renderAutoBackupUi();
}

/**
 * Po načtení dat aplikace: dožene zálohu, která minule nestihla odejít.
 * @returns {void}
 */
export function startAutoBackup() {
    renderAutoBackupUi();
    if (isAutoBackupEnabled()) schedule(4000);
    if (hasUserData()) void navigator.storage?.persist?.().catch(() => false);
}


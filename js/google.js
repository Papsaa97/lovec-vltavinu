// @ts-check
// Účet Google: přihlášení a záloha do vlastní složky na Disku. Appka vidí jen soubory, které si sama vytvořila.

import { GOOGLE_APPS, GOOGLE_ENDPOINT, GOOGLE_REDIRECT, STORAGE_GOOGLE } from './data.js';
import { readJSON, safeSetItem } from './storage.js';
import { sha256Hex } from './vault.js';

const API = 'https://www.googleapis.com';
const SCOPES = 'openid email https://www.googleapis.com/auth/drive.file';
const FOLDER_NAME = 'Lovec Vltavínů – záloha';
const FOLDER_TYPE = 'application/vnd.google-apps.folder';
const REQUEST_TIMEOUT_MS = 60000;
const LOGIN_VALID_MS = 20 * 60000;
/** Do téhle velikosti jde soubor poslat jedním dotazem, větší musí jít nadvakrát. */
const SIMPLE_UPLOAD_BYTES = 4500000;
const KEEP_LATEST = 10;
const KEEP_DAYS = 30;

/**
 * @typedef {{ id: string, name: string, createdTime: string, size?: string, ownedByMe?: boolean, shared?: boolean, appProperties?: Record<string, string> }} DriveFile
 */

/** @type {{ pecet: string, email: string }} */
let account = { pecet: '', email: '' };
/** @type {{ token: string, until: number } | null} */
let access = null;
/** @type {string | null} null = ještě se neví */
let clientId = null;

export class GoogleError extends Error {
    /**
     * @param {string} message
     * @param {number} [status]
     */
    constructor(message, status = 0) {
        super(message);
        this.status = status;
    }
}

/** @returns {{ pecet: string, email: string }} */
export function getGoogleAccount() {
    return account;
}

/** @returns {void} */
export function loadGoogleAccount() {
    const raw = readJSON(STORAGE_GOOGLE);
    if (typeof raw?.pecet === 'string') account = { pecet: raw.pecet, email: String(raw.email || '') };
}

/** @returns {void} */
export function forgetGoogleAccount() {
    account = { pecet: '', email: '' };
    access = null;
    localStorage.removeItem(STORAGE_GOOGLE);
}

/**
 * @param {Record<string, string>} [body]
 * @returns {Promise<any>}
 */
async function askServer(body) {
    let res;
    try {
        res = await fetch(GOOGLE_ENDPOINT, body
            ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) }
            : { signal: AbortSignal.timeout(10000) });
    } catch {
        throw new GoogleError('Přihlašovací server teď není dostupný.');
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new GoogleError(data?.chyba || 'Přihlášení přes Google se nepovedlo.', res.status);
    return data;
}

/** Klíč adresy, na které appka běží; jinde (třeba na vlastním počítači) se přihlašovat nejde. */
const appKey = () => Object.entries(GOOGLE_APPS).find(([, url]) => new URL(url).origin === location.origin)?.[0] || '';

/**
 * Je přihlášení nastavené a jde odsud použít?
 * @returns {Promise<boolean>}
 */
export async function isGoogleAvailable() {
    if (!appKey()) return false;
    if (clientId === null) {
        try {
            clientId = String((await askServer())?.klient || '');
        } catch {
            return false;
        }
    }
    return clientId !== '';
}

/**
 * @param {Uint8Array} bytes
 * @returns {string}
 */
const base64Url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** @returns {Promise<void>} odejde na stránku Googlu */
export async function startGoogleLogin() {
    if (!await isGoogleAvailable() || !clientId) throw new GoogleError('Přihlášení přes Google teď není dostupné.');
    const verifier = base64Url(crypto.getRandomValues(new Uint8Array(48)));
    const state = `${appKey()}.${base64Url(crypto.getRandomValues(new Uint8Array(24)))}`;
    const challenge = base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
    safeSetItem(`${STORAGE_GOOGLE}_ceka`, JSON.stringify({ state, verifier, at: Date.now() }));
    location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
        client_id: clientId,
        redirect_uri: GOOGLE_REDIRECT,
        response_type: 'code',
        scope: SCOPES,
        state,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        access_type: 'offline',
        prompt: 'consent',
        ...(account.email ? { login_hint: account.email } : {})
    })}`);
}

/**
 * Zpracuje návrat od Googlu. Platí jen pro přihlášení, které začalo v tomhle prohlížeči.
 * @returns {Promise<boolean>} true = právě přihlášeno
 */
export async function finishGoogleLogin() {
    if (!location.hash.startsWith('#google?')) return false;
    const back = new URLSearchParams(location.hash.slice(8));
    history.replaceState(null, '', location.pathname + location.search);
    const waiting = readJSON(`${STORAGE_GOOGLE}_ceka`);
    localStorage.removeItem(`${STORAGE_GOOGLE}_ceka`);
    if (back.get('error') === 'access_denied') throw new GoogleError('Přihlášení jste zrušili.');
    const code = back.get('code');
    if (!code || !waiting?.state || waiting.state !== back.get('state') || Date.now() - waiting.at > LOGIN_VALID_MS) {
        throw new GoogleError('Přihlášení se nedokončilo. Zkuste to prosím znovu.');
    }
    folder = '';
    photoIds.clear();
    const res = await askServer({ akce: 'prihlasit', kod: code, overeni: waiting.verifier });
    account = { pecet: res.pecet, email: String(res.email || '') };
    access = { token: res.pristup, until: Date.now() + (Number(res.plati) - 120) * 1000 };
    safeSetItem(STORAGE_GOOGLE, JSON.stringify(account));
    return true;
}

/** @returns {Promise<string>} */
async function accessToken() {
    if (!account.pecet) throw new GoogleError('Nejste přihlášeni ke Googlu.', 401);
    if (!access || Date.now() > access.until) {
        const res = await askServer({ akce: 'obnovit', pecet: account.pecet });
        access = { token: res.pristup, until: Date.now() + (Number(res.plati) - 120) * 1000 };
    }
    return access.token;
}

/**
 * @param {string} url
 * @param {RequestInit} [init]
 * @param {boolean} [retried]
 * @returns {Promise<Response>}
 */
async function drive(url, init = {}, retried = false) {
    const token = await accessToken();
    let res;
    try {
        res = await fetch(url, {
            ...init,
            headers: { ...init.headers, Authorization: `Bearer ${token}` },
            cache: 'no-store',
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        });
    } catch {
        throw new GoogleError('Google Disk teď není dostupný.');
    }
    if (res.ok) return res;
    if (res.status === 401 && !retried) {
        access = null;
        return drive(url, init, true);
    }
    const reason = (await res.json().catch(() => null))?.error?.errors?.[0]?.reason;
    if (reason === 'storageQuotaExceeded') throw new GoogleError('Na Google Disku už není místo.', 507);
    if (res.status === 401) throw new GoogleError('Přihlášení ke Googlu už neplatí. Přihlaste se znovu.', 401);
    throw new GoogleError(`Google Disk odpověděl chybou ${res.status}.`, res.status);
}

/**
 * Jen soubory, které patří přihlášenému člověku. Značku appky může mít i složka, kterou mu nasdílel někdo cizí –
 * záloha uložená do ní by byla pro cizího čitelná.
 * @param {string} q
 * @returns {Promise<DriveFile[]>}
 */
async function findFiles(q) {
    /** @type {DriveFile[]} */
    const out = [];
    let pageToken = '';
    do {
        const res = await (await drive(`${API}/drive/v3/files?${new URLSearchParams({
            q: `${q} and 'me' in owners and trashed = false`,
            fields: 'nextPageToken,files(id,name,createdTime,size,ownedByMe,shared,appProperties)',
            orderBy: 'createdTime desc',
            pageSize: '1000',
            spaces: 'drive',
            ...(pageToken ? { pageToken } : {})
        })}`)).json();
        out.push(...(res.files || []).filter((/** @type {DriveFile} */ f) => f.ownedByMe === true));
        pageToken = res.nextPageToken || '';
    } while (pageToken);
    return out;
}

/** @returns {Promise<DriveFile[]>} vlastní složky se zálohou, od nejnovější */
const findFolders = () => findFiles(`mimeType = '${FOLDER_TYPE}' and appProperties has { key='lovec' and value='slozka' }`);

/**
 * Kam ukládat: jen do složky, kterou nevidí nikdo další. Kdyby dva telefony založily složku naráz, platí pro oba ta starší.
 * @param {DriveFile[]} folders
 */
const privateFolder = (folders) => folders.filter((f) => f.shared === false).at(-1)?.id || '';

/** @returns {Promise<string>} */
async function ensureFolder() {
    const existing = privateFolder(await findFolders());
    if (existing) return existing;
    const res = await drive(`${API}/drive/v3/files?fields=id`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: FOLDER_NAME, mimeType: FOLDER_TYPE, appProperties: { lovec: 'slozka' } })
    });
    return (await res.json()).id;
}

/**
 * @param {{ name: string, parents: string[], appProperties: Record<string, string> }} meta
 * @param {Blob} content
 * @returns {Promise<string>}
 */
async function upload(meta, content) {
    if (content.size <= SIMPLE_UPLOAD_BYTES) {
        const border = `lovec${crypto.randomUUID()}`;
        const body = new Blob([
            `--${border}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${border}\r\nContent-Type: ${content.type}\r\n\r\n`,
            content,
            `\r\n--${border}--`
        ]);
        const res = await drive(`${API}/upload/drive/v3/files?uploadType=multipart&fields=id`, {
            method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${border}` }, body
        });
        return (await res.json()).id;
    }
    const start = await drive(`${API}/upload/drive/v3/files?uploadType=resumable&fields=id`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': content.type },
        body: JSON.stringify(meta)
    });
    const target = start.headers.get('Location');
    if (!target?.startsWith(`${API}/`)) throw new GoogleError('Nahrání na Google Disk se nepovedlo.');
    return (await (await drive(target, { method: 'PUT', headers: { 'Content-Type': content.type }, body: content })).json()).id;
}

/**
 * Které snímky už smazat: zůstává posledních deset a k nim poslední z každého z třiceti dnů se zálohou.
 * @param {DriveFile[]} snaps od nejnovějšího
 * @returns {DriveFile[]}
 */
export function expiredSnapshots(snaps) {
    /** @type {Set<string>} */
    const days = new Set();
    return snaps.filter((s, i) => {
        const day = new Date(s.createdTime).toDateString();
        const lastOfDay = !days.has(day);
        days.add(day);
        return i >= KEEP_LATEST && !(lastOfDay && days.size <= KEEP_DAYS);
    });
}

const isSnapshot = (/** @type {DriveFile} */ f) => f.appProperties?.lovec === 'snimek';
const isPhoto = (/** @type {DriveFile} */ f) => f.appProperties?.lovec === 'foto';
const photoKey = (/** @type {DriveFile} */ f) => String(f.appProperties?.jmeno);

/** @type {Map<string, string>} jméno fotky → ID souboru na Disku */
let photoIds = new Map();
let folder = '';

/**
 * Úložiště zálohy na Disku, stejné rozhraní jako u zálohy s kódem.
 * @returns {import('./autobackup.js').BackupStore}
 */
export function googleStore() {
    return {
        id: `google:${account.email}`,
        photoName: async (key, size) => (await sha256Hex(`${key}:${size}`)).slice(0, 32),
        list: async () => {
            const folders = await findFolders();
            folder = privateFolder(folders);
            /** @type {DriveFile[]} */
            const files = [];
            // Pro obnovu platí fotky odkudkoli, ale nová složka musí být úplná i bez té staré.
            /** @type {Set<string>} */
            let stored = new Set();
            for (const f of folders) {
                const inside = await findFiles(`'${f.id}' in parents`);
                if (f.id === folder) stored = new Set(inside.filter(isPhoto).map(photoKey));
                files.push(...inside);
            }
            files.sort((a, b) => Date.parse(b.createdTime) - Date.parse(a.createdTime));
            photoIds = new Map(files.filter(isPhoto).map((f) => [photoKey(f), f.id]));
            return {
                photos: stored,
                snapshots: files.filter(isSnapshot).map((f) => ({
                    id: f.id,
                    at: f.createdTime,
                    bytes: Number(f.size) || 0,
                    counts: { finds: Number(f.appProperties?.nalezy) || 0, tracks: Number(f.appProperties?.vypravy) || 0, photos: Number(f.appProperties?.fotky) || 0 }
                }))
            };
        },
        prepare: async () => {
            if (!folder) folder = await ensureFolder();
        },
        putPhoto: async (name, blob) => {
            const type = blob.type || 'image/jpeg';
            const id = await upload(
                { name: `foto-${name.slice(0, 12)}.${type.split('/')[1] || 'jpg'}`, parents: [folder], appProperties: { lovec: 'foto', jmeno: name } },
                blob.type ? blob : new Blob([blob], { type })
            );
            photoIds.set(name, id);
        },
        putSnapshot: async (snap, counts) => {
            const stamp = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace('T', ' ').replace(':', '.');
            await upload({
                name: `Záloha ${stamp}.json`,
                parents: [folder],
                appProperties: { lovec: 'snimek', nalezy: String(counts.finds), vypravy: String(counts.tracks), fotky: String(counts.photos) }
            }, new Blob([JSON.stringify(snap)], { type: 'application/json' }));
            // Úklid starých verzí nesmí shodit zálohu, která se už povedla.
            try {
                const files = await findFiles(`'${folder}' in parents and appProperties has { key='lovec' and value='snimek' }`);
                for (const old of expiredSnapshots(files)) await drive(`${API}/drive/v3/files/${encodeURIComponent(old.id)}`, { method: 'DELETE' });
            } catch {
                // Příště.
            }
        },
        getSnapshot: async (id) => (await drive(`${API}/drive/v3/files/${encodeURIComponent(id)}?alt=media`)).json(),
        getPhoto: async (name) => {
            const id = photoIds.get(name);
            if (!id) return null;
            try {
                return new Uint8Array(await (await drive(`${API}/drive/v3/files/${encodeURIComponent(id)}?alt=media`)).arrayBuffer());
            } catch (err) {
                if (err instanceof GoogleError && err.status === 404) return null;
                throw err;
            }
        },
        removeAll: async () => {
            for (const f of await findFolders()) await drive(`${API}/drive/v3/files/${encodeURIComponent(f.id)}`, { method: 'DELETE' });
            folder = '';
            photoIds.clear();
        }
    };
}

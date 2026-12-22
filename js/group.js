// @ts-check
// Společná výprava: lidé se stejným kódem se vidí na mapě i s tím, co prošli. Data se šifrují v telefonu.

import { GROUP_ENDPOINT, STORAGE_GROUP } from './data.js';
import { closeModals, openModal, showConfirm } from './dialogs.js';
import { fmtDist, haversineDistance, isValidCoord } from './geo.js';
import { esc, sanitizeTrack } from './io.js';
import { byId, callAction, emit, inputEl, on, registerAction, state, toast } from './state.js';
import { getAllTracks, readJSON, safeSetItem, saveTrackRecord } from './storage.js';
import {
    TRIP_CODE_LENGTH,
    base64ToBytes,
    decryptBytes,
    deriveTripKeys,
    encryptBytes,
    generateBackupCode,
    normalizeBackupCode,
    packJson,
    randomSecret,
    sha256Hex,
    unpackJson
} from './vault.js';

const SYNC_MS = 15000;
/** Stopa roste, proto se posílá jen občas; poloha pokaždé. */
const TRACK_MS = 60000;
const REQUEST_TIMEOUT_MS = 12000;
/** Po delší pauze (zavřená appka) se sdílení samo nerozběhne, musí ho potvrdit člověk. */
const AUTO_RESUME_MS = 30 * 60000;
const STALE_S = 120;
const MAX_NAME = 20;
const MAX_POINTS = 4000;
const MAX_SEGMENTS = 20;
/** Kdo odejde a vrátí se, je pro appku nový člověk; víc než tolik si jich nepamatuje. */
const MAX_REMEMBERED = 15;
const MAX_TRACK_BYTES = 64000;
const MAX_JSON_BYTES = 400000;
const COLORS = ['#7c3aed', '#db2777', '#0891b2', '#ea580c', '#4d7c0f', '#be123c', '#1d4ed8', '#a16207', '#0f766e'];

/**
 * @typedef {{ code: string, name: string, secret: string, joinedAt: number, lastAt: number, endsAt: number }} GroupConfig
 * @typedef {{
 *   id: string, name: string, color: string, lat: number, lng: number, acc: number, at: number, hasPos: boolean,
 *   segments: TrackTuplePoint[][], widthM: number
 * }} Member
 */

/** @type {GroupConfig | null} */
let config = null;
let savedName = '';
/** @type {{ token: string, encKey: CryptoKey, memberId: string } | null} */
let keys = null;
/** @type {Map<string, Member>} */
const members = new Map();
let active = false;
let busy = false;
let lastError = '';
let serverVersion = 0;
let walksVersion = 0;
let sentTrackAt = 0;
let sentTrackKey = '';
let sentPosition = false;
/** @type {number | null} */
let timer = null;
/** @type {L.LayerGroup | null} */
let layer = null;

class GroupError extends Error {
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
function persist() {
    safeSetItem(STORAGE_GROUP, JSON.stringify({ config, name: savedName }));
}

/**
 * @param {string} code
 * @returns {string}
 */
const formatCode = (code) => (code.match(/.{1,4}/g) || []).join('-');

/**
 * @param {string} path
 * @param {{ method?: string, body?: Uint8Array }} [opts]
 * @returns {Promise<any>}
 */
async function api(path, { method = 'POST', body } = {}) {
    if (!keys || !config) throw new GroupError('Výprava neběží.');
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
    try {
        const res = await fetch(GROUP_ENDPOINT + path, {
            method,
            headers: { Authorization: `Bearer ${keys.token}`, 'X-Clen': config.secret, 'Content-Type': 'application/octet-stream' },
            body: body ? new Uint8Array(body) : undefined,
            cache: 'no-store',
            signal: ctrl.signal
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new GroupError(data?.chyba || `Server odpověděl chybou ${res.status}.`, res.status);
        return data;
    } catch (err) {
        if (err instanceof GroupError) throw err;
        throw new GroupError('Bez signálu, zkusím to znovu.');
    } finally {
        clearTimeout(t);
    }
}

/**
 * Moje stopy od připojení: uložené výpravy i ta rozjetá.
 * @returns {TrackTuplePoint[][]}
 */
function mySegments() {
    if (!config) return [];
    const since = config.joinedAt;
    const all = state.tracks.filter((t) => t.source === 'gps' && (t.endedAt || 0) >= since).map((t) => t.points);
    if (state.activeTrack) all.push(state.activeTrack.points);
    return all
        .map((points) => points.filter((p) => !p[2] || p[2] >= since))
        .filter((points) => points.length > 1)
        .slice(-MAX_SEGMENTS);
}

/**
 * @param {number} step 1 = každý bod, 2 = každý druhý…
 * @returns {Promise<Uint8Array>}
 */
async function packTrack(step) {
    const thin = mySegments().map((seg) => seg
        .filter((_, i) => i % step === 0 || i === seg.length - 1)
        .map((p) => [Math.round(p[0] * 1e5), Math.round(p[1] * 1e5), Math.round((p[2] || 0) / 1000)]));
    return packJson({ s: thin, w: state.activeTrack?.swathWidthM || state.mapPrefs.swathWidthM || 0 });
}

/**
 * Šifrovaná stopa, která se vejde do limitu serveru; dlouhá se prořídí.
 * @returns {Promise<Uint8Array | null>} null = od minula se nic nezměnilo
 */
async function buildTrack() {
    if (!keys) return null;
    const segs = mySegments();
    const count = segs.reduce((n, s) => n + s.length, 0);
    const key = `${segs.length}:${count}`;
    if (!count || key === sentTrackKey || Date.now() - sentTrackAt < TRACK_MS) return null;
    let step = Math.max(1, Math.ceil(count / MAX_POINTS));
    let packed = await packTrack(step);
    while (packed.length > MAX_TRACK_BYTES) packed = await packTrack(step *= 2);
    const data = await encryptBytes(keys, packed, `stopa:${keys.memberId}`);
    sentTrackKey = key;
    sentTrackAt = Date.now();
    return data;
}

/**
 * @param {any} raw
 * @returns {{ name: string, lat: number, lng: number, acc: number, at: number, hasPos: boolean }}
 */
export function sanitizePosition(raw) {
    const lat = Number(raw?.lat);
    const lng = Number(raw?.lng);
    const hasPos = raw?.lat !== null && isValidCoord(lat, lng);
    return {
        name: String(raw?.n ?? '').trim().slice(0, MAX_NAME) || 'Bez jména',
        lat: hasPos ? lat : 0,
        lng: hasPos ? lng : 0,
        acc: Math.min(9999, Math.max(0, Math.round(Number(raw?.a) || 0))),
        at: Math.min(Date.now(), Math.max(0, Number(raw?.t) || 0)),
        hasPos
    };
}

/**
 * Cizí data mají strop na počet bodů, ať z nich mapa ani výpočet plochy nezamrznou.
 * @param {any} raw
 * @returns {{ segments: TrackTuplePoint[][], widthM: number }}
 */
export function sanitizeSharedTrack(raw) {
    /** @type {TrackTuplePoint[][]} */
    const segments = [];
    let left = MAX_POINTS + MAX_SEGMENTS;
    for (const seg of Array.isArray(raw?.s) ? raw.s.slice(0, MAX_SEGMENTS) : []) {
        /** @type {TrackTuplePoint[]} */
        const points = [];
        for (const p of Array.isArray(seg) ? seg.slice(0, left) : []) {
            const lat = Number(p?.[0]) / 1e5;
            const lng = Number(p?.[1]) / 1e5;
            if (!Array.isArray(p) || !isValidCoord(lat, lng)) continue;
            const t = Math.trunc(Number(p[2])) * 1000;
            points.push(t > 0 && t <= Date.now() + 60000 ? [lat, lng, t] : [lat, lng]);
        }
        left -= points.length;
        if (points.length > 1) segments.push(points);
    }
    const w = Number(raw?.w);
    return { segments, widthM: w >= 1 && w <= 10 ? w : 3 };
}

/**
 * @param {string} b64
 * @param {string} context
 * @returns {Promise<any>}
 */
async function open(b64, context) {
    if (!keys) return null;
    return unpackJson(await decryptBytes(keys, base64ToBytes(b64), context), MAX_JSON_BYTES);
}

/**
 * @param {any} list
 * @returns {Promise<void>}
 */
async function applyMembers(list) {
    const rows = Array.isArray(list) ? list.slice(0, 10) : [];
    const present = new Set(rows.map((r) => String(r.id)));
    let tracksChanged = false;
    for (const [id, m] of members) {
        if (present.has(id)) continue;
        // Kdo odešel, zmizí z mapy; to, co prošel, zůstává do konce mé výpravy započítané.
        if (m.hasPos) m.hasPos = false;
    }
    for (const row of rows) {
        const id = String(row.id);
        if (!/^[0-9a-f]{32}$/.test(id)) continue;
        try {
            const old = members.get(id);
            /** @type {Member} */
            const m = old || {
                id, name: '', color: COLORS[members.size % COLORS.length], lat: 0, lng: 0, acc: 0, at: 0, hasPos: false, segments: [], widthM: 3
            };
            if (typeof row.poloha === 'string') {
                Object.assign(m, sanitizePosition(await open(row.poloha, `poloha:${id}`)));
                m.at = Date.now() - Math.max(0, Number(row.stari) || 0) * 1000;
            }
            if (typeof row.stopa === 'string') {
                Object.assign(m, sanitizeSharedTrack(await open(row.stopa, `stopa:${id}`)));
                tracksChanged = true;
            }
            if (!old && m.name && members.size < MAX_REMEMBERED) {
                members.set(id, m);
                toast(`${m.name} je na výpravě s vámi.`, 3500);
            }
        } catch {
            // Poškozená nebo cizí zpráva: tenhle člověk se prostě neukáže.
        }
    }
    if (tracksChanged) {
        walksVersion++;
        emit('group:tracks');
    }
}

/** @returns {Promise<void>} */
async function sync() {
    if (!active || busy || !config || !keys || document.hidden) return;
    busy = true;
    try {
        const u = state.userMarker?.getLatLng();
        const pos = await encryptBytes(keys, await packJson({
            n: config.name,
            lat: u ? Number(u.lat.toFixed(6)) : null,
            lng: u ? Number(u.lng.toFixed(6)) : null,
            a: state.userAccuracy ?? 0
        }), `poloha:${keys.memberId}`);
        const track = await buildTrack();
        const body = new Uint8Array(4 + pos.length + (track?.length || 0));
        new DataView(body.buffer).setUint32(0, pos.length, true);
        body.set(pos, 4);
        if (track) body.set(track, 4 + pos.length);
        let res;
        try {
            res = await api(`/poloha?od=${serverVersion}`, { body });
        } catch (err) {
            // Neodeslaná stopa se musí poslat znovu.
            if (track) sentTrackAt = 0;
            if (track) sentTrackKey = '';
            throw err;
        }
        if (!active || !config) return;
        serverVersion = Number(res?.verze) || 0;
        config.endsAt = Date.parse(res?.konci) || config.endsAt;
        config.lastAt = Date.now();
        lastError = '';
        sentPosition = Boolean(u);
        persist();
        await applyMembers(res?.clenove);
    } catch (err) {
        if (err instanceof GroupError && !serverVersion && (err.status === 404 || err.status === 409)) {
            // První pokus o připojení: kód nesedí, nebo je výprava plná.
            finish();
            setNote(err.message);
            return;
        }
        if (err instanceof GroupError && err.status === 404) {
            const walked = membersWithTrack();
            finish();
            toast('Společná výprava skončila.', 4000);
            if (await askKeepTracks(walked)) await saveOthers(walked);
            return;
        }
        if (!(err instanceof GroupError && err.status === 429)) lastError = err instanceof Error ? err.message : 'Chyba sdílení.';
    } finally {
        busy = false;
        render();
    }
}

/** @returns {void} */
function startLoop() {
    active = true;
    serverVersion = 0;
    sentTrackAt = 0;
    sentTrackKey = '';
    sentPosition = false;
    if (timer !== null) window.clearInterval(timer);
    timer = window.setInterval(sync, SYNC_MS);
    callAction('map:init');
    state.gpsUserStopped = false;
    callAction('tracker:locateUser', !state.userMarker, false);
    void sync();
}

/** @returns {void} */
function finish() {
    active = false;
    if (timer !== null) window.clearInterval(timer);
    timer = null;
    config = null;
    keys = null;
    lastError = '';
    if (members.size) {
        members.clear();
        walksVersion++;
        emit('group:tracks');
    }
    persist();
    render();
}

/**
 * @param {string} code
 * @param {boolean} create
 * @returns {Promise<void>}
 */
async function join(code, create) {
    const name = (inputEl('group-name')?.value || '').trim().slice(0, MAX_NAME);
    if (!name) {
        setNote('Napište, jak vás mají ostatní vidět.');
        inputEl('group-name')?.focus();
        return;
    }
    if (busy) return;
    busy = true;
    setNote('Připojuji…');
    try {
        savedName = name;
        const now = Date.now();
        config = { code, name, secret: randomSecret(), joinedAt: now, lastAt: now, endsAt: now + 86400000 };
        await loadKeys();
        if (create) {
            const res = await api('/zalozit');
            config.endsAt = Date.parse(res?.konci) || config.endsAt;
        }
        setNote('');
    } catch (err) {
        config = null;
        keys = null;
        setNote(err instanceof Error ? err.message : 'Připojení se nepovedlo.');
        return;
    } finally {
        busy = false;
    }
    persist();
    startLoop();
    render();
}

/** @returns {Promise<void>} */
async function loadKeys() {
    if (!config) return;
    const derived = await deriveTripKeys(config.code);
    keys = { ...derived, memberId: (await sha256Hex(config.secret)).slice(0, 32) };
}

/** @returns {Member[]} */
const membersWithTrack = () => [...members.values()].filter((m) => m.segments.length).map((m) => ({ ...m }));

/**
 * @param {Member[]} walked
 * @returns {Promise<boolean>}
 */
async function askKeepTracks(walked) {
    if (!walked.length) return false;
    return showConfirm({
        title: 'Nechat si i stopy ostatních?',
        message: 'Uloží se mezi vaše výpravy, aby na poli dál bylo vidět, co už je prohledané. Do vašich kilometrů se nepočítají.',
        confirmLabel: 'Uložit stopy',
        cancelLabel: 'Neukládat'
    });
}

/** @returns {Promise<void>} */
async function leave() {
    if (!config) return;
    const walked = membersWithTrack();
    if (await askKeepTracks(walked)) await saveOthers(walked);
    active = false;
    // Rozjetý zápis by moji polohu po smazání vrátil zpátky.
    for (let i = 0; busy && i < 60; i++) await new Promise((r) => setTimeout(r, 250));
    let removed = true;
    try {
        await api('/ja', { method: 'DELETE' });
    } catch {
        removed = false;
    }
    finish();
    closeModals();
    toast(removed ? 'Sdílení skončilo a vaše poloha je ze serveru smazaná.' : 'Sdílení skončilo. Poslední poloha ze serveru zmizí do 24 hodin.', 4500);
}

/**
 * @param {Member[]} walked
 * @returns {Promise<void>}
 */
async function saveOthers(walked) {
    let id = Date.now();
    for (const m of walked) {
        for (const points of m.segments) {
            while (state.tracks.some((t) => t.id === id)) id++;
            const track = sanitizeTrack({
                id,
                name: `Stopa: ${m.name}`,
                startedAt: points[0][2] || id,
                endedAt: points[points.length - 1][2] || id,
                source: 'group',
                swathWidthM: m.widthM,
                points
            }, id);
            id++;
            if (track) await saveTrackRecord(track);
        }
    }
    state.tracks = await getAllTracks();
    emit('tracks:changed');
}

/** @returns {string} */
function inviteLink() {
    return `${location.origin}${location.pathname}#vyprava=${config?.code || ''}`;
}

/** @returns {Promise<void>} */
async function shareCode() {
    if (!config) return;
    const text = `Pojď se mnou na výpravu v Lovci Vltavínů. Kód: ${formatCode(config.code)}`;
    try {
        if (navigator.share) {
            await navigator.share({ title: 'Společná výprava', text, url: inviteLink() });
            return;
        }
        await navigator.clipboard.writeText(`${text}\n${inviteLink()}`);
        toast('Kód i odkaz jsou zkopírované.', 2500);
    } catch (err) {
        if (!(err instanceof Error && err.name === 'AbortError')) toast(formatCode(config.code), 8000);
    }
}

/**
 * @param {string} text
 * @returns {void}
 */
function setNote(text) {
    const el = byId('group-note');
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('hidden', !text);
}

/**
 * @param {Member} m
 * @returns {number} sekundy od poslední zprávy
 */
const ageOf = (m) => Math.max(0, Math.round((Date.now() - m.at) / 1000));

/**
 * @param {Member} m
 * @returns {string}
 */
function describeMember(m) {
    if (!m.hasPos) return 'poloha neznámá';
    const age = ageOf(m);
    const when = age < STALE_S ? '' : ` · před ${Math.round(age / 60)} min`;
    if (!state.userMarker) return `na mapě${when}`;
    const u = state.userMarker.getLatLng();
    return `${fmtDist(haversineDistance(u.lat, u.lng, m.lat, m.lng), true)} od vás${when}`;
}

/** @returns {void} */
function renderMap() {
    const map = state.map;
    if (!map) return;
    if (!layer) {
        map.createPane('groupPane').style.zIndex = '405';
        layer = L.layerGroup().addTo(map);
    }
    layer.clearLayers();
    if (state.appSettings.privateMode) return;
    for (const m of members.values()) {
        for (const points of m.segments) {
            L.polyline(points.map((p) => /** @type {[number, number]} */ ([p[0], p[1]])), {
                pane: 'groupPane', color: m.color, weight: 4, opacity: 0.75, interactive: false
            }).addTo(layer);
        }
        if (!m.hasPos) continue;
        L.marker([m.lat, m.lng], {
            icon: L.divIcon({
                className: 'group-marker',
                html: `<span style="background:${m.color}" data-stale="${ageOf(m) >= STALE_S}">${esc(m.name)}</span>`,
                iconSize: [0, 0]
            }),
            title: m.name,
            zIndexOffset: 500
        }).addTo(layer).on('click', openSheet);
    }
}

/** @returns {void} */
function render() {
    renderMap();
    const on_ = Boolean(config && active);
    const pill = byId('group-pill');
    if (pill) {
        pill.classList.toggle('hidden', !on_);
        pill.dataset.state = lastError ? 'error' : 'ok';
        const text = byId('group-pill-text');
        const others = [...members.values()].filter((m) => m.hasPos).length;
        if (text) text.textContent = lastError ? 'Bez spojení' : (others ? `Sdílím · ${others + 1}` : 'Sdílím polohu');
    }
    byId('group-off')?.classList.toggle('hidden', on_);
    byId('group-on')?.classList.toggle('hidden', !on_);
    if (!on_ || !config) return;
    const code = byId('group-code');
    if (code) code.textContent = formatCode(config.code);
    const info = byId('group-info');
    if (info) {
        const end = new Date(config.endsAt).toLocaleString('cs-CZ', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
        info.textContent = lastError || `Kód platí do ${end}.`;
    }
    const list = byId('group-members');
    if (list) {
        list.innerHTML = members.size
            ? [...members.values()].map((m) => `
                <button type="button" data-action="group-show" data-member="${m.id}" class="group-member">
                    <span class="group-dot" style="background:${m.color}"></span>
                    <span class="font-bold truncate">${esc(m.name)}</span>
                    <span class="ml-auto text-sm tabular-nums">${esc(describeMember(m))}</span>
                </button>`).join('')
            : '<p class="text-sm text-gray-600 dark:text-gray-300">Zatím jste tu sami. Pošlete kód ostatním.</p>';
    }
}

/** @returns {void} */
function openSheet() {
    const name = inputEl('group-name');
    if (name && !name.value) name.value = savedName;
    setNote('');
    render();
    openModal(byId('group-modal'));
}

/**
 * Odkaz z pozvánky jen předvyplní kód, sdílet se začne až po klepnutí na Připojit.
 * @returns {void}
 */
function readInvite() {
    const raw = location.hash.match(/^#vyprava=([^&]{1,40})$/)?.[1];
    if (!raw) return;
    history.replaceState(null, '', location.pathname + location.search);
    const code = normalizeBackupCode(raw, TRIP_CODE_LENGTH);
    const input = inputEl('group-code-input');
    if (!code || !input || (config && active)) return;
    input.value = formatCode(code);
    if (!state.appSettings.pinEnabled) openSheet();
}

/** @returns {Promise<void>} */
async function startGroup() {
    readInvite();
    window.addEventListener('hashchange', readInvite);
    if (!config) return;
    if (Date.now() >= config.endsAt) {
        finish();
        return;
    }
    if (Date.now() - config.lastAt > AUTO_RESUME_MS) {
        const again = !state.appSettings.pinEnabled && await showConfirm({
            title: 'Pokračovat ve společné výpravě?',
            message: 'Výprava ještě běží. Ostatní znovu uvidí vaši polohu.',
            confirmLabel: 'Pokračovat',
            cancelLabel: 'Ukončit'
        });
        if (!again) {
            await loadKeys();
            await leave();
            return;
        }
    }
    await loadKeys();
    startLoop();
}

/** @returns {void} */
export function initGroup() {
    const saved = readJSON(STORAGE_GROUP);
    if (saved && typeof saved === 'object') {
        savedName = String(saved.name ?? '').slice(0, MAX_NAME);
        const c = saved.config;
        if (c && normalizeBackupCode(c.code, TRIP_CODE_LENGTH) && /^[0-9a-f]{64}$/.test(c.secret) && Number(c.endsAt) > 0) {
            config = {
                code: c.code,
                name: String(c.name ?? '').slice(0, MAX_NAME),
                secret: c.secret,
                joinedAt: Number(c.joinedAt) || Date.now(),
                lastAt: Number(c.lastAt) || 0,
                endsAt: Number(c.endsAt)
            };
        }
    }
    registerAction('group:start', startGroup);
    registerAction('group:version', () => walksVersion);
    registerAction('group:walks', () => [...members.values()].flatMap((m) => m.segments.map((points) => ({ points, widthM: m.widthM }))));
    registerAction('group-open', openSheet);
    registerAction('group-create', () => join(generateBackupCode(TRIP_CODE_LENGTH), true));
    registerAction('group-join', () => {
        const code = normalizeBackupCode(inputEl('group-code-input')?.value, TRIP_CODE_LENGTH);
        if (!code) {
            setNote('Kód má 12 znaků, třeba A1B2-C3D4-E5F6.');
            return;
        }
        void join(code, false);
    });
    registerAction('group-share', shareCode);
    registerAction('group-leave', leave);
    registerAction('group-show', (/** @type {HTMLElement | undefined} */ el) => {
        const m = members.get(el?.dataset.member || '');
        if (!m?.hasPos) return;
        closeModals();
        callAction('nav:switchTab', 'map');
        state.map?.setView([m.lat, m.lng], Math.max(state.map.getZoom(), 17));
    });
    on('appSettings:changed', render);
    on('gps:updated', () => {
        // První zaměření se pošle hned, ať ostatní nečekají na další kolo.
        if (active && !sentPosition && state.userMarker && config && Date.now() - config.lastAt > 3500) void sync();
        if (active && byId('group-modal')?.classList.contains('open')) render();
    });
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) void sync();
    });
}

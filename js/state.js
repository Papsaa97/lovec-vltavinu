// @ts-check
// Sdílený reaktivní stav aplikace, sběrnice událostí, registr akcí a základní DOM pomocníci (Tier 0)

import { DEFAULT_MAP_PREFS, STORAGE_THEME } from './data.js';
import { findNearestSite } from './geo.js';

export const ALL_SITE_FIELDS = [
    'name', 'short', 'type', 'color', 'texture', 'sediment',
    'shape', 'depth', 'desc', 'history', 'risks', 'qty'
];

export const LAYER_ORDER = ['osm', 'ortofoto', 'dmr5g', 'sat', 'topo', 'ztm'];

/** @type {Record<string, string>} */
export const LAYER_BADGES = {
    osm: 'OSM',
    ortofoto: 'ORTO',
    dmr5g: 'DMR',
    sat: 'SAT',
    topo: 'TOPO',
    ztm: 'ZTM'
};

export const DEFAULT_MAP_CENTER = { lat: 49.0, lng: 14.6 };

/**
 * @returns {ThemeMode}
 */
function readInitialTheme() {
    if (typeof localStorage === 'undefined') return 'system';
    const stored = localStorage.getItem(STORAGE_THEME);
    if (stored === 'light' || stored === 'dark' || stored === 'sunlight' || stored === 'system') {
        return stored;
    }
    return 'system';
}

const initialTheme = readInitialTheme();

/** @type {AppState} */
export const state = {
    sites: [],
    privateSites: [],
    siteMeta: {},
    finds: [],
    tracks: [],
    polygons: [],
    offlineRegions: [],
    map: null,
    leafletLayers: {},
    leafletOverlays: {},
    activeMapLayerId: 'osm',
    userMarker: null,
    accuracyCircle: null,
    userAccuracy: null,
    gpsWatchId: null,
    gpsDesiredActive: false,
    gpsPausedByVisibility: false,
    gpsUserStopped: false,
    centerOnNextFix: false,
    markers: [],
    savedTrackPolylines: [],
    activeTrack: null,
    activeTrackPolyline: null,
    activeTrackTimer: null,
    wakeLockSentinel: null,
    currentTheme: initialTheme,
    backupStatus: {
        unsavedCount: 0,
        lastBackupAt: null
    },
    mapPrefs: JSON.parse(JSON.stringify(DEFAULT_MAP_PREFS)),
    appSettings: {
        theme: initialTheme,
        hapticsEnabled: true,
        privateMode: false,
        pinEnabled: false,
        webAuthnEnabled: false,
        unsavedChangesCount: 0,
        uiSize: 'large'
    }
};

// --- GETTERY / SETTERY ---
/** @returns {Site[]} */
export function getSites() { return state.sites; }
/** @param {Site[]} next */
export function setSites(next) { state.sites = Array.isArray(next) ? next : []; }

/** @returns {Find[]} */
export function getFinds() { return state.finds; }
/** @param {Find[]} next */
export function setFinds(next) { state.finds = Array.isArray(next) ? next : []; }

/** @returns {Track[]} */
export function getTracks() { return state.tracks; }
/** @param {Track[]} next */
export function setTracks(next) { state.tracks = Array.isArray(next) ? next : []; }

/** @returns {L.Map | null} */
export function getMap() { return state.map; }
/** @param {L.Map | null} next */
export function setMap(next) { state.map = next; }

/** @returns {ActiveTrackState | null} */
export function getActiveTrack() { return state.activeTrack; }
/** @param {ActiveTrackState | null} next */
export function setActiveTrack(next) { state.activeTrack = next; }

/** @returns {L.CircleMarker | null} */
export function getUserMarker() { return state.userMarker; }
/** @param {L.CircleMarker | null} next */
export function setUserMarker(next) { state.userMarker = next; }

/** @returns {ThemeMode} */
export function getCurrentTheme() { return state.currentTheme; }
/** @param {ThemeMode} next */
export function setCurrentTheme(next) {
    state.currentTheme = next;
    state.appSettings.theme = next;
}

// --- PUB/SUB SBĚRNICE UDÁLOSTÍ & REGISTR AKCÍ ---
/** @type {Map<string, Set<(detail?: any) => void>>} */
const listeners = new Map();

/** @type {Map<string, (...args: any[]) => any>} */
const actions = new Map();

/**
 * @param {string} event
 * @param {(detail?: any) => void} fn
 * @returns {() => void}
 */
export function on(event, fn) {
    let set = listeners.get(event);
    if (!set) {
        set = new Set();
        listeners.set(event, set);
    }
    set.add(fn);
    return () => {
        set?.delete(fn);
    };
}

/**
 * @param {string} event
 * @param {any} [detail]
 * @returns {void}
 */
export function emit(event, detail) {
    const set = listeners.get(event);
    if (!set || !set.size) return;
    for (const fn of Array.from(set)) {
        fn(detail);
    }
}

/**
 * @param {string} name
 * @param {(...args: any[]) => any} fn
 * @returns {void}
 */
export function registerAction(name, fn) {
    actions.set(name, fn);
}

/**
 * @param {string} name
 * @param {...any} args
 * @returns {any}
 */
export function callAction(name, ...args) {
    const fn = actions.get(name);
    return fn ? fn(...args) : undefined;
}

// --- TYPED DOM POMOCNÍCI ---
/**
 * @param {string} id
 * @returns {HTMLElement | null}
 */
export function byId(id) {
    return typeof document !== 'undefined' ? document.getElementById(id) : null;
}

/**
 * @param {string} id
 * @returns {HTMLInputElement | null}
 */
export function inputEl(id) {
    const el = byId(id);
    return el instanceof HTMLInputElement ? el : null;
}

/**
 * @param {string} id
 * @returns {HTMLSelectElement | null}
 */
export function selectEl(id) {
    const el = byId(id);
    return el instanceof HTMLSelectElement ? el : null;
}

/**
 * @param {string} id
 * @returns {HTMLTextAreaElement | null}
 */
export function textareaEl(id) {
    const el = byId(id);
    return el instanceof HTMLTextAreaElement ? el : null;
}

/**
 * @param {string} id
 * @returns {HTMLButtonElement | null}
 */
export function buttonEl(id) {
    const el = byId(id);
    return el instanceof HTMLButtonElement ? el : null;
}

/**
 * @param {string} id
 * @returns {HTMLImageElement | null}
 */
export function imgEl(id) {
    const el = byId(id);
    return el instanceof HTMLImageElement ? el : null;
}

/**
 * @param {string} id
 * @returns {HTMLAnchorElement | null}
 */
export function anchorEl(id) {
    const el = byId(id);
    return el instanceof HTMLAnchorElement ? el : null;
}

// --- UI A DOMÉNOVÍ POMOCNÍCI ---
/** @type {number | null} */
let toastTimer = null;

/**
 * @param {string} name
 * @param {string} [cls]
 * @returns {string}
 */
export function iconSvg(name, cls = 'icon') {
    return `<svg class="${cls}" aria-hidden="true"><use href="icons/sprite.svg#${name}"></use></svg>`;
}

/**
 * @param {string} msg
 * @param {number} [ms]
 * @returns {void}
 */
export function toast(msg, ms = 2800) {
    const el = byId('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
        el.classList.remove('show');
        toastTimer = null;
    }, ms);
}

/**
 * @param {string} msg
 * @param {string} actionLabel
 * @param {() => void} onAction
 * @param {number} [ms]
 * @returns {void}
 */
export function toastWithAction(msg, actionLabel, onAction, ms = 5000) {
    const el = byId('toast');
    if (!el) return;
    el.textContent = '';
    const span = document.createElement('span');
    span.textContent = msg + ' ';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ml-2 px-2.5 py-0.5 rounded-lg bg-emerald-500 text-gray-950 font-bold text-xs cursor-pointer pointer-events-auto';
    btn.textContent = actionLabel;
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        el.classList.remove('show');
        if (toastTimer !== null) {
            window.clearTimeout(toastTimer);
            toastTimer = null;
        }
        onAction();
    });
    el.append(span, btn);
    el.classList.add('show');
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
        el.classList.remove('show');
        toastTimer = null;
    }, ms);
}

/**
 * @param {unknown} val
 * @returns {number}
 */
export function parseWeight(val) {
    const n = parseFloat(String(val ?? '').replace(',', '.'));
    return Number.isFinite(n) && n >= 0 ? n : 0;
}

/**
 * @param {BlobPart} content
 * @param {string} type
 * @param {string} filename
 * @returns {void}
 */
export function downloadBlob(content, type, filename) {
    const a = document.createElement('a');
    const url = URL.createObjectURL(new Blob([content], { type }));
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * @returns {boolean}
 */
export function isMapPageActive() {
    return Boolean(byId('page-map')?.classList.contains('active'));
}

/**
 * @param {number} lat
 * @param {number} lng
 * @returns {string}
 */
export function resolveNearestSiteLabel(lat, lng) {
    const res = findNearestSite(lat, lng, state.sites, 15000);
    return res ? res.site.name : '';
}

/**
 * @param {number} [delta]
 * @returns {number}
 */
export function markUnsavedChange(delta = 1) {
    state.backupStatus.unsavedCount = Math.max(0, state.backupStatus.unsavedCount + delta);
    state.appSettings.unsavedChangesCount = state.backupStatus.unsavedCount;
    emit('backup:status', { ...state.backupStatus });
    return state.backupStatus.unsavedCount;
}

/**
 * @returns {void}
 */
export function clearUnsavedChanges() {
    state.backupStatus.unsavedCount = 0;
    state.backupStatus.lastBackupAt = Date.now();
    state.appSettings.unsavedChangesCount = 0;
    emit('backup:status', { ...state.backupStatus });
}

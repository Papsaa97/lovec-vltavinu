// @ts-check
// Databáze lokalit, detail lokality s počasím „Po dešti“, průvodce oblastmi a editor lokalit (Tier 3)

import { checkProtectedAreas, describeAopkLegalNotice } from './aopk.js';
import {
    DEFAULT_SITES,
    REGION_DATA,
    REGION_DEFAULTS,
    SITE_TYPES,
    STORAGE_PRIVATE_SITES,
    STORAGE_SITE_META,
    STORAGE_SITES,
    STORAGE_SITES_SCHEMA,
    typeOf
} from './data.js';
import {
    buildMapyCzUrl,
    buildNavigationUrl,
    fmtCoord,
    fmtDist,
    haversineDistance,
    isValidCoord
} from './geo.js';
import {
    esc,
    generateSiteSlug,
    normalizeSearchText,
    sanitizeSite,
    sanitizeSiteMetaMap
} from './io.js';
import { FIELD_STATUS_LABELS, consentStatus, normalizeFieldStatus } from './fields.js';
import { computeCoverageInBackground, formatPolygonArea } from './polygons.js';
import { readJSON, safeSetItem } from './storage.js';
import { fetchSiteWeather, formatWeatherCacheBadgeDate } from './weather.js';
import {
    ALL_SITE_FIELDS,
    DEFAULT_MAP_CENTER,
    anchorEl,
    byId,
    callAction,
    emit,
    iconSvg,
    inputEl,
    markUnsavedChange,
    on,
    registerAction,
    selectEl,
    state,
    toast,
    toastWithAction
} from './state.js';
import { closeModals, openModal, showAlert, showConfirm } from './dialogs.js';

let sortMode = 'default';
/** @type {number | null} */
let currentSiteIndex = null;
/** @type {'public' | 'private'} */
let currentSiteScope = 'public';
/** @type {RegionKey | null} */
let currentRegionKey = null;
let weatherReqSeq = 0;
let aopkReqSeq = 0;
let geologyReqSeq = 0;
let sitesInitialized = false;

/**
 * @returns {number | null}
 */
export function getCurrentSiteIndex() {
    return currentSiteIndex;
}

/**
 * @returns {'public' | 'private'}
 */
export function getCurrentSiteScope() {
    return currentSiteScope;
}

/**
 * @param {Site} s
 * @returns {RegionKey}
 */
export function getRegionKey(s) {
    return typeOf(s).region;
}

/**
 * @returns {void}
 */
export function updateCount() {
    const countEl = byId('db-total-count');
    if (countEl) countEl.innerText = String(state.sites.length);
    const privEl = byId('private-sites-count');
    if (privEl) privEl.innerText = String(state.privateSites.length);
}

const LEGACY_SHORT_DESCS = new Set([
    'Centrální naleziště.',
    'Zdroj nejkrásnějších vltavínů světa.',
    'Naleziště vrstvených vltavínů.',
    'Velké moravské vltavíny.',
    'Vodově zbarvené unikáty.',
    'Lesklé.',
    'Matné.',
    'Štěrky.',
    'Historický nález.'
]);

/**
 * Párování a migrace uložených lokalit (včetně staršího schématu z v3) bez posunu indexů při poškozených položkách.
 * @param {any[]} raw
 * @param {boolean} needsSchemaUpgrade
 * @returns {{ sites: Site[], changed: boolean }}
 */
export function upgradeStoredSites(raw, needsSchemaUpgrade) {
    /** @type {Array<{ rawEntry: any, site: Site }>} */
    const paired = [];
    for (const rawEntry of raw) {
        const site = sanitizeSite(rawEntry);
        if (site !== null) {
            paired.push({ rawEntry, site });
        }
    }
    if (!paired.length) {
        return { sites: [], changed: false };
    }
    if (!needsSchemaUpgrade) {
        return { sites: paired.map((entry) => entry.site), changed: false };
    }

    /** @type {Map<string, Site>} */
    const byIdMap = new Map();
    /** @type {Map<string, Site>} */
    const byNameMap = new Map();
    for (const def of DEFAULT_SITES) {
        if (def.id !== undefined) byIdMap.set(String(def.id), def);
        byNameMap.set(def.name, def);
    }

    let changed = paired.length !== raw.length;
    const upgraded = paired.map(({ rawEntry, site }) => {
        const def = (site.id !== undefined && byIdMap.get(String(site.id))) || byNameMap.get(site.name);
        if (!def) return site;

        const hadDesc = Boolean(rawEntry?.desc && String(rawEntry.desc).trim().length > 0);
        const isLegacyPlaceholder = hadDesc && LEGACY_SHORT_DESCS.has(String(rawEntry.desc).trim());
        const next = { ...site };
        if (!rawEntry?.id && def.id !== undefined) {
            next.id = def.id;
            changed = true;
        }
        if (!hadDesc || isLegacyPlaceholder) {
            next.desc = def.desc;
            if (!rawEntry?.color) next.color = def.color;
            if (!rawEntry?.texture) next.texture = def.texture;
            if (!rawEntry?.sediment) next.sediment = def.sediment;
            if (!rawEntry?.shape) next.shape = def.shape;
            if (!rawEntry?.depth) next.depth = def.depth;
            if (!rawEntry?.history) next.history = def.history;
            if (!rawEntry?.qty) next.qty = def.qty;
            if (!rawEntry?.risks) next.risks = def.risks;
            changed = true;
        }
        return next;
    });

    return { sites: upgraded, changed };
}

/**
 * @returns {void}
 */
export function loadSites() {
    /** @type {Set<string>} */
    const factoryIds = new Set();
    /** @type {Set<string>} */
    const factoryNames = new Set();
    for (const d of DEFAULT_SITES) {
        if (d.id !== undefined) factoryIds.add(String(d.id));
        factoryNames.add(normalizeSearchText(d.name));
    }

    /** @type {Site[]} */
    const privateList = [];
    /** @type {Set<string>} */
    const seenPrivateKeys = new Set();
    /** @param {Site} s */
    const pushPrivate = (s) => {
        const privSite = { ...s, isPrivate: true };
        const key = `${normalizeSearchText(privSite.name)}|${privSite.lat.toFixed(5)}|${privSite.lng.toFixed(5)}`;
        if (seenPrivateKeys.has(key)) return;
        seenPrivateKeys.add(key);
        privateList.push(privSite);
    };

    const rawPrivate = readJSON(STORAGE_PRIVATE_SITES);
    if (Array.isArray(rawPrivate)) {
        for (const item of rawPrivate) {
            const clean = sanitizeSite(item);
            if (clean) pushPrivate(clean);
        }
    }

    let migratedPrivate = false;
    const raw = readJSON(STORAGE_SITES);
    if (Array.isArray(raw)) {
        const needsSchemaUpgrade = typeof localStorage !== 'undefined' &&
            localStorage.getItem(STORAGE_SITES_SCHEMA) !== '2';
        const { sites: upgraded, changed } = upgradeStoredSites(raw, needsSchemaUpgrade);
        /** @type {Site[]} */
        const publicList = [];
        for (const s of upgraded) {
            const isFactory = (s.id !== undefined && factoryIds.has(String(s.id))) ||
                factoryNames.has(normalizeSearchText(s.name));
            if (s.isPrivate || !isFactory) {
                pushPrivate(s);
                migratedPrivate = true;
            } else {
                publicList.push({ ...s, isPrivate: false });
            }
        }
        state.sites = publicList.length ? publicList : JSON.parse(JSON.stringify(DEFAULT_SITES));
        if (needsSchemaUpgrade || migratedPrivate) {
            if (changed || migratedPrivate) {
                safeSetItem(STORAGE_SITES, JSON.stringify(state.sites));
            }
            safeSetItem(STORAGE_SITES_SCHEMA, '2');
        }
    } else {
        state.sites = JSON.parse(JSON.stringify(DEFAULT_SITES));
    }

    state.privateSites = privateList;
    if (migratedPrivate) {
        safeSetItem(STORAGE_PRIVATE_SITES, JSON.stringify(state.privateSites));
    }
    state.siteMeta = sanitizeSiteMetaMap(readJSON(STORAGE_SITE_META));
    updateCount();
}

/**
 * @returns {boolean}
 */
export function saveSites() {
    if (!safeSetItem(STORAGE_SITES, JSON.stringify(state.sites))) {
        void showAlert({ title: 'Plná paměť', message: 'Uložení se nezdařilo – paměť prohlížeče (localStorage) je plná.', tone: 'danger' });
        return false;
    }
    updateCount();
    renderSitesList();
    emit('sites:changed');
    return true;
}

/**
 * @returns {boolean}
 */
export function savePrivateSites() {
    if (!safeSetItem(STORAGE_PRIVATE_SITES, JSON.stringify(state.privateSites))) {
        void showAlert({ title: 'Plná paměť', message: 'Uložení soukromých míst se nezdařilo – paměť prohlížeče (localStorage) je plná.', tone: 'danger' });
        return false;
    }
    updateCount();
    renderSitesList();
    emit('sites:changed');
    return true;
}

/**
 * @returns {boolean}
 */
export function saveSiteMeta() {
    emit('sites:metaChanged');
    return safeSetItem(STORAGE_SITE_META, JSON.stringify(state.siteMeta));
}

/**
 * @returns {Promise<void>}
 */
export async function resetDatabase() {
    const ok = await showConfirm({
        title: 'Obnovit výchozí lokality?',
        message: 'Opravdu obnovit tovární databázi lokalit? Vaše soukromá místa, deníky i nálezy v Zápisníku zůstanou zachovány.',
        confirmLabel: 'Obnovit databázi',
        danger: true
    });
    if (!ok) return;
    localStorage.removeItem(STORAGE_SITES);
    state.sites = JSON.parse(JSON.stringify(DEFAULT_SITES));
    updateCount();
    renderSitesList();
    emit('sites:changed');
    toast('Veřejná databáze lokalit obnovena.');
}

/**
 * @param {number} lat
 * @param {number} lng
 * @returns {Promise<void>}
 */
async function loadWeatherForSiteModal(lat, lng) {
    const reqId = ++weatherReqSeq;
    const badgeEl = byId('weather-badge');
    const metricsEl = byId('weather-metrics');
    const extraEl = byId('weather-field-extra');
    const tipEl = byId('weather-tip');
    if (!badgeEl || !metricsEl || !tipEl) return;

    badgeEl.className = 'badge bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300';
    badgeEl.innerText = 'Zjišťuji…';
    metricsEl.classList.add('hidden');
    if (extraEl) {
        extraEl.innerHTML = '';
        extraEl.classList.add('hidden');
    }
    tipEl.innerText = 'Načítám srážková data pro tuto lokalitu…';

    const res = await fetchSiteWeather(lat, lng);
    if (reqId !== weatherReqSeq) return;

    if (res.status === 'ok' && res.data) {
        const d = res.data;
        /** @type {Record<WeatherRating, string>} */
        const badgeStyles = {
            ideal: 'badge badge-safe',
            raining: 'badge badge-rare',
            moderate: 'badge badge-moravia',
            upcoming: 'badge badge-cheb',
            dry: 'badge bg-gray-200 dark:bg-gray-800 text-gray-700 dark:text-gray-300'
        };
        badgeEl.className = badgeStyles[d.rating] || badgeStyles.dry;
        badgeEl.innerText = d.currentTemp !== null ? `${d.label} · ${d.currentTemp} °C` : d.label;

        const w24 = byId('weather-24h');
        const w72 = byId('weather-72h');
        const wn24 = byId('weather-next24h');
        if (w24) w24.innerText = `${d.rain24h} mm`;
        if (w72) w72.innerText = `${d.rain72h} mm`;
        if (wn24) wn24.innerText = `${d.forecast24h} mm`;
        metricsEl.classList.remove('hidden');

        if (extraEl) {
            /** @type {string[]} */
            const chips = [];
            if (d.soilTemp0cm !== null && d.soilTemp0cm !== undefined) {
                chips.push(`<span class="px-2 py-0.5 rounded bg-white/80 dark:bg-gray-900/60 border border-sky-200/60 dark:border-sky-900/50 text-[11px] tabular-nums">Půda: <strong>${d.soilTemp0cm} °C</strong></span>`);
            }
            if (d.sunshineHours24h !== null && d.sunshineHours24h !== undefined) {
                chips.push(`<span class="px-2 py-0.5 rounded bg-white/80 dark:bg-gray-900/60 border border-sky-200/60 dark:border-sky-900/50 text-[11px] tabular-nums">Slunce: <strong>${d.sunshineHours24h} h</strong></span>`);
            }
            if (d.daylightText) {
                chips.push(`<span class="px-2 py-0.5 rounded bg-amber-50 dark:bg-amber-950/40 border border-amber-200/70 dark:border-amber-800/60 text-amber-800 dark:text-amber-200 text-[11px] font-semibold">${esc(d.daylightText)}</span>`);
            }
            if (d.frostRisk24h) {
                chips.push(`<span class="px-2 py-0.5 rounded bg-red-100 dark:bg-red-950/60 border border-red-300 dark:border-red-800 text-red-800 dark:text-red-300 text-[11px] font-bold">Riziko mrazu / promrzlá půda</span>`);
            }
            if (res.cached && res.cachedAt) {
                const dateFmt = formatWeatherCacheBadgeDate(res.cachedAt);
                chips.push(`<span class="px-2 py-0.5 rounded bg-gray-200/80 dark:bg-gray-800 text-gray-700 dark:text-gray-300 text-[11px] font-semibold">Offline data · z ${esc(dateFmt)}</span>`);
            }
            extraEl.innerHTML = chips.join('');
            extraEl.classList.toggle('hidden', chips.length === 0);
        }

        tipEl.innerText = d.tip;
    } else {
        badgeEl.className = 'badge bg-gray-200 dark:bg-gray-800 text-gray-600 dark:text-gray-400';
        badgeEl.innerText = 'Offline';
        metricsEl.classList.add('hidden');
        if (extraEl) {
            extraEl.innerHTML = '';
            extraEl.classList.add('hidden');
        }
        tipEl.innerText = res.status === 'offline' && res.stale
            ? 'Offline – uložená data jsou starší než 7 dní (zastaralá).'
            : 'Offline režim – úhrn srážek se načte automaticky po připojení.';
    }
}

/**
 * @param {unknown} v
 * @returns {string}
 */
function cleanGeologyAttr(v) {
    if (v === null || v === undefined) return '';
    const cleaned = String(v).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (!cleaned || cleaned === 'Null' || cleaned === 'null') return '';
    return cleaned;
}

/**
 * @param {number} lat
 * @param {number} lng
 * @returns {Promise<void>}
 */
async function loadAopkForSiteModal(lat, lng) {
    const reqId = ++aopkReqSeq;
    const box = byId('site-aopk-box');
    const titleEl = byId('site-aopk-title');
    const descEl = byId('site-aopk-desc');
    const linkEl = anchorEl('site-aopk-link');
    if (!box || !titleEl || !descEl) return;

    box.classList.add('hidden');
    titleEl.textContent = '';
    descEl.textContent = '';
    linkEl?.classList.add('hidden');

    /**
     * @param {AopkHit[]} hits
     * @returns {void}
     */
    const renderHits = (hits) => {
        if (reqId !== aopkReqSeq) return;
        if (!hits.length) {
            box.classList.add('hidden');
            titleEl.textContent = '';
            descEl.textContent = '';
            linkEl?.classList.add('hidden');
            return;
        }

        const summary = hits.map((h) => `${h.kat} ${h.nazev}`).join(' · ');
        titleEl.textContent = `Chráněné území AOPK ČR: ${summary}`;
        descEl.textContent = describeAopkLegalNotice(hits[0]);
        if (linkEl && hits[0].url) {
            linkEl.href = hits[0].url;
            linkEl.classList.remove('hidden');
        } else {
            linkEl?.classList.add('hidden');
        }
        box.classList.remove('hidden');
    };

    const hits = await checkProtectedAreas(lat, lng, {
        onOfflineHits: (offlineHits) => {
            if (offlineHits.length) renderHits(offlineHits);
        }
    });
    renderHits(hits);
}

/**
 * @param {number} lat
 * @param {number} lng
 * @returns {Promise<void>}
 */
async function loadGeologyForSiteModal(lat, lng) {
    const reqId = ++geologyReqSeq;
    const badgeEl = byId('site-geology-badge');
    const contentEl = byId('site-geology-content');
    if (!badgeEl || !contentEl) return;

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        badgeEl.className = 'badge whitespace-nowrap shrink-0 bg-gray-200 dark:bg-gray-800 text-gray-600 dark:text-gray-400';
        badgeEl.textContent = 'Offline';
        contentEl.textContent = 'Offline režim – geologie ČGS 1:50 000 nedostupná.';
        return;
    }

    badgeEl.className = 'badge whitespace-nowrap shrink-0 bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300';
    badgeEl.textContent = 'Načítám…';
    contentEl.textContent = 'Zjišťuji podložní horninu z ČGS…';

    const params = new URLSearchParams({
        geometry: `${lng},${lat}`,
        geometryType: 'esriGeometryPoint',
        sr: '4326',
        layers: 'all:2',
        tolerance: '2',
        mapExtent: `${lng - 0.02},${lat - 0.02},${lng + 0.02},${lat + 0.02}`,
        imageDisplay: '256,256,96',
        returnGeometry: 'false',
        f: 'json'
    });
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? window.setTimeout(() => controller.abort(), 4500) : null;

    try {
        const res = await fetch(
            `https://mapy.geology.cz/arcgis/rest/services/Geologie/GEOCR50_mobil/MapServer/identify?${params.toString()}`,
            { signal: controller?.signal }
        );
        if (reqId !== geologyReqSeq) return;
        if (!res.ok) throw new Error('HTTP');
        const json = await res.json();
        if (reqId !== geologyReqSeq) return;
        if (!json || json.error || !Array.isArray(json.results) || !json.results.length) {
            badgeEl.className = 'badge whitespace-nowrap shrink-0 bg-gray-200 dark:bg-gray-800 text-gray-600 dark:text-gray-400';
            badgeEl.textContent = 'Nedostupné';
            contentEl.textContent = 'Geologická vrstva ČGS dočasně nedostupná.';
            return;
        }

        const attrs = json.results[0]?.attributes || {};
        const rock = cleanGeologyAttr(attrs['Hornina']);
        const rockType = cleanGeologyAttr(attrs['Horninový typ']);
        const era = cleanGeologyAttr(attrs['Éra']);
        const system = cleanGeologyAttr(attrs['Útvar']);
        const genesis = cleanGeologyAttr(attrs['Geneze']);
        const region = cleanGeologyAttr(attrs['Region']) || cleanGeologyAttr(attrs['Oblast']);
        const mineral = cleanGeologyAttr(attrs['Minerální složení']);

        if (!rock && !rockType && !system && !region) {
            badgeEl.className = 'badge whitespace-nowrap shrink-0 bg-gray-200 dark:bg-gray-800 text-gray-600 dark:text-gray-400';
            badgeEl.textContent = 'Nedostupné';
            contentEl.textContent = 'Geologická vrstva ČGS dočasně nedostupná.';
            return;
        }

        badgeEl.className = 'badge whitespace-nowrap shrink-0 badge-moravia';
        badgeEl.textContent = 'ČGS 1:50 000';

        /** @type {string[]} */
        const rows = [];
        if (rock) rows.push(`<div><strong>Hornina:</strong> ${esc(rock)}</div>`);
        if (rockType) rows.push(`<div><strong>Typ:</strong> ${esc(rockType)}</div>`);
        const strat = [system, era, genesis].filter(Boolean).join(' · ');
        if (strat) rows.push(`<div><strong>Stáří / geneze:</strong> ${esc(strat)}</div>`);
        if (region) rows.push(`<div><strong>Oblast:</strong> ${esc(region)}</div>`);
        if (mineral) rows.push(`<div><strong>Složení:</strong> ${esc(mineral)}</div>`);
        contentEl.innerHTML = rows.join('');
    } catch {
        if (reqId !== geologyReqSeq) return;
        badgeEl.className = 'badge whitespace-nowrap shrink-0 bg-gray-200 dark:bg-gray-800 text-gray-600 dark:text-gray-400';
        badgeEl.textContent = 'Nedostupné';
        contentEl.textContent = 'Geologická vrstva ČGS dočasně nedostupná.';
    } finally {
        if (timer !== null) window.clearTimeout(timer);
    }
}

let sitesTab = 'public';

/**
 * @param {'public' | 'private' | string} tab
 * @returns {void}
 */
export function setSitesTab(tab) {
    sitesTab = tab === 'private' ? 'private' : 'public';
    const pubBtn = byId('sites-tab-public');
    const privBtn = byId('sites-tab-private');
    if (pubBtn) {
        pubBtn.classList.toggle('active', sitesTab === 'public');
        pubBtn.setAttribute('aria-selected', sitesTab === 'public' ? 'true' : 'false');
    }
    if (privBtn) {
        privBtn.classList.toggle('active', sitesTab === 'private');
        privBtn.setAttribute('aria-selected', sitesTab === 'private' ? 'true' : 'false');
    }
    renderSitesList();
}

/**
 * @param {number | null} i
 * @param {'public' | 'private'} [scope]
 * @returns {Site | null}
 */
function getSiteByScope(i, scope = currentSiteScope) {
    if (i === null || !Number.isFinite(i)) return null;
    const arr = scope === 'private' ? state.privateSites : state.sites;
    return arr[i] || null;
}

/**
 * @param {Site} s
 * @returns {string}
 */
function getSiteMetaKey(s) {
    if (s.id !== undefined && s.id !== null && String(s.id).trim() !== '') {
        return String(s.id);
    }
    return generateSiteSlug(s.name) || `${s.lat.toFixed(4)}_${s.lng.toFixed(4)}`;
}

/**
 * @param {Site} s
 * @returns {SiteMeta}
 */
function ensureSiteMeta(s) {
    const key = getSiteMetaKey(s);
    const existing = state.siteMeta[key];
    if (existing) return existing;
    /** @type {SiteMeta} */
    const created = {
        siteId: key,
        status: '',
        rating: 0,
        visits: [],
        updatedAt: Date.now()
    };
    state.siteMeta[key] = created;
    return created;
}

/**
 * @param {Site} s
 * @returns {void}
 */
function renderSiteJournal(s) {
    const key = getSiteMetaKey(s);
    const meta = state.siteMeta[key] || { siteId: key, status: '', rating: 0, visits: [], updatedAt: 0 };

    const statusSel = selectEl('site-field-status');
    if (statusSel) statusSel.value = meta.status || '';

    document.querySelectorAll('#site-journal-box .site-star-btn[data-rating]').forEach((btn) => {
        if (!(btn instanceof HTMLElement)) return;
        const r = Number(btn.dataset.rating || '0');
        const active = r > 0 && r <= (meta.rating || 0);
        btn.classList.toggle('text-amber-400', active);
        btn.classList.toggle('text-gray-300', !active);
        btn.classList.toggle('dark:text-gray-600', !active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    const listEl = byId('site-visits-list');
    if (!listEl) return;
    if (!meta.visits || !meta.visits.length) {
        listEl.innerHTML = '<div class="text-[11px] text-gray-400 italic">Zatím žádné zapsané návštěvy v deníku.</div>';
        return;
    }

    listEl.innerHTML = meta.visits
        .slice()
        .reverse()
        .map((v) => {
            const stLabel = v.status ? (FIELD_STATUS_LABELS[v.status] || v.status) : '';
            const stChip = stLabel
                ? `<span class="px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 font-semibold">${esc(stLabel)}</span>`
                : '';
            return `
            <div class="p-2 rounded-lg bg-white/80 dark:bg-gray-900/50 border border-gray-200/70 dark:border-gray-800">
                <div class="flex items-center justify-between gap-2 text-[10px] text-gray-500 dark:text-gray-400 mb-0.5">
                    <span class="tabular-nums font-bold">${esc(v.date)}</span>
                    ${stChip}
                </div>
                ${v.note ? `<div class="text-xs text-gray-700 dark:text-gray-200">${esc(v.note)}</div>` : ''}
            </div>`;
        }).join('');
}

/**
 * @param {string} rawStatus
 * @returns {void}
 */
export function setSiteFieldStatus(rawStatus) {
    const s = getSiteByScope(currentSiteIndex, currentSiteScope);
    if (!s) return;
    const meta = ensureSiteMeta(s);
    meta.status = normalizeFieldStatus(rawStatus);
    meta.updatedAt = Date.now();
    saveSiteMeta();
    markUnsavedChange();
}

/**
 * @param {number} rating
 * @returns {void}
 */
export function setSiteStarRating(rating) {
    const s = getSiteByScope(currentSiteIndex, currentSiteScope);
    if (!s || !Number.isFinite(rating)) return;
    const meta = ensureSiteMeta(s);
    meta.rating = Math.max(1, Math.min(5, Math.round(rating)));
    meta.updatedAt = Date.now();
    saveSiteMeta();
    renderSiteJournal(s);
    markUnsavedChange();
}

/**
 * @returns {void}
 */
export function addSiteVisit() {
    const s = getSiteByScope(currentSiteIndex, currentSiteScope);
    if (!s) return;
    const noteEl = inputEl('site-visit-note');
    const statusSel = selectEl('site-field-status');
    const note = (noteEl?.value || '').trim();
    const status = normalizeFieldStatus(statusSel?.value ?? ensureSiteMeta(s).status);
    if (!note && !status) {
        toast('Zadejte stav pole nebo poznámku k návštěvě.');
        return;
    }
    const meta = ensureSiteMeta(s);
    meta.status = status;
    meta.updatedAt = Date.now();
    meta.visits.push({
        date: new Date().toLocaleDateString('cs-CZ'),
        status,
        note
    });
    if (meta.visits.length > 100) meta.visits = meta.visits.slice(-100);
    if (noteEl) noteEl.value = '';
    saveSiteMeta();
    renderSiteJournal(s);
    markUnsavedChange();
    toast('Návštěva zapsána do deníku.');
}

/**
 * @param {number} i
 * @param {'public' | 'private'} [scope]
 * @returns {void}
 */
export function openSiteDetails(i, scope = currentSiteScope) {
    const resolvedScope = scope === 'private' ? 'private' : 'public';
    const s = getSiteByScope(i, resolvedScope);
    if (!s) return;
    currentSiteIndex = i;
    currentSiteScope = resolvedScope;
    const regionKey = getRegionKey(s);
    const rData = REGION_DATA[regionKey];
    const rDefaults = REGION_DEFAULTS[regionKey];

    const setText = (/** @type {string} */ id, /** @type {string} */ txt) => {
        const el = byId(id);
        if (el) el.innerText = txt;
    };

    setText('modal-title', s.name);
    const hasDesc = Boolean(s.desc && s.desc.length > 2);
    setText('modal-desc', hasDesc ? (s.desc || '') : (rData ? rData.geo : 'Popis nedostupný'));
    byId('inherited-info-notice')?.classList.toggle('hidden', hasDesc);
    setText('modal-history', (s.history && s.history.length > 2) ? s.history : (rData ? rData.hist : '-'));
    setText('modal-risks', s.risks || rDefaults?.risks || '-');
    setText('modal-qty', s.qty || rDefaults?.qty || '-');
    setText('val-color', s.color || rDefaults?.color || '-');
    setText('val-texture', s.texture || rDefaults?.texture || '-');
    setText('val-sediment', s.sediment || rDefaults?.sediment || '-');
    setText('val-shape', s.shape || rDefaults?.shape || '-');
    setText('val-depth', s.depth || '-');
    setText('val-coords', fmtCoord(s.lat, s.lng));

    const mapyLink = anchorEl('link-site-mapycz');
    const navLink = anchorEl('link-site-nav');
    if (mapyLink) mapyLink.href = buildMapyCzUrl(s.lat, s.lng);
    if (navLink) navLink.href = buildNavigationUrl(s.lat, s.lng);

    const t = typeOf(s);
    let badges = `<span class="badge ${t.badge}">${t.label}</span>`;
    if (resolvedScope === 'private' || s.isPrivate) {
        badges += '<span class="badge bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-300/60">Soukromé</span>';
    }
    const refPos = state.userMarker
        ? state.userMarker.getLatLng()
        : (state.map ? state.map.getCenter() : null);
    if (refPos) {
        const dist = haversineDistance(refPos.lat, refPos.lng, s.lat, s.lng);
        const iconName = state.userMarker ? 'navigation' : 'map-pin';
        badges += `<span class="badge bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-200 border border-gray-300 dark:border-gray-700">${iconSvg(iconName)}${fmtDist(dist)}</span>`;
    }
    const badgesEl = byId('modal-badges');
    if (badgesEl) badgesEl.innerHTML = badges;

    renderSiteJournal(s);
    openModal(byId('site-modal'));
    loadAopkForSiteModal(s.lat, s.lng);
    loadWeatherForSiteModal(s.lat, s.lng);
    loadGeologyForSiteModal(s.lat, s.lng);
}

/**
 * @returns {Promise<void>}
 */
export async function copySiteCoords() {
    const s = getSiteByScope(currentSiteIndex, currentSiteScope);
    if (!s) return;
    const txt = fmtCoord(s.lat, s.lng);
    try {
        await navigator.clipboard?.writeText(txt);
        toast(`Souřadnice zkopírovány: ${txt}`);
    } catch {
        toast(`Souřadnice: ${txt}`);
    }
}

/**
 * @returns {void}
 */
export function showOnMapFromModal() {
    const s = getSiteByScope(currentSiteIndex, currentSiteScope);
    if (!s) return;
    closeModals();
    callAction('nav:switchTab', 'map');
    window.setTimeout(() => state.map?.setView([s.lat, s.lng], 16), 150);
}

/**
 * @param {string} id
 * @returns {string}
 */
function readFormFieldValue(id) {
    const el = byId(id);
    if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) {
        return el.value;
    }
    return '';
}

/**
 * @param {string} id
 * @param {string} value
 * @returns {void}
 */
function writeFormFieldValue(id, value) {
    const el = byId(id);
    if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) {
        el.value = value;
    }
}

/**
 * @param {number | null} i
 * @param {'public' | 'private'} [scope]
 * @returns {void}
 */
export function openSiteForm(i, scope = currentSiteScope) {
    currentSiteIndex = i;
    currentSiteScope = i === null ? 'private' : (scope === 'private' ? 'private' : 'public');
    const titleEl = byId('form-site-title');
    if (titleEl) titleEl.innerText = i === null ? 'Nová lokalita' : 'Upravit lokalitu';

    const center = state.map ? state.map.getCenter() : DEFAULT_MAP_CENTER;
    /** @type {Partial<Site> & { lat: number, lng: number }} */
    const s = i === null
        ? { type: 'safe', lat: center.lat, lng: center.lng, isPrivate: true }
        : (getSiteByScope(i, currentSiteScope) || { type: 'safe', lat: center.lat, lng: center.lng });

    const siteRecord = /** @type {Record<string, any>} */ (s);
    for (const f of ALL_SITE_FIELDS) {
        writeFormFieldValue('site-' + f, siteRecord[f] || (f === 'type' ? 'safe' : ''));
    }
    writeFormFieldValue('site-lat', Number(s.lat).toFixed(5));
    writeFormFieldValue('site-lng', Number(s.lng).toFixed(5));

    const privCb = inputEl('site-is-private');
    if (privCb) {
        privCb.checked = currentSiteScope === 'private' || Boolean(s.isPrivate);
        privCb.disabled = i !== null && currentSiteScope === 'public';
    }

    byId('btn-delete-site')?.classList.toggle('hidden', i === null || currentSiteScope === 'public');
    openModal(byId('site-form-modal'), '#site-name');
}

/**
 * @returns {void}
 */
export function fillSiteCoordsFromMap() {
    if (!state.map) return;
    const c = state.map.getCenter();
    writeFormFieldValue('site-lat', c.lat.toFixed(5));
    writeFormFieldValue('site-lng', c.lng.toFixed(5));
    toast('Vyplněny souřadnice ze středu mapy.', 1500);
}

/**
 * @returns {void}
 */
export function fillSiteCoordsFromGps() {
    if (!state.userMarker) {
        toast('GPS poloha zatím není aktivní. Zapněte ji na mapě.');
        return;
    }
    const ll = state.userMarker.getLatLng();
    writeFormFieldValue('site-lat', ll.lat.toFixed(5));
    writeFormFieldValue('site-lng', ll.lng.toFixed(5));
    toast('Vyplněny souřadnice z GPS.', 1500);
}

/**
 * @returns {void}
 */
export function saveSiteData() {
    const name = readFormFieldValue('site-name').trim();
    if (!name) { toast('Zadejte název lokality.'); return; }
    const lat = Number(readFormFieldValue('site-lat'));
    const lng = Number(readFormFieldValue('site-lng'));
    if (!isValidCoord(lat, lng)) { toast('Zadejte platné souřadnice Lat/Lng.'); return; }

    const idx = currentSiteIndex;
    const isNew = idx === null;
    const privCb = inputEl('site-is-private');
    const savePrivate = isNew ? true : (currentSiteScope === 'private' || Boolean(privCb?.checked));

    const sourceArr = isNew ? [] : (currentSiteScope === 'private' ? state.privateSites : state.sites);
    const base = isNew ? {} : (sourceArr[idx] || {});
    /** @type {Record<string, any>} */
    const next = { ...base, lat, lng };
    for (const f of ALL_SITE_FIELDS) {
        next[f] = readFormFieldValue('site-' + f).trim();
    }
    if (!Object.hasOwn(SITE_TYPES, String(next.type))) next.type = 'safe';
    if (!next.id) {
        next.id = isNew ? `${generateSiteSlug(name)}-${Date.now()}` : generateSiteSlug(name);
    }
    next.isPrivate = savePrivate;
    const cleanNext = /** @type {Site} */ (next);

    if (savePrivate) {
        const backup = state.privateSites.slice();
        if (idx === null || currentSiteScope !== 'private') state.privateSites.push(cleanNext);
        else state.privateSites[idx] = cleanNext;
        if (!savePrivateSites()) {
            state.privateSites = backup;
            return;
        }
    } else if (idx !== null) {
        const backup = state.sites.slice();
        state.sites[idx] = cleanNext;
        if (!saveSites()) {
            state.sites = backup;
            return;
        }
    }

    closeModals();
    toast(isNew ? 'Soukromá lokalita přidána.' : 'Lokalita uložena.');
    markUnsavedChange();
}

/**
 * @returns {Promise<void>}
 */
export async function deleteSite() {
    if (currentSiteIndex === null) return;
    if (currentSiteScope !== 'private') {
        await showAlert({
            title: 'Veřejná lokalita',
            message: 'Výchozí veřejné lokality nelze trvale odstranit. Pro obnovení použijte tlačítko Obnovit databázi.',
            tone: 'info'
        });
        return;
    }
    const s = state.privateSites[currentSiteIndex];
    if (!s) return;
    const ok = await showConfirm({
        title: 'Smazat lokalitu?',
        message: `Opravdu smazat soukromou lokalitu „${s.name}“?`,
        confirmLabel: 'Smazat',
        danger: true
    });
    if (!ok) return;
    const backup = state.privateSites.slice();
    const removedSite = { ...s };
    const removedIdx = currentSiteIndex;
    state.privateSites.splice(currentSiteIndex, 1);
    currentSiteIndex = null;
    if (!savePrivateSites()) {
        state.privateSites = backup;
        return;
    }
    closeModals();
    markUnsavedChange();
    toastWithAction('Soukromá lokalita smazána.', 'Zpět', () => {
        const next = state.privateSites.slice();
        next.splice(Math.min(removedIdx, next.length), 0, removedSite);
        state.privateSites = next;
        savePrivateSites();
        toast('Soukromá lokalita obnovena.', 1800);
    }, 5000);
}

/**
 * @param {string} key
 * @returns {void}
 */
export function openRegionDetail(key) {
    if (!Object.hasOwn(REGION_DATA, key)) return;
    const regionKey = /** @type {RegionKey} */ (key);
    const d = REGION_DATA[regionKey];
    currentRegionKey = regionKey;

    const setText = (/** @type {string} */ id, /** @type {string} */ txt) => {
        const el = byId(id);
        if (el) el.innerText = txt;
    };
    setText('reg-title', d.title);
    setText('reg-subtitle', d.subtitle);
    setText('reg-char', d.char);
    setText('reg-geo', d.geo);
    setText('reg-hist', d.hist);
    openModal(byId('region-modal'));
}

/**
 * @returns {void}
 */
export function switchToMapFiltered() {
    closeModals();
    callAction('nav:switchTab', 'map');
    const pool = state.appSettings.privateMode ? state.sites : [...state.sites, ...state.privateSites];
    /** @type {[number, number][]} */
    const pts = pool
        .filter((s) => getRegionKey(s) === currentRegionKey)
        .map((s) => [s.lat, s.lng]);
    if (pts.length) {
        const lats = pts.map((p) => p[0]).sort((a, b) => a - b);
        const lngs = pts.map((p) => p[1]).sort((a, b) => a - b);
        const medLat = lats[Math.floor(lats.length / 2)];
        const medLng = lngs[Math.floor(lngs.length / 2)];
        /** @type {[number, number]} */
        let anchorPt = [medLat, medLng];
        let bestDistSq = Infinity;
        for (const p of pts) {
            const dSq = (p[0] - medLat) ** 2 + (p[1] - medLng) ** 2;
            if (dSq < bestDistSq) {
                bestDistSq = dSq;
                anchorPt = p;
            }
        }
        const focusRegion = () => {
            if (!state.map) return;
            state.map.invalidateSize({ animate: false });
            state.map.fitBounds(pts, { padding: [50, 50], maxZoom: 14, animate: false });
            if (pts.length >= 5) {
                state.map.setView(anchorPt, state.map.getZoom(), { animate: false });
            }
            callAction('map:updateRadar');
        };
        focusRegion();
        window.setTimeout(focusRegion, 40);
    }
}

/**
 * Přepne na Databázi filtrovanou pro vybranou oblast (použito z přehledu Po dešti na Domů).
 * @param {RegionKey} regionKey
 * @returns {void}
 */
export function openRegionInDatabase(regionKey) {
    /** @type {Record<RegionKey, SiteType>} */
    const regionToType = {
        besednice: 'danger',
        chlum: 'safe',
        west: 'west',
        rare: 'rare',
        moravia: 'moravia',
        cheb: 'cheb'
    };
    const filterVal = regionToType[regionKey] || 'all';
    callAction('nav:switchTab', 'list');
    setSitesTab('public');
    const sel = selectEl('filter-select');
    const search = inputEl('list-search-input');
    if (sel) sel.value = filterVal;
    if (search) search.value = '';
    renderSitesList();
}

/**
 * Přidá soukromé lokality (např. z GPX waypointů) a uloží je odděleně od 199 veřejných.
 * @param {Partial<Site>[]} newSites
 * @returns {void}
 */
export function addPrivateSitesBatch(newSites) {
    if (!Array.isArray(newSites) || !newSites.length) return;
    for (const raw of newSites) {
        const clean = sanitizeSite({ ...raw, isPrivate: true });
        if (!clean) continue;
        clean.isPrivate = true;
        if (!clean.id) clean.id = `${generateSiteSlug(clean.name)}-${Date.now()}`;
        state.privateSites.push(clean);
    }
    savePrivateSites();
}

/**
 * @returns {{ lat: number, lng: number }}
 */
function getReferencePoint() {
    if (state.userMarker) return state.userMarker.getLatLng();
    if (state.map) return state.map.getCenter();
    return DEFAULT_MAP_CENTER;
}

/**
 * @param {string} mode
 * @returns {void}
 */
export function setSortMode(mode) {
    sortMode = mode;
    document.querySelectorAll('[data-sort]').forEach((btn) => {
        if (btn instanceof HTMLElement) {
            btn.classList.toggle('active', btn.dataset.sort === mode);
        }
    });
    renderSitesList();
}

/**
 * @returns {void}
 */
function renderPolygonsListSection() {
    const sec = byId('polygons-list-section');
    if (!sec) return;
    if (sitesTab !== 'private' || state.appSettings.privateMode || !state.polygons.length) {
        sec.innerHTML = '';
        sec.classList.add('hidden');
        return;
    }
    sec.classList.remove('hidden');
    sec.innerHTML = `
        <div class="text-xs font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400 pt-2 pb-1">Vlastní polygony polí (${state.polygons.length})</div>
        ${state.polygons.map((poly) => {
            const visIcon = poly.visibleOnMap !== false ? 'eye' : 'eye-off';
            const visCls = poly.visibleOnMap !== false
                ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/50'
                : 'text-gray-500 bg-gray-100 dark:bg-gray-800';
            const consent = consentStatus(poly.consent);
            return `
            <div class="surface-card p-3 rounded-xl">
                <button type="button" data-polygon-action="detail" data-id="${poly.id}" class="field-card-main">
                    <span class="font-bold text-base text-gray-800 dark:text-white">${esc(poly.name)}</span>
                    <span class="text-xs text-gray-500 dark:text-gray-400 tabular-nums">${esc(poly.category || 'Pole')} · <strong>${formatPolygonArea(poly.areaM2)}</strong>${poly.fieldStatus ? ` · ${esc(FIELD_STATUS_LABELS[poly.fieldStatus])}` : ''}</span>
                    <span class="consent-badge" data-state="${consent.state}">${esc(consent.label)}</span>
                    <span class="coverage-row" data-coverage-id="${poly.id}"><span class="coverage-track"><span class="coverage-fill" style="width:0%"></span></span><span class="coverage-text tabular-nums">Počítám…</span></span>
                </button>
                <div class="flex items-center gap-1.5 mt-2">
                    <button type="button" data-polygon-action="detail" data-id="${poly.id}" class="flex-1 rounded-lg bg-emerald-600 text-white font-bold text-xs px-3">Detail a řádky</button>
                    <button type="button" data-polygon-action="toggle-vis" data-id="${poly.id}" class="${visCls} w-8 h-8 rounded-lg flex items-center justify-center" aria-label="Zobrazit nebo skrýt polygon">${iconSvg(visIcon)}</button>
                    <button type="button" data-polygon-action="zoom" data-id="${poly.id}" class="text-sky-600 dark:text-sky-400 bg-sky-50 dark:bg-sky-950/40 w-8 h-8 rounded-lg flex items-center justify-center" aria-label="Ukázat polygon na mapě">${iconSvg('map-pin')}</button>
                    <button type="button" data-polygon-action="delete" data-id="${poly.id}" class="text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 w-8 h-8 rounded-lg flex items-center justify-center" aria-label="Smazat polygon">${iconSvg('trash')}</button>
                </div>
            </div>`;
        }).join('')}`;
    computeCoverageInBackground(state.polygons, (poly, pct) => {
        const row = sec.querySelector(`[data-coverage-id="${poly.id}"]`);
        if (!row) return false;
        const fill = row.querySelector('.coverage-fill');
        const text = row.querySelector('.coverage-text');
        if (fill instanceof HTMLElement) fill.style.width = `${pct}%`;
        if (text) text.textContent = `Prohledáno ${pct} %`;
        return true;
    });
}

/**
 * @returns {void}
 */
export function renderSitesList() {
    updateCount();
    const c = byId('sites-list-container');
    if (!c) return;
    const search = normalizeSearchText(inputEl('list-search-input')?.value || '');
    const filter = selectEl('filter-select')?.value || 'all';
    const refPos = getReferencePoint();

    const refLabel = byId('sort-ref-label');
    if (refLabel) {
        if (sortMode === 'nearest') {
            refLabel.textContent = state.userMarker ? 'Řazeno podle vaší aktuální GPS polohy' : 'Řazeno podle středu mapy';
            refLabel.classList.remove('hidden');
        } else {
            refLabel.classList.add('hidden');
        }
    }

    const sourceSites = sitesTab === 'private'
        ? (state.appSettings.privateMode ? [] : state.privateSites)
        : state.sites;

    /** @type {Array<{ s: Site, i: number, dist: number }>} */
    const items = [];
    sourceSites.forEach((s, i) => {
        if (filter !== 'all' && s.type !== filter) return;
        if (search && !normalizeSearchText(s.name).includes(search)) return;
        const dist = haversineDistance(refPos.lat, refPos.lng, s.lat, s.lng);
        items.push({ s, i, dist });
    });

    if (sortMode === 'az') {
        items.sort((a, b) => a.s.name.localeCompare(b.s.name, 'cs'));
    } else if (sortMode === 'nearest') {
        items.sort((a, b) => a.dist - b.dist);
    }

    if (!items.length) {
        if (sitesTab === 'private') {
            c.innerHTML = state.appSettings.privateMode
                ? '<div class="text-center opacity-50 py-10">Soukromý režim aktivní – soukromá místa jsou skryta.</div>'
                : '<div class="text-center opacity-50 py-8 text-sm">Zatím žádná soukromá místa.<br><span class="text-xs">Přidejte nové místo tlačítkem +.</span></div>';
        } else {
            c.innerHTML = '<div class="text-center opacity-50 py-10">Nic nenalezeno.</div>';
        }
        renderPolygonsListSection();
        return;
    }

    c.innerHTML = items.map(({ s, i, dist }) => `
        <div data-site-index="${i}" data-site-scope="${sitesTab}" tabindex="0" role="button" class="surface-card p-3.5 rounded-xl flex justify-between items-center cursor-pointer hover:opacity-95 transition">
            <div class="min-w-0 pr-2">
                <div class="font-bold truncate ${typeOf(s).text}">${esc(s.name)}</div>
                <div class="text-xs opacity-65 truncate">${esc(s.short)}</div>
            </div>
            <div class="flex items-center gap-2 shrink-0">
                <span class="text-[11px] font-mono tabular-nums px-2 py-0.5 rounded-md bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300" data-site-dist="${Math.round(dist)}">${fmtDist(dist, true)}</span>
                ${iconSvg('chevron-right', 'icon opacity-35')}
            </div>
        </div>
    `).join('');
    renderPolygonsListSection();
}

/**
 * @returns {void}
 */
export function initSites() {
    if (sitesInitialized) return;
    sitesInitialized = true;

    registerAction('sites:openDetails', openSiteDetails);
    registerAction('sites:reload', loadSites);
    registerAction('sites:getMeta', (/** @type {Site} */ s) => state.siteMeta[getSiteMetaKey(s)]);
    registerAction('sites:renderList', renderSitesList);
    registerAction('sites:openForm', openSiteForm);
    registerAction('sites:openRegionFilter', openRegionInDatabase);
    registerAction('sites:addPrivateBatch', addPrivateSitesBatch);

    on('polygons:changed', () => {
        if (byId('page-list')?.classList.contains('active')) {
            renderSitesList();
        }
    });
    on('appSettings:changed', renderSitesList);
    on('gps:updated', () => {
        if (byId('page-list')?.classList.contains('active')) {
            renderSitesList();
        }
    });
    on('map:moveend', () => {
        if (byId('page-list')?.classList.contains('active')) {
            renderSitesList();
        }
    });
}

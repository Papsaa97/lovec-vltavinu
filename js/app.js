// Hlavní aplikační logika v3: mapa (3 vrstvy + offline výřez), GPS stopař výprav + Wake Lock,
// srážkový přehled „Po dešti“, směrový radar, Mapy.cz/Navigace, databáze, statistiky a Lightbox

import {
    DEFAULT_SITES,
    REGION_DATA,
    REGION_DEFAULTS,
    SITE_TYPES,
    STORAGE_FINDS,
    STORAGE_SITES,
    STORAGE_THEME,
    typeOf
} from './data.js';
import {
    buildMapyCzUrl,
    buildNavigationUrl,
    findNearestSite,
    fmtCoord,
    fmtDist,
    fmtDuration,
    haversineDistance,
    isValidCoord
} from './geo.js';
import {
    buildBackupObject,
    buildGpx,
    dataUrlToBlob,
    esc,
    isSafeImageDataUrl,
    parseBackupPayload,
    sanitizeFind,
    sanitizeSite
} from './io.js';
import {
    clearUnusedPhotos,
    compressImageToBlob,
    deletePhoto,
    deleteTrackRecord,
    getAllPhotosAsDataUrls,
    getAllTracks,
    getPhotoUrl,
    getStorageStats,
    initStorage,
    isIndexedDbAvailable,
    migrateLegacyPhotos,
    readJSON,
    replaceAllTracks,
    safeSetItem,
    savePhotoBlob,
    saveTrackRecord
} from './storage.js';
import {
    MAP_LAYERS,
    clearCachedTiles,
    downloadTilesToCache,
    getCachedTileCount,
    getTilesForBounds
} from './tiles.js';
import { fetchSiteWeather } from './weather.js';

const ALL_SITE_FIELDS = [
    'name', 'short', 'type', 'color', 'texture', 'sediment',
    'shape', 'depth', 'desc', 'history', 'risks', 'qty'
];
const LAYER_ORDER = ['osm', 'sat', 'topo'];
const LAYER_BADGES = { osm: 'OSM', sat: 'SAT', topo: 'TOPO' };

let sites = [];
let finds = [];
let tracks = [];

let map = null;
let leafletLayers = {};
let activeMapLayerId = 'osm';
let userMarker = null;
let accuracyCircle = null;
let userAccuracy = null;

let gpsWatchId = null;
let gpsDesiredActive = false;
let gpsPausedByVisibility = false;
let gpsUserStopped = false;
let centerOnNextFix = false;

let markers = [];
let savedTrackPolylines = [];
let activeTrack = null;
let activeTrackPolyline = null;
let activeTrackTimer = null;
let wakeLockSentinel = null;

let editingFindId = null;
let pendingPhotoBlob = null;
let pendingPreviewUrl = null;
let removeCurrentPhoto = false;

let currentTheme = localStorage.getItem(STORAGE_THEME) || 'system';
let activeLocSource = 'gps';
let isRulerActive = false;
let rulerStartMarker = null;
let rulerLine = null;
let rulerPopup = null;

let logbookSubTab = 'finds';
let logbookViewMode = 'list';
let sortMode = 'default';
let currentSiteIndex = null;
let currentRegionKey = null;
let nearestRadarSiteIndex = null;

let lightboxFindIds = [];
let lightboxCurrentIdx = 0;
let lightboxZoomed = false;
let lightboxTouchStartX = null;

let offlineDownloading = false;
let toastTimer = null;
let logbookRenderSeq = 0;
let weatherReqSeq = 0;

function iconSvg(name, cls = 'icon') {
    return `<svg class="${cls}" aria-hidden="true"><use href="icons/sprite.svg#${name}"></use></svg>`;
}

function toast(msg, ms = 2800) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

function parseWeight(val) {
    const n = parseFloat(String(val ?? '').replace(',', '.'));
    return Number.isFinite(n) && n >= 0 ? n : 0;
}

// --- START ---
document.addEventListener('DOMContentLoaded', async () => {
    await initStorage();
    loadSites();

    const rawFinds = readJSON(STORAGE_FINDS);
    if (Array.isArray(rawFinds)) {
        const { finds: migrated, migratedCount } = await migrateLegacyPhotos(rawFinds);
        const sanitized = [];
        const usedIds = new Set();
        migrated.forEach((item, ix) => {
            const { find } = sanitizeFind(item, Date.now() + ix);
            if (!find) return;
            while (usedIds.has(find.id)) find.id++;
            usedIds.add(find.id);
            if (!isIndexedDbAvailable() && isSafeImageDataUrl(item.image)) {
                find.image = item.image;
                find.hasPhoto = true;
            }
            sanitized.push(find);
        });
        finds = sanitized;
        if (migratedCount > 0) {
            safeSetItem(STORAGE_FINDS, JSON.stringify(finds));
            toast(`Přesunuto ${migratedCount} fotek do úložiště IndexedDB.`);
        }
    } else {
        finds = [];
    }

    tracks = await getAllTracks();

    applyTheme();
    bindEvents();
    initMap();
    refreshSavedTrackLayers();
    renderSitesList();
    updateHomeSummary();
    await renderLogbook();

    const hasCustomSites = localStorage.getItem(STORAGE_SITES) !== null;
    if (!finds.length && !tracks.length && !hasCustomSites) {
        document.getElementById('startup-modal').classList.add('open');
    }

    registerServiceWorker();
});

function registerServiceWorker() {
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
        navigator.serviceWorker.register('sw.js').catch(() => {});
    }
}

// --- MOTIV ---
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

function applyTheme() {
    const isDark = currentTheme === 'dark' || (currentTheme === 'system' && darkQuery.matches);
    document.documentElement.classList.toggle('dark', isDark);
    const btn = document.getElementById('theme-toggle-btn');
    const useEl = btn?.querySelector('use');
    if (!btn || !useEl) return;
    if (currentTheme === 'light') {
        useEl.setAttribute('href', 'icons/sprite.svg#sun');
        btn.className = 'w-10 h-10 surface-card rounded-full flex items-center justify-center transition text-amber-500';
    } else if (currentTheme === 'dark') {
        useEl.setAttribute('href', 'icons/sprite.svg#moon');
        btn.className = 'w-10 h-10 surface-card rounded-full flex items-center justify-center transition text-emerald-300';
    } else {
        useEl.setAttribute('href', 'icons/sprite.svg#monitor');
        btn.className = 'w-10 h-10 surface-card rounded-full flex items-center justify-center transition text-gray-600 dark:text-gray-300';
    }
}

applyTheme();

darkQuery.addEventListener?.('change', () => {
    if (currentTheme === 'system') applyTheme();
});

function cycleTheme() {
    document.documentElement.classList.add('theme-transitions');
    if (currentTheme === 'light') currentTheme = 'dark';
    else if (currentTheme === 'dark') currentTheme = 'system';
    else currentTheme = 'light';
    safeSetItem(STORAGE_THEME, currentTheme);
    applyTheme();
    toast(currentTheme === 'light' ? 'Světlý motiv' : currentTheme === 'dark' ? 'Tmavý motiv' : 'Motiv podle systému', 1500);
}

// --- DATA & PŘEHLED NA DOMŮ ---
function updateHomeSummary() {
    const sorted = finds.slice().sort((a, b) => b.id - a.id);
    document.getElementById('total-finds-home').innerText = String(finds.length);

    let totalW = 0;
    let maxW = 0;
    for (const f of finds) {
        const w = parseWeight(f.weight);
        totalW += w;
        if (w > maxW) maxW = w;
    }
    document.getElementById('total-weight-home').innerText = (Math.round(totalW * 100) / 100) + 'g';
    document.getElementById('max-weight-home').innerText = maxW > 0 ? (Math.round(maxW * 100) / 100) + 'g' : '-';

    const totalWalkedM = tracks.reduce((sum, t) => sum + (Number(t.distanceM) || 0), 0);
    document.getElementById('total-tracks-home').innerText = totalWalkedM > 0 ? fmtDist(totalWalkedM, true) : '0m';
    document.getElementById('last-find-date').innerText = sorted.length ? sorted[0].date : '-';
}

function loadSites() {
    const raw = readJSON(STORAGE_SITES);
    if (Array.isArray(raw)) {
        const cleaned = raw.map(sanitizeSite).filter(Boolean);
        sites = cleaned.length ? cleaned : JSON.parse(JSON.stringify(DEFAULT_SITES));
    } else {
        sites = JSON.parse(JSON.stringify(DEFAULT_SITES));
    }
    updateCount();
}

function saveSites() {
    if (!safeSetItem(STORAGE_SITES, JSON.stringify(sites))) {
        alert('Uložení se nezdařilo – paměť prohlížeče (localStorage) je plná.');
        return false;
    }
    updateCount();
    renderSitesList();
    refreshMarkers();
    return true;
}

function updateCount() {
    document.getElementById('db-total-count').innerText = String(sites.length);
}

function resetDatabase() {
    if (!confirm('Opravdu obnovit tovární databázi lokalit? Vlastní a upravené lokality se ztratí. Vaše nálezy v Zápisníku zůstanou.')) return;
    localStorage.removeItem(STORAGE_SITES);
    loadSites();
    renderSitesList();
    refreshMarkers();
    toast('Databáze lokalit obnovena.');
}

function loadFinds() {
    const raw = readJSON(STORAGE_FINDS);
    if (!Array.isArray(raw)) {
        finds = [];
        return;
    }
    const usedIds = new Set();
    const cleaned = [];
    raw.forEach((item, ix) => {
        const { find } = sanitizeFind(item, Date.now() + ix);
        if (!find) return;
        while (usedIds.has(find.id)) find.id++;
        usedIds.add(find.id);
        if (!isIndexedDbAvailable() && isSafeImageDataUrl(item.image)) {
            find.image = item.image;
            find.hasPhoto = true;
        }
        cleaned.push(find);
    });
    finds = cleaned;
}

async function saveFinds(nextFinds) {
    if (!safeSetItem(STORAGE_FINDS, JSON.stringify(nextFinds))) {
        alert('Uložení metadat do prohlížeče se nezdařilo – paměť localStorage je plná.\n\nStáhněte zálohu a uvolněte místo.');
        return false;
    }
    finds = nextFinds;
    refreshMarkers();
    updateHomeSummary();
    await renderLogbook();
    return true;
}

function resolveNearestSiteLabel(lat, lng) {
    const res = findNearestSite(lat, lng, sites, 15000);
    return res ? res.site.name : '';
}

// --- MAPA & 3 PODKLADY ---
function initMap() {
    if (map) return;
    map = L.map('map', { zoomControl: false }).setView([49.0, 14.6], 9);

    for (const cfg of Object.values(MAP_LAYERS)) {
        leafletLayers[cfg.id] = L.tileLayer(cfg.urlTemplate, {
            maxZoom: cfg.maxZoom,
            className: cfg.className || '',
            attribution: cfg.attribution
        });
    }
    leafletLayers.osm.addTo(map);
    activeMapLayerId = 'osm';
    refreshMarkers();

    map.on('movestart', () => {
        if (!userMarker && isMapPageActive()) document.getElementById('crosshair').classList.add('visible');
    });
    map.on('move', () => {
        updateLocationPreview();
        updateRadar();
    });
    map.on('moveend', () => {
        if (document.getElementById('page-list').classList.contains('active')) {
            renderSitesList();
        }
    });

    map.on('click', (e) => {
        if (!isRulerActive) return;
        if (!rulerStartMarker) {
            if (rulerLine) { map.removeLayer(rulerLine); rulerLine = null; }
            if (rulerPopup) { map.removeLayer(rulerPopup); rulerPopup = null; }
            rulerStartMarker = L.circleMarker(e.latlng, { color: '#f59e0b', radius: 5 }).addTo(map);
        } else {
            const start = rulerStartMarker.getLatLng();
            const end = e.latlng;
            rulerLine = L.polyline([start, end], { color: '#f59e0b', weight: 3, dashArray: '5, 10' }).addTo(map);
            rulerPopup = L.popup().setLatLng(end).setContent(`<b>Vzdálenost:</b> ${fmtDist(map.distance(start, end))}`).openOn(map);
            map.removeLayer(rulerStartMarker);
            rulerStartMarker = null;
        }
    });
}

function isMapPageActive() {
    return document.getElementById('page-map').classList.contains('active');
}

function toggleMapLayers() {
    if (!map) return;
    const nextIdx = (LAYER_ORDER.indexOf(activeMapLayerId) + 1) % LAYER_ORDER.length;
    const nextId = LAYER_ORDER[nextIdx];

    if (leafletLayers[activeMapLayerId]) map.removeLayer(leafletLayers[activeMapLayerId]);
    const nextLayer = leafletLayers[nextId];
    if (map.getZoom() > MAP_LAYERS[nextId].maxZoom) {
        map.setZoom(MAP_LAYERS[nextId].maxZoom);
    }
    nextLayer.addTo(map);
    activeMapLayerId = nextId;

    document.getElementById('layer-badge').innerText = LAYER_BADGES[nextId];
    const toastLabels = {
        osm: 'Turistická mapa',
        sat: 'Satelitní mapa',
        topo: 'Vrstevnicová mapa (terasy)'
    };
    toast(toastLabels[nextId], 1300);
}

// --- SMĚROVÝ RADAR ---
function updateRadar() {
    if (!map) return;
    const radarPanel = document.getElementById('radar-panel');
    const radarText = document.getElementById('radar-text');
    const radarArrow = document.getElementById('radar-arrow');
    if (document.querySelector('.custom-modal.open') || !sites.length) {
        radarPanel.classList.add('hidden');
        return;
    }
    radarPanel.classList.remove('hidden');

    const currentPos = userMarker ? userMarker.getLatLng() : map.getCenter();
    const nearest = findNearestSite(currentPos.lat, currentPos.lng, sites);
    if (!nearest) {
        radarPanel.classList.add('hidden');
        return;
    }

    nearestRadarSiteIndex = nearest.index;
    let shortName = String(nearest.site.name).split(' - ')[0];
    if (shortName.length > 14) shortName = shortName.substring(0, 12) + '…';

    radarArrow.style.transform = `rotate(${Math.round(nearest.bearing)}deg)`;
    radarText.innerHTML = `<span class="radar-dist">${fmtDist(nearest.distance, true)}</span> ${esc(shortName)} <span class="opacity-60 text-[10px] font-mono">${nearest.cardinal}</span>`;
}

function openNearestRadarSite() {
    if (nearestRadarSiteIndex !== null && sites[nearestRadarSiteIndex]) {
        openSiteDetails(nearestRadarSiteIndex);
    }
}

function toggleRuler() {
    isRulerActive = !isRulerActive;
    document.getElementById('btn-ruler').classList.toggle('active-tool', isRulerActive);
    if (isRulerActive) {
        toast('Měření: klepněte na mapu pro start a potom pro cíl.');
    } else {
        [rulerStartMarker, rulerLine, rulerPopup].forEach((l) => { if (l) map.removeLayer(l); });
        rulerStartMarker = null;
        rulerLine = null;
        rulerPopup = null;
    }
}

function refreshMarkers() {
    if (!map) return;
    markers.forEach((m) => map.removeLayer(m.marker));
    markers = [];

    sites.forEach((s, i) => {
        const m = L.circleMarker([s.lat, s.lng], {
            radius: 6,
            fillColor: typeOf(s).color,
            color: '#ffffff',
            weight: 1.2,
            fillOpacity: 0.85
        }).addTo(map).on('click', () => {
            if (!isRulerActive) openSiteDetails(i);
        });
        markers.push({ name: s.name, marker: m, baseRadius: 6, baseFill: 0.85 });
    });

    finds.forEach((f) => {
        const m = L.circleMarker([f.lat, f.lng], {
            radius: 5.5,
            fillColor: '#fbbf24',
            color: '#ffffff',
            weight: 2,
            fillOpacity: 1
        }).addTo(map).on('click', () => {
            if (!isRulerActive) openAddModal(f.id);
        });
        markers.push({ name: f.customName || 'Nález', marker: m, baseRadius: 5.5, baseFill: 1 });
    });

    const q = document.getElementById('map-search').value;
    if (q) filterMap(q, false);
}

// --- OFFLINE MAPOVÉ DLAŽDICE VÝŘEZU ---
function computeViewportTilePlan() {
    if (!map) return { urls: [], capped: false };
    const b = map.getBounds();
    const z = map.getZoom();
    return getTilesForBounds(
        { north: b.getNorth(), south: b.getSouth(), east: b.getEast(), west: b.getWest() },
        z,
        z + 2,
        activeMapLayerId
    );
}

async function openOfflineModal() {
    initMap();
    const plan = computeViewportTilePlan();
    document.getElementById('offline-layer-name').innerText = MAP_LAYERS[activeMapLayerId].name;
    document.getElementById('offline-plan-count').innerText = `${plan.urls.length} dlaždic${plan.capped ? ' (limit dávky)' : ''}`;
    const cachedCount = await getCachedTileCount();
    document.getElementById('offline-cached-count').innerText = `${cachedCount} dlaždic`;
    document.getElementById('offline-progress-wrap').classList.add('hidden');
    document.getElementById('offline-modal').classList.add('open');
    updateRadar();
}

async function handleDownloadOfflineTiles() {
    if (offlineDownloading) return;
    if (navigator.onLine === false) {
        toast('Jste offline – stahování dlaždic vyžaduje internet.');
        return;
    }
    const plan = computeViewportTilePlan();
    if (!plan.urls.length) {
        toast('Ve výřezu nejsou žádné dlaždice ke stažení.');
        return;
    }

    offlineDownloading = true;
    const btn = document.getElementById('btn-download-tiles');
    const wrap = document.getElementById('offline-progress-wrap');
    const bar = document.getElementById('offline-progress-bar');
    const pctEl = document.getElementById('offline-progress-pct');
    const labelEl = document.getElementById('offline-progress-label');

    btn.disabled = true;
    wrap.classList.remove('hidden');
    bar.style.width = '0%';
    pctEl.innerText = '0 %';
    labelEl.innerText = `Stahuji 0 / ${plan.urls.length}…`;

    const res = await downloadTilesToCache(plan.urls, ({ done, total }) => {
        const pct = Math.round((done / total) * 100);
        bar.style.width = `${pct}%`;
        pctEl.innerText = `${pct} %`;
        labelEl.innerText = `Stahuji ${done} / ${total}…`;
    });

    offlineDownloading = false;
    btn.disabled = false;
    const cachedCount = await getCachedTileCount();
    document.getElementById('offline-cached-count').innerText = `${cachedCount} dlaždic`;
    labelEl.innerText = `Hotovo (${res.saved} uloženo)`;
    toast(`Uloženo ${res.saved} mapových dlaždic pro offline režim.`);
}

async function handleClearOfflineTiles() {
    await clearCachedTiles();
    document.getElementById('offline-cached-count').innerText = '0 dlaždic';
    document.getElementById('offline-progress-wrap').classList.add('hidden');
    toast('Offline mezipaměť map vymazána.');
}

// --- GPS SLEDOVÁNÍ + GPS STOPAŘ VÝPRAV („ČESÁNÍ POLE“) + WAKE LOCK ---
async function requestWakeLock() {
    if (!('wakeLock' in navigator)) return;
    try {
        if (wakeLockSentinel) return;
        wakeLockSentinel = await navigator.wakeLock.request('screen');
        document.getElementById('wakelock-badge').classList.remove('hidden');
        wakeLockSentinel.addEventListener?.('release', () => {
            wakeLockSentinel = null;
            document.getElementById('wakelock-badge')?.classList.add('hidden');
        });
    } catch {
        wakeLockSentinel = null;
        document.getElementById('wakelock-badge').classList.add('hidden');
    }
}

async function releaseWakeLock() {
    if (!wakeLockSentinel) {
        document.getElementById('wakelock-badge').classList.add('hidden');
        return;
    }
    try {
        await wakeLockSentinel.release();
    } catch {
        // Ignorovat
    }
    wakeLockSentinel = null;
    document.getElementById('wakelock-badge').classList.add('hidden');
}

function updateGpsUiState() {
    const active = gpsDesiredActive && gpsWatchId !== null;
    document.getElementById('btn-locate').classList.toggle('gps-active', active);
    document.getElementById('btn-stop-gps').classList.toggle('hidden', !active);
}

function startGpsWatch(center = true) {
    if (!map) return;
    if (!navigator.geolocation) {
        toast('Váš prohlížeč nepodporuje geolokaci.');
        return;
    }
    if (userMarker && center) {
        map.setView(userMarker.getLatLng(), Math.max(map.getZoom(), 16));
    } else if (center) {
        centerOnNextFix = true;
    }
    if (gpsWatchId !== null) {
        updateGpsUiState();
        return;
    }
    if (!userMarker && center) toast('Zjišťuji polohu…', 1800);
    gpsWatchId = navigator.geolocation.watchPosition(onGpsPosition, onGpsError, {
        enableHighAccuracy: true,
        timeout: 15000,
        maximumAge: 4000
    });
    updateGpsUiState();
}

function locateUser(center = true, manual = true) {
    if (manual) gpsUserStopped = false;
    gpsDesiredActive = true;
    gpsPausedByVisibility = false;
    startGpsWatch(center);
}

function stopGpsWatch(silent = false) {
    if (activeTrack && !activeTrack.paused && !silent) {
        toast('Nejprve pozastavte nebo uložte běžící výpravu.');
        return;
    }
    gpsDesiredActive = false;
    gpsPausedByVisibility = false;
    if (!silent) gpsUserStopped = true;
    if (gpsWatchId !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(gpsWatchId);
        gpsWatchId = null;
    }
    updateGpsUiState();
    if (!silent) toast('Sledování GPS vypnuto.');
}

function getActiveTrackElapsedSec() {
    if (!activeTrack) return 0;
    const liveMs = activeTrack.paused ? 0 : (Date.now() - activeTrack.lastResumeMs);
    return Math.max(0, Math.floor((activeTrack.elapsedBeforePauseMs + liveMs) / 1000));
}

function updateTrackHud() {
    const hud = document.getElementById('track-hud');
    const btnTrack = document.getElementById('btn-track');
    if (!activeTrack) {
        hud.classList.add('hidden');
        btnTrack.classList.remove('track-recording');
        return;
    }
    hud.classList.remove('hidden');
    btnTrack.classList.add('track-recording');

    document.getElementById('track-hud-time').innerText = fmtDuration(getActiveTrackElapsedSec());
    document.getElementById('track-hud-dist').innerText = fmtDist(activeTrack.distanceM, true);
    document.getElementById('track-hud-status').innerText = activeTrack.paused
        ? 'Pozastaveno'
        : `Záznam (${activeTrack.points.length} b.)`;
    document.getElementById('track-dot').classList.toggle('paused', activeTrack.paused);
    document.getElementById('track-pause-icon').querySelector('use')
        .setAttribute('href', `icons/sprite.svg#${activeTrack.paused ? 'play' : 'pause'}`);
}

function recordPointToActiveTrack(lat, lng, accuracy = 10) {
    if (!activeTrack || activeTrack.paused) return;
    const pts = activeTrack.points;
    if (pts.length > 0 && Number.isFinite(accuracy) && accuracy > 80) return;

    const cleanLat = Number(Number(lat).toFixed(6));
    const cleanLng = Number(Number(lng).toFixed(6));
    if (pts.length > 0) {
        const prev = pts[pts.length - 1];
        const stepM = haversineDistance(prev[0], prev[1], cleanLat, cleanLng);
        if (stepM < 2.5) return;
        activeTrack.distanceM += stepM;
    }
    pts.push([cleanLat, cleanLng, Date.now()]);

    if (map) {
        const latLngs = pts.map((p) => [p[0], p[1]]);
        if (!activeTrackPolyline) {
            activeTrackPolyline = L.polyline(latLngs, {
                color: '#f59e0b',
                weight: 4,
                opacity: 0.92
            }).addTo(map);
        } else {
            activeTrackPolyline.setLatLngs(latLngs);
        }
    }
    updateTrackHud();
}

async function startTrackRecording() {
    initMap();
    if (activeTrack) {
        switchTab('map');
        return;
    }
    activeTrack = {
        id: Date.now(),
        startedAt: Date.now(),
        elapsedBeforePauseMs: 0,
        lastResumeMs: Date.now(),
        paused: false,
        points: [],
        distanceM: 0
    };
    locateUser(true, true);
    if (userMarker) {
        const ll = userMarker.getLatLng();
        recordPointToActiveTrack(ll.lat, ll.lng, userAccuracy || 10);
    }
    await requestWakeLock();
    clearInterval(activeTrackTimer);
    activeTrackTimer = setInterval(updateTrackHud, 1000);
    updateTrackHud();
    toast('Stopař výpravy spuštěn – zaznamenávám trasu na poli.');
}

async function pauseResumeTrack() {
    if (!activeTrack) return;
    if (activeTrack.paused) {
        activeTrack.paused = false;
        activeTrack.lastResumeMs = Date.now();
        locateUser(false, false);
        await requestWakeLock();
        toast('Záznam výpravy pokračuje.', 1400);
    } else {
        activeTrack.elapsedBeforePauseMs += Date.now() - activeTrack.lastResumeMs;
        activeTrack.paused = true;
        await releaseWakeLock();
        toast('Záznam výpravy pozastaven.', 1400);
    }
    updateTrackHud();
}

async function finishTrackRecording() {
    if (!activeTrack) return;
    const pts = activeTrack.points.slice();

    if (pts.length === 0 && userMarker) {
        const ll = userMarker.getLatLng();
        pts.push([Number(ll.lat.toFixed(6)), Number(ll.lng.toFixed(6)), Date.now()]);
    }

    if (pts.length === 0) {
        if (!confirm('Zatím nebyl zaznamenán žádný GPS bod. Zrušit výpravu?')) return;
        cleanupActiveTrack();
        toast('Výprava zrušena.');
        return;
    }

    if (pts.length === 1) {
        pts.push([pts[0][0], pts[0][1], Date.now()]);
    }

    const durationSec = getActiveTrackElapsedSec();
    const midPt = pts[Math.floor(pts.length / 2)];
    const nearest = findNearestSite(midPt[0], midPt[1], sites, 20000);
    const nearestName = nearest ? nearest.site.name : '';
    const dateStr = new Date(activeTrack.startedAt).toLocaleDateString('cs-CZ');
    const findsDuringTrack = finds.filter((f) => f.id >= activeTrack.startedAt).length;

    const record = {
        id: activeTrack.id,
        name: nearestName ? `Výprava – ${nearestName}` : `Výprava ${dateStr}`,
        date: dateStr,
        startedAt: activeTrack.startedAt,
        endedAt: Date.now(),
        durationSec,
        distanceM: Math.round(activeTrack.distanceM),
        nearestSite: nearestName,
        findsCount: findsDuringTrack,
        visibleOnMap: true,
        points: pts
    };

    await saveTrackRecord(record);
    tracks = await getAllTracks();
    cleanupActiveTrack();
    refreshSavedTrackLayers();
    updateHomeSummary();
    await renderLogbook();
    toast(`Výprava uložena (${fmtDist(record.distanceM)}, ${fmtDuration(durationSec)}).`);
}

function cleanupActiveTrack() {
    clearInterval(activeTrackTimer);
    activeTrackTimer = null;
    if (activeTrackPolyline && map) {
        map.removeLayer(activeTrackPolyline);
    }
    activeTrackPolyline = null;
    activeTrack = null;
    releaseWakeLock();
    updateTrackHud();
}

function handleTrackButtonClick() {
    if (!activeTrack) {
        startTrackRecording();
    } else {
        pauseResumeTrack();
    }
}

function refreshSavedTrackLayers() {
    if (!map) return;
    savedTrackPolylines.forEach((l) => map.removeLayer(l));
    savedTrackPolylines = [];

    for (const t of tracks) {
        if (t.visibleOnMap === false || !Array.isArray(t.points) || t.points.length < 2) continue;
        const latLngs = t.points.map((p) => [p[0], p[1]]);
        const line = L.polyline(latLngs, {
            color: '#14b8a6',
            weight: 3,
            opacity: 0.78,
            dashArray: '6, 6'
        }).addTo(map);
        line.bindPopup(`<b>${esc(t.name)}</b><br>${esc(t.date)} • ${fmtDist(t.distanceM)}`);
        savedTrackPolylines.push(line);
    }
}

function onGpsPosition(position) {
    const ll = [position.coords.latitude, position.coords.longitude];
    userAccuracy = position.coords.accuracy;
    if (!userMarker) {
        userMarker = L.circleMarker(ll, {
            radius: 8,
            fillColor: '#0284c7',
            color: '#ffffff',
            weight: 3,
            fillOpacity: 1
        }).addTo(map);
    } else {
        userMarker.setLatLng(ll);
    }

    if (!accuracyCircle) {
        accuracyCircle = L.circle(ll, {
            radius: userAccuracy,
            color: '#0284c7',
            weight: 1,
            fillOpacity: 0.09,
            interactive: false
        }).addTo(map);
    } else {
        accuracyCircle.setLatLng(ll).setRadius(userAccuracy);
    }

    if (centerOnNextFix) {
        map.setView(ll, Math.max(map.getZoom(), 16));
        centerOnNextFix = false;
    }

    recordPointToActiveTrack(ll[0], ll[1], userAccuracy);

    document.getElementById('crosshair').classList.remove('visible');
    updateLocationPreview();
    updateRadar();
    if (document.getElementById('page-list').classList.contains('active')) {
        renderSitesList();
    }
}

function onGpsError(error) {
    if (error.code === error.PERMISSION_DENIED) {
        if (activeTrack && !activeTrack.paused) pauseResumeTrack();
        stopGpsWatch(true);
        toast('Přístup k poloze byl zamítnut. Povolte ho v nastavení prohlížeče.');
    } else if (!userMarker) {
        toast('GPS signál zatím není k dispozici.');
    }
    if (!userMarker && isMapPageActive()) document.getElementById('crosshair').classList.add('visible');
    updateLocationPreview();
}

document.addEventListener('visibilitychange', () => {
    if (!navigator.geolocation) return;
    // Pokud aktivně nahráváme trasu výpravy, GPS na pozadí nevypínáme
    const isRecordingTrack = Boolean(activeTrack && !activeTrack.paused);
    if (document.hidden && gpsDesiredActive && gpsWatchId !== null && !isRecordingTrack) {
        navigator.geolocation.clearWatch(gpsWatchId);
        gpsWatchId = null;
        gpsPausedByVisibility = true;
        updateGpsUiState();
    } else if (!document.hidden) {
        if (gpsDesiredActive && gpsPausedByVisibility) {
            gpsPausedByVisibility = false;
            startGpsWatch(false);
        }
        if (isRecordingTrack) {
            requestWakeLock();
        }
    }
});

// --- UI & MODALY ---
function closeModals() {
    document.querySelectorAll('.custom-modal').forEach((m) => m.classList.remove('open'));
    revokePendingPreview();
    lightboxZoomed = false;
    document.getElementById('lightbox-img')?.classList.remove('zoomed');
    if (isMapPageActive()) updateRadar();
}

function promptBackup() {
    document.getElementById('backup-prompt-modal').classList.add('open');
}

function openHelp() {
    document.getElementById('help-modal').classList.add('open');
}

function switchTab(id) {
    document.querySelectorAll('.page').forEach((p) => p.classList.remove('active'));
    document.querySelectorAll('.nav-item').forEach((i) => i.classList.remove('active'));
    document.getElementById('page-' + id).classList.add('active');
    document.getElementById('nav-' + id).classList.add('active');

    if (id === 'map') {
        initMap();
        map.invalidateSize();
        setTimeout(() => map.invalidateSize(), 100);
        if (!userMarker) document.getElementById('crosshair').classList.add('visible');
        updateRadar();
    } else {
        document.getElementById('crosshair').classList.remove('visible');
    }
    if (id === 'home') updateHomeSummary();
    if (id === 'list') renderSitesList();
    if (id === 'logbook') renderLogbook();
}

function getRegionKey(s) {
    return typeOf(s).region;
}

// --- DETAIL LOKALITY + POČASÍ „PO DEŠTI“ + MAPY.CZ ---
async function loadWeatherForSiteModal(lat, lng) {
    const reqId = ++weatherReqSeq;
    const badgeEl = document.getElementById('weather-badge');
    const metricsEl = document.getElementById('weather-metrics');
    const tipEl = document.getElementById('weather-tip');

    badgeEl.className = 'badge bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300';
    badgeEl.innerText = 'Zjišťuji…';
    metricsEl.classList.add('hidden');
    tipEl.innerText = 'Načítám srážková data pro tuto lokalitu…';

    const res = await fetchSiteWeather(lat, lng);
    if (reqId !== weatherReqSeq) return;

    if (res.status === 'ok' && res.data) {
        const d = res.data;
        const badgeStyles = {
            ideal: 'badge badge-safe',
            raining: 'badge badge-rare',
            moderate: 'badge badge-moravia',
            upcoming: 'badge badge-cheb',
            dry: 'badge bg-gray-200 dark:bg-gray-800 text-gray-700 dark:text-gray-300'
        };
        badgeEl.className = badgeStyles[d.rating] || badgeStyles.dry;
        badgeEl.innerText = d.currentTemp !== null ? `${d.label} · ${d.currentTemp} °C` : d.label;

        document.getElementById('weather-24h').innerText = `${d.rain24h} mm`;
        document.getElementById('weather-72h').innerText = `${d.rain72h} mm`;
        document.getElementById('weather-next24h').innerText = `${d.forecast24h} mm`;
        metricsEl.classList.remove('hidden');
        tipEl.innerText = d.tip;
    } else {
        badgeEl.className = 'badge bg-gray-200 dark:bg-gray-800 text-gray-600 dark:text-gray-400';
        badgeEl.innerText = 'Offline';
        metricsEl.classList.add('hidden');
        tipEl.innerText = 'Offline režim – úhrn srážek se načte automaticky po připojení.';
    }
}

function openSiteDetails(i) {
    currentSiteIndex = i;
    const s = sites[i];
    if (!s) return;
    const regionKey = getRegionKey(s);
    const rData = REGION_DATA[regionKey];
    const rDefaults = REGION_DEFAULTS[regionKey] || {};

    document.getElementById('modal-title').innerText = s.name;
    const hasDesc = s.desc && s.desc.length > 2;
    document.getElementById('modal-desc').innerText = hasDesc ? s.desc : (rData ? rData.geo : 'Popis nedostupný');
    document.getElementById('inherited-info-notice').classList.toggle('hidden', !!hasDesc);
    document.getElementById('modal-history').innerText = (s.history && s.history.length > 2) ? s.history : (rData ? rData.hist : '-');
    document.getElementById('modal-risks').innerText = s.risks || rDefaults.risks || '-';
    document.getElementById('modal-qty').innerText = s.qty || rDefaults.qty || '-';
    document.getElementById('val-color').innerText = s.color || rDefaults.color || '-';
    document.getElementById('val-texture').innerText = s.texture || rDefaults.texture || '-';
    document.getElementById('val-sediment').innerText = s.sediment || rDefaults.sediment || '-';
    document.getElementById('val-shape').innerText = s.shape || rDefaults.shape || '-';
    document.getElementById('val-depth').innerText = s.depth || '-';
    document.getElementById('val-coords').innerText = fmtCoord(s.lat, s.lng);

    document.getElementById('link-site-mapycz').href = buildMapyCzUrl(s.lat, s.lng);
    document.getElementById('link-site-nav').href = buildNavigationUrl(s.lat, s.lng);

    const t = typeOf(s);
    let badges = `<span class="badge ${t.badge}">${t.label}</span>`;
    const refPos = userMarker ? userMarker.getLatLng() : (map ? map.getCenter() : null);
    if (refPos) {
        const dist = haversineDistance(refPos.lat, refPos.lng, s.lat, s.lng);
        const iconName = userMarker ? 'navigation' : 'map-pin';
        badges += `<span class="badge bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-200 border border-gray-300 dark:border-gray-700">${iconSvg(iconName)}${fmtDist(dist)}</span>`;
    }
    document.getElementById('modal-badges').innerHTML = badges;
    document.getElementById('site-modal').classList.add('open');
    updateRadar();
    loadWeatherForSiteModal(s.lat, s.lng);
}

async function copySiteCoords() {
    if (currentSiteIndex === null || !sites[currentSiteIndex]) return;
    const s = sites[currentSiteIndex];
    const txt = fmtCoord(s.lat, s.lng);
    try {
        await navigator.clipboard?.writeText(txt);
        toast(`Souřadnice zkopírovány: ${txt}`);
    } catch {
        toast(`Souřadnice: ${txt}`);
    }
}

function showOnMapFromModal() {
    if (currentSiteIndex === null || !sites[currentSiteIndex]) return;
    const s = sites[currentSiteIndex];
    closeModals();
    switchTab('map');
    setTimeout(() => map.setView([s.lat, s.lng], 16), 150);
}

function openSiteForm(i) {
    currentSiteIndex = i;
    document.getElementById('form-site-title').innerText = i === null ? 'Nová lokalita' : 'Upravit lokalitu';
    const center = map ? map.getCenter() : { lat: 49.0, lng: 14.6 };
    const s = i === null ? { type: 'safe', lat: center.lat, lng: center.lng } : sites[i];

    for (const f of ALL_SITE_FIELDS) {
        document.getElementById('site-' + f).value = s[f] || (f === 'type' ? 'safe' : '');
    }
    document.getElementById('site-lat').value = Number(s.lat).toFixed(5);
    document.getElementById('site-lng').value = Number(s.lng).toFixed(5);
    document.getElementById('btn-delete-site').classList.toggle('hidden', i === null);
    document.getElementById('site-form-modal').classList.add('open');
}

function fillSiteCoordsFromMap() {
    if (!map) return;
    const c = map.getCenter();
    document.getElementById('site-lat').value = c.lat.toFixed(5);
    document.getElementById('site-lng').value = c.lng.toFixed(5);
    toast('Vyplněny souřadnice ze středu mapy.', 1500);
}

function fillSiteCoordsFromGps() {
    if (!userMarker) {
        toast('GPS poloha zatím není aktivní. Zapněte ji na mapě.');
        return;
    }
    const ll = userMarker.getLatLng();
    document.getElementById('site-lat').value = ll.lat.toFixed(5);
    document.getElementById('site-lng').value = ll.lng.toFixed(5);
    toast('Vyplněny souřadnice z GPS.', 1500);
}

function saveSiteData() {
    const name = document.getElementById('site-name').value.trim();
    if (!name) { toast('Zadejte název lokality.'); return; }
    const lat = Number(document.getElementById('site-lat').value);
    const lng = Number(document.getElementById('site-lng').value);
    if (!isValidCoord(lat, lng)) { toast('Zadejte platné souřadnice Lat/Lng.'); return; }

    const isNew = currentSiteIndex === null;
    const base = isNew ? {} : sites[currentSiteIndex];
    const next = { ...base, lat, lng };
    for (const f of ALL_SITE_FIELDS) {
        next[f] = document.getElementById('site-' + f).value.trim();
    }
    if (!SITE_TYPES[next.type]) next.type = 'safe';

    const backup = sites.slice();
    if (isNew) sites.push(next);
    else sites[currentSiteIndex] = next;

    if (!saveSites()) {
        sites = backup;
        return;
    }
    closeModals();
    toast(isNew ? 'Lokalita přidána.' : 'Lokalita uložena.');
    promptBackup();
}

function deleteSite() {
    if (currentSiteIndex === null) return;
    const s = sites[currentSiteIndex];
    if (!confirm(`Smazat lokalitu „${s.name}“?`)) return;
    const backup = sites.slice();
    sites.splice(currentSiteIndex, 1);
    currentSiteIndex = null;
    if (!saveSites()) {
        sites = backup;
        return;
    }
    closeModals();
    toast('Lokalita smazána.');
    promptBackup();
}

function openRegionDetail(key) {
    const d = REGION_DATA[key];
    if (!d) return;
    currentRegionKey = key;
    document.getElementById('reg-title').innerText = d.title;
    document.getElementById('reg-subtitle').innerText = d.subtitle;
    document.getElementById('reg-char').innerText = d.char;
    document.getElementById('reg-geo').innerText = d.geo;
    document.getElementById('reg-hist').innerText = d.hist;
    document.getElementById('region-modal').classList.add('open');
}

function switchToMapFiltered() {
    closeModals();
    switchTab('map');
    const pts = sites.filter((s) => getRegionKey(s) === currentRegionKey).map((s) => [s.lat, s.lng]);
    if (pts.length) {
        setTimeout(() => {
            map.invalidateSize();
            map.fitBounds(pts, { padding: [50, 50], maxZoom: 14 });
        }, 150);
    }
}

// --- DATABÁZE & ŘAZENÍ ---
function getReferencePoint() {
    if (userMarker) return userMarker.getLatLng();
    if (map) return map.getCenter();
    return { lat: 49.0, lng: 14.6 };
}

function setSortMode(mode) {
    sortMode = mode;
    document.querySelectorAll('[data-sort]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.sort === mode);
    });
    renderSitesList();
}

function renderSitesList() {
    const c = document.getElementById('sites-list-container');
    const search = document.getElementById('list-search-input').value.trim().toLowerCase();
    const filter = document.getElementById('filter-select').value;
    const refPos = getReferencePoint();

    const refLabel = document.getElementById('sort-ref-label');
    if (sortMode === 'nearest') {
        refLabel.textContent = userMarker ? 'Řazeno podle vaší aktuální GPS polohy' : 'Řazeno podle středu mapy';
        refLabel.classList.remove('hidden');
    } else {
        refLabel.classList.add('hidden');
    }

    const items = [];
    sites.forEach((s, i) => {
        if ((filter !== 'all' && s.type !== filter) || !String(s.name).toLowerCase().includes(search)) return;
        const dist = haversineDistance(refPos.lat, refPos.lng, s.lat, s.lng);
        items.push({ s, i, dist });
    });

    if (sortMode === 'az') {
        items.sort((a, b) => a.s.name.localeCompare(b.s.name, 'cs'));
    } else if (sortMode === 'nearest') {
        items.sort((a, b) => a.dist - b.dist);
    }

    if (!items.length) {
        c.innerHTML = '<div class="text-center opacity-50 py-10">Nic nenalezeno.</div>';
        return;
    }

    c.innerHTML = items.map(({ s, i, dist }) => `
        <div data-site-index="${i}" class="surface-card p-3.5 rounded-xl flex justify-between items-center cursor-pointer hover:opacity-95 transition">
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
}

function filterMap(q, jump = true) {
    const t = q.trim().toLowerCase();
    let first = null;
    markers.forEach((m) => {
        const hit = !t || (m.name && m.name.toLowerCase().includes(t));
        m.marker.setStyle(hit ? { opacity: 1, fillOpacity: m.baseFill } : { opacity: 0.1, fillOpacity: 0.1 });
        m.marker.setRadius(!hit ? 4 : (t ? m.baseRadius + 2 : m.baseRadius));
        if (hit && t && !first) first = m;
    });
    if (jump && first && t.length > 2) map.setView(first.marker.getLatLng(), Math.max(map.getZoom(), 13));
}

// --- ZÁPISNÍK & FOTKY V INDEXEDDB ---
function revokePendingPreview() {
    if (pendingPreviewUrl) {
        URL.revokeObjectURL(pendingPreviewUrl);
        pendingPreviewUrl = null;
    }
}

function toggleLocationSource(type) {
    activeLocSource = type;
    const btnGps = document.getElementById('btn-loc-gps');
    const btnCross = document.getElementById('btn-loc-cross');
    const activeClasses = ['bg-white', 'dark:bg-gray-700', 'text-emerald-700', 'dark:text-emerald-400', 'shadow'];
    const inactiveClasses = ['text-gray-500', 'dark:text-gray-400'];
    const [on, off] = type === 'gps' ? [btnGps, btnCross] : [btnCross, btnGps];
    on.classList.add(...activeClasses);
    on.classList.remove(...inactiveClasses);
    off.classList.remove(...activeClasses);
    off.classList.add(...inactiveClasses);
    updateLocationPreview();
}

function updateLocationPreview() {
    const statusEl = document.getElementById('location-status');
    if (!statusEl || !document.getElementById('add-modal').classList.contains('open')) return;
    const base = 'text-[10px] text-center mb-3 p-1.5 rounded font-mono ';

    if (editingFindId) {
        const f = finds.find((x) => x.id === editingFindId);
        statusEl.innerText = f ? `Uložená poloha: ${fmtCoord(f.lat, f.lng)}` : '';
        statusEl.className = base + 'bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-gray-300';
    } else if (activeLocSource === 'gps') {
        if (userMarker) {
            const ll = userMarker.getLatLng();
            const acc = userAccuracy ? ` (±${Math.round(userAccuracy)} m)` : '';
            statusEl.innerText = `GPS (Poloha): ${fmtCoord(ll.lat, ll.lng)}${acc}`;
            statusEl.className = base + 'bg-sky-100 dark:bg-sky-950/70 text-sky-700 dark:text-sky-300';
        } else {
            statusEl.innerText = 'Čekám na GPS... (Nebo přepněte na Kříž)';
            statusEl.className = base + 'bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 animate-pulse';
        }
    } else {
        const c = map.getCenter();
        statusEl.innerText = `Kříž (Mapa): ${fmtCoord(c.lat, c.lng)}`;
        statusEl.className = base + 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300';
    }
}

function showPhotoInModal(srcUrl) {
    const preview = document.getElementById('photo-preview');
    const placeholder = document.getElementById('photo-placeholder');
    const removeBtn = document.getElementById('btn-remove-photo');
    if (srcUrl) {
        preview.src = srcUrl;
        preview.classList.remove('hidden');
        placeholder.classList.add('hidden');
        removeBtn.classList.remove('hidden');
    } else {
        preview.removeAttribute('src');
        preview.classList.add('hidden');
        placeholder.classList.remove('hidden');
        removeBtn.classList.add('hidden');
    }
}

async function openAddModal(id = null) {
    const f = id ? finds.find((x) => x.id === id) : null;
    if (id && !f) return;

    editingFindId = f ? f.id : null;
    pendingPhotoBlob = null;
    removeCurrentPhoto = false;
    revokePendingPreview();

    document.getElementById('add-modal-title').innerText = f ? 'Upravit nález' : 'Zaevidovat nález';
    document.getElementById('find-name').value = f?.customName || '';
    document.getElementById('find-weight').value = f?.weight || '';
    document.getElementById('find-state').value = f?.state || 'Celotvar';
    document.getElementById('find-color').value = f?.color || 'Lahvově zelená';
    document.getElementById('find-shape').value = f?.shape || '';
    document.getElementById('find-note').value = f?.note || '';
    document.getElementById('find-photo').value = '';
    showPhotoInModal(null);

    document.getElementById('loc-source-toggle').classList.toggle('hidden', !!f);
    document.getElementById('btn-delete-find').classList.toggle('hidden', !f);

    document.getElementById('add-modal').classList.add('open');
    toggleLocationSource('gps');

    if (f && f.hasPhoto) {
        const url = await getPhotoUrl(f.id) || (isSafeImageDataUrl(f.image) ? f.image : null);
        if (url && editingFindId === f.id && !pendingPhotoBlob && !removeCurrentPhoto) {
            showPhotoInModal(url);
        }
    }

    if (!f && !userMarker && !gpsUserStopped) locateUser(false, false);
    updateRadar();
}

function removeSelectedPhoto() {
    revokePendingPreview();
    pendingPhotoBlob = null;
    removeCurrentPhoto = true;
    document.getElementById('find-photo').value = '';
    showPhotoInModal(null);
}

async function handlePhotoSelected(input) {
    const file = input.files && input.files[0];
    if (!file) return;
    try {
        const blob = await compressImageToBlob(file, 1200, 0.78);
        revokePendingPreview();
        pendingPhotoBlob = blob;
        removeCurrentPhoto = false;
        pendingPreviewUrl = URL.createObjectURL(blob);
        showPhotoInModal(pendingPreviewUrl);
    } catch (err) {
        toast(err?.message || 'Tento formát fotky nelze načíst.');
    }
}

async function confirmAddFind() {
    const name = document.getElementById('find-name').value.trim() || 'Nález';
    const weight = document.getElementById('find-weight').value.replace(',', '.');
    const state = document.getElementById('find-state').value;
    const color = document.getElementById('find-color').value;
    const shape = document.getElementById('find-shape').value.trim();
    const note = document.getElementById('find-note').value.trim();
    const nextFinds = finds.slice();

    let targetId = editingFindId;
    let hadExistingPhoto = false;

    if (editingFindId) {
        const ix = nextFinds.findIndex((f) => f.id === editingFindId);
        if (ix === -1) return;
        hadExistingPhoto = Boolean(nextFinds[ix].hasPhoto);
        const willHavePhoto = Boolean(pendingPhotoBlob || (!removeCurrentPhoto && hadExistingPhoto));
        nextFinds[ix] = {
            ...nextFinds[ix],
            customName: name,
            weight,
            state,
            color,
            shape,
            note,
            nearestSite: nextFinds[ix].nearestSite || resolveNearestSiteLabel(nextFinds[ix].lat, nextFinds[ix].lng),
            hasPhoto: willHavePhoto
        };
        if (removeCurrentPhoto) delete nextFinds[ix].image;
    } else {
        let lat;
        let lng;
        if (activeLocSource === 'gps' && userMarker) {
            ({ lat, lng } = userMarker.getLatLng());
        } else {
            if (activeLocSource === 'gps' && !confirm('GPS poloha zatím není k dispozici.\nUložit nález na střed mapy (kříž)?')) return;
            ({ lat, lng } = map.getCenter());
        }
        const now = new Date();
        let newId = now.getTime();
        while (nextFinds.some((f) => f.id === newId)) newId++;
        targetId = newId;
        nextFinds.push({
            id: newId,
            date: now.toLocaleDateString('cs-CZ'),
            lat,
            lng,
            accuracy: (activeLocSource === 'gps' && userMarker && Number.isFinite(userAccuracy)) ? Math.round(userAccuracy) : null,
            customName: name,
            weight,
            state,
            color,
            shape,
            note,
            nearestSite: resolveNearestSiteLabel(lat, lng),
            hasPhoto: Boolean(pendingPhotoBlob)
        });
    }

    if (pendingPhotoBlob) {
        if (isIndexedDbAvailable()) {
            const ok = await savePhotoBlob(targetId, pendingPhotoBlob);
            if (!ok) {
                alert('Uložení fotky do IndexedDB se nezdařilo.');
                return;
            }
        } else {
            const reader = new FileReader();
            const fallbackUrl = await new Promise((resolve) => {
                reader.onload = () => resolve(reader.result);
                reader.onerror = () => resolve(null);
                reader.readAsDataURL(pendingPhotoBlob);
            });
            const ix = nextFinds.findIndex((f) => f.id === targetId);
            if (ix > -1 && fallbackUrl) {
                nextFinds[ix].image = fallbackUrl;
                nextFinds[ix].hasPhoto = true;
            }
        }
    } else if (removeCurrentPhoto && hadExistingPhoto) {
        await deletePhoto(targetId);
    }

    const wasEditing = Boolean(editingFindId);
    if (!await saveFinds(nextFinds)) {
        if (!wasEditing && pendingPhotoBlob) await deletePhoto(targetId);
        return;
    }

    closeModals();
    toast(wasEditing ? 'Nález upraven.' : 'Nález uložen.');
    promptBackup();
}

async function deleteFind(id) {
    if (!id) return;
    if (!confirm('Opravdu smazat tento nález?')) return;
    const prev = finds.slice();
    const ok = await saveFinds(prev.filter((f) => f.id !== id));
    if (!ok) return;
    await deletePhoto(id);
    await updateStorageIndicator();
    closeModals();
    toast('Nález smazán.');
    promptBackup();
}

function showFindOnMap(id) {
    const f = finds.find((x) => x.id === id);
    if (!f) return;
    closeModals();
    switchTab('map');
    setTimeout(() => map.setView([f.lat, f.lng], 18), 150);
}

// --- FULLSCREEN PROHLÍŽEČ FOTEK (LIGHTBOX) ---
async function openLightbox(findId) {
    const photosFinds = getFilteredSortedFinds().filter((f) => f.hasPhoto);
    const pool = photosFinds.length ? photosFinds : finds.filter((f) => f.hasPhoto);
    if (!pool.length) return;

    lightboxFindIds = pool.map((f) => f.id);
    const idx = lightboxFindIds.indexOf(findId);
    lightboxCurrentIdx = idx > -1 ? idx : 0;
    lightboxZoomed = false;

    document.getElementById('lightbox-modal').classList.add('open');
    await renderLightboxSlide();
}

async function renderLightboxSlide() {
    if (!lightboxFindIds.length) return;
    const id = lightboxFindIds[lightboxCurrentIdx];
    const f = finds.find((x) => x.id === id);
    if (!f) return;

    const url = await getPhotoUrl(f.id) || (isSafeImageDataUrl(f.image) ? f.image : null);
    const imgEl = document.getElementById('lightbox-img');
    imgEl.classList.remove('zoomed');
    lightboxZoomed = false;
    if (url) imgEl.src = url;

    document.getElementById('lightbox-title').innerText = f.customName || 'Nález';
    document.getElementById('lightbox-counter').innerText = `${lightboxCurrentIdx + 1} / ${lightboxFindIds.length} · ${f.date || ''}`;

    const nearest = f.nearestSite || resolveNearestSiteLabel(f.lat, f.lng);
    const parts = [
        f.weight ? `${f.weight} g` : null,
        f.state || null,
        f.color || null,
        nearest ? `u ${nearest}` : null
    ].filter(Boolean);
    document.getElementById('lightbox-meta').innerText = parts.join(' • ');
    document.getElementById('lightbox-note').innerText = f.note || '';

    const multi = lightboxFindIds.length > 1;
    document.getElementById('btn-lightbox-prev').classList.toggle('hidden', !multi);
    document.getElementById('btn-lightbox-next').classList.toggle('hidden', !multi);
}

function stepLightbox(delta) {
    if (lightboxFindIds.length <= 1) return;
    lightboxCurrentIdx = (lightboxCurrentIdx + delta + lightboxFindIds.length) % lightboxFindIds.length;
    renderLightboxSlide();
}

function toggleLightboxZoom() {
    lightboxZoomed = !lightboxZoomed;
    document.getElementById('lightbox-img').classList.toggle('zoomed', lightboxZoomed);
}

// --- PODZÁLOŽKY ZÁPISNÍKU: NÁLEZY / VÝPRAVY / STATISTIKY ---
function setLogbookSubTab(subTab) {
    logbookSubTab = subTab;
    document.querySelectorAll('[data-logbook-tab]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.logbookTab === subTab);
    });
    document.getElementById('logbook-section-finds').classList.toggle('hidden', subTab !== 'finds');
    document.getElementById('logbook-section-tracks').classList.toggle('hidden', subTab !== 'tracks');
    document.getElementById('logbook-section-stats').classList.toggle('hidden', subTab !== 'stats');
    document.getElementById('logbook-view-toggle').classList.toggle('hidden', subTab !== 'finds');

    if (subTab === 'tracks') renderTracksList();
    else if (subTab === 'stats') renderStatsSection();
}

function fmtSizeMB(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0,0 MB';
    return (bytes / (1024 * 1024)).toFixed(1).replace('.', ',') + ' MB';
}

async function updateStorageIndicator() {
    const stats = await getStorageStats();
    const el = document.getElementById('storage-indicator');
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

function setLogbookView(mode) {
    logbookViewMode = mode;
    const on = 'p-2 rounded-lg bg-emerald-600 text-white text-xs';
    const off = 'p-2 rounded-lg bg-gray-200 dark:bg-gray-800 text-gray-600 dark:text-gray-300 text-xs';
    document.getElementById('btn-view-list').className = mode === 'list' ? on : off;
    document.getElementById('btn-view-gallery').className = mode === 'gallery' ? on : off;
    renderLogbook();
}

function getFilteredSortedFinds() {
    const q = (document.getElementById('find-search-input')?.value || '').trim().toLowerCase();
    const stateFilter = document.getElementById('find-state-filter')?.value || 'all';
    const sortBy = document.getElementById('find-sort-select')?.value || 'newest';

    const list = finds.filter((f) => {
        if (stateFilter !== 'all' && f.state !== stateFilter) return false;
        if (!q) return true;
        const nearest = f.nearestSite || resolveNearestSiteLabel(f.lat, f.lng);
        const hay = `${f.customName || ''} ${f.note || ''} ${f.shape || ''} ${f.color || ''} ${f.state || ''} ${nearest}`.toLowerCase();
        return hay.includes(q);
    });

    if (sortBy === 'heaviest') {
        list.sort((a, b) => parseWeight(b.weight) - parseWeight(a.weight) || b.id - a.id);
    } else {
        list.sort((a, b) => b.id - a.id);
    }
    return list;
}

async function renderLogbook() {
    const seq = ++logbookRenderSeq;
    updateHomeSummary();

    const filterBar = document.getElementById('find-filter-bar');
    if (filterBar) filterBar.classList.toggle('hidden', finds.length === 0);

    const filtered = getFilteredSortedFinds();
    const l = document.getElementById('logbook-list');
    const emptyMsg = finds.length === 0
        ? `<div class="col-span-3 text-center opacity-65 py-10">Zatím žádné nálezy.<br><span class="text-xs">Přidejte je na mapě tlačítkem ${iconSvg('plus', 'icon inline')}.</span></div>`
        : '<div class="col-span-3 text-center opacity-65 py-8 text-sm">Žádný nález neodpovídá filtru.</div>';

    if (logbookViewMode === 'list') {
        l.className = 'space-y-2.5 pb-20';
        l.innerHTML = filtered.length ? filtered.map((i) => {
            const nearest = i.nearestSite || resolveNearestSiteLabel(i.lat, i.lng);
            const nearestChip = nearest
                ? `<span class="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/50 px-1.5 py-0.5 rounded mt-1.5">${iconSvg('map-pin', 'icon w-2.5 h-2.5')}${esc(nearest)}</span>`
                : '';
            const thumb = i.hasPhoto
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
                        ${nearestChip}
                        <div class="text-[10px] text-sky-600 dark:text-sky-400 mt-1.5 font-mono tabular-nums flex items-center gap-2 flex-wrap">
                            <span>GPS: ${fmtCoord(i.lat, i.lng)}${i.accuracy ? ' ±' + Math.round(i.accuracy) + 'm' : ''}</span>
                            <a href="${buildMapyCzUrl(i.lat, i.lng)}" target="_blank" rel="noopener noreferrer" class="underline font-semibold">Mapy.cz</a>
                        </div>
                    </div>
                </div>
                <div class="flex flex-col gap-1.5 ml-2 shrink-0">
                    <button type="button" data-find-action="map" data-id="${i.id}" class="text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 w-8 h-8 rounded-lg flex items-center justify-center" title="Ukázat na mapě" aria-label="Ukázat na mapě">${iconSvg('crosshairs')}</button>
                    <button type="button" data-find-action="edit" data-id="${i.id}" class="text-sky-600 dark:text-sky-400 bg-sky-50 dark:bg-sky-950/40 w-8 h-8 rounded-lg flex items-center justify-center" title="Upravit" aria-label="Upravit">${iconSvg('edit')}</button>
                    <button type="button" data-find-action="delete" data-id="${i.id}" class="text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 w-8 h-8 rounded-lg flex items-center justify-center" title="Smazat" aria-label="Smazat">${iconSvg('trash')}</button>
                </div>
            </div>`;
        }).join('') : emptyMsg;
    } else {
        l.className = 'grid grid-cols-3 gap-2 pb-20';
        l.innerHTML = filtered.length ? filtered.map((i) => {
            const action = i.hasPhoto ? 'lightbox' : 'edit';
            const media = i.hasPhoto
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
    if (logbookSubTab === 'stats') renderStatsSection();

    await updateStorageIndicator();

    const withPhotos = filtered.filter((f) => f.hasPhoto);
    for (const f of withPhotos) {
        if (seq !== logbookRenderSeq) return;
        const url = await getPhotoUrl(f.id) || (isSafeImageDataUrl(f.image) ? f.image : null);
        if (seq !== logbookRenderSeq) return;
        if (!url) continue;
        const imgEl = l.querySelector(`img[data-photo-id="${f.id}"]`);
        if (imgEl) {
            imgEl.src = url;
            imgEl.classList.remove('hidden');
        }
    }
}

// --- SEZNAM ULOŽENÝCH VÝPRAV ---
function renderTracksList() {
    const container = document.getElementById('tracks-list');
    if (!container) return;

    if (!tracks.length) {
        container.innerHTML = '<div class="text-center opacity-60 py-10 text-sm">Zatím žádné uložené výpravy.<br><span class="text-xs">Spusťte stopaře na mapě při hledání na poli.</span></div>';
        return;
    }

    container.innerHTML = tracks.map((t) => {
        const visIcon = t.visibleOnMap !== false ? 'eye' : 'eye-off';
        const visClass = t.visibleOnMap !== false
            ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/50'
            : 'text-gray-500 bg-gray-100 dark:bg-gray-800';
        return `
        <div class="surface-card p-3.5 rounded-xl flex justify-between items-center gap-3">
            <div class="min-w-0">
                <div class="font-bold text-sm text-gray-800 dark:text-white truncate">${esc(t.name)}</div>
                <div class="text-xs text-gray-500 dark:text-gray-400 mt-0.5 tabular-nums">
                    ${esc(t.date)} • <strong class="text-emerald-700 dark:text-emerald-400">${fmtDist(t.distanceM)}</strong> • ${fmtDuration(t.durationSec)} • ${t.points.length} bodů
                </div>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
                <button type="button" data-track-action="toggle-vis" data-id="${t.id}" class="${visClass} w-8 h-8 rounded-lg flex items-center justify-center" title="Zobrazit/skrýt stopu na mapě">${iconSvg(visIcon)}</button>
                <button type="button" data-track-action="zoom" data-id="${t.id}" class="text-sky-600 dark:text-sky-400 bg-sky-50 dark:bg-sky-950/40 w-8 h-8 rounded-lg flex items-center justify-center" title="Ukázat trasu na mapě">${iconSvg('map-pin')}</button>
                <button type="button" data-track-action="gpx" data-id="${t.id}" class="text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 w-8 h-8 rounded-lg flex items-center justify-center" title="Exportovat trasu do GPX">${iconSvg('download')}</button>
                <button type="button" data-track-action="delete" data-id="${t.id}" class="text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 w-8 h-8 rounded-lg flex items-center justify-center" title="Smazat výpravu">${iconSvg('trash')}</button>
            </div>
        </div>`;
    }).join('');
}

async function handleTrackAction(action, id) {
    const t = tracks.find((x) => x.id === id);
    if (!t) return;

    if (action === 'toggle-vis') {
        t.visibleOnMap = t.visibleOnMap === false;
        await saveTrackRecord(t);
        tracks = await getAllTracks();
        refreshSavedTrackLayers();
        renderTracksList();
        toast(t.visibleOnMap ? 'Stopa zobrazena na mapě.' : 'Stopa skryta z mapy.', 1400);
    } else if (action === 'zoom') {
        if (t.visibleOnMap === false) {
            t.visibleOnMap = true;
            await saveTrackRecord(t);
            tracks = await getAllTracks();
            refreshSavedTrackLayers();
        }
        switchTab('map');
        const latLngs = t.points.map((p) => [p[0], p[1]]);
        setTimeout(() => {
            map.invalidateSize();
            map.fitBounds(latLngs, { padding: [45, 45], maxZoom: 17 });
        }, 150);
    } else if (action === 'gpx') {
        const gpx = buildGpx([], [t]);
        downloadBlob(gpx, 'application/gpx+xml', `vyprava_${t.id}.gpx`);
    } else if (action === 'delete') {
        if (!confirm(`Smazat výpravu „${t.name}“?`)) return;
        await deleteTrackRecord(id);
        tracks = await getAllTracks();
        refreshSavedTrackLayers();
        updateHomeSummary();
        renderTracksList();
        toast('Výprava smazána.');
    }
}

// --- STATISTIKY SBÍRKY ---
function renderBreakdownBars(title, countsMap, total) {
    const entries = Object.entries(countsMap).filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1]);
    if (!entries.length) return '';
    const rows = entries.map(([label, count]) => {
        const pct = total > 0 ? Math.round((count / total) * 100) : 0;
        return `
        <div class="space-y-1">
            <div class="flex justify-between text-xs">
                <span class="font-medium text-gray-700 dark:text-gray-200">${esc(label)}</span>
                <span class="font-mono tabular-nums text-gray-500 dark:text-gray-400">${count} ks (${pct} %)</span>
            </div>
            <div class="stat-bar-track"><div class="stat-bar-fill" style="width: ${Math.max(4, pct)}%"></div></div>
        </div>`;
    }).join('');
    return `
    <div class="surface-card p-4 rounded-2xl space-y-2.5">
        <h4 class="text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">${esc(title)}</h4>
        ${rows}
    </div>`;
}

function renderStatsSection() {
    const container = document.getElementById('stats-container');
    if (!container) return;

    const totalCount = finds.length;
    const totalWeight = finds.reduce((s, f) => s + parseWeight(f.weight), 0);
    const weighedCount = finds.filter((f) => parseWeight(f.weight) > 0).length;
    const avgWeight = weighedCount > 0 ? totalWeight / weighedCount : 0;
    const totalTrackDist = tracks.reduce((s, t) => s + (Number(t.distanceM) || 0), 0);

    let recordFind = null;
    for (const f of finds) {
        if (!recordFind || parseWeight(f.weight) > parseWeight(recordFind.weight)) {
            recordFind = f;
        }
    }

    if (!totalCount && !tracks.length) {
        container.innerHTML = '<div class="text-center opacity-60 py-10 text-sm">Statistiky se zobrazí po přidání prvního nálezu nebo výpravy.</div>';
        return;
    }

    const byState = {};
    const byColor = {};
    const byRegion = {};

    for (const f of finds) {
        const st = f.state || 'Neuvedeno';
        byState[st] = (byState[st] || 0) + 1;
        const col = f.color || 'Neuvedena';
        byColor[col] = (byColor[col] || 0) + 1;

        const nearest = findNearestSite(f.lat, f.lng, sites, 25000);
        const regTitle = nearest ? (REGION_DATA[typeOf(nearest.site).region]?.title || 'Ostatní') : 'Mimo známé oblasti';
        byRegion[regTitle] = (byRegion[regTitle] || 0) + 1;
    }

    const recordCard = recordFind && parseWeight(recordFind.weight) > 0 ? `
        <div data-find-action="edit" data-id="${recordFind.id}" class="surface-card p-4 rounded-2xl flex items-center justify-between gap-3 cursor-pointer">
            <div class="flex items-center gap-3 min-w-0">
                <div class="w-10 h-10 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-600 dark:text-amber-300 flex items-center justify-center shrink-0">
                    ${iconSvg('trophy', 'icon w-5 h-5')}
                </div>
                <div class="min-w-0">
                    <div class="text-[11px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300">Rekordní vltavín sbírky</div>
                    <div class="font-bold text-sm text-gray-800 dark:text-white truncate">${esc(recordFind.customName)} — ${esc(recordFind.weight)} g</div>
                    <div class="text-xs text-gray-500 dark:text-gray-400 truncate">${esc(recordFind.state)} • ${esc(recordFind.date)}</div>
                </div>
            </div>
            ${iconSvg('chevron-right', 'icon opacity-40')}
        </div>` : '';

    container.innerHTML = `
        <div class="grid grid-cols-2 gap-2.5">
            <div class="surface-card p-3.5 rounded-2xl">
                <div class="text-xs text-gray-500 dark:text-gray-400">Celkem kusů</div>
                <div class="text-2xl font-bold brand-font tabular-nums text-gray-900 dark:text-white mt-0.5">${totalCount} ks</div>
            </div>
            <div class="surface-card p-3.5 rounded-2xl">
                <div class="text-xs text-gray-500 dark:text-gray-400">Celková váha</div>
                <div class="text-2xl font-bold brand-font tabular-nums text-emerald-700 dark:text-emerald-400 mt-0.5">${(Math.round(totalWeight * 100) / 100)} g</div>
            </div>
            <div class="surface-card p-3.5 rounded-2xl">
                <div class="text-xs text-gray-500 dark:text-gray-400">Průměrný kus</div>
                <div class="text-2xl font-bold brand-font tabular-nums text-gray-900 dark:text-white mt-0.5">${(Math.round(avgWeight * 100) / 100)} g</div>
            </div>
            <div class="surface-card p-3.5 rounded-2xl">
                <div class="text-xs text-gray-500 dark:text-gray-400">Nachozeno (${tracks.length} výprav)</div>
                <div class="text-2xl font-bold brand-font tabular-nums text-sky-700 dark:text-sky-300 mt-0.5">${fmtDist(totalTrackDist, true)}</div>
            </div>
        </div>
        ${recordCard}
        ${renderBreakdownBars('Rozložení podle stavu', byState, totalCount)}
        ${renderBreakdownBars('Rozložení podle oblasti', byRegion, totalCount)}
        ${renderBreakdownBars('Rozložení podle barvy', byColor, totalCount)}
    `;
}

// --- EXPORT / IMPORT ---
function downloadBlob(content, type, filename) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([content], { type }));
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const today = () => new Date().toISOString().slice(0, 10);

async function exportData(includePhotos = true) {
    const photoDataUrls = includePhotos ? await getAllPhotosAsDataUrls() : null;
    const payload = buildBackupObject({
        sites,
        finds,
        tracks,
        photoDataUrls,
        includeSites: true
    });
    const suffix = includePhotos ? 'zaloha' : 'zaloha_bez_fotek';
    downloadBlob(JSON.stringify(payload), 'application/json', `vltaviny_${suffix}_${today()}.json`);
}

function exportGPX() {
    if (!finds.length && !tracks.length) {
        toast('Zatím nemáte žádné nálezy ani výpravy k exportu.');
        return;
    }
    const gpx = buildGpx(finds, tracks);
    downloadBlob(gpx, 'application/gpx+xml', `vltaviny_export_${today()}.gpx`);
}

function importData(input) {
    const file = input.files && input.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (e) => {
        input.value = '';
        let parsed;
        try {
            parsed = parseBackupPayload(e.target.result);
        } catch {
            alert('Soubor není platná záloha (JSON).');
            return;
        }

        if (!parsed.sites && !parsed.finds && !parsed.tracks) {
            alert('V souboru nejsou žádná data aplikace.');
            return;
        }

        const parts = [
            `${parsed.sites ? parsed.sites.length : 0} lokalit`,
            `${parsed.finds ? parsed.finds.length : 0} nálezů`
        ];
        if (parsed.tracks?.length) parts.push(`${parsed.tracks.length} výprav`);
        const summary = parts.join(', ');

        const hasExistingCustomSites = localStorage.getItem(STORAGE_SITES) !== null;
        if ((finds.length > 0 || tracks.length > 0 || hasExistingCustomSites) && !confirm(`Načíst zálohu (${summary})?\nSoučasná data v aplikaci budou nahrazena.`)) {
            return;
        }

        if (parsed.sites) {
            if (!safeSetItem(STORAGE_SITES, JSON.stringify(parsed.sites))) {
                alert('Nepodařilo se uložit lokality – paměť localStorage je plná.');
                return;
            }
        }

        if (parsed.finds) {
            if (isIndexedDbAvailable()) {
                for (const [findId, dataUrl] of parsed.inlinePhotos.entries()) {
                    const blob = dataUrlToBlob(dataUrl);
                    if (blob) await savePhotoBlob(findId, blob);
                }
                await clearUnusedPhotos(parsed.finds.map((f) => f.id));
            } else {
                for (const f of parsed.finds) {
                    if (parsed.inlinePhotos.has(f.id)) f.image = parsed.inlinePhotos.get(f.id);
                }
            }
            if (!safeSetItem(STORAGE_FINDS, JSON.stringify(parsed.finds))) {
                alert('Nepodařilo se uložit nálezy – paměť localStorage je plná.');
                return;
            }
        }

        if (parsed.tracks) {
            await replaceAllTracks(parsed.tracks);
        }

        loadSites();
        loadFinds();
        tracks = await getAllTracks();
        refreshMarkers();
        refreshSavedTrackLayers();
        renderSitesList();
        await renderLogbook();
        closeModals();

        const extra = parsed.blockedImages > 0 ? ` (zablokováno ${parsed.blockedImages} nebezpečných odkazů na fotky)` : '';
        toast(`Záloha načtena: ${summary}.${extra}`);
    };
    reader.readAsText(file);
}

// --- DELEGACE UDÁLOSTÍ ---
function bindEvents() {
    document.addEventListener('click', (e) => {
        const modalBackdrop = e.target.closest('.custom-modal');
        if (modalBackdrop && e.target === modalBackdrop) {
            closeModals();
            return;
        }

        const actionEl = e.target.closest('[data-action]');
        if (actionEl) {
            const action = actionEl.dataset.action;
            if (action === 'close-modals') closeModals();
            else if (action === 'cycle-theme') cycleTheme();
            else if (action === 'open-help') openHelp();
            else if (action === 'region-to-map') switchToMapFiltered();
            else if (action === 'copy-site-coords') copySiteCoords();
            else if (action === 'site-to-map') showOnMapFromModal();
            else if (action === 'edit-site') { const idx = currentSiteIndex; closeModals(); openSiteForm(idx); }
            else if (action === 'fill-map-center') fillSiteCoordsFromMap();
            else if (action === 'fill-gps') fillSiteCoordsFromGps();
            else if (action === 'delete-site') deleteSite();
            else if (action === 'save-site') saveSiteData();
            else if (action === 'remove-photo') removeSelectedPhoto();
            else if (action === 'delete-current-find') deleteFind(editingFindId);
            else if (action === 'save-find') confirmAddFind();
            else if (action === 'backup-prompt-export') { exportData(true); closeModals(); }
            else if (action === 'toggle-layers') toggleMapLayers();
            else if (action === 'open-offline-modal') openOfflineModal();
            else if (action === 'download-offline-tiles') handleDownloadOfflineTiles();
            else if (action === 'clear-offline-tiles') handleClearOfflineTiles();
            else if (action === 'toggle-track') handleTrackButtonClick();
            else if (action === 'track-pause-resume') pauseResumeTrack();
            else if (action === 'track-finish') finishTrackRecording();
            else if (action === 'start-track-and-map') { switchTab('map'); startTrackRecording(); }
            else if (action === 'radar-open-nearest') openNearestRadarSite();
            else if (action === 'toggle-ruler') toggleRuler();
            else if (action === 'locate-user') locateUser(true, true);
            else if (action === 'stop-gps') stopGpsWatch(false);
            else if (action === 'open-add-modal') openAddModal(null);
            else if (action === 'reset-db') resetDatabase();
            else if (action === 'new-site') openSiteForm(null);
            else if (action === 'export-full') exportData(true);
            else if (action === 'export-light') exportData(false);
            else if (action === 'export-gpx') exportGPX();
            else if (action === 'lightbox-prev') stepLightbox(-1);
            else if (action === 'lightbox-next') stepLightbox(1);
            else if (action === 'lightbox-zoom') toggleLightboxZoom();
            else if (action === 'lightbox-map') showFindOnMap(lightboxFindIds[lightboxCurrentIdx]);
            else if (action === 'lightbox-edit') { const id = lightboxFindIds[lightboxCurrentIdx]; closeModals(); openAddModal(id); }
            return;
        }

        const tabEl = e.target.closest('[data-tab]');
        if (tabEl) {
            switchTab(tabEl.dataset.tab);
            return;
        }

        const logSubTabEl = e.target.closest('[data-logbook-tab]');
        if (logSubTabEl) {
            setLogbookSubTab(logSubTabEl.dataset.logbookTab);
            return;
        }

        const regionEl = e.target.closest('[data-region]');
        if (regionEl) {
            openRegionDetail(regionEl.dataset.region);
            return;
        }

        const sortEl = e.target.closest('[data-sort]');
        if (sortEl) {
            setSortMode(sortEl.dataset.sort);
            return;
        }

        const viewEl = e.target.closest('[data-view]');
        if (viewEl) {
            setLogbookView(viewEl.dataset.view);
            return;
        }

        const locSourceEl = e.target.closest('[data-loc-source]');
        if (locSourceEl) {
            toggleLocationSource(locSourceEl.dataset.locSource);
            return;
        }

        const siteCard = e.target.closest('[data-site-index]');
        if (siteCard) {
            openSiteDetails(Number(siteCard.dataset.siteIndex));
            return;
        }

        const findActionEl = e.target.closest('[data-find-action]');
        if (findActionEl) {
            const id = Number(findActionEl.dataset.id);
            const fa = findActionEl.dataset.findAction;
            if (fa === 'map') showFindOnMap(id);
            else if (fa === 'edit') openAddModal(id);
            else if (fa === 'delete') deleteFind(id);
            else if (fa === 'lightbox') openLightbox(id);
            return;
        }

        const trackActionEl = e.target.closest('[data-track-action]');
        if (trackActionEl) {
            handleTrackAction(trackActionEl.dataset.trackAction, Number(trackActionEl.dataset.id));
        }
    });

    document.getElementById('map-search').addEventListener('input', (e) => filterMap(e.target.value));
    document.getElementById('filter-select').addEventListener('change', () => renderSitesList());
    document.getElementById('list-search-input').addEventListener('input', () => renderSitesList());
    document.getElementById('find-search-input').addEventListener('input', () => renderLogbook());
    document.getElementById('find-state-filter').addEventListener('change', () => renderLogbook());
    document.getElementById('find-sort-select').addEventListener('change', () => renderLogbook());
    document.getElementById('find-photo').addEventListener('change', (e) => handlePhotoSelected(e.target));
    document.getElementById('import-file-input').addEventListener('change', (e) => importData(e.target));
    document.getElementById('startup-import-input').addEventListener('change', (e) => importData(e.target));

    const touchArea = document.getElementById('lightbox-touch-area');
    touchArea.addEventListener('touchstart', (e) => {
        if (!lightboxZoomed && e.touches.length === 1) lightboxTouchStartX = e.touches[0].clientX;
    }, { passive: true });
    touchArea.addEventListener('touchend', (e) => {
        if (lightboxTouchStartX === null || lightboxZoomed) return;
        const dx = e.changedTouches[0].clientX - lightboxTouchStartX;
        lightboxTouchStartX = null;
        if (Math.abs(dx) > 45) stepLightbox(dx < 0 ? 1 : -1);
    }, { passive: true });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            closeModals();
        } else if (document.getElementById('lightbox-modal').classList.contains('open')) {
            if (e.key === 'ArrowLeft') stepLightbox(-1);
            else if (e.key === 'ArrowRight') stepLightbox(1);
        }
    });
}

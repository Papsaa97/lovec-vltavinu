// Hlavní aplikační logika: mapa, GPS sledování, radar, pravítko, databáze a zápisník s IndexedDB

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
import { fmtCoord, fmtDist, haversineDistance, isValidCoord } from './geo.js';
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
    getAllPhotosAsDataUrls,
    getPhotoUrl,
    getStorageStats,
    initStorage,
    isIndexedDbAvailable,
    migrateLegacyPhotos,
    readJSON,
    safeSetItem,
    savePhotoBlob
} from './storage.js';

const ALL_SITE_FIELDS = [
    'name', 'short', 'type', 'color', 'texture', 'sediment',
    'shape', 'depth', 'desc', 'history', 'risks', 'qty'
];

let sites = [];
let finds = [];
let map = null;
let osmLayer = null;
let satLayer = null;
let userMarker = null;
let accuracyCircle = null;
let userAccuracy = null;

let gpsWatchId = null;
let gpsDesiredActive = false;
let gpsPausedByVisibility = false;
let gpsUserStopped = false;
let centerOnNextFix = false;

let markers = [];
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
let logbookViewMode = 'list';
let sortMode = 'default';
let currentSiteIndex = null;
let currentRegionKey = null;
let toastTimer = null;
let logbookRenderSeq = 0;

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

    applyTheme();
    bindEvents();
    initMap();
    renderSitesList();
    await renderLogbook();

    const hasCustomSites = localStorage.getItem(STORAGE_SITES) !== null;
    if (!finds.length && !hasCustomSites) {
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
        btn.className = 'w-10 h-10 bg-white dark:bg-gray-700 rounded-full flex items-center justify-center shadow-sm transition text-yellow-500';
    } else if (currentTheme === 'dark') {
        useEl.setAttribute('href', 'icons/sprite.svg#moon');
        btn.className = 'w-10 h-10 bg-white dark:bg-gray-700 rounded-full flex items-center justify-center shadow-sm transition text-gray-300';
    } else {
        useEl.setAttribute('href', 'icons/sprite.svg#monitor');
        btn.className = 'w-10 h-10 bg-white dark:bg-gray-700 rounded-full flex items-center justify-center shadow-sm transition text-gray-600 dark:text-gray-300';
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

// --- DATA ---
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
    await renderLogbook();
    return true;
}

// --- MAPA ---
function initMap() {
    if (map) return;
    map = L.map('map', { zoomControl: false }).setView([49.0, 14.6], 9);
    osmLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        className: 'osm-tiles',
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>'
    });
    satLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
        maxZoom: 19,
        attribution: 'Snímky &copy; Esri'
    });
    osmLayer.addTo(map);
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
            rulerStartMarker = L.circleMarker(e.latlng, { color: 'orange', radius: 5 }).addTo(map);
        } else {
            const start = rulerStartMarker.getLatLng();
            const end = e.latlng;
            rulerLine = L.polyline([start, end], { color: 'orange', weight: 3, dashArray: '5, 10' }).addTo(map);
            rulerPopup = L.popup().setLatLng(end).setContent(`<b>Vzdálenost:</b> ${fmtDist(map.distance(start, end))}`).openOn(map);
            map.removeLayer(rulerStartMarker);
            rulerStartMarker = null;
        }
    });
}

function isMapPageActive() {
    return document.getElementById('page-map').classList.contains('active');
}

// --- RADAR ---
function updateRadar() {
    if (!map) return;
    const radarPanel = document.getElementById('radar-panel');
    const radarText = document.getElementById('radar-text');
    if (document.querySelector('.custom-modal.open') || !sites.length) {
        radarPanel.classList.add('hidden');
        return;
    }
    radarPanel.classList.remove('hidden');

    const currentPos = userMarker ? userMarker.getLatLng() : map.getCenter();
    let nearestDist = Infinity;
    let nearestName = '';
    for (const s of sites) {
        const dist = haversineDistance(currentPos.lat, currentPos.lng, s.lat, s.lng);
        if (dist < nearestDist) {
            nearestDist = dist;
            nearestName = s.name;
        }
    }

    let shortName = String(nearestName).split(' - ')[0];
    if (shortName.length > 15) shortName = shortName.substring(0, 12) + '...';
    const iconName = userMarker ? 'radar' : 'plus';
    document.getElementById('radar-icon').querySelector('use').setAttribute('href', `icons/sprite.svg#${iconName}`);
    radarText.innerHTML = `<span class="radar-dist">${fmtDist(nearestDist, true)}</span> ${esc(shortName)}`;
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
            color: 'white',
            weight: 1,
            fillOpacity: 0.8
        }).addTo(map).on('click', () => {
            if (!isRulerActive) openSiteDetails(i);
        });
        markers.push({ name: s.name, marker: m, baseRadius: 6, baseFill: 0.8 });
    });

    finds.forEach((f) => {
        const m = L.circleMarker([f.lat, f.lng], {
            radius: 5,
            fillColor: '#fbbf24',
            color: '#fff',
            weight: 2,
            fillOpacity: 1
        }).addTo(map).on('click', () => {
            if (!isRulerActive) openAddModal(f.id);
        });
        markers.push({ name: f.customName || 'Nález', marker: m, baseRadius: 5, baseFill: 1 });
    });

    const q = document.getElementById('map-search').value;
    if (q) filterMap(q, false);
}

function toggleMapLayers() {
    if (map.hasLayer(osmLayer)) {
        map.removeLayer(osmLayer);
        satLayer.addTo(map);
        toast('Satelitní mapa', 1200);
    } else {
        map.removeLayer(satLayer);
        osmLayer.addTo(map);
        toast('Turistická mapa', 1200);
    }
}

// --- GPS SLEDOVÁNÍ S VYPÍNÁNÍM & ŠETŘENÍM BATERIE ---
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
        maximumAge: 5000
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

function onGpsPosition(position) {
    const ll = [position.coords.latitude, position.coords.longitude];
    userAccuracy = position.coords.accuracy;
    if (!userMarker) {
        userMarker = L.circleMarker(ll, {
            radius: 8,
            fillColor: '#3b82f6',
            color: 'white',
            weight: 3,
            fillOpacity: 1
        }).addTo(map);
    } else {
        userMarker.setLatLng(ll);
    }

    if (!accuracyCircle) {
        accuracyCircle = L.circle(ll, {
            radius: userAccuracy,
            color: '#3b82f6',
            weight: 1,
            fillOpacity: 0.08,
            interactive: false
        }).addTo(map);
    } else {
        accuracyCircle.setLatLng(ll).setRadius(userAccuracy);
    }

    if (centerOnNextFix) {
        map.setView(ll, Math.max(map.getZoom(), 16));
        centerOnNextFix = false;
    }
    document.getElementById('crosshair').classList.remove('visible');
    updateLocationPreview();
    updateRadar();
    if (document.getElementById('page-list').classList.contains('active')) {
        renderSitesList();
    }
}

function onGpsError(error) {
    if (error.code === error.PERMISSION_DENIED) {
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
    if (document.hidden && gpsDesiredActive && gpsWatchId !== null) {
        navigator.geolocation.clearWatch(gpsWatchId);
        gpsWatchId = null;
        gpsPausedByVisibility = true;
        updateGpsUiState();
    } else if (!document.hidden && gpsDesiredActive && gpsPausedByVisibility) {
        gpsPausedByVisibility = false;
        startGpsWatch(false);
    }
});

// --- UI & MODALY ---
function closeModals() {
    document.querySelectorAll('.custom-modal').forEach((m) => m.classList.remove('open'));
    revokePendingPreview();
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
    if (id === 'list') renderSitesList();
    if (id === 'logbook') renderLogbook();
}

function getRegionKey(s) {
    return typeOf(s).region;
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

    const t = typeOf(s);
    let badges = `<span class="badge ${t.badge}">${t.label}</span>`;
    const refPos = userMarker ? userMarker.getLatLng() : (map ? map.getCenter() : null);
    if (refPos) {
        const dist = haversineDistance(refPos.lat, refPos.lng, s.lat, s.lng);
        const iconName = userMarker ? 'navigation' : 'map-pin';
        badges += `<span class="badge bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 border border-gray-300 dark:border-gray-600">${iconSvg(iconName)}${fmtDist(dist)}</span>`;
    }
    document.getElementById('modal-badges').innerHTML = badges;
    document.getElementById('site-modal').classList.add('open');
    updateRadar();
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
        <div data-site-index="${i}" class="bg-white dark:bg-gray-800 p-3 rounded-lg border border-gray-200 dark:border-gray-700 shadow-sm flex justify-between items-center cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-700 transition">
            <div class="min-w-0 pr-2">
                <div class="font-bold truncate ${typeOf(s).text}">${esc(s.name)}</div>
                <div class="text-xs opacity-60 truncate">${esc(s.short)}</div>
            </div>
            <div class="flex items-center gap-2 shrink-0">
                <span class="text-[11px] font-mono px-2 py-0.5 rounded bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300" data-site-dist="${Math.round(dist)}">${fmtDist(dist, true)}</span>
                ${iconSvg('chevron-right', 'icon opacity-30')}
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
    const activeClasses = ['bg-white', 'dark:bg-gray-600', 'text-green-600', 'dark:text-green-400', 'shadow'];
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
    const base = 'text-[10px] text-center mb-3 p-1 rounded font-mono ';

    if (editingFindId) {
        const f = finds.find((x) => x.id === editingFindId);
        statusEl.innerText = f ? `Uložená poloha: ${fmtCoord(f.lat, f.lng)}` : '';
        statusEl.className = base + 'bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-300';
    } else if (activeLocSource === 'gps') {
        if (userMarker) {
            const ll = userMarker.getLatLng();
            const acc = userAccuracy ? ` (±${Math.round(userAccuracy)} m)` : '';
            statusEl.innerText = `GPS (Poloha): ${fmtCoord(ll.lat, ll.lng)}${acc}`;
            statusEl.className = base + 'bg-blue-100 dark:bg-blue-900 text-blue-600 dark:text-blue-300';
        } else {
            statusEl.innerText = 'Čekám na GPS... (Nebo přepněte na Kříž)';
            statusEl.className = base + 'bg-yellow-100 dark:bg-yellow-900 text-yellow-700 dark:text-yellow-300 animate-pulse';
        }
    } else {
        const c = map.getCenter();
        statusEl.innerText = `Kříž (Mapa): ${fmtCoord(c.lat, c.lng)}`;
        statusEl.className = base + 'bg-purple-100 dark:bg-purple-900 text-purple-600 dark:text-purple-300';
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
            // Fallback pokud IndexedDB není v prohlížeči dostupné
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
    switchTab('map');
    setTimeout(() => map.setView([f.lat, f.lng], 18), 150);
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
            ? 'text-[10px] font-mono text-right mb-4 text-red-500 font-bold'
            : 'text-[10px] font-mono text-right mb-4 text-gray-500 dark:text-gray-400';
    } else {
        el.innerText = `Využití paměti: ${localPercent}% (IndexedDB nedostupné)`;
        el.className = localPercent > 80
            ? 'text-[10px] font-mono text-right mb-4 text-red-500 font-bold'
            : 'text-[10px] font-mono text-right mb-4 text-gray-500 dark:text-gray-400';
    }
}

// --- ZOBRAZENÍ ZÁPISNÍKU ---
function setLogbookView(mode) {
    logbookViewMode = mode;
    const on = 'p-2 rounded bg-green-600 text-white text-xs';
    const off = 'p-2 rounded bg-gray-200 dark:bg-gray-700 text-gray-600 dark:text-gray-300 text-xs';
    document.getElementById('btn-view-list').className = mode === 'list' ? on : off;
    document.getElementById('btn-view-gallery').className = mode === 'gallery' ? on : off;
    renderLogbook();
}

async function renderLogbook() {
    const seq = ++logbookRenderSeq;
    const sorted = finds.slice().sort((a, b) => b.id - a.id);

    document.getElementById('total-finds-home').innerText = String(finds.length);
    const totalW = finds.reduce((sum, i) => sum + (parseFloat(String(i.weight).replace(',', '.')) || 0), 0);
    document.getElementById('total-weight-home').innerText = (Math.round(totalW * 100) / 100) + 'g';
    document.getElementById('last-find-date').innerText = sorted.length ? sorted[0].date : '-';

    const l = document.getElementById('logbook-list');
    const empty = `<div class="col-span-3 text-center opacity-60 py-10">Zatím žádné nálezy.<br><span class="text-xs">Přidejte je na mapě tlačítkem ${iconSvg('plus', 'icon inline')}.</span></div>`;

    if (logbookViewMode === 'list') {
        l.className = 'space-y-3 pb-20';
        l.innerHTML = sorted.length ? sorted.map((i) => {
            const thumb = i.hasPhoto
                ? `<div class="w-16 h-16 bg-gray-100 dark:bg-gray-700 rounded border mr-3 flex items-center justify-center text-gray-300 shrink-0 overflow-hidden relative">${iconSvg('image', 'icon w-6 h-6')}<img data-photo-id="${i.id}" alt="" class="absolute inset-0 w-full h-full object-cover hidden"></div>`
                : `<div class="w-16 h-16 bg-gray-100 dark:bg-gray-700 rounded mr-3 flex items-center justify-center text-gray-300 dark:text-gray-500 shrink-0">${iconSvg('image', 'icon w-6 h-6')}</div>`;
            const meta = [i.weight ? esc(i.weight) + 'g' : '-', esc(i.state), esc(i.color)].filter(Boolean).join(' • ');
            return `
            <div class="bg-white dark:bg-gray-800 p-3 rounded-lg border border-gray-200 dark:border-gray-700 shadow-sm flex justify-between items-start">
                <div class="flex items-start w-full min-w-0">
                    ${thumb}
                    <div class="w-full min-w-0">
                        <div class="flex justify-between gap-2">
                            <div class="font-bold text-green-700 dark:text-green-400 truncate">${esc(i.customName || 'Nález')}</div>
                            <div class="text-xs text-gray-400 shrink-0">${esc(i.date)}</div>
                        </div>
                        <div class="text-xs font-bold text-gray-800 dark:text-white mt-1">${meta}</div>
                        <div class="text-xs opacity-70 mt-1 italic line-clamp-2">${esc(i.note || 'Bez poznámky')}</div>
                        <div class="text-[10px] text-blue-500 dark:text-blue-400 mt-2 font-mono">GPS: ${fmtCoord(i.lat, i.lng)}${i.accuracy ? ' ±' + Math.round(i.accuracy) + 'm' : ''}</div>
                    </div>
                </div>
                <div class="flex flex-col gap-2 ml-2 shrink-0">
                    <button type="button" data-find-action="map" data-id="${i.id}" class="text-yellow-600 bg-yellow-50 dark:bg-yellow-900/30 w-8 h-8 rounded flex items-center justify-center" title="Ukázat na mapě" aria-label="Ukázat na mapě">${iconSvg('crosshairs')}</button>
                    <button type="button" data-find-action="edit" data-id="${i.id}" class="text-blue-500 bg-blue-50 dark:bg-blue-900/30 w-8 h-8 rounded flex items-center justify-center" title="Upravit" aria-label="Upravit">${iconSvg('edit')}</button>
                    <button type="button" data-find-action="delete" data-id="${i.id}" class="text-red-500 bg-red-50 dark:bg-red-900/30 w-8 h-8 rounded flex items-center justify-center" title="Smazat" aria-label="Smazat">${iconSvg('trash')}</button>
                </div>
            </div>`;
        }).join('') : empty;
    } else {
        l.className = 'grid grid-cols-3 gap-2 pb-20';
        l.innerHTML = sorted.length ? sorted.map((i) => {
            const media = i.hasPhoto
                ? `<div class="w-full h-full flex items-center justify-center text-gray-300 dark:text-gray-500 relative">${iconSvg('gem', 'icon w-7 h-7')}<img data-photo-id="${i.id}" alt="" class="absolute inset-0 w-full h-full object-cover hidden"></div>`
                : `<div class="w-full h-full flex items-center justify-center text-gray-300 dark:text-gray-500">${iconSvg('gem', 'icon w-7 h-7')}</div>`;
            return `
            <div data-find-action="edit" data-id="${i.id}" class="relative aspect-square rounded-lg overflow-hidden border border-gray-200 dark:border-gray-700 bg-gray-100 dark:bg-gray-800 cursor-pointer">
                ${media}
                <div class="absolute bottom-0 left-0 w-full bg-black/65 p-1 text-[10px] text-white truncate text-center">
                    ${esc(i.weight ? i.weight + 'g' : (i.customName || 'Nález'))}
                </div>
            </div>`;
        }).join('') : empty;
    }

    await updateStorageIndicator();

    const withPhotos = sorted.filter((f) => f.hasPhoto);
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
        photoDataUrls,
        includeSites: true
    });
    const suffix = includePhotos ? 'zaloha' : 'zaloha_bez_fotek';
    downloadBlob(JSON.stringify(payload), 'application/json', `vltaviny_${suffix}_${today()}.json`);
}

function exportGPX() {
    if (!finds.length) {
        toast('Zatím nemáte žádné nálezy k exportu.');
        return;
    }
    const gpx = buildGpx(finds);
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

        if (!parsed.sites && !parsed.finds) {
            alert('V souboru nejsou žádná data aplikace.');
            return;
        }

        const summary = `${parsed.sites ? parsed.sites.length : 0} lokalit, ${parsed.finds ? parsed.finds.length : 0} nálezů`;
        const hasExistingCustomSites = localStorage.getItem(STORAGE_SITES) !== null;
        if ((finds.length > 0 || hasExistingCustomSites) && !confirm(`Načíst zálohu (${summary})?\nSoučasná data v aplikaci budou nahrazena.`)) {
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

        loadSites();
        loadFinds();
        refreshMarkers();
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
            else if (action === 'toggle-ruler') toggleRuler();
            else if (action === 'locate-user') locateUser(true, true);
            else if (action === 'stop-gps') stopGpsWatch(false);
            else if (action === 'open-add-modal') openAddModal(null);
            else if (action === 'reset-db') resetDatabase();
            else if (action === 'new-site') openSiteForm(null);
            else if (action === 'export-full') exportData(true);
            else if (action === 'export-light') exportData(false);
            else if (action === 'export-gpx') exportGPX();
            return;
        }

        const tabEl = e.target.closest('[data-tab]');
        if (tabEl) {
            switchTab(tabEl.dataset.tab);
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
        }
    });

    document.getElementById('map-search').addEventListener('input', (e) => filterMap(e.target.value));
    document.getElementById('filter-select').addEventListener('change', () => renderSitesList());
    document.getElementById('list-search-input').addEventListener('input', () => renderSitesList());
    document.getElementById('find-photo').addEventListener('change', (e) => handlePhotoSelected(e.target));
    document.getElementById('import-file-input').addEventListener('change', (e) => importData(e.target));
    document.getElementById('startup-import-input').addEventListener('change', (e) => importData(e.target));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModals(); });
}

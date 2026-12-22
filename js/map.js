// @ts-check
// Mapa (Leaflet, Layer Sheet, české GIS podklady/překryvy, clustering, radar, pravítko a offline oblasti) (Tier 3)

import { computeClusters, getClusterSizeClass } from './cluster.js';
import { createCompassController, normalizeDeg } from './compass.js';
import { DEFAULT_MAP_PREFS, STORAGE_MAP_PREFS, typeOf } from './data.js';
import { openModal } from './dialogs.js';
import { bearingToCardinal, calculateBearing, findNearestSite, fmtDist, haversineDistance } from './geo.js';
import { initHeatmap, syncHeatmapLayer } from './heatmap.js';
import { esc, normalizeSearchText } from './io.js';
import { handlePolygonMapClick, initPolygons, isPolygonDrawingActive, refreshPolygonsOnMap } from './polygons.js';
import {
    DEFAULT_MAP_CENTER,
    LAYER_BADGES,
    LAYER_ORDER,
    byId,
    buttonEl,
    callAction,
    emit,
    inputEl,
    isMapPageActive,
    on,
    registerAction,
    state,
    toast
} from './state.js';
import {
    clearAllOfflineRegions,
    deleteOfflineRegion,
    getAllOfflineRegions,
    readJSON,
    safeSetItem,
    saveOfflineRegion
} from './storage.js';
import {
    MAP_LAYERS,
    MAP_OVERLAYS,
    clearCachedTiles,
    createTileLayerInstance,
    downloadTilesToCache,
    estimateTilesBytes,
    getCachedTileCount,
    getTilesForBounds,
    resolveLayerConfig
} from './tiles.js';

/** @type {Record<string, { label: string, minZoom: number, maxZoom: number }>} */
const OFFLINE_PRESETS = {
    overview: { label: 'Přehled', minZoom: 11, maxZoom: 14 },
    standard: { label: 'Standard', minZoom: 13, maxZoom: 16 },
    detail: { label: 'Detail pole', minZoom: 14, maxZoom: 17 }
};

let isRulerActive = false;
/** @type {L.CircleMarker | null} */
let rulerStartMarker = null;
/** @type {L.Polyline | null} */
let rulerLine = null;
/** @type {L.Popup | null} */
let rulerPopup = null;
/** @type {number | null} */
let nearestRadarSiteIndex = null;
let offlineDownloading = false;
/** @type {L.LayerGroup | null} */
let siteLayerGroup = null;
/** @type {L.LayerGroup | null} */
let findLayerGroup = null;

const compassCtrl = createCompassController(() => {
    updateRadar();
    emit('compass:changed');
});

/**
 * @returns {Promise<void>}
 */
export async function toggleCompassMode() {
    const granted = await compassCtrl.requestAccess();
    const btn = byId('btn-compass-toggle');
    if (btn) {
        btn.classList.toggle('compass-active', granted);
        btn.setAttribute('aria-pressed', granted ? 'true' : 'false');
    }
    updateRadar();
    if (!granted) {
        toast('Kompas vyžaduje povolení orientace zařízení – používám azimut k severu.', 2400);
    } else {
        toast('Živý kompas v radaru aktivní.', 1600);
    }
}

/**
 * @param {number} widthM
 * @returns {void}
 */
export function setSwathWidth(widthM) {
    const next = Number(widthM) === 3 ? 3 : (Number(widthM) === 4 ? 4 : 0);
    if (state.mapPrefs.swathWidthM !== next) {
        state.mapPrefs.swathWidthM = next;
        saveMapPrefs();
    } else {
        emit('mapPrefs:changed', state.mapPrefs);
    }
    const hudSel = byId('track-swath-select');
    if (hudSel instanceof HTMLSelectElement) {
        hudSel.value = String(next);
    }
    byId('layer-sheet-modal')?.querySelectorAll('input[name="swath-width"]').forEach((node) => {
        if (node instanceof HTMLInputElement) {
            node.checked = Number(node.value) === next;
        }
    });
}

/**
 * @returns {MapPrefs}
 */
export function loadMapPrefs() {
    const fallback = /** @type {MapPrefs} */ (JSON.parse(JSON.stringify(DEFAULT_MAP_PREFS)));
    const stored = readJSON(STORAGE_MAP_PREFS);
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
        state.mapPrefs = fallback;
        return state.mapPrefs;
    }

    const baseId = typeof stored.baseLayerId === 'string' && Object.hasOwn(MAP_LAYERS, stored.baseLayerId)
        ? stored.baseLayerId
        : fallback.baseLayerId;

    /** @type {Record<string, { enabled: boolean, opacity: number }>} */
    const overlays = { ...fallback.overlays };
    if (stored.overlays && typeof stored.overlays === 'object') {
        for (const [k, defVal] of Object.entries(fallback.overlays)) {
            const rawOv = stored.overlays[k];
            if (rawOv && typeof rawOv === 'object') {
                const op = Number(rawOv.opacity);
                overlays[k] = {
                    enabled: typeof rawOv.enabled === 'boolean' ? rawOv.enabled : defVal.enabled,
                    opacity: Number.isFinite(op) ? Math.max(0.1, Math.min(1, op)) : defVal.opacity
                };
            }
        }
    }

    const rawSwath = Number(stored.swathWidthM);
    /** @type {0 | 3 | 4} */
    const swathWidthM = rawSwath === 3 ? 3 : (rawSwath === 4 ? 4 : 0);

    state.mapPrefs = {
        baseLayerId: baseId,
        overlays,
        swathWidthM
    };
    return state.mapPrefs;
}

/**
 * @returns {void}
 */
export function saveMapPrefs() {
    safeSetItem(STORAGE_MAP_PREFS, JSON.stringify(state.mapPrefs));
    emit('mapPrefs:changed', state.mapPrefs);
}

/**
 * @param {string} layerId
 * @returns {void}
 */
function updateLayerBadge(layerId) {
    const badge = byId('layer-badge');
    if (!badge) return;
    const cfg = MAP_LAYERS[layerId];
    badge.innerText = LAYER_BADGES[layerId] || cfg?.badge || layerId.toUpperCase();
}

/**
 * @param {string} layerId
 * @param {{ persist?: boolean, showToast?: boolean }} [opts]
 * @returns {void}
 */
export function setBaseLayer(layerId, { persist = true, showToast = false } = {}) {
    const map = state.map;
    const targetId = Object.hasOwn(MAP_LAYERS, layerId) ? layerId : 'osm';
    const cfg = MAP_LAYERS[targetId];

    if (map) {
        if (state.activeMapLayerId && state.leafletLayers[state.activeMapLayerId]) {
            map.removeLayer(state.leafletLayers[state.activeMapLayerId]);
        }

        const minZ = cfg.minZoom ?? 0;
        const maxZ = cfg.maxZoom ?? 19;
        map.setMinZoom(minZ);
        map.setMaxZoom(maxZ);
        const curZ = map.getZoom();
        if (curZ < minZ) map.setZoom(minZ, { animate: false });
        else if (curZ > maxZ) map.setZoom(maxZ, { animate: false });

        const nextLayer = state.leafletLayers[targetId];
        if (nextLayer && !map.hasLayer(nextLayer)) {
            nextLayer.addTo(map);
        }
    }

    state.activeMapLayerId = targetId;
    state.mapPrefs.baseLayerId = targetId;
    updateLayerBadge(targetId);

    if (persist) saveMapPrefs();
    if (showToast) toast(`${cfg.name}`, 1300);
}

/**
 * @returns {void}
 */
export function syncGisOverlaysToMap() {
    const map = state.map;
    if (!map) return;

    for (const cfg of Object.values(MAP_OVERLAYS)) {
        const layer = state.leafletOverlays[cfg.id];
        if (!layer) continue;
        const pref = state.mapPrefs.overlays[cfg.id] || { enabled: false, opacity: cfg.defaultOpacity ?? 0.7 };
        const opacity = Math.max(0.1, Math.min(1, Number(pref.opacity) || cfg.defaultOpacity || 0.7));
        layer.setOpacity(opacity);

        if (pref.enabled) {
            if (!map.hasLayer(layer)) layer.addTo(map);
        } else if (map.hasLayer(layer)) {
            map.removeLayer(layer);
        }
    }
}

/**
 * @returns {void}
 */
export function initMap() {
    if (state.map) return;
    loadMapPrefs();

    const map = L.map('map', { zoomControl: false, zoomAnimation: false }).setView([DEFAULT_MAP_CENTER.lat, DEFAULT_MAP_CENTER.lng], 9);
    state.map = map;

    const swathPane = map.createPane('swathPane');
    swathPane.style.zIndex = '390';
    swathPane.style.opacity = '0.32';

    siteLayerGroup = L.layerGroup().addTo(map);
    findLayerGroup = L.layerGroup().addTo(map);

    if (!compassCtrl.hasPermissionButton()) {
        compassCtrl.startListening();
    }

    for (const cfg of Object.values(MAP_LAYERS)) {
        state.leafletLayers[cfg.id] = createTileLayerInstance(cfg, 1);
    }
    for (const cfg of Object.values(MAP_OVERLAYS)) {
        const op = state.mapPrefs.overlays[cfg.id]?.opacity ?? cfg.defaultOpacity ?? 0.7;
        state.leafletOverlays[cfg.id] = createTileLayerInstance(cfg, op);
    }

    state.activeMapLayerId = '';
    setBaseLayer(state.mapPrefs.baseLayerId, { persist: false, showToast: false });
    syncGisOverlaysToMap();
    refreshMarkers();
    syncHeatmapLayer();
    refreshPolygonsOnMap();

    map.on('move', () => {
        emit('map:moved');
        updateRadar();
    });
    map.on('moveend', () => {
        emit('map:moveend');
    });
    map.on('zoomend', () => {
        refreshMarkers();
        emit('map:zoomend');
    });

    map.on('click', (e) => {
        if (isPolygonDrawingActive()) {
            handlePolygonMapClick(e.latlng.lat, e.latlng.lng);
            return;
        }
        if (!isRulerActive) return;
        if (!rulerStartMarker) {
            if (rulerLine) { map.removeLayer(rulerLine); rulerLine = null; }
            if (rulerPopup) { map.removeLayer(rulerPopup); rulerPopup = null; }
            rulerStartMarker = L.circleMarker(e.latlng, { color: '#f59e0b', radius: 5 }).addTo(map);
        } else {
            const start = rulerStartMarker.getLatLng();
            const end = e.latlng;
            rulerLine = L.polyline([start, end], { color: '#f59e0b', weight: 3, dashArray: '5, 10' }).addTo(map);
            rulerPopup = L.popup()
                .setLatLng(end)
                .setContent(`<b>Vzdálenost:</b> ${fmtDist(map.distance(start, end))}`)
                .openOn(map);
            map.removeLayer(rulerStartMarker);
            rulerStartMarker = null;
        }
    });
}

/**
 * @returns {void}
 */
export function openLayerSheet() {
    initMap();
    const modal = byId('layer-sheet-modal');
    if (!modal) return;

    modal.querySelectorAll('input[name="layer-base"]').forEach((node) => {
        if (node instanceof HTMLInputElement) {
            node.checked = node.value === state.activeMapLayerId;
        }
    });
    modal.querySelectorAll('input[name="swath-width"]').forEach((node) => {
        if (node instanceof HTMLInputElement) {
            node.checked = Number(node.value) === (state.mapPrefs.swathWidthM ?? 0);
        }
    });
    modal.querySelectorAll('input[data-layer-overlay]').forEach((node) => {
        if (node instanceof HTMLInputElement && node.dataset.layerOverlay) {
            const key = node.dataset.layerOverlay;
            const pref = state.mapPrefs.overlays[key];
            node.checked = pref ? pref.enabled : false;
        }
    });
    modal.querySelectorAll('input[data-layer-opacity]').forEach((node) => {
        if (node instanceof HTMLInputElement && node.dataset.layerOpacity) {
            const key = node.dataset.layerOpacity;
            const defOp = MAP_OVERLAYS[key]?.defaultOpacity ?? 0.7;
            const op = state.mapPrefs.overlays[key]?.opacity ?? defOp;
            node.value = String(Math.round(op * 100));
        }
    });

    openModal(modal);
    updateRadar();
}

/**
 * Zpětně kompatibilní cyklické přepnutí podkladu (pro přímé JS volání).
 * @returns {void}
 */
export function toggleMapLayers() {
    if (!state.map) return;
    const nextIdx = (LAYER_ORDER.indexOf(state.activeMapLayerId) + 1) % LAYER_ORDER.length;
    setBaseLayer(LAYER_ORDER[nextIdx], { persist: true, showToast: true });
}

/**
 * @returns {void}
 */
export function updateRadar() {
    const map = state.map;
    if (!map) return;
    const radarPanel = byId('radar-panel');
    const radarText = byId('radar-text');
    const radarArrow = byId('radar-arrow');
    const compassBtn = byId('btn-compass-toggle');
    if (!radarPanel || !radarText || !radarArrow) return;

    if (document.querySelector('.custom-modal.open') || !state.sites.length) {
        radarPanel.classList.add('hidden');
        compassBtn?.classList.add('hidden');
        return;
    }
    radarPanel.classList.remove('hidden');
    if (compassBtn) {
        const showCompassBtn = compassCtrl.hasPermissionButton() || compassCtrl.isActive();
        compassBtn.classList.toggle('hidden', !showCompassBtn);
        compassBtn.classList.toggle('compass-active', compassCtrl.isActive());
    }

    const currentPos = state.userMarker ? state.userMarker.getLatLng() : map.getCenter();
    const searchQ = normalizeSearchText(inputEl('map-search')?.value || '');
    /** @type {NearestSiteResult | null} */
    let nearest = null;

    if (searchQ.length > 2) {
        const idx = state.sites.findIndex((s) => !s.isPrivate && normalizeSearchText(s.name).includes(searchQ));
        if (idx >= 0) {
            const site = state.sites[idx];
            const distance = haversineDistance(currentPos.lat, currentPos.lng, site.lat, site.lng);
            const bearing = calculateBearing(currentPos.lat, currentPos.lng, site.lat, site.lng);
            nearest = { site, index: idx, distance, bearing, cardinal: bearingToCardinal(bearing) };
        }
    }
    if (!nearest) {
        nearest = findNearestSite(currentPos.lat, currentPos.lng, state.sites);
    }
    if (!nearest) {
        radarPanel.classList.add('hidden');
        compassBtn?.classList.add('hidden');
        return;
    }

    nearestRadarSiteIndex = nearest.index;
    let shortName = String(nearest.site.name).split(' - ')[0];
    if (shortName.length > 14) shortName = shortName.substring(0, 12) + '…';

    const heading = compassCtrl.getHeading();
    const arrowDeg = compassCtrl.isActive() && heading !== null
        ? normalizeDeg(nearest.bearing - heading)
        : Math.round(nearest.bearing);
    radarArrow.style.transform = `rotate(${Math.round(arrowDeg)}deg)`;
    radarText.innerHTML = `<span class="radar-dist">${fmtDist(nearest.distance, true)}</span> ${esc(shortName)} <span class="opacity-60 text-[10px] font-mono">${nearest.cardinal}</span>`;
}

/**
 * @returns {void}
 */
export function openNearestRadarSite() {
    if (nearestRadarSiteIndex !== null && state.sites[nearestRadarSiteIndex]) {
        callAction('sites:openDetails', nearestRadarSiteIndex, 'public');
    }
}

/**
 * @returns {void}
 */
export function toggleRuler() {
    const map = state.map;
    isRulerActive = !isRulerActive;
    byId('btn-ruler')?.classList.toggle('active-tool', isRulerActive);
    byId('ruler-pill')?.classList.toggle('hidden', !isRulerActive);
    if (isRulerActive) {
        toast('Měření: klepněte na mapu pro start a potom pro cíl.');
    } else if (map) {
        if (rulerStartMarker) map.removeLayer(rulerStartMarker);
        if (rulerLine) map.removeLayer(rulerLine);
        if (rulerPopup) map.removeLayer(rulerPopup);
        rulerStartMarker = null;
        rulerLine = null;
        rulerPopup = null;
    }
}

/**
 * @param {string} q
 * @param {boolean} [jump]
 * @returns {void}
 */
export function filterMap(q, jump = true) {
    const map = state.map;
    const normQ = normalizeSearchText(q);
    refreshMarkers();

    if (!jump || normQ.length <= 2 || !map) return;

    /** @type {{ lat: number, lng: number } | null} */
    let target = null;
    const showPublic = state.mapPrefs.overlays.publicSites?.enabled !== false;
    const showPrivate = !state.appSettings.privateMode && (state.mapPrefs.overlays.privateSites?.enabled !== false);
    const allSites = [
        ...state.sites.map((s) => ({ s, isPriv: Boolean(s.isPrivate) })),
        ...(!state.appSettings.privateMode ? state.privateSites.map((s) => ({ s, isPriv: true })) : [])
    ];
    for (const { s, isPriv } of allSites) {
        if ((isPriv && !showPrivate) || (!isPriv && !showPublic)) continue;
        if (normalizeSearchText(s.name).includes(normQ)) {
            target = { lat: s.lat, lng: s.lng };
            break;
        }
    }
    if (!target && !state.appSettings.privateMode && state.mapPrefs.overlays.finds?.enabled !== false) {
        for (const f of state.finds) {
            if (normalizeSearchText(f.customName || 'Nález').includes(normQ)) {
                target = { lat: f.lat, lng: f.lng };
                break;
            }
        }
    }

    if (target) {
        const targetZoom = Math.min(map.getMaxZoom(), Math.max(map.getZoom(), 13));
        map.setView([target.lat, target.lng], targetZoom);
    }
    updateRadar();
}

/**
 * @returns {void}
 */
export function refreshMarkers() {
    const map = state.map;
    if (!map || !siteLayerGroup || !findLayerGroup) return;

    siteLayerGroup.clearLayers();
    findLayerGroup.clearLayers();
    state.markers = [];

    const q = inputEl('map-search')?.value || '';
    const normQ = normalizeSearchText(q);
    const zoom = map.getZoom();

    const showPublic = state.mapPrefs.overlays.publicSites?.enabled !== false;
    const showPrivate = !state.appSettings.privateMode && (state.mapPrefs.overlays.privateSites?.enabled !== false);
    const showFinds = !state.appSettings.privateMode && (state.mapPrefs.overlays.finds?.enabled !== false);

    /** @type {ClusterSiteEntry[]} */
    const siteEntries = [];
    state.sites.forEach((s, i) => {
        const isPriv = Boolean(s.isPrivate);
        if (isPriv && !showPrivate) return;
        if (!isPriv && !showPublic) return;
        if (normQ && !normalizeSearchText(s.name).includes(normQ)) return;
        siteEntries.push({
            kind: 'site',
            lat: s.lat,
            lng: s.lng,
            name: s.name,
            type: s.type,
            color: typeOf(s).color,
            siteIndex: i,
            isPrivate: isPriv
        });
    });

    if (showPrivate && Array.isArray(state.privateSites)) {
        state.privateSites.forEach((s, i) => {
            if (normQ && !normalizeSearchText(s.name).includes(normQ)) return;
            siteEntries.push({
                kind: 'site',
                lat: s.lat,
                lng: s.lng,
                name: s.name,
                type: s.type,
                color: typeOf(s).color,
                siteIndex: i,
                isPrivate: true
            });
        });
    }

    const nodes = computeClusters(siteEntries, zoom, {
        cellSizePx: 48,
        clusterMaxZoom: 12,
        spiderfyAtZoom: 15
    });

    for (const node of nodes) {
        if (node.type === 'cluster') {
            const sizeCls = getClusterSizeClass(node.count);
            const dim = sizeCls === 'lg' ? 42 : (sizeCls === 'md' ? 38 : 34);
            const clusterMarker = L.marker([node.lat, node.lng], {
                icon: L.divIcon({
                    className: 'marker-cluster-icon',
                    html: `<div class="marker-cluster marker-cluster-${sizeCls}" data-cluster="true">${node.count}</div>`,
                    iconSize: [dim, dim]
                })
            }).addTo(siteLayerGroup);

            clusterMarker.on('click', () => {
                if (isRulerActive) return;
                const b = node.bounds;
                const curZ = map.getZoom();
                const maxZ = Math.min(map.getMaxZoom(), 14);
                if ((b.north - b.south) < 0.0002 && (b.east - b.west) < 0.0002) {
                    map.setView([node.lat, node.lng], Math.min(map.getMaxZoom(), Math.max(curZ + 2, 15)), { animate: false });
                } else {
                    map.fitBounds([[b.south, b.west], [b.north, b.east]], {
                        padding: [20, 20],
                        maxZoom: maxZ,
                        animate: false
                    });
                    const minStepZoom = Math.min(map.getMaxZoom(), curZ < 10 ? curZ + 3 : curZ + 2);
                    if (map.getZoom() < minStepZoom) {
                        map.setZoom(Math.min(maxZ, minStepZoom), { animate: false });
                    }
                }
                map.getContainer().focus({ preventScroll: true });
            });
        } else {
            const item = node.item;
            const m = L.circleMarker([node.lat, node.lng], {
                radius: normQ ? 8 : 6,
                fillColor: item.color,
                color: '#ffffff',
                weight: 1.2,
                fillOpacity: 0.85,
                opacity: 1
            }).addTo(siteLayerGroup).on('click', () => {
                if (!isRulerActive && item.siteIndex !== undefined) {
                    callAction('sites:openDetails', item.siteIndex, item.isPrivate ? 'private' : 'public');
                }
            });
            state.markers.push({ name: item.name, marker: m, baseRadius: 6, baseFill: 0.85 });
        }
    }

    if (showFinds) {
        for (const f of state.finds) {
            const label = f.customName || 'Nález';
            if (normQ && !normalizeSearchText(label).includes(normQ)) continue;
            const m = L.circleMarker([f.lat, f.lng], {
                className: 'find-marker',
                radius: normQ ? 7.5 : 5.5,
                fillColor: '#fbbf24',
                color: '#ffffff',
                weight: 2,
                fillOpacity: 1,
                opacity: 1
            }).addTo(findLayerGroup).on('click', () => {
                if (!isRulerActive) callAction('logbook:openAddModal', f.id);
            });
            state.markers.push({ name: label, marker: m, baseRadius: 5.5, baseFill: 1 });
        }
    }
}

/**
 * @returns {OfflinePreset}
 */
function getSelectedOfflinePreset() {
    const checked = document.querySelector('#offline-modal input[name="offline-preset"]:checked');
    if (checked instanceof HTMLInputElement && Object.hasOwn(OFFLINE_PRESETS, checked.value)) {
        return /** @type {OfflinePreset} */ (checked.value);
    }
    return 'overview';
}

/**
 * @returns {string[]}
 */
function getSelectedOfflineOverlayIds() {
    /** @type {string[]} */
    const out = [];
    document.querySelectorAll('#offline-modal input[data-offline-overlay]:checked').forEach((node) => {
        if (node instanceof HTMLInputElement && !node.disabled && node.dataset.offlineOverlay) {
            const id = node.dataset.offlineOverlay;
            const cfg = resolveLayerConfig(id);
            if (cfg.offlineSupported !== false) out.push(id);
        }
    });
    return out;
}

/**
 * @param {number} bytes
 * @returns {string}
 */
function formatEstimatedMB(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '~0,0 MB';
    const mb = Math.max(0.1, bytes / (1024 * 1024));
    return `~${mb.toFixed(1).replace('.', ',')} MB`;
}

/**
 * @returns {{
 *   bounds: { north: number, south: number, east: number, west: number },
 *   presetKey: OfflinePreset,
 *   overlayIds: string[],
 *   allItems: TileDownloadItem[],
 *   allUrls: string[],
 *   capped: boolean,
 *   zStart: number,
 *   zEnd: number,
 *   approxBytes: number
 * }}
 */
export function computeViewportTilePlan() {
    const map = state.map;
    const presetKey = getSelectedOfflinePreset();
    const preset = OFFLINE_PRESETS[presetKey] || OFFLINE_PRESETS.overview;
    const overlayIds = getSelectedOfflineOverlayIds();

    if (!map) {
        return {
            bounds: { north: 49, south: 48.9, east: 14.6, west: 14.5 },
            presetKey,
            overlayIds,
            allItems: [],
            allUrls: [],
            capped: false,
            zStart: preset.minZoom,
            zEnd: preset.maxZoom,
            approxBytes: 0
        };
    }

    const b = map.getBounds();
    const bounds = { north: b.getNorth(), south: b.getSouth(), east: b.getEast(), west: b.getWest() };

    const basePlan = getTilesForBounds(bounds, preset.minZoom, preset.maxZoom, state.activeMapLayerId);
    /** @type {Map<string, TileDownloadItem>} */
    const merged = new Map();
    for (const item of basePlan.items || basePlan.urls.map((url) => ({ url, cors: true }))) {
        merged.set(item.url, item);
    }

    let approxBytes = estimateTilesBytes(basePlan.urls.length, [state.activeMapLayerId]);
    let capped = basePlan.capped;
    const zStart = basePlan.zStart ?? preset.minZoom;
    const zEnd = basePlan.zEnd ?? preset.maxZoom;

    for (const ovId of overlayIds) {
        const ovPlan = getTilesForBounds(bounds, preset.minZoom, preset.maxZoom, ovId);
        if (ovPlan.capped) capped = true;
        approxBytes += estimateTilesBytes(ovPlan.urls.length, [ovId]);
        for (const item of ovPlan.items || ovPlan.urls.map((url) => ({ url, cors: true }))) {
            merged.set(item.url, item);
        }
    }

    const allItems = Array.from(merged.values());
    const allUrls = allItems.map((it) => it.url);

    return {
        bounds,
        presetKey,
        overlayIds,
        allItems,
        allUrls,
        capped,
        zStart,
        zEnd,
        approxBytes
    };
}

/**
 * @returns {void}
 */
function refreshOfflinePlanSummary() {
    const plan = computeViewportTilePlan();
    const layer = MAP_LAYERS[state.activeMapLayerId] || MAP_LAYERS.osm;
    const layerNameEl = byId('offline-layer-name');
    const planCountEl = byId('offline-plan-count');
    const planSizeEl = byId('offline-plan-size');

    if (layerNameEl) layerNameEl.innerText = layer.name;
    if (planCountEl) {
        planCountEl.innerText = `${plan.allUrls.length} dlaždic${plan.capped ? ' (limit dávky)' : ''}`;
    }
    if (planSizeEl) planSizeEl.innerText = formatEstimatedMB(plan.approxBytes);
}

/**
 * @returns {Promise<void>}
 */
async function renderOfflineRegionsList() {
    const cachedCountEl = byId('offline-cached-count');
    const listEl = byId('offline-regions-list');
    const [cachedCount, regions] = await Promise.all([
        getCachedTileCount(),
        getAllOfflineRegions()
    ]);
    state.offlineRegions = regions;
    if (cachedCountEl) cachedCountEl.innerText = `${cachedCount} dlaždic`;
    if (!listEl) return;

    if (!regions.length) {
        listEl.innerHTML = '<div class="text-[11px] text-gray-500 dark:text-gray-400 py-1">Zatím žádné uložené pojmenované oblasti.</div>';
        return;
    }

    listEl.innerHTML = regions.map((r) => {
        const layerCfg = resolveLayerConfig(r.layerId);
        const badge = layerCfg.badge || r.layerId.toUpperCase();
        return `
        <div class="surface-card px-2.5 py-2 rounded-xl flex items-center justify-between gap-2 text-xs">
            <div class="min-w-0">
                <div class="font-bold text-gray-800 dark:text-white truncate">${esc(r.name)}</div>
                <div class="text-[10px] text-gray-500 dark:text-gray-400 tabular-nums">
                    ${esc(badge)} · z${r.minZoom}–${r.maxZoom} · ${r.tileCount} dlaždic · ${formatEstimatedMB(r.approxBytes)}
                </div>
            </div>
            <button type="button" data-delete-region="${r.id}" class="px-2 py-1 rounded-lg bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 text-[11px] font-bold hover:bg-red-100 dark:hover:bg-red-900/50 shrink-0" aria-label="Smazat oblast ${esc(r.name)}">Smazat</button>
        </div>`;
    }).join('');
}

/**
 * @returns {Promise<void>}
 */
export async function openOfflineModal() {
    initMap();
    const modal = byId('offline-modal');
    if (modal) {
        modal.querySelectorAll('input[data-offline-overlay]').forEach((node) => {
            if (node instanceof HTMLInputElement && node.dataset.offlineOverlay) {
                const id = node.dataset.offlineOverlay;
                const cfg = resolveLayerConfig(id);
                if (cfg.offlineSupported === false) {
                    node.checked = false;
                    node.disabled = true;
                } else {
                    node.disabled = false;
                    node.checked = Boolean(state.mapPrefs.overlays[id]?.enabled);
                }
            }
        });
    }
    const nameInput = inputEl('offline-region-name');
    if (nameInput) nameInput.value = '';

    refreshOfflinePlanSummary();
    await renderOfflineRegionsList();
    byId('offline-progress-wrap')?.classList.add('hidden');
    openModal(modal);
    updateRadar();
}

/**
 * @returns {Promise<void>}
 */
export async function handleDownloadOfflineTiles() {
    if (offlineDownloading) return;
    if (navigator.onLine === false) {
        toast('Jste offline – stahování dlaždic vyžaduje internet.');
        return;
    }
    const plan = computeViewportTilePlan();
    if (!plan.allItems.length) {
        toast('Ve výřezu nejsou žádné dlaždice ke stažení.');
        return;
    }

    offlineDownloading = true;
    const btn = buttonEl('btn-download-tiles');
    const wrap = byId('offline-progress-wrap');
    const bar = byId('offline-progress-bar');
    const pctEl = byId('offline-progress-pct');
    const labelEl = byId('offline-progress-label');

    if (btn) btn.disabled = true;
    wrap?.classList.remove('hidden');
    if (bar) bar.style.width = '0%';
    if (pctEl) pctEl.innerText = '0 %';
    if (labelEl) labelEl.innerText = `Stahuji 0 / ${plan.allItems.length}…`;

    try {
        const res = await downloadTilesToCache(plan.allItems, ({ done, total }) => {
            const pct = Math.round((done / total) * 100);
            if (bar) bar.style.width = `${pct}%`;
            if (pctEl) pctEl.innerText = `${pct} %`;
            if (labelEl) labelEl.innerText = `Stahuji ${done} / ${total}…`;
        });

        const statusText = res.failed > 0
            ? `Hotovo (${res.saved} uloženo, ${res.failed} chyb)`
            : `Hotovo (${res.saved} uloženo)`;

        if (res.saved > 0) {
            const layerCfg = MAP_LAYERS[state.activeMapLayerId] || MAP_LAYERS.osm;
            const rawName = inputEl('offline-region-name')?.value.trim() || '';
            const regionName = rawName || `${layerCfg.name} (z${plan.zStart}–${plan.zEnd})`;
            const savedUrls = Array.isArray(res.savedUrls) ? res.savedUrls : [];
            if (savedUrls.length > 0) {
                const ratio = plan.allUrls.length > 0 ? (savedUrls.length / plan.allUrls.length) : 1;
                await saveOfflineRegion({
                    id: Date.now(),
                    name: regionName,
                    layerId: state.activeMapLayerId,
                    preset: plan.presetKey,
                    overlayIds: plan.overlayIds,
                    minZoom: plan.zStart,
                    maxZoom: plan.zEnd,
                    bounds: plan.bounds,
                    urls: savedUrls,
                    tileCount: savedUrls.length,
                    approxBytes: Math.round(plan.approxBytes * ratio),
                    createdAt: Date.now()
                });
            }
        }

        await renderOfflineRegionsList();
        if (labelEl) labelEl.innerText = statusText;
        toast(
            res.failed > 0
                ? `Uloženo ${res.saved} dlaždic (${res.failed} chyb při stahování).`
                : `Uloženo ${res.saved} mapových dlaždic pro offline režim.`
        );
    } finally {
        offlineDownloading = false;
        if (btn) btn.disabled = false;
    }
}

/**
 * @param {number} id
 * @returns {Promise<void>}
 */
export async function handleDeleteOfflineRegion(id) {
    const res = await deleteOfflineRegion(id);
    await renderOfflineRegionsList();
    if (res.deleted) {
        toast(`Offline oblast smazána (uvolněno ${res.removedTiles} dlaždic).`);
    }
}

/**
 * @returns {Promise<void>}
 */
export async function handleClearOfflineTiles() {
    await clearCachedTiles();
    await clearAllOfflineRegions();
    await renderOfflineRegionsList();
    byId('offline-progress-wrap')?.classList.add('hidden');
    toast('Offline mezipaměť map vymazána.');
}

let moduleInitialized = false;

/**
 * @returns {void}
 */
export function initMapModule() {
    initHeatmap();
    initPolygons();
    if (moduleInitialized) return;
    moduleInitialized = true;

    loadMapPrefs();

    registerAction('map:init', initMap);
    registerAction('map:updateRadar', updateRadar);
    registerAction('map:requestCompassIfPrompt', () => {
        if (compassCtrl.getPermissionState() === 'prompt') {
            void compassCtrl.requestAccess().then(() => updateRadar());
        }
    });
    registerAction('map:getHeading', () => (compassCtrl.isActive() ? compassCtrl.getHeading() : null));
    registerAction('map:setSwathWidth', setSwathWidth);
    registerAction('map:openOffline', openOfflineModal);
    registerAction('map:toggleCompass', toggleCompassMode);
    on('sites:changed', refreshMarkers);
    on('finds:changed', refreshMarkers);
    on('appSettings:changed', refreshMarkers);
    on('gps:updated', updateRadar);
    on('modal:opened', updateRadar);
    on('modals:closed', () => {
        if (isMapPageActive()) updateRadar();
    });

    if (typeof document !== 'undefined') {
        const layerSheet = byId('layer-sheet-modal');
        layerSheet?.addEventListener('change', (e) => {
            const target = e.target;
            if (!(target instanceof HTMLInputElement)) return;
            if (target.name === 'layer-base' && target.checked) {
                setBaseLayer(target.value, { persist: true, showToast: true });
            } else if (target.name === 'swath-width' && target.checked) {
                setSwathWidth(Number(target.value));
            } else if (target.dataset.layerOverlay) {
                const key = target.dataset.layerOverlay;
                const prev = state.mapPrefs.overlays[key] || {
                    enabled: false,
                    opacity: MAP_OVERLAYS[key]?.defaultOpacity ?? 0.7
                };
                state.mapPrefs.overlays[key] = { ...prev, enabled: target.checked };
                saveMapPrefs();
                syncGisOverlaysToMap();
                syncHeatmapLayer();
                refreshPolygonsOnMap();
                refreshMarkers();
            }
        });

        layerSheet?.addEventListener('input', (e) => {
            const target = e.target;
            if (!(target instanceof HTMLInputElement) || !target.dataset.layerOpacity) return;
            const key = target.dataset.layerOpacity;
            const opacity = Math.max(0.1, Math.min(1, Number(target.value) / 100));
            const prev = state.mapPrefs.overlays[key] || { enabled: false, opacity };
            state.mapPrefs.overlays[key] = { ...prev, opacity };
            state.leafletOverlays[key]?.setOpacity(opacity);
            saveMapPrefs();
        });

        const offlineModal = byId('offline-modal');
        offlineModal?.addEventListener('change', (e) => {
            const target = e.target;
            if (!(target instanceof HTMLInputElement)) return;
            if (target.name === 'offline-preset' || target.dataset.offlineOverlay) {
                refreshOfflinePlanSummary();
            }
        });
        offlineModal?.addEventListener('click', (e) => {
            if (!(e.target instanceof Element)) return;
            const delBtn = e.target.closest('[data-delete-region]');
            if (delBtn instanceof HTMLElement && delBtn.dataset.deleteRegion) {
                void handleDeleteOfflineRegion(Number(delBtn.dataset.deleteRegion));
            }
        });
    }
}

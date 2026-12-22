// @ts-check
// Hlavní aplikační vstup v4: bootstrap, registrace Service Workeru, motivy (vč. Sunlight), zámek, soukromý režim a delegace událostí (Tier 4)

import { STORAGE_APP_SETTINGS, STORAGE_FINDS, STORAGE_PRIVATE_SITES, STORAGE_SITES, STORAGE_THEME } from './data.js';
import { fmtDist } from './geo.js';
import { esc, isSafeImageDataUrl, sanitizeFind } from './io.js';
import {
    getAllOfflineRegions,
    getAllPolygons,
    getAllTracks,
    initStorage,
    isIndexedDbAvailable,
    migrateLegacyPhotos,
    readJSON,
    safeSetItem
} from './storage.js';
import {
    byId,
    callAction,
    emit,
    getCurrentTheme,
    inputEl,
    on,
    parseWeight,
    registerAction,
    setCurrentTheme,
    setFinds,
    setTracks,
    state,
    toast
} from './state.js';
import { closeModals, initDialogs, openModal } from './dialogs.js';
import {
    filterMap,
    handleClearOfflineTiles,
    handleDownloadOfflineTiles,
    initMap,
    initMapModule,
    openLayerSheet,
    openNearestRadarSite,
    openOfflineModal,
    setSwathWidth,
    toggleCompassMode,
    toggleMapLayers,
    toggleRuler,
    updateRadar
} from './map.js';
import {
    checkTrackRecoveryOnStartup,
    finishTrackRecording,
    handleTrackButtonClick,
    initTracker,
    locateUser,
    pauseResumeTrack,
    quickPinFind,
    recoverDraftContinue,
    recoverDraftDiscard,
    recoverDraftSave,
    refreshSavedTrackLayers,
    startTrackRecording,
    stopGpsWatch
} from './tracker.js';
import {
    addSiteVisit,
    copySiteCoords,
    deleteSite,
    fillSiteCoordsFromGps,
    fillSiteCoordsFromMap,
    getCurrentSiteIndex,
    getCurrentSiteScope,
    initSites,
    loadSites,
    openRegionDetail,
    openRegionInDatabase,
    openSiteDetails,
    openSiteForm,
    renderSitesList,
    resetDatabase,
    saveSiteData,
    setSiteFieldStatus,
    setSiteStarRating,
    setSitesTab,
    setSortMode,
    showOnMapFromModal,
    switchToMapFiltered
} from './sites.js';
import { initStats } from './stats.js';
import { openCatalogCardModal, downloadCatalogCard, shareCatalogCard } from './card.js';
import {
    confirmSavePolygon,
    deletePolygon,
    deleteSelectedPolygon,
    openFinishPolygonModal,
    togglePolygonDrawing,
    togglePolygonVisibility,
    undoLastPolygonVertex,
    cancelPolygonDrawing,
    zoomToPolygon
} from './polygons.js';
import {
    getCurrentLightboxFindId,
    initLightbox,
    openLightbox,
    stepLightbox,
    toggleLightboxZoom
} from './lightbox.js';
import {
    confirmAddFind,
    confirmExportCsv,
    confirmGpxImport,
    confirmImportMode,
    deleteCurrentFind,
    deleteFind,
    exportData,
    exportGPX,
    exportZip,
    handleGpxSelected,
    handlePhotoSelected,
    handleTrackAction,
    importData,
    initLogbook,
    openAddModal,
    openCsvExportModal,
    removeSelectedPhoto,
    renderLogbook,
    setLogbookSubTab,
    setLogbookView,
    showFindOnMap,
    toggleLocationSource
} from './logbook.js';
import { fetchBatchWeatherRegions } from './weather.js';
import { initAutoBackup, isAutoBackupEnabled, renderAutoBackupUi, startAutoBackup } from './autobackup.js';
import { initCloud, syncCloudInputsFromSettings } from './cloud.js';
import { initCrosshair, syncCrosshair } from './crosshair.js';
import { initGroup } from './group.js';
import { initIntro } from './intro.js';
import { initParking, renderParking } from './parking.js';
import { initFieldSheet } from './fieldsheet.js';
import { initPlaces } from './places.js';
import { initQuickPhoto } from './quickphoto.js';
import { initRowGuide } from './rowguide.js';
import { initAppLock, renderLockSettingsUi } from './lock.js';

// --- NASTAVENÍ APLIKACE & SOUKROMÝ REŽIM ---
/**
 * @returns {void}
 */
function persistAppSettings() {
    state.appSettings.theme = getCurrentTheme();
    state.appSettings.unsavedChangesCount = state.backupStatus.unsavedCount;
    const payload = /** @type {Record<string, any>} */ ({ ...state.appSettings });
    if (!payload.pinEnabled) delete payload.pinEnabled;
    if (!payload.webAuthnEnabled) delete payload.webAuthnEnabled;
    safeSetItem(STORAGE_APP_SETTINGS, JSON.stringify(payload));
}

/**
 * @returns {void}
 */
function loadAppSettings() {
    const raw = readJSON(STORAGE_APP_SETTINGS);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    state.appSettings.hapticsEnabled = raw.hapticsEnabled !== false;
    state.appSettings.privateMode = Boolean(raw.privateMode);
    state.appSettings.pinEnabled = Boolean(raw.pinEnabled);
    state.appSettings.webAuthnEnabled = Boolean(raw.webAuthnEnabled);
    if (UI_SIZES.includes(raw.uiSize)) state.appSettings.uiSize = raw.uiSize;
    if (typeof raw.webdavUrl === 'string') state.appSettings.webdavUrl = raw.webdavUrl;
    const savedUnsaved = Math.max(0, Math.trunc(Number(raw.unsavedChangesCount) || 0));
    state.backupStatus.unsavedCount = savedUnsaved;
    state.appSettings.unsavedChangesCount = savedUnsaved;
}

/**
 * @returns {void}
 */
function syncUnsavedBadge() {
    const badge = byId('unsaved-changes-badge');
    if (!badge) return;
    const n = Math.max(0, Math.trunc(Number(state.backupStatus.unsavedCount) || 0));
    if (n <= 0) {
        badge.classList.add('hidden');
        badge.textContent = 'Nezálohováno 0 změn';
        return;
    }
    const word = n === 1 ? 'změna' : (n >= 2 && n <= 4 ? 'změny' : 'změn');
    badge.textContent = `Nezálohováno ${n} ${word}`;
    badge.classList.remove('hidden');
}

/**
 * @returns {void}
 */
function syncPrivateModeButton() {
    const btn = byId('btn-private-mode');
    if (!btn) return;
    const onPrivate = Boolean(state.appSettings.privateMode);
    btn.setAttribute('aria-pressed', onPrivate ? 'true' : 'false');
    btn.className = onPrivate
        ? 'surface-card px-3 py-1.5 rounded-xl text-xs font-bold bg-amber-500 text-gray-950 flex items-center gap-1.5 shadow-sm'
        : 'surface-card px-3 py-1.5 rounded-xl text-xs font-bold text-gray-700 dark:text-gray-200 flex items-center gap-1.5';
    const labelSpan = btn.querySelector('span');
    if (labelSpan) {
        labelSpan.textContent = onPrivate ? 'Soukromý režim (aktivní)' : 'Soukromý režim';
    }
}

/**
 * @returns {void}
 */
function togglePrivateMode() {
    state.appSettings.privateMode = !state.appSettings.privateMode;
    persistAppSettings();
    syncPrivateModeButton();
    emit('appSettings:changed', { ...state.appSettings });
    updateHomeSummary();
    toast(state.appSettings.privateMode ? 'Soukromý režim aktivován – osobní data skryta.' : 'Soukromý režim vypnut.');
}

/**
 * @param {'security' | 'cloud' | 'size'} [focusSection]
 * @returns {void}
 */
function openSettingsModal(focusSection = 'security') {
    const hapticsCb = inputEl('settings-haptics');
    if (hapticsCb) hapticsCb.checked = state.appSettings.hapticsEnabled !== false;
    renderLockSettingsUi();
    syncCloudInputsFromSettings();
    renderAutoBackupUi();
    syncSizeInputs();
    byId('settings-scroll')?.scrollTo(0, 0);
    const focus = { security: '#settings-haptics', cloud: '#btn-backup-enable', size: 'input[name="ui-size"]:checked' };
    openModal(byId('settings-modal'), focus[focusSection]);
}

// --- VELIKOST OVLÁDÁNÍ ---
const UI_SIZES = ['normal', 'large', 'xl'];

/**
 * @returns {void}
 */
function applyUiSize() {
    document.documentElement.dataset.uiSize = state.appSettings.uiSize;
}

/**
 * @returns {void}
 */
function syncSizeInputs() {
    document.querySelectorAll('input[name="ui-size"]').forEach((node) => {
        if (node instanceof HTMLInputElement) node.checked = node.value === state.appSettings.uiSize;
    });
}

// --- MOTIV ---
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

/**
 * @returns {void}
 */
function applyTheme() {
    const theme = getCurrentTheme();
    const isSunlight = theme === 'sunlight';
    const isDark = !isSunlight && (theme === 'dark' || (theme === 'system' && darkQuery.matches));
    document.documentElement.classList.toggle('dark', isDark);
    document.documentElement.classList.toggle('sunlight', isSunlight);
    document.documentElement.dataset.theme = theme;
    if (state.appSettings) state.appSettings.theme = theme;

    const btn = byId('theme-toggle-btn');
    const useEl = btn?.querySelector('use');
    if (btn && useEl) {
        if (theme === 'light') {
            useEl.setAttribute('href', 'icons/sprite.svg#sun');
            btn.className = 'w-10 h-10 surface-card rounded-full flex items-center justify-center transition text-amber-500';
        } else if (theme === 'dark') {
            useEl.setAttribute('href', 'icons/sprite.svg#moon');
            btn.className = 'w-10 h-10 surface-card rounded-full flex items-center justify-center transition text-emerald-300';
        } else if (theme === 'sunlight') {
            useEl.setAttribute('href', 'icons/sprite.svg#sun');
            btn.className = 'w-10 h-10 surface-card rounded-full flex items-center justify-center transition text-gray-950 bg-amber-300 border-2 border-gray-950';
        } else {
            useEl.setAttribute('href', 'icons/sprite.svg#monitor');
            btn.className = 'w-10 h-10 surface-card rounded-full flex items-center justify-center transition text-gray-600 dark:text-gray-300';
        }
    }

    emit('theme:changed', theme);
}

applyTheme();

darkQuery.addEventListener?.('change', () => {
    if (getCurrentTheme() === 'system') applyTheme();
});

/**
 * @returns {void}
 */
function cycleTheme() {
    document.documentElement.classList.add('theme-transitions');
    const current = getCurrentTheme();
    /** @type {ThemeMode} */
    const next = current === 'system'
        ? 'light'
        : current === 'light'
            ? 'dark'
            : current === 'dark'
                ? 'sunlight'
                : 'system';
    setCurrentTheme(next);
    safeSetItem(STORAGE_THEME, next);
    persistAppSettings();
    applyTheme();
    const label = next === 'light'
        ? 'Světlý motiv'
        : next === 'dark'
            ? 'Tmavý motiv'
            : next === 'sunlight'
                ? 'Přímé slunce (vysoký kontrast)'
                : 'Motiv podle systému';
    toast(label, 1500);
}

// --- PŘEHLED NA DOMŮ & NAVIGACE ---
/**
 * @returns {void}
 */
function updateHomeSummary() {
    const totalEl = byId('total-finds-home');
    const weightEl = byId('total-weight-home');
    const maxEl = byId('max-weight-home');
    const tracksEl = byId('total-tracks-home');
    const lastEl = byId('last-find-date');

    if (state.appSettings.privateMode) {
        if (totalEl) totalEl.innerText = '—';
        if (weightEl) weightEl.innerText = '—';
        if (maxEl) maxEl.innerText = '—';
        if (tracksEl) tracksEl.innerText = '—';
        if (lastEl) lastEl.innerText = '—';
        return;
    }

    const finds = state.finds;
    const tracks = state.tracks;
    const sorted = finds.slice().sort((a, b) => b.id - a.id);

    if (totalEl) totalEl.innerText = String(finds.length);

    let totalW = 0;
    let maxW = 0;
    for (const f of finds) {
        const w = parseWeight(f.weight);
        totalW += w;
        if (w > maxW) maxW = w;
    }
    if (weightEl) weightEl.innerText = (Math.round(totalW * 100) / 100) + 'g';
    if (maxEl) maxEl.innerText = maxW > 0 ? (Math.round(maxW * 100) / 100) + 'g' : '-';

    const totalWalkedM = tracks.filter((t) => t.source !== 'group').reduce((sum, t) => sum + (Number(t.distanceM) || 0), 0);
    if (tracksEl) tracksEl.innerText = totalWalkedM > 0 ? fmtDist(totalWalkedM, true) : '0m';
    if (lastEl) lastEl.innerText = sorted.length ? sorted[0].date : '-';
}

/** @type {Record<string, string>} */
const WEATHER_RATING_BADGE = {
    ideal: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300',
    moderate: 'bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300',
    upcoming: 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
    raining: 'bg-sky-200 text-sky-900 dark:bg-sky-900/70 dark:text-sky-200',
    dry: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300'
};

/**
 * @returns {Promise<void>}
 */
async function renderHomeWeatherDashboard() {
    const listEl = byId('weather-dashboard-list');
    const statusEl = byId('weather-dashboard-status');
    if (!listEl) return;

    const { rows, offline } = await fetchBatchWeatherRegions();
    const hasAnyAnalysis = rows.some((r) => Boolean(r.analysis));
    if (statusEl) {
        statusEl.textContent = offline
            ? (hasAnyAnalysis ? 'Offline keš' : 'Nedostupné')
            : 'Za 72 h';
    }

    listEl.innerHTML = rows.map((row) => {
        const a = row.analysis;
        if (!a) {
            return `
            <button type="button" data-weather-region="${esc(row.key)}" class="w-full text-left surface-card p-3 rounded-xl flex items-center justify-between gap-2 hover:opacity-95 cursor-pointer">
                <span class="font-bold text-gray-800 dark:text-white">${esc(row.label)}</span>
                <span class="text-[11px] text-gray-500 dark:text-gray-400">Data dočasně nedostupná</span>
            </button>`;
        }
        const badgeCls = WEATHER_RATING_BADGE[a.rating] || WEATHER_RATING_BADGE.dry;
        const tempStr = Number.isFinite(a.currentTemp) ? `${a.currentTemp} °C` : '';
        const rainStr = Number.isFinite(a.rain72h) ? `${a.rain72h} mm` : '0 mm';
        return `
        <button type="button" data-weather-region="${esc(row.key)}" class="w-full text-left surface-card p-3 rounded-xl flex items-center justify-between gap-2 hover:opacity-95 cursor-pointer">
            <div class="min-w-0">
                <div class="font-bold text-gray-800 dark:text-white truncate">${esc(row.label)}</div>
                ${a.tip ? `<div class="text-[11px] text-gray-500 dark:text-gray-400 truncate">${esc(a.tip)}</div>` : ''}
            </div>
            <div class="flex items-center gap-2 shrink-0">
                ${tempStr ? `<span class="text-[11px] text-gray-500 dark:text-gray-400 tabular-nums">${esc(tempStr)}</span>` : ''}
                <span class="font-bold text-gray-800 dark:text-white tabular-nums">${esc(rainStr)}</span>
                <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${badgeCls}">${esc(a.label)}</span>
            </div>
        </button>`;
    }).join('');
}

/**
 * @returns {void}
 */
function openHelp() {
    openModal(byId('help-modal'));
}

/**
 * @param {string} id
 * @returns {void}
 */
function switchTab(id) {
    document.querySelectorAll('.page').forEach((p) => p.classList.remove('active'));
    document.querySelectorAll('.nav-item').forEach((i) => {
        i.classList.remove('active');
        i.removeAttribute('aria-current');
    });
    byId('page-' + id)?.classList.add('active');
    const activeNav = byId('nav-' + id);
    if (activeNav) {
        activeNav.classList.add('active');
        activeNav.setAttribute('aria-current', 'page');
    }

    if (id === 'map') {
        initMap();
        state.map?.invalidateSize();
        window.setTimeout(() => state.map?.invalidateSize(), 100);
        updateRadar();
        renderParking();
    }
    syncCrosshair();
    if (id === 'home') updateHomeSummary();
    if (id === 'list') renderSitesList();
    if (id === 'logbook') renderLogbook();
}

// --- SERVICE WORKER & ŘÍZENÁ AKTUALIZACE PWA ---
/**
 * @returns {void}
 */
function registerServiceWorker() {
    if (!('serviceWorker' in navigator) || !location.protocol.startsWith('http')) return;

    const banner = byId('sw-update-banner');
    const updateBtn = byId('btn-sw-update');
    const dismissBtn = byId('btn-sw-dismiss');

    let userAcceptedUpdate = false;
    let reloading = false;
    /** @type {ServiceWorker | null} */
    let waitingWorker = null;

    /** @param {ServiceWorker | null} worker */
    const showUpdateBanner = (worker) => {
        if (!worker || !banner) return;
        waitingWorker = worker;
        if (updateBtn instanceof HTMLButtonElement) updateBtn.disabled = false;
        banner.classList.remove('hidden');
    };

    /** @param {ServiceWorker | null} worker */
    const watchInstalling = (worker) => {
        if (!worker) return;
        worker.addEventListener('statechange', () => {
            if (worker.state === 'installed' && navigator.serviceWorker.controller) {
                showUpdateBanner(worker);
            }
        });
    };

    navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!userAcceptedUpdate || reloading) return;
        reloading = true;
        window.location.reload();
    });

    updateBtn?.addEventListener('click', () => {
        if (!waitingWorker) return;
        userAcceptedUpdate = true;
        if (updateBtn instanceof HTMLButtonElement) updateBtn.disabled = true;
        waitingWorker.postMessage({ type: 'SKIP_WAITING' });
    });

    dismissBtn?.addEventListener('click', () => {
        banner?.classList.add('hidden');
    });

    navigator.serviceWorker.register('sw.js').then((reg) => {
        if (reg.waiting && navigator.serviceWorker.controller) {
            showUpdateBanner(reg.waiting);
        }
        if (reg.installing) {
            watchInstalling(reg.installing);
        }
        reg.addEventListener('updatefound', () => {
            watchInstalling(reg.installing);
        });
    }).catch(() => {});
}

// --- DELEGACE UDÁLOSTÍ ---
/**
 * @returns {void}
 */
function bindEvents() {
    document.addEventListener('click', (e) => {
        if (!(e.target instanceof Element)) return;

        const actionEl = e.target.closest('[data-action]');
        if (actionEl instanceof HTMLElement) {
            const action = actionEl.dataset.action;
            // Nástroje z nabídky pracují na mapě, takže ji nejdřív odkryjí.
            if (actionEl.closest('#map-tools-modal') && action !== 'close-modals') closeModals();
            if (action === 'close-modals') closeModals();
            else if (action === 'cycle-theme') cycleTheme();
            else if (action === 'open-help') openHelp();
            else if (action === 'open-settings') openSettingsModal('security');
            else if (action === 'open-cloud') openSettingsModal('cloud');
            else if (action === 'toggle-private-mode') togglePrivateMode();
            else if (action === 'region-to-map') switchToMapFiltered();
            else if (action === 'copy-site-coords') copySiteCoords();
            else if (action === 'site-to-map') showOnMapFromModal();
            else if (action === 'edit-site') {
                const idx = getCurrentSiteIndex();
                const scope = getCurrentSiteScope();
                closeModals();
                openSiteForm(idx, scope);
            }
            else if (action === 'fill-map-center') fillSiteCoordsFromMap();
            else if (action === 'fill-gps') fillSiteCoordsFromGps();
            else if (action === 'delete-site') deleteSite();
            else if (action === 'save-site') saveSiteData();
            else if (action === 'add-site-visit') addSiteVisit();
            else if (action === 'remove-photo') removeSelectedPhoto();
            else if (action === 'delete-current-find') deleteCurrentFind();
            else if (action === 'save-find') confirmAddFind();
            else if (action === 'backup-prompt-export') { void exportData(true); closeModals(); }
            else if (action === 'open-layer-sheet') openLayerSheet();
            else if (action === 'toggle-layers') toggleMapLayers();
            else if (action === 'open-offline-modal') openOfflineModal();
            else if (action === 'download-offline-tiles') handleDownloadOfflineTiles();
            else if (action === 'clear-offline-tiles') handleClearOfflineTiles();
            else if (action === 'toggle-track') handleTrackButtonClick();
            else if (action === 'track-pause-resume') pauseResumeTrack();
            else if (action === 'track-finish') finishTrackRecording();
            else if (action === 'start-track-and-map') { switchTab('map'); startTrackRecording(); }
            else if (action === 'recover-track-continue') recoverDraftContinue();
            else if (action === 'recover-track-save') recoverDraftSave();
            else if (action === 'recover-track-discard') recoverDraftDiscard();
            else if (action === 'radar-open-nearest') openNearestRadarSite();
            else if (action === 'toggle-compass') toggleCompassMode();
            else if (action === 'toggle-ruler') toggleRuler();
            else if (action === 'open-map-tools') openModal(byId('map-tools-modal'));
            else if (action === 'toggle-polygon-draw') togglePolygonDrawing();
            else if (action === 'polygon-undo-vertex') undoLastPolygonVertex();
            else if (action === 'polygon-finish') void openFinishPolygonModal();
            else if (action === 'polygon-delete') void deleteSelectedPolygon();
            else if (action === 'polygon-cancel') cancelPolygonDrawing();
            else if (action === 'confirm-save-polygon') void confirmSavePolygon();
            else if (action === 'locate-user') locateUser(true, true);
            else if (action === 'stop-gps') stopGpsWatch(false);
            else if (action === 'quick-pin') quickPinFind();
            else if (action === 'open-add-modal') openAddModal(null);
            else if (action === 'reset-db') resetDatabase();
            else if (action === 'new-site') openSiteForm(null);
            else if (action === 'backup-badge') void (isAutoBackupEnabled() ? callAction('backup-now') : exportZip());
            else if (action === 'export-zip') void exportZip();
            else if (action === 'export-full') void exportData(true);
            else if (action === 'export-light') void exportData(false);
            else if (action === 'export-gpx') exportGPX();
            else if (action === 'export-csv') openCsvExportModal();
            else if (action === 'confirm-export-csv') void confirmExportCsv();
            else if (action === 'import-merge') void confirmImportMode('merge');
            else if (action === 'import-replace') void confirmImportMode('replace');
            else if (action === 'card-download') downloadCatalogCard();
            else if (action === 'card-share') void shareCatalogCard();
            else if (action === 'confirm-gpx-import') confirmGpxImport();
            else if (action === 'lightbox-prev') stepLightbox(-1);
            else if (action === 'lightbox-next') stepLightbox(1);
            else if (action === 'lightbox-zoom') toggleLightboxZoom();
            else if (action === 'lightbox-map') showFindOnMap(getCurrentLightboxFindId());
            else if (action === 'lightbox-edit') { const id = getCurrentLightboxFindId(); closeModals(); openAddModal(id); }
            else if (action === 'place-open' || action === 'group-show') callAction(action, actionEl);
            else if (action) { void callAction(action); }
            return;
        }

        const weatherRegEl = e.target.closest('[data-weather-region]');
        if (weatherRegEl instanceof HTMLElement && weatherRegEl.dataset.weatherRegion) {
            const key = weatherRegEl.dataset.weatherRegion;
            if (key === 'chlum' || key === 'besednice' || key === 'west' || key === 'rare' || key === 'moravia' || key === 'cheb') {
                openRegionInDatabase(key);
            }
            return;
        }

        const tabEl = e.target.closest('[data-tab]');
        if (tabEl instanceof HTMLElement && tabEl.dataset.tab) {
            switchTab(tabEl.dataset.tab);
            return;
        }

        const logSubTabEl = e.target.closest('[data-logbook-tab]');
        if (logSubTabEl instanceof HTMLElement && logSubTabEl.dataset.logbookTab) {
            setLogbookSubTab(logSubTabEl.dataset.logbookTab);
            return;
        }

        const sitesTabEl = e.target.closest('[data-sites-tab]');
        if (sitesTabEl instanceof HTMLElement && sitesTabEl.dataset.sitesTab) {
            setSitesTab(sitesTabEl.dataset.sitesTab);
            return;
        }

        const ratingEl = e.target.closest('[data-rating]');
        if (ratingEl instanceof HTMLElement && ratingEl.dataset.rating) {
            setSiteStarRating(Number(ratingEl.dataset.rating));
            return;
        }

        const polyActionEl = e.target.closest('[data-polygon-action]');
        if (polyActionEl instanceof HTMLElement && polyActionEl.dataset.polygonAction) {
            const polyId = Number(polyActionEl.dataset.id);
            const pa = polyActionEl.dataset.polygonAction;
            if (pa === 'detail') callAction('field:open', polyId);
            else if (pa === 'zoom') zoomToPolygon(polyId);
            else if (pa === 'toggle-vis') void togglePolygonVisibility(polyId);
            else if (pa === 'delete') void deletePolygon(polyId);
            return;
        }

        const regionEl = e.target.closest('[data-region]');
        if (regionEl instanceof HTMLElement && regionEl.dataset.region) {
            openRegionDetail(regionEl.dataset.region);
            return;
        }

        const sortEl = e.target.closest('[data-sort]');
        if (sortEl instanceof HTMLElement && sortEl.dataset.sort) {
            setSortMode(sortEl.dataset.sort);
            return;
        }

        const viewEl = e.target.closest('[data-view]');
        if (viewEl instanceof HTMLElement && viewEl.dataset.view) {
            setLogbookView(viewEl.dataset.view);
            return;
        }

        const locSourceEl = e.target.closest('[data-loc-source]');
        if (locSourceEl instanceof HTMLElement && locSourceEl.dataset.locSource) {
            toggleLocationSource(locSourceEl.dataset.locSource);
            return;
        }

        const siteCard = e.target.closest('[data-site-index]');
        if (siteCard instanceof HTMLElement) {
            const scope = siteCard.dataset.siteScope === 'private' ? 'private' : 'public';
            openSiteDetails(Number(siteCard.dataset.siteIndex), scope);
            return;
        }

        const findActionEl = e.target.closest('[data-find-action]');
        if (findActionEl instanceof HTMLElement) {
            const id = Number(findActionEl.dataset.id);
            const fa = findActionEl.dataset.findAction;
            if (fa === 'map') showFindOnMap(id);
            else if (fa === 'card') void openCatalogCardModal(id);
            else if (fa === 'edit') openAddModal(id);
            else if (fa === 'delete') deleteFind(id);
            else if (fa === 'lightbox') openLightbox(id);
            return;
        }

        const trackActionEl = e.target.closest('[data-track-action]');
        if (trackActionEl instanceof HTMLElement && trackActionEl.dataset.trackAction) {
            handleTrackAction(trackActionEl.dataset.trackAction, Number(trackActionEl.dataset.id));
        }
    });

    // Klávesová aktivace karet lokalit a navigace ArrowLeft / ArrowRight po ARIA tablistech
    document.addEventListener('keydown', (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && e.target instanceof Element) {
            const siteCard = e.target.closest('[data-site-index]');
            if (siteCard instanceof HTMLElement && !e.target.closest('button, a, input, select, textarea')) {
                e.preventDefault();
                const scope = siteCard.dataset.siteScope === 'private' ? 'private' : 'public';
                openSiteDetails(Number(siteCard.dataset.siteIndex), scope);
                return;
            }
        }
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        const active = document.activeElement;
        if (!(active instanceof HTMLElement) || active.getAttribute('role') !== 'tab') return;
        const tablist = active.closest('[role="tablist"]');
        if (!tablist) return;
        const tabs = Array.from(tablist.querySelectorAll('[role="tab"]')).filter((t) => t instanceof HTMLElement);
        const curIdx = tabs.indexOf(active);
        if (curIdx === -1 || tabs.length < 2) return;
        e.preventDefault();
        const nextIdx = (curIdx + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
        const nextTab = tabs[nextIdx];
        if (nextTab instanceof HTMLElement) {
            nextTab.focus();
            nextTab.click();
        }
    });

    byId('settings-haptics')?.addEventListener('change', (e) => {
        if (e.target instanceof HTMLInputElement) {
            state.appSettings.hapticsEnabled = e.target.checked;
            persistAppSettings();
            emit('appSettings:changed', { ...state.appSettings });
        }
    });

    document.querySelectorAll('input[name="ui-size"]').forEach((node) => node.addEventListener('change', (e) => {
        if (!(e.target instanceof HTMLInputElement) || !UI_SIZES.includes(e.target.value)) return;
        state.appSettings.uiSize = /** @type {UiSize} */ (e.target.value);
        applyUiSize();
        persistAppSettings();
    }));

    byId('map-search')?.addEventListener('input', (e) => {
        if (e.target instanceof HTMLInputElement) filterMap(e.target.value);
    });
    byId('filter-select')?.addEventListener('change', () => renderSitesList());
    byId('list-search-input')?.addEventListener('input', () => renderSitesList());
    byId('find-search-input')?.addEventListener('input', () => renderLogbook());
    byId('find-state-filter')?.addEventListener('change', () => renderLogbook());
    byId('find-tag-filter')?.addEventListener('change', () => renderLogbook());
    byId('find-sort-select')?.addEventListener('change', () => renderLogbook());
    byId('track-search-input')?.addEventListener('input', () => callAction('logbook:renderTracks'));
    byId('site-field-status')?.addEventListener('change', (e) => {
        if (e.target instanceof HTMLSelectElement) setSiteFieldStatus(e.target.value);
    });
    byId('track-swath-select')?.addEventListener('change', (e) => {
        if (e.target instanceof HTMLSelectElement) setSwathWidth(Number(e.target.value));
    });
    byId('find-photo')?.addEventListener('change', (e) => {
        if (e.target instanceof HTMLInputElement) void handlePhotoSelected(e.target);
    });
    byId('gpx-import-input')?.addEventListener('change', (e) => {
        if (e.target instanceof HTMLInputElement) handleGpxSelected(e.target);
    });
    byId('import-file-input')?.addEventListener('change', (e) => {
        if (e.target instanceof HTMLInputElement) importData(e.target);
    });
    byId('startup-import-input')?.addEventListener('change', (e) => {
        if (e.target instanceof HTMLInputElement) importData(e.target);
    });
}

/**
 * @returns {void}
 */
function syncTrackSwathSelect() {
    const sel = byId('track-swath-select');
    if (sel instanceof HTMLSelectElement) {
        sel.value = String(state.mapPrefs?.swathWidthM ?? 0);
    }
}

/**
 * Zkratky z ikony aplikace (podržení ikony na ploše) – viz "shortcuts" v manifestu.
 * @returns {void}
 */
function runLaunchShortcut() {
    const shortcut = new URLSearchParams(location.search).get('akce');
    if (!shortcut) return;
    history.replaceState(null, '', location.pathname);
    // Zamčená aplikace nesmí přes zkratku nic otevřít ani uložit.
    if (state.appSettings.pinEnabled) return;
    if (shortcut === 'mapa' || shortcut === 'spendlik' || shortcut === 'nalez') switchTab('map');
    if (shortcut === 'spendlik') void quickPinFind();
    if (shortcut === 'nalez') void openAddModal(null);
}

// --- START APLIKACE ---
document.addEventListener('DOMContentLoaded', async () => {
    loadAppSettings();
    applyUiSize();
    initDialogs();
    initMapModule();
    initTracker();
    initSites();
    initStats();
    initLightbox();
    initLogbook();
    initCloud();
    initCrosshair();
    initParking();
    initRowGuide();
    initFieldSheet();
    initQuickPhoto();
    initPlaces();
    initGroup();
    initIntro();
    initAutoBackup();

    on('finds:changed', updateHomeSummary);
    on('tracks:changed', updateHomeSummary);
    on('mapPrefs:changed', syncTrackSwathSelect);
    on('backup:status', () => {
        persistAppSettings();
        syncUnsavedBadge();
    });
    registerAction('home:updateSummary', updateHomeSummary);
    registerAction('nav:switchTab', switchTab);
    registerAction('app:openSettings', openSettingsModal);

    await initStorage();
    loadSites();

    const rawFinds = readJSON(STORAGE_FINDS);
    if (Array.isArray(rawFinds)) {
        const { finds: migrated, migratedCount } = await migrateLegacyPhotos(rawFinds);
        /** @type {Find[]} */
        const sanitized = [];
        /** @type {Set<number>} */
        const usedIds = new Set();
        migrated.forEach((item, ix) => {
            const { find } = sanitizeFind(item, Date.now() + ix);
            if (!find) return;
            while (usedIds.has(find.id)) find.id++;
            usedIds.add(find.id);
            if (!isIndexedDbAvailable() && isSafeImageDataUrl(item?.image)) {
                find.image = item.image;
                find.hasPhoto = true;
            }
            sanitized.push(find);
        });
        setFinds(sanitized);
        if (migratedCount > 0) {
            safeSetItem(STORAGE_FINDS, JSON.stringify(state.finds));
            toast(`Přesunuto ${migratedCount} fotek do úložiště IndexedDB.`);
        }
    } else {
        setFinds([]);
    }

    setTracks(await getAllTracks());
    state.polygons = await getAllPolygons();
    state.offlineRegions = await getAllOfflineRegions();

    applyTheme();
    syncPrivateModeButton();
    syncUnsavedBadge();
    initAppLock();
    bindEvents();
    initMap();
    renderParking();
    refreshSavedTrackLayers();
    callAction('polygons:refresh');
    renderSitesList();
    updateHomeSummary();
    void renderHomeWeatherDashboard();
    callAction('places:refresh');
    callAction('intro:start');
    await renderLogbook();

    const hasCustomSites = localStorage.getItem(STORAGE_SITES) !== null
        || localStorage.getItem(STORAGE_PRIVATE_SITES) !== null
        || state.privateSites.length > 0;
    const startupDismissed = localStorage.getItem('vltavinStartupDismissed_v1') === '1';
    const hasDraft = state.appSettings.pinEnabled ? false : await checkTrackRecoveryOnStartup();
    let startupShownOnBoot = false;
    on('modals:closed', () => {
        if (startupShownOnBoot && !byId('startup-modal')?.classList.contains('open')) {
            startupShownOnBoot = false;
            safeSetItem('vltavinStartupDismissed_v1', '1');
        }
    });
    if (!state.appSettings.pinEnabled && !hasDraft && !startupDismissed && !state.finds.length && !state.tracks.length && !hasCustomSites) {
        startupShownOnBoot = true;
        openModal(byId('startup-modal'));
    }

    registerServiceWorker();
    startAutoBackup();
    runLaunchShortcut();
    void callAction('group:start');
});

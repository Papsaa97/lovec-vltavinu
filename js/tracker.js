// @ts-check
// GPS sledování polohy, autosave/obnova výprav, pás pokrytí, rychlý špendlík a Wake Lock (Tier 3)

import { checkProtectedAreas } from './aopk.js';
import { closeModals, openModal, showAlert, showConfirm } from './dialogs.js';
import { findNearestSite, fmtDist, fmtDuration, haversineDistance } from './geo.js';
import { vibrate } from './haptics.js';
import { isMapCenteredOnUser, syncCrosshair } from './crosshair.js';
import { esc } from './io.js';
import { findPolygonAt, getPolygonCoveragePct } from './polygons.js';
import {
    clearTrackDraft,
    getAllTracks,
    getTrackDraft,
    saveTrackDraft,
    saveTrackRecord
} from './storage.js';
import {
    byId,
    callAction,
    emit,
    isMapPageActive,
    markUnsavedChange,
    on,
    registerAction,
    state,
    toast,
    toastWithAction
} from './state.js';

let trackerInitialized = false;
let aopkCheckSeq = 0;
/** @type {string | null} */
let lastProtectedKey = null;

/** @type {L.LayerGroup | null} */
let swathLayerGroup = null;
/** @type {L.SVG | null} */
let swathRenderer = null;
/** @type {TrackDraft | null} */
let pendingRecoveryDraft = null;

/**
 * @param {AopkHit[]} hits
 * @param {{ clearOnEmpty?: boolean }} [opts]
 * @returns {void}
 */
function applyLiveAopkHits(hits, { clearOnEmpty = true } = {}) {
    if (!state.activeTrack || state.activeTrack.paused) return;
    const banner = byId('aopk-track-warning');
    if (!hits.length) {
        if (!clearOnEmpty) return;
        lastProtectedKey = null;
        if (banner) {
            banner.classList.add('hidden');
            banner.textContent = '';
        }
        return;
    }

    const top = hits[0];
    const nextKey = `${top.kat}|${top.nazev}`;
    const msg = `AOPK varování: jste v chráněném území ${top.kat} ${top.nazev}!`;

    if (banner) {
        banner.textContent = msg;
        banner.classList.remove('hidden');
    }

    if (nextKey !== lastProtectedKey) {
        lastProtectedKey = nextKey;
        vibrate([60, 40, 60], state.appSettings.hapticsEnabled !== false);
        toast(`Pozor: vstup do chráněného území ${top.kat} ${top.nazev} (AOPK)!`, 4200);
    }
}

/**
 * @param {number} lat
 * @param {number} lng
 * @returns {Promise<void>}
 */
async function checkLiveAopkPosition(lat, lng) {
    const track = state.activeTrack;
    if (!track || track.paused) return;
    const seq = ++aopkCheckSeq;
    const hits = await checkProtectedAreas(lat, lng, {
        onOfflineHits: (offlineHits) => {
            if (seq !== aopkCheckSeq || !state.activeTrack || state.activeTrack.paused) return;
            if (offlineHits.length) {
                applyLiveAopkHits(offlineHits, { clearOnEmpty: false });
            }
        }
    });
    if (seq !== aopkCheckSeq || !state.activeTrack || state.activeTrack.paused) return;
    applyLiveAopkHits(hits, { clearOnEmpty: true });
}

/**
 * @returns {void}
 */
function clearAopkTrackWarning() {
    aopkCheckSeq++;
    lastProtectedKey = null;
    const banner = byId('aopk-track-warning');
    if (banner) {
        banner.classList.add('hidden');
        banner.textContent = '';
    }
}

/**
 * @returns {Promise<void>}
 */
export async function requestWakeLock() {
    if (!('wakeLock' in navigator)) return;
    try {
        if (state.wakeLockSentinel) return;
        const sentinel = await navigator.wakeLock.request('screen');
        state.wakeLockSentinel = sentinel;
        byId('wakelock-badge')?.classList.remove('hidden');
        sentinel.addEventListener?.('release', () => {
            state.wakeLockSentinel = null;
            byId('wakelock-badge')?.classList.add('hidden');
        });
    } catch {
        state.wakeLockSentinel = null;
        byId('wakelock-badge')?.classList.add('hidden');
    }
}

/**
 * @returns {Promise<void>}
 */
export async function releaseWakeLock() {
    if (!state.wakeLockSentinel) {
        byId('wakelock-badge')?.classList.add('hidden');
        return;
    }
    try {
        await state.wakeLockSentinel.release();
    } catch {
        // Ignorovat
    }
    state.wakeLockSentinel = null;
    byId('wakelock-badge')?.classList.add('hidden');
}

/**
 * @returns {void}
 */
export function updateGpsUiState() {
    const active = state.gpsDesiredActive && state.gpsWatchId !== null;
    byId('btn-locate')?.classList.toggle('gps-active', active);
    byId('btn-stop-gps')?.classList.toggle('hidden', !active);
}

/**
 * @param {boolean} [center]
 * @returns {void}
 */
export function startGpsWatch(center = true) {
    const map = state.map;
    if (!map) return;
    if (!navigator.geolocation) {
        toast('Váš prohlížeč nepodporuje geolokaci.');
        return;
    }
    if (state.userMarker && center) {
        map.setView(state.userMarker.getLatLng(), Math.max(map.getZoom(), 16));
    } else if (center) {
        state.centerOnNextFix = true;
    }
    if (state.gpsWatchId !== null) {
        updateGpsUiState();
        return;
    }
    if (!state.userMarker && center) toast('Zjišťuji polohu…', 1800);
    state.gpsWatchId = navigator.geolocation.watchPosition(onGpsPosition, onGpsError, {
        enableHighAccuracy: true,
        timeout: 15000,
        maximumAge: 4000
    });
    updateGpsUiState();
}

/**
 * @param {boolean} [center]
 * @param {boolean} [manual]
 * @returns {void}
 */
export function locateUser(center = true, manual = true) {
    if (manual) state.gpsUserStopped = false;
    state.gpsDesiredActive = true;
    state.gpsPausedByVisibility = false;
    if (manual) callAction('map:requestCompassIfPrompt');
    startGpsWatch(center);
}

/**
 * @param {boolean} [silent]
 * @returns {void}
 */
export function stopGpsWatch(silent = false) {
    if (state.activeTrack && !state.activeTrack.paused && !silent) {
        toast('Nejprve pozastavte nebo uložte běžící výpravu.');
        return;
    }
    state.gpsDesiredActive = false;
    state.gpsPausedByVisibility = false;
    if (!silent) state.gpsUserStopped = true;
    if (state.gpsWatchId !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(state.gpsWatchId);
        state.gpsWatchId = null;
    }
    clearUserPosition();
    updateGpsUiState();
    if (!silent) toast('Sledování GPS vypnuto.');
}

/**
 * Po vypnutí GPS nesmí na mapě zůstat stará poloha: radar i nový nález by se počítaly z místa,
 * kde už nejsem, a zaměřovací kříž by zůstal schovaný.
 * @returns {void}
 */
function clearUserPosition() {
    state.userMarker?.remove();
    state.accuracyCircle?.remove();
    state.userMarker = null;
    state.accuracyCircle = null;
    state.userAccuracy = null;
    state.centerOnNextFix = false;
    syncCrosshair();
    emit('gps:updated');
}

/**
 * @returns {number}
 */
export function getActiveTrackElapsedSec() {
    const track = state.activeTrack;
    if (!track) return 0;
    const liveMs = track.paused ? 0 : Math.max(0, Date.now() - track.lastResumeMs);
    return Math.max(0, Math.floor((track.elapsedBeforePauseMs + liveMs) / 1000));
}

let liveFieldNote = '';
let liveFieldAt = 0;

/**
 * Průběžně dopočítává, kolik z pole, na kterém stojím, už je prošlé.
 * @param {number} lat
 * @param {number} lng
 * @returns {void}
 */
function updateLiveFieldCoverage(lat, lng) {
    if (Date.now() - liveFieldAt < 5000) return;
    liveFieldAt = Date.now();
    const poly = findPolygonAt(lat, lng);
    liveFieldNote = poly ? ` · pole ${getPolygonCoveragePct(poly)} %` : '';
}

/**
 * @returns {void}
 */
export function updateTrackHud() {
    const hud = byId('track-hud');
    const btnTrack = byId('btn-track');
    const track = state.activeTrack;
    if (!hud || !btnTrack) return;

    if (!track) {
        hud.classList.add('hidden');
        btnTrack.classList.remove('track-recording');
        return;
    }
    hud.classList.remove('hidden');
    btnTrack.classList.add('track-recording');

    const timeEl = byId('track-hud-time');
    const distEl = byId('track-hud-dist');
    const statusEl = byId('track-hud-status');
    const dotEl = byId('track-dot');
    const pauseUse = byId('track-pause-icon')?.querySelector('use');
    const swathSel = byId('track-swath-select');
    if (swathSel instanceof HTMLSelectElement) {
        swathSel.value = String(state.mapPrefs?.swathWidthM ?? 0);
    }

    if (timeEl) timeEl.innerText = fmtDuration(getActiveTrackElapsedSec());
    if (distEl) distEl.innerText = fmtDist(track.distanceM, true);
    if (statusEl) {
        statusEl.innerText = track.paused
            ? 'Pozastaveno'
            : `Záznam (${track.points.length} b.)${liveFieldNote}`;
    }
    dotEl?.classList.toggle('paused', track.paused);
    pauseUse?.setAttribute('href', `icons/sprite.svg#${track.paused ? 'play' : 'pause'}`);
}

/**
 * Vypočítá tloušťku pásu pokrytí v pixelech podle reálné šířky v metrech a zoomu mapy.
 * @param {number} widthM
 * @param {number} latDeg
 * @param {number} zoom
 * @returns {number}
 */
export function computeSwathWeightPx(widthM, latDeg, zoom) {
    if (!Number.isFinite(widthM) || widthM <= 0) return 0;
    const metersPerPx = (156543.03392 * Math.cos((latDeg * Math.PI) / 180)) / Math.pow(2, zoom);
    if (!Number.isFinite(metersPerPx) || metersPerPx <= 0) return 4;
    return Math.max(2, Math.min(180, widthM / metersPerPx));
}

/**
 * Překreslí poloprůhledné pásy pokrytí („pruhy po poli“) do dedikované vrstvy swathPane.
 * @returns {void}
 */
export function refreshSwathLayers() {
    const map = state.map;
    if (!map) return;

    const swathPane = map.getPane('swathPane') || map.createPane('swathPane');
    swathPane.style.zIndex = '390';
    swathPane.style.opacity = '0.32';

    if (!swathLayerGroup) {
        swathLayerGroup = L.layerGroup().addTo(map);
    }
    if (!swathRenderer) {
        swathRenderer = L.svg({ pane: 'swathPane', padding: 1.0 });
    }
    swathLayerGroup.clearLayers();

    const widthM = state.mapPrefs?.swathWidthM ?? 0;
    if (!widthM || state.appSettings.privateMode) return;

    const zoom = map.getZoom();
    const tracksVisible = state.mapPrefs?.overlays?.tracks?.enabled !== false;

    /**
     * @param {TrackTuplePoint[]} pts
     * @param {string} color
     */
    const drawSwath = (pts, color) => {
        if (!Array.isArray(pts) || pts.length < 2) return;
        const mid = pts[Math.floor(pts.length / 2)];
        const weight = computeSwathWeightPx(widthM, mid[0], zoom);
        /** @type {[number, number][]} */
        const latLngs = pts.map((p) => [p[0], p[1]]);
        L.polyline(latLngs, {
            pane: 'swathPane',
            renderer: swathRenderer || undefined,
            color,
            weight,
            opacity: 1,
            lineCap: 'round',
            lineJoin: 'round',
            interactive: false
        }).addTo(/** @type {L.LayerGroup} */ (swathLayerGroup));
    };

    if (tracksVisible) {
        for (const t of state.tracks) {
            if (t.visibleOnMap === false) continue;
            drawSwath(t.points, '#14b8a6');
        }
    }
    if (state.activeTrack && state.activeTrack.points.length >= 2) {
        drawSwath(state.activeTrack.points, '#f59e0b');
    }
}

/**
 * Vykreslí čáru aktivní trasy na mapě (podle aktuálního motivu i slunce).
 * @returns {void}
 */
export function renderActiveTrackPolyline() {
    const map = state.map;
    const track = state.activeTrack;
    if (!map || !track || !track.points.length) return;
    /** @type {[number, number][]} */
    const latLngs = track.points.map((p) => [p[0], p[1]]);
    const strokeWeight = state.currentTheme === 'sunlight' ? 6 : 4;
    if (!state.activeTrackPolyline) {
        state.activeTrackPolyline = L.polyline(latLngs, {
            color: '#f59e0b',
            weight: strokeWeight,
            opacity: 0.94
        }).addTo(map);
    } else {
        state.activeTrackPolyline.setLatLngs(latLngs);
        state.activeTrackPolyline.setStyle({ weight: strokeWeight });
    }
    refreshSwathLayers();
}

/**
 * @returns {void}
 */
function persistActiveDraft() {
    if (!state.activeTrack || !state.activeTrack.points.length) return;
    void saveTrackDraft(state.activeTrack);
}

/**
 * @param {number} lat
 * @param {number} lng
 * @param {number} [accuracy]
 * @returns {void}
 */
export function recordPointToActiveTrack(lat, lng, accuracy = 10) {
    const track = state.activeTrack;
    if (!track || track.paused) return;
    const pts = track.points;
    if (pts.length > 0 && Number.isFinite(accuracy) && accuracy > 80) return;

    const cleanLat = Number(Number(lat).toFixed(6));
    const cleanLng = Number(Number(lng).toFixed(6));
    if (pts.length > 0) {
        const prev = pts[pts.length - 1];
        const stepM = haversineDistance(prev[0], prev[1], cleanLat, cleanLng);
        if (stepM < 2.5) return;
        track.distanceM += stepM;
    }
    pts.push([cleanLat, cleanLng, Date.now()]);

    updateLiveFieldCoverage(cleanLat, cleanLng);
    renderActiveTrackPolyline();
    updateTrackHud();
    persistActiveDraft();
}

/**
 * @returns {Promise<void>}
 */
export async function startTrackRecording() {
    callAction('map:init');
    if (state.activeTrack) {
        callAction('nav:switchTab', 'map');
        return;
    }
    state.activeTrack = {
        id: Date.now(),
        startedAt: Date.now(),
        elapsedBeforePauseMs: 0,
        lastResumeMs: Date.now(),
        paused: false,
        points: [],
        distanceM: 0
    };
    locateUser(true, true);
    if (state.userMarker) {
        const ll = state.userMarker.getLatLng();
        recordPointToActiveTrack(ll.lat, ll.lng, state.userAccuracy || 10);
        void checkLiveAopkPosition(ll.lat, ll.lng);
    }
    await requestWakeLock();
    if (state.activeTrackTimer !== null) window.clearInterval(state.activeTrackTimer);
    state.activeTrackTimer = window.setInterval(updateTrackHud, 1000);
    updateTrackHud();
    vibrate(25, state.appSettings.hapticsEnabled !== false);
    if (callAction('parking:get')) {
        toast('Stopař výpravy spuštěn – zaznamenávám trasu na poli.');
    } else {
        toastWithAction(
            'Stopař výpravy spuštěn – zaznamenávám trasu na poli.',
            'Tady parkuju',
            () => callAction('parking-here'),
            5000
        );
    }
}

/**
 * @returns {Promise<void>}
 */
export async function pauseResumeTrack() {
    const track = state.activeTrack;
    if (!track) return;
    if (track.paused) {
        track.paused = false;
        track.lastResumeMs = Date.now();
        locateUser(false, false);
        await requestWakeLock();
        toast('Záznam výpravy pokračuje.', 1400);
    } else {
        track.elapsedBeforePauseMs += Math.max(0, Date.now() - track.lastResumeMs);
        track.paused = true;
        await releaseWakeLock();
        toast('Záznam výpravy pozastaven.', 1400);
    }
    updateTrackHud();
    await saveTrackDraft(track);
}

/**
 * @returns {void}
 */
export function cleanupActiveTrack() {
    if (state.activeTrackTimer !== null) {
        window.clearInterval(state.activeTrackTimer);
        state.activeTrackTimer = null;
    }
    if (state.activeTrackPolyline && state.map) {
        state.map.removeLayer(state.activeTrackPolyline);
    }
    state.activeTrackPolyline = null;
    state.activeTrack = null;
    liveFieldNote = '';
    liveFieldAt = 0;
    emit('track:ended');
    clearAopkTrackWarning();
    releaseWakeLock();
    refreshSwathLayers();
    updateTrackHud();
}

/**
 * @param {ActiveTrackState} track
 * @param {number} durationSec
 * @returns {Track}
 */
function buildTrackRecordFromState(track, durationSec) {
    const pts = track.points.slice();
    if (pts.length === 1) {
        pts.push([pts[0][0], pts[0][1], Date.now()]);
    }
    const midPt = pts[Math.floor(pts.length / 2)];
    const nearest = findNearestSite(midPt[0], midPt[1], state.sites, 20000);
    const nearestName = nearest ? nearest.site.name : '';
    const dateStr = new Date(track.startedAt).toLocaleDateString('cs-CZ');
    const linkedFinds = state.finds.filter((f) => f.trackId === track.id || (f.trackId == null && f.id >= track.startedAt)).length;

    return {
        id: track.id,
        name: nearestName ? `Výprava – ${nearestName}` : `Výprava ${dateStr}`,
        date: dateStr,
        startedAt: track.startedAt,
        endedAt: Date.now(),
        durationSec,
        distanceM: Math.round(track.distanceM),
        nearestSite: nearestName,
        findsCount: linkedFinds,
        visibleOnMap: true,
        source: 'gps',
        swathWidthM: track.swathWidthM || (state.mapPrefs?.swathWidthM ?? 0),
        points: pts
    };
}

/**
 * @returns {Promise<void>}
 */
export async function finishTrackRecording() {
    const track = state.activeTrack;
    if (!track) return;
    const pts = track.points.slice();

    if (pts.length === 0 && state.userMarker) {
        const ll = state.userMarker.getLatLng();
        pts.push([Number(ll.lat.toFixed(6)), Number(ll.lng.toFixed(6)), Date.now()]);
        track.points = pts;
    }

    if (pts.length === 0) {
        const ok = await showConfirm({
            title: 'Zrušit výpravu?',
            message: 'Zatím nebyl zaznamenán žádný GPS bod. Opravdu chcete záznam výpravy zrušit?',
            confirmLabel: 'Zrušit výpravu',
            danger: true
        });
        if (!ok) return;
        await clearTrackDraft();
        cleanupActiveTrack();
        toast('Výprava zrušena.');
        return;
    }

    const durationSec = getActiveTrackElapsedSec();
    const record = buildTrackRecordFromState(track, durationSec);
    try {
        window.sessionStorage.setItem('vltavinFinishedTrackId', String(track.id));
    } catch {
        // Ignorovat
    }

    cleanupActiveTrack();
    await Promise.all([
        saveTrackRecord(record),
        clearTrackDraft()
    ]);
    state.tracks = await getAllTracks();
    refreshSavedTrackLayers();
    emit('tracks:changed');
    markUnsavedChange();
    vibrate([25, 30, 40], state.appSettings.hapticsEnabled !== false);
    toast(`Výprava uložena (${fmtDist(record.distanceM)}, ${fmtDuration(durationSec)}).`);
}

/**
 * Kontrola nedokončené rozjeté výpravy z IDB drafts při startu aplikace.
 * @returns {Promise<boolean>}
 */
export async function checkTrackRecoveryOnStartup() {
    const draft = await getTrackDraft();
    if (!draft || !draft.points.length) return false;
    let lastFinished = '';
    try {
        lastFinished = window.sessionStorage.getItem('vltavinFinishedTrackId') || '';
    } catch {
        lastFinished = '';
    }
    if (String(draft.id) === lastFinished || state.tracks.some((t) => t.id === draft.id)) {
        await clearTrackDraft();
        return false;
    }
    pendingRecoveryDraft = draft;
    const summaryEl = byId('track-recovery-summary');
    if (summaryEl) {
        summaryEl.textContent = `Rozjetá výprava z ${new Date(draft.startedAt).toLocaleString('cs-CZ')} • ${draft.points.length} b. • ${fmtDist(draft.distanceM, true)}`;
    }
    openModal(byId('track-recovery-modal'));
    return true;
}

/**
 * @returns {Promise<void>}
 */
export async function recoverDraftContinue() {
    const draft = pendingRecoveryDraft || await getTrackDraft();
    pendingRecoveryDraft = null;
    closeModals();
    if (!draft) return;

    callAction('nav:switchTab', 'map');
    callAction('map:init');

    const extraElapsed = draft.paused
        ? 0
        : Math.max(0, (draft.updatedAt || draft.lastResumeMs) - draft.lastResumeMs);
    state.activeTrack = {
        id: draft.id,
        startedAt: draft.startedAt,
        elapsedBeforePauseMs: draft.elapsedBeforePauseMs + extraElapsed,
        lastResumeMs: Date.now(),
        paused: false,
        points: draft.points.slice(),
        distanceM: draft.distanceM,
        ...(draft.swathWidthM ? { swathWidthM: draft.swathWidthM } : {})
    };

    renderActiveTrackPolyline();
    locateUser(true, true);
    await requestWakeLock();
    if (state.activeTrackTimer !== null) window.clearInterval(state.activeTrackTimer);
    state.activeTrackTimer = window.setInterval(updateTrackHud, 1000);
    updateTrackHud();
    toast(`Výprava obnovena (${draft.points.length} b.).`);
    callAction('rows:resume');
}

/**
 * @returns {Promise<void>}
 */
export async function recoverDraftSave() {
    const draft = pendingRecoveryDraft || await getTrackDraft();
    pendingRecoveryDraft = null;
    closeModals();
    if (!draft || !draft.points.length) {
        await clearTrackDraft();
        return;
    }

    const extraElapsed = draft.paused
        ? 0
        : Math.max(0, (draft.updatedAt || draft.lastResumeMs) - draft.lastResumeMs);
    const durationSec = Math.max(1, Math.floor((draft.elapsedBeforePauseMs + extraElapsed) / 1000));
    const record = buildTrackRecordFromState(draft, durationSec);

    await saveTrackRecord(record);
    await clearTrackDraft();
    state.tracks = await getAllTracks();
    refreshSavedTrackLayers();
    emit('tracks:changed');
    markUnsavedChange();
    toast(`Obnovená výprava uložena (${fmtDist(record.distanceM)}).`);
}

/**
 * @returns {Promise<void>}
 */
export async function recoverDraftDiscard() {
    pendingRecoveryDraft = null;
    await clearTrackDraft();
    closeModals();
    toast('Rozjetý záznam výpravy byl zahozen.');
}

/**
 * Poloha v tuhle chvíli: ze zapnuté GPS hned, jinak jednorázový dotaz.
 * @returns {Promise<QuickPosition | null>}
 */
export async function getPositionNow() {
    if (state.userMarker) {
        const ll = state.userMarker.getLatLng();
        return { lat: ll.lat, lng: ll.lng, acc: state.userAccuracy };
    }
    if (!navigator.geolocation) return null;
    return new Promise((resolve) => {
        navigator.geolocation.getCurrentPosition(
            (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }),
            () => resolve(null),
            { enableHighAccuracy: true, timeout: 6000, maximumAge: 10000 }
        );
    });
}

/**
 * Nález uložený jen s místem a časem, detaily se doplní později.
 * @param {QuickPosition} pos
 * @param {string} name
 * @returns {Find}
 */
export function buildQuickFind(pos, name) {
    const now = new Date();
    let newId = now.getTime();
    while (state.finds.some((f) => f.id === newId)) newId++;
    const nearest = findNearestSite(pos.lat, pos.lng, state.sites, 15000);
    return {
        id: newId,
        date: now.toLocaleDateString('cs-CZ'),
        lat: Number(pos.lat.toFixed(6)),
        lng: Number(pos.lng.toFixed(6)),
        accuracy: pos.acc !== null && Number.isFinite(pos.acc) ? Math.round(pos.acc) : null,
        customName: name,
        weight: '',
        state: 'Celotvar',
        color: 'Lahvově zelená',
        shape: '',
        note: '',
        nearestSite: nearest ? nearest.site.name : '',
        hasPhoto: false,
        trackId: state.activeTrack?.id ?? null,
        needsDetails: true,
        updatedAt: now.getTime()
    };
}

/**
 * Rychlé uložení nálezu jedním klepnutím (GPS + čas, needsDetails: true).
 * @returns {Promise<void>}
 */
export async function quickPinFind() {
    if (!state.map) callAction('map:init');
    const pos = await getPositionNow();
    if (!pos) {
        await showAlert({
            title: 'GPS nedostupná',
            message: 'Pro rychlý špendlík nejprve zapněte sledování polohy (Moje poloha) nebo počkejte na signál GPS.'
        });
        return;
    }
    const quickFind = buildQuickFind(pos, 'Rychlý špendlík');
    const ok = await callAction('logbook:quickSaveFind', quickFind);
    if (!ok) return;

    vibrate(30, state.appSettings.hapticsEnabled !== false);
    toastWithAction(
        'Rychlý špendlík uložen.',
        '+ Foto / Upravit',
        () => callAction('logbook:openAddModal', quickFind.id),
        5500
    );
}

/**
 * @returns {void}
 */
export function handleTrackButtonClick() {
    if (!state.activeTrack) {
        void startTrackRecording();
    } else {
        void pauseResumeTrack();
    }
}

/**
 * @returns {void}
 */
export function refreshSavedTrackLayers() {
    const map = state.map;
    if (!map) return;
    state.savedTrackPolylines.forEach((l) => map.removeLayer(l));
    state.savedTrackPolylines = [];

    const tracksVisible = !state.appSettings.privateMode && (state.mapPrefs?.overlays?.tracks?.enabled !== false);
    if (!tracksVisible) {
        refreshSwathLayers();
        return;
    }

    const strokeWeight = state.currentTheme === 'sunlight' ? 6 : 3;
    const dash = state.currentTheme === 'sunlight' ? undefined : '6, 6';

    for (const t of state.tracks) {
        if (t.visibleOnMap === false || !Array.isArray(t.points) || t.points.length < 2) continue;
        /** @type {[number, number][]} */
        const latLngs = t.points.map((p) => [p[0], p[1]]);
        const line = L.polyline(latLngs, {
            color: state.currentTheme === 'sunlight' ? '#047857' : '#14b8a6',
            weight: strokeWeight,
            opacity: state.currentTheme === 'sunlight' ? 0.95 : 0.78,
            dashArray: dash
        }).addTo(map);
        line.bindPopup(`<b>${esc(t.name)}</b><br>${esc(t.date)} • ${fmtDist(t.distanceM)}`);
        state.savedTrackPolylines.push(line);
    }

    refreshSwathLayers();
}

/**
 * @param {GeolocationPosition} position
 * @returns {void}
 */
function onGpsPosition(position) {
    const map = state.map;
    if (!map) return;
    /** @type {[number, number]} */
    const ll = [position.coords.latitude, position.coords.longitude];
    const acc = position.coords.accuracy;
    // Dokud mapou nikdo nepohnul, jede s vámi; po posunutí prstem zůstane, kde je.
    const follow = isMapPageActive() && isMapCenteredOnUser();
    state.userAccuracy = acc;

    if (!state.userMarker) {
        state.userMarker = L.circleMarker(ll, {
            radius: 8,
            fillColor: '#0284c7',
            color: '#ffffff',
            weight: 3,
            fillOpacity: 1
        }).addTo(map);
    } else {
        state.userMarker.setLatLng(ll);
    }

    if (!state.accuracyCircle) {
        state.accuracyCircle = L.circle(ll, {
            radius: acc,
            color: '#0284c7',
            weight: 1,
            fillOpacity: 0.09,
            interactive: false
        }).addTo(map);
    } else {
        state.accuracyCircle.setLatLng(ll).setRadius(acc);
    }

    if (state.centerOnNextFix) {
        map.setView(ll, Math.max(map.getZoom(), 16));
        state.centerOnNextFix = false;
    } else if (follow) {
        map.panTo(ll, { animate: false });
    }

    recordPointToActiveTrack(ll[0], ll[1], acc);
    if (state.activeTrack && !state.activeTrack.paused) {
        void checkLiveAopkPosition(ll[0], ll[1]);
    }

    emit('gps:updated');
}

/**
 * @param {GeolocationPositionError} error
 * @returns {void}
 */
function onGpsError(error) {
    if (error.code === error.PERMISSION_DENIED) {
        if (state.activeTrack && !state.activeTrack.paused) void pauseResumeTrack();
        stopGpsWatch(true);
        toast('Přístup k poloze byl zamítnut. Povolte ho v nastavení prohlížeče.');
    } else if (!state.userMarker) {
        toast('GPS signál zatím není k dispozici.');
    }
    emit('gps:updated');
}

/**
 * @returns {void}
 */
export function initTracker() {
    if (trackerInitialized) return;
    trackerInitialized = true;

    registerAction('tracker:locateUser', locateUser);
    registerAction('tracker:checkRecovery', checkTrackRecoveryOnStartup);
    registerAction('tracker:quickPin', quickPinFind);
    registerAction('tracker:start', startTrackRecording);
    registerAction('tracker:pauseResume', pauseResumeTrack);
    on('tracks:changed', refreshSavedTrackLayers);
    on('mapPrefs:changed', refreshSavedTrackLayers);
    on('appSettings:changed', refreshSavedTrackLayers);
    on('map:zoomend', refreshSwathLayers);
    on('theme:changed', () => {
        refreshSavedTrackLayers();
        renderActiveTrackPolyline();
    });

    document.addEventListener('visibilitychange', () => {
        if (document.hidden && state.activeTrack) {
            persistActiveDraft();
        }
        if (!navigator.geolocation) return;
        const isRecordingTrack = Boolean(state.activeTrack && !state.activeTrack.paused);
        if (document.hidden && state.gpsDesiredActive && state.gpsWatchId !== null && !isRecordingTrack) {
            navigator.geolocation.clearWatch(state.gpsWatchId);
            state.gpsWatchId = null;
            state.gpsPausedByVisibility = true;
            updateGpsUiState();
        } else if (!document.hidden) {
            if (state.gpsDesiredActive && state.gpsPausedByVisibility) {
                state.gpsPausedByVisibility = false;
                startGpsWatch(false);
            }
            if (isRecordingTrack) {
                void requestWakeLock();
            }
        }
    });
}

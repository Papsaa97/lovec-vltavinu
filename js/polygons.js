// @ts-check
// Kreslení, úprava vrcholů tažením a správa vlastních polygonů hledaných polí (Položka 24)

import { closeModals, openModal, showAlert, showConfirm } from './dialogs.js';
import { computeFieldCoverage, pointInRing } from './geo.js';
import { computePolygonAreaM2, esc } from './io.js';
import {
    byId,
    callAction,
    emit,
    inputEl,
    markUnsavedChange,
    on,
    registerAction,
    selectEl,
    state,
    toast,
    toastWithAction
} from './state.js';
import { deletePolygonRecord, getAllPolygons, savePolygonRecord } from './storage.js';

let polygonsInitialized = false;
let drawingActive = false;
/** @type {number | null} */
let editingPolygonId = null;
/** @type {number | null} */
let selectedPolygonId = null;
/** @type {Array<[number, number]>} */
let drawVertices = [];
/** @type {L.LayerGroup | null} */
let drawPreviewGroup = null;
/** @type {L.LayerGroup | null} */
let savedPolygonsGroup = null;

/**
 * Formátuje plochu polygonu v m² nebo ha.
 * @param {number} areaM2
 * @returns {string}
 */
export function formatPolygonArea(areaM2) {
    if (!Number.isFinite(areaM2) || areaM2 <= 0) return '0 m²';
    if (areaM2 >= 10000) {
        return `${(areaM2 / 10000).toFixed(2).replace('.', ',')} ha`;
    }
    return `${Math.round(areaM2).toLocaleString('cs-CZ')} m²`;
}

/** Šířka pásu, když ji u výpravy nikdo nenastavil. */
const DEFAULT_SWATH_M = 3;

/** @type {Map<number, { key: string, value: number }>} */
const coverageCache = new Map();

/**
 * Otisk všeho, na čem výsledek závisí.
 * @param {FieldPolygon} poly
 * @returns {string}
 */
function coverageKey(poly) {
    const live = state.activeTrack;
    return [
        poly.updatedAt,
        state.mapPrefs.swathWidthM,
        state.tracks.map((t) => t.id).join(','),
        callAction('group:version') || '',
        live ? `${live.id}:${live.points.length}:${live.swathWidthM || ''}` : ''
    ].join('|');
}

/**
 * Kolik procent pole už mám prošlé (ze všech uložených výprav i té, která právě běží).
 * @param {FieldPolygon} poly
 * @returns {number} 0–100
 */
export function getPolygonCoveragePct(poly) {
    const key = coverageKey(poly);
    const cached = coverageCache.get(poly.id);
    if (cached?.key === key) return cached.value;

    const live = state.activeTrack && state.activeTrack.points.length > 1 ? state.activeTrack : null;
    const fallback = state.mapPrefs.swathWidthM || DEFAULT_SWATH_M;
    const walks = state.tracks.map((t) => ({ points: t.points, widthM: t.swathWidthM || fallback }));
    if (live) walks.push({ points: live.points, widthM: live.swathWidthM || fallback });
    walks.push(...(callAction('group:walks') || []));
    const value = Math.round(computeFieldCoverage(poly.points, walks) * 100);
    coverageCache.set(poly.id, { key, value });
    return value;
}

let coverageJob = 0;

/**
 * Dopočítá prohledanost pro seznam polí po jednom a mezi nimi pustí prohlížeč ke slovu.
 * Nové volání předchozí rozpracovaný výpočet zruší.
 * @param {FieldPolygon[]} polys
 * @param {(poly: FieldPolygon, pct: number) => boolean} onResult false = dál nepočítat
 * @returns {void}
 */
export function computeCoverageInBackground(polys, onResult) {
    const job = ++coverageJob;
    const queue = polys.slice();
    const step = () => {
        if (job !== coverageJob) return;
        const poly = queue.shift();
        if (!poly || !onResult(poly, getPolygonCoveragePct(poly))) return;
        window.setTimeout(step, 0);
    };
    window.setTimeout(step, 0);
}

/**
 * @param {number} lat
 * @param {number} lng
 * @returns {FieldPolygon | null}
 */
export function findPolygonAt(lat, lng) {
    return state.polygons.find((p) => pointInRing(lat, lng, p.points)) || null;
}

/**
 * @returns {boolean}
 */
export function isPolygonDrawingActive() {
    return drawingActive;
}

/**
 * Překreslí uložené polygony na mapě v dedikovaném polygonPane.
 * @returns {void}
 */
export function refreshPolygonsOnMap() {
    const map = state.map;
    if (!map) return;

    if (!map.getPane('polygonPane')) {
        const pane = map.createPane('polygonPane');
        pane.style.zIndex = '410';
    }
    if (!savedPolygonsGroup) {
        savedPolygonsGroup = L.layerGroup().addTo(map);
    }
    savedPolygonsGroup.clearLayers();

    if (state.appSettings.privateMode) return;
    if (state.mapPrefs?.overlays?.polygons?.enabled === false) return;

    for (const poly of state.polygons) {
        if (editingPolygonId === poly.id) continue;
        if (poly.visibleOnMap === false || !Array.isArray(poly.points) || poly.points.length < 3) continue;
        const isSelected = selectedPolygonId === poly.id;
        const layer = L.polygon(poly.points, {
            pane: 'polygonPane',
            color: isSelected ? '#f59e0b' : '#059669',
            weight: isSelected ? 4 : (state.currentTheme === 'sunlight' ? 3.5 : 2.5),
            fillColor: isSelected ? '#fbbf24' : '#10b981',
            fillOpacity: isSelected ? 0.3 : 0.22
        }).addTo(savedPolygonsGroup);

        layer.on('click', (ev) => {
            if (drawingActive) return;
            L.DomEvent.stopPropagation(ev);
            startEditingPolygon(poly.id);
        });
    }
}

/**
 * @returns {void}
 */
function updatePolygonDrawHud() {
    const hud = byId('polygon-draw-hud');
    const drawBtn = byId('btn-polygon-draw');
    const active = drawingActive || editingPolygonId !== null || selectedPolygonId !== null;
    emit('polygons:drawing');
    if (hud) hud.classList.toggle('hidden', !active);
    if (drawBtn) drawBtn.classList.toggle('polygon-drawing', drawingActive || editingPolygonId !== null);
    if (!active) return;

    const infoEl = byId('polygon-draw-info');
    const finishBtn = byId('btn-polygon-finish');
    const undoBtn = byId('btn-polygon-undo-vertex');
    const delBtn = byId('btn-polygon-delete');
    const cancelBtn = byId('btn-polygon-cancel');
    byId('btn-polygon-detail')?.classList.toggle('hidden', drawingActive || selectedPolygonId === null);

    const activePoly = selectedPolygonId !== null
        ? state.polygons.find((p) => p.id === selectedPolygonId) || null
        : null;
    const pts = (drawingActive || editingPolygonId !== null) ? drawVertices : (activePoly?.points || []);
    const areaM2 = computePolygonAreaM2(pts);

    if (infoEl) {
        const prefix = activePoly && editingPolygonId === null ? `${activePoly.name} · ` : '';
        const walked = activePoly && !drawingActive ? ` · prohledáno ${getPolygonCoveragePct(activePoly)} %` : '';
        infoEl.textContent = `${prefix}${pts.length} bodů · ${formatPolygonArea(areaM2)}${walked}`;
    }
    if (finishBtn instanceof HTMLButtonElement) {
        const showSave = drawingActive || editingPolygonId !== null;
        finishBtn.classList.toggle('hidden', !showSave);
        finishBtn.disabled = pts.length < 3;
        finishBtn.textContent = editingPolygonId !== null ? 'Uložit změny' : 'Dokončit';
    }
    if (undoBtn instanceof HTMLButtonElement) {
        undoBtn.classList.toggle('hidden', !drawingActive);
        undoBtn.disabled = drawVertices.length === 0;
    }
    if (delBtn instanceof HTMLButtonElement) {
        const showDelete = editingPolygonId !== null || selectedPolygonId !== null;
        delBtn.classList.toggle('hidden', !showDelete);
    }
    if (cancelBtn instanceof HTMLButtonElement) {
        cancelBtn.textContent = editingPolygonId === null && selectedPolygonId !== null ? 'Zavřít' : 'Zrušit';
    }
}

/**
 * @returns {void}
 */
function renderDrawPreview() {
    const map = state.map;
    if (!map) return;
    if (!drawPreviewGroup) {
        drawPreviewGroup = L.layerGroup().addTo(map);
    }
    drawPreviewGroup.clearLayers();
    if ((!drawingActive && editingPolygonId === null) || !drawVertices.length) return;

    if (drawVertices.length >= 3) {
        L.polygon(drawVertices, {
            pane: 'polygonPane',
            color: '#f59e0b',
            weight: 2.5,
            dashArray: '6, 4',
            fillColor: '#fbbf24',
            fillOpacity: 0.25,
            interactive: false
        }).addTo(drawPreviewGroup);
    } else if (drawVertices.length === 2) {
        L.polyline(drawVertices, {
            pane: 'polygonPane',
            color: '#f59e0b',
            weight: 2.5,
            dashArray: '6, 4',
            interactive: false
        }).addTo(drawPreviewGroup);
    }

    drawVertices.forEach((pt, idx) => {
        if (editingPolygonId !== null) {
            const handle = L.marker(pt, {
                draggable: true,
                icon: L.divIcon({
                    className: 'polygon-vertex leaflet-editing-icon',
                    html: '<span class="block w-4 h-4 rounded-full bg-amber-400 border-2 border-white shadow"></span>',
                    iconSize: [16, 16],
                    iconAnchor: [8, 8]
                })
            }).addTo(/** @type {L.LayerGroup} */ (drawPreviewGroup));
            handle.on('drag', () => {
                const ll = handle.getLatLng();
                drawVertices[idx] = [Number(ll.lat.toFixed(6)), Number(ll.lng.toFixed(6))];
                updatePolygonDrawHud();
            });
            handle.on('dragend', () => {
                const ll = handle.getLatLng();
                drawVertices[idx] = [Number(ll.lat.toFixed(6)), Number(ll.lng.toFixed(6))];
                renderDrawPreview();
                updatePolygonDrawHud();
            });
        } else {
            L.circleMarker(pt, {
                radius: idx === 0 ? 6 : 5,
                color: '#ffffff',
                fillColor: idx === 0 ? '#10b981' : '#f59e0b',
                weight: 2,
                fillOpacity: 1,
                interactive: false
            }).addTo(/** @type {L.LayerGroup} */ (drawPreviewGroup));
        }
    });
}

/**
 * @returns {void}
 */
export function startPolygonDrawing() {
    if (!state.map) callAction('map:init');
    editingPolygonId = null;
    selectedPolygonId = null;
    drawingActive = true;
    drawVertices = [];
    refreshPolygonsOnMap();
    renderDrawPreview();
    updatePolygonDrawHud();
    toast('Klepněte postupně na rohy pole na mapě (min. 3 body).', 2600);
}

/**
 * @param {number} polyId
 * @returns {void}
 */
export function startEditingPolygon(polyId) {
    const poly = state.polygons.find((p) => p.id === polyId);
    if (!poly) return;
    if (!state.map) callAction('map:init');
    drawingActive = false;
    editingPolygonId = poly.id;
    selectedPolygonId = poly.id;
    drawVertices = poly.points.map((p) => [p[0], p[1]]);
    refreshPolygonsOnMap();
    renderDrawPreview();
    updatePolygonDrawHud();
}

/**
 * @returns {void}
 */
export function cancelPolygonDrawing() {
    drawingActive = false;
    editingPolygonId = null;
    selectedPolygonId = null;
    drawVertices = [];
    renderDrawPreview();
    refreshPolygonsOnMap();
    updatePolygonDrawHud();
}

/**
 * @returns {void}
 */
export function togglePolygonDrawing() {
    if (drawingActive) cancelPolygonDrawing();
    else startPolygonDrawing();
}

/**
 * @returns {void}
 */
export function undoLastPolygonVertex() {
    if (!drawingActive || !drawVertices.length) return;
    drawVertices.pop();
    renderDrawPreview();
    updatePolygonDrawHud();
}

/**
 * @param {number} lat
 * @param {number} lng
 * @returns {boolean}
 */
export function handlePolygonMapClick(lat, lng) {
    if (!drawingActive) return false;
    drawVertices.push([Number(lat.toFixed(6)), Number(lng.toFixed(6))]);
    renderDrawPreview();
    updatePolygonDrawHud();
    return true;
}

/**
 * @returns {Promise<void>}
 */
export async function openFinishPolygonModal() {
    if (drawVertices.length < 3) {
        await showAlert({
            title: 'Nedostatek bodů',
            message: 'Pro uložení polygonu zadejte alespoň 3 body.',
            tone: 'warn'
        });
        return;
    }

    if (editingPolygonId !== null) {
        const existing = state.polygons.find((p) => p.id === editingPolygonId);
        if (!existing) return;
        const updated = {
            ...existing,
            points: drawVertices.map((p) => [p[0], p[1]]),
            areaM2: computePolygonAreaM2(drawVertices),
            updatedAt: Date.now()
        };
        const ok = await savePolygonRecord(updated);
        if (!ok) {
            await showAlert({ title: 'Chyba uložení', message: 'Změny polygonu se nepodařilo uložit.', tone: 'danger' });
            return;
        }
        state.polygons = await getAllPolygons();
        const keepId = updated.id;
        editingPolygonId = null;
        selectedPolygonId = keepId;
        drawVertices = [];
        renderDrawPreview();
        refreshPolygonsOnMap();
        updatePolygonDrawHud();
        emit('polygons:changed');
        markUnsavedChange();
        toast(`Polygon upraven (${formatPolygonArea(updated.areaM2)}).`);
        return;
    }

    const nameIn = inputEl('polygon-name-input');
    const catSel = selectEl('polygon-category-select');
    const areaEl = byId('polygon-save-area');
    if (nameIn) nameIn.value = '';
    if (catSel) catSel.value = 'Oblíbené pole';
    if (areaEl) areaEl.textContent = formatPolygonArea(computePolygonAreaM2(drawVertices));
    openModal(byId('polygon-save-modal'), '#polygon-name-input');
}

/**
 * @returns {Promise<void>}
 */
export async function confirmSavePolygon() {
    if (drawVertices.length < 3) {
        closeModals();
        await showAlert({
            title: 'Nedostatek bodů',
            message: 'Polygon musí mít alespoň 3 vrcholy.',
            tone: 'warn'
        });
        return;
    }
    const name = (inputEl('polygon-name-input')?.value || '').trim() || 'Vlastní pole';
    const category = (selectEl('polygon-category-select')?.value || 'Oblíbené pole').trim();
    const now = Date.now();
    /** @type {FieldPolygon} */
    const poly = {
        id: now,
        name,
        category,
        points: drawVertices.slice(),
        areaM2: computePolygonAreaM2(drawVertices),
        visibleOnMap: true,
        createdAt: now,
        updatedAt: now
    };

    const ok = await savePolygonRecord(poly);
    if (!ok) {
        await showAlert({ title: 'Chyba uložení', message: 'Polygon se nepodařilo uložit do úložiště.', tone: 'danger' });
        return;
    }
    state.polygons = await getAllPolygons();
    drawingActive = false;
    editingPolygonId = null;
    selectedPolygonId = null;
    drawVertices = [];
    renderDrawPreview();
    updatePolygonDrawHud();
    refreshPolygonsOnMap();
    emit('polygons:changed');
    closeModals();
    markUnsavedChange();
    toastWithAction(`Polygon „${name}“ uložen (${formatPolygonArea(poly.areaM2)}).`, 'Detail', () => callAction('field:open', poly.id));
}

/**
 * @returns {Promise<void>}
 */
export async function deleteSelectedPolygon() {
    const targetId = editingPolygonId ?? selectedPolygonId;
    if (targetId === null) return;
    await deletePolygon(targetId);
}

/**
 * @param {number} id
 * @returns {Promise<void>}
 */
export async function togglePolygonVisibility(id) {
    const poly = state.polygons.find((p) => p.id === id);
    if (!poly) return;
    poly.visibleOnMap = poly.visibleOnMap === false;
    poly.updatedAt = Date.now();
    await savePolygonRecord(poly);
    state.polygons = await getAllPolygons();
    refreshPolygonsOnMap();
    emit('polygons:changed');
}

/**
 * @param {number} id
 * @returns {void}
 */
export function zoomToPolygon(id) {
    const poly = state.polygons.find((p) => p.id === id);
    if (!poly || !poly.points.length) return;
    if (poly.visibleOnMap === false) {
        void togglePolygonVisibility(id);
    }
    callAction('nav:switchTab', 'map');
    window.setTimeout(() => {
        state.map?.invalidateSize();
        state.map?.fitBounds(poly.points, { padding: [45, 45], maxZoom: 17 });
    }, 150);
}

/**
 * @param {number} id
 * @returns {Promise<void>}
 */
export async function deletePolygon(id) {
    const poly = state.polygons.find((p) => p.id === id);
    if (!poly) return;
    const ok = await showConfirm({
        title: 'Smazat polygon?',
        message: `Opravdu smazat oblast „${poly.name}“ (${formatPolygonArea(poly.areaM2)})?`,
        confirmLabel: 'Smazat',
        danger: true
    });
    if (!ok) return;
    const snapshot = { ...poly, points: poly.points.map((p) => /** @type {[number, number]} */ ([p[0], p[1]])) };
    await deletePolygonRecord(id);
    state.polygons = await getAllPolygons();
    if (editingPolygonId === id || selectedPolygonId === id) {
        editingPolygonId = null;
        selectedPolygonId = null;
        drawVertices = [];
        drawingActive = false;
        renderDrawPreview();
        updatePolygonDrawHud();
    }
    refreshPolygonsOnMap();
    emit('polygons:changed');
    markUnsavedChange();
    toastWithAction('Polygon smazán.', 'Zpět', async () => {
        await savePolygonRecord(snapshot);
        state.polygons = await getAllPolygons();
        refreshPolygonsOnMap();
        emit('polygons:changed');
        toast('Polygon obnoven.', 1800);
    }, 5000);
}

/**
 * Uloží změnu údajů pole (název, stav, souhlas), obrys nechá být.
 * @param {number} id
 * @param {Partial<FieldPolygon>} patch
 * @returns {Promise<boolean>}
 */
export async function updatePolygon(id, patch) {
    const poly = state.polygons.find((p) => p.id === id);
    if (!poly || !await savePolygonRecord({ ...poly, ...patch, id, updatedAt: Date.now() })) return false;
    state.polygons = await getAllPolygons();
    emit('polygons:changed');
    markUnsavedChange();
    return true;
}

/**
 * @returns {number | null}
 */
export function getSelectedPolygonId() {
    return selectedPolygonId;
}

/**
 * @returns {void}
 */
export function initPolygons() {
    if (polygonsInitialized) return;
    polygonsInitialized = true;
    registerAction('polygons:refresh', refreshPolygonsOnMap);
    registerAction('polygons:draw', startPolygonDrawing);
    registerAction('polygons:isDrawing', isPolygonDrawingActive);
    registerAction('polygons:onMapClick', handlePolygonMapClick);
    registerAction('polygons:edit', startEditingPolygon);
    registerAction('polygons:delete', deletePolygon);
    registerAction('polygons:toggleVis', togglePolygonVisibility);
    registerAction('polygons:zoom', zoomToPolygon);
    on('polygons:changed', refreshPolygonsOnMap);
    on('mapPrefs:changed', refreshPolygonsOnMap);
    on('theme:changed', refreshPolygonsOnMap);
    on('appSettings:changed', refreshPolygonsOnMap);
}

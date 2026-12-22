// @ts-check
// Navádění po řádcích na mapě: čáry řádků, panel s odchylkou a upozornění vibrací nebo zvukem

import { STORAGE_ROW_GUIDE } from './data.js';
import { closeModals, showAlert } from './dialogs.js';
import { fmtDist } from './geo.js';
import { canVibrate, chime, unlockSound, vibrate } from './haptics.js';
import { buildFieldPlan, createGuide, isRowDone, longestEdgeAngle, nextRow, seedWalked, stepGuide } from './rows.js';
import { byId, callAction, emit, on, registerAction, state, toast } from './state.js';
import { readJSON, safeSetItem } from './storage.js';

export const ROW_SPACINGS = [2, 3, 4, 5];

/**
 * @typedef {{ polyId: number, spacing: number, across: boolean, history: boolean, sound: boolean, flip?: boolean }} RowGuideConfig
 */

/** @type {RowGuideConfig} */
let config = { polyId: 0, spacing: 3, across: false, history: true, sound: !canVibrate() };
/** @type {import('./rows.js').RowGuide | null} */
let guide = null;
/** @type {import('./rows.js').GuideStep | null} */
let lastStep = null;
let builtFor = 0;
/** @type {L.LayerGroup | null} */
let layer = null;
let drawnKey = '';
let zoomOnFix = false;
/** Řádky musí být na mapě od sebe k rozeznání. */
const GUIDE_ZOOM = 19;

/** @type {Record<import('./rows.js').GuideAlert, { buzz: number[], tones: number[] }>} */
const ALERTS = {
    off: { buzz: [180], tones: [440, 440] },
    walked: { buzz: [70, 60, 70, 60, 70], tones: [330, 262, 330] },
    done: { buzz: [40, 50, 140], tones: [523, 784] }
};

/** @returns {RowGuideConfig} */
export function getRowGuideConfig() {
    return { ...config };
}

/** @returns {number | null} pole, po kterém se zrovna vede */
export function getGuidedPolygonId() {
    return guide ? config.polyId : null;
}

/**
 * Kolik řádků a metrů chůze pole znamená.
 * @param {FieldPolygon} poly
 * @param {number} spacing
 * @param {boolean} across
 * @returns {{ rows: number, lengthM: number } | null}
 */
export function describeRows(poly, spacing, across) {
    const plan = buildFieldPlan(poly.points, spacing, longestEdgeAngle(poly.points) + (across ? 90 : 0));
    return plan ? { rows: plan.rows.length, lengthM: plan.lengthM } : null;
}

/**
 * Co prošli ostatní na společné výpravě.
 * @returns {{ points: TrackTuplePoint[], at: number }[]}
 */
function groupWalks() {
    return (callAction('group:walks') || []).map((/** @type {{ points: TrackTuplePoint[] }} */ w) => ({ points: w.points, at: Date.now() }));
}

/**
 * @param {FieldPolygon} poly
 * @returns {boolean}
 */
function buildGuide(poly) {
    const plan = buildFieldPlan(poly.points, config.spacing, longestEdgeAngle(poly.points) + (config.across ? 90 : 0) + (config.flip ? 180 : 0));
    if (!plan) return false;
    const walks = config.history ? state.tracks.map((t) => ({ points: t.points, at: t.startedAt || t.id })) : [];
    if (state.activeTrack) walks.push({ points: state.activeTrack.points, at: state.activeTrack.startedAt });
    seedWalked(plan, [...walks, ...groupWalks()]);
    guide = createGuide(plan);
    builtFor = poly.updatedAt;
    lastStep = null;
    drawnKey = '';
    return true;
}

/**
 * Řádek 1 má být na té straně pole, kde stojím.
 * @param {FieldPolygon} poly
 * @returns {void}
 */
function numberFromMySide(poly) {
    if (!guide || !state.userMarker) return;
    const ll = state.userMarker.getLatLng();
    const { rows, toLocal } = guide.plan;
    const y = toLocal(ll.lat, ll.lng).y;
    if (Math.abs(rows[rows.length - 1].y - y) >= Math.abs(rows[0].y - y)) return;
    config.flip = !config.flip;
    buildGuide(poly);
    safeSetItem(STORAGE_ROW_GUIDE, JSON.stringify(config));
}

/**
 * @param {RowGuideConfig} next
 * @returns {Promise<void>}
 */
export async function startRowGuide(next) {
    const poly = state.polygons.find((p) => p.id === next.polyId);
    if (!poly) return;
    unlockSound();
    config = { ...next, spacing: ROW_SPACINGS.includes(next.spacing) ? next.spacing : 3 };
    if (!buildGuide(poly)) {
        await showAlert({
            title: 'Pole je na řádky moc velké',
            message: 'Navádění zvládne pole do 3 km a 400 řádků. Zvolte větší rozestup, nebo si obkreslete jen část pole.',
            tone: 'warn'
        });
        return;
    }
    safeSetItem(STORAGE_ROW_GUIDE, JSON.stringify(config));
    closeModals();
    callAction('polygon:deselect');
    callAction('nav:switchTab', 'map');
    if (state.activeTrack?.paused) await callAction('tracker:pauseResume');
    else if (!state.activeTrack) await callAction('tracker:start');
    else callAction('tracker:locateUser', true, true);
    if (state.activeTrack) state.activeTrack.swathWidthM = config.spacing;
    zoomOnFix = true;
    if (!state.userMarker) state.map?.fitBounds(poly.points, { padding: [45, 45], maxZoom: GUIDE_ZOOM });
    onFix();
    emit('rows:changed');
}

/**
 * Po obnovení přerušené výpravy naváže tam, kde navádění skončilo.
 * @returns {void}
 */
function resumeRowGuide() {
    const poly = state.polygons.find((p) => p.id === config.polyId);
    if (!poly || localStorage.getItem(STORAGE_ROW_GUIDE) === null || !buildGuide(poly)) return;
    onFix();
}

/** @returns {void} */
export function stopRowGuide() {
    if (!guide) return;
    guide = null;
    lastStep = null;
    localStorage.removeItem(STORAGE_ROW_GUIDE);
    render();
    emit('rows:changed');
}

/** @returns {void} */
function onFix() {
    if (!guide) return;
    if (!state.userMarker) {
        lastStep = null;
        render();
        return;
    }
    const ll = state.userMarker.getLatLng();
    if (zoomOnFix) {
        zoomOnFix = false;
        const poly = state.polygons.find((p) => p.id === config.polyId);
        if (poly) numberFromMySide(poly);
        state.map?.setView(ll, Math.min(GUIDE_ZOOM, state.map.getMaxZoom()));
    }
    lastStep = stepGuide(guide, ll.lat, ll.lng, state.userAccuracy ?? 99, Date.now());
    if (lastStep.alert) {
        const signal = ALERTS[lastStep.alert];
        vibrate(signal.buzz, state.appSettings.hapticsEnabled !== false);
        if (config.sound) chime(signal.tones);
        if (lastStep.alert === 'done' && !nextRow(guide.plan, -1)) toast('Pole máte prošlé celé.', 5000);
    }
    render();
}

/**
 * @param {number} m
 * @returns {string}
 */
const meters = (m) => `${m.toFixed(1).replace('.', ',')} m`;

/**
 * @returns {{ main: string, sub: string, tone: 'ok' | 'warn' | 'idle', side: '' | 'left' | 'right' }}
 */
function describeStep() {
    if (!guide) return { main: '', sub: '', tone: 'idle', side: '' };
    const { plan } = guide;
    const done = plan.rows.filter(isRowDone).length;
    const progress = `Hotovo ${done} z ${plan.rows.length} řádků`;
    if (!lastStep) return { main: 'Čekám na GPS', sub: progress, tone: 'idle', side: '' };
    const { row, sideM, distanceM, toFieldM, precise, alreadyWalked } = lastStep;
    if (!precise) return { main: 'GPS je nepřesná', sub: `Teď ±${Math.round(state.userAccuracy ?? 0)} m, navádění počká`, tone: 'idle', side: '' };
    if (toFieldM >= 1) return { main: `K poli ${fmtDist(toFieldM, true)}`, sub: progress, tone: 'idle', side: '' };
    const side = sideM > 0 ? 'right' : 'left';
    if (isRowDone(row)) {
        const next = nextRow(plan, row.index);
        return next
            ? { main: `Teď řádek ${next.index + 1}`, sub: `Řádek ${row.index + 1} hotový · ${progress.toLowerCase()}`, tone: 'ok', side: '' }
            : { main: 'Pole je hotové', sub: progress, tone: 'ok', side: '' };
    }
    if (alreadyWalked) return { main: 'Tady už se šlo', sub: `Řádek ${row.index + 1} · ${progress.toLowerCase()}`, tone: 'warn', side: '' };
    const sub = `Řádek ${row.index + 1} · ${progress.toLowerCase()}`;
    if (distanceM < plan.spacing * 0.3) return { main: 'Držíte řádek', sub, tone: 'ok', side: '' };
    const text = `${meters(distanceM)} ${side === 'right' ? 'doprava' : 'doleva'}`;
    return { main: text, sub, tone: distanceM > plan.spacing * 0.6 ? 'warn' : 'ok', side };
}

/** @returns {void} */
function renderRows() {
    const map = state.map;
    if (!map) return;
    if (!layer) {
        map.createPane('rowsPane').style.zIndex = '415';
        layer = L.layerGroup().addTo(map);
    }
    if (!guide || state.appSettings.privateMode) {
        layer.clearLayers();
        drawnKey = '';
        return;
    }
    const { plan } = guide;
    const active = lastStep && lastStep.toFieldM < 1 ? lastStep.row : null;
    const target = active && isRowDone(active) ? nextRow(plan, active.index) : active;
    const key = `${builtFor}|${target?.index}|${plan.rows.filter(isRowDone).map((r) => r.index).join(',')}`;
    if (key === drawnKey) return;
    drawnKey = key;
    layer.clearLayers();
    /** @param {import('./rows.js').FieldRow[]} rows */
    const lines = (rows) => rows.flatMap((r) => r.segments.map((s) => [plan.toLatLng(s.from, r.y), plan.toLatLng(s.to, r.y)]));
    /**
     * @param {import('./rows.js').FieldRow[]} rows
     * @param {L.PolylineOptions} style
     */
    const draw = (rows, style) => {
        if (rows.length) L.polyline(lines(rows), { pane: 'rowsPane', interactive: false, ...style }).addTo(/** @type {L.LayerGroup} */ (layer));
    };
    draw(plan.rows.filter((r) => r !== target && !isRowDone(r)), { color: '#ffffff', weight: 2, opacity: 0.9, dashArray: '5 6' });
    draw(plan.rows.filter((r) => r !== target && isRowDone(r)), { color: '#15803d', weight: 4, opacity: 0.8 });
    if (target) {
        draw([target], { color: '#111827', weight: 8, opacity: 0.7 });
        draw([target], { color: '#facc15', weight: 5, opacity: 1 });
    }
}

/** @returns {void} */
function render() {
    renderRows();
    const hud = byId('row-hud');
    if (!hud) return;
    const visible = Boolean(guide) && !state.appSettings.privateMode;
    hud.classList.toggle('hidden', !visible);
    byId('page-map')?.classList.toggle('row-guiding', visible);
    if (!visible) return;
    const view = describeStep();
    hud.dataset.tone = view.tone;
    hud.dataset.side = view.side;
    const main = byId('row-hud-main');
    const sub = byId('row-hud-sub');
    if (main) main.textContent = view.main;
    if (sub) sub.textContent = view.sub;
}

/** @returns {void} */
export function initRowGuide() {
    const saved = readJSON(STORAGE_ROW_GUIDE);
    if (saved && typeof saved === 'object') {
        config = {
            polyId: Number(saved.polyId) || 0,
            spacing: ROW_SPACINGS.includes(saved.spacing) ? saved.spacing : 3,
            across: saved.across === true,
            history: saved.history !== false,
            sound: typeof saved.sound === 'boolean' ? saved.sound : !canVibrate(),
            flip: saved.flip === true
        };
    }
    registerAction('rows:resume', resumeRowGuide);
    registerAction('row-guide-stop', () => {
        stopRowGuide();
        toast('Navádění skončilo, záznam výpravy běží dál.', 3000);
    });
    registerAction('row-guide-detail', () => callAction('field:open', config.polyId));
    on('gps:updated', onFix);
    on('track:ended', stopRowGuide);
    on('appSettings:changed', render);
    on('group:tracks', () => {
        if (!guide) return;
        seedWalked(guide.plan, groupWalks());
        // Řádky hotové někým jiným se neohlašují jako moje.
        for (const row of guide.plan.rows) if (isRowDone(row)) guide.announced.add(row.index);
        render();
    });
    on('polygons:changed', () => {
        if (!guide) return;
        const poly = state.polygons.find((p) => p.id === config.polyId);
        if (!poly) stopRowGuide();
        else if (poly.updatedAt !== builtFor && buildGuide(poly)) onFix();
    });
}

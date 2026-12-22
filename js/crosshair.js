// @ts-check
// Zaměřovací kříž na střed mapy a karta „Bod pod křížem“

import { checkProtectedAreas } from './aopk.js';
import { closeModals, openModal } from './dialogs.js';
import {
    bearingToCardinal,
    buildMapyCzUrl,
    buildNavigationUrl,
    calculateBearing,
    findNearestSite,
    fmtCoord,
    fmtDist,
    haversineDistance
} from './geo.js';
import { anchorEl, byId, callAction, isMapPageActive, on, registerAction, state, toast } from './state.js';

/** Do této vzdálenosti od středu (v pixelech) se bere, že mapa stojí na mé poloze. */
const NEAR_CENTER_PX = 48;

/** @type {{ lat: number, lng: number }} */
let point = { lat: 0, lng: 0 };
let aopkSeq = 0;

/**
 * Stojí mapa na aktuální GPS poloze?
 * @returns {boolean}
 */
export function isMapCenteredOnUser() {
    const map = state.map;
    if (!map || !state.userMarker) return false;
    const size = map.getSize();
    const p = map.latLngToContainerPoint(state.userMarker.getLatLng());
    return Math.hypot(p.x - size.x / 2, p.y - size.y / 2) <= NEAR_CENTER_PX;
}

/**
 * Jediné místo, které rozhoduje o zobrazení kříže: je vidět vždy, když mapa nestojí na mé poloze.
 * @returns {void}
 */
export function syncCrosshair() {
    const el = byId('crosshair');
    if (!el) return;
    const visible = isMapPageActive() && !callAction('polygons:isDrawing') && !isMapCenteredOnUser();
    el.classList.toggle('visible', visible);
    if (!visible || !state.map) return;
    const label = byId('crosshair-label');
    if (!label) return;
    if (state.userMarker) {
        const u = state.userMarker.getLatLng();
        const c = state.map.getCenter();
        label.textContent = `${fmtDist(haversineDistance(u.lat, u.lng, c.lat, c.lng), true)} od vás`;
    } else {
        label.textContent = 'Co je tady?';
    }
}

/**
 * @param {string} text
 * @param {'ok' | 'warn' | ''} tone
 * @returns {void}
 */
function setProtection(text, tone) {
    const el = byId('point-aopk');
    if (!el) return;
    el.textContent = text;
    el.dataset.tone = tone;
}

/** @returns {Promise<void>} */
async function openPointSheet() {
    if (!state.map) return;
    const c = state.map.getCenter();
    point = { lat: Number(c.lat.toFixed(6)), lng: Number(c.lng.toFixed(6)) };

    const coords = byId('point-coords');
    if (coords) coords.textContent = fmtCoord(point.lat, point.lng);

    const dist = byId('point-distance');
    if (dist) {
        if (state.userMarker) {
            const u = state.userMarker.getLatLng();
            const deg = calculateBearing(u.lat, u.lng, point.lat, point.lng);
            dist.textContent = `${fmtDist(haversineDistance(u.lat, u.lng, point.lat, point.lng))} (${bearingToCardinal(deg)})`;
        } else {
            dist.textContent = 'Zapněte GPS';
        }
    }

    const near = findNearestSite(point.lat, point.lng, state.sites);
    const nearEl = byId('point-nearest');
    if (nearEl) nearEl.textContent = near ? `${near.site.name}, ${fmtDist(near.distance)}` : '–';

    const mapy = anchorEl('point-mapycz');
    if (mapy) mapy.href = buildMapyCzUrl(point.lat, point.lng);
    const nav = anchorEl('point-nav');
    if (nav) nav.href = buildNavigationUrl(point.lat, point.lng);

    setProtection('Zjišťuji…', '');
    openModal(byId('point-modal'));

    const seq = ++aopkSeq;
    const hits = await checkProtectedAreas(point.lat, point.lng);
    if (seq !== aopkSeq) return;
    if (hits.length) setProtection(hits.map((h) => `${h.kat} ${h.nazev}`).join(', '), 'warn');
    else setProtection(navigator.onLine === false ? 'Offline: v uložených datech nic' : 'Nenalezeno', 'ok');
}

/** @returns {Promise<void>} */
async function copyPoint() {
    const text = `${point.lat.toFixed(6)}, ${point.lng.toFixed(6)}`;
    try {
        await navigator.clipboard.writeText(text);
        toast('Souřadnice zkopírovány.', 1600);
    } catch {
        toast(text, 6000);
    }
}

/** @returns {void} */
export function initCrosshair() {
    registerAction('point-open', openPointSheet);
    registerAction('point-copy', copyPoint);
    registerAction('point-add-find', () => {
        closeModals();
        callAction('logbook:openAddModal', null, 'cross');
    });
    registerAction('point-add-site', () => {
        closeModals();
        callAction('sites:openForm', null);
    });
    registerAction('point-parking', () => {
        closeModals();
        callAction('parking:set', point.lat, point.lng);
    });
    on('map:moved', syncCrosshair);
    on('gps:updated', syncCrosshair);
    on('polygons:drawing', syncCrosshair);
}

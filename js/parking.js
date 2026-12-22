// @ts-check
// „Kde stojí auto“: uložení místa, značka na mapě a šipka se vzdáleností zpátky

import { STORAGE_PARKING } from './data.js';
import { closeModals, openModal } from './dialogs.js';
import { buildMapyCzUrl, buildNavigationUrl, calculateBearing, fmtDist, haversineDistance, isValidCoord } from './geo.js';
import { vibrate } from './haptics.js';
import { anchorEl, byId, callAction, on, registerAction, state, toast, toastWithAction } from './state.js';
import { readJSON, safeSetItem } from './storage.js';

/** @type {{ lat: number, lng: number, at: number } | null} */
let parking = null;
/** @type {L.Marker | null} */
let marker = null;

/** @returns {{ lat: number, lng: number, at: number } | null} */
export function getParking() {
    return parking;
}

/** @returns {void} */
function renderMarker() {
    const map = state.map;
    if (!map) return;
    if (!parking) {
        if (marker) map.removeLayer(marker);
        marker = null;
        return;
    }
    if (!marker) {
        marker = L.marker([parking.lat, parking.lng], {
            icon: L.divIcon({ className: 'parking-marker', html: '<span>P</span>', iconSize: [34, 34], iconAnchor: [17, 17] }),
            title: 'Zaparkované auto'
        }).addTo(map).on('click', openParkingSheet);
    } else {
        marker.setLatLng([parking.lat, parking.lng]);
    }
}

/** @returns {void} */
export function renderParking() {
    renderMarker();
    const pill = byId('parking-pill');
    if (!pill) return;
    pill.classList.toggle('hidden', !parking);
    if (!parking) return;
    const textEl = byId('parking-text');
    const arrow = byId('parking-arrow');
    if (!state.userMarker) {
        if (textEl) textEl.textContent = 'Auto';
        arrow?.classList.add('hidden');
        return;
    }
    const u = state.userMarker.getLatLng();
    if (textEl) textEl.textContent = `Auto ${fmtDist(haversineDistance(u.lat, u.lng, parking.lat, parking.lng), true)}`;
    if (arrow) {
        arrow.classList.remove('hidden');
        const heading = callAction('map:getHeading');
        const deg = calculateBearing(u.lat, u.lng, parking.lat, parking.lng) - (typeof heading === 'number' ? heading : 0);
        arrow.style.transform = `rotate(${Math.round(deg)}deg)`;
    }
}

/**
 * @param {number} lat
 * @param {number} lng
 * @returns {void}
 */
export function setParking(lat, lng) {
    if (!isValidCoord(lat, lng)) return;
    parking = { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)), at: Date.now() };
    safeSetItem(STORAGE_PARKING, JSON.stringify(parking));
    renderParking();
    vibrate(25, state.appSettings.hapticsEnabled !== false);
    toast('Místo auta uloženo. Šipka na mapě vás k němu dovede.');
}

/** @returns {void} */
function clearParking() {
    const previous = parking;
    parking = null;
    localStorage.removeItem(STORAGE_PARKING);
    closeModals();
    renderParking();
    if (!previous) return;
    toastWithAction('Místo auta smazáno.', 'Zpět', () => {
        parking = previous;
        safeSetItem(STORAGE_PARKING, JSON.stringify(parking));
        renderParking();
    });
}

/** @returns {void} */
function openParkingSheet() {
    if (!parking) return;
    const when = byId('parking-when');
    if (when) {
        when.textContent = `Uloženo ${new Date(parking.at).toLocaleString('cs-CZ', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' })}`;
    }
    const mapy = anchorEl('parking-mapycz');
    if (mapy) mapy.href = buildMapyCzUrl(parking.lat, parking.lng);
    const nav = anchorEl('parking-nav');
    if (nav) nav.href = buildNavigationUrl(parking.lat, parking.lng);
    openModal(byId('parking-modal'));
}

/**
 * Tlačítko v nástrojích: s GPS uloží mou polohu, bez ní bod pod křížem. Když už auto uložené je, otevře ho.
 * @returns {void}
 */
function parkingTool() {
    if (parking) {
        openParkingSheet();
        return;
    }
    saveParkingHere();
}

/** @returns {void} */
function saveParkingHere() {
    const pos = state.userMarker ? state.userMarker.getLatLng() : state.map?.getCenter();
    if (pos) setParking(pos.lat, pos.lng);
}

/** @returns {void} */
export function initParking() {
    const raw = readJSON(STORAGE_PARKING);
    if (raw && isValidCoord(Number(raw.lat), Number(raw.lng))) {
        parking = { lat: Number(raw.lat), lng: Number(raw.lng), at: Number(raw.at) || Date.now() };
    }
    registerAction('parking:set', setParking);
    registerAction('parking:get', getParking);
    registerAction('parking-tool', parkingTool);
    registerAction('parking-open', openParkingSheet);
    registerAction('parking-here', () => { closeModals(); saveParkingHere(); });
    registerAction('parking-clear', clearParking);
    registerAction('parking-show', () => {
        closeModals();
        if (parking && state.map) state.map.setView([parking.lat, parking.lng], Math.max(state.map.getZoom(), 16));
    });
    on('gps:updated', renderParking);
    on('compass:changed', renderParking);
}

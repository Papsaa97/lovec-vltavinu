// @ts-check
// „Začínáme“: krátký seznam prvních kroků na úvodní obrazovce, splněné se samy odškrtnou

import { isAutoBackupEnabled } from './autobackup.js';
import { STORAGE_INTRO } from './data.js';
import { closeModals } from './dialogs.js';
import { byId, callAction, iconSvg, on, registerAction, state } from './state.js';
import { safeSetItem } from './storage.js';

let sizeChecked = false;

/** @returns {{ id: string, title: string, hint: string, done: boolean }[]} */
function steps() {
    return [
        { id: 'size', title: 'Zvolte velikost tlačítek', hint: 'Do rukavic jsou i extra velká.', done: sizeChecked },
        { id: 'backup', title: 'Zapněte zálohu', hint: 'Bez registrace, stačí schovat kód.', done: isAutoBackupEnabled() },
        { id: 'offline', title: 'Stáhněte si mapu', hint: 'Na poli bývá slabý signál.', done: state.offlineRegions.length > 0 },
        { id: 'field', title: 'Obkreslete si pole', hint: 'Appka vás po něm povede po řádcích.', done: state.polygons.length > 0 },
        { id: 'find', title: 'Vyfoťte první nález', hint: 'Místo a čas se uloží samy.', done: state.finds.length > 0 }
    ];
}

/** @returns {{ open: boolean, size: boolean } | null} */
function readState() {
    try {
        const raw = JSON.parse(localStorage.getItem(STORAGE_INTRO) || 'null');
        return raw && typeof raw === 'object' ? { open: raw.open === true, size: raw.size === true } : null;
    } catch {
        return null;
    }
}

/**
 * @param {boolean} open
 * @returns {void}
 */
function setOpen(open) {
    safeSetItem(STORAGE_INTRO, JSON.stringify({ open, size: sizeChecked }));
    render();
}

/** @returns {void} */
function render() {
    const section = byId('intro-section');
    const list = byId('intro-list');
    if (!section || !list) return;
    const open = readState()?.open === true && !state.appSettings.privateMode;
    section.classList.toggle('hidden', !open);
    if (!open) return;
    const all = steps();
    const left = all.filter((s) => !s.done).length;
    const title = byId('intro-title');
    if (title) title.textContent = left ? 'Začínáme' : 'Všechno je připravené';
    list.innerHTML = all.map((s, i) => `
        <button type="button" data-action="intro-${s.id}" class="intro-step" data-done="${s.done}">
            <span class="intro-mark" aria-hidden="true">${s.done ? '✓' : i + 1}</span>
            <span class="min-w-0"><span class="intro-name">${s.title}</span>${s.done ? '<span class="sr-only"> (hotovo)</span>' : `<span class="intro-hint">${s.hint}</span>`}</span>
            ${s.done ? '' : iconSvg('chevron-right', 'icon ml-auto opacity-60')}
        </button>`).join('');
}

/**
 * Kdo už v appce něco má, průvodce nepotřebuje.
 * @returns {void}
 */
function startIntro() {
    const saved = readState();
    sizeChecked = saved?.size === true;
    if (!saved) {
        setOpen(!state.finds.length && !state.tracks.length && !state.polygons.length);
        return;
    }
    render();
}

/** @returns {void} */
export function initIntro() {
    registerAction('intro:start', startIntro);
    registerAction('intro-close', () => setOpen(false));
    registerAction('intro-reopen', () => {
        closeModals();
        callAction('nav:switchTab', 'home');
        setOpen(true);
        byId('intro-section')?.scrollIntoView({ block: 'center' });
    });
    registerAction('intro-size', () => {
        sizeChecked = true;
        setOpen(true);
        callAction('app:openSettings', 'size');
    });
    registerAction('intro-backup', () => callAction('app:openSettings', 'cloud'));
    registerAction('intro-offline', () => {
        callAction('nav:switchTab', 'map');
        callAction('map:openOffline');
    });
    registerAction('intro-field', () => {
        callAction('nav:switchTab', 'map');
        callAction('polygons:draw');
    });
    registerAction('intro-find', () => callAction('nav:switchTab', 'map'));
    for (const event of ['finds:changed', 'polygons:changed', 'autobackup:changed', 'appSettings:changed', 'modals:closed']) on(event, render);
}

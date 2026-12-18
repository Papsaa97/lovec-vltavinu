// @ts-check
// Správa modálních oken, focus trap (Tab/Shift+Tab), inert pozadí, obnovení fokusu a dialogy (Tier 1)

import { byId, emit, toast } from './state.js';

const FOCUSABLE_SELECTOR = [
    'a[href]',
    'button:not([disabled])',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    'summary',
    '[tabindex]:not([tabindex="-1"])'
].join(', ');

let initialized = false;
/** @type {HTMLElement | null} */
let activeModalEl = null;
/** @type {HTMLElement | null} */
let previousActiveElement = null;
/** @type {Set<HTMLElement>} */
const inertApplied = new Set();

/** @type {((value: boolean) => void) | null} */
let activeDialogResolve = null;

/**
 * @param {HTMLElement} modalEl
 * @returns {HTMLElement[]}
 */
function getFocusableElements(modalEl) {
    /** @type {HTMLElement[]} */
    const out = [];
    const candidates = modalEl.querySelectorAll(FOCUSABLE_SELECTOR);
    for (const node of candidates) {
        if (!(node instanceof HTMLElement)) continue;
        if (node.closest('[hidden], .hidden, [inert]')) continue;
        const closedDetails = node.closest('details:not([open])');
        if (closedDetails && node !== closedDetails.querySelector('summary')) continue;
        const style = window.getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        if (node.getClientRects().length === 0) continue;
        out.push(node);
    }
    return out;
}

/**
 * @param {HTMLElement} modalEl
 * @returns {void}
 */
function applyBackgroundInert(modalEl) {
    for (const child of Array.from(document.body.children)) {
        if (!(child instanceof HTMLElement)) continue;
        const tag = child.tagName;
        if (child === modalEl || child.id === 'toast' || tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK') {
            continue;
        }
        child.inert = true;
        child.setAttribute('aria-hidden', 'true');
        inertApplied.add(child);
    }
    modalEl.inert = false;
    modalEl.removeAttribute('inert');
    modalEl.removeAttribute('aria-hidden');
}

/**
 * @returns {void}
 */
function clearBackgroundInert() {
    for (const el of inertApplied) {
        el.inert = false;
        el.removeAttribute('inert');
        el.removeAttribute('aria-hidden');
    }
    inertApplied.clear();
}

/**
 * @param {HTMLElement | null} modalEl
 * @param {string | null} [initialFocusSelector]
 * @returns {void}
 */
export function openModal(modalEl, initialFocusSelector = null) {
    if (!modalEl) return;

    if (!activeModalEl) {
        previousActiveElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }

    document.querySelectorAll('.custom-modal.open').forEach((other) => {
        if (other !== modalEl) other.classList.remove('open');
    });

    clearBackgroundInert();
    applyBackgroundInert(modalEl);
    modalEl.classList.add('open');
    activeModalEl = modalEl;

    const focusables = getFocusableElements(modalEl);
    /** @type {HTMLElement | null} */
    let target = null;
    if (initialFocusSelector) {
        const candidate = modalEl.querySelector(initialFocusSelector);
        if (candidate instanceof HTMLElement && focusables.includes(candidate)) {
            target = candidate;
        }
    }
    if (!target) {
        target = focusables[0] || null;
    }
    if (target) {
        target.focus({ preventScroll: true });
    } else {
        const box = modalEl.querySelector('.modal-box');
        const fallback = box instanceof HTMLElement ? box : modalEl;
        if (!fallback.hasAttribute('tabindex')) fallback.setAttribute('tabindex', '-1');
        fallback.focus({ preventScroll: true });
    }

    emit('modal:opened', { modal: modalEl });
}

/**
 * @param {boolean} [restoreFocus]
 * @returns {void}
 */
export function closeModals(restoreFocus = true) {
    document.querySelectorAll('.custom-modal.open').forEach((m) => m.classList.remove('open'));
    clearBackgroundInert();

    const pendingResolve = activeDialogResolve;
    activeDialogResolve = null;
    if (pendingResolve) pendingResolve(false);

    activeModalEl = null;

    const prev = previousActiveElement;
    previousActiveElement = null;
    if (
        restoreFocus &&
        prev instanceof HTMLElement &&
        prev.isConnected &&
        prev !== document.body &&
        !prev.closest('[hidden], .hidden, [inert]')
    ) {
        prev.focus({ preventScroll: true });
    }

    emit('modals:closed');
}

/**
 * @returns {void}
 */
export function promptBackup() {
    openModal(byId('backup-prompt-modal'));
}

/**
 * @returns {HTMLElement}
 */
function ensureDynamicDialogModal() {
    const existing = byId('app-dialog-modal');
    if (existing) return existing;

    const modal = document.createElement('div');
    modal.id = 'app-dialog-modal';
    modal.className = 'custom-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'app-dialog-title');

    const box = document.createElement('div');
    box.className = 'modal-box text-center';

    const titleEl = document.createElement('h3');
    titleEl.id = 'app-dialog-title';
    titleEl.className = 'text-lg font-bold mb-2 text-gray-800 dark:text-white';

    const msgEl = document.createElement('p');
    msgEl.id = 'app-dialog-message';
    msgEl.className = 'text-sm opacity-80 mb-5 text-gray-600 dark:text-gray-300 whitespace-pre-line';

    const btnRow = document.createElement('div');
    btnRow.className = 'flex gap-2';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.id = 'app-dialog-cancel';
    cancelBtn.className = 'flex-1 py-2.5 bg-gray-100 dark:bg-gray-800 font-bold rounded-xl text-gray-700 dark:text-gray-200';

    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.id = 'app-dialog-confirm';
    confirmBtn.className = 'flex-1 py-2.5 bg-emerald-600 text-white font-bold rounded-xl shadow hover:bg-emerald-700';

    btnRow.append(cancelBtn, confirmBtn);
    box.append(titleEl, msgEl, btnRow);
    modal.append(box);
    document.body.append(modal);
    return modal;
}

/**
 * @param {ModalOptions} [options]
 * @returns {Promise<void>}
 */
export function showAlert(options = {}) {
    return new Promise((resolve) => {
        const modal = ensureDynamicDialogModal();
        const titleEl = byId('app-dialog-title');
        const msgEl = byId('app-dialog-message');
        const cancelBtn = byId('app-dialog-cancel');
        const confirmBtn = byId('app-dialog-confirm');

        if (titleEl) titleEl.textContent = options.title || 'Upozornění';
        if (msgEl) msgEl.textContent = options.message || '';
        if (cancelBtn) cancelBtn.classList.add('hidden');
        if (confirmBtn) {
            confirmBtn.textContent = options.okLabel || 'Rozumím';
            confirmBtn.className = options.tone === 'danger'
                ? 'flex-1 py-2.5 bg-red-600 text-white font-bold rounded-xl shadow hover:bg-red-700'
                : 'flex-1 py-2.5 bg-emerald-600 text-white font-bold rounded-xl shadow hover:bg-emerald-700';
        }

        const finish = () => {
            activeDialogResolve = null;
            if (confirmBtn) confirmBtn.onclick = null;
            if (cancelBtn) cancelBtn.onclick = null;
            closeModals();
            resolve();
        };

        activeDialogResolve = () => {
            if (confirmBtn) confirmBtn.onclick = null;
            if (cancelBtn) cancelBtn.onclick = null;
            resolve();
        };
        if (confirmBtn) confirmBtn.onclick = finish;
        openModal(modal, '#app-dialog-confirm');
    });
}

/**
 * @param {ModalOptions} [options]
 * @returns {Promise<boolean>}
 */
export function showConfirm(options = {}) {
    return new Promise((resolve) => {
        const modal = ensureDynamicDialogModal();
        const titleEl = byId('app-dialog-title');
        const msgEl = byId('app-dialog-message');
        const cancelBtn = byId('app-dialog-cancel');
        const confirmBtn = byId('app-dialog-confirm');

        if (titleEl) titleEl.textContent = options.title || 'Potvrzení';
        if (msgEl) msgEl.textContent = options.message || '';
        if (cancelBtn) {
            cancelBtn.classList.remove('hidden');
            cancelBtn.textContent = options.cancelLabel || 'Zrušit';
        }
        if (confirmBtn) {
            confirmBtn.textContent = options.confirmLabel || 'Potvrdit';
            confirmBtn.className = options.danger
                ? 'flex-1 py-2.5 bg-red-600 text-white font-bold rounded-xl shadow hover:bg-red-700'
                : 'flex-1 py-2.5 bg-emerald-600 text-white font-bold rounded-xl shadow hover:bg-emerald-700';
        }

        /** @param {boolean} answer */
        const finish = (answer) => {
            activeDialogResolve = null;
            if (confirmBtn) confirmBtn.onclick = null;
            if (cancelBtn) cancelBtn.onclick = null;
            closeModals();
            resolve(answer);
        };

        activeDialogResolve = (answer) => {
            if (confirmBtn) confirmBtn.onclick = null;
            if (cancelBtn) cancelBtn.onclick = null;
            resolve(Boolean(answer));
        };
        if (cancelBtn) cancelBtn.onclick = () => finish(false);
        if (confirmBtn) confirmBtn.onclick = () => finish(true);
        openModal(modal, options.danger ? '#app-dialog-cancel' : '#app-dialog-confirm');
    });
}

/** @type {number | null} */
let pendingUndoTimer = null;
/** @type {(() => void) | null} */
let pendingUndoCommit = null;

/**
 * @param {string} message
 * @param {() => void} onUndo
 * @param {() => void} onCommit
 * @param {number} [durationMs]
 * @returns {() => void}
 */
export function showUndoToast(message, onUndo, onCommit, durationMs = 5000) {
    if (pendingUndoTimer !== null) {
        window.clearTimeout(pendingUndoTimer);
        pendingUndoTimer = null;
    }
    if (pendingUndoCommit) {
        const prevCommit = pendingUndoCommit;
        pendingUndoCommit = null;
        prevCommit();
    }

    let settled = false;
    pendingUndoCommit = () => {
        if (settled) return;
        settled = true;
        pendingUndoCommit = null;
        pendingUndoTimer = null;
        onCommit();
    };

    toast(message, durationMs);
    pendingUndoTimer = window.setTimeout(() => {
        if (!settled) {
            settled = true;
            pendingUndoCommit = null;
            pendingUndoTimer = null;
            onCommit();
        }
    }, durationMs);

    return () => {
        if (settled) return;
        settled = true;
        if (pendingUndoTimer !== null) window.clearTimeout(pendingUndoTimer);
        pendingUndoTimer = null;
        pendingUndoCommit = null;
        onUndo();
    };
}

/**
 * @returns {void}
 */
export function initDialogs() {
    if (initialized) return;
    initialized = true;

    document.addEventListener('click', (e) => {
        if (!(e.target instanceof Element)) return;
        const modalBackdrop = e.target.closest('.custom-modal');
        if (modalBackdrop && e.target === modalBackdrop) {
            closeModals();
        }
    });

    document.addEventListener('keydown', (e) => {
        const modalEl = document.querySelector('.custom-modal.open');
        if (!(modalEl instanceof HTMLElement)) return;

        if (e.key === 'Escape') {
            e.preventDefault();
            closeModals();
            return;
        }

        if (e.key === 'Tab') {
            const focusables = getFocusableElements(modalEl);
            if (!focusables.length) {
                e.preventDefault();
                const box = modalEl.querySelector('.modal-box');
                const fallback = box instanceof HTMLElement ? box : modalEl;
                if (!fallback.hasAttribute('tabindex')) fallback.setAttribute('tabindex', '-1');
                fallback.focus({ preventScroll: true });
                return;
            }

            const first = focusables[0];
            const last = focusables[focusables.length - 1];
            const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            const insideIndex = active ? focusables.indexOf(active) : -1;

            if (e.shiftKey) {
                if (insideIndex <= 0) {
                    e.preventDefault();
                    last.focus();
                }
            } else if (insideIndex === -1 || insideIndex >= focusables.length - 1) {
                e.preventDefault();
                first.focus();
            }
        }
    });
}

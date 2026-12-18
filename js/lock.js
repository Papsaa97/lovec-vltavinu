// @ts-check
// Zámek aplikace PIN kódem (PBKDF2-SHA256 + exponenciální backoff) a biometrie WebAuthn (Položka 32)

import { STORAGE_APP_SETTINGS, STORAGE_LOCK_CONFIG } from './data.js';
import { byId, registerAction, state, toast } from './state.js';
import { readJSON, safeSetItem } from './storage.js';

const DEFAULT_ITERATIONS = 10000;
const MAX_ATTEMPTS_BEFORE_LOCKOUT = 4;

/** @type {Set<HTMLElement>} */
const lockInertEls = new Set();
/** @type {number | null} */
let lockoutTimerId = null;
let unlockBusy = false;

/**
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function bytesToHex(bytes) {
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * @param {string} hex
 * @returns {Uint8Array}
 */
export function hexToBytes(hex) {
    const clean = String(hex || '').replace(/[^0-9a-f]/gi, '');
    const out = new Uint8Array(Math.floor(clean.length / 2));
    for (let i = 0; i < out.length; i++) {
        out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
    }
    return out;
}

/**
 * @param {ArrayBuffer | Uint8Array} buf
 * @returns {string}
 */
function toBase64Url(buf) {
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * @param {string} b64url
 * @returns {Uint8Array}
 */
function fromBase64Url(b64url) {
    const norm = String(b64url || '').replace(/-/g, '+').replace(/_/g, '/');
    const pad = norm.length % 4 ? '='.repeat(4 - (norm.length % 4)) : '';
    const bin = atob(norm + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

/**
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function constantTimeEqualHex(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || !a.length || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) {
        diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return diff === 0;
}

/**
 * @param {string} pin
 * @param {string} saltHex
 * @param {number} [iterations]
 * @returns {Promise<string>}
 */
export async function hashPinPbkdf2(pin, saltHex, iterations = DEFAULT_ITERATIONS) {
    const enc = new TextEncoder();
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) {
        throw new Error('WebCrypto API není v tomto prohlížeči k dispozici.');
    }
    const keyMaterial = await subtle.importKey(
        'raw',
        enc.encode(String(pin)),
        { name: 'PBKDF2' },
        false,
        ['deriveBits']
    );
    const saltBytes = hexToBytes(saltHex);
    const bits = await subtle.deriveBits(
        {
            name: 'PBKDF2',
            salt: new Uint8Array(saltBytes),
            iterations,
            hash: 'SHA-256'
        },
        keyMaterial,
        256
    );
    return bytesToHex(new Uint8Array(bits));
}

/**
 * Vypočítá dobu blokace (ms) při opakovaně chybném zadání PINu.
 * @param {number} failedAttempts
 * @returns {number}
 */
export function computeLockoutMs(failedAttempts) {
    if (!Number.isFinite(failedAttempts) || failedAttempts < MAX_ATTEMPTS_BEFORE_LOCKOUT) return 0;
    const exp = Math.min(4, Math.max(0, Math.floor(failedAttempts) - MAX_ATTEMPTS_BEFORE_LOCKOUT));
    return 30000 * Math.pow(2, exp);
}

/**
 * @returns {LockConfig}
 */
export function loadLockConfig() {
    const raw = readJSON(STORAGE_LOCK_CONFIG);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return {
            enabled: false,
            saltHex: '',
            hashHex: '',
            iterations: DEFAULT_ITERATIONS,
            failedAttempts: 0,
            lockedUntilMs: 0,
            webauthnCredId: ''
        };
    }
    return {
        enabled: Boolean(raw.enabled && raw.saltHex && raw.hashHex),
        saltHex: typeof raw.saltHex === 'string' ? raw.saltHex : '',
        hashHex: typeof raw.hashHex === 'string' ? raw.hashHex : '',
        iterations: Number.isFinite(Number(raw.iterations)) && Number(raw.iterations) >= 1000
            ? Math.trunc(Number(raw.iterations))
            : DEFAULT_ITERATIONS,
        failedAttempts: Math.max(0, Math.trunc(Number(raw.failedAttempts) || 0)),
        lockedUntilMs: Math.max(0, Math.trunc(Number(raw.lockedUntilMs) || 0)),
        webauthnCredId: typeof raw.webauthnCredId === 'string' ? raw.webauthnCredId : ''
    };
}

/**
 * @param {LockConfig} cfg
 * @returns {void}
 */
function saveLockConfig(cfg) {
    /** @type {Record<string, any>} */
    const persistedCfg = {
        kdf: 'pbkdf2-sha256',
        enabled: Boolean(cfg.enabled && cfg.saltHex && cfg.hashHex),
        saltHex: cfg.saltHex,
        hashHex: cfg.hashHex,
        iterations: cfg.iterations,
        failedAttempts: cfg.failedAttempts,
        lockedUntilMs: cfg.lockedUntilMs
    };
    if (cfg.webauthnCredId) {
        persistedCfg.webauthnCredId = cfg.webauthnCredId;
    }
    safeSetItem(STORAGE_LOCK_CONFIG, JSON.stringify(persistedCfg));
    state.appSettings.pinEnabled = Boolean(cfg.enabled && cfg.saltHex && cfg.hashHex);
    state.appSettings.webAuthnEnabled = Boolean(cfg.webauthnCredId);
    const settingsToPersist = /** @type {Record<string, any>} */ ({ ...state.appSettings });
    if (!settingsToPersist.pinEnabled) delete settingsToPersist.pinEnabled;
    if (!settingsToPersist.webAuthnEnabled) delete settingsToPersist.webAuthnEnabled;
    safeSetItem(STORAGE_APP_SETTINGS, JSON.stringify(settingsToPersist));
}

/**
 * @param {boolean} locked
 * @returns {void}
 */
function setAppBackgroundInert(locked) {
    if (typeof document === 'undefined') return;
    const screen = byId('app-lock-screen');
    if (locked) {
        for (const el of Array.from(document.body.children)) {
            if (!(el instanceof HTMLElement)) continue;
            if (el === screen || el.id === 'toast' || el.tagName === 'SCRIPT' || el.tagName === 'STYLE') continue;
            el.inert = true;
            el.setAttribute('aria-hidden', 'true');
            lockInertEls.add(el);
        }
    } else {
        for (const el of lockInertEls) {
            el.inert = false;
            el.removeAttribute('inert');
            el.removeAttribute('aria-hidden');
        }
        lockInertEls.clear();
    }
}

/**
 * @returns {void}
 */
export function renderLockSettingsUi() {
    const cfg = loadLockConfig();
    const disableBtn = byId('btn-disable-pin');
    const saveBtn = byId('btn-save-pin');
    const bioBtn = /** @type {HTMLButtonElement | null} */ (byId('btn-enroll-biometrics'));
    const statusEl = byId('lock-settings-status');

    if (disableBtn) disableBtn.classList.toggle('hidden', !cfg.enabled);
    if (saveBtn) saveBtn.textContent = cfg.enabled ? 'Změnit PIN' : 'Nastavit PIN';
    if (bioBtn) {
        const supported = typeof window !== 'undefined' && typeof window.PublicKeyCredential !== 'undefined' && Boolean(navigator.credentials?.create);
        bioBtn.disabled = !supported;
        bioBtn.textContent = cfg.webauthnCredId
            ? 'Odebrat biometrii (Biometrie aktivní)'
            : 'Aktivovat biometrii (WebAuthn)';
    }
    if (statusEl) {
        if (cfg.enabled) {
            statusEl.textContent = cfg.webauthnCredId
                ? 'Zámek aktivní: PIN kód + biometrie (WebAuthn).'
                : 'Zámek aktivní: PIN kód (PBKDF2-SHA256 hash bez uložení hesla).';
        } else {
            statusEl.textContent = 'Zámek aplikace není zapnutý.';
        }
    }
}

/**
 * @returns {void}
 */
function syncLockScreenState() {
    const screen = byId('app-lock-screen');
    if (!screen) return;
    const cfg = loadLockConfig();
    const pinInput = /** @type {HTMLInputElement | null} */ (byId('lock-pin-input'));
    const unlockBtn = /** @type {HTMLButtonElement | null} */ (byId('btn-unlock-pin'));
    const bioBtn = /** @type {HTMLButtonElement | null} */ (byId('btn-unlock-biometrics'));
    const errEl = byId('lock-error-msg');

    if (bioBtn) {
        bioBtn.classList.toggle('hidden', !cfg.webauthnCredId);
    }

    const now = Date.now();
    const remainingMs = cfg.lockedUntilMs > now ? cfg.lockedUntilMs - now : 0;
    if (remainingMs > 0) {
        const secs = Math.max(1, Math.ceil(remainingMs / 1000));
        if (pinInput) pinInput.disabled = true;
        if (unlockBtn) unlockBtn.disabled = true;
        if (bioBtn) bioBtn.disabled = true;
        if (errEl) {
            errEl.textContent = `Příliš mnoho chybných pokusů. Zámek je dočasně zablokován — počkejte ${secs} s.`;
        }
        if (lockoutTimerId === null) {
            lockoutTimerId = window.setInterval(() => {
                const latest = loadLockConfig();
                if (latest.lockedUntilMs <= Date.now()) {
                    if (lockoutTimerId !== null) {
                        window.clearInterval(lockoutTimerId);
                        lockoutTimerId = null;
                    }
                    latest.lockedUntilMs = 0;
                    saveLockConfig(latest);
                    if (errEl) errEl.textContent = '';
                }
                syncLockScreenState();
            }, 500);
        }
    } else {
        if (lockoutTimerId !== null) {
            window.clearInterval(lockoutTimerId);
            lockoutTimerId = null;
        }
        if (pinInput) pinInput.disabled = false;
        if (unlockBtn) unlockBtn.disabled = false;
        if (bioBtn) bioBtn.disabled = false;
    }
}

/**
 * @returns {void}
 */
function unlockScreenSuccess() {
    const cfg = loadLockConfig();
    cfg.failedAttempts = 0;
    cfg.lockedUntilMs = 0;
    saveLockConfig(cfg);
    if (lockoutTimerId !== null) {
        window.clearInterval(lockoutTimerId);
        lockoutTimerId = null;
    }
    const screen = byId('app-lock-screen');
    const pinInput = /** @type {HTMLInputElement | null} */ (byId('lock-pin-input'));
    const errEl = byId('lock-error-msg');
    if (pinInput) pinInput.value = '';
    if (errEl) errEl.textContent = '';
    if (screen) screen.classList.add('hidden');
    setAppBackgroundInert(false);
}

/**
 * @returns {Promise<void>}
 */
export async function setupPinLock() {
    const p1El = /** @type {HTMLInputElement | null} */ (byId('pin-setup-input'));
    const p2El = /** @type {HTMLInputElement | null} */ (byId('pin-confirm-input'));
    const pin1 = (p1El?.value || '').trim();
    const pin2 = (p2El?.value || '').trim();

    if (!/^\d{4,12}$/.test(pin1)) {
        toast('Zadejte číselný PIN o délce 4 až 12 číslic.');
        p1El?.focus();
        return;
    }
    if (p2El && pin2 && pin1 !== pin2) {
        toast('Zadané PIN kódy se neshodují.');
        p2El.focus();
        return;
    }

    const prevToast = byId('toast');
    if (prevToast) {
        prevToast.classList.remove('show');
        prevToast.textContent = '';
    }

    const saltBytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const saltHex = bytesToHex(saltBytes);
    const hashHex = await hashPinPbkdf2(pin1, saltHex, DEFAULT_ITERATIONS);
    const prev = loadLockConfig();

    saveLockConfig({
        enabled: true,
        saltHex,
        hashHex,
        iterations: DEFAULT_ITERATIONS,
        failedAttempts: 0,
        lockedUntilMs: 0,
        webauthnCredId: prev.webauthnCredId || ''
    });

    if (p1El) p1El.value = '';
    if (p2El) p2El.value = '';
    renderLockSettingsUi();
    toast('Zámek aplikace PINem byl nastaven.');
}

/**
 * @returns {void}
 */
export function disablePinLock() {
    const prev = loadLockConfig();
    saveLockConfig({
        enabled: false,
        saltHex: '',
        hashHex: '',
        iterations: DEFAULT_ITERATIONS,
        failedAttempts: 0,
        lockedUntilMs: 0,
        webauthnCredId: prev.webauthnCredId || ''
    });
    renderLockSettingsUi();
    toast('Zámek aplikace PINem byl vypnut.');
}

/**
 * @returns {Promise<void>}
 */
export async function enrollOrToggleBiometrics() {
    const cfg = loadLockConfig();
    if (cfg.webauthnCredId) {
        cfg.webauthnCredId = '';
        saveLockConfig(cfg);
        renderLockSettingsUi();
        toast('Biometrické odemykání bylo odebráno.');
        return;
    }

    if (typeof window.PublicKeyCredential === 'undefined' || !navigator.credentials?.create) {
        toast('Biometrie WebAuthn není v tomto prohlížeči podporována.');
        return;
    }

    const prevToast = byId('toast');
    if (prevToast) {
        prevToast.classList.remove('show');
        prevToast.textContent = '';
    }

    try {
        const challenge = globalThis.crypto.getRandomValues(new Uint8Array(32));
        const userId = globalThis.crypto.getRandomValues(new Uint8Array(16));
        const rpId = window.location.hostname || 'localhost';
        const cred = /** @type {PublicKeyCredential | null} */ (await navigator.credentials.create({
            publicKey: {
                challenge,
                rp: { name: 'Lovec Vltavínů', id: rpId },
                user: { id: userId, name: 'lovec-vltavinu', displayName: 'Lovec Vltavínů' },
                pubKeyCredParams: [
                    { type: 'public-key', alg: -7 },
                    { type: 'public-key', alg: -257 }
                ],
                authenticatorSelection: {
                    authenticatorAttachment: 'platform',
                    userVerification: 'required',
                    residentKey: 'preferred'
                },
                timeout: 30000
            }
        }));
        if (!cred || !cred.rawId) {
            toast('Registrace biometrie nebyla dokončena.');
            return;
        }
        const latest = loadLockConfig();
        latest.webauthnCredId = toBase64Url(cred.rawId);
        saveLockConfig(latest);
        renderLockSettingsUi();
        syncLockScreenState();
        toast('Biometrie (WebAuthn) aktivována.');
    } catch {
        toast('Aktivace biometrie byla zrušena nebo není dostupná.');
    }
}

/**
 * @returns {Promise<void>}
 */
export async function attemptPinUnlock() {
    if (unlockBusy) return;
    unlockBusy = true;
    try {
        const cfg = loadLockConfig();
        if (!cfg.enabled) {
            unlockScreenSuccess();
            return;
        }
        if (cfg.lockedUntilMs > Date.now()) {
            syncLockScreenState();
            return;
        }

        const pinInput = /** @type {HTMLInputElement | null} */ (byId('lock-pin-input'));
        const errEl = byId('lock-error-msg');
        const pin = (pinInput?.value || '').trim();
        if (!pin) {
            if (errEl) errEl.textContent = 'Zadejte PIN kód.';
            pinInput?.focus();
            return;
        }

        const candidate = await hashPinPbkdf2(pin, cfg.saltHex, cfg.iterations);
        if (constantTimeEqualHex(candidate, cfg.hashHex)) {
            unlockScreenSuccess();
            return;
        }

        cfg.failedAttempts += 1;
        const lockoutMs = computeLockoutMs(cfg.failedAttempts);
        if (lockoutMs > 0) {
            cfg.lockedUntilMs = Date.now() + lockoutMs;
        }
        saveLockConfig(cfg);
        if (pinInput) pinInput.value = '';

        if (cfg.lockedUntilMs > Date.now()) {
            syncLockScreenState();
        } else if (errEl) {
            errEl.textContent = `Nesprávný PIN (${cfg.failedAttempts}/${MAX_ATTEMPTS_BEFORE_LOCKOUT}).`;
            pinInput?.focus();
        }
    } finally {
        unlockBusy = false;
    }
}

/**
 * @returns {Promise<void>}
 */
export async function attemptBiometricUnlock() {
    const cfg = loadLockConfig();
    if (!cfg.webauthnCredId) return;
    if (cfg.lockedUntilMs > Date.now()) {
        syncLockScreenState();
        return;
    }
    if (!navigator.credentials?.get) {
        toast('WebAuthn není k dispozici.');
        return;
    }
    try {
        const challenge = globalThis.crypto.getRandomValues(new Uint8Array(32));
        const rpId = window.location.hostname || 'localhost';
        const assertion = await navigator.credentials.get({
            publicKey: {
                challenge,
                rpId,
                allowCredentials: [
                    {
                        type: 'public-key',
                        id: new Uint8Array(fromBase64Url(cfg.webauthnCredId))
                    }
                ],
                userVerification: 'required',
                timeout: 30000
            }
        });
        if (assertion) {
            unlockScreenSuccess();
            toast('Aplikace odemčena biometrií.', 1600);
        }
    } catch {
        const errEl = byId('lock-error-msg');
        if (errEl) errEl.textContent = 'Ověření biometrií bylo zrušeno — zadejte PIN.';
    }
}

/**
 * @returns {void}
 */
export function initAppLock() {
    registerAction('save-pin', setupPinLock);
    registerAction('disable-pin', disablePinLock);
    registerAction('enroll-biometrics', enrollOrToggleBiometrics);
    registerAction('unlock-pin', attemptPinUnlock);
    registerAction('unlock-biometrics', attemptBiometricUnlock);

    byId('lock-pin-input')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            void attemptPinUnlock();
        }
    });

    const cfg = loadLockConfig();
    state.appSettings.pinEnabled = cfg.enabled;
    state.appSettings.webAuthnEnabled = Boolean(cfg.webauthnCredId);
    renderLockSettingsUi();

    const screen = byId('app-lock-screen');
    if (cfg.enabled && screen) {
        screen.classList.remove('hidden');
        setAppBackgroundInert(true);
        syncLockScreenState();
        window.setTimeout(() => byId('lock-pin-input')?.focus(), 40);
    }
}

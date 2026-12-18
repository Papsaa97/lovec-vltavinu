// @ts-check
// Živý kompas v radaru přes DeviceOrientation API (včetně iOS requestPermission & vyhlazení úhlu) (Tier 2)

/**
 * @param {number} deg
 * @returns {number}
 */
export function normalizeDeg(deg) {
    if (!Number.isFinite(deg)) return 0;
    return ((deg % 360) + 360) % 360;
}

/**
 * @returns {'granted' | 'denied' | 'prompt' | 'unsupported'}
 */
export function detectInitialPermissionState() {
    if (typeof window === 'undefined' || typeof window.DeviceOrientationEvent === 'undefined') {
        return 'unsupported';
    }
    const Ctor = /** @type {any} */ (window.DeviceOrientationEvent);
    if (typeof Ctor?.requestPermission === 'function') {
        return 'prompt';
    }
    return 'granted';
}

/**
 * @param {(headingDeg: number | null) => void} [onHeading]
 * @returns {{
 *   startListening: () => void,
 *   stopListening: () => void,
 *   requestAccess: () => Promise<boolean>,
 *   hasPermissionButton: () => boolean,
 *   isActive: () => boolean,
 *   getHeading: () => number | null,
 *   getPermissionState: () => string
 * }}
 */
export function createCompassController(onHeading) {
    /** @type {'granted' | 'denied' | 'prompt' | 'unsupported'} */
    let permState = detectInitialPermissionState();
    /** @type {number | null} */
    let currentHeading = null;
    let listening = false;
    let lastSampleMs = 0;

    /**
     * @param {DeviceOrientationEvent} ev
     * @returns {number | null}
     */
    const extractHeading = (ev) => {
        if (!ev) return null;
        if (typeof ev.webkitCompassHeading === 'number' && Number.isFinite(ev.webkitCompassHeading)) {
            return normalizeDeg(ev.webkitCompassHeading);
        }
        if (ev.absolute === true && typeof ev.alpha === 'number' && Number.isFinite(ev.alpha)) {
            return normalizeDeg(360 - ev.alpha);
        }
        if (ev.type === 'deviceorientationabsolute' && typeof ev.alpha === 'number' && Number.isFinite(ev.alpha)) {
            return normalizeDeg(360 - ev.alpha);
        }
        return null;
    };

    /**
     * @param {Event} event
     * @returns {void}
     */
    const handleOrientation = (event) => {
        if (permState !== 'granted') return;
        const ev = /** @type {DeviceOrientationEvent} */ (event);
        const raw = extractHeading(ev);
        if (raw === null) return;

        const now = Date.now();
        // Plynulé úhlové vyhlazení pouze u rychlého proudu vzorků (< 250 ms), jednotlivé diskrétní změny aplikovat přímo
        if (currentHeading !== null && now - lastSampleMs < 250) {
            const radPrev = (currentHeading * Math.PI) / 180;
            const radNext = (raw * Math.PI) / 180;
            const alpha = 0.55;
            const sin = (1 - alpha) * Math.sin(radPrev) + alpha * Math.sin(radNext);
            const cos = (1 - alpha) * Math.cos(radPrev) + alpha * Math.cos(radNext);
            currentHeading = normalizeDeg((Math.atan2(sin, cos) * 180) / Math.PI);
        } else {
            currentHeading = raw;
        }
        lastSampleMs = now;
        onHeading?.(currentHeading);
    };

    const startListening = () => {
        if (listening || typeof window === 'undefined') return;
        listening = true;
        window.addEventListener('deviceorientationabsolute', handleOrientation, true);
        window.addEventListener('deviceorientation', handleOrientation, true);
    };

    const stopListening = () => {
        if (!listening || typeof window === 'undefined') return;
        listening = false;
        window.removeEventListener('deviceorientationabsolute', handleOrientation, true);
        window.removeEventListener('deviceorientation', handleOrientation, true);
        currentHeading = null;
        lastSampleMs = 0;
        onHeading?.(null);
    };

    /**
     * @returns {Promise<boolean>}
     */
    const requestAccess = async () => {
        if (typeof window === 'undefined' || typeof window.DeviceOrientationEvent === 'undefined') {
            permState = 'unsupported';
            return false;
        }
        const Ctor = /** @type {any} */ (window.DeviceOrientationEvent);
        if (typeof Ctor?.requestPermission === 'function') {
            try {
                const res = await Ctor.requestPermission();
                if (res === 'granted') {
                    permState = 'granted';
                    startListening();
                    return true;
                }
                permState = 'denied';
                stopListening();
                return false;
            } catch {
                permState = 'denied';
                stopListening();
                return false;
            }
        }
        permState = 'granted';
        startListening();
        return true;
    };

    return {
        startListening,
        stopListening,
        requestAccess,
        hasPermissionButton: () => {
            const Ctor = typeof window !== 'undefined' ? /** @type {any} */ (window.DeviceOrientationEvent) : null;
            return Boolean(Ctor && typeof Ctor.requestPermission === 'function');
        },
        isActive: () => permState === 'granted' && currentHeading !== null,
        getHeading: () => (permState === 'granted' ? currentHeading : null),
        getPermissionState: () => permState
    };
}

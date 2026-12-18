// @ts-check
// Haptická odezva přes Web Vibration API (Tier 0)

/**
 * @param {number | number[]} [pattern]
 * @param {boolean} [enabled]
 * @returns {boolean}
 */
export function vibrate(pattern = 25, enabled = true) {
    if (!enabled) return false;
    if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') {
        return false;
    }
    try {
        return navigator.vibrate(pattern);
    } catch {
        return false;
    }
}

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

/** @returns {boolean} iPhone vibrace z webu neumí, tam musí upozornit zvuk. */
export function canVibrate() {
    return typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';
}

/** @type {AudioContext | null} */
let audio = null;

/**
 * Zvuk se smí v prohlížeči odemknout jen při klepnutí, proto se volá přímo z tlačítka.
 * @returns {void}
 */
export function unlockSound() {
    try {
        audio = audio || new AudioContext();
        void audio.resume();
    } catch {
        audio = null;
    }
}

/**
 * Krátká řada tónů.
 * @param {number[]} tones frekvence v Hz
 * @returns {void}
 */
export function chime(tones) {
    if (!audio) return;
    if (audio.state !== 'running') void audio.resume();
    tones.forEach((hz, i) => {
        if (!audio) return;
        const at = audio.currentTime + i * 0.16;
        const osc = audio.createOscillator();
        const gain = audio.createGain();
        osc.frequency.value = hz;
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(0.5, at + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.14);
        osc.connect(gain).connect(audio.destination);
        osc.start(at);
        osc.stop(at + 0.15);
    });
}

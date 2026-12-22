// @ts-check
// Souhlas majitele pole a doporučení „Kam dnes“ pro vlastní místa. Čisté výpočty bez DOM.

/** @type {Record<string, string>} */
export const FIELD_STATUS_LABELS = {
    '': 'Neurčeno',
    zorano: 'Zoráno (ideální)',
    strniste: 'Strniště',
    kukurice: 'Kukuřice',
    repka: 'Řepka / vysoký porost',
    zatravneno: 'Zatravněno / les',
    zastaveno: 'Zastavěno / nedostupné'
};

/**
 * @param {unknown} raw
 * @returns {SiteFieldStatus}
 */
export function normalizeFieldStatus(raw) {
    const s = String(raw ?? '').trim().toLowerCase();
    return /** @type {SiteFieldStatus} */ (Object.hasOwn(FIELD_STATUS_LABELS, s) ? s : '');
}

/**
 * @param {unknown} v
 * @param {number} max
 * @returns {string}
 */
const text = (v, max) => String(v ?? '').trim().slice(0, max);

/**
 * @param {any} raw
 * @returns {FieldConsent | null}
 */
export function sanitizeConsent(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const until = /^\d{4}-\d{2}-\d{2}$/.test(String(raw.until)) && Number.isFinite(Date.parse(raw.until)) ? String(raw.until) : '';
    /** @type {FieldConsent} */
    const consent = {
        granted: raw.granted === true,
        owner: text(raw.owner, 80),
        contact: text(raw.contact, 80),
        until,
        note: text(raw.note, 300)
    };
    return consent.granted || consent.owner || consent.contact || consent.until || consent.note ? consent : null;
}

/**
 * Nepovinné údaje pole, které se ukládají jen vyplněné.
 * @param {any} raw
 * @returns {{ consent?: FieldConsent, fieldStatus?: SiteFieldStatus }}
 */
export function sanitizeFieldExtras(raw) {
    const consent = sanitizeConsent(raw?.consent);
    const fieldStatus = normalizeFieldStatus(raw?.fieldStatus);
    return { ...(consent ? { consent } : {}), ...(fieldStatus ? { fieldStatus } : {}) };
}

/**
 * @param {FieldConsent | null | undefined} consent
 * @param {number} [now]
 * @returns {{ state: 'none' | 'valid' | 'expiring' | 'expired', label: string }}
 */
export function consentStatus(consent, now = Date.now()) {
    if (!consent?.granted) return { state: 'none', label: 'Souhlas nezapsaný' };
    if (!consent.until) return { state: 'valid', label: 'Souhlas bez omezení' };
    // Platí do konce uvedeného dne místního času.
    const [y, m, d] = consent.until.split('-').map(Number);
    const end = new Date(y, m - 1, d + 1).getTime();
    const day = new Date(y, m - 1, d).toLocaleDateString('cs-CZ', { day: 'numeric', month: 'numeric', year: 'numeric' });
    if (now >= end) return { state: 'expired', label: `Souhlas prošel ${day}` };
    if (end - now <= 14 * 86400000) return { state: 'expiring', label: `Souhlas končí ${day}` };
    return { state: 'valid', label: `Souhlas do ${day}` };
}

/**
 * @param {unknown} text datum ve tvaru „22. 12. 2026“
 * @returns {number} 0, když to datum není
 */
export function parseCzechDate(text) {
    const m = String(text ?? '').match(/^(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})$/);
    return m ? new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1])).getTime() : 0;
}

/** @type {Record<string, { points: number, reason: string }>} */
const WEATHER_POINTS = {
    ideal: { points: 40, reason: 'omyté deštěm' },
    moderate: { points: 25, reason: 'nedávno pršelo' },
    upcoming: { points: 10, reason: 'blíží se déšť' },
    raining: { points: 5, reason: 'právě prší' },
    dry: { points: 0, reason: 'dlouho nepršelo' }
};

/** @type {Record<string, { points: number, reason: string }>} */
const STATUS_POINTS = {
    zorano: { points: 25, reason: 'zorané' },
    strniste: { points: 10, reason: 'strniště' },
    kukurice: { points: -15, reason: 'kukuřice' },
    repka: { points: -25, reason: 'vysoký porost' },
    zatravneno: { points: -15, reason: 'zatravněné' }
};

/**
 * Ohodnotí jedno místo a ke každému bodu řekne proč.
 * @param {PlaceFacts} place
 * @param {WeatherAnalysis | null} weather
 * @param {number} [now]
 * @returns {{ score: number, reasons: { text: string, good: boolean }[] }}
 */
export function scorePlace(place, weather, now = Date.now()) {
    let score = 0;
    /** @type {{ text: string, good: boolean }[]} */
    const reasons = [];
    /** @param {number} points @param {string} reason */
    const add = (points, reason) => {
        score += points;
        reasons.push({ text: reason, good: points > 0 });
    };

    if (weather) {
        const w = WEATHER_POINTS[weather.rating] || WEATHER_POINTS.dry;
        add(w.points, weather.rain72h > 0 && w.points >= 25 ? `${w.reason} (${weather.rain72h} mm)` : w.reason);
        if (weather.frostRisk24h && (weather.currentTemp ?? 5) <= 1) add(-30, 'půda může být zmrzlá');
    }
    const st = STATUS_POINTS[place.status];
    if (st) add(st.points, st.reason);
    if (place.findsCount > 0) {
        const n = place.findsCount;
        add(Math.min(20, 5 + n * 3), `${n} ${n === 1 ? 'nález' : (n < 5 ? 'nálezy' : 'nálezů')}`);
    }
    if (place.rating > 0) add(place.rating * 3, `${place.rating}★`);
    if (place.lastVisitAt) {
        const days = Math.floor((now - place.lastVisitAt) / 86400000);
        if (days < 3) add(-10, days <= 0 ? 'byl jsi tu dnes' : 'byl jsi tu před pár dny');
        else if (days >= 30) add(8, `${days} dní bez návštěvy`);
    }
    if (place.consentState === 'expired') add(-15, 'souhlas prošel');
    return { score, reasons };
}

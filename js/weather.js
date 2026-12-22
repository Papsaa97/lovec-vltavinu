// @ts-check
// Srážkový pomocník „Po dešti“, rozšířené polní podmínky, přehled 5 oblastí & 7denní LRU keš (Tier 1)

import { STORAGE_WEATHER_CACHE } from './data.js';
import { isValidCoord } from './geo.js';

const MEMORY_CACHE_TTL_MS = 5 * 60 * 1000;
export const WEATHER_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const WEATHER_CACHE_MAX_ENTRIES = 30;

/** @type {ReadonlyArray<{ key: RegionKey, label: string, siteType: SiteType, lat: number, lng: number }>} */
export const CANONICAL_WEATHER_REGIONS = [
    { key: 'besednice', label: 'Besednicko', siteType: 'danger', lat: 48.7945, lng: 14.5530 },
    { key: 'chlum', label: 'Chlumsko', siteType: 'safe', lat: 48.8180, lng: 14.5620 },
    { key: 'west', label: 'Vrábče (Západ)', siteType: 'west', lat: 48.9120, lng: 14.3750 },
    { key: 'moravia', label: 'Morava', siteType: 'moravia', lat: 49.2020, lng: 15.8950 },
    { key: 'rare', label: 'Vodňansko', siteType: 'rare', lat: 49.1350, lng: 14.2550 }
];

/** @type {Map<string, { ts: number, data: WeatherAnalysis }>} */
const memoryCache = new Map();

/**
 * @param {number} lat
 * @param {number} lng
 * @returns {string}
 */
export function buildWeatherCacheKey(lat, lng) {
    return `${Number(lat).toFixed(3)},${Number(lng).toFixed(3)}`;
}

/**
 * @returns {Record<string, { ts: number, data: WeatherAnalysis }>}
 */
function readAllPersistedWeather() {
    if (typeof localStorage === 'undefined') return {};
    try {
        const raw = localStorage.getItem(STORAGE_WEATHER_CACHE);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
        return parsed;
    } catch {
        return {};
    }
}

/**
 * @param {Record<string, { ts: number, data: WeatherAnalysis }>} mapObj
 * @returns {void}
 */
function writeAllPersistedWeather(mapObj) {
    if (typeof localStorage === 'undefined') return;
    try {
        localStorage.setItem(STORAGE_WEATHER_CACHE, JSON.stringify(mapObj));
    } catch {
        // Ignorovat plné localStorage
    }
}

/**
 * @param {any} entry
 * @returns {number}
 */
function extractEntryTs(entry) {
    if (!entry || typeof entry !== 'object') return 0;
    for (const k of ['ts', 'timestamp', 'cachedAt', 'updatedAt', 'fetchedAt']) {
        const n = Number(entry[k]);
        if (Number.isFinite(n) && n > 0) return n;
    }
    return 0;
}

/**
 * @param {string} key
 * @param {WeatherAnalysis} data
 * @param {number} [nowMs]
 * @returns {void}
 */
export function writePersistedWeather(key, data, nowMs = Date.now()) {
    const store = readAllPersistedWeather();
    if (Object.hasOwn(store, key)) {
        delete store[key];
    }
    store[key] = { ts: nowMs, data };
    const keys = Object.keys(store);
    while (keys.length > WEATHER_CACHE_MAX_ENTRIES) {
        const oldest = keys.shift();
        if (oldest) delete store[oldest];
    }
    writeAllPersistedWeather(store);
}

/**
 * @param {string} key
 * @param {number} [nowMs]
 * @returns {{ stale: boolean, ts: number, data: WeatherAnalysis | null } | null}
 */
export function readPersistedWeather(key, nowMs = Date.now()) {
    const store = readAllPersistedWeather();
    if (!Object.hasOwn(store, key)) return null;
    const entry = store[key];
    const ts = extractEntryTs(entry);
    if (!entry || !entry.data || typeof entry.data !== 'object' || !ts || (nowMs - ts > WEATHER_CACHE_TTL_MS)) {
        delete store[key];
        writeAllPersistedWeather(store);
        return { stale: true, ts, data: null };
    }
    // LRU touch – posunout na konec
    delete store[key];
    store[key] = { ts, data: entry.data };
    writeAllPersistedWeather(store);
    return { stale: false, ts, data: entry.data };
}

/**
 * @param {number} sunsetMs
 * @param {number} refMs
 * @returns {string}
 */
function formatDaylightCountdown(sunsetMs, refMs) {
    if (!Number.isFinite(sunsetMs) || !Number.isFinite(refMs)) return '';
    const diffMs = sunsetMs - refMs;
    if (diffMs <= 0) return 'Po západu slunce';
    const totalMin = Math.round(diffMs / 60000);
    const hrs = Math.floor(totalMin / 60);
    const mins = totalMin % 60;
    if (hrs <= 0) return `Zbývá ${mins} min světla`;
    return `Zbývá ${hrs} h ${mins} min světla`;
}

/**
 * @param {any} payload
 * @param {string | null} [nowIso]
 * @returns {WeatherAnalysis | null}
 */
export function analyzeHourlyPrecipitation(payload, nowIso = null) {
    if (!payload || typeof payload !== 'object' || !payload.hourly) return null;
    const times = payload.hourly.time;
    const precip = payload.hourly.precipitation;
    if (!Array.isArray(times) || !Array.isArray(precip) || times.length !== precip.length || !times.length) {
        return null;
    }

    const refTimeMs = nowIso
        ? new Date(nowIso).getTime()
        : (payload.current?.time ? new Date(payload.current.time).getTime() : Date.now());

    // Najít index aktuální hodiny (poslední hodina <= refTimeMs)
    let nowIdx = 0;
    for (let i = 0; i < times.length; i++) {
        const t = new Date(times[i]).getTime();
        if (Number.isFinite(t) && t <= refTimeMs) {
            nowIdx = i;
        }
    }

    /**
     * @param {number} fromIdx
     * @param {number} toIdxInclusive
     * @returns {number}
     */
    const sumRange = (fromIdx, toIdxInclusive) => {
        let sum = 0;
        const start = Math.max(0, fromIdx);
        const end = Math.min(precip.length - 1, toIdxInclusive);
        for (let i = start; i <= end; i++) {
            const val = Number(precip[i]);
            if (Number.isFinite(val) && val > 0) sum += val;
        }
        return Math.round(sum * 10) / 10;
    };

    const rain24h = sumRange(nowIdx - 23, nowIdx);
    const rain72h = sumRange(nowIdx - 71, nowIdx);
    const forecast24h = sumRange(nowIdx + 1, nowIdx + 24);

    /** @type {number | null} */
    let hoursSinceRain = null;
    for (let i = nowIdx; i >= 0; i--) {
        if (Number(precip[i]) >= 0.4) {
            hoursSinceRain = nowIdx - i;
            break;
        }
    }

    const currentTemp = Number.isFinite(Number(payload.current?.temperature_2m))
        ? Math.round(Number(payload.current.temperature_2m) * 10) / 10
        : null;
    const currentRain = Number.isFinite(Number(payload.current?.precipitation))
        ? Number(payload.current.precipitation)
        : 0;

    // Teplota půdy a riziko promrzlé země za posledních 24 h (bez falešného poplachu u v3 payloadů)
    const soilArr = Array.isArray(payload.hourly.soil_temperature_0cm)
        ? payload.hourly.soil_temperature_0cm
        : (Array.isArray(payload.hourly.soil_temperature_0_to_7cm) ? payload.hourly.soil_temperature_0_to_7cm : null);
    const airArr = Array.isArray(payload.hourly.temperature_2m) ? payload.hourly.temperature_2m : null;

    /** @type {number | null} */
    let soilTemp0cm = null;
    if (soilArr && soilArr[nowIdx] !== null && soilArr[nowIdx] !== undefined && Number.isFinite(Number(soilArr[nowIdx]))) {
        soilTemp0cm = Math.round(Number(soilArr[nowIdx]) * 10) / 10;
    }

    let frostRisk24h = false;
    const lookbackStart = Math.max(0, nowIdx - 23);
    for (let i = lookbackStart; i <= nowIdx; i++) {
        const st = soilArr && soilArr[i] !== null && soilArr[i] !== undefined ? Number(soilArr[i]) : NaN;
        const at = airArr && airArr[i] !== null && airArr[i] !== undefined ? Number(airArr[i]) : NaN;
        if ((Number.isFinite(st) && st <= 0) || (Number.isFinite(at) && at <= 0)) {
            frostRisk24h = true;
            break;
        }
    }

    // Sluneční svit za posledních 24 hodin (v sekundách -> hodiny)
    /** @type {number | null} */
    let sunshineHours24h = null;
    const sunHourly = Array.isArray(payload.hourly.sunshine_duration) ? payload.hourly.sunshine_duration : null;
    if (sunHourly) {
        let totalSec = 0;
        let hasValid = false;
        for (let i = lookbackStart; i <= nowIdx; i++) {
            const v = Number(sunHourly[i]);
            if (Number.isFinite(v) && v >= 0) {
                totalSec += v;
                hasValid = true;
            }
        }
        if (hasValid) {
            sunshineHours24h = Math.round((totalSec / 3600) * 10) / 10;
        }
    } else if (Array.isArray(payload.daily?.sunshine_duration)) {
        const dIdx = Math.min(payload.daily.sunshine_duration.length - 1, 3);
        const v = Number(payload.daily.sunshine_duration[dIdx]);
        if (Number.isFinite(v) && v >= 0) {
            sunshineHours24h = Math.round((v / 3600) * 10) / 10;
        }
    }

    // Východ / západ slunce a odpočet denního světla
    /** @type {string | null} */
    let sunriseIso = null;
    /** @type {string | null} */
    let sunsetIso = null;
    /** @type {string | null} */
    let daylightText = null;

    if (Array.isArray(payload.daily?.sunset) && payload.daily.sunset.length) {
        const sunrises = Array.isArray(payload.daily.sunrise) ? payload.daily.sunrise : [];
        const sunsets = payload.daily.sunset;
        const refDateStr = new Date(refTimeMs).toISOString().slice(0, 10);
        let matchIdx = -1;

        if (Array.isArray(payload.daily.time)) {
            matchIdx = payload.daily.time.findIndex((/** @type {string} */ d) => String(d).slice(0, 10) === refDateStr);
        }
        if (matchIdx === -1) {
            // Najít západ nejbližší dnešnímu dnu
            for (let i = 0; i < sunsets.length; i++) {
                const ms = new Date(sunsets[i]).getTime();
                if (Number.isFinite(ms) && ms >= refTimeMs - 12 * 3600 * 1000 && ms <= refTimeMs + 18 * 3600 * 1000) {
                    matchIdx = i;
                    break;
                }
            }
        }
        if (matchIdx === -1) matchIdx = Math.min(sunsets.length - 1, 3);

        sunsetIso = typeof sunsets[matchIdx] === 'string' ? sunsets[matchIdx] : null;
        sunriseIso = typeof sunrises[matchIdx] === 'string' ? sunrises[matchIdx] : null;
        if (sunsetIso) {
            const ssMs = new Date(sunsetIso).getTime();
            if (Number.isFinite(ssMs)) {
                daylightText = formatDaylightCountdown(ssMs, refTimeMs);
            }
        }
    }

    /** @type {WeatherRating} */
    let rating = 'dry';
    let label = 'Sucho';
    let tip = 'Za poslední 3 dny téměř nepršelo – oranice může být zaprášená.';

    if (currentRain >= 2.0) {
        rating = 'raining';
        label = 'Právě prší';
        tip = 'Vydatný déšť právě omývá terén – ideální vyrazit hned po přeháňce.';
    } else if (rain72h >= 8 || rain24h >= 4) {
        rating = 'ideal';
        label = 'Ideální po dešti';
        tip = 'Půda je čerstvě omytá deštěm – vltavíny na povrchu se budou lesknout.';
    } else if (rain72h >= 2) {
        rating = 'moderate';
        label = 'Mírně vlhko';
        tip = 'V posledních dnech lehce sprchlo, prach na poli je částečně smytý.';
    } else if (forecast24h >= 4) {
        rating = 'upcoming';
        label = 'Blíží se déšť';
        tip = `Zatím sucho, ale v dalších 24 h má spadnout ~${forecast24h} mm srážek.`;
    }

    return {
        rain24h,
        rain72h,
        forecast24h,
        hoursSinceRain,
        currentTemp,
        rating,
        label,
        tip,
        soilTemp0cm,
        frostRisk24h,
        sunshineHours24h,
        sunriseIso,
        sunsetIso,
        daylightText
    };
}

/**
 * @param {number} ts
 * @returns {string}
 */
export function formatWeatherCacheBadgeDate(ts) {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
    return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}. ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * @param {number} lat
 * @param {number} lng
 * @param {typeof globalThis.fetch} [fetchImpl]
 * @returns {Promise<WeatherResult>}
 */
export async function fetchSiteWeather(lat, lng, fetchImpl = globalThis.fetch) {
    if (!isValidCoord(lat, lng)) return { status: 'error' };
    const key = buildWeatherCacheKey(lat, lng);

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        const persisted = readPersistedWeather(key);
        if (persisted && !persisted.stale && persisted.data) {
            return { status: 'ok', data: persisted.data, cached: true, cachedAt: persisted.ts };
        }
        return { status: 'offline', stale: Boolean(persisted?.stale) };
    }

    const mem = memoryCache.get(key);
    if (mem && Date.now() - mem.ts < MEMORY_CACHE_TTL_MS) {
        return { status: 'ok', data: mem.data, cached: false };
    }

    const url =
        `https://api.open-meteo.com/v1/forecast?latitude=${Number(lat).toFixed(4)}&longitude=${Number(lng).toFixed(4)}` +
        `&hourly=precipitation,temperature_2m,soil_temperature_0cm,sunshine_duration` +
        `&daily=sunrise,sunset,sunshine_duration&current=temperature_2m,precipitation` +
        `&past_days=3&forecast_days=2&timezone=auto`;

    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5500);
        const res = await fetchImpl(url, { signal: controller.signal });
        clearTimeout(timer);
        if (!res || !res.ok) {
            const persisted = readPersistedWeather(key);
            if (persisted && !persisted.stale && persisted.data) {
                return { status: 'ok', data: persisted.data, cached: true, cachedAt: persisted.ts };
            }
            return { status: 'offline', stale: Boolean(persisted?.stale) };
        }
        const json = await res.json();
        const analyzed = analyzeHourlyPrecipitation(json);
        if (!analyzed) return { status: 'error' };
        const now = Date.now();
        memoryCache.set(key, { ts: now, data: analyzed });
        writePersistedWeather(key, analyzed, now);
        return { status: 'ok', data: analyzed, cached: false };
    } catch {
        const persisted = readPersistedWeather(key);
        if (persisted && !persisted.stale && persisted.data) {
            return { status: 'ok', data: persisted.data, cached: true, cachedAt: persisted.ts };
        }
        return { status: 'offline', stale: Boolean(persisted?.stale) };
    }
}

/**
 * Jeden dotaz na předpověď pro víc bodů najednou.
 * @param {ReadonlyArray<{ lat: number, lng: number }>} points
 * @param {typeof globalThis.fetch} fetchImpl
 * @returns {Promise<any[] | null>} null, když se předpověď nepodařila načíst
 */
async function requestForecasts(points, fetchImpl) {
    const url =
        `https://api.open-meteo.com/v1/forecast?latitude=${points.map((p) => p.lat.toFixed(4)).join(',')}&longitude=${points.map((p) => p.lng.toFixed(4)).join(',')}` +
        `&hourly=precipitation,temperature_2m,soil_temperature_0cm,sunshine_duration` +
        `&daily=sunrise,sunset,sunshine_duration&current=temperature_2m,precipitation` +
        `&past_days=3&forecast_days=2&timezone=auto`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5500);
    try {
        const res = await fetchImpl(url, { signal: controller.signal });
        if (!res || !res.ok) return null;
        const json = await res.json();
        return Array.isArray(json) ? json : [json];
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

/** Souřadnice se pro počasí zaokrouhlí na zhruba 5 km: předpověď je stejná a přesné místo pole se nikam neposílá. */
const WEATHER_GRID_DEG = 0.05;
const BATCH_FRESH_MS = 30 * 60 * 1000;
/** Hodnocení deště starší než den už o dnešku nic neříká. */
const BATCH_USABLE_MS = 24 * 60 * 60 * 1000;

/**
 * Počasí pro libovolná místa, ve stejném pořadí jako na vstupu.
 * @param {ReadonlyArray<{ lat: number, lng: number }>} places
 * @param {typeof globalThis.fetch} [fetchImpl]
 * @returns {Promise<{ byPoint: (WeatherAnalysis | null)[], offline: boolean }>}
 */
export async function fetchWeatherBatch(places, fetchImpl = globalThis.fetch) {
    const now = Date.now();
    const cells = places.map((p) => {
        const lat = Math.round(p.lat / WEATHER_GRID_DEG) * WEATHER_GRID_DEG;
        const lng = Math.round(p.lng / WEATHER_GRID_DEG) * WEATHER_GRID_DEG;
        return { key: buildWeatherCacheKey(lat, lng), lat, lng };
    });
    /** @type {Map<string, WeatherAnalysis | null>} */
    const results = new Map();
    /** @type {typeof cells} */
    const wanted = [];
    for (const cell of cells) {
        if (results.has(cell.key)) continue;
        const saved = readPersistedWeather(cell.key, now);
        const age = saved?.data ? now - saved.ts : Infinity;
        results.set(cell.key, saved?.data && age < BATCH_USABLE_MS ? saved.data : null);
        if (age > BATCH_FRESH_MS) wanted.push(cell);
    }

    let offline = false;
    if (wanted.length) {
        const arr = typeof navigator !== 'undefined' && navigator.onLine === false ? null : await requestForecasts(wanted, fetchImpl);
        offline = !arr;
        wanted.forEach((cell, i) => {
            const analysis = arr?.[i] ? analyzeHourlyPrecipitation(arr[i]) : null;
            if (!analysis) return;
            results.set(cell.key, analysis);
            writePersistedWeather(cell.key, analysis, now);
        });
    }
    return { byPoint: cells.map((c) => results.get(c.key) ?? null), offline };
}

/**
 * Dávkové načtení srážek pro 5 hlavních českých a moravských vltavínových oblastí („Kam dnes vyrazit po dešti?“).
 * @param {typeof globalThis.fetch} [fetchImpl]
 * @returns {Promise<{ rows: WeatherRegionRow[], offline: boolean }>}
 */
export async function fetchBatchWeatherRegions(fetchImpl = globalThis.fetch) {
    /**
     * @returns {{ rows: WeatherRegionRow[], offline: boolean }}
     */
    const readFallback = () => {
        const rows = CANONICAL_WEATHER_REGIONS.map((reg) => {
            const p = readPersistedWeather(buildWeatherCacheKey(reg.lat, reg.lng));
            return {
                key: reg.key,
                label: reg.label,
                lat: reg.lat,
                lng: reg.lng,
                analysis: p && !p.stale && p.data ? p.data : null
            };
        });
        rows.sort((a, b) => (b.analysis?.rain72h ?? -1) - (a.analysis?.rain72h ?? -1));
        return { rows, offline: true };
    };

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return readFallback();
    }

    const arr = await requestForecasts(CANONICAL_WEATHER_REGIONS, fetchImpl);
    if (!arr) return readFallback();
    const now = Date.now();
    /** @type {WeatherRegionRow[]} */
    const rows = CANONICAL_WEATHER_REGIONS.map((reg, idx) => {
        const payload = arr[idx] ?? null;
        const analysis = payload ? analyzeHourlyPrecipitation(payload) : null;
        const key = buildWeatherCacheKey(reg.lat, reg.lng);
        if (analysis) {
            writePersistedWeather(key, analysis, now);
        }
        return {
            key: reg.key,
            label: reg.label,
            lat: reg.lat,
            lng: reg.lng,
            analysis
        };
    });
    rows.sort((a, b) => (b.analysis?.rain72h ?? -1) - (a.analysis?.rain72h ?? -1));
    return { rows, offline: false };
}

// Srážkový pomocník „Po dešti“ (Open-Meteo API bez API klíče + čistý offline fallback)

import { isValidCoord } from './geo.js';

const WEATHER_CACHE_TTL_MS = 15 * 60 * 1000;
const memoryCache = new Map();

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
        tip
    };
}

export async function fetchSiteWeather(lat, lng, fetchImpl = globalThis.fetch) {
    if (!isValidCoord(lat, lng)) return { status: 'error' };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return { status: 'offline' };
    }

    const key = `${Number(lat).toFixed(2)},${Number(lng).toFixed(2)}`;
    const cached = memoryCache.get(key);
    if (cached && Date.now() - cached.ts < WEATHER_CACHE_TTL_MS) {
        return { status: 'ok', data: cached.data, cached: true };
    }

    const url = `https://api.open-meteo.com/v1/forecast?latitude=${Number(lat).toFixed(4)}&longitude=${Number(lng).toFixed(4)}&hourly=precipitation&current=temperature_2m,precipitation&past_days=3&forecast_days=2&timezone=auto`;

    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5500);
        const res = await fetchImpl(url, { signal: controller.signal });
        clearTimeout(timer);
        if (!res || !res.ok) return { status: 'offline' };
        const json = await res.json();
        const analyzed = analyzeHourlyPrecipitation(json);
        if (!analyzed) return { status: 'error' };
        memoryCache.set(key, { ts: Date.now(), data: analyzed });
        return { status: 'ok', data: analyzed, cached: false };
    } catch {
        return { status: 'offline' };
    }
}

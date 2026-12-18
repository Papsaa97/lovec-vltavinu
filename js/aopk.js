// @ts-check
// Detekce chráněných území AOPK ČR: offline gzip polygon bundle + online ArcGIS /identify (Tier 2)

import { isValidCoord, pointInPolygon } from './geo.js';

const AOPK_BUNDLE_URL = './assets/data/aopk-protected.json.gz';
const AOPK_IDENTIFY_URL = 'https://gis.nature.cz/arcgis/rest/services/UzemniOchrana/ChranUzemi/MapServer/identify';

/** @type {Record<string, number>} */
const CATEGORY_RANK = {
    NP: 7,
    NPR: 6,
    NPP: 5,
    PR: 4,
    PP: 3,
    CHKO: 2,
    OP: 1
};

const STRICT_CATEGORIES = new Set(['NP', 'NPR', 'NPP', 'PR', 'PP']);

/** @type {Promise<AopkArea[]> | null} */
let offlineAreasPromise = null;

/**
 * @param {string} kat
 * @returns {'strict' | 'warn' | 'info'}
 */
export function getAopkSeverity(kat) {
    const k = String(kat || '').trim().toUpperCase();
    if (STRICT_CATEGORIES.has(k)) return 'strict';
    if (k === 'CHKO' || k === 'OP' || k.startsWith('OP ')) return 'warn';
    return 'info';
}

/**
 * @param {string} kat
 * @returns {number}
 */
export function getAopkRank(kat) {
    const k = String(kat || '').trim().toUpperCase();
    if (Object.hasOwn(CATEGORY_RANK, k)) return CATEGORY_RANK[k];
    if (k.startsWith('OP')) return CATEGORY_RANK.OP;
    return 0;
}

/**
 * @param {typeof globalThis.fetch} [fetchImpl]
 * @returns {Promise<AopkArea[]>}
 */
export async function loadOfflineAopkData(fetchImpl = globalThis.fetch) {
    if (offlineAreasPromise) return offlineAreasPromise;
    offlineAreasPromise = (async () => {
        if (typeof fetchImpl !== 'function') return [];
        try {
            const res = await fetchImpl(AOPK_BUNDLE_URL);
            if (!res || !res.ok) throw new Error(`HTTP ${res?.status || 0}`);
            /** @type {any} */
            let payload;
            if (res.body && typeof DecompressionStream !== 'undefined') {
                const decompressed = res.body.pipeThrough(new DecompressionStream('gzip'));
                payload = await new Response(decompressed).json();
            } else {
                payload = await res.json();
            }
            const areas = Array.isArray(payload)
                ? payload
                : (Array.isArray(payload?.areas) ? payload.areas : []);
            return areas;
        } catch {
            offlineAreasPromise = null;
            return [];
        }
    })();
    return offlineAreasPromise;
}

/**
 * @param {number} lat
 * @param {number} lng
 * @param {AopkArea[] | null} [areasOverride]
 * @returns {Promise<AopkHit[]>}
 */
export async function findOfflineProtectedAreas(lat, lng, areasOverride = null) {
    if (!isValidCoord(lat, lng)) return [];
    const areas = Array.isArray(areasOverride) ? areasOverride : await loadOfflineAopkData();
    if (!areas.length) return [];

    const la = Number(lat);
    const ln = Number(lng);
    /** @type {AopkHit[]} */
    const hits = [];

    for (const a of areas) {
        if (!a) continue;
        const bbox = a.b || a.bbox;
        if (Array.isArray(bbox) && bbox.length === 4) {
            if (la < bbox[0] || la > bbox[2] || ln < bbox[1] || ln > bbox[3]) continue;
        }
        const geom = a.p || a.rings;
        if (!geom) continue;
        if (!pointInPolygon(la, ln, geom, false)) continue;

        const kat = String(a.k || a.kat || '').trim();
        const nazev = String(a.n || a.nazev || '').trim();
        if (!kat || !nazev) continue;

        const kodVal = a.c ?? a.kod;
        const kod = kodVal !== undefined && kodVal !== null ? String(kodVal) : undefined;
        const layerNum = Number(a.l);
        const tier = a.tier || (layerNum === 3 ? 'vzchu' : 'mzchu');
        const url = a.url || (kod
            ? `https://drusop.aopk.gov.cz/ost/chrobjekty/zchru/index.php?${tier === 'vzchu' ? 'VZCHU' : 'MZCHU'}&SHOW_ONE=1&CIS=${encodeURIComponent(kod)}`
            : undefined);

        hits.push({
            kod,
            kat,
            nazev,
            tier,
            url,
            source: 'offline',
            severity: getAopkSeverity(kat)
        });
    }

    return sortAndDedupeAopkHits(hits);
}

/**
 * @param {number} lat
 * @param {number} lng
 * @param {typeof globalThis.fetch} [fetchImpl]
 * @returns {Promise<AopkHit[]>}
 */
export async function identifyOnlineProtectedAreas(lat, lng, fetchImpl = globalThis.fetch) {
    if (!isValidCoord(lat, lng)) return [];
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return [];
    if (typeof fetchImpl !== 'function') return [];

    const la = Number(lat);
    const ln = Number(lng);
    const params = new URLSearchParams({
        geometry: `${ln},${la}`,
        geometryType: 'esriGeometryPoint',
        sr: '4326',
        layers: 'all:0,1,3',
        tolerance: '0',
        mapExtent: `${ln - 0.02},${la - 0.02},${ln + 0.02},${la + 0.02}`,
        imageDisplay: '200,200,96',
        returnGeometry: 'false',
        f: 'json'
    });

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 4500) : null;

    try {
        const res = await fetchImpl(`${AOPK_IDENTIFY_URL}?${params.toString()}`, {
            signal: controller?.signal
        });
        if (!res || !res.ok) return [];
        const json = await res.json();
        if (!json || json.error || !Array.isArray(json.results)) return [];

        /** @type {AopkHit[]} */
        const hits = [];
        for (const r of json.results) {
            const attrs = r?.attributes || {};
            const rawKat = String(attrs.KAT || attrs.KATEGORIE || r?.value || '').trim();
            const nazev = String(attrs.NAZEV || '').trim();
            if (!rawKat && !nazev) continue;

            const isOp = Number(r?.layerId) === 1;
            const kat = isOp ? 'OP' : rawKat;
            const tier = isOp ? 'op' : (Number(r?.layerId) === 3 ? 'vzchu' : 'mzchu');
            const kod = attrs.KOD ? String(attrs.KOD).trim() : undefined;
            const url = typeof attrs.URL_USOP === 'string' && attrs.URL_USOP.startsWith('https://')
                ? attrs.URL_USOP
                : undefined;

            hits.push({
                kod,
                kat: kat || 'ZCHÚ',
                nazev: nazev || 'Chráněné území',
                tier,
                zona: isOp && rawKat ? `OP ${rawKat}` : undefined,
                url,
                source: 'online',
                severity: isOp ? 'warn' : getAopkSeverity(kat)
            });
        }
        return sortAndDedupeAopkHits(hits);
    } catch {
        return [];
    } finally {
        if (timer !== null) clearTimeout(timer);
    }
}

/**
 * @param {AopkHit[]} hits
 * @returns {AopkHit[]}
 */
export function sortAndDedupeAopkHits(hits) {
    /** @type {Map<string, AopkHit>} */
    const map = new Map();
    for (const h of hits) {
        if (!h) continue;
        const key = `${h.kat.toUpperCase()}|${h.nazev.toLowerCase()}`;
        const existing = map.get(key);
        if (!existing || (existing.source === 'offline' && h.source === 'online')) {
            map.set(key, h);
        }
    }
    return Array.from(map.values()).sort(
        (a, b) => getAopkRank(b.kat) - getAopkRank(a.kat) || a.nazev.localeCompare(b.nazev, 'cs')
    );
}

/**
 * @param {number} lat
 * @param {number} lng
 * @param {{
 *   offlineOnly?: boolean,
 *   fetchImpl?: typeof globalThis.fetch,
 *   areasOverride?: AopkArea[] | null,
 *   onOfflineHits?: (hits: AopkHit[]) => void
 * }} [options]
 * @returns {Promise<AopkHit[]>}
 */
export async function checkProtectedAreas(lat, lng, options = {}) {
    if (!isValidCoord(lat, lng)) return [];
    const offlinePromise = findOfflineProtectedAreas(lat, lng, options.areasOverride ?? null).then((offlineHits) => {
        if (typeof options.onOfflineHits === 'function') {
            try {
                options.onOfflineHits(offlineHits);
            } catch {
                // Ignorovat chybu v callbacku
            }
        }
        return offlineHits;
    });
    const onlinePromise = options.offlineOnly
        ? Promise.resolve(/** @type {AopkHit[]} */ ([]))
        : identifyOnlineProtectedAreas(lat, lng, options.fetchImpl);

    const [offlineHits, onlineHits] = await Promise.all([offlinePromise, onlinePromise]);
    return sortAndDedupeAopkHits([...offlineHits, ...onlineHits]);
}

/**
 * @param {AopkHit} hit
 * @returns {string}
 */
export function describeAopkLegalNotice(hit) {
    const k = String(hit.kat || '').toUpperCase();
    if (k === 'NP' || k === 'NPR') {
        return 'Přísný režim ochrany (zákon č. 114/1992 Sb.): zákaz vstupu mimo vyznačené cesty, zákaz narušování půdního krytu a sběru přírodnin.';
    }
    if (k === 'NPP' || k === 'PR' || k === 'PP') {
        return 'Zvláště chráněné území (zákon č. 114/1992 Sb.): zákaz kopání, přemisťování zeminy a poškozování přírodního stavu lokality.';
    }
    if (k === 'CHKO') {
        return 'Chráněná krajinná oblast: dodržujte ochranné podmínky zón CHKO, zákaz vjezdu mimo komunikace a kopání sond.';
    }
    return 'Ochranné pásmo zvláště chráněného území: respektujte místní omezení vstupu a zákaz zásahů do terénu.';
}

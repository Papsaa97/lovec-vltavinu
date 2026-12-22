// @ts-check
// „Moje místa dnes“ na úvodní obrazovce: pořadí vlastních polí a lokalit podle deště, stavu, nálezů a návštěv

import { consentStatus, parseCzechDate, scorePlace } from './fields.js';
import { haversineDistance, isValidCoord, limitVertices, pointInRing } from './geo.js';
import { esc } from './io.js';
import { byId, callAction, on, registerAction, state } from './state.js';
import { fetchWeatherBatch } from './weather.js';

const SHOWN = 5;
/** Víc míst se podle počasí neporovnává; přednost mají ta, která vycházejí nejlíp i bez něj. */
const MAX_COMPARED = 20;
const MAX_POINTS_PER_TRACK = 300;
/** Strop na práci s velkým importem: co se nestihne, se bere jako místo bez návštěv a nálezů. */
const MAX_WORK = 8000000;
const SITE_RADIUS_M = 300;
const SKIP_CATEGORY = 'Přírodní rezervace / zákaz';

let renderSeq = 0;
/** @type {number | null} */
let timer = null;

/**
 * Obdélník kolem bodů s rezervou zhruba 300 m, aby se zbytečně neporovnávalo každé pole s každou stopou.
 * @param {ReadonlyArray<ArrayLike<number>>} points
 * @returns {{ s: number, n: number, w: number, e: number }}
 */
function boxAround(points) {
    const box = { s: Infinity, n: -Infinity, w: Infinity, e: -Infinity };
    for (const p of points) {
        box.s = Math.min(box.s, p[0]);
        box.n = Math.max(box.n, p[0]);
        box.w = Math.min(box.w, p[1]);
        box.e = Math.max(box.e, p[1]);
    }
    return { s: box.s - 0.003, n: box.n + 0.003, w: box.w - 0.005, e: box.e + 0.005 };
}

/**
 * Vlastní pole, soukromé lokality a veřejné lokality, ke kterým si člověk něco zapsal.
 * @returns {PlaceFacts[]}
 */
export function collectPlaces() {
    const tracks = state.tracks.filter((t) => t.source !== 'group').map((t) => {
        const step = Math.max(1, Math.ceil(t.points.length / MAX_POINTS_PER_TRACK));
        const points = t.points.filter((_, i) => i % step === 0);
        return { at: t.startedAt || t.id, points, box: boxAround(points) };
    }).sort((a, b) => b.at - a.at);
    let work = MAX_WORK;
    /**
     * @param {{ s: number, n: number, w: number, e: number }} box
     * @param {(lat: number, lng: number) => boolean} inside
     * @param {number} cost náročnost jednoho dotazu
     * @returns {{ findsCount: number, lastVisitAt: number }}
     */
    const activity = (box, inside, cost) => {
        let findsCount = 0;
        let lastVisitAt = 0;
        /** @param {number} lat @param {number} lng */
        const hit = (lat, lng) => {
            if (work <= 0) return false;
            work--;
            if (lat < box.s || lat > box.n || lng < box.w || lng > box.e) return false;
            work -= cost;
            return inside(lat, lng);
        };
        for (const f of state.finds) if (hit(f.lat, f.lng)) findsCount++;
        for (const t of tracks) {
            // Stopy jdou od nejnovější, takže první zásah je poslední návštěva.
            if (work <= 0 || lastVisitAt) break;
            if (t.box.s > box.n || t.box.n < box.s || t.box.w > box.e || t.box.e < box.w) continue;
            if (t.points.some((p) => hit(p[0], p[1]))) lastVisitAt = t.at;
        }
        return { findsCount, lastVisitAt };
    };

    /** @type {PlaceFacts[]} */
    const out = [];
    for (const p of state.polygons) {
        if (p.category === SKIP_CATEGORY || p.fieldStatus === 'zastaveno') continue;
        const ring = limitVertices(p.points);
        const box = boxAround(ring);
        out.push({
            kind: 'field',
            ref: p.id,
            name: p.name,
            lat: (box.s + box.n) / 2,
            lng: (box.w + box.e) / 2,
            status: p.fieldStatus || '',
            rating: 0,
            ...activity(box, (lat, lng) => pointInRing(lat, lng, ring), ring.length),
            consentState: consentStatus(p.consent).state
        });
    }
    /**
     * @param {Site} site
     * @param {number} ref
     * @param {'private' | 'public'} kind
     * @returns {void}
     */
    const addSite = (site, ref, kind) => {
        const lat = Number(site.lat);
        const lng = Number(site.lng);
        if (!isValidCoord(lat, lng)) return;
        const meta = callAction('sites:getMeta', site);
        const visits = Array.isArray(meta?.visits) ? meta.visits : [];
        if (kind === 'public' && !meta?.rating && !meta?.status && !visits.length) return;
        if (meta?.status === 'zastaveno') return;
        const act = activity(boxAround([[lat, lng]]), (a, b) => haversineDistance(lat, lng, a, b) <= SITE_RADIUS_M, 5);
        out.push({
            kind,
            ref,
            name: site.name,
            lat,
            lng,
            status: meta?.status || '',
            rating: Number(meta?.rating) || 0,
            findsCount: act.findsCount,
            lastVisitAt: visits.reduce((/** @type {number} */ m, /** @type {SiteVisitEntry} */ v) => Math.max(m, parseCzechDate(v.date)), act.lastVisitAt)
        });
    };
    state.privateSites.forEach((s, i) => addSite(s, i, 'private'));
    state.sites.forEach((s, i) => addSite(s, i, 'public'));
    return out;
}

/** @returns {Promise<void>} */
export async function renderMyPlaces() {
    const section = byId('my-places-section');
    const list = byId('my-places-list');
    if (!section || !list) return;
    const seq = ++renderSeq;
    const places = state.appSettings.privateMode ? [] : collectPlaces()
        .map((place) => ({ place, base: scorePlace(place, null).score }))
        .sort((a, b) => b.base - a.base)
        .slice(0, MAX_COMPARED)
        .map((x) => x.place);
    section.classList.toggle('hidden', !places.length);
    if (!places.length) {
        list.innerHTML = '';
        return;
    }

    const { byPoint, offline } = await fetchWeatherBatch(places);
    if (seq !== renderSeq) return;
    const known = byPoint.some(Boolean);
    const status = byId('my-places-status');
    if (status) status.textContent = known ? (offline ? 'Počasí z paměti' : 'Podle dnešního počasí') : 'Bez počasí';

    const ranked = places
        .map((place, i) => ({ place, weather: byPoint[i], ...scorePlace(place, byPoint[i]) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, SHOWN);
    list.innerHTML = ranked.map(({ place, reasons }, i) => `
        <button type="button" data-action="place-open" data-place-kind="${place.kind}" data-place-ref="${place.ref}" class="place-card surface-card">
            <span class="place-rank">${i + 1}</span>
            <span class="min-w-0">
                <span class="place-name">${esc(place.name)}</span>
                <span class="place-reasons">${reasons.length
                    ? reasons.map((r) => `<span data-good="${r.good}">${esc(r.text)}</span>`).join('')
                    : '<span>zatím bez údajů</span>'}</span>
            </span>
        </button>`).join('');
}

/** @returns {void} */
function scheduleRender() {
    if (timer !== null) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
        timer = null;
        void renderMyPlaces();
    }, 300);
}

/** @returns {void} */
export function initPlaces() {
    registerAction('places:refresh', scheduleRender);
    registerAction('place-open', (/** @type {HTMLElement | undefined} */ el) => {
        const ref = Number(el?.dataset.placeRef);
        if (el?.dataset.placeKind === 'field') callAction('field:open', ref);
        else callAction('sites:openDetails', ref, el?.dataset.placeKind === 'private' ? 'private' : 'public');
    });
    for (const event of ['polygons:changed', 'finds:changed', 'tracks:changed', 'sites:changed', 'sites:metaChanged', 'appSettings:changed']) {
        on(event, scheduleRender);
    }
}

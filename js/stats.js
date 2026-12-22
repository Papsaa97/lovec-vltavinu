// @ts-check
// Statistiky sbírky, KPI efektivity, grafy po měsících/letech, žebříček lokalit & kalendář aktivity (Položka 22)

import { REGION_DATA, typeOf } from './data.js';
import { findNearestSite, fmtDist, fmtDuration } from './geo.js';
import { esc } from './io.js';
import { byId, iconSvg, on, parseWeight, registerAction, state } from './state.js';

let statsInitialized = false;
const nowInit = new Date();
let calYear = nowInit.getFullYear();
let calMonth = nowInit.getMonth(); // 0..11

const CZECH_MONTHS = [
    'Leden', 'Únor', 'Březen', 'Duben', 'Květen', 'Červen',
    'Červenec', 'Srpen', 'Září', 'Říjen', 'Listopad', 'Prosinec'
];
const CZECH_MONTHS_SHORT = [
    'Led', 'Úno', 'Bře', 'Dub', 'Kvě', 'Čvn',
    'Čvc', 'Srp', 'Zář', 'Říj', 'Lis', 'Pro'
];

/**
 * Bezpečně parsuje datum záznamu (d.m.yyyy / dd. mm. yyyy / fallback timestamp).
 * @param {string | undefined} dateStr
 * @param {number | undefined} fallbackTs
 * @returns {Date | null}
 */
function parseRecordDate(dateStr, fallbackTs) {
    if (typeof dateStr === 'string' && dateStr.trim()) {
        const m = dateStr.trim().match(/^(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})$/);
        if (m) {
            const d = Number(m[1]);
            const mo = Number(m[2]) - 1;
            const y = Number(m[3]);
            const dt = new Date(y, mo, d);
            if (!Number.isNaN(dt.getTime()) && dt.getFullYear() === y && dt.getMonth() === mo && dt.getDate() === d) {
                return dt;
            }
        }
        const iso = dateStr.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (iso) {
            const dt = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
            if (!Number.isNaN(dt.getTime())) return dt;
        }
    }
    if (Number.isFinite(fallbackTs) && /** @type {number} */ (fallbackTs) > 0) {
        const dt = new Date(/** @type {number} */ (fallbackTs));
        if (!Number.isNaN(dt.getTime())) return dt;
    }
    return null;
}

/**
 * @param {Date} d
 * @returns {string}
 */
function dateKey(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * @param {string} title
 * @param {Record<string, number>} countsMap
 * @param {number} total
 * @returns {string}
 */
function renderBreakdownBars(title, countsMap, total) {
    const entries = Object.entries(countsMap).filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1]);
    if (!entries.length) return '';
    const rows = entries.map(([label, count]) => {
        const pct = total > 0 ? Math.round((count / total) * 100) : 0;
        return `
        <div class="space-y-1">
            <div class="flex justify-between text-xs">
                <span class="font-medium text-gray-700 dark:text-gray-200">${esc(label)}</span>
                <span class="font-mono tabular-nums text-gray-500 dark:text-gray-400">${count} ks (${pct} %)</span>
            </div>
            <div class="stat-bar-track"><div class="stat-bar-fill" style="width: ${Math.max(4, pct)}%"></div></div>
        </div>`;
    }).join('');
    return `
    <div class="surface-card p-4 rounded-2xl space-y-2.5">
        <h4 class="text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">${esc(title)}</h4>
        ${rows}
    </div>`;
}

/**
 * @param {number} sec
 * @returns {string}
 */
function formatFieldDuration(sec) {
    if (!Number.isFinite(sec) || sec <= 0) return '0 min';
    if (sec >= 3600) {
        return `${(Math.round((sec / 3600) * 10) / 10).toString().replace('.', ',')} h`;
    }
    if (sec >= 60) {
        return `${Math.round(sec / 60)} min`;
    }
    return fmtDuration(sec);
}

/**
 * @param {Map<string, number>} activityMap
 * @returns {string}
 */
function renderActivityCalendar(activityMap) {
    const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
    const firstWeekday = (new Date(calYear, calMonth, 1).getDay() + 6) % 7; // Po=0 .. Ne=6

    /** @type {string[]} */
    const cells = [];
    for (let i = 0; i < firstWeekday; i++) {
        cells.push('<div></div>');
    }
    for (let day = 1; day <= daysInMonth; day++) {
        const key = `${calYear}-${String(calMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const count = activityMap.get(key) || 0;
        const active = count > 0;
        const cls = active
            ? 'cal-day h-7 rounded-lg flex items-center justify-center text-xs font-bold bg-emerald-600 text-white active has-activity tabular-nums'
            : 'cal-day h-7 rounded-lg flex items-center justify-center text-xs bg-gray-100 dark:bg-gray-800/70 text-gray-500 dark:text-gray-400 tabular-nums';
        cells.push(`<div class="${cls}" data-cal-day="${day}" data-date="${key}" data-active="${active ? 'true' : 'false'}" data-count="${count}">${day}</div>`);
    }

    return `
    <div class="surface-card p-4 rounded-2xl space-y-2.5">
        <div class="flex items-center justify-between gap-2">
            <h4 class="text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">Kalendář aktivity</h4>
            <div class="flex items-center gap-1.5">
                <button type="button" data-cal-prev="1" class="w-7 h-7 rounded-lg bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-200 font-bold text-sm flex items-center justify-center" aria-label="Předchozí měsíc">‹</button>
                <span class="text-xs font-bold text-gray-800 dark:text-white min-w-[96px] text-center">${CZECH_MONTHS[calMonth]} ${calYear}</span>
                <button type="button" data-cal-next="1" class="w-7 h-7 rounded-lg bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-200 font-bold text-sm flex items-center justify-center" aria-label="Další měsíc">›</button>
            </div>
        </div>
        <div class="grid grid-cols-7 gap-1 text-[10px] text-center text-gray-400 font-bold">
            <div>Po</div><div>Út</div><div>St</div><div>Čt</div><div>Pá</div><div>So</div><div>Ne</div>
        </div>
        <div class="grid grid-cols-7 gap-1">
            ${cells.join('')}
        </div>
    </div>`;
}

/**
 * @returns {void}
 */
export function renderStatsSection() {
    const container = byId('stats-container');
    if (!container) return;

    if (state.appSettings.privateMode) {
        container.innerHTML = '<div class="text-center opacity-60 py-10 text-sm">Soukromý režim aktivní – statistiky a nálezy jsou skryty.</div>';
        return;
    }

    const finds = state.finds;
    const tracks = state.tracks.filter((t) => t.source !== 'group');
    const totalCount = finds.length;

    let totalWeight = 0;
    let weighedCount = 0;
    /** @type {Find | null} */
    let recordFind = null;
    for (const f of finds) {
        const w = parseWeight(f.weight);
        if (w > 0) {
            totalWeight += w;
            weighedCount++;
            if (!recordFind || w > parseWeight(recordFind.weight)) {
                recordFind = f;
            }
        }
    }
    const avgWeight = weighedCount > 0 ? totalWeight / weighedCount : 0;
    const totalTrackDistM = tracks.reduce((s, t) => s + (Math.max(0, Number(t.distanceM) || 0)), 0);
    const totalTrackKm = totalTrackDistM / 1000;
    const totalDurationSec = tracks.reduce((s, t) => s + (Math.max(0, Number(t.durationSec) || 0)), 0);

    if (!totalCount && !tracks.length) {
        container.innerHTML = '<div class="text-center opacity-60 py-10 text-sm">Statistiky se zobrazí po přidání prvního nálezu nebo výpravy.</div>';
        return;
    }

    const gPerKm = totalTrackKm > 0 ? (Math.round((totalWeight / totalTrackKm) * 10) / 10) : 0;
    const ksPerTrip = tracks.length > 0 ? (Math.round((totalCount / tracks.length) * 10) / 10) : 0;
    const kmPerFind = totalCount > 0 ? (Math.round((totalTrackKm / totalCount) * 10) / 10) : 0;

    /** @type {Record<string, number>} */
    const byState = {};
    /** @type {Record<string, number>} */
    const byColor = {};
    /** @type {Record<string, number>} */
    const byRegion = {};
    /** @type {Record<string, number>} */
    const byYear = {};
    /** @type {Record<string, number>} */
    const byMonth = {};
    /** @type {Map<string, { name: string, count: number, weight: number }>} */
    const bySite = new Map();
    /** @type {Map<string, number>} */
    const activityMap = new Map();

    for (const f of finds) {
        const st = f.state || 'Neuvedeno';
        byState[st] = (byState[st] || 0) + 1;
        const col = f.color || 'Neuvedena';
        byColor[col] = (byColor[col] || 0) + 1;

        const allSites = state.sites.concat(state.privateSites);
        const nearest = findNearestSite(f.lat, f.lng, allSites, 25000);
        const siteLabel = f.nearestSite || (nearest ? nearest.site.name : '') || 'Mimo známé lokality';
        const regTitle = nearest ? (REGION_DATA[typeOf(nearest.site).region]?.title || 'Ostatní') : 'Mimo známé oblasti';
        byRegion[regTitle] = (byRegion[regTitle] || 0) + 1;

        const w = parseWeight(f.weight);
        const curSite = bySite.get(siteLabel) || { name: siteLabel, count: 0, weight: 0 };
        curSite.count += 1;
        curSite.weight += w;
        bySite.set(siteLabel, curSite);

        const dt = parseRecordDate(f.date, f.id);
        if (dt) {
            const yr = String(dt.getFullYear());
            byYear[yr] = (byYear[yr] || 0) + 1;
            const mLabel = `${CZECH_MONTHS_SHORT[dt.getMonth()]} ${yr}`;
            byMonth[mLabel] = (byMonth[mLabel] || 0) + 1;
            const k = dateKey(dt);
            activityMap.set(k, (activityMap.get(k) || 0) + 1);
        }
    }

    for (const t of tracks) {
        const dt = parseRecordDate(t.date, t.startedAt || t.id);
        if (dt) {
            const k = dateKey(dt);
            activityMap.set(k, (activityMap.get(k) || 0) + 1);
        }
    }

    const recordCard = recordFind && parseWeight(recordFind.weight) > 0 ? `
        <div data-find-action="edit" data-id="${recordFind.id}" class="surface-card p-4 rounded-2xl flex items-center justify-between gap-3 cursor-pointer">
            <div class="flex items-center gap-3 min-w-0">
                <div class="w-10 h-10 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-600 dark:text-amber-300 flex items-center justify-center shrink-0">
                    ${iconSvg('trophy', 'icon w-5 h-5')}
                </div>
                <div class="min-w-0">
                    <div class="text-[11px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300">Rekordní vltavín sbírky</div>
                    <div class="font-bold text-sm text-gray-800 dark:text-white truncate">${esc(recordFind.customName)} — ${esc(recordFind.weight)} g</div>
                    <div class="text-xs text-gray-500 dark:text-gray-400 truncate">${esc(recordFind.state)} • ${esc(recordFind.date)}</div>
                </div>
            </div>
            ${iconSvg('chevron-right', 'icon opacity-40')}
        </div>` : '';

    const topSites = Array.from(bySite.values())
        .sort((a, b) => b.count - a.count || b.weight - a.weight)
        .slice(0, 6);
    const topSitesCard = topSites.length ? `
        <div class="surface-card p-4 rounded-2xl space-y-2">
            <h4 class="text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">Nejúspěšnější lokality</h4>
            <div class="space-y-1.5">
                ${topSites.map((row, idx) => `
                    <div class="flex items-center justify-between text-xs gap-2">
                        <span class="font-medium text-gray-800 dark:text-gray-200 truncate">${idx + 1}. ${esc(row.name)}</span>
                        <span class="font-mono tabular-nums text-gray-600 dark:text-gray-300 shrink-0">${row.count} ks · ${Math.round(row.weight * 10) / 10} g</span>
                    </div>`).join('')}
            </div>
        </div>` : '';

    container.innerHTML = `
        <div class="grid grid-cols-2 gap-2.5">
            <div class="surface-card p-3.5 rounded-2xl">
                <div class="text-xs text-gray-500 dark:text-gray-400">Celkem kusů</div>
                <div class="text-2xl font-bold brand-font tabular-nums text-gray-900 dark:text-white mt-0.5">${totalCount} ks</div>
            </div>
            <div class="surface-card p-3.5 rounded-2xl">
                <div class="text-xs text-gray-500 dark:text-gray-400">Celková váha</div>
                <div class="text-2xl font-bold brand-font tabular-nums text-emerald-700 dark:text-emerald-400 mt-0.5">${(Math.round(totalWeight * 100) / 100)} g</div>
            </div>
            <div class="surface-card p-3.5 rounded-2xl">
                <div class="text-xs text-gray-500 dark:text-gray-400">Průměrný kus</div>
                <div class="text-2xl font-bold brand-font tabular-nums text-gray-900 dark:text-white mt-0.5">${(Math.round(avgWeight * 100) / 100)} g</div>
            </div>
            <div class="surface-card p-3.5 rounded-2xl">
                <div class="text-xs text-gray-500 dark:text-gray-400">Nachozeno (${tracks.length} výprav)</div>
                <div class="text-2xl font-bold brand-font tabular-nums text-sky-700 dark:text-sky-300 mt-0.5">${fmtDist(totalTrackDistM, true)}</div>
            </div>
        </div>
        <div class="surface-card p-3.5 rounded-2xl grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
            <div>
                <div class="text-[10px] text-gray-500 dark:text-gray-400 uppercase font-bold">Výtěžnost</div>
                <div class="text-sm font-bold tabular-nums text-emerald-700 dark:text-emerald-400">${gPerKm} g/km</div>
            </div>
            <div>
                <div class="text-[10px] text-gray-500 dark:text-gray-400 uppercase font-bold">Na výpravu</div>
                <div class="text-sm font-bold tabular-nums text-gray-900 dark:text-white">${ksPerTrip} ks/výprava</div>
            </div>
            <div>
                <div class="text-[10px] text-gray-500 dark:text-gray-400 uppercase font-bold">Kroků na kus</div>
                <div class="text-sm font-bold tabular-nums text-sky-700 dark:text-sky-300">${String(kmPerFind).replace('.', ',')} km/nález</div>
            </div>
            <div>
                <div class="text-[10px] text-gray-500 dark:text-gray-400 uppercase font-bold">Čas v terénu</div>
                <div class="text-sm font-bold tabular-nums text-amber-700 dark:text-amber-300">${formatFieldDuration(totalDurationSec)}</div>
            </div>
        </div>
        ${recordCard}
        ${renderActivityCalendar(activityMap)}
        ${topSitesCard}
        ${renderBreakdownBars('Roční přehled (Rok)', byYear, totalCount)}
        ${renderBreakdownBars('Měsíční aktivita', byMonth, totalCount)}
        ${renderBreakdownBars('Rozložení podle stavu', byState, totalCount)}
        ${renderBreakdownBars('Rozložení podle oblasti', byRegion, totalCount)}
        ${renderBreakdownBars('Rozložení podle barvy', byColor, totalCount)}
    `;
}

/**
 * @param {number} deltaMonths
 * @returns {void}
 */
export function shiftCalendarMonth(deltaMonths) {
    calMonth += deltaMonths;
    while (calMonth < 0) {
        calMonth += 12;
        calYear -= 1;
    }
    while (calMonth > 11) {
        calMonth -= 12;
        calYear += 1;
    }
    renderStatsSection();
}

/**
 * @returns {void}
 */
export function initStats() {
    if (statsInitialized) return;
    statsInitialized = true;
    registerAction('stats:render', renderStatsSection);
    on('finds:changed', () => {
        if (byId('page-logbook')?.classList.contains('active') && !byId('logbook-section-stats')?.classList.contains('hidden')) {
            renderStatsSection();
        }
    });
    on('tracks:changed', () => {
        if (byId('page-logbook')?.classList.contains('active') && !byId('logbook-section-stats')?.classList.contains('hidden')) {
            renderStatsSection();
        }
    });

    if (typeof document !== 'undefined') {
        byId('stats-container')?.addEventListener('click', (e) => {
            if (!(e.target instanceof Element)) return;
            if (e.target.closest('[data-cal-prev]')) {
                shiftCalendarMonth(-1);
            } else if (e.target.closest('[data-cal-next]')) {
                shiftCalendarMonth(1);
            }
        });
    }
}

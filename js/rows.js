// @ts-check
// Geometrie řádků v poli: rozvržení podle šířky záběru, odchylka od řádku a co už je prošlé. Bez závislosti na DOM.

import { isValidCoord, limitVertices } from './geo.js';

const M_PER_DEG = 111320;
const MAX_ROWS = 400;
const MAX_FIELD_M = 3000;
/** Klikaté pole řádky rozseká na kousky; nad tenhle počet by je mapa nestihla kreslit. */
const MAX_SEGMENTS = 4000;
/** Řádek se dělí na úseky po dvou metrech, u nich se pamatuje, kdy se jimi prošlo. */
const BIN_M = 2;
const ROW_DONE_SHARE = 0.9;

/**
 * @typedef {{ from: number, to: number, bins: Float64Array }} RowSegment
 * @typedef {{ index: number, y: number, segments: RowSegment[], total: number, walked: number }} FieldRow
 * @typedef {{
 *   rows: FieldRow[],
 *   spacing: number,
 *   angleDeg: number,
 *   lengthM: number,
 *   toLocal: (lat: number, lng: number) => { x: number, y: number },
 *   toLatLng: (x: number, y: number) => [number, number]
 * }} FieldPlan
 */

/**
 * Směr nejdelší strany pole ve stupních od východu.
 * @param {[number, number][]} polygon
 * @returns {number}
 */
export function longestEdgeAngle(polygon) {
    const kx = Math.cos((polygon[0][0] * Math.PI) / 180);
    let best = -1;
    let angle = 0;
    for (let i = 0; i < polygon.length; i++) {
        const a = polygon[i];
        const b = polygon[(i + 1) % polygon.length];
        const dx = (b[1] - a[1]) * kx;
        const dy = b[0] - a[0];
        const len = Math.hypot(dx, dy);
        if (len > best) {
            best = len;
            angle = (Math.atan2(dy, dx) * 180) / Math.PI;
        }
    }
    return angle;
}

/**
 * Natáhne přes pole rovnoběžné řádky. Pole se pro výpočet otočí tak, aby řádky ležely vodorovně.
 * @param {[number, number][]} polygon
 * @param {number} spacing metry
 * @param {number} angleDeg
 * @returns {FieldPlan | null} null, když je pole na řádky příliš velké nebo neplatné
 */
export function buildFieldPlan(polygon, spacing, angleDeg) {
    if (!Array.isArray(polygon) || polygon.length < 3 || !(spacing >= 1)) return null;
    const ring = limitVertices(polygon);
    const [lat0, lng0] = ring[0];
    const mLng = M_PER_DEG * Math.cos((lat0 * Math.PI) / 180);
    const cos = Math.cos((angleDeg * Math.PI) / 180);
    const sin = Math.sin((angleDeg * Math.PI) / 180);

    /** @type {FieldPlan['toLocal']} */
    const toLocal = (lat, lng) => {
        const e = (lng - lng0) * mLng;
        const n = (lat - lat0) * M_PER_DEG;
        return { x: e * cos + n * sin, y: -e * sin + n * cos };
    };
    /** @type {FieldPlan['toLatLng']} */
    const toLatLng = (x, y) => [
        lat0 + (x * sin + y * cos) / M_PER_DEG,
        lng0 + (x * cos - y * sin) / mLng
    ];

    const pts = ring.map((p) => toLocal(p[0], p[1]));
    const ys = pts.map((p) => p.y);
    const xs = pts.map((p) => p.x);
    const minY = Math.min(...ys);
    const height = Math.max(...ys) - minY;
    const width = Math.max(...xs) - Math.min(...xs);
    if (!(height > 0) || !(width > 0) || height > MAX_FIELD_M || width > MAX_FIELD_M) return null;
    // Radši o řádek víc než neprojitý pruh u okraje; drobný zbytek se rozdělí.
    const count = Math.max(1, Math.ceil(height / spacing - 0.1));
    if (count > MAX_ROWS) return null;

    // Zbytek se rozdělí na oba kraje, aby první i poslední řádek ležely stejně daleko od okraje.
    const margin = (height - (count - 1) * spacing) / 2;
    /** @type {FieldRow[]} */
    const rows = [];
    let lengthM = 0;
    let segmentCount = 0;
    for (let r = 0; r < count; r++) {
        const y = minY + margin + r * spacing;
        /** @type {number[]} */
        const cuts = [];
        for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
            const a = pts[i];
            const b = pts[j];
            if ((a.y > y) !== (b.y > y)) cuts.push(((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x);
        }
        cuts.sort((a, b) => a - b);
        /** @type {RowSegment[]} */
        const segments = [];
        let total = 0;
        for (let k = 0; k + 1 < cuts.length; k += 2) {
            if (cuts[k + 1] - cuts[k] < BIN_M) continue;
            const bins = new Float64Array(Math.ceil((cuts[k + 1] - cuts[k]) / BIN_M));
            segments.push({ from: cuts[k], to: cuts[k + 1], bins });
            total += bins.length;
            lengthM += cuts[k + 1] - cuts[k];
        }
        segmentCount += segments.length;
        if (segmentCount > MAX_SEGMENTS) return null;
        if (segments.length) rows.push({ index: rows.length, y, segments, total, walked: 0 });
    }
    return rows.length ? { rows, spacing, angleDeg, lengthM, toLocal, toLatLng } : null;
}

/**
 * @param {FieldRow} row
 * @returns {boolean}
 */
export function isRowDone(row) {
    return row.total > 0 && row.walked / row.total >= ROW_DONE_SHARE;
}

/**
 * Odchylka, od které už jde o vybočení, a ne o chybu GPS.
 * @param {FieldPlan} plan
 * @returns {number}
 */
export function offLimit(plan) {
    return Math.max(plan.spacing * 0.6, 2);
}

/**
 * Úseky řádku jdou za sebou, takže stačí půlení.
 * @param {FieldRow} row
 * @param {number} x
 * @returns {RowSegment | null}
 */
function findSegment(row, x) {
    let lo = 0;
    let hi = row.segments.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const seg = row.segments[mid];
        if (x < seg.from) hi = mid - 1;
        else if (x > seg.to) lo = mid + 1;
        else return seg;
    }
    return null;
}

/**
 * Zapíše průchod úsekem mezi dvěma body stopy.
 * @param {FieldPlan} plan
 * @param {ArrayLike<number>} from
 * @param {ArrayLike<number>} to
 * @param {number} at čas průchodu (ms)
 * @param {FieldRow | null} [onRow] řádek, po kterém jdu; bez něj se bere nejbližší podle polohy
 * @returns {number} kolik nových dvoumetrových úseků přibylo
 */
export function markWalked(plan, from, to, at, onRow = null) {
    if (!isValidCoord(from[0], from[1]) || !isValidCoord(to[0], to[1])) return 0;
    const a = plan.toLocal(from[0], from[1]);
    const b = plan.toLocal(to[0], to[1]);
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    // Delší skok je výpadek GPS nebo přejezd.
    if (len > 100) return 0;
    const steps = Math.max(1, Math.ceil(len));
    let added = 0;
    for (let s = 0; s <= steps; s++) {
        const x = a.x + ((b.x - a.x) * s) / steps;
        const y = a.y + ((b.y - a.y) * s) / steps;
        const row = onRow || nearestRow(plan, y);
        if (!row || Math.abs(y - row.y) > (onRow ? offLimit(plan) : plan.spacing / 2 + 0.3)) continue;
        const seg = findSegment(row, x);
        if (!seg) continue;
        const bin = Math.min(seg.bins.length - 1, Math.floor((x - seg.from) / BIN_M));
        if (!seg.bins[bin]) {
            seg.bins[bin] = at;
            row.walked++;
            added++;
        }
    }
    return added;
}

/**
 * @param {FieldPlan} plan
 * @param {number} y
 * @returns {FieldRow | null}
 */
function nearestRow(plan, y) {
    const first = plan.rows[0];
    const i = Math.max(0, Math.min(plan.rows.length - 1, Math.round((y - first.y) / plan.spacing)));
    let best = plan.rows[i];
    // Vynechané krátké řádky můžou pořadí posunout, proto se zkontrolují i sousedé.
    for (const row of [plan.rows[i - 1], plan.rows[i + 1]]) {
        if (row && Math.abs(row.y - y) < Math.abs(best.y - y)) best = row;
    }
    return best || null;
}

/**
 * Kde vůči řádku stojím.
 * @param {FieldPlan} plan
 * @param {FieldRow} row
 * @param {{ x: number, y: number }} p poloha v souřadnicích pole
 * @param {number | null} headingDeg směr chůze (0 = sever), null = stojím
 * @returns {{ sideM: number, distanceM: number, firstWalkedAt: number, outsideM: number, toEndM: number }}
 *   sideM: o kolik metrů uhnout doprava (záporné = doleva), toEndM: vzdálenost ke konci řádku
 */
export function locateOnRow(plan, row, p, headingDeg) {
    const offset = p.y - row.y;
    // Úhel osy řádku od severu; jdu po směru osy, když se od ní odchyluji méně než o 90°.
    const forward = headingDeg === null || Math.cos(((headingDeg - (90 - plan.angleDeg)) * Math.PI) / 180) >= 0;
    let outsideM = Infinity;
    let firstWalkedAt = 0;
    let toEndM = 0;
    for (const seg of row.segments) {
        outsideM = Math.min(outsideM, Math.max(seg.from - p.x, p.x - seg.to, 0));
        if (p.x >= seg.from && p.x <= seg.to) {
            firstWalkedAt = seg.bins[Math.min(seg.bins.length - 1, Math.floor((p.x - seg.from) / BIN_M))];
            toEndM = Math.min(p.x - seg.from, seg.to - p.x);
        }
    }
    // Když jdu ve směru osy x, leží kladná odchylka vlevo ode mě, takže musím doprava.
    return { sideM: forward ? offset : -offset, distanceM: Math.abs(offset), firstWalkedAt, outsideM, toEndM };
}

/** Kolik kroků po metru se smí nejvýš projít při načítání dřívějších výprav. */
const MAX_SEED_STEPS = 500000;

/**
 * Zapíše do řádků dřívější stopy. Body daleko od pole se přeskočí.
 * @param {FieldPlan} plan
 * @param {ReadonlyArray<{ points: TrackTuplePoint[], at: number }>} walks at = čas pro body bez vlastního času
 * @returns {void}
 */
export function seedWalked(plan, walks) {
    const last = plan.rows[plan.rows.length - 1];
    let minX = Infinity;
    let maxX = -Infinity;
    for (const row of plan.rows) {
        minX = Math.min(minX, row.segments[0].from);
        maxX = Math.max(maxX, row.segments[row.segments.length - 1].to);
    }
    /** @param {TrackTuplePoint} p */
    const near = (p) => {
        const q = plan.toLocal(p[0], p[1]);
        return q.x >= minX - 100 && q.x <= maxX + 100 && q.y >= plan.rows[0].y - 100 && q.y <= last.y + 100;
    };
    let budget = MAX_SEED_STEPS;
    for (const walk of walks) {
        for (let i = 1; i < walk.points.length; i++) {
            if (--budget < 0) return;
            const a = walk.points[i - 1];
            const b = walk.points[i];
            if (!near(a) || !near(b)) continue;
            const p = plan.toLocal(a[0], a[1]);
            const q = plan.toLocal(b[0], b[1]);
            const len = Math.hypot(q.x - p.x, q.y - p.y);
            if (len > 100) continue;
            budget -= Math.ceil(len);
            markWalked(plan, a, b, b[2] || walk.at);
        }
    }
}

/**
 * @typedef {'off' | 'walked' | 'done'} GuideAlert
 * @typedef {{
 *   plan: FieldPlan,
 *   current: FieldRow | null,
 *   heading: number | null,
 *   anchor: [number, number] | null,
 *   smooth: { x: number, y: number } | null,
 *   offCount: number,
 *   walkedCount: number,
 *   warned: boolean,
 *   lastWalkedAlert: number,
 *   announced: Set<number>
 * }} RowGuide
 * @typedef {{
 *   row: FieldRow,
 *   sideM: number,
 *   distanceM: number,
 *   toFieldM: number,
 *   precise: boolean,
 *   alreadyWalked: boolean,
 *   alert: GuideAlert | null
 * }} GuideStep
 */

/** Průchod starší než minuta je „už jsem tu byl“, mladší je jen tenhle krok. */
const WALKED_AFTER_MS = 60000;
const WALKED_REPEAT_MS = 20000;
/** Váha nového bodu při vyhlazení polohy; jeden uskočený bod z GPS s navedením nehne. */
const SMOOTHING = 0.5;

/**
 * @param {FieldPlan} plan
 * @returns {RowGuide}
 */
export function createGuide(plan) {
    return {
        plan,
        current: null,
        heading: null,
        anchor: null,
        smooth: null,
        offCount: 0,
        walkedCount: 0,
        warned: false,
        lastWalkedAlert: 0,
        announced: new Set(plan.rows.filter(isRowDone).map((r) => r.index))
    };
}

/**
 * Řádek pro nový průchod: nejbližší, ale když je hotový a hned vedle něj není, vezme se ten vedle.
 * @param {FieldPlan} plan
 * @param {number} y
 * @returns {FieldRow}
 */
function pickRow(plan, y) {
    const near = nearestRow(plan, y) || plan.rows[0];
    if (!isRowDone(near)) return near;
    const beside = [plan.rows[near.index - 1], plan.rows[near.index + 1]]
        .filter((r) => r && !isRowDone(r) && Math.abs(r.y - y) <= plan.spacing * 1.2)
        .sort((a, b) => Math.abs(a.y - y) - Math.abs(b.y - y));
    return beside[0] || near;
}

/**
 * Zpracuje jeden bod z GPS: posune mě po řádcích a řekne, jestli mám upozornit.
 * Řádku se drží, dokud není hotový nebo dokud nejsem u jeho konce, aby nepřesná GPS nepřeskakovala na sousední.
 * @param {RowGuide} guide
 * @param {number} lat
 * @param {number} lng
 * @param {number} accuracyM
 * @param {number} at
 * @returns {GuideStep}
 */
export function stepGuide(guide, lat, lng, accuracyM, at) {
    const { plan } = guide;
    const precise = accuracyM <= Math.max(8, plan.spacing * 2);
    const raw = plan.toLocal(lat, lng);
    const old = guide.smooth;
    const p = old && Math.hypot(raw.x - old.x, raw.y - old.y) < 15
        ? { x: old.x + (raw.x - old.x) * SMOOTHING, y: old.y + (raw.y - old.y) * SMOOTHING }
        : raw;
    guide.smooth = p;

    const limit = offLimit(plan);
    if (!guide.current) guide.current = pickRow(plan, p.y);
    let row = guide.current;
    let pos = locateOnRow(plan, row, p, guide.heading);
    const mayLeave = isRowDone(row) || pos.outsideM > 0 || pos.toEndM < Math.max(6, plan.spacing * 2)
        || (pos.distanceM > Math.max(limit, plan.spacing) && guide.offCount >= 4);
    if (mayLeave) {
        const next = pickRow(plan, p.y);
        if (next !== row) {
            row = next;
            guide.current = next;
            guide.offCount = 0;
            // Než na nový řádek dojdu, není na co upozorňovat.
            guide.warned = true;
            pos = locateOnRow(plan, row, p, guide.heading);
        }
    }

    const toFieldM = Math.hypot(pos.outsideM, Math.max(0, pos.distanceM - plan.spacing * 1.5));
    const onField = toFieldM < 1;
    const alreadyWalked = onField && pos.firstWalkedAt > 0 && at - pos.firstWalkedAt > WALKED_AFTER_MS;

    const here = plan.toLatLng(p.x, p.y);
    if (!precise) {
        // Z nepřesného bodu se dál nepočítá: návrat na skutečné místo by vypadal jako prošlý kus řádku.
        guide.anchor = null;
        guide.smooth = null;
    } else if (!guide.anchor) {
        guide.anchor = here;
    } else {
        const a = plan.toLocal(guide.anchor[0], guide.anchor[1]);
        if (Math.hypot(p.x - a.x, p.y - a.y) >= 2) {
            // Osa x pole míří na (90 − úhel) stupňů od severu.
            guide.heading = 90 - plan.angleDeg - (Math.atan2(p.y - a.y, p.x - a.x) * 180) / Math.PI;
            if (onField) markWalked(plan, guide.anchor, here, at, row);
            guide.anchor = here;
        }
    }

    /** @type {GuideAlert | null} */
    let alert = null;
    if (!onField || !precise) {
        guide.offCount = 0;
        guide.walkedCount = 0;
        guide.warned = false;
    } else {
        guide.offCount = pos.distanceM > limit ? guide.offCount + 1 : 0;
        if (pos.distanceM < limit * 0.6) guide.warned = false;
        // U konce řádku se otáčím na další, tam vybočení nevadí.
        if (guide.offCount >= 3 && !guide.warned && pos.toEndM > plan.spacing) {
            guide.warned = true;
            alert = 'off';
        }
        guide.walkedCount = alreadyWalked && !isRowDone(row) ? guide.walkedCount + 1 : 0;
        if (guide.walkedCount >= 5 && at - guide.lastWalkedAlert > WALKED_REPEAT_MS) {
            guide.lastWalkedAlert = at;
            alert = 'walked';
        }
    }
    for (const r of plan.rows) {
        if (!guide.announced.has(r.index) && isRowDone(r)) {
            guide.announced.add(r.index);
            alert = 'done';
        }
    }
    return { row, sideM: pos.sideM, distanceM: pos.distanceM, toFieldM, precise, alreadyWalked, alert };
}

/**
 * Nejbližší řádek, který ještě není hotový.
 * @param {FieldPlan} plan
 * @param {number} index
 * @returns {FieldRow | null}
 */
export function nextRow(plan, index) {
    /** @type {FieldRow | null} */
    let best = null;
    for (const row of plan.rows) {
        if (row.index === index || isRowDone(row)) continue;
        if (!best || Math.abs(row.index - index) < Math.abs(best.index - index)) best = row;
    }
    return best;
}

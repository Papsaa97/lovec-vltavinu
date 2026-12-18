// @ts-check
// Generátor sbírkové karty nálezu 1080×1350 PNG bez GPS souřadnic (Položka 20)

import { closeModals, openModal, showAlert } from './dialogs.js';
import { esc, isSafeImageDataUrl } from './io.js';
import { byId, imgEl, parseWeight, resolveNearestSiteLabel, state, toast } from './state.js';
import { getPhotoUrl } from './storage.js';

export const CARD_WIDTH = 1080;
export const CARD_HEIGHT = 1350;

/** @type {Blob | null} */
let currentCardBlob = null;
/** @type {string | null} */
let currentCardPreviewUrl = null;
/** @type {string} */
let currentCardFilename = 'vltavin-karta.png';
/** @type {string} */
let currentCardTitle = 'Sbírková karta vltavínu';

/**
 * @returns {void}
 */
export function revokeCardPreviewUrl() {
    if (currentCardPreviewUrl) {
        URL.revokeObjectURL(currentCardPreviewUrl);
        currentCardPreviewUrl = null;
    }
    currentCardBlob = null;
}

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} x
 * @param {number} y
 * @param {number} w
 * @param {number} h
 * @param {number} r
 * @returns {void}
 */
function roundRectPath(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
}

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {string} text
 * @param {number} maxWidth
 * @param {number} maxLines
 * @returns {string[]}
 */
function wrapText(ctx, text, maxWidth, maxLines) {
    const words = String(text || '').trim().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    /** @type {string[]} */
    const lines = [];
    let current = '';
    for (const word of words) {
        const probe = current ? `${current} ${word}` : word;
        if (ctx.measureText(probe).width <= maxWidth) {
            current = probe;
        } else {
            if (current) lines.push(current);
            current = word;
            if (lines.length >= maxLines) break;
        }
    }
    if (current && lines.length < maxLines) lines.push(current);
    if (lines.length === maxLines && words.length > 0) {
        const last = lines[maxLines - 1];
        if (ctx.measureText(last).width > maxWidth) {
            lines[maxLines - 1] = last.slice(0, Math.max(1, last.length - 3)) + '…';
        }
    }
    return lines;
}

/**
 * @param {string} src
 * @returns {Promise<HTMLImageElement | null>}
 */
function loadImageElement(src) {
    return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = src;
    });
}

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} cx
 * @param {number} cy
 * @param {number} size
 * @returns {void}
 */
function drawFallbackMoldaviteGem(ctx, cx, cy, size) {
    ctx.save();
    ctx.translate(cx, cy);

    const glow = ctx.createRadialGradient(0, 0, size * 0.1, 0, 0, size * 0.95);
    glow.addColorStop(0, 'rgba(16, 185, 129, 0.34)');
    glow.addColorStop(1, 'rgba(16, 185, 129, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, 0, size * 0.95, 0, Math.PI * 2);
    ctx.fill();

    // Krystalická vltavínová silueta
    ctx.beginPath();
    ctx.moveTo(0, -size * 0.62);
    ctx.lineTo(size * 0.42, -size * 0.24);
    ctx.lineTo(size * 0.48, size * 0.22);
    ctx.lineTo(size * 0.12, size * 0.62);
    ctx.lineTo(-size * 0.32, size * 0.48);
    ctx.lineTo(-size * 0.50, -0.06 * size);
    ctx.lineTo(-size * 0.26, -size * 0.46);
    ctx.closePath();

    const gemGrad = ctx.createLinearGradient(-size * 0.4, -size * 0.6, size * 0.4, size * 0.6);
    gemGrad.addColorStop(0, '#34d399');
    gemGrad.addColorStop(0.45, '#059669');
    gemGrad.addColorStop(1, '#064e3b');
    ctx.fillStyle = gemGrad;
    ctx.fill();

    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(209, 250, 229, 0.65)';
    ctx.stroke();

    // Vnitřní skulptační linie
    ctx.beginPath();
    ctx.moveTo(-size * 0.1, -size * 0.45);
    ctx.lineTo(size * 0.12, -size * 0.05);
    ctx.lineTo(-size * 0.08, size * 0.45);
    ctx.moveTo(size * 0.12, -size * 0.05);
    ctx.lineTo(size * 0.38, size * 0.12);
    ctx.moveTo(-size * 0.35, 0.02 * size);
    ctx.lineTo(size * 0.12, -size * 0.05);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = 'rgba(167, 243, 208, 0.45)';
    ctx.stroke();
    ctx.restore();
}

/**
 * Vykreslí 1080×1350 PNG kartu nálezu na Canvas bez jakýchkoli souřadnic.
 * @param {Find} find
 * @param {string | null} [photoUrl]
 * @param {{ privateMode?: boolean }} [opts]
 * @returns {Promise<{ blob: Blob, filename: string }>}
 */
export async function generateCatalogCardPng(find, photoUrl = null, opts = {}) {
    const privateMode = Boolean(opts.privateMode);
    const canvas = document.createElement('canvas');
    canvas.width = CARD_WIDTH;
    canvas.height = CARD_HEIGHT;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Nepodařilo se vytvořit plátno karty.');

    // Pozadí
    const bg = ctx.createLinearGradient(0, 0, CARD_WIDTH, CARD_HEIGHT);
    bg.addColorStop(0, '#041f18');
    bg.addColorStop(0.55, '#09382c');
    bg.addColorStop(1, '#031510');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

    // Dekorativní okraj karty
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.35)';
    ctx.lineWidth = 4;
    roundRectPath(ctx, 28, 28, CARD_WIDTH - 56, CARD_HEIGHT - 56, 36);
    ctx.stroke();

    // Hlavička
    ctx.fillStyle = '#34d399';
    ctx.font = 'bold 26px sans-serif';
    ctx.fillText('LOVEC VLTAVÍNŮ  ·  SBÍRKOVÁ KARTA', 64, 92);

    ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
    ctx.font = '600 24px sans-serif';
    const dateStr = String(find.date || '');
    const dateW = ctx.measureText(dateStr).width;
    ctx.fillText(dateStr, CARD_WIDTH - 64 - dateW, 92);

    // Rámeček fotografie (bez EXIF/GPS metadat)
    const fx = 64;
    const fy = 128;
    const fw = CARD_WIDTH - 128;
    const fh = 630;
    ctx.save();
    roundRectPath(ctx, fx, fy, fw, fh, 28);
    ctx.fillStyle = '#072b22';
    ctx.fill();
    ctx.clip();

    const loadedImg = photoUrl ? await loadImageElement(photoUrl) : null;
    if (loadedImg && loadedImg.naturalWidth > 0 && loadedImg.naturalHeight > 0) {
        const scale = Math.max(fw / loadedImg.naturalWidth, fh / loadedImg.naturalHeight);
        const dw = loadedImg.naturalWidth * scale;
        const dh = loadedImg.naturalHeight * scale;
        ctx.drawImage(loadedImg, fx + (fw - dw) / 2, fy + (fh - dh) / 2, dw, dh);
    } else {
        drawFallbackMoldaviteGem(ctx, fx + fw / 2, fy + fh / 2 - 18, 210);
        ctx.fillStyle = 'rgba(209, 250, 229, 0.7)';
        ctx.font = '600 24px sans-serif';
        const hint = 'VLTAVÍN · KATALOGOVÝ ZÁZNAM';
        ctx.fillText(hint, fx + (fw - ctx.measureText(hint).width) / 2, fy + fh - 48);
    }
    ctx.restore();

    // Jemný rám fotky
    ctx.strokeStyle = 'rgba(167, 243, 208, 0.25)';
    ctx.lineWidth = 2;
    roundRectPath(ctx, fx, fy, fw, fh, 28);
    ctx.stroke();

    // Název nálezu
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 54px sans-serif';
    const titleLines = wrapText(ctx, find.customName || 'Vltavín', fw - 230, 2);
    let textY = 835;
    for (const line of titleLines) {
        ctx.fillText(line, 64, textY);
        textY += 62;
    }

    // Odznak váhy vpravo nahoře pod fotkou
    const wNum = parseWeight(find.weight);
    const weightText = wNum > 0 ? `${wNum} g` : '— g';
    ctx.font = 'bold 42px sans-serif';
    const badgeW = Math.max(190, ctx.measureText(weightText).width + 52);
    roundRectPath(ctx, CARD_WIDTH - 64 - badgeW, 790, badgeW, 84, 22);
    ctx.fillStyle = 'rgba(245, 158, 11, 0.22)';
    ctx.fill();
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = '#fde68a';
    const wMeasure = ctx.measureText(weightText).width;
    ctx.fillText(weightText, CARD_WIDTH - 64 - badgeW + (badgeW - wMeasure) / 2, 847);

    // Mřížka parametrů
    let metaY = Math.max(915, textY + 18);
    const dims = [find.lengthMm, find.widthMm, find.thicknessMm]
        .filter((v) => typeof v === 'number' && v > 0);
    const dimLabel = dims.length ? `${dims.join(' × ')} mm` : 'Neuvedeny';

    const localityLabel = privateMode
        ? 'Chráněná lokalita (soukromá)'
        : (find.nearestSite || resolveNearestSiteLabel(find.lat, find.lng) || 'Česká republika');

    const rows = [
        ['STAV A KVALITA', [find.state, find.damageGrade].filter(Boolean).join(' · ') || '—'],
        ['BARVA A TVAR', [find.color, find.shape].filter(Boolean).join(' · ') || '—'],
        ['ROZMĚRY (D×Š×V)', dimLabel],
        ['OBLAST / LOKALITA', localityLabel]
    ];

    const colW = (fw - 28) / 2;
    rows.forEach(([lbl, val], idx) => {
        const col = idx % 2;
        const row = Math.floor(idx / 2);
        const bx = 64 + col * (colW + 28);
        const by = metaY + row * 116;

        roundRectPath(ctx, bx, by, colW, 98, 18);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
        ctx.fill();

        ctx.fillStyle = '#6ee7b7';
        ctx.font = 'bold 19px sans-serif';
        ctx.fillText(lbl, bx + 22, by + 35);

        ctx.fillStyle = '#f9fafb';
        ctx.font = 'bold 26px sans-serif';
        const line = wrapText(ctx, val, colW - 44, 1)[0] || '—';
        ctx.fillText(line, bx + 22, by + 74);
    });

    // Štítky a poznámka
    let footY = metaY + 252;
    if (Array.isArray(find.tags) && find.tags.length) {
        ctx.fillStyle = '#fcd34d';
        ctx.font = '600 22px sans-serif';
        const tagsStr = find.tags.slice(0, 6).map((t) => `#${t}`).join('   ');
        ctx.fillText(wrapText(ctx, tagsStr, fw, 1)[0] || '', 64, footY);
        footY += 36;
    }

    if (find.note) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
        ctx.font = 'italic 22px sans-serif';
        const noteLines = wrapText(ctx, find.note, fw, 2);
        for (const nl of noteLines) {
            ctx.fillText(nl, 64, footY);
            footY += 30;
        }
    }

    // Patička bez jakýchkoli polohových dat
    ctx.fillStyle = 'rgba(255, 255, 255, 0.48)';
    ctx.font = '600 20px sans-serif';
    ctx.fillText('Exportováno bez polohových údajů · Lovec Vltavínů', 64, CARD_HEIGHT - 58);

    const blob = await new Promise((resolve, reject) => {
        canvas.toBlob((out) => {
            if (out) resolve(out);
            else reject(new Error('Generování PNG selhalo.'));
        }, 'image/png');
    });

    const slug = String(find.customName || 'vltavin')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'vltavin';

    return { blob, filename: `karta-${slug}-${find.id}.png` };
}

/**
 * Otevře náhled sbírkové karty nálezu a připraví PNG bez GPS ke stažení nebo sdílení.
 * @param {number} findId
 * @returns {Promise<void>}
 */
export async function openCatalogCardModal(findId) {
    const find = state.finds.find((f) => f.id === findId);
    if (!find) return;

    let photoUrl = null;
    if (Array.isArray(find.photos) && find.photos.length) {
        photoUrl = await getPhotoUrl(find.photos[0].photoId);
    }
    if (!photoUrl && find.hasPhoto) {
        photoUrl = await getPhotoUrl(find.id) || (isSafeImageDataUrl(find.image) ? find.image || null : null);
    }

    try {
        revokeCardPreviewUrl();
        const { blob, filename } = await generateCatalogCardPng(find, photoUrl, {
            privateMode: state.appSettings.privateMode
        });
        currentCardBlob = blob;
        currentCardFilename = filename;
        currentCardTitle = find.customName || 'Sbírková karta vltavínu';
        currentCardPreviewUrl = URL.createObjectURL(blob);

        const img = imgEl('catalog-card-preview');
        if (img) img.src = currentCardPreviewUrl;

        const infoEl = byId('catalog-card-meta');
        if (infoEl) {
            const locText = state.appSettings.privateMode
                ? 'Oblast skryta (soukromý režim)'
                : (find.nearestSite || resolveNearestSiteLabel(find.lat, find.lng) || 'Česká republika');
            infoEl.innerHTML = `${esc(find.customName || 'Vltavín')} · ${esc(locText)} · <strong>Bez souřadnic</strong>`;
        }

        const shareBtn = byId('btn-card-share');
        if (shareBtn) {
            shareBtn.classList.toggle('hidden', typeof navigator.share !== 'function');
        }

        openModal(byId('catalog-card-modal'), '#btn-card-download');
    } catch (err) {
        await showAlert({
            title: 'Karta se nezdařila',
            message: err?.message || 'Nepodařilo se vygenerovat PNG kartu nálezu.',
            tone: 'danger'
        });
    }
}

/**
 * @returns {void}
 */
export function downloadCatalogCard() {
    if (!currentCardBlob) return;
    const url = URL.createObjectURL(currentCardBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = currentCardFilename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    closeModals();
    toast('Sbírková karta PNG stažena (bez GPS).');
}

/**
 * @returns {Promise<void>}
 */
export async function shareCatalogCard() {
    if (!currentCardBlob) return;
    if (typeof navigator.share !== 'function') {
        downloadCatalogCard();
        return;
    }
    try {
        const file = new File([currentCardBlob], currentCardFilename, { type: 'image/png' });
        if (typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
            await navigator.share({
                title: currentCardTitle,
                text: 'Sbírková karta vltavínu (bez polohových dat)',
                files: [file]
            });
            closeModals();
            return;
        }
    } catch (err) {
        if (err && typeof err === 'object' && 'name' in err && err.name === 'AbortError') return;
    }
    downloadCatalogCard();
}

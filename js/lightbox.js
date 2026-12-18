// @ts-check
// Fullscreen prohlížeč fotografií nálezů (Lightbox) – multi-foto, 2-prstový pinch-zoom, pan, kolečko myši a dvojklik (Položka 18 & 38)

import { isSafeImageDataUrl } from './io.js';
import { getPhotoUrl } from './storage.js';
import { byId, callAction, imgEl, on, resolveNearestSiteLabel, state } from './state.js';
import { openModal } from './dialogs.js';

/** @type {Record<string, string>} */
const ROLE_LABELS = {
    insitu: 'In situ (na místě)',
    surface: 'Povrch / skulptace',
    backlight: 'Proti světlu',
    scale: 'Měřítko',
    other: 'Jiné'
};

const MIN_SCALE = 1;
const MAX_SCALE = 5;

/** @type {Array<{ findId: number, photoKey: string | number | null, roleLabel: string }>} */
let lightboxSlides = [];
let lightboxCurrentIdx = 0;
let zoomScale = 1;
let panX = 0;
let panY = 0;
let lightboxInitialized = false;

/** @type {Map<number, { x: number, y: number }>} */
const activePointers = new Map();
let pinchStartDist = 0;
let pinchStartScale = 1;
let singlePanLastX = 0;
let singlePanLastY = 0;
let swipeStartX = 0;
let didDragOrPinch = false;

/**
 * @param {number} v
 * @param {number} lo
 * @param {number} hi
 * @returns {number}
 */
function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
}

/**
 * @returns {void}
 */
function applyLightboxTransform() {
    const img = imgEl('lightbox-img');
    if (!img) return;
    const isZoomed = zoomScale > 1.02;
    img.classList.toggle('zoomed', isZoomed);
    if (!isZoomed && Math.abs(panX) < 0.5 && Math.abs(panY) < 0.5) {
        img.style.transform = '';
    } else {
        const tx = Math.round(panX * 100) / 100;
        const ty = Math.round(panY * 100) / 100;
        const s = Math.round(zoomScale * 1000) / 1000;
        img.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
    }
}

/**
 * @returns {number | null}
 */
export function getCurrentLightboxFindId() {
    return lightboxSlides[lightboxCurrentIdx]?.findId ?? null;
}

/**
 * @returns {void}
 */
export function resetLightboxZoom() {
    zoomScale = 1;
    panX = 0;
    panY = 0;
    activePointers.clear();
    applyLightboxTransform();
}

/**
 * @returns {Promise<void>}
 */
export async function renderLightboxSlide() {
    if (!lightboxSlides.length) return;
    const slide = lightboxSlides[lightboxCurrentIdx];
    const f = state.finds.find((x) => x.id === slide.findId);
    if (!f) return;

    let url = slide.photoKey !== null ? await getPhotoUrl(slide.photoKey) : null;
    if (!url && f.hasPhoto) {
        url = await getPhotoUrl(f.id) || (isSafeImageDataUrl(f.image) ? f.image || null : null);
    }

    resetLightboxZoom();
    const img = imgEl('lightbox-img');
    if (img && url) {
        img.src = url;
    }

    const titleEl = byId('lightbox-title');
    const counterEl = byId('lightbox-counter');
    const metaEl = byId('lightbox-meta');
    const noteEl = byId('lightbox-note');

    if (titleEl) titleEl.innerText = f.customName || 'Nález';
    const roleSuffix = slide.roleLabel ? ` · ${slide.roleLabel}` : '';
    if (counterEl) counterEl.innerText = `${lightboxCurrentIdx + 1} / ${lightboxSlides.length}${roleSuffix} · ${f.date || ''}`;

    const nearest = state.appSettings.privateMode ? 'Skryto' : (f.nearestSite || resolveNearestSiteLabel(f.lat, f.lng));
    const parts = [
        f.weight ? `${f.weight} g` : null,
        f.state || null,
        f.color || null,
        nearest ? `u ${nearest}` : null
    ].filter(Boolean);
    if (metaEl) metaEl.innerText = parts.join(' • ');
    if (noteEl) noteEl.innerText = f.note || '';

    const multi = lightboxSlides.length > 1;
    byId('btn-lightbox-prev')?.classList.toggle('hidden', !multi);
    byId('btn-lightbox-next')?.classList.toggle('hidden', !multi);
}

/**
 * @param {number} findId
 * @returns {Promise<void>}
 */
export async function openLightbox(findId) {
    const clickedFind = state.finds.find((f) => f.id === findId);
    if (clickedFind && Array.isArray(clickedFind.photos) && clickedFind.photos.length > 1) {
        lightboxSlides = clickedFind.photos.map((p) => ({
            findId: clickedFind.id,
            photoKey: p.photoId,
            roleLabel: ROLE_LABELS[p.role] || String(p.role || '')
        }));
        lightboxCurrentIdx = 0;
    } else {
        const filtered = /** @type {Find[] | undefined} */ (callAction('logbook:getFilteredFinds')) || state.finds;
        const photosFinds = filtered.filter((f) => f.hasPhoto || (Array.isArray(f.photos) && f.photos.length > 0));
        const pool = photosFinds.length
            ? photosFinds
            : state.finds.filter((f) => f.hasPhoto || (Array.isArray(f.photos) && f.photos.length > 0));
        if (!pool.length) return;

        lightboxSlides = pool.map((f) => {
            const firstPhoto = Array.isArray(f.photos) && f.photos.length ? f.photos[0] : null;
            return {
                findId: f.id,
                photoKey: firstPhoto ? firstPhoto.photoId : f.id,
                roleLabel: firstPhoto ? (ROLE_LABELS[firstPhoto.role] || String(firstPhoto.role || '')) : ''
            };
        });
        const idx = lightboxSlides.findIndex((s) => s.findId === findId);
        lightboxCurrentIdx = idx > -1 ? idx : 0;
    }

    resetLightboxZoom();
    openModal(byId('lightbox-modal'), '#btn-lightbox-zoom');
    await renderLightboxSlide();
}

/**
 * @param {number} delta
 * @returns {void}
 */
export function stepLightbox(delta) {
    if (lightboxSlides.length <= 1) return;
    lightboxCurrentIdx = (lightboxCurrentIdx + delta + lightboxSlides.length) % lightboxSlides.length;
    void renderLightboxSlide();
}

/**
 * @returns {void}
 */
export function toggleLightboxZoom() {
    if (zoomScale > 1.02) {
        resetLightboxZoom();
    } else {
        zoomScale = 2;
        panX = 0;
        panY = 0;
        applyLightboxTransform();
    }
}

/**
 * @returns {number}
 */
function getTwoPointerDistance() {
    const pts = Array.from(activePointers.values());
    if (pts.length < 2) return 0;
    return Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
}

/**
 * @returns {void}
 */
export function initLightbox() {
    if (lightboxInitialized) return;
    lightboxInitialized = true;

    on('modals:closed', resetLightboxZoom);

    const touchArea = byId('lightbox-touch-area');
    if (touchArea) {
        touchArea.addEventListener('pointerdown', (e) => {
            if (e.target instanceof Element && e.target.closest('button')) return;
            activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
            didDragOrPinch = false;

            if (activePointers.size === 1) {
                singlePanLastX = e.clientX;
                singlePanLastY = e.clientY;
                swipeStartX = e.clientX;
            } else if (activePointers.size === 2) {
                pinchStartDist = Math.max(1, getTwoPointerDistance());
                pinchStartScale = zoomScale;
            }
        });

        touchArea.addEventListener('pointermove', (e) => {
            if (!activePointers.has(e.pointerId)) return;
            activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

            if (activePointers.size >= 2) {
                const dist = getTwoPointerDistance();
                if (pinchStartDist > 0 && dist > 0) {
                    zoomScale = clamp(pinchStartScale * (dist / pinchStartDist), MIN_SCALE, MAX_SCALE);
                    if (zoomScale <= 1.01) {
                        zoomScale = 1;
                        panX = 0;
                        panY = 0;
                    }
                    didDragOrPinch = true;
                    applyLightboxTransform();
                }
            } else if (activePointers.size === 1 && zoomScale > 1.02) {
                const dx = e.clientX - singlePanLastX;
                const dy = e.clientY - singlePanLastY;
                singlePanLastX = e.clientX;
                singlePanLastY = e.clientY;
                if (Math.abs(dx) > 0 || Math.abs(dy) > 0) {
                    const maxPan = 450 * zoomScale;
                    panX = clamp(panX + dx, -maxPan, maxPan);
                    panY = clamp(panY + dy, -maxPan, maxPan);
                    didDragOrPinch = true;
                    applyLightboxTransform();
                }
            }
        });

        /** @param {PointerEvent} e */
        const onPointerEnd = (e) => {
            if (!activePointers.has(e.pointerId)) return;
            const remainingBefore = activePointers.size;
            activePointers.delete(e.pointerId);
            if (activePointers.size === 1) {
                const only = Array.from(activePointers.values())[0];
                singlePanLastX = only.x;
                singlePanLastY = only.y;
                pinchStartDist = 0;
            } else if (activePointers.size === 0) {
                pinchStartDist = 0;
                if (remainingBefore === 1 && zoomScale <= 1.02 && !didDragOrPinch) {
                    const dx = e.clientX - swipeStartX;
                    if (Math.abs(dx) > 55) stepLightbox(dx < 0 ? 1 : -1);
                }
            }
        };
        touchArea.addEventListener('pointerup', onPointerEnd);
        touchArea.addEventListener('pointercancel', onPointerEnd);

        touchArea.addEventListener('wheel', (e) => {
            if (!byId('lightbox-modal')?.classList.contains('open')) return;
            e.preventDefault();
            const factor = e.deltaY < 0 ? 1.25 : 0.8;
            zoomScale = clamp(zoomScale * factor, MIN_SCALE, MAX_SCALE);
            if (zoomScale <= 1.02) {
                zoomScale = 1;
                panX = 0;
                panY = 0;
            }
            applyLightboxTransform();
        }, { passive: false });

        touchArea.addEventListener('dblclick', (e) => {
            if (e.target instanceof Element && e.target.closest('button')) return;
            e.preventDefault();
            if (zoomScale > 1.05) {
                resetLightboxZoom();
            } else {
                zoomScale = 2.2;
                panX = 0;
                panY = 0;
                applyLightboxTransform();
            }
        });
    }

    document.addEventListener('keydown', (e) => {
        if (byId('lightbox-modal')?.classList.contains('open')) {
            if (e.key === 'ArrowLeft') stepLightbox(-1);
            else if (e.key === 'ArrowRight') stepLightbox(1);
        }
    });
}

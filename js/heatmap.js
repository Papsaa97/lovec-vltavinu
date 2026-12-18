// @ts-check
// Vrstva teplotní mapy hustoty nálezů (Heatmap Canvas na Leaflet mapě, Položka 22)

import { on, parseWeight, state } from './state.js';

/** @type {(L.Layer & { redrawHeatmap?: () => void }) | null} */
let heatmapLayer = null;
let heatmapInitialized = false;

/**
 * @returns {Array<{ lat: number, lng: number, intensity: number }>}
 */
function buildHeatmapPoints() {
    if (state.appSettings.privateMode) return [];
    /** @type {Array<{ lat: number, lng: number, intensity: number }>} */
    const pts = [];
    for (const f of state.finds) {
        if (!Number.isFinite(f.lat) || !Number.isFinite(f.lng)) continue;
        const w = parseWeight(f.weight);
        const intensity = w > 0 ? Math.min(1, 0.35 + w / 25) : 0.45;
        pts.push({ lat: f.lat, lng: f.lng, intensity });
    }
    return pts;
}

/**
 * @returns {L.Layer & { redrawHeatmap?: () => void }}
 */
function createHeatmapLayer() {
    /** @type {HTMLCanvasElement | null} */
    let canvas = null;
    /** @type {L.Map | null} */
    let mapRef = null;

    const redraw = () => {
        if (!mapRef || !canvas) return;
        const size = mapRef.getSize();
        const pane = mapRef.getPane('heatmapPane');
        if (pane) pane.style.filter = 'none';

        const topLeft = mapRef.containerPointToLayerPoint([0, 0]);
        L.DomUtil.setPosition(canvas, topLeft);
        if (canvas.width !== size.x || canvas.height !== size.y) {
            canvas.width = Math.max(1, size.x);
            canvas.height = Math.max(1, size.y);
        }

        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;
        ctx.clearRect(0, 0, canvas.width, canvas.height);

        const points = buildHeatmapPoints();
        if (!points.length || canvas.width <= 0 || canvas.height <= 0) return;

        const radius = 28;
        /** @type {Array<{ x: number, y: number, intensity: number }>} */
        const visiblePts = [];
        for (const pt of points) {
            const p = mapRef.latLngToContainerPoint([pt.lat, pt.lng]);
            if (p.x >= -radius && p.x <= size.x + radius && p.y >= -radius && p.y <= size.y + radius) {
                visiblePts.push({ x: p.x, y: p.y, intensity: pt.intensity });
            }
        }
        if (!visiblePts.length) return;

        for (const p of visiblePts) {
            const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, radius);
            const alpha = Math.min(0.88, Math.max(0.32, p.intensity));
            grad.addColorStop(0, `rgba(220, 38, 38, ${alpha})`);
            grad.addColorStop(0.45, `rgba(245, 158, 11, ${alpha * 0.72})`);
            grad.addColorStop(0.78, `rgba(16, 185, 129, ${alpha * 0.44})`);
            grad.addColorStop(1, 'rgba(16, 185, 129, 0)');
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
            ctx.fill();
        }
    };

    const LayerCtor = L.Layer.extend({
        /** @param {L.Map} map */
        onAdd(map) {
            mapRef = map;
            const pane = map.getPane('heatmapPane') || map.createPane('heatmapPane');
            pane.style.zIndex = '380';
            pane.style.pointerEvents = 'none';
            pane.style.filter = 'none';

            canvas = L.DomUtil.create('canvas', 'heatmap-canvas', pane);
            canvas.style.pointerEvents = 'none';
            canvas.style.filter = 'none';

            map.on('move moveend zoom zoomend viewreset resize', redraw);
            redraw();
        },
        /** @param {L.Map} map */
        onRemove(map) {
            map.off('move moveend zoom zoomend viewreset resize', redraw);
            if (canvas && canvas.parentNode) {
                canvas.parentNode.removeChild(canvas);
            }
            canvas = null;
            mapRef = null;
        }
    });

    /** @type {L.Layer & { redrawHeatmap?: () => void }} */
    const layer = new LayerCtor();
    layer.redrawHeatmap = redraw;
    return layer;
}

/**
 * Synchronizuje vrstvu heatmapy podle state.mapPrefs.overlays.heatmap.
 * @returns {void}
 */
export function syncHeatmapLayer() {
    const map = state.map;
    if (!map) return;
    const enabled = Boolean(state.mapPrefs?.overlays?.heatmap?.enabled);

    if (enabled && !state.appSettings.privateMode) {
        if (!heatmapLayer) {
            heatmapLayer = createHeatmapLayer();
        }
        if (!map.hasLayer(heatmapLayer)) {
            heatmapLayer.addTo(map);
        } else {
            heatmapLayer.redrawHeatmap?.();
        }
    } else if (heatmapLayer && map.hasLayer(heatmapLayer)) {
        map.removeLayer(heatmapLayer);
    }
}

/**
 * @returns {void}
 */
export function initHeatmap() {
    if (heatmapInitialized) return;
    heatmapInitialized = true;
    on('finds:changed', syncHeatmapLayer);
    on('mapPrefs:changed', syncHeatmapLayer);
    on('theme:changed', syncHeatmapLayer);
    on('appSettings:changed', syncHeatmapLayer);
}

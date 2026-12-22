// @ts-check
// Detail pole: název, stav, souhlas majitele a start navádění po řádcích

import { closeModals, openModal } from './dialogs.js';
import { FIELD_STATUS_LABELS, consentStatus, normalizeFieldStatus, sanitizeConsent } from './fields.js';
import { fmtDist } from './geo.js';
import {
    cancelPolygonDrawing,
    deletePolygon,
    formatPolygonArea,
    getPolygonCoveragePct,
    getSelectedPolygonId,
    startEditingPolygon,
    updatePolygon,
    zoomToPolygon
} from './polygons.js';
import { describeRows, getGuidedPolygonId, getRowGuideConfig, startRowGuide } from './rowguide.js';
import { byId, callAction, inputEl, registerAction, selectEl, state, textareaEl, toast } from './state.js';

/** @type {number | null} */
let openId = null;

/** @returns {FieldPolygon | undefined} */
const current = () => state.polygons.find((p) => p.id === openId);

/** @returns {void} */
function renderRowEstimate() {
    const poly = current();
    const el = byId('field-rows-estimate');
    if (!poly || !el) return;
    const est = describeRows(poly, Number(selectEl('field-row-spacing')?.value) || 3, selectEl('field-row-direction')?.value === 'across');
    el.textContent = est
        ? `${est.rows} ${est.rows === 1 ? 'řádek' : (est.rows < 5 ? 'řádky' : 'řádků')}, dohromady ${fmtDist(est.lengthM)} chůze.`
        : 'Na tenhle rozestup je pole moc velké.';
}

/**
 * @param {FieldPolygon} poly
 * @returns {void}
 */
function renderConsentBadge(poly) {
    const el = byId('field-consent-badge');
    if (!el) return;
    const st = consentStatus(poly.consent);
    el.textContent = st.label;
    el.dataset.state = st.state;
}

/**
 * @param {number | null} id
 * @returns {void}
 */
function openFieldSheet(id) {
    openId = id;
    const poly = current();
    if (!poly) return;
    const title = byId('field-title');
    if (title) title.textContent = poly.name;
    const facts = byId('field-facts');
    if (facts) facts.textContent = `${formatPolygonArea(poly.areaM2)} · prohledáno ${getPolygonCoveragePct(poly)} %`;
    renderConsentBadge(poly);

    const name = inputEl('field-name');
    if (name) name.value = poly.name;
    const category = selectEl('field-category');
    if (category) {
        // Starší nebo importované pole může mít kategorii, která v nabídce není.
        if (!Array.from(category.options).some((o) => o.value === poly.category)) category.add(new Option(poly.category, poly.category));
        category.value = poly.category;
    }
    const status = selectEl('field-status');
    if (status) status.value = poly.fieldStatus || '';

    const c = poly.consent;
    const granted = inputEl('field-consent-granted');
    if (granted) granted.checked = Boolean(c?.granted);
    const owner = inputEl('field-consent-owner');
    if (owner) owner.value = c?.owner || '';
    const contact = inputEl('field-consent-contact');
    if (contact) contact.value = c?.contact || '';
    const until = inputEl('field-consent-until');
    if (until) until.value = c?.until || '';
    const note = textareaEl('field-consent-note');
    if (note) note.value = c?.note || '';

    const guide = getRowGuideConfig();
    const spacing = selectEl('field-row-spacing');
    if (spacing) spacing.value = String(guide.spacing);
    const direction = selectEl('field-row-direction');
    if (direction) direction.value = guide.across && guide.polyId === poly.id ? 'across' : 'along';
    const history = inputEl('field-row-history');
    if (history) history.checked = guide.history;
    const sound = inputEl('field-row-sound');
    if (sound) sound.checked = guide.sound;
    const start = byId('btn-field-guide');
    if (start) start.textContent = getGuidedPolygonId() === poly.id ? 'Použít nové nastavení' : 'Vést po řádcích';
    renderRowEstimate();
    openModal(byId('field-modal'), '#btn-field-guide');
}

/** @returns {Promise<void>} */
async function saveField() {
    const poly = current();
    if (!poly) return;
    const consent = sanitizeConsent({
        granted: inputEl('field-consent-granted')?.checked,
        owner: inputEl('field-consent-owner')?.value,
        contact: inputEl('field-consent-contact')?.value,
        until: inputEl('field-consent-until')?.value,
        note: textareaEl('field-consent-note')?.value
    });
    const ok = await updatePolygon(poly.id, {
        name: (inputEl('field-name')?.value || '').trim() || poly.name,
        category: selectEl('field-category')?.value || poly.category,
        fieldStatus: normalizeFieldStatus(selectEl('field-status')?.value),
        consent: consent || undefined
    });
    if (!ok) {
        toast('Pole se nepodařilo uložit.');
        return;
    }
    closeModals();
    toast('Pole uloženo.', 1800);
}

/** @returns {void} */
export function initFieldSheet() {
    const status = selectEl('field-status');
    if (status) for (const [value, label] of Object.entries(FIELD_STATUS_LABELS)) status.add(new Option(label, value));
    for (const id of ['field-row-spacing', 'field-row-direction']) byId(id)?.addEventListener('change', renderRowEstimate);

    registerAction('field:open', openFieldSheet);
    registerAction('polygon:deselect', cancelPolygonDrawing);
    registerAction('polygon-detail', () => openFieldSheet(getSelectedPolygonId()));
    registerAction('field-save', saveField);
    registerAction('field-guide', () => {
        if (openId === null) return;
        void startRowGuide({
            polyId: openId,
            spacing: Number(selectEl('field-row-spacing')?.value) || 3,
            across: selectEl('field-row-direction')?.value === 'across',
            history: inputEl('field-row-history')?.checked !== false,
            sound: inputEl('field-row-sound')?.checked === true
        });
    });
    registerAction('field-show', () => {
        closeModals();
        if (openId !== null) zoomToPolygon(openId);
    });
    registerAction('field-edit', () => {
        closeModals();
        if (openId === null) return;
        zoomToPolygon(openId);
        startEditingPolygon(openId);
    });
    registerAction('field-delete', () => {
        closeModals();
        if (openId !== null) void deletePolygon(openId);
    });
}

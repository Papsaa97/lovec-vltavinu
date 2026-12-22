// @ts-check
// Poslání kompletní zálohy .zip jako souboru přes sdílení telefonu (Položka 31)

import { callAction, clearUnsavedChanges, registerAction, toast } from './state.js';

/**
 * @returns {Promise<void>}
 */
export async function shareBackupZip() {
    try {
        /** @type {Uint8Array | null} */
        const zipBytes = await callAction('logbook:buildZipBytes');
        if (!zipBytes || !zipBytes.length) return;
        const filename = `lovec-vltavinu-${new Date().toISOString().slice(0, 10)}.zip`;
        const file = new File([new Uint8Array(zipBytes)], filename, { type: 'application/zip' });
        if (navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) {
            await navigator.share({
                title: 'Lovec Vltavínů – Záloha ZIP',
                text: 'Kompletní záloha sbírky vltavínů, fotek a tras.',
                files: [file]
            });
            clearUnsavedChanges();
            toast('Záloha připravena ke sdílení.');
            return;
        }
        await callAction('logbook:exportZip');
    } catch {
        toast('Sdílení zálohy bylo zrušeno nebo není podporováno.');
    }
}

/**
 * @returns {void}
 */
export function initCloud() {
    registerAction('share-zip', shareBackupZip);
}

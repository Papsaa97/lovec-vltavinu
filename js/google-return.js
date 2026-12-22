// @ts-check
// Návrat z přihlášení u Googlu: pošle kód zpátky do appky, ze které člověk přišel. Jinam než na známé adresy ne.
import { GOOGLE_APPS } from './data.js';

const query = new URLSearchParams(location.search);
const target = /** @type {Record<string, string>} */ (GOOGLE_APPS)[(query.get('state') || '').charAt(0)];
if (target) {
    const back = new URLSearchParams();
    for (const key of ['code', 'state', 'error']) {
        const value = query.get(key);
        if (value) back.set(key, value);
    }
    // Kód jde za křížkem, takže se neposílá na server ani se nezapíše do záznamů.
    location.replace(`${target}#google?${back}`);
} else {
    const el = document.getElementById('zprava');
    if (el) el.textContent = 'Tahle stránka patří k přihlášení. Vraťte se do appky Lovec Vltavínů a zkuste to znovu.';
}

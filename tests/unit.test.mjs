import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
    DEFAULT_SITES,
    REGION_DATA,
    REGION_DEFAULTS,
    SITE_TYPES,
    typeOf
} from '../js/data.js';
import {
    fmtCoord,
    fmtDist,
    haversineDistance,
    isValidCoord
} from '../js/geo.js';
import {
    buildBackupObject,
    buildGpx,
    dataUrlToBytes,
    esc,
    formatSafeIsoTime,
    isSafeImageDataUrl,
    parseBackupPayload,
    sanitizeFind,
    sanitizeSite
} from '../js/io.js';

describe('Databáze lokalit (js/data.js)', () => {
    it('obsahuje přesně 199 výchozích lokalit s platnými souřadnicemi a typy', () => {
        assert.equal(DEFAULT_SITES.length, 199);
        for (const site of DEFAULT_SITES) {
            assert.equal(typeof site.name, 'string');
            assert.ok(site.name.trim().length > 0, `Prázdný název lokality`);
            assert.ok(isValidCoord(site.lat, site.lng), `Neplatné souřadnice u ${site.name}`);
            assert.ok(Object.hasOwn(SITE_TYPES, site.type), `Neznámý typ ${site.type} u ${site.name}`);
        }
    });

    it('každý typ lokality má odpovídající záznamy v REGION_DATA a REGION_DEFAULTS', () => {
        for (const [typeKey, meta] of Object.entries(SITE_TYPES)) {
            assert.ok(Object.hasOwn(REGION_DATA, meta.region), `Chybí REGION_DATA pro ${typeKey} (${meta.region})`);
            assert.ok(Object.hasOwn(REGION_DEFAULTS, meta.region), `Chybí REGION_DEFAULTS pro ${typeKey} (${meta.region})`);
        }
        assert.equal(typeOf({ type: 'unknown' }), SITE_TYPES.safe);
    });
});

describe('Geografické výpočty (js/geo.js)', () => {
    it('validuje souřadnice včetně hranic a nuly', () => {
        assert.equal(isValidCoord(0, 0), true);
        assert.equal(isValidCoord(48.818, 14.562), true);
        assert.equal(isValidCoord(-90, 180), true);
        assert.equal(isValidCoord(90.1, 14), false);
        assert.equal(isValidCoord(49, -180.1), false);
        assert.equal(isValidCoord(null, 14), false);
        assert.equal(isValidCoord('', 14), false);
        assert.equal(isValidCoord(NaN, 14), false);
        assert.equal(isValidCoord('49.0', '14.5'), true);
    });

    it('počítá Haversinovu vzdálenost mezi Chlumem a Besednicí (~2.7 km)', () => {
        assert.equal(haversineDistance(48.818, 14.562, 48.818, 14.562), 0);
        const dist = haversineDistance(48.818, 14.562, 48.7945, 14.553);
        assert.ok(dist > 2500 && dist < 2900, `Neočekávaná vzdálenost: ${dist}`);
    });

    it('formátuje souřadnice a vzdálenosti', () => {
        assert.equal(fmtCoord(48.818, 14.562), '48.81800, 14.56200');
        assert.equal(fmtCoord(null, 14), '-');
        assert.equal(fmtDist(340), '340 m');
        assert.equal(fmtDist(340, true), '340m');
        assert.equal(fmtDist(2750), '2.75 km');
        assert.equal(fmtDist(2750, true), '2.8km');
    });
});

describe('Bezpečnost, sanitizace, import a export GPX/JSON (js/io.js)', () => {
    it('escapuje nebezpečné znaky HTML a XML', () => {
        assert.equal(esc('<script>alert("x") & \'y\'</script>'), '&lt;script&gt;alert(&quot;x&quot;) &amp; &#39;y&#39;&lt;/script&gt;');
    });

    it('povolí pouze bezpečné base64 obrázky JPEG/PNG/WebP', () => {
        const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
        assert.equal(isSafeImageDataUrl(tinyPng), true);
        assert.equal(isSafeImageDataUrl('data:image/jpeg;base64,/9j/4AAQSkZJRg=='), true);
        assert.equal(isSafeImageDataUrl('https://evil.example/tracker.png'), false);
        assert.equal(isSafeImageDataUrl('javascript:alert(1)'), false);
        assert.equal(isSafeImageDataUrl('data:image/svg+xml;base64,PHN2Zy8+'), false);
        assert.equal(isSafeImageDataUrl('data:image/png;base64,'), false);

        const decoded = dataUrlToBytes(tinyPng);
        assert.ok(decoded);
        assert.equal(decoded.mimeType, 'image/png');
        assert.ok(decoded.bytes.length > 10);
    });

    it('zpracuje zálohu v2/v3, vyčlení fotky pro IndexedDB a zablokuje cizí URL', () => {
        const validImg = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
        const json = JSON.stringify({
            sites: [
                { name: 'Test', lat: 48.9, lng: 14.5, type: 'safe', risks: 'NPR Zákaz!' },
                { name: 'Špatná', lat: 999, lng: 14.5 }
            ],
            finds: [
                { id: 1000, lat: 48.8, lng: 14.5, customName: '<b>Nález</b>', image: validImg },
                { id: 1000, lat: 48.81, lng: 14.51, customName: 'Útok', image: 'https://evil.example/x.png' }
            ]
        });

        const res = parseBackupPayload(json, 5000);
        assert.equal(res.sites.length, 1);
        assert.equal(res.sites[0].risks, 'NPR Zákaz!');
        assert.equal(res.finds.length, 2);
        assert.equal(res.skippedCount, 1);
        assert.equal(res.blockedImages, 1);

        assert.equal(res.finds[0].id, 1000);
        assert.equal(res.finds[0].hasPhoto, true);
        assert.equal('image' in res.finds[0], false);
        assert.equal(res.inlinePhotos.get(1000), validImg);

        assert.equal(res.finds[1].id, 1001);
        assert.equal(res.finds[1].hasPhoto, false);
        assert.equal(res.inlinePhotos.has(1001), false);
    });

    it('podporuje historický PDF formát { sites, regions } i ploché pole nálezů', () => {
        const pdfDb = JSON.stringify({
            regions: { jizni_cechy: { title: 'JČ' } },
            sites: [{ name: 'Ukázka', lat: 48.945, lng: 14.452, type: 'safe', depth: 'Ornice 0-30 cm' }]
        });
        const r1 = parseBackupPayload(pdfDb);
        assert.equal(r1.sites.length, 1);
        assert.equal(r1.sites[0].depth, 'Ornice 0-30 cm');
        assert.equal(r1.finds, null);

        const flatFinds = JSON.stringify([
            { id: 1700000000000, date: '24.11.2025', note: 'Ježek', lat: 48.8, lng: 14.55, image: null }
        ]);
        const r2 = parseBackupPayload(flatFinds);
        assert.equal(r2.sites, null);
        assert.equal(r2.finds.length, 1);
        assert.equal(r2.finds[0].note, 'Ježek');
    });

    it('vytvoří validní escapovaný GPX i při neplatném časovém razítku', () => {
        assert.equal(formatSafeIsoTime(1e25), null);
        assert.equal(formatSafeIsoTime(-1), null);
        assert.ok(formatSafeIsoTime(1700000000000));

        const gpx = buildGpx([
            { id: 1700000000000, lat: 48.8, lng: 14.5, customName: 'A & B', note: '1 < 2 > 0', weight: '5.5', state: 'Celotvar' },
            { id: 9e20, lat: 48.9, lng: 14.6, customName: 'Bez času', note: 'OK' }
        ]);
        assert.ok(gpx.includes('<name>A &amp; B</name>'));
        assert.ok(gpx.includes('1 &lt; 2 &gt; 0'));
        assert.ok(gpx.includes('<time>'));
        assert.ok(gpx.includes('<name>Bez času</name>'));
        assert.doesNotThrow(() => buildGpx([{ id: 'bad', lat: 49, lng: 14 }]));
    });

    it('sanitizeSite a sanitizeFind zachovají platná pole a odstraní neplatné záznamy', () => {
        assert.equal(sanitizeSite({ name: '', lat: 49, lng: 14 }), null);
        assert.equal(sanitizeSite({ name: 'OK', lat: 49, lng: 14, type: 'neexistuje' }).type, 'safe');
        assert.equal(sanitizeFind({ lat: null, lng: 14 }, 1).find, null);
        const backup = buildBackupObject({
            sites: [{ name: 'S', lat: 49, lng: 14, type: 'safe' }],
            finds: [{ id: 42, lat: 49, lng: 14, hasPhoto: true }],
            photoDataUrls: null,
            includeSites: true
        });
        assert.equal(backup.version, 3);
        assert.equal(backup.finds[0].hasPhoto, false);
    });
});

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
    bearingToCardinal,
    buildMapyCzUrl,
    buildNavigationUrl,
    calculateBearing,
    computeTrackDistance,
    findNearestSite,
    fmtCoord,
    fmtDist,
    fmtDuration,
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
    sanitizeSite,
    sanitizeTrack
} from '../js/io.js';
import {
    MAX_OFFLINE_TILES_PER_BATCH,
    buildTileUrl,
    getTilesForBounds,
    latLngToTile
} from '../js/tiles.js';
import { analyzeHourlyPrecipitation } from '../js/weather.js';

describe('Databáze lokalit (js/data.js)', () => {
    it('obsahuje přesně 199 výchozích lokalit s platnými souřadnicemi a typy', () => {
        assert.equal(DEFAULT_SITES.length, 199);
        for (const site of DEFAULT_SITES) {
            assert.equal(typeof site.name, 'string');
            assert.ok(site.name.trim().length > 0, 'Prázdný název lokality');
            assert.ok(isValidCoord(site.lat, site.lng), `Neplatné souřadnice u ${site.name}`);
            assert.ok(Object.hasOwn(SITE_TYPES, site.type), `Neznámý typ ${site.type} u ${site.name}`);
        }
    });

    it('každý typ lokality má odpovídající záznamy v REGION_DATA a REGION_DEFAULTS a nepoužívá purple v dark modu', () => {
        for (const [typeKey, meta] of Object.entries(SITE_TYPES)) {
            assert.ok(Object.hasOwn(REGION_DATA, meta.region), `Chybí REGION_DATA pro ${typeKey}`);
            assert.ok(Object.hasOwn(REGION_DEFAULTS, meta.region), `Chybí REGION_DEFAULTS pro ${typeKey}`);
            assert.ok(!meta.text.includes('purple') && !meta.text.includes('fuchsia'), `Zakázaná fialová u ${typeKey}`);
        }
        assert.equal(typeOf({ type: 'unknown' }), SITE_TYPES.safe);
    });
});

describe('Geografické výpočty, azimut a Mapy.cz (js/geo.js)', () => {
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

    it('počítá Haversinovu vzdálenost, azimut a nejbližší lokalitu', () => {
        assert.equal(haversineDistance(48.818, 14.562, 48.818, 14.562), 0);
        const dist = haversineDistance(48.818, 14.562, 48.7945, 14.553);
        assert.ok(dist > 2500 && dist < 2900, `Neočekávaná vzdálenost: ${dist}`);

        const northBearing = calculateBearing(48.8, 14.5, 49.0, 14.5);
        assert.ok(northBearing < 1 || northBearing > 359);
        assert.equal(bearingToCardinal(0), 'S');
        assert.equal(bearingToCardinal(45), 'SV');
        assert.equal(bearingToCardinal(90), 'V');
        assert.equal(bearingToCardinal(180), 'J');
        assert.equal(bearingToCardinal(270), 'Z');

        const nearest = findNearestSite(48.8181, 14.5621, DEFAULT_SITES);
        assert.ok(nearest);
        assert.equal(nearest.site.name, 'Chlum - Sever');
        assert.ok(nearest.distance < 30);
    });

    it('počítá délku trasy a formátuje čas i odkazy Mapy.cz', () => {
        const d = computeTrackDistance([
            [48.818, 14.562],
            [48.819, 14.562],
            [48.820, 14.562]
        ]);
        assert.ok(d > 200 && d < 250);
        assert.equal(fmtDuration(75), '01:15');
        assert.equal(fmtDuration(3665), '1:01:05');
        assert.equal(fmtCoord(48.818, 14.562), '48.81800, 14.56200');
        assert.equal(fmtDist(340), '340 m');
        assert.equal(fmtDist(2750, true), '2.8km');
        assert.ok(buildMapyCzUrl(48.818, 14.562).includes('mapy.cz/zakladni?x=14.562000&y=48.818000'));
        assert.ok(buildNavigationUrl(48.818, 14.562).includes('destination=48.818000,14.562000'));
    });
});

describe('Srážkový pomocník Po dešti (js/weather.js)', () => {
    it('vyhodnotí ideální podmínky po vydatném dešti a sucho bez deště', () => {
        const times = Array.from({ length: 96 }, (_, i) => new Date(Date.UTC(2026, 9, 1, i)).toISOString());
        const wetPrecip = times.map((_, i) => (i >= 50 && i <= 60 ? 1.2 : 0));
        const resWet = analyzeHourlyPrecipitation(
            {
                current: { time: times[71], temperature_2m: 14.2, precipitation: 0 },
                hourly: { time: times, precipitation: wetPrecip }
            },
            times[71]
        );
        assert.equal(resWet.rating, 'ideal');
        assert.ok(resWet.rain72h >= 12);
        assert.equal(resWet.currentTemp, 14.2);

        const dryPrecip = times.map(() => 0);
        const resDry = analyzeHourlyPrecipitation(
            {
                current: { time: times[71], temperature_2m: 18, precipitation: 0 },
                hourly: { time: times, precipitation: dryPrecip }
            },
            times[71]
        );
        assert.equal(resDry.rating, 'dry');
        assert.equal(resDry.rain72h, 0);
    });
});

describe('Výpočet mapových dlaždic pro offline režim (js/tiles.js)', () => {
    it('převádí souřadnice na XYZ dlaždice a respektuje limit dávky', () => {
        const tile = latLngToTile(48.818, 14.562, 13);
        assert.equal(tile.z, 13);
        assert.ok(tile.x > 4000 && tile.y > 2500);
        assert.ok(buildTileUrl('topo', 13, tile.x, tile.y).includes('opentopomap.org/13/'));

        const small = getTilesForBounds({ north: 48.82, south: 48.815, east: 14.57, west: 14.56 }, 14, 15, 'osm');
        assert.ok(small.urls.length > 0 && small.urls.length <= MAX_OFFLINE_TILES_PER_BATCH);
        assert.equal(small.capped, false);

        const huge = getTilesForBounds({ north: 50.0, south: 48.5, east: 16.5, west: 14.0 }, 12, 15, 'sat');
        assert.equal(huge.urls.length, MAX_OFFLINE_TILES_PER_BATCH);
        assert.equal(huge.capped, true);
    });
});

describe('Bezpečnost, sanitizace, trasy výprav a export GPX/JSON (js/io.js)', () => {
    it('escapuje nebezpečné znaky HTML a XML a validuje obrázky', () => {
        assert.equal(esc('<script>alert("x") & \'y\'</script>'), '&lt;script&gt;alert(&quot;x&quot;) &amp; &#39;y&#39;&lt;/script&gt;');
        const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
        assert.equal(isSafeImageDataUrl(tinyPng), true);
        assert.equal(isSafeImageDataUrl('https://evil.example/tracker.png'), false);
        assert.equal(isSafeImageDataUrl('data:image/svg+xml;base64,PHN2Zy8+'), false);
        assert.ok(dataUrlToBytes(tinyPng));
    });

    it('zpracuje zálohu včetně tras výprav a zablokuje cizí URL fotek', () => {
        const validImg = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
        const json = JSON.stringify({
            sites: [{ name: 'Test', lat: 48.9, lng: 14.5, type: 'safe', risks: 'NPR Zákaz!' }],
            finds: [
                { id: 1000, lat: 48.8, lng: 14.5, customName: 'Nález', image: validImg },
                { id: 1000, lat: 48.81, lng: 14.51, customName: 'Útok', image: 'https://evil.example/x.png' }
            ],
            tracks: [
                { id: 2000, name: 'Česání pole', durationSec: 900, points: [[48.818, 14.562, 1700000000000], [48.819, 14.563, 1700000060000]] },
                { id: 2001, name: 'Neplatná trasa s 1 bodem', points: [[48.8, 14.5]] }
            ]
        });

        const res = parseBackupPayload(json, 5000);
        assert.equal(res.sites.length, 1);
        assert.equal(res.finds.length, 2);
        assert.equal(res.tracks.length, 1);
        assert.equal(res.tracks[0].name, 'Česání pole');
        assert.ok(res.tracks[0].distanceM > 100);
        assert.equal(res.blockedImages, 1);
        assert.equal(res.inlinePhotos.get(1000), validImg);
    });

    it('podporuje historický PDF formát { sites, regions } i ploché pole nálezů', () => {
        const pdfDb = JSON.stringify({
            regions: { jizni_cechy: { title: 'JČ' } },
            sites: [{ name: 'Ukázka', lat: 48.945, lng: 14.452, type: 'safe', depth: 'Ornice 0-30 cm' }]
        });
        assert.equal(parseBackupPayload(pdfDb).sites.length, 1);

        const flatFinds = JSON.stringify([
            { id: 1700000000000, date: '24.11.2025', note: 'Ježek', lat: 48.8, lng: 14.55, image: null }
        ]);
        assert.equal(parseBackupPayload(flatFinds).finds.length, 1);
    });

    it('vytvoří validní escapovaný GPX s waypointy nálezů i trasami výprav (<trk>)', () => {
        assert.equal(formatSafeIsoTime(1e25), null);
        const track = sanitizeTrack({
            id: 1700000000000,
            name: 'Pole & les',
            points: [[48.818, 14.562, 1700000000000], [48.819, 14.563, 1700000030000]]
        }, 1);

        const gpx = buildGpx(
            [{ id: 1700000000000, lat: 48.8, lng: 14.5, customName: 'A & B', note: '1 < 2', weight: '5.5' }],
            [track]
        );
        assert.ok(gpx.includes('<wpt lat="48.8" lon="14.5">'));
        assert.ok(gpx.includes('<name>A &amp; B</name>'));
        assert.ok(gpx.includes('<trk><name>Pole &amp; les</name><trkseg>'));
        assert.ok(gpx.includes('<trkpt lat="48.818" lon="14.562">'));

        const backup = buildBackupObject({
            sites: [{ name: 'S', lat: 49, lng: 14, type: 'safe' }],
            finds: [{ id: 42, lat: 49, lng: 14, hasPhoto: true }],
            tracks: [track],
            photoDataUrls: null,
            includeSites: true
        });
        assert.equal(backup.tracks.length, 1);
        assert.equal(sanitizeSite({ name: '', lat: 49, lng: 14 }), null);
        assert.equal(sanitizeFind({ lat: null, lng: 14 }, 1).find, null);
    });
});

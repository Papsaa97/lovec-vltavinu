// @ts-check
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
    computeFieldCoverage,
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
    buildCsv,
    buildGpx,
    computePolygonAreaM2,
    dataUrlToBytes,
    esc,
    formatSafeIsoTime,
    isSafeImageDataUrl,
    mergeBackupCollections,
    parseBackupPayload,
    parseGpx,
    sanitizeFind,
    sanitizePolygon,
    sanitizeSite,
    sanitizeSiteMetaMap,
    sanitizeTrack
} from '../js/io.js';
import { GET as googleGet, POST as googlePost, seal, unseal } from '../api/google.js';
import { expiredSnapshots } from '../js/google.js';
import { sanitizePosition, sanitizeSharedTrack } from '../js/group.js';
import { consentStatus, sanitizeConsent, scorePlace } from '../js/fields.js';
import { buildFieldPlan, createGuide, isRowDone, locateOnRow, longestEdgeAngle, markWalked, nextRow, seedWalked, stepGuide } from '../js/rows.js';
import {
    decryptBytes,
    deriveVaultKeys,
    encryptBytes,
    formatBackupCode,
    generateBackupCode,
    normalizeBackupCode,
    packJson,
    photoVaultName,
    unpackJson,
    deriveTripKeys,
    TRIP_CODE_LENGTH
} from '../js/vault.js';
import { createBackupZip, extractBackupZip } from '../js/zip.js';
import { computeLockoutMs, hashPinPbkdf2 } from '../js/lock.js';
import {
    MAX_OFFLINE_TILES_PER_BATCH,
    buildTileUrl,
    downloadTilesToCache,
    getTilesForBounds,
    latLngToTile
} from '../js/tiles.js';
import {
    WEATHER_CACHE_MAX_ENTRIES,
    WEATHER_CACHE_TTL_MS,
    analyzeHourlyPrecipitation,
    buildWeatherCacheKey,
    readPersistedWeather,
    writePersistedWeather
} from '../js/weather.js';
import { sanitizeTrackDraft } from '../js/storage.js';
import {
    callAction,
    clearUnsavedChanges,
    emit,
    markUnsavedChange,
    on,
    registerAction,
    resolveNearestSiteLabel,
    setSites,
    state
} from '../js/state.js';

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
        assert.equal(isValidCoord(Infinity, 14), false);
        assert.equal(isValidCoord(undefined, 14), false);
        assert.equal(isValidCoord(true, false), false);
        assert.equal(isValidCoord(' ', ' '), false);
        assert.equal(isValidCoord('\t\n ', '14.5'), false);
        assert.equal(isValidCoord([], []), false);
        assert.equal(isValidCoord([49], [14.5]), false);
        assert.equal(isValidCoord({}, {}), false);
        assert.equal(isValidCoord('49.0', '14.5'), true);
        assert.equal(isValidCoord('48.818', '14.562'), true);
        assert.equal(isValidCoord(' 48.818 ', ' 14.562 '), true);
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
        assert.ok(resWet);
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
        assert.ok(resDry);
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
        assert.ok(res.sites);
        assert.ok(res.finds);
        assert.ok(res.tracks);
        assert.equal(res.sites.length, 1);
        assert.equal(res.finds.length, 2);
        assert.equal(res.tracks.length, 1);
        assert.equal(res.tracks[0].name, 'Česání pole');
        assert.ok(res.tracks[0].distanceM > 100);
        assert.equal(res.blockedImages, 1);
        assert.equal(res.inlinePhotos.get(1000), validImg);
        assert.equal(res.emptyWarning, false);
    });

    it('podporuje historický PDF formát { sites, regions } i ploché pole nálezů', () => {
        const pdfDb = JSON.stringify({
            regions: { jizni_cechy: { title: 'JČ' } },
            sites: [{ name: 'Ukázka', lat: 48.945, lng: 14.452, type: 'safe', depth: 'Ornice 0-30 cm' }]
        });
        const parsedPdf = parseBackupPayload(pdfDb);
        assert.ok(parsedPdf.sites);
        assert.equal(parsedPdf.sites.length, 1);

        const flatFinds = JSON.stringify([
            { id: 1700000000000, date: '24.11.2025', note: 'Ježek', lat: 48.8, lng: 14.55, image: null }
        ]);
        const parsedFlat = parseBackupPayload(flatFinds);
        assert.ok(parsedFlat.finds);
        assert.equal(parsedFlat.finds.length, 1);
    });

    it('odmítne prázdné a kompletně poškozené zálohy bez smazání dat (Item 43)', () => {
        const emptyArr = parseBackupPayload('[]');
        assert.equal(emptyArr.sites, null);
        assert.equal(emptyArr.finds, null);
        assert.equal(emptyArr.tracks, null);
        assert.equal(emptyArr.emptyWarning, true);

        const emptyObj = parseBackupPayload('{}');
        assert.equal(emptyObj.sites, null);
        assert.equal(emptyObj.finds, null);
        assert.equal(emptyObj.tracks, null);
        assert.equal(emptyObj.emptyWarning, true);

        const emptyFinds = parseBackupPayload('{"finds":[]}');
        assert.equal(emptyFinds.finds, null);
        assert.equal(emptyFinds.emptyWarning, true);

        const emptyAll = parseBackupPayload('{"sites":[],"finds":[],"tracks":[]}');
        assert.equal(emptyAll.sites, null);
        assert.equal(emptyAll.finds, null);
        assert.equal(emptyAll.tracks, null);
        assert.equal(emptyAll.emptyWarning, true);

        const corruptFinds = parseBackupPayload('{"finds":[{"bad":true},{"lat":999,"lng":14}]}');
        assert.equal(corruptFinds.finds, null);
        assert.equal(corruptFinds.skippedCount, 2);
        assert.equal(corruptFinds.emptyWarning, true);

        const partialBackup = parseBackupPayload('{"sites":[{"name":"Test","lat":48.9,"lng":14.5}],"finds":[{"bad":true}]}');
        assert.ok(partialBackup.sites);
        assert.equal(partialBackup.sites.length, 1);
        assert.equal(partialBackup.finds, null);
        assert.equal(partialBackup.skippedCount, 1);
        assert.equal(partialBackup.emptyWarning, false);

        const corruptTracks = parseBackupPayload('{"tracks":[{"id":1,"points":[[48.8,14.5]]}]}');
        assert.equal(corruptTracks.tracks, null);
        assert.equal(corruptTracks.skippedCount, 1);
        assert.equal(corruptTracks.emptyWarning, true);

        const corruptFlat = parseBackupPayload('[{"id":1,"bad":true}]');
        assert.equal(corruptFlat.finds, null);
        assert.equal(corruptFlat.sites, null);
        assert.equal(corruptFlat.skippedCount, 1);
        assert.equal(corruptFlat.emptyWarning, true);

        const nullPayload = parseBackupPayload('null');
        assert.equal(nullPayload.sites, null);
        assert.equal(nullPayload.finds, null);
        assert.equal(nullPayload.tracks, null);
        assert.equal(nullPayload.emptyWarning, true);

        const strPayload = parseBackupPayload('"hello"');
        assert.equal(strPayload.sites, null);
        assert.equal(strPayload.finds, null);
        assert.equal(strPayload.tracks, null);
        assert.equal(strPayload.emptyWarning, true);

        const whitespaceFinds = parseBackupPayload('{"finds":[{"lat":" ","lng":" "}]}');
        assert.equal(whitespaceFinds.finds, null);
        assert.equal(whitespaceFinds.skippedCount, 1);
        assert.equal(whitespaceFinds.emptyWarning, true);

        const whitespaceAndArrayFinds = parseBackupPayload('{"finds":[{"lat":" ","lng":" "},{"lat":[],"lng":[]}]}');
        assert.equal(whitespaceAndArrayFinds.finds, null);
        assert.equal(whitespaceAndArrayFinds.skippedCount, 2);
        assert.equal(whitespaceAndArrayFinds.emptyWarning, true);

        const protoPayload = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"prototype":{"polluted":true},"name":"X","lat":49,"lng":14.5}');
        const cleanSite = sanitizeSite(protoPayload);
        assert.ok(cleanSite);
        assert.equal(cleanSite.name, 'X');
        assert.equal(cleanSite.lat, 49);
        assert.equal(cleanSite.lng, 14.5);
        assert.equal(Object.hasOwn(cleanSite, '__proto__'), false);
        assert.equal(Object.hasOwn(cleanSite, 'constructor'), false);
        assert.equal(Object.hasOwn(cleanSite, 'prototype'), false);
        assert.equal(Object.hasOwn(Object.prototype, 'polluted'), false);
        assert.equal(Reflect.get(Object.prototype, 'polluted'), undefined);

        assert.equal(sanitizeSite([1, 2]), null);
        assert.equal(sanitizeFind([1, 2], 1).find, null);
        assert.equal(sanitizeTrack([1, 2], 1), null);
    });

    it('vytvoří validní escapovaný GPX s waypointy nálezů i trasami výprav (<trk>)', () => {
        assert.equal(formatSafeIsoTime(1e25), null);
        const track = sanitizeTrack({
            id: 1700000000000,
            name: 'Pole & les',
            points: [[48.818, 14.562, 1700000000000], [48.819, 14.563, 1700000030000]]
        }, 1);
        assert.ok(track);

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
        assert.ok(backup.tracks);
        assert.equal(backup.tracks.length, 1);
        assert.equal(sanitizeSite({ name: '', lat: 49, lng: 14 }), null);
        assert.equal(sanitizeFind({ lat: null, lng: 14 }, 1).find, null);
    });
});

describe('Sdílený stav, sběrnice událostí a registr akcí (js/state.js)', () => {
    it('spravuje události, akce, počitadlo neuložených změn a nejbližší lokalitu', () => {
        let received = 0;
        const off = on('test:ping', (val) => { received += Number(val || 0); });
        emit('test:ping', 3);
        off();
        emit('test:ping', 5);
        assert.equal(received, 3);

        registerAction('test:sum', (a, b) => Number(a) + Number(b));
        assert.equal(callAction('test:sum', 4, 6), 10);

        clearUnsavedChanges();
        assert.equal(markUnsavedChange(), 1);
        assert.equal(markUnsavedChange(2), 3);
        clearUnsavedChanges();
        assert.equal(state.backupStatus.unsavedCount, 0);

        setSites(DEFAULT_SITES.slice());
        assert.equal(resolveNearestSiteLabel(48.8181, 14.5621), 'Chlum - Sever');
    });
});

import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import {
    pointInPolygon,
    pointInRing
} from '../js/geo.js';
import {
    generateSiteSlug,
    normalizeSearchText
} from '../js/io.js';
import {
    MAP_LAYERS,
    MAP_OVERLAYS,
    estimateTilesBytes,
    tileToMercatorBbox
} from '../js/tiles.js';
import {
    computeClusters,
    getClusterSizeClass,
    latLngToWorldPixel
} from '../js/cluster.js';
import {
    checkProtectedAreas,
    findOfflineProtectedAreas,
    identifyOnlineProtectedAreas,
    sortAndDedupeAopkHits
} from '../js/aopk.js';
import { upgradeStoredSites } from '../js/sites.js';

describe('M2 Obohacení 199 lokalit (Item 26 & js/io.js)', () => {
    it('každá ze 199 lokalit má unikátní deterministický id slug, popis a zachované testovací zámky', () => {
        const ids = new Set();
        for (const site of DEFAULT_SITES) {
            assert.equal(typeof site.id, 'string');
            assert.equal(site.id, generateSiteSlug(site.name));
            assert.ok(!ids.has(site.id), `Duplicitní id: ${site.id}`);
            ids.add(site.id);

            assert.equal(typeof site.desc, 'string');
            assert.ok((site.desc || '').trim().length > 15, `Chybí popis u ${site.name}`);
            assert.ok((site.sediment || '').trim().length > 0, `Chybí sediment u ${site.name}`);
            assert.ok((site.color || '').trim().length > 0, `Chybí barva u ${site.name}`);
        }
        assert.equal(ids.size, 199);

        const certova = DEFAULT_SITES.find((s) => s.name === 'Čertova Stěna');
        assert.ok(certova && (certova.risks || '').includes('NPR Zákaz!'));

        const mohelno = DEFAULT_SITES.find((s) => s.name === 'Mohelno');
        assert.ok(mohelno && (mohelno.risks || '').includes('NPR Zákaz.'));

        const dukovany = DEFAULT_SITES.find((s) => s.name === 'Dukovany');
        assert.ok(dukovany && (dukovany.risks || '').includes('Průmysl.'));

        assert.equal(normalizeSearchText('Čertova Stěna'), 'certova stena');
        const sanitized = sanitizeSite({ name: 'Nová Lokalita Říčany', lat: 49.1, lng: 14.2, isPrivate: true });
        assert.ok(sanitized);
        assert.equal(sanitized.id, 'nova-lokalita-ricany');
        assert.equal(sanitized.isPrivate, true);
    });
});

describe('M2 České GIS vrstvy, BBOX projekce a odhad velikosti (js/tiles.js)', () => {
    it('správně počítá Web Mercator BBOX a generuje shodná export URL pro DMR 5G, ČGS a AOPK', () => {
        const world = tileToMercatorBbox(0, 0, 0);
        assert.ok(Math.abs(world.xmin + 20037508.342789244) < 1e-3);
        assert.ok(Math.abs(world.xmax - 20037508.342789244) < 1e-3);
        assert.ok(Math.abs(world.ymin + 20037508.342789244) < 1e-3);
        assert.ok(Math.abs(world.ymax - 20037508.342789244) < 1e-3);

        const tile = latLngToTile(48.818, 14.562, 14);
        const dmrUrl = buildTileUrl('dmr5g', tile.z, tile.x, tile.y);
        assert.ok(dmrUrl.includes('ags.cuzk.gov.cz/arcgis2/rest/services/dmr5g/ImageServer/exportImage'));
        assert.ok(dmrUrl.includes('GrayscaleHillshade'));
        assert.ok(dmrUrl.includes('bboxSR=3857'));

        const geoUrl = buildTileUrl('geology', tile.z, tile.x, tile.y);
        assert.ok(geoUrl.includes('mapy.geology.cz/arcgis/rest/services/Geologie/GEOCR50_mobil/MapServer/export'));

        const aopkUrl = buildTileUrl('protected', tile.z, tile.x, tile.y);
        assert.ok(aopkUrl.includes('gis.nature.cz/arcgis/rest/services/UzemniOchrana/ChranUzemi/MapServer/export'));
        assert.ok(aopkUrl.includes('dynamicLayers='));
    });

    it('hlídá minimální zoom u ČÚZK vrstev, vyloučení online-only WMS z offline stažení a odhad MB', () => {
        assert.equal(MAP_LAYERS.topo.cors, false);
        assert.equal(MAP_OVERLAYS.katastr.offlineSupported, false);
        assert.equal(MAP_OVERLAYS.lpis.offlineSupported, false);

        const ortoPlan = getTilesForBounds({ north: 48.82, south: 48.81, east: 14.57, west: 14.56 }, 2, 7, 'ortofoto');
        assert.equal(ortoPlan.zStart, 6);
        assert.ok(!ortoPlan.urls.some((u) => u.includes('/tile/5/')));

        const ztmPlan = getTilesForBounds({ north: 48.82, south: 48.81, east: 14.57, west: 14.56 }, 3, 7, 'ztm');
        assert.equal(ztmPlan.zStart, 6);

        const katPlan = getTilesForBounds({ north: 48.82, south: 48.81, east: 14.57, west: 14.56 }, 16, 17, 'katastr');
        assert.equal(katPlan.urls.length, 0);
        const lpisPlan = getTilesForBounds({ north: 48.82, south: 48.81, east: 14.57, west: 14.56 }, 15, 16, 'lpis');
        assert.equal(lpisPlan.urls.length, 0);

        const smallBytes = estimateTilesBytes(10, ['osm']);
        const largeBytes = estimateTilesBytes(40, ['ortofoto']);
        assert.ok(smallBytes > 0 && largeBytes > smallBytes);
    });
});

describe('M2 Point-in-Polygon a AOPK offline/online ochrana (js/geo.js & js/aopk.js)', () => {
    it('detekuje bod v polygonu bez ohledu na směr vinutí včetně děr a MultiPolygonů', () => {
        const ccwRing = [[14.0, 48.0], [15.0, 48.0], [15.0, 49.0], [14.0, 49.0], [14.0, 48.0]];
        const cwRing = [...ccwRing].reverse();
        assert.equal(pointInRing(14.5, 48.5, ccwRing), true);
        assert.equal(pointInRing(14.5, 48.5, cwRing), true);
        assert.equal(pointInRing(15.5, 48.5, cwRing), false);

        const polyWithHole = {
            type: /** @type {const} */ ('Polygon'),
            coordinates: [
                ccwRing,
                [[14.3, 48.3], [14.7, 48.3], [14.7, 48.7], [14.3, 48.7], [14.3, 48.3]]
            ]
        };
        assert.equal(pointInPolygon(48.1, 14.1, polyWithHole, true), true);
        assert.equal(pointInPolygon(48.5, 14.5, polyWithHole, true), false);

        const multiPoly = {
            type: /** @type {const} */ ('MultiPolygon'),
            coordinates: [
                [[[14.0, 48.0], [14.2, 48.0], [14.2, 48.2], [14.0, 48.2]]],
                [[[16.0, 49.0], [16.2, 49.0], [16.2, 49.2], [16.0, 49.2]]]
            ]
        };
        assert.equal(pointInPolygon(49.1, 16.1, multiPoly, true), true);
        assert.equal(pointInPolygon(48.5, 15.0, multiPoly, true), false);

        const latLngPoly = [[[48.0, 14.0], [48.0, 15.0], [49.0, 15.0], [49.0, 14.0]]];
        assert.equal(pointInPolygon(48.5, 14.5, latLngPoly, false), true);
    });

    it('ověřuje offline AOPK gzip dataset a správné pořadí/parsování online /identify', async () => {
        const gzPath = fileURLToPath(new URL('../assets/data/aopk-protected.json.gz', import.meta.url));
        const raw = gunzipSync(readFileSync(gzPath));
        const parsed = JSON.parse(raw.toString('utf8'));
        const areas = parsed.areas;
        assert.ok(Array.isArray(areas) && areas.length >= 2700);

        const certovaHits = await findOfflineProtectedAreas(48.6289, 14.2739, areas);
        assert.ok(certovaHits.some((h) => h.kat === 'NPR' && h.nazev.includes('Čertova')));

        const chlumHits = await findOfflineProtectedAreas(48.818, 14.562, areas);
        assert.equal(chlumHits.length, 0);

        const cepHits = await findOfflineProtectedAreas(48.92, 14.88, areas);
        assert.ok(cepHits.some((h) => h.kat === 'CHKO' && h.nazev.includes('Třeboňsko')));

        let fetchCalled = 0;
        /** @type {typeof globalThis.fetch} */
        const mockOnlineFetch = async () => {
            fetchCalled++;
            return new Response(JSON.stringify({
                results: [
                    { layerId: 3, attributes: { KOD: '32', KAT: 'CHKO', NAZEV: 'Třeboňsko' } },
                    { layerId: 0, attributes: { KOD: '2461', KATEGORIE: 'NPR', NAZEV: 'Čertova stěna-Luč' } }
                ]
            }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        };

        const onlineHits = await identifyOnlineProtectedAreas(48.6289, 14.2739, mockOnlineFetch);
        assert.equal(fetchCalled, 1);
        assert.equal(onlineHits.length, 2);
        assert.equal(onlineHits[0].kat, 'NPR');
        assert.equal(onlineHits[1].kat, 'CHKO');

        const sorted = sortAndDedupeAopkHits([
            { kat: 'CHKO', nazev: 'Test', source: 'offline', severity: 'warn' },
            { kat: 'NPR', nazev: 'Test 2', source: 'online', severity: 'strict' }
        ]);
        assert.equal(sorted[0].kat, 'NPR');
    });
});

describe('M2 Prostorové shlukování bodů (js/cluster.js)', () => {
    it('shlukuje blízké lokality při zoom < 13, rozbaluje při zoom >= 13 a rozprostírá shodné body', () => {
        const px = latLngToWorldPixel(0, 0, 0);
        assert.ok(Math.abs(px.x - 128) < 1e-6 && Math.abs(px.y - 128) < 1e-6);

        const clustered = computeClusters(DEFAULT_SITES, 9);
        assert.ok(clustered.length < DEFAULT_SITES.length);
        assert.ok(clustered.some((n) => n.type === 'cluster' && n.count >= 2));

        const expanded = computeClusters(DEFAULT_SITES, 13);
        assert.equal(expanded.length, DEFAULT_SITES.length);
        assert.ok(expanded.every((n) => n.type === 'single'));

        const dupes = computeClusters([
            { lat: 48.818, lng: 14.562, type: 'safe' },
            { lat: 48.818, lng: 14.562, type: 'safe' }
        ], 16);
        assert.equal(dupes.length, 2);
        assert.ok(dupes[0].lat !== dupes[1].lat || dupes[0].lng !== dupes[1].lng);

        assert.equal(getClusterSizeClass(4), 'sm');
        assert.equal(getClusterSizeClass(15), 'md');
        assert.equal(getClusterSizeClass(60), 'lg');
    });
});

describe('M2 Iteration 2 Regresní testy (vrstvy, offline savedUrls, AOPK callback, migrace lokalit)', () => {
    it('ZTM podklad má jednoznačný název bez kolize se Základní (OSM)', () => {
        assert.equal(MAP_LAYERS.osm.name, 'Základní (OSM)');
        assert.equal(MAP_LAYERS.ztm.name, 'Státní mapa ČR (ZTM)');
        assert.equal(/základní|osm/i.test(MAP_LAYERS.ztm.name), false);
    });

    it('downloadTilesToCache vrací přesné savedUrls a total i při částečném selhání', async () => {
        const origCaches = globalThis.caches;
        const origFetch = globalThis.fetch;
        /** @type {Map<string, Response>} */
        const stored = new Map();
        try {
            Object.defineProperty(globalThis, 'caches', {
                configurable: true,
                value: {
                    async open() {
                        return {
                            async match(/** @type {string} */ url) {
                                return stored.get(url);
                            },
                            async put(/** @type {string} */ url, /** @type {Response} */ res) {
                                stored.set(url, res);
                            }
                        };
                    }
                }
            });
            globalThis.fetch = /** @type {typeof globalThis.fetch} */ (async (input) => {
                const url = typeof input === 'string'
                    ? input
                    : (input instanceof URL ? input.href : input.url);
                if (url.includes('/fail.png')) {
                    return new Response('err', { status: 500 });
                }
                return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
            });

            const res = await downloadTilesToCache([
                { url: 'https://example.test/1.png', cors: true },
                { url: 'https://example.test/fail.png', cors: true },
                { url: 'https://example.test/2.png', cors: true }
            ]);
            assert.equal(res.total, 3);
            assert.equal(res.saved, 2);
            assert.equal(res.failed, 1);
            assert.deepEqual(
                res.savedUrls.slice().sort(),
                ['https://example.test/1.png', 'https://example.test/2.png']
            );
        } finally {
            Object.defineProperty(globalThis, 'caches', { configurable: true, value: origCaches });
            globalThis.fetch = origFetch;
        }
    });

    it('checkProtectedAreas volá onOfflineHits okamžitě před pomalou online odpovědí', async () => {
        const gzPath = fileURLToPath(new URL('../assets/data/aopk-protected.json.gz', import.meta.url));
        const areas = JSON.parse(gunzipSync(readFileSync(gzPath)).toString('utf8')).areas;

        /** @type {string[]} */
        const timeline = [];
        /** @type {AopkHit[]} */
        let prelim = [];
        /** @type {() => void} */
        let releaseOnline = () => {};
        let hasPendingOnline = false;

        /** @type {typeof globalThis.fetch} */
        const slowFetch = () => new Promise((resolve) => {
            hasPendingOnline = true;
            releaseOnline = () => {
                timeline.push('online-resolved');
                resolve(new Response(JSON.stringify({
                    results: [{ layerId: 3, attributes: { KOD: '32', KAT: 'CHKO', NAZEV: 'Šumava' } }]
                }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
            };
        });

        const checkPromise = checkProtectedAreas(48.6289, 14.2739, {
            areasOverride: areas,
            fetchImpl: slowFetch,
            onOfflineHits: (hits) => {
                timeline.push('offline-callback');
                prelim = hits;
            }
        });

        // Počkat na dokončení mikroúloh offline detekce před uvolněním online odpovědi
        for (let i = 0; i < 10 && prelim.length === 0; i++) {
            await new Promise((r) => setTimeout(r, 5));
        }
        assert.ok(prelim.some((h) => h.kat === 'NPR' && h.nazev.includes('Čertova')));
        assert.deepEqual(timeline, ['offline-callback']);

        assert.equal(hasPendingOnline, true);
        releaseOnline();
        const finalHits = await checkPromise;
        assert.deepEqual(timeline, ['offline-callback', 'online-resolved']);
        assert.ok(finalHits.some((h) => h.kat === 'NPR' && h.nazev.includes('Čertova')));
        assert.ok(finalHits.some((h) => h.kat === 'CHKO' && h.nazev === 'Šumava'));
    });

    it('upgradeStoredSites správně páruje rawEntry a site i při výskytu poškozených záznamů', () => {
        const raw = [
            null,
            { name: '', lat: 999, lng: 14 },
            {
                name: 'Čertova Stěna',
                lat: 48.6289,
                lng: 14.2739,
                type: 'danger',
                short: 'Vlastní poznámka',
                desc: 'Štěrky.',
                risks: 'NPR Zákaz!'
            },
            {
                name: 'Chlum - Sever',
                lat: 48.8181,
                lng: 14.5621,
                type: 'safe',
                desc: 'Můj vlastní detailní popis pole na Chlumu.'
            }
        ];

        const { sites, changed } = upgradeStoredSites(raw, true);
        assert.equal(changed, true);
        assert.equal(sites.length, 2);

        const certova = sites[0];
        assert.equal(certova.name, 'Čertova Stěna');
        assert.equal(certova.id, 'certova-stena');
        assert.equal(certova.short, 'Vlastní poznámka');
        assert.ok((certova.desc || '').length > 20 && certova.desc !== 'Štěrky.');

        const chlum = sites[1];
        assert.equal(chlum.name, 'Chlum - Sever');
        assert.equal(chlum.id, 'chlum-sever');
        assert.equal(chlum.desc, 'Můj vlastní detailní popis pole na Chlumu.');
    });
});

describe('M3 GPX parser, rozšířené počasí s keší a koncept trasy (js/io.js, js/weather.js, js/storage.js)', () => {
    it('parseGpx dekóduje XML entity, parsuje trasy i waypointy a bezpečně vrátí prázdný výsledek pro neplatný GPX', () => {
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1">
  <wpt lat="48.8181" lon="14.5621"><name>Ježek &amp; Kapka</name><desc>3.4 g &lt; top</desc><time>2026-04-01T10:00:00Z</time></wpt>
  <trk><name>Chlum &quot;Ranní&quot;</name><trkseg>
    <trkpt lat="48.8180" lon="14.5620"><time>2026-04-01T09:00:00Z</time></trkpt>
    <trkpt lat="48.8190" lon="14.5630"><time>2026-04-01T09:05:00Z</time></trkpt>
  </trkseg></trk>
</gpx>`;
        const parsed = parseGpx(xml, 1700000000000);
        assert.equal(parsed.waypoints.length, 1);
        assert.equal(parsed.waypoints[0].name, 'Ježek & Kapka');
        assert.equal(parsed.waypoints[0].desc, '3.4 g < top');
        assert.equal(parsed.tracks.length, 1);
        assert.equal(parsed.tracks[0].name, 'Chlum "Ranní"');
        assert.equal(parsed.tracks[0].source, 'gpx_import');
        assert.ok(parsed.tracks[0].distanceM > 100);

        const invalid = parseGpx('not xml at all');
        assert.equal(invalid.tracks.length, 0);
        assert.equal(invalid.waypoints.length, 0);

        const empty = parseGpx('<gpx></gpx>');
        assert.equal(empty.tracks.length, 0);
        assert.equal(empty.waypoints.length, 0);
    });

    it('weather.js počítá půdní teplotu, přízemní mráz, sluneční svit, denní světlo a drží LRU keš 30/7d', () => {
        const times = Array.from({ length: 120 }, (_, i) => {
            const d = new Date(Date.UTC(2026, 3, 1, i));
            return d.toISOString().slice(0, 16);
        });
        const precip = times.map((_, i) => (i >= 60 && i < 66 ? 2.5 : 0));
        const temps = times.map(() => 6);
        const soil = times.map((_, i) => (i === 71 ? 4.2 : i === 60 ? -1.5 : 3.5));
        const sunshine = times.map((_, i) => (i >= 48 && i < 72 ? 1800 : 0));

        const res = analyzeHourlyPrecipitation(
            {
                current: { time: times[71], temperature_2m: 5.5, precipitation: 0 },
                hourly: {
                    time: times,
                    precipitation: precip,
                    temperature_2m: temps,
                    soil_temperature_0cm: soil,
                    sunshine_duration: sunshine
                },
                daily: {
                    sunrise: ['2026-04-04T06:20'],
                    sunset: ['2026-04-04T19:35']
                }
            },
            times[71]
        );
        assert.ok(res);
        assert.equal(res.soilTemp0cm, 4.2);
        assert.equal(res.frostRisk24h, true);
        assert.equal(res.sunshineHours24h, 12);
        assert.ok(typeof res.daylightText === 'string' && res.daylightText.length > 0);

        /** @type {Map<string, string>} */
        const storeMap = new Map();
        const origLS = globalThis.localStorage;
        Object.defineProperty(globalThis, 'localStorage', {
            configurable: true,
            value: {
                /** @param {string} k */
                getItem: (k) => (storeMap.has(k) ? storeMap.get(k) ?? null : null),
                /**
                 * @param {string} k
                 * @param {string} v
                 */
                setItem: (k, v) => { storeMap.set(k, String(v)); },
                /** @param {string} k */
                removeItem: (k) => { storeMap.delete(k); },
                clear: () => { storeMap.clear(); },
                /** @param {number} i */
                key: (i) => Array.from(storeMap.keys())[i] ?? null,
                get length() { return storeMap.size; }
            }
        });
        try {
            const now = 1_700_000_000_000;
            for (let i = 0; i < WEATHER_CACHE_MAX_ENTRIES + 5; i++) {
                writePersistedWeather(buildWeatherCacheKey(48.8 + i * 0.01, 14.5), res, now + i);
            }
            const firstKey = buildWeatherCacheKey(48.8, 14.5);
            const newestKey = buildWeatherCacheKey(48.8 + (WEATHER_CACHE_MAX_ENTRIES + 4) * 0.01, 14.5);
            assert.equal(readPersistedWeather(firstKey, now + 100), null);
            const hit = readPersistedWeather(newestKey, now + 100);
            assert.ok(hit && !hit.stale && hit.data);
            const expired = readPersistedWeather(newestKey, now + WEATHER_CACHE_TTL_MS + 1000);
            assert.ok(expired && expired.stale && expired.data === null);
        } finally {
            Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: origLS });
        }
    });

    it('sanitizeTrackDraft validuje body konceptu výpravy a odmítá neplatné objekty', () => {
        const draft = sanitizeTrackDraft({
            id: 500,
            startedAt: 1700000000000,
            elapsedBeforePauseMs: 42000,
            lastResumeMs: 1700000042000,
            paused: true,
            distanceM: 120,
            points: [[48.818, 14.562, 1700000000000], [999, 999], [48.819, 14.563, 1700000042000]]
        });
        assert.ok(draft);
        assert.equal(draft.paused, true);
        assert.equal(draft.points.length, 2);
        assert.equal(sanitizeTrackDraft(null), null);
        assert.equal(sanitizeTrackDraft({ id: 1, points: [[999, 999]] }), null);
    });

    it('buildCsv generuje UTF-8 BOM, středníky, RFC-4180 a ochranu proti formulím i soukromí GPS', () => {
        const finds = [{
            id: 1,
            date: '10.11.2026',
            lat: 48.8181,
            lng: 14.5621,
            customName: '=CMD("x"); "A"',
            weight: '12.5',
            state: 'Celotvar',
            damageGrade: '100% celotvar',
            color: 'Lahvově zelená',
            shape: 'Kapka',
            lengthMm: 30,
            widthMm: 20,
            thicknessMm: 10,
            tags: ['Ježek', 'Muzejní'],
            nearestSite: 'Chlum - Sever',
            note: '+1+1\nDruhý řádek'
        }];
        const noCoords = buildCsv(finds, { includeCoords: false });
        assert.ok(noCoords.startsWith('\uFEFF'));
        const headerNoCoords = noCoords.split('\r\n')[0].toLowerCase();
        assert.ok(!headerNoCoords.includes('lat') && !headerNoCoords.includes('lng') && !headerNoCoords.includes('šířka'));
        assert.ok(!noCoords.includes('48.8181'));

        const withCoords = buildCsv(finds, { includeCoords: true });
        assert.ok(withCoords.includes("'=CMD"));
        assert.ok(withCoords.includes("'+1+1"));
        assert.ok(withCoords.includes('48.8181') && withCoords.includes('14.5621'));
    });

    it('computePolygonAreaM2, sanitizePolygon a sanitizeSiteMetaMap bezpečně zpracují v4 data', () => {
        const poly = sanitizePolygon({
            id: 42,
            name: 'Severní pole',
            category: 'Oblíbené pole',
            points: [[48.8180, 14.5610], [48.8190, 14.5610], [48.8190, 14.5630], [48.8180, 14.5630]]
        });
        assert.ok(poly);
        assert.ok(poly.areaM2 > 10000 && poly.areaM2 < 30000);
        assert.equal(computePolygonAreaM2([[48.8, 14.5], [48.9, 14.6]]), 0);
        assert.equal(sanitizePolygon({ points: [[48.8, 14.5], [48.9, 14.6]] }), null);

        const metaMap = sanitizeSiteMetaMap({
            __proto__: { evil: 1 },
            '1': { siteId: 1, status: 'Zorano', rating: 7, visits: [{ date: '1.1.2026', status: 'zorano', note: 'OK' }] }
        });
        assert.equal(Object.hasOwn(metaMap, '__proto__'), false);
        assert.equal(metaMap['1'].status, 'zorano');
        assert.equal(metaMap['1'].rating, 5);
        assert.equal(metaMap['1'].visits.length, 1);
    });
});

describe('M5 ZIP archiv, Merge deduplikace a PBKDF2 zámek (js/zip.js, js/io.js, js/lock.js)', () => {
    it('createBackupZip a extractBackupZip zabalí i ověří data.json, JPEG fotky a GPX trasy a odmítne poškozený ZIP', async () => {
        const jpegFake = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
        const zipBytes = await createBackupZip({
            dataObj: { app: 'lovec-vltavinu', version: 4, finds: [{ id: 101, customName: 'Test ZIP' }] },
            photos: { '101_p1': jpegFake },
            tracksGpx: { 'vyprava_1.gpx': '<gpx version="1.1"><trk/></gpx>' }
        });

        const parsed = await extractBackupZip(zipBytes);
        const dataJson = JSON.parse(parsed.dataJsonText);
        assert.equal(dataJson.version, 4);
        assert.equal(dataJson.finds[0].customName, 'Test ZIP');
        assert.ok(parsed.photoBlobs['101_p1'] instanceof Blob);
        assert.equal(parsed.trackGpxTexts['vyprava_1.gpx'], '<gpx version="1.1"><trk/></gpx>');

        const noDataZip = await createBackupZip({ dataObj: {}, tracksGpx: { 't.gpx': '<gpx/>' } });
        assert.ok(noDataZip.length > 22);

        const corrupted = zipBytes.slice();
        corrupted[Math.min(corrupted.length - 1, 50)] ^= 0xff;
        await assert.rejects(() => extractBackupZip(corrupted));
        await assert.rejects(() => extractBackupZip(new Uint8Array([0x50, 0x4b, 0x03, 0x04])));
    });

    it('mergeBackupCollections sloučí nálezy, trasy, polygony i soukromé lokality bez duplicit', () => {
        /** @type {Find} */
        const f1 = { id: 1, date: '1.1.2026', lat: 48.8, lng: 14.5, accuracy: null, customName: 'Stávající', weight: '', state: '', color: '', shape: '', note: '', nearestSite: '', hasPhoto: false };
        /** @type {Find} */
        const f2 = { id: 2, date: '2.1.2026', lat: 48.81, lng: 14.51, accuracy: null, customName: 'Import', weight: '', state: '', color: '', shape: '', note: '', nearestSite: '', hasPhoto: false };
        const existing = {
            privateSites: [{ id: 'p1', name: 'Pole A', lat: 48.8, lng: 14.5, type: /** @type {SiteType} */ ('safe'), isPrivate: true }],
            finds: [f1],
            tracks: [{ id: 10, name: 'T1', date: '1.1.2026', startedAt: 10, endedAt: 20, durationSec: 10, distanceM: 100, nearestSite: '', findsCount: 0, visibleOnMap: true, points: /** @type {TrackTuplePoint[]} */ ([[48.8, 14.5], [48.801, 14.501]]) }],
            polygons: [{ id: 20, name: 'P1', category: 'Oblíbené pole', visibleOnMap: true, points: /** @type {Array<[number, number]>} */ ([[48.8, 14.5], [48.801, 14.5], [48.801, 14.501]]), areaM2: 500, createdAt: 20, updatedAt: 20 }],
            siteMeta: { s1: { siteId: 's1', status: /** @type {SiteFieldStatus} */ (''), rating: 4, visits: [], updatedAt: 1 } }
        };
        const incoming = {
            privateSites: [
                { id: 'p1', name: 'Pole A', lat: 48.8, lng: 14.5, type: /** @type {SiteType} */ ('safe'), isPrivate: true },
                { id: 'p2', name: 'Pole B', lat: 48.82, lng: 14.52, type: /** @type {SiteType} */ ('safe'), isPrivate: true }
            ],
            finds: [f1, f2],
            tracks: existing.tracks,
            polygons: existing.polygons,
            siteMeta: { s2: { siteId: 's2', status: /** @type {SiteFieldStatus} */ (''), rating: 5, visits: [], updatedAt: 2 } }
        };

        const res1 = mergeBackupCollections(existing, incoming);
        assert.equal(res1.finds.length, 2);
        assert.equal(res1.privateSites.length, 2);
        assert.equal(res1.tracks.length, 1);
        assert.equal(res1.polygons.length, 1);

        const res2 = mergeBackupCollections(res1, incoming);
        assert.equal(res2.finds.length, 2);
        assert.equal(res2.privateSites.length, 2);
    });

    it('hashPinPbkdf2 a computeLockoutMs bezpečně hashují PIN bez plaintextu a aktivují exponenciální backoff', async () => {
        const h1 = await hashPinPbkdf2('2580', '00112233445566778899aabbccddeeff', 10000);
        const h2 = await hashPinPbkdf2('2580', '00112233445566778899aabbccddeeff', 10000);
        const h3 = await hashPinPbkdf2('2580', 'ffeeddccbbaa99887766554433221100', 10000);
        assert.equal(h1, h2);
        assert.notEqual(h1, h3);
        assert.equal(h1.includes('2580'), false);
        assert.equal(computeLockoutMs(3), 0);
        assert.equal(computeLockoutMs(4), 30000);
        assert.equal(computeLockoutMs(5), 60000);
    });
});





describe('v5 Prohledané pole a šifrovaná záloha (js/geo.js, js/vault.js)', () => {
    const m = 1 / 111320;
    const k = m / Math.cos((49 * Math.PI) / 180);
    /** @type {[number, number][]} */
    const field = [[49, 14.5], [49 + 100 * m, 14.5], [49 + 100 * m, 14.5 + 100 * k], [49, 14.5 + 100 * k]];
    /** @param {number} y @returns {[number, number][]} */
    const row = (y) => Array.from({ length: 21 }, (_, i) => [49 + y * m, 14.5 + i * 5 * k]);

    it('computeFieldCoverage počítá podíl prošlých pruhů a nezapočítá překryvy dvakrát', () => {
        assert.equal(computeFieldCoverage(field, []), 0);
        const one = computeFieldCoverage(field, [{ points: row(50), widthM: 10 }]);
        assert.ok(Math.abs(one - 0.1) < 0.02, `jeden 10m pruh na 100m poli: ${one}`);
        const twice = computeFieldCoverage(field, [{ points: row(50), widthM: 10 }, { points: row(50), widthM: 10 }]);
        assert.equal(twice, one);
        const all = computeFieldCoverage(field, Array.from({ length: 11 }, (_, i) => ({ points: row(i * 10), widthM: 10.5 })));
        assert.ok(all > 0.99, `celé pole: ${all}`);
    });

    it('computeFieldCoverage ignoruje skok GPS delší než 100 m', () => {
        const jump = /** @type {[number, number][]} */ ([[49 + 50 * m, 14.5 - 60 * k], [49 + 50 * m, 14.5 + 160 * k]]);
        assert.equal(computeFieldCoverage(field, [{ points: jump, widthM: 10 }]), 0);
    });

    /** @param {number} n @param {(i: number) => [number, number]} xy metry od rohu @returns {[number, number][]} */
    const shape = (n, xy) => Array.from({ length: n }, (_, i) => {
        const [x, y] = xy(i);
        return [49 + y * m, 14.5 + x * k];
    });

    it('počítání po řádcích dá stejný výsledek jako test každé buňky zvlášť', () => {
        // Hvězda: nekonvexní obrys s více průsečíky na řádek. Pás přes půlku pole.
        const star = shape(14, (i) => {
            const r = i % 2 ? 22 : 60;
            return [60 + r * Math.cos((i * Math.PI) / 7), 60 + r * Math.sin((i * Math.PI) / 7)];
        });
        const walk = Array.from({ length: 7 }, (_, i) => ({ points: shape(41, (n) => [n * 3, i * 10]), widthM: 10 }));
        const got = computeFieldCoverage(star, walk);
        let inside = 0;
        let hit = 0;
        for (let y = 0.25; y < 120; y += 0.5) {
            for (let x = 0.25; x < 120; x += 0.5) {
                if (!pointInRing(49 + y * m, 14.5 + x * k, star)) continue;
                inside++;
                if (y <= 65) hit++;
            }
        }
        assert.ok(Math.abs(got - hit / inside) < 0.01, `${got} vs ${hit / inside}`);
    });

    it('žádný tvar pole ani stopy z podvržené zálohy nezasekne výpočet', () => {
        const track = sanitizeTrack({ id: 1, name: 'x', swathWidthM: 1e9, points: row(50).map((p) => [...p, 1]) }, 1);
        assert.equal(track?.swathWidthM, 10);
        const rawThin = shape(200000, (i) => [i / 2, i % 2 ? 0.1 : 0]);
        const poly = sanitizePolygon({ id: 1, name: 'x', points: rawThin }, 1);
        assert.equal(poly?.points.length, 1000);

        const zigzag = shape(400000, (i) => (i % 2 ? [90, 90] : [10, 10]));
        const far = shape(3000000, (i) => [500000 + (i % 2), 0]);
        const thinTall = shape(200000, (i) => [i % 2 ? 0.1 : 0, i / 2]);
        const spiky = shape(100000, (i) => (i % 2 ? [i / 1000, 100] : [i / 1000, 0]));
        const circle = shape(50000, (i) => [500 * Math.cos(i / 7957.7), 500 * Math.sin(i / 7957.7)]);
        const huge = shape(4, (i) => /** @type {[number, number][]} */ ([[0, 0], [4e6, 0], [4e6, 3e6], [0, 3e6]])[i]);
        for (const [name, f, walk] of /** @type {[string, [number, number][], [number, number][]][]} */ ([
            ['obří pás', field, zigzag], ['úzké ležaté', rawThin, zigzag], ['úzké stojaté', thinTall, zigzag],
            ['hřeben', spiky, zigzag], ['kruh', circle, zigzag], ['půl Evropy', huge, zigzag], ['vzdálená stopa', field, far]
        ])) {
            const t0 = performance.now();
            const value = computeFieldCoverage(f, [{ points: walk, widthM: 1e9 }]);
            const ms = performance.now() - t0;
            assert.ok(value >= 0 && value <= 1, `${name}: ${value}`);
            assert.ok(ms < 2000, `${name}: ${Math.round(ms)} ms`);
            console.log(`# ${name}: ${Math.round(ms)} ms`);
        }
    });

    it('záložní kód snese ruční opis a odmítne překlep v délce', () => {
        const code = generateBackupCode();
        assert.match(code, /^[0-9A-HJKMNP-TV-Z]{25}$/);
        assert.equal(normalizeBackupCode(` ${formatBackupCode(code).toLowerCase()} `), code);
        assert.equal(normalizeBackupCode('OIL00-00000-00000-00000-00000'), '0110000000000000000000000');
        assert.equal(normalizeBackupCode(code.slice(1)), null);
        assert.equal(normalizeBackupCode(null), null);
    });

    it('šifrování projde tam a zpět, jiný kód ani jiný kontext data neotevře', async () => {
        const keys = await deriveVaultKeys(generateBackupCode());
        const other = await deriveVaultKeys(generateBackupCode());
        assert.match(keys.token, /^[0-9a-f]{64}$/);
        assert.notEqual(keys.token, other.token);
        const packed = await packJson({ nález: 'Ježek 01', lat: 48.8 });
        const enc = await encryptBytes(keys, packed, 'snimek');
        assert.deepEqual(await unpackJson(await decryptBytes(keys, enc, 'snimek')), { nález: 'Ježek 01', lat: 48.8 });
        await assert.rejects(decryptBytes(other, enc, 'snimek'));
        await assert.rejects(decryptBytes(keys, enc, 'meta'));
        assert.equal(await photoVaultName(keys, 'a', 5), await photoVaultName(keys, 'a', 5));
        assert.notEqual(await photoVaultName(keys, 'a', 5), await photoVaultName(other, 'a', 5));
    });
});

describe('v6 Řádky v poli, souhlas a doporučení (js/rows.js, js/fields.js)', () => {
    const m = 1 / 111320;
    const k = m / Math.cos((49 * Math.PI) / 180);
    /** @param {number} x @param {number} y @returns {[number, number]} */
    const at = (x, y) => [49 + y * m, 14.5 + x * k];
    const field = [at(0, 0), at(100, 0), at(100, 30), at(0, 30)];

    it('buildFieldPlan natáhne řádky podél delší strany a vynechá příliš velké pole', () => {
        assert.ok(Math.abs(longestEdgeAngle(field)) < 0.01);
        const plan = buildFieldPlan(field, 3, longestEdgeAngle(field));
        assert.equal(plan?.rows.length, 10);
        assert.ok(Math.abs((plan?.lengthM ?? 0) - 1000) < 2);
        assert.equal(buildFieldPlan(field, 3, 90)?.rows.length, 34);
        assert.equal(buildFieldPlan([at(0, 0), at(9000, 0), at(9000, 9000)], 3, 0), null);
    });

    /** @param {any} plan @param {number} row @param {[number, number]} ll @param {number | null} heading */
    const locate = (plan, row, ll, heading) => locateOnRow(plan, plan.rows[row], plan.toLocal(ll[0], ll[1]), heading);

    it('locateOnRow radí na správnou stranu podle směru chůze', () => {
        const plan = buildFieldPlan(field, 3, 0);
        // Řádky leží na 1,5 / 4,5 / 7,5 m. Jdu na východ po druhém a jsem o metr severněji, tedy vlevo.
        assert.ok(Math.abs(locate(plan, 1, at(50, 5.5), 90).sideM - 1) < 0.05);
        assert.ok(Math.abs(locate(plan, 1, at(50, 5.5), 270).sideM + 1) < 0.05);
        assert.ok(locate(plan, 1, at(120, 4.5), 90).outsideM > 19);
        // Totéž napříč: řádky vedou na sever, jsem o metr východněji, tedy vpravo, a mám jít doleva.
        const across = buildFieldPlan(field, 3, 90);
        const row = across?.rows.findIndex((r) => Math.abs(across.toLocal(...at(49, 0)).y - r.y) < 1.6) ?? 0;
        const near = locate(across, row, at(49, 15), 0);
        const east = locate(across, row, at(50, 15), 0);
        assert.ok(Math.abs(near.sideM - east.sideM - 1) < 0.05, 'krok na východ přidá metr doleva');
    });

    it('markWalked pozná dokončený řádek a místo, kde už jsem byl', () => {
        const plan = buildFieldPlan(field, 3, 0);
        assert.ok(plan);
        for (let x = 0; x < 50; x += 5) markWalked(plan, at(x, 1.5), at(x + 5, 1.5), 1000);
        assert.equal(isRowDone(plan.rows[0]), false);
        assert.equal(locate(plan, 0, at(20, 1.5), null).firstWalkedAt, 1000);
        assert.equal(locate(plan, 0, at(80, 1.5), null).firstWalkedAt, 0);
        for (let x = 50; x < 100; x += 5) markWalked(plan, at(x, 1.5), at(x + 5, 1.5), 2000);
        assert.equal(isRowDone(plan.rows[0]), true);
        assert.equal(nextRow(plan, 0)?.index, 1);
        assert.equal(plan.rows[1].walked, 0);
        assert.equal(markWalked(plan, at(0, 4.5), at(5000, 4.5), 3000), 0);
    });

    it('klikaté importované pole ani obří stopa výpočet nezdrží', () => {
        /** @type {[number, number][]} */
        const comb = [];
        for (let i = 0; i < 499; i++) comb.push(at(i * 5, i % 2 ? 1500 : 5));
        comb.push(at(2500, 0), at(0, 0));
        const t0 = performance.now();
        assert.equal(buildFieldPlan(comb, 5, 0), null);
        const plan = buildFieldPlan(field, 2, 0);
        assert.ok(plan);
        /** @type {any} */
        const zigzag = Array.from({ length: 300000 }, (_, i) => at(i % 2 ? 0 : 95, 1));
        seedWalked(plan, [{ points: zigzag, at: 1 }]);
        assert.ok(performance.now() - t0 < 1500, `trvalo ${performance.now() - t0} ms`);
    });

    it('řádky sedí i na poli otočeném o libovolný úhel', () => {
        const a = (37 * Math.PI) / 180;
        const rot = (/** @type {number} */ x, /** @type {number} */ y) => at(x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a));
        const tilted = [rot(0, 0), rot(100, 0), rot(100, 30), rot(0, 30)];
        const plan = buildFieldPlan(tilted, 3, longestEdgeAngle(tilted));
        assert.equal(plan?.rows.length, 10);
        assert.ok(locate(plan, 1, rot(50, 4.5), 53).distanceM < 0.05);
        assert.ok(Math.abs(locate(plan, 1, rot(50, 5.5), 53).sideM - 1) < 0.05);
        assert.ok(Math.abs(locate(plan, 1, rot(50, 5.5), 233).sideM + 1) < 0.05);
        const l = plan?.toLocal(...rot(20, 10));
        const back = l && plan?.toLatLng(l.x, l.y);
        assert.ok(back && Math.abs(back[0] - rot(20, 10)[0]) < 1e-9 && Math.abs(back[1] - rot(20, 10)[1]) < 1e-9);
    });

    it('stepGuide drží řádek, upozorní na vybočení jednou a ohlásí hotový řádek', () => {
        const plan = buildFieldPlan(field, 4, 0);
        assert.ok(plan);
        const guide = createGuide(plan);
        let t = 1e12;
        /** @type {string[]} */
        const alerts = [];
        const go = (/** @type {number} */ x, /** @type {number} */ y, acc = 4) => {
            t += 1000;
            const s = stepGuide(guide, ...at(x, y), acc, t);
            if (s.alert) alerts.push(s.alert);
            return s;
        };
        const y0 = plan.toLatLng(0, plan.rows[1].y)[0];
        const rowY = (y0 - 49) / m;
        for (let x = 1; x < 40; x++) go(x, rowY);
        assert.deepEqual(alerts, []);
        for (let x = 40; x < 50; x++) assert.equal(go(x, rowY + 3).row.index, 1, 'uprostřed řádku se nepřeskakuje');
        assert.deepEqual(alerts, ['off'], 'vybočení se hlásí jen jednou');
        for (let x = 50; x < 100; x++) go(x, rowY);
        assert.deepEqual(alerts, ['off', 'done']);
        // Zpátky po stejném hotovém řádku ukazuje na sousední, nepřesná GPS mlčí a mimo pole se počítá vzdálenost.
        assert.equal(go(50, rowY, 40).precise, false);
        assert.ok(go(50, 230).toFieldM > 150);
    });

    it('návrat z nepřesného bodu GPS se nepočítá jako prošlý kus řádku', () => {
        const plan = buildFieldPlan(field, 4, 0);
        assert.ok(plan);
        const guide = createGuide(plan);
        const y = plan.rows[0].y;
        const [lat, lng] = plan.toLatLng(plan.rows[0].segments[0].from + 2, y);
        const far = plan.toLatLng(plan.rows[0].segments[0].from + 92, y);
        stepGuide(guide, lat, lng, 4, 1000);
        stepGuide(guide, far[0], far[1], 60, 2000);
        for (let t = 3; t < 12; t++) stepGuide(guide, lat, lng, 4, t * 1000);
        assert.equal(plan.rows[0].walked, 0);
    });

    it('seedWalked naváže na dřívější výpravu a vzdálené stopy přeskočí', () => {
        const plan = buildFieldPlan(field, 3, 0);
        assert.ok(plan);
        /** @type {any} */
        const pts = [];
        for (let x = 0; x <= 100; x += 4) pts.push([...at(x, 1.5), 5000]);
        seedWalked(plan, [{ points: [at(9000, 9000), at(9002, 9000)], at: 1 }, { points: pts, at: 1 }]);
        assert.equal(isRowDone(plan.rows[0]), true);
        assert.equal(createGuide(plan).announced.has(0), true);
        assert.equal(plan.rows[5].walked, 0);
    });

    it('souhlas majitele platí do konce uvedeného dne a přežije uložení pole', () => {
        const consent = { granted: true, owner: 'Novák', contact: '777', until: '2026-06-30', note: 'po sklizni', cizi: 1 };
        assert.equal(consentStatus(sanitizeConsent(consent), new Date(2026, 5, 30, 22).getTime()).state, 'expiring');
        assert.equal(consentStatus(sanitizeConsent(consent), new Date(2026, 6, 1, 0, 1).getTime()).state, 'expired');
        assert.equal(consentStatus(sanitizeConsent(consent), new Date(2026, 0, 1).getTime()).state, 'valid');
        assert.equal(consentStatus(null).state, 'none');
        assert.equal(sanitizeConsent({ until: 'kdykoli', granted: false }), null);
        const poly = sanitizePolygon({ id: 5, name: 'P', points: field, consent }, 5);
        assert.deepEqual(poly?.consent, { granted: true, owner: 'Novák', contact: '777', until: '2026-06-30', note: 'po sklizni' });
        assert.equal('consent' in (sanitizePolygon({ id: 5, name: 'P', points: field }, 5) || {}), false);
    });

    it('scorePlace dá přednost omytému zoranému poli a vysvětlí proč', () => {
        const now = Date.UTC(2026, 3, 10);
        const base = { kind: /** @type {const} */ ('field'), ref: 1, name: 'A', lat: 49, lng: 14, status: '', rating: 0, findsCount: 0, lastVisitAt: 0 };
        const wet = /** @type {any} */ ({ rating: 'ideal', rain72h: 12, frostRisk24h: false, currentTemp: 9 });
        const good = scorePlace({ ...base, status: 'zorano', findsCount: 3 }, wet, now);
        const visited = scorePlace({ ...base, status: 'zorano', findsCount: 3, lastVisitAt: now - 86400000 }, wet, now);
        const frozen = scorePlace({ ...base, status: 'zorano' }, { ...wet, frostRisk24h: true, currentTemp: -3 }, now);
        assert.ok(good.score > visited.score && visited.score > frozen.score);
        assert.ok(good.reasons.some((r) => r.text === 'omyté deštěm (12 mm)' && r.good));
        assert.ok(frozen.reasons.some((r) => /zmrzlá/.test(r.text) && !r.good));
    });
});

describe('v6 Společná výprava (js/group.js, js/vault.js)', () => {
    it('stejný kód dá stejný klíč, jiný kód ani jiný člen zprávu nepřečte', async () => {
        const code = generateBackupCode(TRIP_CODE_LENGTH);
        assert.equal(normalizeBackupCode(code.toLowerCase().replace(/(.{4})/g, '$1-'), TRIP_CODE_LENGTH), code);
        const [a, b, other] = await Promise.all([deriveTripKeys(code), deriveTripKeys(code), deriveTripKeys('000000000000')]);
        assert.match(a.token, /^[0-9a-f]{64}$/);
        assert.equal(a.token, b.token);
        assert.notEqual(a.token, other.token);
        const sealed = await encryptBytes(a, await packJson({ n: 'Michal' }), 'poloha:aa');
        assert.deepEqual(await unpackJson(await decryptBytes(b, sealed, 'poloha:aa')), { n: 'Michal' });
        await assert.rejects(decryptBytes(other, sealed, 'poloha:aa'));
        await assert.rejects(decryptBytes(b, sealed, 'poloha:bb'), 'zprávu nejde podstrčit za jiného člena');
    });

    it('malá zpráva, která by se rozbalila do obřích dat, se odmítne', async () => {
        const bomb = await packJson('0'.repeat(5_000_000));
        assert.ok(bomb.length < 20000);
        await assert.rejects(unpackJson(bomb, 400000), /příliš velká/);
    });

    it('cizí stopa a poloha se ořežou na platné a omezené hodnoty', () => {
        const flood = { s: Array.from({ length: 500 }, () => Array.from({ length: 9000 }, (_, i) => [4885000 + i, 1445000, 1])), w: 9999 };
        const clean = sanitizeSharedTrack(flood);
        assert.ok(clean.segments.reduce((n, s) => n + s.length, 0) <= 4020);
        assert.equal(clean.widthM, 3);
        assert.deepEqual(sanitizeSharedTrack({ s: [[[1, 'x'], null, [9e9, 0]], 'nic'] }).segments, []);
        assert.deepEqual(sanitizeSharedTrack(null).segments, []);
        const p = sanitizePosition({ n: 'x'.repeat(99), lat: 48.8, lng: 14.4, a: -5, t: 9e15 });
        assert.equal(p.name.length, 20);
        assert.equal(p.acc, 0);
        assert.equal(sanitizePosition({ lat: null, lng: null }).hasPos, false);
        assert.equal(sanitizePosition({ lat: 'NaN', lng: 500 }).hasPos, false);
    });
});

describe('Přihlášení přes Google (api/google.js, js/google.js)', () => {
    const origin = 'https://lovec-vltavinu-ten.vercel.app';
    const realFetch = globalThis.fetch;
    const verifier = 'v'.repeat(64);
    /** @param {any} body @param {string} [from] */
    const post = (body, from = origin) => googlePost(new Request(`${origin}/api/google`, { method: 'POST', headers: { origin: from }, body: JSON.stringify(body) }));
    /** @type {URLSearchParams[]} */
    let asked = [];
    /** @param {number} status @param {any} body */
    const google = (status, body) => {
        asked = [];
        globalThis.fetch = /** @type {any} */ (async (/** @type {string} */ _url, /** @type {any} */ init) => {
            asked.push(init.body);
            return new Response(JSON.stringify(body), { status });
        });
    };
    const drive = 'openid https://www.googleapis.com/auth/drive.file';
    const idToken = `x.${Buffer.from(JSON.stringify({ email: 'a@b.cz' })).toString('base64url')}.y`;
    const setup = () => { process.env.GOOGLE_CLIENT_ID = 'klient'; process.env.GOOGLE_CLIENT_SECRET = 'tajne'; };
    const cleanup = () => { globalThis.fetch = realFetch; delete process.env.GOOGLE_CLIENT_ID; delete process.env.GOOGLE_CLIENT_SECRET; };

    it('bez nastavení se přihlášení nenabízí a tajný klíč se nikdy nevrací', async () => {
        cleanup();
        assert.deepEqual(await googleGet(new Request(origin)).json(), { klient: '' });
        assert.equal((await post({ akce: 'obnovit', pecet: 'x' })).status, 503);
        setup();
        assert.deepEqual(await googleGet(new Request(origin)).json(), { klient: 'klient' });
        cleanup();
    });

    it('vymění kód, trvalý token vrátí jen zapečetěný a umí ho obnovit', async () => {
        setup();
        google(200, { access_token: 'A1', expires_in: 3600, refresh_token: 'TRVALY', scope: drive, id_token: idToken });
        const res = await post({ akce: 'prihlasit', kod: 'K', overeni: verifier });
        const text = await res.text();
        assert.equal(res.headers.get('access-control-allow-origin'), origin);
        assert.ok(!text.includes('TRVALY') && !text.includes('tajne'));
        const out = JSON.parse(text);
        assert.equal(out.email, 'a@b.cz');
        assert.equal(asked[0].get('code_verifier'), verifier);
        google(200, { access_token: 'A2', expires_in: 3600 });
        assert.equal((await (await post({ akce: 'obnovit', pecet: out.pecet })).json()).pristup, 'A2');
        assert.equal(asked[0].get('refresh_token'), 'TRVALY');
        cleanup();
    });

    it('odmítne cizí web, chybějící přístup k Disku, padělanou pečeť i zrušený přístup', async () => {
        setup();
        google(200, { access_token: 'A', expires_in: 1, refresh_token: 'R', scope: 'openid', id_token: idToken });
        assert.equal((await post({ akce: 'prihlasit', kod: 'K', overeni: verifier }, 'https://zly.example')).status, 403);
        assert.equal(asked.length, 0);
        assert.equal((await post({ akce: 'prihlasit', kod: 'K', overeni: verifier })).status, 403);
        assert.equal((await post({ akce: 'prihlasit', kod: 'K', overeni: 'kratke' })).status, 400);
        assert.equal((await post({ akce: 'obnovit', pecet: 'AAAA' })).status, 401);
        assert.equal((await post({ akce: 'obnovit', pecet: seal('R', 'jiny') })).status, 401);
        assert.equal(unseal(seal('R', 'tajne'), 'tajne'), 'R');
        google(400, { error: 'invalid_grant' });
        assert.equal((await post({ akce: 'obnovit', pecet: seal('R', 'tajne') })).status, 401);
        cleanup();
    });

    it('na Disku zůstane posledních deset verzí a jedna za každý den', () => {
        const snaps = Array.from({ length: 60 }, (_, i) => ({ id: String(i), name: '', createdTime: new Date(2026, 5, 30 - Math.floor(i / 6), 20 - (i % 6)).toISOString() }));
        const gone = new Set(expiredSnapshots(snaps).map((s) => s.id));
        const kept = snaps.filter((s) => !gone.has(s.id));
        assert.equal(kept.length, 10 + 8);
        assert.ok(kept.some((s) => s.id === '54'));
    });
});

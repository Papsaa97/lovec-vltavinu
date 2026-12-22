# Lovec Vltavínů (Pro Edice v6)

Terénní mobilní webová aplikace (**PWA**) pro hledače vltavínů: **199 lokalit** v Čechách a na Moravě, **6 mapových podkladů** vč. **ČÚZK Ortofoto / ZTM / LiDAR DMR 5G**, **4 české GIS překryvy** (**ČGS Geologie**, **AOPK Chráněná území**, **ČÚZK Katastr**, **LPIS**), **GPS stopař s obnovou po pádu**, **5-oblastní srážkový přehled „Po dešti“**, **IndexedDB v5 úložiště**, **sběratelská PNG karta bez GPS** a **kompletní `.zip` archiv** se šifrovaným zámkem PIN/WebAuthn.

Aplikace funguje přímo jako statický web na HTTPS / GitHub Pages (100 % offline UI bez runtime CDN, lokální fonty `Inter` a `Rajdhani`, lokální Leaflet `1.9.4`) a zároveň je připravena pro zabalení do nativní Android/iOS aplikace přes **Capacitor** (`npm run prepare:native`).

---

**Kde běží:** [lovec-vltavinu-ten.vercel.app](https://lovec-vltavinu-ten.vercel.app/) a [papsaa97.github.io/lovec-vltavinu](https://papsaa97.github.io/lovec-vltavinu/). Každá adresa má v prohlížeči vlastní data, přenáší je záložní kód.

## Novinky v6

- **Navádění po řádcích:** na obkresleném poli appka natáhne řádky po 2 až 5 metrech, ukazuje, kam uhnout, a vibrací nebo zvukem upozorní na vybočení, prošlé místo a hotový řádek.
- **Společná výprava:** lidé se stejným kódem se vidí na mapě a prohledaná plocha se jim sčítá. Šifrované, podrobnosti v [`docs/VYPRAVA.md`](docs/VYPRAVA.md).
- **Vyfotit:** nález s fotkou, místem a časem jedním klepnutím; Zápisník připomene, co zbývá doplnit.
- **Moje místa dnes:** vlastní pole a lokality seřazené podle deště, stavu, nálezů a poslední návštěvy, vždy s důvodem. Pro počasí se posílá jen poloha zaokrouhlená na zhruba 5 km.
- **Detail pole:** stav, souhlas majitele s kontaktem a platností, prohledanost.
- **První kroky** na úvodní obrazovce a jednodušší Nastavení. Pole pro Google Client ID, které nic nedělalo, je pryč.

## Novinky v5

- **Zaměřovací kříž** je vidět vždy, když mapa nestojí na vaší poloze. Po vypnutí GPS se vrátí (dřív zmizel nadobro). Klepnutím na jeho popisek se otevře **Bod pod křížem**: souřadnice, vzdálenost, nejbližší lokalita, ochrana AOPK, přidání nálezu, uložení místa, navigace.
- **Mapa jede s vámi**, dokud ji neposunete prstem.
- **Velká tlačítka** ve třech velikostech (Normální, Velká, Do rukavic) a popisky na mapě. Méně časté nástroje jsou pod tlačítkem Nástroje.
- **Kde stojí auto:** uloží místo a šipka se vzdáleností dovede zpátky.
- **Prohledáno X %:** u obkresleného pole se ze stop výprav počítá, kolik už je prošlé, i živě při chůzi.
- **Automatická šifrovaná záloha** bez registrace, obnova záložním kódem na jiném telefonu. Podrobnosti v [`docs/ZALOHA.md`](docs/ZALOHA.md).
- **Zkratky na ikoně aplikace** (podržení ikony): Špendlík, Nález, Mapa.

---

## Hlavní funkce

### 1. Mapy, české GIS vrstvy & prostorové nástroje
- **6 mapových podkladů (Layer Sheet):** **Základní (OSM)**, **ČÚZK Ortofoto ČR**, **Státní mapa ČR (ČÚZK ZTM)**, **LiDAR reliéf (ČÚZK DMR 5G)**, **Esri Satelit** a **OpenTopoMap** — bez barevné inverze u leteckých/reliéfních/státních vrstev v tmavém režimu.
- **4 české GIS překryvy s regulací průhlednosti:** **Geologická mapa ČGS 1:50 000** (+ klikací litologická sonda v detailu lokality), **AOPK Chráněná území** (+ živá i offline detekce z `assets/data/aopk-protected.json.gz`), **Katastrální mapa (ČÚZK, od z17)** a **Půdní bloky LPIS (MZe)**.
- **Clustering, Heatmap & vlastní polygony polí:** dynamické shlukování 199 lokalit, **Heatmap** hustoty nálezů s vahami v g, kreslení a editace polygonů polí (výpočet plochy v m² / ha, 5s *Zpět* po smazání) a stahování pojmenovaných **offline oblastí** (Přehled / Standard / Detail pole).

### 2. GPS stopař „česání pole“, kompas & Rychlý pin
- **Stopař výprav s obnovou po pádu:** průběžný zápis konceptu (`drafts` store v IndexedDB), pauza/pokračování, **šířka záběru (`swath` 3 m / 4 m)**, držení displeje (**Screen Wake Lock**), haptická zpětná vazba a **import GPX** (`<trk>`, `<rte>`, `<wpt>`).
- **Živý kompas v radaru:** natáčení směrové šipky přes `DeviceOrientation` (s iOS `requestPermission` a čistým fallbackem na azimut k severu), přímý proklik na detail nejbližší lokality.
- **Rychlý pin v terénu:** jednoklepové označení bodu s přesností GPS pro pozdější doplnění fotek a rozměrů v zápisníku.
- **Živé varování AOPK během chůze:** okamžité upozornění (vč. offline datasetu) při vstupu do chráněného území.

### 3. Srážkový přehled „Po dešti“ & terénní deník lokalit
- **Přehled 5 oblastí na Domů (`Kam dnes vyrazit po dešti?`):** Besednicko, Chlumsko, Vrábče (Západ), Morava, Vodňansko (srážky za 24 h / 72 h, výhled 24 h, teplota a hodnocení stavu oranice).
- **Detail lokality:** teplota půdy (`soil_temperature_0cm`), riziko přízemního mrazu, doba slunečního svitu, odpočet světla do západu slunce, 7denní offline LRU cache (max. 30 záznamů), AOPK statut ochrany, ČGS litologie a osobní deník stavu pole (`Zoráno`, `Podmítka`, `Zarostlé`…), hvězdičky i historie návštěv.

### 4. Rozšířená sbírka, sběratelská PNG karta, CSV & `.zip` archiv
- **IndexedDB v5 (`lovecVltavinuDB`):** uložení více fotek k jednomu nálezu (`photos`) včetně popisků, tras (`tracks`), polygonů (`polygons`), offline regionů (`offlineRegions`) a konceptů výprav (`drafts`).
- **Rozměry a štítky:** délka × šířka × tloušťka (mm), štítky (např. *Ježek*, *Muzejní*), vyhledávání napříč zápisníkem bez nutnosti zadávat českou diakritiku.
- **Fullscreen Lightbox:** vícefotková galerie s **2prstovým pinch-zoomem**, posunem prstem, kolečkem myši, dvojklikem/dvojklepem a navigací šipkami.
- **Statistiky sbírky:** KPI karty, rekordní nález, výtěžnost (**g/km**), grafy podle stavu/barvy/oblasti a **kalendářní heatmapa aktivity** s filtrem po rocích a navigací měsíců.
- **Exporty a zálohy:**
  - **Kompletní `.zip` archiv** (`data.json` + `photos/*.jpg` + `tracks/*.gpx`) s volbou **Sloučit nové záznamy** nebo **Nahradit vše** (i bez mazání 199 výchozích lokalit při resetu databáze).
  - **Sběratelská PNG karta (`1080×1350`)** bez GPS souřadnic pro bezpečné sdílení nálezů.
  - **CSV (Excel)** s UTF-8 BOM, oddělovačem `;`, ochranou proti vzorcům a volitelným vyloučením GPS.
  - **GPX** (`<wpt>` + `<trk>`) pro Mapy.cz.

### 5. Soukromí, zámek aplikace & terénní ergonomie
- **Soukromý režim:** okamžité skrytí všech soukromých lokalit, nálezů, tras, polygonů, statistik i heatmapy jedním tlačítkem.
- **Zámek PIN + Biometrie:** hashování PIN kódu pomocí **PBKDF2-SHA256** se solí (bez uložení hesla v plaintextu), exponenciální zpomalení po chybných pokusech a **WebAuthn** (otisk / FaceID / platform authenticator).
- **Záloha na Google Disk nebo bez účtu:** přihlášení přes Google ([`docs/GOOGLE.md`](docs/GOOGLE.md)), šifrovaná záloha s kódem ([`docs/ZALOHA.md`](docs/ZALOHA.md)) a poslání `.zip` jako souboru.
- **4 motivy vzhledu + přístupnost:** *Systém*, *Světlý*, *Tmavý* a vysoce kontrastní **Přímé slunce** pro čitelnost na poli; vlastní neblokující modály s focus-trapem (0 nativních `alert`/`confirm`), **5s Undo `[Zpět]`** u destruktivních akcí a plná klávesová navigace.

---

## Spuštění

Pro Service Worker, WebAuthn a geolokaci spusťte aplikaci přes lokální HTTP server (nebo otevřete nasazené GitHub Pages přes HTTPS):

```bash
python3 -m http.server 8000
```

Poté otevřete <http://localhost:8000>.

---

## Vývoj, sestavení a testy

```bash
npm ci                       # instalace Tailwind CLI, TypeScriptu a dev závislostí
npm run build:css            # kompilace assets/styles.css z assets/tailwind.input.css
npm run check                # node --check modulů + tsc kontrola (app i sw.js) + 54 unit testů
npm run prepare:native       # příprava statického balíčku www/ pro Capacitor (Android / iOS)
python3 tests/e2e.spec.py    # základní Playwright E2E smoke test
PYTHONDONTWRITEBYTECODE=1 python3 tests/e2e_comprehensive/run_suite.py --tier all --workers 4
                             # kompletní sada E2E testů napříč úrovněmi Tier 1–5 (159 testů)
```

---

## Struktura projektu

| Soubor / Složka | Účel |
| --- | --- |
| `index.html` | Aplikační kostra (Domů, Mapa, Databáze, Zápisník, bottom-sheet modály, Lightbox, Zámek) |
| `assets/` | Zdrojový `tailwind.input.css`, kompilovaný `styles.css`, lokální fonty `.woff2` a offline `aopk-protected.json.gz` |
| `js/` | Modulární ES architektura s `@ts-check`: `data.js`, `geo.js`, `weather.js`, `tiles.js`, `storage.js`, `io.js`, `haptics.js`, `state.js`, `dialogs.js`, `aopk.js`, `cluster.js`, `compass.js`, `map.js`, `tracker.js`, `heatmap.js`, `polygons.js`, `sites.js`, `card.js`, `zip.js`, `cloud.js`, `vault.js`, `google.js`, `autobackup.js`, `crosshair.js`, `parking.js`, `fields.js`, `rows.js`, `fieldsheet.js`, `rowguide.js`, `quickphoto.js`, `places.js`, `group.js`, `intro.js`, `lock.js`, `logbook.js`, `stats.js`, `lightbox.js`, `app.js` |
| `supabase/` | Server automatické zálohy a společné výpravy (migrace a Edge Functions) |
| `api/udrzba.js` | Denní dotaz na server zálohy, aby ho Supabase neuspal, a úklid prošlých výprav (Vercel Cron) |
| `vercel.json` | Nasazení na Vercel (výstup `www/`) |
| `types/global.d.ts` | Sdílené TypeScript definice typů a rozhraní pro aplikaci |
| `vendor/leaflet/` | Lokální Leaflet 1.9.4 (CSS, JS, ikony) |
| `icons/` | Vektorový `sprite.svg` a PWA ikony (`icon.svg`, PNG, `apple-touch-icon.png`) |
| `sw.js` | Service Worker pro offline shell, AOPK data a mapové dlaždice |
| `manifest.webmanifest` | Web App Manifest pro instalaci PWA |
| `capacitor.config.json` & `scripts/` | Příprava nativního `www/` buildu pro Capacitor |
| `tests/` | Unit testy (`unit.test.mjs`), smoke E2E (`e2e.spec.py`) a komplexní sada `e2e_comprehensive/` (Tier 1–5) |
| `.github/workflows/ci.yml` | GitHub Actions CI + Playwright E2E + Lighthouse CI |

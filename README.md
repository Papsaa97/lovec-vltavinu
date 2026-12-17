# Lovec Vltavínů

Terénní mobilní webová aplikace (PWA) pro hledače vltavínů: mapa 199 známých nalezišť v Čechách a na Moravě, GPS stopař „česání pole“, srážkový přehled „Po dešti“, offline stažení mapových výřezů a osobní zápisník nálezů s fotkami v **IndexedDB**.

## Funkce

- **Mapa & 3 vrstvy** – 199 výchozích lokalit barevně podle oblasti, **Základní (OSM)**, **Satelitní (Esri)** a **Vrstevnicová (OpenTopoMap)** vrstva pro čtení říčních teras
- **Směrový radar** – vzdálenost, otočená směrová šipka a světová strana (azimut) k nejbližší lokalitě s okamžitým proklikem na detail
- **GPS stopař výprav („česání pole“) & Wake Lock** – živý záznam trasy přímo na mapě, počítadlo km a času, držení zapnutého displeje (`Wake Lock`), historie prošlých tras v IndexedDB a export celé stopy i nálezů do GPX pro **Mapy.cz**
- **Offline stažení výřezu pole** – uložení mapových dlaždic zvolené oblasti do Cache Storage před cestou mimo mobilní signál
- **Podmínky „Po dešti“** – bezklíčový přehled úhrnu srážek za 24 h / 72 h a výhledu na 24 h (Open-Meteo) s vyhodnocením omytí oranice přímo pro souřadnice lokality (s čistým offline fallbackem)
- **Mapy.cz & Navigace** – přímé otevření každé lokality i nálezu v Mapy.cz nebo v navigaci
- **Zápisník, Statistiky & Lightbox** – vyhledávání a filtrování nálezů, automatické přiřazení nejbližší lokality, celoobrazovkový prohlížeč fotek s lupou a swipe posunem, rekordy a grafy rozložení sbírky
- **100 % offline UI** – předkompilovaný Tailwind CSS v4, lokální Leaflet 1.9.4 a vektorové SVG ikony bez závislosti na runtime CDN

## Spuštění

Aplikace běží přímo jako statický web bez nutnosti build kroku v produkci (GitHub Pages servíruje přímo kořen repozitáře). Service worker a GPS vyžadují HTTPS nebo `localhost`:

```bash
python3 -m http.server 8000
```

Pak otevřete <http://localhost:8000>. Pro použití v terénu stačí soubory nasadit na libovolný statický hosting s HTTPS (např. GitHub Pages) a v telefonu zvolit „Přidat na plochu“.

## Data a úložiště

- **Fotografie a trasy výprav** se ukládají do **IndexedDB** (`lovecVltavinuDB` v2: stores `photos` a `tracks`), takže kapacita není omezena 5 MB limitem `localStorage`.
- **Metadata nálezů, upravené lokality a nastavení** zůstávají v `localStorage`.
- Smazáním dat prohlížeče o lokální data přijdete – proto aplikace po změnách nabízí stažení přenosné JSON zálohy (včetně fotek i výprav) nebo export do GPX.

## Vývoj a testy

```bash
npm install
npm run build:css          # přegeneruje assets/styles.css z assets/tailwind.input.css
npm run check              # syntaktická kontrola modulů + unit testy (node --test)
python3 tests/e2e.spec.py  # E2E testy v Chromiu (Playwright, vč. offline SW, IndexedDB, stopaře a počasí)
```

## Struktura souborů

| Soubor / Složka | Účel |
| --- | --- |
| `index.html` | HTML kostra aplikace (4 pohledy, bottom-sheet modály, Lightbox) |
| `assets/` | zdrojový Tailwind v4 CSS a předkompilovaný minifikovaný `styles.css` |
| `js/` | ES moduly: `data.js`, `geo.js`, `weather.js`, `tiles.js`, `storage.js`, `io.js`, `app.js` |
| `vendor/leaflet/` | lokální kopie Leaflet 1.9.4 (JS, CSS, ikony) |
| `icons/` | vektorový `sprite.svg` pro UI a PWA ikony (`icon.svg`, PNG) |
| `sw.js` | service worker v4 pro offline shell i stažené mapové výřezy |
| `manifest.webmanifest` | instalace PWA na plochu |
| `tests/` | unit testy (`unit.test.mjs`) a E2E Playwright testy (`e2e.spec.py`) |

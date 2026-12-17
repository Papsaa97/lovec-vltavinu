# Lovec Vltavínů

Mobilní webová aplikace (PWA) pro hledače vltavínů: mapa 199 známých nalezišť v Čechách a na Moravě, průvodce oblastmi a osobní zápisník nálezů s GPS polohou a fotkami uloženými v **IndexedDB**.

## Funkce

- **Mapa** – 199 výchozích lokalit barevně podle oblasti, turistická i satelitní vrstva (satelit se v tmavém režimu neinvertuje), hledání podle názvu
- **Radar** – vzdálenost k nejbližší lokalitě od vaší polohy (nebo od středu mapy)
- **GPS** – průběžné sledování polohy s kruhem přesnosti, šetřením baterie na pozadí a možností sledování kdykoli vypnout
- **Pravítko** – měření vzdálenosti mezi dvěma body
- **Zápisník** – nálezy s váhou, stavem, barvou, tvarem, poznámkou a fotkou (v **IndexedDB** jako binární `Blob`), zobrazení seznam i galerie, snadné odebrání fotky
- **Databáze** – detail lokalit (geologie, hloubka, historie, rizika), řazení `Výchozí` / `A–Z` / `Nejbližší` se vzdálenostmi, vlastní lokality a editace včetně souřadnic
- **Záloha** – kompletní JSON export (včetně fotek z IndexedDB), rychlý JSON export bez fotek, zpětně kompatibilní import s validací a export do GPX pro Mapy.cz
- **100 % offline UI** – styly (předkompilovaný Tailwind v4), Leaflet 1.9.4 i vektorové SVG ikony jsou uložené lokálně bez závislosti na runtime CDN (online se stahují jen mapové dlaždice)

## Spuštění

Aplikace běží přímo jako statický web bez nutnosti build kroku v produkci (GitHub Pages servíruje přímo kořen repozitáře). Service worker a GPS vyžadují HTTPS nebo `localhost`:

```bash
python3 -m http.server 8000
```

Pak otevřete <http://localhost:8000>. Pro použití v terénu stačí soubory nasadit na libovolný statický hosting s HTTPS (např. GitHub Pages) a v telefonu zvolit „Přidat na plochu“.

## Data a úložiště

- **Fotografie** se ukládají jako komprimované JPEG soubory (`Blob`) do **IndexedDB** (`lovecVltavinuDB`), takže kapacita není omezena 5 MB limitem `localStorage`. Starší fotky z `localStorage` se při prvním spuštění automaticky přesunou do IndexedDB.
- **Metadata nálezů, upravené lokality a nastavení** zůstávají v `localStorage`.
- Smazáním dat prohlížeče (nebo na iOS po delší nečinnosti webu, který není přidaný na plochu) o data přijdete – proto aplikace po změnách nabízí stažení zálohy.

## Vývoj a testy

```bash
npm install
npm run build:css   # přegeneruje assets/styles.css z assets/tailwind.input.css
npm run check       # syntaktická kontrola modulů + unit testy (node --test)
python3 tests/e2e.spec.py  # E2E testy v Chromiu (Playwright, včetně offline SW a IndexedDB)
```

## Struktura souborů

| Soubor / Složka | Účel |
| --- | --- |
| `index.html` | HTML kostra aplikace (4 pohledy, 6 modalů) |
| `assets/` | zdrojový Tailwind v4 CSS a předkompilovaný minifikovaný `styles.css` |
| `js/` | ES moduly: `data.js` (lokality), `geo.js` (vzdálenosti), `storage.js` (IndexedDB), `io.js` (import/export/GPX), `app.js` (logika UI) |
| `vendor/leaflet/` | lokální kopie Leaflet 1.9.4 (JS, CSS, ikony) |
| `icons/` | vektorový `sprite.svg` pro UI a PWA ikony (`icon.svg`, PNG) |
| `sw.js` | service worker pro plně offline spuštění |
| `manifest.webmanifest` | instalace PWA na plochu |
| `tests/` | unit testy (`unit.test.mjs`) a E2E Playwright testy (`e2e.spec.py`) |

# Lovec Vltavínů

Mobilní webová aplikace (PWA) pro hledače vltavínů: mapa známých nalezišť v Čechách a na Moravě, průvodce oblastmi a osobní zápisník nálezů s GPS polohou a fotkami.

## Funkce

- **Mapa** – přes 200 lokalit barevně podle oblasti, turistická i satelitní vrstva, hledání podle názvu
- **Radar** – vzdálenost k nejbližší lokalitě od vaší polohy (nebo od středu mapy)
- **GPS** – průběžné sledování polohy včetně přesnosti
- **Pravítko** – měření vzdálenosti mezi dvěma body
- **Zápisník** – nálezy s váhou, stavem, barvou, tvarem, poznámkou a fotkou; seznam i galerie
- **Databáze** – detail lokalit (geologie, historie, rizika), vlastní lokality, úpravy a mazání
- **Záloha** – export a import JSON, export nálezů do GPX (např. pro Mapy.cz)
- **Offline** – po prvním načtení se aplikace spustí i bez signálu (kromě mapových dlaždic)

## Spuštění

Aplikace je jediný soubor `index.html` bez sestavování. Service worker a GPS vyžadují HTTPS nebo `localhost`:

```bash
python3 -m http.server 8000
```

Pak otevřete <http://localhost:8000>. Pro použití v terénu stačí soubory nahrát na libovolný statický hosting s HTTPS (např. GitHub Pages) a v telefonu zvolit „Přidat na plochu“.

## Data

Všechna data (nálezy, fotky i upravené lokality) se ukládají jen do `localStorage` daného prohlížeče, zhruba s limitem 5 MB. Proto aplikace po každé změně nabízí stažení zálohy. Smazáním dat prohlížeče (nebo na iOS po delší nečinnosti webu, který není přidaný na plochu) o data přijdete.

## Soubory

| Soubor | Účel |
| --- | --- |
| `index.html` | celá aplikace (HTML, styly, data lokalit, logika) |
| `sw.js` | service worker pro offline režim |
| `manifest.webmanifest`, `icons/` | instalace na plochu |

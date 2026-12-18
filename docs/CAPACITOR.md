# Architektura sestavení (GitHub Pages bez buildu) & volitelný nativní wrapper Capacitor

## 1. Proč živá webová PWA zůstává bez build kroku (Zero-Build ES Modules)

Repozitář `Papsaa97/lovec-vltavinu` je nasazován přes **GitHub Pages (`build_type: legacy`) přímo z kořene `/` větve `main`** na adrese `https://papsaa97.github.io/lovec-vltavinu/`.

- Přechod na Vite s přepisem zdrojáků do `src/` a povinným výstupem do `dist/` by **rozbil přímé nasazení z kořene `main` `/`**, vyžadoval by přepnutí repozitáře na GitHub Actions Pages deployment a zkomplikoval by relativní offline pre-cache v `sw.js`.
- Místo toho aplikace používá čisté nativní ES moduly (`<script type="module" src="js/app.js">`), lokální Tailwind CSS předkompilované do `assets/styles.css`, lokální `.woff2` fonty a plnou statickou typovou kontrolu přes TypeScript JSDoc (`// @ts-check` + `tsconfig.json` + `tsconfig.sw.json` + `types/global.d.ts` kontrolované v CI příkazem `npm run typecheck`).
- Získáváme tím typovou bezpečnost TypeScriptu bez jakéhokoliv rizika pro živé GitHub Pages.

*(Poznámka: Přechod na Vite + TypeScript by dával smysl pouze tehdy, pokud by se projekt v budoucnu oddělil od legacy GitHub Pages a vyžadoval npm UI framework nebo nativní Capacitor plugin importovaný přes bundler.)*

---

## 2. Jak Capacitor zabalí aplikaci pro Android a iOS (`www/`)

Projekt obsahuje neinvazivní konfiguraci [`capacitor.config.json`](../capacitor.config.json) a skript [`scripts/prepare-native.mjs`](../scripts/prepare-native.mjs):

1. Spusťte přípravu runtime podadresáře `www/` (je v `.gitignore`):
   ```bash
   npm run build:css
   npm run prepare:native
   ```
   Skript zkopíruje výhradně runtime soubory (`index.html`, `manifest.webmanifest`, `sw.js`, `js/`, `icons/`, `vendor/`, `assets/styles.css`, `assets/fonts/` a případná `assets/data/`) do `www/` a vynechá `assets/tailwind.input.css`, testy, skripty a dev soubory.
2. Nastavení `androidScheme: "https"` zajistí na Android WebView Secure Context (`https://localhost`) nutný pro Geolocation API, IndexedDB a Web Crypto API. Na iOS (`iosScheme: "capacitor"`) `registerServiceWorker()` v `js/app.js` automaticky přeskočí registraci Service Workeru, protože nativní bundle se načítá přímo z disku.
3. Na vývojářské stanici s Android Studiem / Xcode pak lze připojit nativní platformy:
   ```bash
   npm install --save-dev @capacitor/core @capacitor/cli
   npx cap add android
   npx cap add ios
   npx cap sync
   ```
4. Pro spolehlivý záznam GPS i při zamčené obrazovce je nutné doplnit nativní plugin (např. `@capacitor-community/background-geolocation`):
   - **Android:** Foreground Service s trvalým oznámením a oprávněními `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, `FOREGROUND_SERVICE_LOCATION`.
   - **iOS:** `NSLocationAlwaysAndWhenInUseUsageDescription`, `UIBackgroundModes: ["location"]` a `allowsBackgroundLocationUpdates = true` v `CLLocationManager`.

---

## 3. Poctivé hranice webové PWA a tohoto Linux sandboxu

- **Co nelze sestavit v tomto Linux headless prostředí:** Kontejner neobsahuje Android SDK / Gradle / JDK ani macOS / Xcode / CocoaPods. Binární balíčky **`.apk`, `.aab` ani `.ipa` zde nelze zkompilovat, podepsat ani otestovat**.
- **Co nelze ověřit bez reálného mobilního hardwaru:** Nativní **GPS záznam při zamčené obrazovce** nelze ověřit v headless Chromiu na Linuxu. Webová PWA používá `navigator.geolocation.watchPosition` a `navigator.wakeLock`, což funguje spolehlivě při zapnuté obrazovce, ale iOS Safari i agresivní spořiče baterie na Androidu mohou webovou PWA po zamčení obrazovky uspat — pro 100% záruku na zamčeném telefonu je nutný nativní build přes Capacitor otestovaný na fyzickém zařízení.

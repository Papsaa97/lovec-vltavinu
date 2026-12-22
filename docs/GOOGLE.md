# Přihlášení přes Google a záloha na Disk

Záloha jde z telefonu přímo na Disk přihlášeného člověka, do složky „Lovec Vltavínů – záloha“. Oprávnění `drive.file` dovolí
appce jen soubory, které sama vytvořila. Zachová se posledních 10 verzí a jedna za každý z posledních 30 dnů se zálohou.

Ukládá se jen do složky, kterou člověk vlastní a s nikým ji nesdílí. Nasdílenou složku appka přeskočí a založí si novou
soukromou, aby zálohu nemohl číst někdo cizí.

| Část | Kde |
| --- | --- |
| Telefon | `js/google.js` (přihlášení, Disk), `js/autobackup.js` (kdy zálohovat, obnova) |
| Server | `api/google.js` na Vercelu, nic neukládá |
| Návrat od Googlu | `google.html` + `js/google-return.js` |

Přihlášení používá kód s PKCE a platí jen v prohlížeči, kde začalo. Trvalý token dostane telefon zapečetěný klíčem odvozeným
z `GOOGLE_CLIENT_SECRET`; bez serveru se nedá použít. Po výměně tajného klíče se všichni musí přihlásit znovu.

## Nastavení (jednou)

Dokud chybí proměnné na Vercelu, appka přihlášení vůbec nenabízí.

1. [Google Cloud Console](https://console.cloud.google.com/): založit projekt a zapnout **Google Drive API**.
2. **Google Auth Platform**: název Lovec Vltavínů, typ **External**, domovská stránka `https://lovec-vltavinu-ten.vercel.app/`,
   zásady soukromí `https://lovec-vltavinu-ten.vercel.app/soukromi.html`.
3. **Data Access**: přidat `openid`, `email` a `https://www.googleapis.com/auth/drive.file`.
4. **Clients** → Web application, Authorized redirect URI: `https://lovec-vltavinu-ten.vercel.app/google.html`.
5. **Audience** → **Publish app**. V režimu Testing přihlášení po 7 dnech vyprší.
6. Vercel → projekt → Settings → Environment Variables (Production): `GOOGLE_CLIENT_ID` a `GOOGLE_CLIENT_SECRET`. Potom Redeploy.

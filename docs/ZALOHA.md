# Automatická záloha

## Jak to funguje

1. V Nastavení se zapne automatická záloha. Telefon vygeneruje **záložní kód** (25 znaků, 125 bitů náhody).
2. Z kódu se v telefonu odvodí (HKDF-SHA256) přístupový token a dva klíče. Na server jde jen token.
3. Po změně (nález, výprava, pole, vlastní místo, deník lokality) se počká 8 s a data se zabalí, zašifrují (AES-256-GCM) a odešlou.
4. Fotky se nahrávají jednotlivě a jen jednou, takže běžná záloha má desítky kB.
5. Bez signálu záloha čeká a odejde sama po návratu internetu.

Server drží posledních 8 verzí a k tomu poslední verzi z každého z posledních 30 dnů, kdy se zálohovalo.
Prázdná aplikace nikdy nic neodesílá, takže vymazaný telefon starou zálohu nepřepíše.

**Ztracený kód nejde obnovit.** Server zná jen otisk tokenu a data bez kódu nikdo nerozšifruje.

## Kde to běží

| Část | Umístění |
| --- | --- |
| Šifrování a kód | `js/vault.js` |
| Plánování, nahrávání, obnova | `js/autobackup.js` |
| Server | Supabase Edge Function `lovec-zaloha` (`supabase/functions/lovec-zaloha/index.ts`) |
| Databáze | schéma `lovec` (`supabase/migrations/`) |
| Soubory | neveřejný bucket `lovec-zalohy` |

Server běží ve vlastním Supabase projektu `lovec-vltavinu`. Adresa je v `js/data.js` (`BACKUP_ENDPOINT`); přesun jinam
znamená spustit migraci, nasadit funkci a změnit tuhle adresu.

## Limity bezplatného tarifu

- **Místo:** Supabase dává 1 GB na všechny soubory. Aplikace proto pustí nejvýš 200 MB a 5000 fotek na jednu zálohu,
  400 MB ze záloh založených z jedné IP adresy a 900 MB dohromady. Smazané soubory se počítají, dokud z úložiště opravdu nezmizí
  (tabulka `lovec.trash`, dosypává ji denní úklid).
- **Přenos:** z jedné zálohy i z jedné IP adresy jde stáhnout 500 MB denně, ze všech dohromady 3 GB měsíčně.
  Z jedné IP adresy jde založit 5 nových záloh denně. Když místo dojde, telefon to napíše a data v něm zůstanou.
- **Uspání:** projekt bez provozu Supabase po týdnu uspí. Proti tomu se Vercel jednou denně serveru zeptá (`api/udrzba.js`,
  rozvrh ve `vercel.json`). Kdyby se uspal i tak, přijde vlastníkovi e-mail a projekt se probudí v Supabase tlačítkem
  Resume project. Telefony mezitím zálohu samy zkoušejí znovu.
- Placený tarif obě omezení ruší; pak stačí zvednout `MAX_VAULT` a `MAX_TOTAL` ve funkci.

## Přechod na jinou adresu aplikace

Prohlížeč ukládá data zvlášť pro každou adresu. Kdo přejde z GitHub Pages na Vercel, uvidí prázdnou aplikaci,
dokud na nové adrese nezadá svůj záložní kód (Nastavení → Obnovit data).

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

Server sdílí Supabase projekt `Hasici_Portal`, ale je oddělený: vlastní schéma, vlastní bucket a role `lovec_api`,
která na tabulky portálu nedosáhne. Adresa serveru je v `js/data.js` (`BACKUP_ENDPOINT`); přesun do jiného projektu
znamená spustit migraci, nasadit funkci a změnit tuhle adresu.

Limity: 500 MB na jednu zálohu, 10 GB dohromady, 5 nových záloh denně z jedné IP adresy.

## Přechod na jinou adresu aplikace

Prohlížeč ukládá data zvlášť pro každou adresu. Kdo přejde z GitHub Pages na Vercel, uvidí prázdnou aplikaci,
dokud na nové adrese nezadá svůj záložní kód (Nastavení → Obnovit data).

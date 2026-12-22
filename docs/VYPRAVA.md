# Společná výprava

Lidé se stejným kódem se vidí na mapě i s tím, co prošli. Prohledaná plocha pole i hotové řádky se počítají všem dohromady.

## Jak to funguje pro uživatele

1. Mapa → Nástroje → Společná výprava → napsat jméno → **Založit výpravu**.
2. Kód (12 znaků) poslat ostatním. Odkaz z pozvánky kód jen předvyplní, sdílet se začne až po klepnutí na **Připojit se**.
3. Dokud se sdílí, je na mapě vidět fialové tlačítko. **Ukončit sdílení** polohu ze serveru hned smaže.
4. Po skončení se appka zeptá, jestli uložit i stopy ostatních. Do vlastních kilometrů a statistik se nepočítají.

Na iPhonu se odkaz otevře v Safari, které má jiná data než appka na ploše. Tam je lepší kód do appky opsat.

## Co server ví

- Poloha, jméno i stopa se šifrují v telefonu (AES-GCM). Klíč i přístupový token se odvozují z kódu přes PBKDF2 a kód se nikam neposílá.
- Server ukládá otisk tokenu, šifrovaná data, čas posledního ozvání a osolený otisk IP adresy toho, kdo výpravu založil.
- Nálezy se nesdílejí. Nejpozději po 24 hodinách výprava přestane platit a při nejbližším úklidu (aspoň jednou denně) se smaže.
- Kdo má kód, vidí všechno, co se na výpravě sdílí. Každý člen má navíc tajný klíč, takže nikdo nepřepíše cizí polohu.

## Provoz

| Část | Kde |
| --- | --- |
| Telefon | `js/group.js`, klíče v `js/vault.js` |
| Server | Supabase Edge Function `lovec-vyprava`, tabulky `lovec.trips` a `lovec.trip_members` |
| Úklid | `api/udrzba.js` jednou denně, navíc při každém založení výpravy |

Poloha se posílá po 15 s, stopa nejvýš jednou za minutu, obojí jen při otevřené appce. Limity: 10 lidí na výpravu,
300 výprav najednou, 10 nových výprav denně z jedné IP adresy, 64 kB na stopu (delší se prořídí).

Přenos se počítá z celých odpovědí a platí, i když někdo odejde a vrátí se:

| Kdo | Jen polohy od | Konec sdílení od |
| --- | --- | --- |
| jedna výprava | 120 MB | 200 MB |
| jedna IP adresa za den | 200 MB | 300 MB |
| všechny výpravy za měsíc | 1,2 GB | 1,6 GB |

Kdo výpravu opustí, tomu se poloha i stopa smažou hned. Zůstane po něm jen prázdný záznam s časem, aby se odchodem nedalo
obejít omezení rychlosti; zmizí s celou výpravou.

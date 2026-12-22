-- Místo se v limitu rezervuje ještě před nahráním souboru a každý soubor má vlastní neopakovatelné jméno.
-- Souběžná nahrání pod stejným jménem se tak nemůžou navzájem přepsat ani uložit víc, než se započítalo.
alter table lovec.photos
    add column object_id uuid not null default gen_random_uuid(),
    add column ready boolean not null default false;
alter table lovec.snapshots
    add column ready boolean not null default false;

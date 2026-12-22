-- Limity, které přežijí smazání zálohy nebo odchod z výpravy.

-- Soubory čekající na smazání z úložiště. Do kvóty se počítají, dokud opravdu nezmizí.
create table lovec.trash (
    path text primary key,
    bytes bigint not null check (bytes >= 0),
    created_at timestamptz not null default now(),
    -- Nedokončené nahrání se smaže až po chvíli, kdy už soubor nemůže dorazit.
    not_before timestamptz not null default now()
);
create index trash_not_before_idx on lovec.trash (not_before);

-- Počty dotazů a odeslané bajty za období. Klíče: ip:<otisk>, trezor:<id>, nove:<otisk>, celkem.
create table lovec.budget (
    scope text not null check (scope in ('zaloha', 'vyprava')),
    key text not null check (length(key) <= 100),
    period timestamptz not null,
    hits bigint not null default 0,
    bytes bigint not null default 0,
    primary key (scope, key, period)
);
create index budget_period_idx on lovec.budget (period);

-- Kdo odejde, zůstane jen jako prázdný záznam: poloha i stopa se smažou, omezení rychlosti ne.
alter table lovec.trip_members alter column pos drop not null;
alter table lovec.trip_members add column left_at timestamptz;
alter table lovec.trips add column win_at timestamptz not null default now();
alter table lovec.trips add column win_hits integer not null default 0;

grant select, insert, update, delete on lovec.trash, lovec.budget to lovec_api;
alter table lovec.trash enable row level security;
alter table lovec.budget enable row level security;
create policy lovec_api_all on lovec.trash for all to lovec_api using (true) with check (true);
create policy lovec_api_all on lovec.budget for all to lovec_api using (true) with check (true);

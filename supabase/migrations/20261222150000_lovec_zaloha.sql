-- Automatická šifrovaná záloha aplikace Lovec Vltavínů.
-- Vše žije ve vlastním schématu `lovec` a bucketu `lovec-zalohy`; ostatních tabulek projektu se netýká.
-- Server vidí jen šifrovaná data: klíč se odvozuje v telefonu ze záložního kódu a nikdy se neposílá.

create schema if not exists lovec;
revoke all on schema lovec from public, anon, authenticated;

create table lovec.vaults (
    id text primary key check (id ~ '^[0-9a-f]{64}$'),
    created_at timestamptz not null default now(),
    last_backup_at timestamptz,
    ip_hash text
);

create table lovec.snapshots (
    id uuid primary key default gen_random_uuid(),
    vault_id text not null references lovec.vaults (id) on delete cascade,
    created_at timestamptz not null default now(),
    bytes integer not null check (bytes > 0),
    meta text not null default '' check (length(meta) <= 2048),
    photo_names text[] not null default '{}'
);
create index snapshots_vault_created_idx on lovec.snapshots (vault_id, created_at desc);

create table lovec.photos (
    vault_id text not null references lovec.vaults (id) on delete cascade,
    name text not null check (name ~ '^[0-9a-f]{32}$'),
    bytes integer not null check (bytes > 0),
    created_at timestamptz not null default now(),
    primary key (vault_id, name)
);

-- Role bez přihlášení: Edge Function se do ní přepíná, takže nedosáhne na nic mimo schéma `lovec`.
do $$
begin
    if not exists (select 1 from pg_roles where rolname = 'lovec_api') then
        create role lovec_api nologin;
    end if;
end
$$;
grant lovec_api to postgres;
grant usage on schema lovec to lovec_api;
grant select, insert, update, delete on lovec.vaults, lovec.snapshots, lovec.photos to lovec_api;

alter table lovec.vaults enable row level security;
alter table lovec.snapshots enable row level security;
alter table lovec.photos enable row level security;
create policy lovec_api_all on lovec.vaults for all to lovec_api using (true) with check (true);
create policy lovec_api_all on lovec.snapshots for all to lovec_api using (true) with check (true);
create policy lovec_api_all on lovec.photos for all to lovec_api using (true) with check (true);

-- Neveřejný bucket bez jakékoli policy: dostane se do něj jen Edge Function.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('lovec-zalohy', 'lovec-zalohy', false, 12582912, array['application/octet-stream'])
on conflict (id) do nothing;

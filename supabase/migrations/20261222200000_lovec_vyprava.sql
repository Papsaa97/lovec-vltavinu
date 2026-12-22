-- Společná výprava: krátkodobé sdílení polohy a stopy mezi lidmi se stejným kódem.
-- Obsah je šifrovaný klíčem odvozeným z kódu, server ho neumí přečíst. Vše se maže nejpozději po 24 hodinách.

create table lovec.trips (
    id text primary key check (id ~ '^[0-9a-f]{64}$'),
    created_at timestamptz not null default now(),
    expires_at timestamptz not null default now() + interval '24 hours',
    ver bigint not null default 0,
    ip_hash text
);
create index trips_expires_idx on lovec.trips (expires_at);
create index trips_ip_created_idx on lovec.trips (ip_hash, created_at);

create table lovec.trip_members (
    trip_id text not null references lovec.trips (id) on delete cascade,
    id text not null check (id ~ '^[0-9a-f]{32}$'),
    seen_at timestamptz not null default now(),
    pos bytea not null check (octet_length(pos) <= 2048),
    pos_ver bigint not null,
    track bytea check (octet_length(track) <= 65536),
    track_ver bigint not null default 0,
    primary key (trip_id, id)
);

grant select, insert, update, delete on lovec.trips, lovec.trip_members to lovec_api;
alter table lovec.trips enable row level security;
alter table lovec.trip_members enable row level security;
create policy lovec_api_all on lovec.trips for all to lovec_api using (true) with check (true);
create policy lovec_api_all on lovec.trip_members for all to lovec_api using (true) with check (true);

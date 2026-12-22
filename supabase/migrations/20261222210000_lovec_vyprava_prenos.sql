-- Kolik dat už server na výpravu odeslal. Po vyčerpání posílá jen polohy, aby jedna výprava nevyčerpala měsíční přenos.
alter table lovec.trips add column sent_bytes bigint not null default 0;

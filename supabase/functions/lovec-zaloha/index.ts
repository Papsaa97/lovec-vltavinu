// Edge Function `lovec-zaloha`: úložiště šifrovaných záloh aplikace Lovec Vltavínů.
// Ověřování: Authorization: Bearer <64 hex> odvozený v telefonu ze záložního kódu.
// Server ukládá jen SHA-256 otisk tokenu a šifrovaná data, která sám neumí přečíst.
import postgres from 'npm:postgres@3.4.5';
import { createClient } from 'npm:@supabase/supabase-js@2.121.0';

const BUCKET = 'lovec-zalohy';
const MB = 1024 * 1024;
const MAX_PHOTO = 4 * MB;
const MAX_SNAPSHOT = 10 * MB;
// Bezplatný tarif Supabase dává 1 GB na všechny soubory dohromady.
const MAX_VAULT = 200 * MB;
const MAX_TOTAL = 900 * MB;
const MAX_NEW_VAULTS_PER_IP_DAY = 5;
const KEEP_LATEST = 8;
const KEEP_DAYS = 30;

const CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, content-type',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Max-Age': '86400'
};

const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { max: 2, idle_timeout: 20, prepare: false });
const storage = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false } }
).storage.from(BUCKET);

class HttpError extends Error {
    constructor(readonly status: number, message: string, readonly extra: Record<string, unknown> = {}) {
        super(message);
    }
}

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
    });

const binary = (body: Blob) =>
    new Response(body, {
        headers: { ...CORS, 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' }
    });

async function sha256Hex(text: string): Promise<string> {
    const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Každý dotaz běží v transakci pod rolí omezenou na schéma `lovec`. */
// deno-lint-ignore no-explicit-any
const db = <T>(fn: (tx: any) => Promise<T>): Promise<T> =>
    sql.begin(async (tx) => {
        await tx`set local role lovec_api`;
        return await fn(tx);
    }) as Promise<T>;

async function readBody(req: Request, max: number): Promise<Uint8Array> {
    if (Number(req.headers.get('content-length') || 0) > max) throw new HttpError(413, 'Soubor je příliš velký.');
    if (!req.body) throw new HttpError(400, 'Chybí data.');
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of req.body) {
        size += chunk.length;
        if (size > max) throw new HttpError(413, 'Soubor je příliš velký.');
        chunks.push(chunk);
    }
    if (!size) throw new HttpError(400, 'Chybí data.');
    const out = new Uint8Array(size);
    let pos = 0;
    for (const c of chunks) {
        out.set(c, pos);
        pos += c.length;
    }
    return out;
}

async function requireVault(vaultId: string): Promise<void> {
    const rows = await db((tx) => tx`select 1 from lovec.vaults where id = ${vaultId}`);
    if (!rows.length) throw new HttpError(404, 'Záloha s tímto kódem neexistuje.');
}

/** Zámek drží do konce transakce, takže souběžné zápisy se do limitu počítají po jednom. */
// deno-lint-ignore no-explicit-any
async function assertQuota(tx: any, vaultId: string, incoming: number): Promise<void> {
    await tx`select pg_advisory_xact_lock(hashtext('lovec.kvota'))`;
    const [row] = await tx`
        select
            (select coalesce(sum(bytes), 0) from lovec.photos where vault_id = ${vaultId})
              + (select coalesce(sum(bytes), 0) from lovec.snapshots where vault_id = ${vaultId}) as mine,
            (select coalesce(sum(bytes), 0) from lovec.photos)
              + (select coalesce(sum(bytes), 0) from lovec.snapshots) as total`;
    if (Number(row.mine) + incoming > MAX_VAULT) throw new HttpError(507, 'Záloha překročila limit 200 MB.');
    if (Number(row.total) + incoming > MAX_TOTAL) throw new HttpError(507, 'Úložiště záloh je plné.');
}

async function putObject(path: string, bytes: Uint8Array): Promise<void> {
    const { error } = await storage.upload(path, bytes, { contentType: 'application/octet-stream', upsert: false });
    if (error) throw new Error(`storage upload: ${error.message}`);
}

async function getObject(path: string): Promise<Blob> {
    const { data, error } = await storage.download(path);
    if (error || !data) throw new HttpError(404, 'Soubor v záloze chybí.');
    return data;
}

async function removeObjects(paths: string[]): Promise<void> {
    for (let i = 0; i < paths.length; i += 100) {
        const { error } = await storage.remove(paths.slice(i, i + 100));
        if (error) console.error('storage remove', error.message);
    }
}

async function createVault(vaultId: string, req: Request): Promise<Response> {
    const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'neznama';
    // Bez tajné soli by se z otisku dala IPv4 adresa snadno uhodnout.
    const ipHash = (await sha256Hex(`lovec-ip:${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}:${ip}`)).slice(0, 32);
    await db(async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtext(${`lovec.ip.${ipHash}`}))`;
        const exists = await tx`select 1 from lovec.vaults where id = ${vaultId}`;
        if (exists.length) return;
        const [{ n }] = await tx`
            select count(*)::int as n from lovec.vaults
            where ip_hash = ${ipHash} and created_at > now() - interval '1 day'`;
        if (n >= MAX_NEW_VAULTS_PER_IP_DAY) throw new HttpError(429, 'Dnes už bylo založeno příliš mnoho záloh. Zkuste to zítra.');
        await tx`insert into lovec.vaults (id, ip_hash) values (${vaultId}, ${ipHash}) on conflict do nothing`;
    });
    return json({ ok: true });
}

async function getStatus(vaultId: string): Promise<Response> {
    const out = await db(async (tx) => {
        const v = await tx`select 1 from lovec.vaults where id = ${vaultId}`;
        if (!v.length) return { existuje: false, snimky: [], fotky: [] };
        const snaps = await tx`
            select id, created_at, bytes, meta from lovec.snapshots
            where vault_id = ${vaultId} and ready order by created_at desc`;
        const photos = await tx`select name from lovec.photos where vault_id = ${vaultId} and ready`;
        return { existuje: true, snimky: snaps, fotky: photos.map((p: { name: string }) => p.name) };
    });
    return json(out);
}

/** Nedokončené nahrání starší než tohle je opuštěné a smí se uklidit. */
const STALE_UPLOAD = '15 minutes';

/**
 * Pořadí je schválně: 1. rezervace velikosti pod zámkem, 2. nahrání pod jedinečným jménem, 3. potvrzení.
 * Uložené bajty jsou tak započítané vždy, i když se nahrávání přeruší.
 */
async function putPhoto(vaultId: string, name: string, req: Request): Promise<Response> {
    await requireVault(vaultId);
    const bytes = await readBody(req, MAX_PHOTO);
    const objectId = crypto.randomUUID();
    const path = `${vaultId}/foto/${objectId}`;

    const reservation: { done: boolean; abandoned: string[] } = await db(async (tx) => {
        await assertQuota(tx, vaultId, bytes.length);
        const [row] = await tx`
            select ready, object_id, created_at < now() - ${STALE_UPLOAD}::interval as stale
            from lovec.photos where vault_id = ${vaultId} and name = ${name}`;
        if (row?.ready) return { done: true, abandoned: [] };
        if (row && !row.stale) throw new HttpError(409, 'Tahle fotka se právě nahrává.');
        if (row) await tx`delete from lovec.photos where vault_id = ${vaultId} and name = ${name}`;
        await tx`
            insert into lovec.photos (vault_id, name, bytes, object_id)
            values (${vaultId}, ${name}, ${bytes.length}, ${objectId})`;
        return { done: false, abandoned: row ? [`${vaultId}/foto/${row.object_id}`] : [] };
    });
    if (reservation.done) return json({ ok: true });
    if (reservation.abandoned.length) await removeObjects(reservation.abandoned);

    try {
        await putObject(path, bytes);
        const confirmed = await db((tx) => tx`
            update lovec.photos set ready = true
            where vault_id = ${vaultId} and name = ${name} and object_id = ${objectId} returning 1`);
        if (!confirmed.length) throw new HttpError(409, 'Nahrání fotky bylo zrušeno.');
    } catch (err) {
        await removeObjects([path]);
        await db((tx) => tx`
            delete from lovec.photos where vault_id = ${vaultId} and name = ${name} and object_id = ${objectId}`);
        throw err;
    }
    return json({ ok: true });
}

async function getPhoto(vaultId: string, name: string): Promise<Response> {
    const [row] = await db((tx) => tx`
        select object_id from lovec.photos where vault_id = ${vaultId} and name = ${name} and ready`);
    if (!row) throw new HttpError(404, 'Soubor v záloze chybí.');
    return binary(await getObject(`${vaultId}/foto/${row.object_id}`));
}

/** Tělo snímku: 4 bajty délky hlavičky (LE) + JSON { meta, fotky } + šifrovaná data. */
async function postSnapshot(vaultId: string, req: Request): Promise<Response> {
    await requireVault(vaultId);
    const body = await readBody(req, MAX_SNAPSHOT);
    if (body.length < 5) throw new HttpError(400, 'Neplatný snímek.');
    const headLen = new DataView(body.buffer).getUint32(0, true);
    if (headLen < 2 || 4 + headLen >= body.length) throw new HttpError(400, 'Neplatný snímek.');
    let head: { meta?: unknown; fotky?: unknown };
    try {
        head = JSON.parse(new TextDecoder().decode(body.subarray(4, 4 + headLen)));
    } catch {
        throw new HttpError(400, 'Neplatná hlavička snímku.');
    }
    const meta = typeof head?.meta === 'string' ? head.meta : '';
    const names = Array.isArray(head?.fotky) ? [...new Set(head.fotky)] : [];
    if (meta.length > 2048 || names.length > 5000 || !names.every((n) => typeof n === 'string' && /^[0-9a-f]{32}$/.test(n))) {
        throw new HttpError(400, 'Neplatná hlavička snímku.');
    }
    const data = body.slice(4 + headLen);
    const known = await db((tx) => tx`select name from lovec.photos where vault_id = ${vaultId} and ready`);
    const knownSet = new Set(known.map((p: { name: string }) => p.name));
    const missing = names.filter((n) => !knownSet.has(n as string));
    if (missing.length) throw new HttpError(409, 'V záloze chybí některé fotky.', { chybi: missing });

    const id = crypto.randomUUID();
    const path = `${vaultId}/snimek/${id}`;
    await db(async (tx) => {
        await assertQuota(tx, vaultId, data.length);
        await tx`
            insert into lovec.snapshots (id, vault_id, bytes, meta, photo_names)
            values (${id}, ${vaultId}, ${data.length}, ${meta}, ${names as string[]})`;
    });

    const commit = (): Promise<string[]> => db(async (tx) => {
        const confirmed = await tx`update lovec.snapshots set ready = true where id = ${id} returning 1`;
        if (!confirmed.length) throw new HttpError(404, 'Záloha byla mezitím smazána.');
        await tx`update lovec.vaults set last_backup_at = now() where id = ${vaultId}`;
        // Nechává posledních 8 snímků a k tomu poslední snímek z každého z posledních 30 dnů se zálohou.
        const oldSnaps = await tx`
            with d as (
                select id, created_at, (created_at at time zone 'Europe/Prague')::date as den
                from lovec.snapshots where vault_id = ${vaultId} and ready
            ), r as (
                select id,
                    row_number() over (order by created_at desc) as poradi,
                    row_number() over (partition by den order by created_at desc) as v_dni,
                    dense_rank() over (order by den desc) as den_poradi
                from d
            )
            delete from lovec.snapshots s using r
            where s.id = r.id and r.poradi > ${KEEP_LATEST} and not (r.v_dni = 1 and r.den_poradi <= ${KEEP_DAYS})
            returning s.id`;
        const abandoned = await tx`
            delete from lovec.snapshots
            where vault_id = ${vaultId} and not ready and created_at < now() - ${STALE_UPLOAD}::interval
            returning id`;
        const oldPhotos = await tx`
            delete from lovec.photos p
            where p.vault_id = ${vaultId} and p.created_at < now() - interval '1 day'
              and not exists (
                  select 1 from lovec.snapshots s where s.vault_id = p.vault_id and p.name = any (s.photo_names)
              )
            returning p.object_id`;
        return [
            ...[...oldSnaps, ...abandoned].map((s: { id: string }) => `${vaultId}/snimek/${s.id}`),
            ...oldPhotos.map((p: { object_id: string }) => `${vaultId}/foto/${p.object_id}`)
        ];
    });

    let stale: string[];
    try {
        await putObject(path, data);
        stale = await commit();
    } catch (err) {
        // Zápis neprošel (třeba někdo zálohu mezitím smazal): nahraný soubor nesmí zůstat viset.
        await removeObjects([path]);
        await db((tx) => tx`delete from lovec.snapshots where id = ${id}`);
        throw err;
    }
    if (stale.length) await removeObjects(stale);
    return json({ ok: true, id });
}

async function deleteVault(vaultId: string): Promise<Response> {
    await db((tx) => tx`delete from lovec.vaults where id = ${vaultId}`);
    // Maže se podle skutečného obsahu úložiště, ne podle databáze, aby nic nezůstalo.
    for (const dir of ['snimek', 'foto']) {
        for (let round = 0; round < 10; round++) {
            const { data, error } = await storage.list(`${vaultId}/${dir}`, { limit: 1000 });
            if (error) throw new Error(`storage list: ${error.message}`);
            if (!data.length) break;
            await removeObjects(data.map((o) => `${vaultId}/${dir}/${o.name}`));
        }
    }
    return json({ ok: true });
}

Deno.serve(async (req: Request) => {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    try {
        const token = (req.headers.get('authorization') || '').match(/^Bearer ([0-9a-f]{64})$/)?.[1];
        if (!token) throw new HttpError(401, 'Chybí nebo nesedí záložní kód.');
        const vaultId = await sha256Hex(token);
        const path = new URL(req.url).pathname.replace(/^.*\/lovec-zaloha/, '').replace(/\/+$/, '');
        const photo = path.match(/^\/foto\/([0-9a-f]{32})$/)?.[1];
        const snap = path.match(/^\/snimek\/([0-9a-f-]{36})$/)?.[1];

        if (req.method === 'GET' && path === '/stav') return await getStatus(vaultId);
        if (req.method === 'POST' && path === '/zalozit') return await createVault(vaultId, req);
        if (req.method === 'POST' && path === '/snimek') return await postSnapshot(vaultId, req);
        if (req.method === 'PUT' && photo) return await putPhoto(vaultId, photo, req);
        if (req.method === 'GET' && photo) return await getPhoto(vaultId, photo);
        if (req.method === 'GET' && snap) return binary(await getObject(`${vaultId}/snimek/${snap}`));
        if (req.method === 'DELETE' && path === '') return await deleteVault(vaultId);
        throw new HttpError(404, 'Neznámý požadavek.');
    } catch (err) {
        if (err instanceof HttpError) return json({ chyba: err.message, ...err.extra }, err.status);
        console.error(err);
        return json({ chyba: 'Chyba serveru zálohy.' }, 500);
    }
});

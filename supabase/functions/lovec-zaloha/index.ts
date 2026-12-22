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
/** Všechny zálohy založené z jedné IP adresy dohromady. */
const MAX_PER_IP = 400 * MB;
/** Každý soubor stojí úložiště i úklid, proto má strop i počet, nejen velikost. */
const MAX_VAULT_PHOTOS = 5000;
const MAX_TOTAL_FILES = 60000;
const MAX_NEW_VAULTS_PER_IP_DAY = 5;
/** Bezplatný tarif má 5 GB přenosu měsíčně na zálohy i výpravy dohromady. */
const MAX_DOWNLOAD_DAY = 500 * MB;
const MAX_DOWNLOAD_MONTH = 3000 * MB;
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

// deno-lint-ignore no-explicit-any
type Tx = any;

async function hashIp(req: Request): Promise<string> {
    const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'neznama';
    // Bez tajné soli by se z otisku dala IPv4 adresa snadno uhodnout.
    return (await sha256Hex(`lovec-ip:${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}:${ip}`)).slice(0, 32);
}

/** Přičte do počítadla za den nebo měsíc. Nad limit vyhodí chybu, a tím zruší celou transakci. */
async function charge(
    tx: Tx,
    key: string,
    unit: 'day' | 'month',
    add: { hits?: number; bytes?: number },
    max: { hits?: number; bytes?: number },
    message: string
): Promise<void> {
    const [row] = await tx`
        insert into lovec.budget as b (scope, key, period, hits, bytes)
        values ('zaloha', ${key}, date_trunc(${unit}, now()), ${add.hits ?? 0}, ${add.bytes ?? 0})
        on conflict (scope, key, period) do update set hits = b.hits + excluded.hits, bytes = b.bytes + excluded.bytes
        returning hits, bytes`;
    if (Number(row.hits) > (max.hits ?? Infinity) || Number(row.bytes) > (max.bytes ?? Infinity)) throw new HttpError(429, message);
}

/** Stažené bajty se počítají ještě před odesláním: na zálohu, na IP adresu a na všechny dohromady. */
async function chargeDownload(tx: Tx, vaultId: string, ipHash: string, bytes: number): Promise<void> {
    const daily = 'Dnes už se ze zálohy stáhlo příliš mnoho dat. Zkuste to zítra.';
    await charge(tx, `trezor:${vaultId}`, 'day', { bytes }, { bytes: MAX_DOWNLOAD_DAY }, daily);
    await charge(tx, `ip:${ipHash}`, 'day', { bytes }, { bytes: MAX_DOWNLOAD_DAY }, daily);
    await charge(tx, 'celkem', 'month', { bytes }, { bytes: MAX_DOWNLOAD_MONTH }, 'Měsíční přenos serveru zálohy je vyčerpaný.');
}

/** Zámek proti souběžnému smazání zálohy: dokud transakce běží, záloha nezmizí. */
async function requireVault(tx: Tx, vaultId: string): Promise<void> {
    const rows = await tx`select 1 from lovec.vaults where id = ${vaultId} for key share`;
    if (!rows.length) throw new HttpError(404, 'Záloha s tímto kódem neexistuje.');
}

/** Zámek drží do konce transakce, takže souběžné zápisy se do limitu počítají po jednom. */
const lockQuota = (tx: Tx): Promise<unknown> => tx`select pg_advisory_xact_lock(hashtext('lovec.kvota'))`;

/** Volá se až po `lockQuota`. */
async function assertQuota(tx: Tx, vaultId: string, incoming: number, kind: 'foto' | 'snimek'): Promise<void> {
    // Soubory v koši ještě leží v úložišti, takže se do celku počítají taky.
    const [row] = await tx`
        with files as (
            select vault_id, bytes, 1 as photo from lovec.photos
            union all
            select vault_id, bytes, 0 from lovec.snapshots
        ), mine as (
            select ip_hash from lovec.vaults where id = ${vaultId}
        )
        select
            coalesce(sum(f.bytes) filter (where f.vault_id = ${vaultId}), 0) as mine,
            coalesce(sum(f.photo) filter (where f.vault_id = ${vaultId}), 0) as photos,
            coalesce(sum(f.bytes) filter (where v.ip_hash = (select ip_hash from mine)), 0) as same_ip,
            coalesce(sum(f.bytes), 0) + (select coalesce(sum(bytes), 0) from lovec.trash) as total,
            count(f.vault_id) + (select count(*) from lovec.trash) as files
        from files f join lovec.vaults v on v.id = f.vault_id`;
    if (Number(row.mine) + incoming > MAX_VAULT) throw new HttpError(507, 'Záloha překročila limit 200 MB.');
    if (kind === 'foto' && Number(row.photos) >= MAX_VAULT_PHOTOS) throw new HttpError(507, `Záloha překročila limit ${MAX_VAULT_PHOTOS} fotek.`);
    if (Number(row.same_ip) + incoming > MAX_PER_IP) throw new HttpError(507, 'Zálohy z vašeho připojení překročily limit 400 MB.');
    if (Number(row.total) + incoming > MAX_TOTAL || Number(row.files) >= MAX_TOTAL_FILES) throw new HttpError(507, 'Úložiště záloh je plné.');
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

/** Nedokončené nahrání starší než tohle je opuštěné a smí se uklidit. */
const STALE_UPLOAD = '15 minutes';

/** Přesune záznamy fotek do koše; `where` vybírá které. Soubor zmizí až při vysypání koše. */
// deno-lint-ignore no-explicit-any
const trashPhotos = (tx: Tx, where: any): Promise<unknown> => tx`
    with gone as (delete from lovec.photos p where ${where} returning p.vault_id, p.object_id, p.bytes, p.ready)
    insert into lovec.trash (path, bytes, not_before)
    select vault_id || '/foto/' || object_id, bytes, case when ready then now() else now() + ${STALE_UPLOAD}::interval end
    from gone on conflict (path) do nothing`;

// deno-lint-ignore no-explicit-any
const trashSnapshots = (tx: Tx, where: any): Promise<unknown> => tx`
    with gone as (delete from lovec.snapshots s where ${where} returning s.vault_id, s.id, s.bytes, s.ready)
    insert into lovec.trash (path, bytes, not_before)
    select vault_id || '/snimek/' || id, bytes, case when ready then now() else now() + ${STALE_UPLOAD}::interval end
    from gone on conflict (path) do nothing`;

/**
 * Vysype koš. Záznam se smaže, až když úložiště potvrdí smazání souboru, takže se nic neztratí z evidence.
 * Co se do času nestihne, dodělá další volání nebo denní úklid.
 */
async function emptyTrash(maxMs: number, prefix = ''): Promise<void> {
    const until = Date.now() + maxMs;
    while (Date.now() < until) {
        const rows = await db((tx) => tx`
            select path from lovec.trash
            where not_before <= now() and starts_with(path, ${prefix})
            order by not_before limit 100`);
        if (!rows.length) return;
        const paths = rows.map((r: { path: string }) => r.path);
        const { error } = await storage.remove(paths);
        if (error) {
            console.error('storage remove', error.message);
            return;
        }
        await db((tx) => tx`delete from lovec.trash where path = any (${paths})`);
    }
}

async function createVault(vaultId: string, ipHash: string): Promise<Response> {
    await db(async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtext(${`lovec.ip.${ipHash}`}))`;
        const exists = await tx`select 1 from lovec.vaults where id = ${vaultId}`;
        if (exists.length) return;
        // Počítadlo je mimo tabulku záloh, takže ho smazání zálohy nevynuluje.
        await charge(tx, `nove:${ipHash}`, 'day', { hits: 1 }, { hits: MAX_NEW_VAULTS_PER_IP_DAY },
            'Dnes už bylo založeno příliš mnoho záloh. Zkuste to zítra.');
        await tx`insert into lovec.vaults (id, ip_hash) values (${vaultId}, ${ipHash}) on conflict do nothing`;
    });
    return json({ ok: true });
}

async function getStatus(vaultId: string, ipHash: string): Promise<Response> {
    const out = await db(async (tx) => {
        const v = await tx`select 1 from lovec.vaults where id = ${vaultId}`;
        if (!v.length) return { existuje: false, snimky: [], fotky: [] };
        const snaps = await tx`
            select id, created_at, bytes, meta from lovec.snapshots
            where vault_id = ${vaultId} and ready order by created_at desc`;
        const photos = await tx`select name from lovec.photos where vault_id = ${vaultId} and ready`;
        const status = { existuje: true, snimky: snaps, fotky: photos.map((p: { name: string }) => p.name) };
        await chargeDownload(tx, vaultId, ipHash, JSON.stringify(status).length);
        return status;
    });
    return json(out);
}

/**
 * Pořadí je schválně: 1. rezervace velikosti pod zámkem, 2. nahrání pod jedinečným jménem, 3. potvrzení.
 * Uložené bajty jsou tak započítané vždy, i když se nahrávání přeruší.
 */
async function putPhoto(vaultId: string, name: string, req: Request): Promise<Response> {
    await db((tx) => requireVault(tx, vaultId));
    const bytes = await readBody(req, MAX_PHOTO);
    const objectId = crypto.randomUUID();
    const path = `${vaultId}/foto/${objectId}`;

    const done: boolean = await db(async (tx) => {
        await requireVault(tx, vaultId);
        await lockQuota(tx);
        const [row] = await tx`
            select ready, created_at < now() - ${STALE_UPLOAD}::interval as stale
            from lovec.photos where vault_id = ${vaultId} and name = ${name}`;
        if (row?.ready) return true;
        if (row && !row.stale) throw new HttpError(409, 'Tahle fotka se právě nahrává.');
        if (row) await trashPhotos(tx, tx`p.vault_id = ${vaultId} and p.name = ${name}`);
        await assertQuota(tx, vaultId, bytes.length, 'foto');
        await tx`
            insert into lovec.photos (vault_id, name, bytes, object_id)
            values (${vaultId}, ${name}, ${bytes.length}, ${objectId})`;
        return false;
    });
    if (done) return json({ ok: true });

    try {
        await putObject(path, bytes);
        const confirmed = await db((tx) => tx`
            update lovec.photos set ready = true
            where vault_id = ${vaultId} and name = ${name} and object_id = ${objectId} returning 1`);
        if (!confirmed.length) throw new HttpError(409, 'Nahrání fotky bylo zrušeno.');
    } catch (err) {
        await db((tx) => trashPhotos(tx, tx`p.vault_id = ${vaultId} and p.object_id = ${objectId}`));
        throw err;
    }
    return json({ ok: true });
}

async function getPhoto(vaultId: string, name: string, ipHash: string): Promise<Response> {
    const row = await db(async (tx) => {
        const [found] = await tx`
            select object_id, bytes from lovec.photos where vault_id = ${vaultId} and name = ${name} and ready`;
        if (!found) throw new HttpError(404, 'Soubor v záloze chybí.');
        await chargeDownload(tx, vaultId, ipHash, found.bytes);
        return found;
    });
    return binary(await getObject(`${vaultId}/foto/${row.object_id}`));
}

async function getSnapshot(vaultId: string, id: string, ipHash: string): Promise<Response> {
    await db(async (tx) => {
        const [found] = await tx`select bytes from lovec.snapshots where vault_id = ${vaultId} and id = ${id} and ready`;
        if (!found) throw new HttpError(404, 'Soubor v záloze chybí.');
        await chargeDownload(tx, vaultId, ipHash, found.bytes);
    });
    return binary(await getObject(`${vaultId}/snimek/${id}`));
}

/** Tělo snímku: 4 bajty délky hlavičky (LE) + JSON { meta, fotky } + šifrovaná data. */
async function postSnapshot(vaultId: string, req: Request): Promise<Response> {
    await db((tx) => requireVault(tx, vaultId));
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
    if (meta.length > 2048 || names.length > MAX_VAULT_PHOTOS || !names.every((n) => typeof n === 'string' && /^[0-9a-f]{32}$/.test(n))) {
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
        await requireVault(tx, vaultId);
        await lockQuota(tx);
        await assertQuota(tx, vaultId, data.length, 'snimek');
        await tx`
            insert into lovec.snapshots (id, vault_id, bytes, meta, photo_names)
            values (${id}, ${vaultId}, ${data.length}, ${meta}, ${names as string[]})`;
    });

    try {
        await putObject(path, data);
        await db(async (tx) => {
            await requireVault(tx, vaultId);
            const confirmed = await tx`update lovec.snapshots set ready = true where id = ${id} returning 1`;
            if (!confirmed.length) throw new HttpError(404, 'Záloha byla mezitím smazána.');
            await tx`update lovec.vaults set last_backup_at = now() where id = ${vaultId}`;
            // Nechává posledních 8 snímků a k tomu poslední snímek z každého z posledních 30 dnů se zálohou.
            await trashSnapshots(tx, tx`s.id in (
                select id from (
                    select id,
                        row_number() over (order by created_at desc) as poradi,
                        row_number() over (partition by den order by created_at desc) as v_dni,
                        dense_rank() over (order by den desc) as den_poradi
                    from (
                        select id, created_at, (created_at at time zone 'Europe/Prague')::date as den
                        from lovec.snapshots where vault_id = ${vaultId} and ready
                    ) d
                ) r where r.poradi > ${KEEP_LATEST} and not (r.v_dni = 1 and r.den_poradi <= ${KEEP_DAYS})
            )`);
            await trashSnapshots(tx, tx`
                s.vault_id = ${vaultId} and not s.ready and s.created_at < now() - ${STALE_UPLOAD}::interval`);
            await trashPhotos(tx, tx`
                p.vault_id = ${vaultId} and p.created_at < now() - interval '1 day'
                and not exists (
                    select 1 from lovec.snapshots s where s.vault_id = p.vault_id and p.name = any (s.photo_names)
                )`);
        });
    } catch (err) {
        // Zápis neprošel (třeba někdo zálohu mezitím smazal): nahraný soubor nesmí zůstat viset.
        await db((tx) => trashSnapshots(tx, tx`s.id = ${id}`));
        throw err;
    }
    await emptyTrash(5000, `${vaultId}/`);
    return json({ ok: true, id });
}

/** Evidence všech souborů přejde do koše ve stejné transakci, ve které zmizí záloha. */
async function deleteVault(vaultId: string): Promise<Response> {
    await db(async (tx) => {
        await tx`select 1 from lovec.vaults where id = ${vaultId} for update`;
        await trashSnapshots(tx, tx`s.vault_id = ${vaultId}`);
        await trashPhotos(tx, tx`p.vault_id = ${vaultId}`);
        await tx`delete from lovec.vaults where id = ${vaultId}`;
    });
    await emptyTrash(40000, `${vaultId}/`);
    return json({ ok: true });
}

/** Denní úklid z Vercel Cronu. Maže jen to, co už stejně nemá zůstat, proto nepotřebuje přihlášení. */
async function cleanup(): Promise<Response> {
    await db(async (tx) => {
        await trashSnapshots(tx, tx`not s.ready and s.created_at < now() - interval '1 hour'`);
        await trashPhotos(tx, tx`not p.ready and p.created_at < now() - interval '1 hour'`);
        await tx`delete from lovec.budget where period < now() - interval '40 days'`;
    });
    await emptyTrash(15000);
    const [left] = await db((tx) => tx`select count(*)::int as n from lovec.trash`);
    return json({ ok: true, zbyva: left.n });
}

Deno.serve(async (req: Request) => {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    try {
        const path = new URL(req.url).pathname.replace(/^.*\/lovec-zaloha/, '').replace(/\/+$/, '');
        if (req.method === 'POST' && path === '/uklid') return await cleanup();
        const token = (req.headers.get('authorization') || '').match(/^Bearer ([0-9a-f]{64})$/)?.[1];
        if (!token) throw new HttpError(401, 'Chybí nebo nesedí záložní kód.');
        const vaultId = await sha256Hex(token);
        const ipHash = await hashIp(req);
        const photo = path.match(/^\/foto\/([0-9a-f]{32})$/)?.[1];
        const snap = path.match(/^\/snimek\/([0-9a-f-]{36})$/)?.[1];

        if (req.method === 'GET' && path === '/stav') return await getStatus(vaultId, ipHash);
        if (req.method === 'POST' && path === '/zalozit') return await createVault(vaultId, ipHash);
        if (req.method === 'POST' && path === '/snimek') return await postSnapshot(vaultId, req);
        if (req.method === 'PUT' && photo) return await putPhoto(vaultId, photo, req);
        if (req.method === 'GET' && photo) return await getPhoto(vaultId, photo, ipHash);
        if (req.method === 'GET' && snap) return await getSnapshot(vaultId, snap, ipHash);
        if (req.method === 'DELETE' && path === '') return await deleteVault(vaultId);
        throw new HttpError(404, 'Neznámý požadavek.');
    } catch (err) {
        if (err instanceof HttpError) return json({ chyba: err.message, ...err.extra }, err.status);
        console.error(err);
        return json({ chyba: 'Chyba serveru zálohy.' }, 500);
    }
});

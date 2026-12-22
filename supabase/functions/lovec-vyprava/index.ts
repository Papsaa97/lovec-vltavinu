// Edge Function `lovec-vyprava`: sdílení polohy a stopy na společné výpravě aplikace Lovec Vltavínů.
// Ověřování: Authorization: Bearer <64 hex> odvozený v telefonu z kódu výpravy.
// Hlavička X-Clen nese tajný klíč člena; ostatní znají jen jeho otisk, takže nikdo nepřepíše cizí polohu.
// Poloha i stopa jsou šifrované, server je neumí přečíst.
import postgres from 'npm:postgres@3.4.5';

const MAX_POS = 2048;
const MAX_TRACK = 65536;
const MAX_MEMBERS = 10;
const MAX_TRIPS = 300;
const MAX_NEW_TRIPS_PER_IP_DAY = 10;
const MAX_REMEMBERED_MEMBERS = 60;
const MAX_TRIP_SYNCS_PER_MINUTE = 90;
const MB = 1024 * 1024;
/**
 * Bezplatný tarif má 5 GB přenosu měsíčně na zálohy i výpravy dohromady. Počítá se celá odpověď.
 * Nad první hranicí se posílají už jen polohy, bez stop; nad druhou nic.
 */
const TRIP_LIMITS = { tracks: 120 * MB, all: 200 * MB };
const IP_DAY_LIMITS = { tracks: 200 * MB, all: 300 * MB, hits: 20000 };
const MONTH_LIMITS = { tracks: 1200 * MB, all: 1600 * MB };
/** Telefon se hlásí po 15 s; rychlejší dotazy jsou chyba nebo zneužití. */
const MIN_INTERVAL = '3 seconds';

const CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, content-type, x-clen',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Max-Age': '86400'
};

const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { max: 2, idle_timeout: 20, prepare: false });

class HttpError extends Error {
    constructor(readonly status: number, message: string) {
        super(message);
    }
}

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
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
    if (Number(req.headers.get('content-length') || 0) > max) throw new HttpError(413, 'Zpráva je příliš velká.');
    if (!req.body) throw new HttpError(400, 'Chybí data.');
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of req.body) {
        size += chunk.length;
        if (size > max) throw new HttpError(413, 'Zpráva je příliš velká.');
        chunks.push(chunk);
    }
    const out = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) {
        out.set(c, at);
        at += c.length;
    }
    return out;
}

async function hashIp(req: Request): Promise<string> {
    const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'neznama';
    // Bez tajné soli by se z otisku dala IPv4 adresa snadno uhodnout.
    return (await sha256Hex(`lovec-ip:${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}:${ip}`)).slice(0, 32);
}

/** Přičte do počítadla za den nebo měsíc a vrátí nový stav. Počítadla nezávisí na výpravě ani na členovi. */
// deno-lint-ignore no-explicit-any
async function charge(tx: any, key: string, unit: 'day' | 'month', bytes: number): Promise<{ hits: number; bytes: number }> {
    const [row] = await tx`
        insert into lovec.budget as b (scope, key, period, hits, bytes)
        values ('vyprava', ${key}, date_trunc(${unit}, now()), 1, ${bytes})
        on conflict (scope, key, period) do update set hits = b.hits + 1, bytes = b.bytes + excluded.bytes
        returning hits, bytes`;
    return { hits: Number(row.hits), bytes: Number(row.bytes) };
}

async function createTrip(tripId: string, ipHash: string): Promise<Response> {
    const end = await db(async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtext('lovec.vypravy'))`;
        await tx`delete from lovec.trips where expires_at <= now()`;
        const [mine] = await tx`select expires_at from lovec.trips where id = ${tripId}`;
        if (mine) return mine.expires_at;
        const [row] = await tx`
            select count(*)::int as total from lovec.trips`;
        const created = await charge(tx, `nove:${ipHash}`, 'day', 0);
        if (created.hits > MAX_NEW_TRIPS_PER_IP_DAY) throw new HttpError(429, 'Dnes už bylo založeno příliš mnoho výprav. Zkuste to zítra.');
        if (row.total >= MAX_TRIPS) throw new HttpError(503, 'Teď běží příliš mnoho výprav. Zkuste to později.');
        const [made] = await tx`insert into lovec.trips (id, ip_hash) values (${tripId}, ${ipHash}) returning expires_at`;
        return made.expires_at;
    });
    return json({ konci: end });
}

/** Tělo: 4 bajty délky polohy (LE) + poloha + stopa. Prázdná stopa znamená, že se od minula nezměnila. */
async function sync(tripId: string, memberId: string, ipHash: string, since: number, req: Request): Promise<Response> {
    const body = await readBody(req, 4 + MAX_POS + MAX_TRACK);
    if (body.length < 5) throw new HttpError(400, 'Neplatná zpráva.');
    const posLen = new DataView(body.buffer).getUint32(0, true);
    if (posLen < 1 || posLen > MAX_POS || 4 + posLen > body.length) throw new HttpError(400, 'Neplatná zpráva.');
    const pos = body.slice(4, 4 + posLen);
    const track = body.length > 4 + posLen ? body.slice(4 + posLen) : null;
    if (track && track.length > MAX_TRACK) throw new HttpError(413, 'Zpráva je příliš velká.');

    const out = await db(async (tx) => {
        // Zámek řádku výpravy řadí zápisy za sebe, takže číslo verze nikdy nepřeskočí cizí změnu.
        const [trip] = await tx`
            select ver, expires_at, sent_bytes,
                case when win_at > now() - interval '1 minute' then win_hits else 0 end as recent
            from lovec.trips where id = ${tripId} and expires_at > now() for update`;
        if (!trip) throw new HttpError(404, 'Výprava s tímto kódem neběží.');
        if (trip.recent >= MAX_TRIP_SYNCS_PER_MINUTE) throw new HttpError(429, 'Příliš časté dotazy.');
        // Záznam člena přežije i odchod, takže se návratem omezení nevynuluje.
        const [me] = await tx`
            select left_at is null as aktivni, seen_at > now() - ${MIN_INTERVAL}::interval as rychle
            from lovec.trip_members where trip_id = ${tripId} and id = ${memberId}`;
        if (me?.rychle) throw new HttpError(429, 'Příliš časté dotazy.');
        if (!me?.aktivni) {
            const [n] = await tx`
                select count(*)::int as vsichni, (count(*) filter (where left_at is null))::int as aktivni
                from lovec.trip_members where trip_id = ${tripId}`;
            if (n.aktivni >= MAX_MEMBERS) throw new HttpError(409, 'Výprava už má 10 lidí.');
            if (!me && n.vsichni >= MAX_REMEMBERED_MEMBERS) throw new HttpError(409, 'Na výpravě se už vystřídalo příliš mnoho lidí. Založte novou.');
        }
        const [used] = await tx`
            select
                coalesce(max(bytes) filter (where key = ${`ip:${ipHash}`} and period = date_trunc('day', now())), 0) as ip,
                coalesce(max(bytes) filter (where key = 'celkem' and period = date_trunc('month', now())), 0) as celkem
            from lovec.budget where scope = 'vyprava' and key in (${`ip:${ipHash}`}, 'celkem')`;
        const under = (kind: 'tracks' | 'all') => Number(trip.sent_bytes) < TRIP_LIMITS[kind]
            && Number(used.ip) < IP_DAY_LIMITS[kind] && Number(used.celkem) < MONTH_LIMITS[kind];
        if (!under('all')) throw new HttpError(507, 'Sdílení vyčerpalo limit přenosu dat.');
        const withTracks = under('tracks');
        const ver = Number(trip.ver) + 1;
        await tx`
            insert into lovec.trip_members (trip_id, id, pos, pos_ver, track, track_ver)
            values (${tripId}, ${memberId}, ${pos}, ${ver}, ${track}, ${track ? ver : 0})
            on conflict (trip_id, id) do update set
                seen_at = now(),
                left_at = null,
                pos = excluded.pos,
                pos_ver = excluded.pos_ver,
                track = coalesce(excluded.track, trip_members.track),
                track_ver = case when excluded.track is null then trip_members.track_ver else excluded.track_ver end`;
        const others = await tx`
            select id,
                extract(epoch from now() - seen_at)::int as stari,
                case when pos_ver > ${since} then translate(encode(pos, 'base64'), E'\n', '') end as poloha,
                case when track_ver > ${since} and ${withTracks} then translate(encode(track, 'base64'), E'\n', '') end as stopa
            from lovec.trip_members
            where trip_id = ${tripId} and id <> ${memberId} and left_at is null
            order by id`;
        const answer = { verze: ver, konci: trip.expires_at, clenove: others };
        const size = JSON.stringify(answer).length;
        await tx`
            update lovec.trips set
                ver = ${ver},
                sent_bytes = sent_bytes + ${size},
                win_at = case when win_at > now() - interval '1 minute' then win_at else now() end,
                win_hits = ${trip.recent + 1}
            where id = ${tripId}`;
        const mine = await charge(tx, `ip:${ipHash}`, 'day', size);
        if (mine.hits > IP_DAY_LIMITS.hits) throw new HttpError(429, 'Příliš časté dotazy.');
        await charge(tx, 'celkem', 'month', size);
        return answer;
    });
    return json(out);
}

/** Poloha i stopa se smažou hned; zůstane jen prázdný záznam, aby se odchodem nedalo obejít omezení rychlosti. */
async function leave(tripId: string, memberId: string): Promise<Response> {
    await db((tx) => tx`
        update lovec.trip_members set left_at = now(), pos = null, track = null, track_ver = 0
        where trip_id = ${tripId} and id = ${memberId}`);
    return json({ ok: true });
}

/** Denní úklid z Vercel Cronu. Maže jen to, čemu už stejně vypršela platnost, proto nepotřebuje přihlášení. */
async function cleanup(): Promise<Response> {
    await db(async (tx) => {
        await tx`delete from lovec.trips where expires_at <= now()`;
        await tx`delete from lovec.budget where period < now() - interval '40 days'`;
    });
    return json({ ok: true });
}

Deno.serve(async (req: Request) => {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    try {
        const url = new URL(req.url);
        const path = url.pathname.replace(/^.*\/lovec-vyprava/, '').replace(/\/+$/, '');
        if (req.method === 'POST' && path === '/uklid') return await cleanup();

        const token = (req.headers.get('authorization') || '').match(/^Bearer ([0-9a-f]{64})$/)?.[1];
        if (!token) throw new HttpError(401, 'Chybí nebo nesedí kód výpravy.');
        const tripId = await sha256Hex(token);
        if (req.method === 'POST' && path === '/zalozit') return await createTrip(tripId, await hashIp(req));

        const secret = (req.headers.get('x-clen') || '').match(/^[0-9a-f]{64}$/)?.[0];
        if (!secret) throw new HttpError(401, 'Chybí klíč člena.');
        const memberId = (await sha256Hex(secret)).slice(0, 32);
        if (req.method === 'POST' && path === '/poloha') {
            const since = Number(url.searchParams.get('od') || 0);
            if (!Number.isSafeInteger(since) || since < 0) throw new HttpError(400, 'Neplatná zpráva.');
            return await sync(tripId, memberId, await hashIp(req), since, req);
        }
        if (req.method === 'DELETE' && path === '/ja') return await leave(tripId, memberId);
        throw new HttpError(404, 'Neznámý požadavek.');
    } catch (err) {
        if (err instanceof HttpError) return json({ chyba: err.message }, err.status);
        console.error(err);
        return json({ chyba: 'Chyba serveru výpravy.' }, 500);
    }
});

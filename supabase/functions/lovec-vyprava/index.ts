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
/** Bezplatný tarif má 5 GB přenosu měsíčně na všechno. Nad limit výpravy se posílají už jen polohy, bez stop. */
const MAX_TRIP_TRACK_BYTES = 150 * 1024 * 1024;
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

async function createTrip(tripId: string, req: Request): Promise<Response> {
    const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'neznama';
    // Bez tajné soli by se z otisku dala IPv4 adresa snadno uhodnout.
    const ipHash = (await sha256Hex(`lovec-ip:${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}:${ip}`)).slice(0, 32);
    const end = await db(async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtext('lovec.vypravy'))`;
        await tx`delete from lovec.trips where expires_at <= now()`;
        const [mine] = await tx`select expires_at from lovec.trips where id = ${tripId}`;
        if (mine) return mine.expires_at;
        const [row] = await tx`
            select count(*)::int as total,
                (count(*) filter (where ip_hash = ${ipHash} and created_at > now() - interval '1 day'))::int as same_ip
            from lovec.trips`;
        if (row.same_ip >= MAX_NEW_TRIPS_PER_IP_DAY) throw new HttpError(429, 'Dnes už bylo založeno příliš mnoho výprav. Zkuste to zítra.');
        if (row.total >= MAX_TRIPS) throw new HttpError(503, 'Teď běží příliš mnoho výprav. Zkuste to později.');
        const [made] = await tx`insert into lovec.trips (id, ip_hash) values (${tripId}, ${ipHash}) returning expires_at`;
        return made.expires_at;
    });
    return json({ konci: end });
}

/** Tělo: 4 bajty délky polohy (LE) + poloha + stopa. Prázdná stopa znamená, že se od minula nezměnila. */
async function sync(tripId: string, memberId: string, since: number, req: Request): Promise<Response> {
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
            select ver, expires_at, sent_bytes from lovec.trips where id = ${tripId} and expires_at > now() for update`;
        if (!trip) throw new HttpError(404, 'Výprava s tímto kódem neběží.');
        const [me] = await tx`
            select seen_at > now() - ${MIN_INTERVAL}::interval as rychle
            from lovec.trip_members where trip_id = ${tripId} and id = ${memberId}`;
        if (me?.rychle) throw new HttpError(429, 'Příliš časté dotazy.');
        if (!me) {
            const [{ n }] = await tx`select count(*)::int as n from lovec.trip_members where trip_id = ${tripId}`;
            if (n >= MAX_MEMBERS) throw new HttpError(409, 'Výprava už má 10 lidí.');
        }
        const ver = Number(trip.ver) + 1;
        await tx`
            insert into lovec.trip_members (trip_id, id, pos, pos_ver, track, track_ver)
            values (${tripId}, ${memberId}, ${pos}, ${ver}, ${track}, ${track ? ver : 0})
            on conflict (trip_id, id) do update set
                seen_at = now(),
                pos = excluded.pos,
                pos_ver = excluded.pos_ver,
                track = coalesce(excluded.track, trip_members.track),
                track_ver = case when excluded.track is null then trip_members.track_ver else excluded.track_ver end`;
        const withTracks = Number(trip.sent_bytes) < MAX_TRIP_TRACK_BYTES;
        const others = await tx`
            select id,
                extract(epoch from now() - seen_at)::int as stari,
                case when pos_ver > ${since} then translate(encode(pos, 'base64'), E'\n', '') end as poloha,
                case when track_ver > ${since} and ${withTracks} then translate(encode(track, 'base64'), E'\n', '') end as stopa
            from lovec.trip_members
            where trip_id = ${tripId} and id <> ${memberId}
            order by id`;
        const sent = others.reduce((n: number, o: { stopa: string | null }) => n + (o.stopa?.length ?? 0), 0);
        await tx`update lovec.trips set ver = ${ver}, sent_bytes = sent_bytes + ${sent} where id = ${tripId}`;
        return { verze: ver, konci: trip.expires_at, clenove: others };
    });
    return json(out);
}

async function leave(tripId: string, memberId: string): Promise<Response> {
    await db((tx) => tx`delete from lovec.trip_members where trip_id = ${tripId} and id = ${memberId}`);
    return json({ ok: true });
}

/** Denní úklid z Vercel Cronu. Maže jen to, čemu už stejně vypršela platnost, proto nepotřebuje přihlášení. */
async function cleanup(): Promise<Response> {
    await db((tx) => tx`delete from lovec.trips where expires_at <= now()`);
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
        if (req.method === 'POST' && path === '/zalozit') return await createTrip(tripId, req);

        const secret = (req.headers.get('x-clen') || '').match(/^[0-9a-f]{64}$/)?.[0];
        if (!secret) throw new HttpError(401, 'Chybí klíč člena.');
        const memberId = (await sha256Hex(secret)).slice(0, 32);
        if (req.method === 'POST' && path === '/poloha') {
            const since = Number(url.searchParams.get('od') || 0);
            if (!Number.isSafeInteger(since) || since < 0) throw new HttpError(400, 'Neplatná zpráva.');
            return await sync(tripId, memberId, since, req);
        }
        if (req.method === 'DELETE' && path === '/ja') return await leave(tripId, memberId);
        throw new HttpError(404, 'Neznámý požadavek.');
    } catch (err) {
        if (err instanceof HttpError) return json({ chyba: err.message }, err.status);
        console.error(err);
        return json({ chyba: 'Chyba serveru výpravy.' }, 500);
    }
});

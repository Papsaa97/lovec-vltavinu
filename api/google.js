// @ts-check
// Přihlášení přes Google: vymění jednorázový kód za přístup k Disku a později přístup obnovuje.
// Server si nic neukládá. Trvalý token vrací telefonu zapečetěný klíčem, který zná jen server.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { GOOGLE_APPS, GOOGLE_REDIRECT } from '../js/data.js';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const MAX_BODY = 8192;
const ORIGINS = new Set(Object.values(GOOGLE_APPS).map((url) => new URL(url).origin));

class HttpError extends Error {
    /**
     * @param {number} status
     * @param {string} message
     */
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

/**
 * @param {Request} req
 * @returns {Record<string, string>}
 */
function cors(req) {
    const origin = req.headers.get('origin') || '';
    return {
        'Cache-Control': 'no-store',
        Vary: 'Origin',
        ...(ORIGINS.has(origin) ? {
            'Access-Control-Allow-Origin': origin,
            'Access-Control-Allow-Headers': 'content-type',
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Max-Age': '86400'
        } : {})
    };
}

function credentials() {
    return { id: (process.env.GOOGLE_CLIENT_ID || '').trim(), secret: (process.env.GOOGLE_CLIENT_SECRET || '').trim() };
}

/** @param {string} secret */
const sealKey = (secret) => Buffer.from(hkdfSync('sha256', secret, 'lovec-vltavinu/google/v1', 'pecet', 32));

/**
 * @param {string} token
 * @param {string} secret
 * @returns {string}
 */
export function seal(token, secret) {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', sealKey(secret), iv);
    const body = Buffer.concat([c.update(token, 'utf8'), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url');
}

/**
 * @param {unknown} sealed
 * @param {string} secret
 * @returns {string}
 */
export function unseal(sealed, secret) {
    const raw = Buffer.from(String(sealed ?? ''), 'base64url');
    try {
        const d = createDecipheriv('aes-256-gcm', sealKey(secret), raw.subarray(0, 12), { authTagLength: 16 });
        d.setAuthTag(raw.subarray(12, 28));
        return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
    } catch {
        throw new HttpError(401, 'Přihlášení ke Googlu už neplatí. Přihlaste se znovu.');
    }
}

/**
 * @param {Record<string, string>} params
 * @returns {Promise<any>}
 */
async function askGoogle(params) {
    let res;
    try {
        res = await fetch(TOKEN_URL, { method: 'POST', body: new URLSearchParams(params), signal: AbortSignal.timeout(15000) });
    } catch {
        throw new HttpError(502, 'Google teď neodpovídá.');
    }
    const data = await res.json().catch(() => null);
    if (res.ok && data?.access_token) return data;
    if (data?.error === 'invalid_grant') throw new HttpError(401, 'Přihlášení ke Googlu už neplatí. Přihlaste se znovu.');
    console.error('google token', res.status, data?.error);
    throw new HttpError(502, 'Přihlášení přes Google se nepovedlo.');
}

/**
 * E-mail jen pro zobrazení v nastavení. Token přišel přímo od Googlu, takže se podpis neověřuje.
 * @param {unknown} idToken
 * @returns {string}
 */
function emailFrom(idToken) {
    try {
        return String(JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString('utf8')).email || '');
    } catch {
        return '';
    }
}

/**
 * @param {Request} req
 * @returns {Response}
 */
export function OPTIONS(req) {
    return new Response(null, { status: 204, headers: cors(req) });
}

/**
 * Veřejné ID appky u Googlu. Prázdné, dokud přihlášení není nastavené; appka ho pak nenabízí.
 * @param {Request} req
 * @returns {Response}
 */
export function GET(req) {
    const { id, secret } = credentials();
    return Response.json({ klient: id && secret ? id : '' }, { headers: cors(req) });
}

/**
 * @param {Request} req
 * @returns {Promise<Response>}
 */
export async function POST(req) {
    const headers = cors(req);
    try {
        if (!headers['Access-Control-Allow-Origin']) throw new HttpError(403, 'Odsud se přihlásit nejde.');
        const { id, secret } = credentials();
        if (!id || !secret) throw new HttpError(503, 'Přihlášení přes Google ještě není nastavené.');
        if (Number(req.headers.get('content-length') || 0) > MAX_BODY) throw new HttpError(413, 'Zpráva je příliš velká.');
        const text = await req.text();
        if (text.length > MAX_BODY) throw new HttpError(413, 'Zpráva je příliš velká.');
        /** @type {any} */
        let body;
        try {
            body = JSON.parse(text);
        } catch {
            body = null;
        }
        const app = { client_id: id, client_secret: secret };

        if (body?.akce === 'prihlasit' && typeof body.kod === 'string' && /^[\w-]{43,128}$/.test(String(body.overeni))) {
            const t = await askGoogle({
                ...app, grant_type: 'authorization_code', code: body.kod, code_verifier: body.overeni, redirect_uri: GOOGLE_REDIRECT
            });
            if (!String(t.scope).split(' ').includes(DRIVE_SCOPE) || !t.refresh_token) {
                throw new HttpError(403, 'Google nedal přístup k Disku. Přihlaste se znovu a políčko s Diskem nechte zaškrtnuté.');
            }
            return Response.json({
                pristup: t.access_token, plati: t.expires_in, pecet: seal(t.refresh_token, secret), email: emailFrom(t.id_token)
            }, { headers });
        }
        if (body?.akce === 'obnovit') {
            const t = await askGoogle({ ...app, grant_type: 'refresh_token', refresh_token: unseal(body.pecet, secret) });
            return Response.json({ pristup: t.access_token, plati: t.expires_in }, { headers });
        }
        throw new HttpError(400, 'Neznámý požadavek.');
    } catch (err) {
        const known = err instanceof HttpError;
        if (!known) console.error(err);
        return Response.json({ chyba: known ? err.message : 'Chyba přihlášení.' }, { status: known ? err.status : 500, headers });
    }
}

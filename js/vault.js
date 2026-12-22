// @ts-check
// Záložní kód, odvození klíčů a šifrování (HKDF + AES-GCM) pro automatickou zálohu. Bez závislosti na DOM.

/** Crockford Base32 – bez I, L, O, U, aby se kód nedal špatně opsat. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const CODE_LENGTH = 25;
const FORMAT_VERSION = 1;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * @typedef {{ token: string, encKey: CryptoKey, nameKey: CryptoKey }} VaultKeys
 */

/**
 * Nový náhodný kód; výchozí délka je pro zálohu (25 znaků, 125 bitů).
 * @param {number} [length]
 * @returns {string}
 */
export function generateBackupCode(length = CODE_LENGTH) {
    const bytes = crypto.getRandomValues(new Uint8Array(length));
    return Array.from(bytes, (b) => ALPHABET[b & 31]).join('');
}

/**
 * Sjednotí ručně opsaný kód: malá písmena, mezery, pomlčky a záměny O/0, I/L/1.
 * @param {unknown} raw
 * @param {number} [length]
 * @returns {string | null} null, pokud kód nemá správnou délku nebo znaky
 */
export function normalizeBackupCode(raw, length = CODE_LENGTH) {
    const clean = String(raw ?? '')
        .toUpperCase()
        .replace(/[\s\-–—.]/g, '')
        .replace(/O/g, '0')
        .replace(/[IL]/g, '1');
    if (clean.length !== length) return null;
    for (const ch of clean) if (!ALPHABET.includes(ch)) return null;
    return clean;
}

/**
 * @param {string} code
 * @returns {string}
 */
export function formatBackupCode(code) {
    return (code.match(/.{1,5}/g) || []).join('-');
}

/**
 * @param {ArrayBuffer | Uint8Array} buf
 * @returns {string}
 */
function hex(buf) {
    return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * @param {string} text
 * @returns {Promise<string>}
 */
export async function sha256Hex(text) {
    return hex(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
}

/**
 * Z kódu odvodí přístupový token (jde na server) a šifrovací klíče (nikdy neopustí telefon).
 * @param {string} code
 * @returns {Promise<VaultKeys>}
 */
export async function deriveVaultKeys(code) {
    const base = await crypto.subtle.importKey('raw', encoder.encode(code), 'HKDF', false, ['deriveBits', 'deriveKey']);
    /** @param {string} info */
    const params = (info) => ({
        name: 'HKDF',
        hash: 'SHA-256',
        salt: encoder.encode('lovec-vltavinu/zaloha/v1'),
        info: encoder.encode(info)
    });
    const [token, encKey, nameKey] = await Promise.all([
        crypto.subtle.deriveBits(params('token'), base, 256),
        crypto.subtle.deriveKey(params('sifra'), base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
        crypto.subtle.deriveKey(params('nazvy'), base, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign'])
    ]);
    return { token: hex(token), encKey, nameKey };
}

/** Kód společné výpravy je krátký, aby se dal nadiktovat; výpočet klíče proto schválně trvá. */
export const TRIP_CODE_LENGTH = 12;
const TRIP_KDF_ROUNDS = 200000;

/**
 * @param {string} code
 * @returns {Promise<{ token: string, encKey: CryptoKey }>}
 */
export async function deriveTripKeys(code) {
    const base = await crypto.subtle.importKey('raw', encoder.encode(code), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
        { name: 'PBKDF2', hash: 'SHA-256', salt: encoder.encode('lovec-vltavinu/vyprava/v1'), iterations: TRIP_KDF_ROUNDS },
        base,
        512
    );
    return {
        token: hex(bits.slice(0, 32)),
        encKey: await crypto.subtle.importKey('raw', bits.slice(32), 'AES-GCM', false, ['encrypt', 'decrypt'])
    };
}

/** @returns {string} 64 hexadecimálních znaků */
export function randomSecret() {
    return hex(crypto.getRandomValues(new Uint8Array(32)));
}

/**
 * Stálé neprůhledné jméno fotky na serveru (stejná fotka = stejné jméno, takže se nenahrává znovu).
 * @param {VaultKeys} keys
 * @param {string} photoKey
 * @param {number} size
 * @returns {Promise<string>}
 */
export async function photoVaultName(keys, photoKey, size) {
    const sig = await crypto.subtle.sign('HMAC', keys.nameKey, encoder.encode(`${photoKey}:${size}`));
    return hex(sig).slice(0, 32);
}

/**
 * @param {Pick<VaultKeys, 'encKey'>} keys
 * @param {Uint8Array} plain
 * @param {string} context popis obsahu; při dešifrování musí souhlasit
 * @returns {Promise<Uint8Array>}
 */
export async function encryptBytes(keys, plain, context) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: encoder.encode(context) },
        keys.encKey,
        new Uint8Array(plain)
    ));
    const out = new Uint8Array(13 + ct.length);
    out[0] = FORMAT_VERSION;
    out.set(iv, 1);
    out.set(ct, 13);
    return out;
}

/**
 * @param {Pick<VaultKeys, 'encKey'>} keys
 * @param {Uint8Array} data
 * @param {string} context
 * @returns {Promise<Uint8Array>}
 */
export async function decryptBytes(keys, data, context) {
    if (data.length < 30 || data[0] !== FORMAT_VERSION) throw new Error('Neznámý formát zálohy.');
    try {
        return new Uint8Array(await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: new Uint8Array(data.subarray(1, 13)), additionalData: encoder.encode(context) },
            keys.encKey,
            new Uint8Array(data.subarray(13))
        ));
    } catch {
        throw new Error('Zálohu se nepodařilo rozšifrovat (jiný kód nebo poškozená data).');
    }
}

/**
 * JSON → (gzip) → bajty. První bajt říká, zda jsou data komprimovaná.
 * @param {unknown} obj
 * @returns {Promise<Uint8Array>}
 */
export async function packJson(obj) {
    const raw = encoder.encode(JSON.stringify(obj));
    let body = raw;
    let flag = 0;
    if (typeof CompressionStream !== 'undefined') {
        const stream = new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip'));
        body = new Uint8Array(await new Response(stream).arrayBuffer());
        flag = 1;
    }
    const out = new Uint8Array(body.length + 1);
    out[0] = flag;
    out.set(body, 1);
    return out;
}

/**
 * @param {Uint8Array} bytes
 * @param {number} [maxBytes] strop pro rozbalená data; cizí malá zpráva by se jinak mohla rozbalit do gigabajtů
 * @returns {Promise<any>}
 */
export async function unpackJson(bytes, maxBytes = Infinity) {
    let body = new Uint8Array(bytes.subarray(1));
    if (bytes[0] === 1) {
        const reader = new Blob([body]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
        /** @type {Uint8Array[]} */
        const chunks = [];
        let size = 0;
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.length;
            if (size > maxBytes) {
                await reader.cancel();
                throw new Error('Zpráva je příliš velká.');
            }
            chunks.push(value);
        }
        body = new Uint8Array(size);
        let at = 0;
        for (const c of chunks) {
            body.set(c, at);
            at += c.length;
        }
    }
    return JSON.parse(decoder.decode(body));
}

/**
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function bytesToBase64(bytes) {
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin);
}

/**
 * @param {string} b64
 * @returns {Uint8Array}
 */
export function base64ToBytes(b64) {
    return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

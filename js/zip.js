// @ts-check
// Čistě klientský PKZIP archivář a extraktor (.zip záloha: data.json, photos/*.jpg STORE, tracks/*.gpx)

const CRC32_TABLE = (() => {
    const tbl = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        }
        tbl[i] = c >>> 0;
    }
    return tbl;
})();

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder('utf-8', { fatal: true });

/**
 * @param {Uint8Array} bytes
 * @returns {number}
 */
export function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
        c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}

/**
 * @param {Date} [date]
 * @returns {{ time: number, date: number }}
 */
function toDosDateTime(date = new Date()) {
    const year = Math.max(1980, date.getFullYear());
    const dosTime =
        ((date.getHours() & 0x1f) << 11) |
        ((date.getMinutes() & 0x3f) << 5) |
        ((Math.floor(date.getSeconds() / 2)) & 0x1f);
    const dosDate =
        (((year - 1980) & 0x7f) << 9) |
        (((date.getMonth() + 1) & 0x0f) << 5) |
        (date.getDate() & 0x1f);
    return { time: dosTime & 0xffff, date: dosDate & 0xffff };
}

/**
 * @param {Uint8Array} plainBytes
 * @returns {Promise<{ method: number, data: Uint8Array }>}
 */
async function deflateRawIfSupported(plainBytes) {
    if (typeof CompressionStream === 'undefined') {
        return { method: 0, data: plainBytes };
    }
    try {
        const cs = new CompressionStream('deflate-raw');
        const copy = new Uint8Array(plainBytes);
        const compressed = await new Response(new Blob([copy]).stream().pipeThrough(cs)).arrayBuffer();
        const out = new Uint8Array(compressed);
        return { method: 8, data: out };
    } catch {
        return { method: 0, data: plainBytes };
    }
}

/**
 * @param {Uint8Array} compressedBytes
 * @returns {Promise<Uint8Array>}
 */
async function inflateRaw(compressedBytes) {
    if (typeof DecompressionStream === 'undefined') {
        throw new Error('Prohlížeč nepodporuje dekompresi deflate-raw.');
    }
    const ds = new DecompressionStream('deflate-raw');
    const copy = new Uint8Array(compressedBytes);
    const outBuf = await new Response(new Blob([copy]).stream().pipeThrough(ds)).arrayBuffer();
    return new Uint8Array(outBuf);
}

/**
 * Převede obrázek na JPEG bajty začínající hlavičkou 0xFF 0xD8 0xFF.
 * @param {Blob} blob
 * @returns {Promise<Uint8Array>}
 */
export async function ensureJpegBytes(blob) {
    const raw = new Uint8Array(await blob.arrayBuffer());
    if (raw.length >= 3 && raw[0] === 0xff && raw[1] === 0xd8 && raw[2] === 0xff) {
        return raw;
    }
    if (typeof document === 'undefined') {
        throw new Error('Obrázek nemá hlavičku JPEG.');
    }

    const url = URL.createObjectURL(blob);
    try {
        const img = await new Promise((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = () => reject(new Error('Obrázek se nepodařilo převést na JPEG.'));
            el.src = url;
        });
        const w = Math.max(1, img.naturalWidth || 1);
        const h = Math.max(1, img.naturalHeight || 1);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Chybí Canvas 2D kontext.');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        /** @type {Blob | null} */
        const jpegBlob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.92));
        if (!jpegBlob) throw new Error('Převod fotky na JPEG selhal.');
        return new Uint8Array(await jpegBlob.arrayBuffer());
    } finally {
        URL.revokeObjectURL(url);
    }
}

/**
 * @param {Uint8Array[]} chunks
 * @returns {Uint8Array}
 */
function concatChunks(chunks) {
    const total = chunks.reduce((sum, c) => sum + c.length, 0);
    const out = new Uint8Array(total);
    let pos = 0;
    for (const c of chunks) {
        out.set(c, pos);
        pos += c.length;
    }
    return out;
}

/**
 * Sestaví kompletní ZIP archiv (`data.json` + `photos/*.jpg` + `tracks/*.gpx`).
 * Fotky ukládá metodou STORE (0) s hlavičkou JPEG, texty metodou deflate-raw (8).
 *
 * @param {{
 *   dataObj: unknown,
 *   photos?: Record<string, Blob | Uint8Array>,
 *   tracksGpx?: Record<string, string>
 * }} opts
 * @returns {Promise<Uint8Array>}
 */
export async function createBackupZip({ dataObj, photos = {}, tracksGpx = {} }) {
    /** @type {Array<{ name: string, plain: Uint8Array, compressed: Uint8Array, method: number, crc: number }>} */
    const entries = [];

    const jsonBytes = TEXT_ENCODER.encode(JSON.stringify(dataObj, null, 2));
    const jsonPacked = await deflateRawIfSupported(jsonBytes);
    entries.push({
        name: 'data.json',
        plain: jsonBytes,
        compressed: jsonPacked.data,
        method: jsonPacked.method,
        crc: crc32(jsonBytes)
    });

    for (const [photoKey, val] of Object.entries(photos)) {
        const cleanId = String(photoKey).replace(/^photos\//, '').replace(/\.(jpe?g|png|webp)$/i, '');
        if (!cleanId) continue;
        let bytes;
        if (val instanceof Uint8Array) {
            bytes = val;
        } else {
            bytes = await ensureJpegBytes(val);
        }
        entries.push({
            name: `photos/${cleanId}.jpg`,
            plain: bytes,
            compressed: bytes,
            method: 0,
            crc: crc32(bytes)
        });
    }

    for (const [trackKey, xml] of Object.entries(tracksGpx)) {
        const cleanTrack = String(trackKey).replace(/^tracks\//, '');
        const relName = cleanTrack.endsWith('.gpx') ? `tracks/${cleanTrack}` : `tracks/${cleanTrack}.gpx`;
        const raw = TEXT_ENCODER.encode(String(xml || ''));
        const packed = await deflateRawIfSupported(raw);
        entries.push({
            name: relName,
            plain: raw,
            compressed: packed.data,
            method: packed.method,
            crc: crc32(raw)
        });
    }

    const dos = toDosDateTime(new Date());
    /** @type {Uint8Array[]} */
    const localChunks = [];
    /** @type {Uint8Array[]} */
    const cdChunks = [];
    let offset = 0;

    for (const item of entries) {
        const nameBytes = TEXT_ENCODER.encode(item.name);
        const lfh = new Uint8Array(30 + nameBytes.length);
        const lv = new DataView(lfh.buffer);
        lv.setUint32(0, 0x04034b50, true);
        lv.setUint16(4, 20, true);
        lv.setUint16(6, 0x0800, true); // UTF-8
        lv.setUint16(8, item.method, true);
        lv.setUint16(10, dos.time, true);
        lv.setUint16(12, dos.date, true);
        lv.setUint32(14, item.crc, true);
        lv.setUint32(18, item.compressed.length, true);
        lv.setUint32(22, item.plain.length, true);
        lv.setUint16(26, nameBytes.length, true);
        lv.setUint16(28, 0, true);
        lfh.set(nameBytes, 30);

        localChunks.push(lfh, item.compressed);

        const cd = new Uint8Array(46 + nameBytes.length);
        const cv = new DataView(cd.buffer);
        cv.setUint32(0, 0x02014b50, true);
        cv.setUint16(4, 20, true);
        cv.setUint16(6, 20, true);
        cv.setUint16(8, 0x0800, true);
        cv.setUint16(10, item.method, true);
        cv.setUint16(12, dos.time, true);
        cv.setUint16(14, dos.date, true);
        cv.setUint32(16, item.crc, true);
        cv.setUint32(20, item.compressed.length, true);
        cv.setUint32(24, item.plain.length, true);
        cv.setUint16(28, nameBytes.length, true);
        cv.setUint16(30, 0, true);
        cv.setUint16(32, 0, true);
        cv.setUint16(34, 0, true);
        cv.setUint16(36, 0, true);
        cv.setUint32(38, 0, true);
        cv.setUint32(42, offset, true);
        cd.set(nameBytes, 46);
        cdChunks.push(cd);

        offset += lfh.length + item.compressed.length;
    }

    const cdSize = cdChunks.reduce((sum, c) => sum + c.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    return concatChunks([...localChunks, ...cdChunks, eocd]);
}

/**
 * Přísně ověří a rozbalí ZIP zálohu (`data.json` + `photos/*` + `tracks/*.gpx`).
 * Vyhodí srozumitelnou českou chybu při poškození, nesouladu CRC-32 nebo absenci `data.json`.
 *
 * @param {ArrayBuffer | Uint8Array | Blob} input
 * @returns {Promise<{
 *   dataJsonText: string,
 *   photoBlobs: Record<string, Blob>,
 *   trackGpxTexts: Record<string, string>
 * }>}
 */
export async function extractBackupZip(input) {
    /** @type {Uint8Array} */
    let bytes;
    if (input instanceof Uint8Array) {
        bytes = input;
    } else if (input instanceof ArrayBuffer) {
        bytes = new Uint8Array(input);
    } else if (input && typeof input.arrayBuffer === 'function') {
        bytes = new Uint8Array(await input.arrayBuffer());
    } else {
        throw new Error('Neplatný vstup ZIP archivu.');
    }

    if (bytes.length < 22) {
        throw new Error('Soubor ZIP je poškozený nebo neúplný.');
    }

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocdPos = -1;
    const minSearch = Math.max(0, bytes.length - 65557);
    for (let i = bytes.length - 22; i >= minSearch; i--) {
        if (view.getUint32(i, true) === 0x06054b50) {
            const commentLen = view.getUint16(i + 20, true);
            if (i + 22 + commentLen === bytes.length) {
                eocdPos = i;
                break;
            }
        }
    }
    if (eocdPos < 0) {
        throw new Error('Neplatný ZIP archiv: chybí centrální adresář.');
    }

    const totalEntries = view.getUint16(eocdPos + 10, true);
    const cdSize = view.getUint32(eocdPos + 12, true);
    const cdOffset = view.getUint32(eocdPos + 16, true);
    if (cdOffset + cdSize > eocdPos) {
        throw new Error('ZIP archiv je zkrácený nebo poškozený.');
    }

    /** @type {string | null} */
    let dataJsonText = null;
    /** @type {Record<string, Blob>} */
    const photoBlobs = {};
    /** @type {Record<string, string>} */
    const trackGpxTexts = {};

    let cursor = cdOffset;
    for (let idx = 0; idx < totalEntries; idx++) {
        if (cursor + 46 > cdOffset + cdSize || view.getUint32(cursor, true) !== 0x02014b50) {
            throw new Error('Poškozený záznam v centrálním adresáři ZIP.');
        }
        const method = view.getUint16(cursor + 10, true);
        const expectedCrc = view.getUint32(cursor + 16, true);
        const compSize = view.getUint32(cursor + 20, true);
        const uncompSize = view.getUint32(cursor + 24, true);
        const nameLen = view.getUint16(cursor + 28, true);
        const extraLen = view.getUint16(cursor + 30, true);
        const commentLen = view.getUint16(cursor + 32, true);
        const localOffset = view.getUint32(cursor + 42, true);

        if (cursor + 46 + nameLen + extraLen + commentLen > cdOffset + cdSize) {
            throw new Error('Poškozená hlavička názvu souboru v ZIP.');
        }
        const name = new TextDecoder('utf-8').decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
        cursor += 46 + nameLen + extraLen + commentLen;

        if (localOffset + 30 > cdOffset || view.getUint32(localOffset, true) !== 0x04034b50) {
            throw new Error(`Neplatná lokální hlavička souboru ${name} v ZIP.`);
        }
        const lfhNameLen = view.getUint16(localOffset + 26, true);
        const lfhExtraLen = view.getUint16(localOffset + 28, true);
        const dataStart = localOffset + 30 + lfhNameLen + lfhExtraLen;
        const dataEnd = dataStart + compSize;
        if (dataEnd > cdOffset || dataStart > bytes.length) {
            throw new Error(`Soubor ${name} v ZIP je neúplný.`);
        }

        const compSlice = bytes.subarray(dataStart, dataEnd);
        /** @type {Uint8Array} */
        let plain;
        if (method === 0) {
            plain = compSlice;
        } else if (method === 8) {
            try {
                plain = await inflateRaw(compSlice);
            } catch {
                throw new Error(`Chyba při rozbalování komprimovaného souboru ${name} v ZIP.`);
            }
        } else {
            throw new Error(`Nepodporovaná metoda komprese ZIP (${method}).`);
        }

        if (plain.length !== uncompSize || crc32(plain) !== expectedCrc) {
            throw new Error(`Kontrolní součet CRC-32 souboru ${name} v ZIP nesouhlasí.`);
        }

        if (name === 'data.json') {
            dataJsonText = TEXT_DECODER.decode(plain);
        } else if (name.startsWith('photos/') && !name.endsWith('/')) {
            const base = name.slice('photos/'.length).replace(/\.(jpe?g|png|webp)$/i, '');
            if (base && !base.includes('..') && !base.includes('/')) {
                const mime = name.toLowerCase().endsWith('.png')
                    ? 'image/png'
                    : name.toLowerCase().endsWith('.webp')
                        ? 'image/webp'
                        : 'image/jpeg';
                photoBlobs[base] = new Blob([new Uint8Array(plain)], { type: mime });
            }
        } else if (name.startsWith('tracks/') && name.toLowerCase().endsWith('.gpx')) {
            const base = name.slice('tracks/'.length);
            if (base && !base.includes('..')) {
                trackGpxTexts[base] = TEXT_DECODER.decode(plain);
            }
        }
    }

    if (dataJsonText === null) {
        throw new Error('V ZIP archivu chybí povinný soubor data.json.');
    }

    return { dataJsonText, photoBlobs, trackGpxTexts };
}

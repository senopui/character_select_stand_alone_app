// Parse only the metadata containers. Never interpret a workflow, read an
// embedded path or pass a binary chunk through IPC as a text field.
import { crc32, inflateSync } from 'node:zlib';
import { isUtf8 } from 'node:buffer';
import { parseImageJson } from '../imageInfoJson.js';

const FIELD = 4 * 1024 * 1024;
const TOTAL = 8 * 1024 * 1024;
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const EXIF = Buffer.from('Exif\0\0');
const XMP = Buffer.from('http://ns.adobe.com/xap/1.0/\0');
const starts = (b, prefix) => b.subarray(0, prefix.length).equals(prefix);

// Some PNG writers emit UTF-8 in Latin-1 fields. Keep valid UTF-8 intact,
// falling back to the bytes' Latin-1 meaning only when UTF-8 is invalid.
function plain(b) {
    return isUtf8(b) ? b.toString('utf8') : b.toString('latin1');
}

function utf16(b, fallbackLE) {
    let little = fallbackLE;
    if (b.length >= 2 && [0xfeff, 0xfffe].includes(b.readUInt16BE(0))) {
        little = b.readUInt16BE(0) === 0xfffe;
        b = b.subarray(2);
    } else {
        // piexif writes big-endian UserComment even in little-endian TIFF.
        // ASCII field names in infotext provide a reliable byte-order hint.
        let balance = 0;
        for (let i = 0; i < b.length - 1; i += 2) {
            if (b[i] === 0 && b[i + 1] >= 9 && b[i + 1] < 127) balance++;
            if (b[i + 1] === 0 && b[i] >= 9 && b[i] < 127) balance--;
        }
        if (balance) little = balance < 0;
        else if (!b.includes(0) && isUtf8(b)) return b.toString('utf8');
    }
    return new TextDecoder(little ? 'utf-16le' : 'utf-16be', { fatal: true }).decode(b);
}

function exifText(b, tag, little) {
    if (tag === 0x9c9c) return utf16(b, true);
    if (tag === 0x9286 && b.length >= 8) {
        const marker = b.toString('latin1', 0, 8);
        if (marker === 'UNICODE\0') return utf16(b.subarray(8), little);
        if (marker === 'ASCII\0\0\0' || marker === '\0'.repeat(8)) return plain(b.subarray(8));
        if (marker === 'JIS\0\0\0\0\0') return new TextDecoder('shift_jis', { fatal: true }).decode(b.subarray(8));
    }
    return plain(b);
}

const tags = new Map([
    [0x010e, 'ImageDescription'], [0x010f, 'Make'], [0x0110, 'Model'],
    [0x0131, 'Software'], [0x9286, 'UserComment'], [0x9c9c, 'XPComment'], [0x02bc, 'XMP'],
]);

// A JPEG APP1 field normally starts with Exif\0\0. A WebP EXIF or PNG
// eXIf field can start at the TIFF header. All offsets are TIFF-relative.
function readExif(bytes, out) {
    const tiff = starts(bytes, EXIF) ? bytes.subarray(6) : bytes;
    const order = tiff.toString('latin1', 0, 2);
    const little = order === 'II';
    const u16 = i => little ? tiff.readUInt16LE(i) : tiff.readUInt16BE(i);
    const u32 = i => little ? tiff.readUInt32LE(i) : tiff.readUInt32BE(i);
    if (tiff.length < 8 || (!little && order !== 'MM') || u16(2) !== 42) return out.warn('exif');
    const queue = [u32(4)];
    const seen = new Set();
    while (queue.length) {
        const offset = queue.shift();
        if (offset < 8 || offset + 2 > tiff.length || seen.has(offset) || seen.size >= 4) {
            out.warn('exif');
            continue;
        }
        seen.add(offset);
        const count = u16(offset);
        if (count > 2048 || offset + 2 + count * 12 > tiff.length) {
            out.warn('exif');
            continue;
        }
        for (let j = 0; j < count; j++) {
            const pos = offset + 2 + j * 12;
            const tag = u16(pos), type = u16(pos + 2), size = u32(pos + 4);
            if (tag === 0x8769 && type === 4 && size === 1) {
                if (queue.length < 4) queue.push(u32(pos + 8));
                else out.warn('exif');
                continue;
            }
            if (!tags.has(tag) || ![1, 2, 7].includes(type) || !size) continue;
            const at = size <= 4 ? pos + 8 : u32(pos + 8);
            if (at < 8 || at + size > tiff.length) {
                out.warn('exif');
                continue;
            }
            if (!out.allow(size)) continue;
            try {
                const text = exifText(tiff.subarray(at, at + size), tag, little);
                let end = text.length;
                while (end && text[end - 1] === '\0') end--;
                out.add('EXIF', tags.get(tag), text.slice(0, end));
            } catch {
                out.warn('encoding');
            }
        }
    }
}

function pngText(chunk, type, out) {
    const nul = chunk.indexOf(0);
    if (nul < 1 || nul > 79) return out.warn('png');
    const key = chunk.toString('latin1', 0, nul);
    let pos = nul + 1;
    let compressed = type === 'zTXt';
    if (type === 'iTXt') {
        const flag = chunk[pos++];
        if (flag !== 0 && flag !== 1) return out.warn('png');
        compressed = flag === 1;
        if (chunk[pos++] !== 0) return out.warn('png');
        for (let field = 0; field < 2; field++) {
            pos = chunk.indexOf(0, pos) + 1;
            if (!pos) return out.warn('png');
        }
    } else if (compressed && chunk[pos++] !== 0) return out.warn('png');
    let b = chunk.subarray(pos);
    if (compressed) {
        if (!out.remaining()) return out.warn('limit');
        try {
            b = inflateSync(b, { maxOutputLength: out.remaining() });
        } catch (error) {
            return out.warn(error.code === 'ERR_BUFFER_TOO_LARGE' ? 'limit' : 'compression');
        }
    }
    if (out.allow(b.length)) out.add(type, key, plain(b));
}

function readPng(b, out) {
    if (!starts(b, PNG)) return out.warn('png');
    let pos = 8;
    for (let n = 0; n < 65536 && pos + 12 <= b.length; n++) {
        const size = b.readUInt32BE(pos);
        const type = b.toString('latin1', pos + 4, pos + 8);
        const end = pos + 8 + size;
        if (end + 4 > b.length) return out.warn('png');
        if (type === 'IEND') return;
        if (['tEXt', 'zTXt', 'iTXt', 'eXIf'].includes(type) && out.chunk(size)) {
            if (crc32(b.subarray(pos + 4, end)) !== b.readUInt32BE(end)) out.warn('crc');
            else if (type === 'eXIf') readExif(b.subarray(pos + 8, end), out);
            else pngText(b.subarray(pos + 8, end), type, out);
        }
        pos = end + 4;
    }
    out.warn('png');
}

function readJpeg(b, out) {
    if (b.length < 2 || b.readUInt16BE(0) !== 0xffd8) return out.warn('jpeg');
    let pos = 2;
    for (let n = 0; n < 65536 && pos < b.length; n++) {
        if (b[pos++] !== 0xff) return out.warn('jpeg');
        while (b[pos] === 0xff) pos++;
        const marker = b[pos++];
        if (marker === 0xda || marker === 0xd9) return; // Start of scan or end of image
        if (marker === 1 || (marker >= 0xd0 && marker <= 0xd8)) continue;
        if (pos + 2 > b.length) return out.warn('jpeg');
        const length = b.readUInt16BE(pos);
        if (length < 2 || pos + length > b.length) return out.warn('jpeg');
        const v = b.subarray(pos + 2, pos + length);
        if (marker === 0xe1 && out.chunk(v.length)) {
            if (starts(v, EXIF)) readExif(v, out);
            else if (starts(v, XMP) && out.allow(v.length)) out.add('APP1', 'XMP', plain(v.subarray(XMP.length)));
        } else if (marker === 0xfe && out.chunk(v.length) && out.allow(v.length)) {
            const bom = v.length >= 2 && [0xfeff, 0xfffe].includes(v.readUInt16BE(0));
            try {
                out.add('COM', 'Comment', bom ? utf16(v, false) : plain(v));
            } catch {
                out.warn('encoding');
            }
        }
        pos += length;
    }
    out.warn('jpeg');
}

function readWebp(b, out) {
    if (b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP') return out.warn('webp');
    const end = b.readUInt32LE(4) + 8;
    if (end > b.length || end < 12) return out.warn('webp');
    let pos = 12;
    for (let n = 0; n < 65536 && pos + 8 <= end; n++) {
        const type = b.toString('latin1', pos, pos + 4);
        const size = b.readUInt32LE(pos + 4);
        const next = pos + 8 + size + (size % 2);
        if (next > end) return out.warn('webp');
        if ((type === 'EXIF' || type === 'XMP ') && out.chunk(size)) {
            const v = b.subarray(pos + 8, pos + 8 + size);
            if (type === 'EXIF') readExif(v, out);
            else if (out.allow(size)) out.add('RIFF', 'XMP', plain(v));
        }
        pos = next;
    }
    if (pos !== end) out.warn('webp');
}

const readers = { png: readPng, jpeg: readJpeg, webp: readWebp };

// Existing gallery/Compare clients read node IDs and workflow fields at
// the top level. These aliases are best-effort. The original records are
// authoritative when two chunks share a key or a graph is non-standard.
function addLegacyFields(result, records) {
    const reserved = new Set(['__proto__', 'prototype', 'constructor', 'parameters', 'data',
        'format', 'records', 'warnings', 'note']);
    const put = (k, v) => {
        if (!reserved.has(k) && !Object.hasOwn(result, k)) {
            Object.defineProperty(result, k, { value: v, enumerable: true });
        }
    };
    for (const { source, key, text } of records) {
        if (!['tEXt', 'zTXt', 'iTXt'].includes(source)) continue;
        if (!/^(?:prompt|workflow)$/i.test(key) || !text.trimStart().startsWith('{')) {
            put(key, text);
            continue;
        }
        try {
            let count = 0;
            const map = parseImageJson(text, undefined, (k, v) => {
                if (++count > 50000) throw RangeError();
                if (k === '__proto__' || k === 'constructor' || k === 'prototype') return undefined;
                return v;
            });
            for (const [k, v] of Object.entries(map)) put(k, v);
        } catch {
            put(key, text);
        }
    }
}

export function readGenerationMetadata(buffer, format) {
    const records = [], warnings = new Set();
    const warn = code => { warnings.add(code); };
    let budget = TOTAL, chunks = 0, input = TOTAL;
    const remaining = () => Math.min(FIELD, budget);
    const chunk = size => {
        if (++chunks > 512 || size > input || size > FIELD + 1024) {
            warn('limit');
            return false;
        }
        input -= size;
        return true;
    };
    const allow = size => {
        if (size > remaining() || records.length >= 256) {
            warn('limit');
            return false;
        }
        budget -= size;
        return true;
    };
    const add = (source, key, text) => records.push({ source, key, text });
    readers[format](buffer, { add, allow, chunk, warn, remaining });

    // Preserve original records, including repeated keys and graph JSON with
    // 64-bit seeds. Never merge untrusted objects into the result or let an
    // unrelated EXIF description override an explicit settings block.
    const result = { format, records, warnings: [...warnings] };
    const primary = records.findLast(r => r.key.toLowerCase() === 'parameters' && r.text);
    const comment = records.find(r => ['UserComment', 'Comment', 'ImageDescription', 'XPComment'].includes(r.key)
        && /(?:^|\n)[ \t]*Steps:[ \t]*\d+/im.test(r.text));
    const recipe = primary || comment;
    if (recipe) result[format === 'png' ? 'parameters' : 'data'] = recipe.text;
    addLegacyFields(result, records);
    if (!records.length) result.note = 'No AI generation metadata found';
    return result;
}

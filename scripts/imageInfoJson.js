// Read-only decoding for PNG node aliases and the Image Info inspector.
// JSON.parse has no parse_constant hook. Quote only complete numeric values
// outside JSON strings, then let the strict parser validate the document.
// The original bytes decoded to text remain in metadata.records.
const numeric = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

export function parseImageJson(text, warn = () => {}, reviver) {
    let depth = 0, quoted = false, pos = 0, entries = 0;
    const pieces = [];
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quoted) {
            if (c === '\\') i++;
            else if (c === '"') quoted = false;
        } else if (c === '"') quoted = true;
        else if (c === '{' || c === '[') {
            if (++depth > 96) throw RangeError();
        } else if (c === '}' || c === ']') depth--;
        else if (c === ',') {
            if (++entries > 125000) throw RangeError();
        } else if (c === 'N' || c === 'I' || c === '-' || (c >= '0' && c <= '9')) {
            const start = i;
            let token, marker = false;
            if (text.startsWith('NaN', i) || text.startsWith('Infinity', i) || text.startsWith('-Infinity', i)) {
                token = c === 'N' ? 'NaN' : c === '-' ? '-Infinity' : 'Infinity';
                marker = true;
            } else {
                numeric.lastIndex = i;
                token = numeric.exec(text)?.[0];
                if (!token) throw SyntaxError();
                marker = !Number.isFinite(Number(token));
            }
            i += token.length - 1;
            // Keep valid graph seeds in decimal, including 64-bit unsigned IDs.
            if (!marker && !(token.length >= 16 && /^-?\d+$/.test(token) && !Number.isSafeInteger(Number(token)))) continue;
            let before = start - 1, after = i + 1;
            while (before >= 0 && /\s/.test(text[before])) before--;
            while (after < text.length && /\s/.test(text[after])) after++;
            if ((before >= 0 && !'[:,'.includes(text[before])) ||
                (after < text.length && !'],}'.includes(text[after]))) throw SyntaxError();
            if (marker) warn('sentinel');
            pieces.push(text.slice(pos, start), '"', token, '"');
            pos = i + 1;
        }
    }
    return JSON.parse(pos ? pieces.join('') + text.slice(pos) : text, reviver);
}

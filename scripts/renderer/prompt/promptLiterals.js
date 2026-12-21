// Commas, braces, parentheses and colons inside these spans are data.
const LITERAL = /<lora:[^<>\r\n]+>|"(?:[^"\\]|\\.)*"|“[^”]*”/gi;

export function isScoreToken(value) {
    return /^score_\d+(?:_up)?$/i.test(value);
}

export function isLiteral(value) {
    return isScoreToken(value) || /<lora:|["“”]/i.test(value);
}

// Preserve UTF-16 offsets for the editor while scanning for tag separators.
export function syntaxMask(value) {
    return value.replace(LITERAL, part => 'x'.repeat(part.length));
}

// A complete JSON object/array is a prompt, not SAA random-choice syntax.
export function isJsonPrompt(value) {
    const text = value.trim();
    if (!/^(?:\{\s*"|\[\s*[{"\[])/.test(text)) return false;
    try {
        JSON.parse(text);
        return true;
    } catch {
        return false;
    }
}

// Leave literal spans alone while expanding wildcards, choices and exclusions.
// Pick a marker not present in the input, including text pasted back from a preview.
export function protectLiterals(value) {
    let marker = '\uE130';
    while (value.includes(marker)) marker += '\uE131';
    // Numeric exclusions such as "0" must not match a placeholder index.
    const values = new Map();
    const text = value.replace(LITERAL, part => {
        const key = String(values.size).replace(/\d/g, n => String.fromCharCode(0xE100 + Number(n)));
        values.set(key, part);
        return marker + key + marker;
    });
    const pattern = new RegExp(marker + '([\uE100-\uE109]+)' + marker, 'g');
    return { text, restore: result => result.replace(pattern, (match, i) => values.get(i) ?? match) };
}

// Vendored from the SpringEdge WhatsApp library 0.1.0 (whatsapp/ts). Do not edit here: run scripts/vendor-whatsapp.mjs.
import { ValidationError } from './errors.js';
/** Length in characters (code points), the same way in every language of this library. */
export function charLength(s) {
    return Array.from(s).length;
}
export function isPlainObject(v) {
    return typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array);
}
/** Empty or only ASCII whitespace (same rule in every language of this library). */
export function isBlank(s) {
    return /^[ \t\n\r\f\v]*$/.test(s);
}
export function toInt(v) {
    if (typeof v === 'number' && Number.isFinite(v))
        return Math.trunc(v);
    if (typeof v === 'string' && /^-?\d+$/.test(v.trim()))
        return parseInt(v.trim(), 10);
    return null;
}
export function str(v) {
    if (typeof v === 'string')
        return v;
    if (typeof v === 'number' && Number.isFinite(v))
        return String(v);
    return null;
}
/** Template values: text with line breaks and tabs turned into spaces, repeated spaces collapsed, trimmed. */
export function cleanParam(v) {
    if (typeof v === 'number' && Number.isFinite(v))
        return String(v);
    if (typeof v !== 'string')
        return null;
    const s = v.replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').replace(/^ +| +$/g, '');
    return s === '' ? null : s;
}
export function requireText(value, field, max, allowEmpty = false) {
    if (typeof value !== 'string')
        throw new ValidationError(`${field} must be text`);
    if (!allowEmpty && isBlank(value))
        throw new ValidationError(`${field} is empty`);
    if (charLength(value) > max)
        throw new ValidationError(`${field} is longer than ${max} characters`);
    return value;
}
export function utf8(s) {
    return new TextEncoder().encode(s);
}
export function fromUtf8(b) {
    return new TextDecoder('utf-8').decode(b);
}
export function concatBytes(parts) {
    let len = 0;
    for (const p of parts)
        len += p.length;
    const out = new Uint8Array(len);
    let o = 0;
    for (const p of parts) {
        out.set(p, o);
        o += p.length;
    }
    return out;
}

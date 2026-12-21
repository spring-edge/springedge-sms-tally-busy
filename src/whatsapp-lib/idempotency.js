// Vendored from the SpringEdge WhatsApp library 0.1.0 (whatsapp/ts). Do not edit here: run scripts/vendor-whatsapp.mjs.
import { ValidationError } from './errors.js';
function fnv1a32(s) {
    let h = 0x811c9dc5;
    for (const b of new TextEncoder().encode(s)) {
        h ^= b;
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
}
/**
 * Builds an Idempotency-Key from parts, e.g. idempotencyKey('woo', orderId, 'completed') -> "woo-1042-completed".
 * Characters outside A-Z a-z 0-9 . _ : - become "_". Keys over 100 characters are shortened with a hash, so they stay unique.
 */
export function idempotencyKey(...parts) {
    const clean = parts.map((p) => String(p).replace(/[^A-Za-z0-9._:-]/g, '_'));
    if (clean.length === 0 || clean.some((p) => p === '')) {
        throw new ValidationError('Idempotency key needs at least one non-empty part');
    }
    const joined = clean.join('-');
    if (joined.length <= 100)
        return joined;
    return joined.slice(0, 91) + '-' + fnv1a32(joined);
}

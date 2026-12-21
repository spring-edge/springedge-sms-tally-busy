// Vendored from the SpringEdge WhatsApp library 0.1.0 (whatsapp/ts). Do not edit here: run scripts/vendor-whatsapp.mjs.
import { ValidationError } from './errors.js';
/**
 * Turns a phone number as people type it into the form the API expects:
 * Indian numbers as 91XXXXXXXXXX, numbers from other countries as +<country><number>.
 * Ten digits without a country code are read as Indian, as the API itself does.
 */
export function normalizePhone(input) {
    if (typeof input === 'number' && Number.isInteger(input) && input > 0)
        input = String(input);
    if (typeof input !== 'string')
        throw new ValidationError('Phone number is missing');
    const raw = input.trim();
    if (raw === '')
        throw new ValidationError('Phone number is missing');
    if (!/^\+?[0-9 ().-]+$/.test(raw))
        throw new ValidationError(`Phone number "${raw}" has characters that are not digits`);
    let international = raw.startsWith('+');
    let digits = raw.replace(/\D/g, '');
    if (!international && digits.startsWith('00')) {
        international = true;
        digits = digits.slice(2);
    }
    if (international) {
        if (digits.length < 8 || digits.length > 15 || digits.startsWith('0')) {
            throw new ValidationError(`Phone number "${raw}" is not a valid international number`);
        }
        if (digits.length === 12 && digits.startsWith('91'))
            return digits;
        return '+' + digits;
    }
    if (digits.length === 10 && !digits.startsWith('0'))
        return '91' + digits;
    if (digits.length === 11 && digits.startsWith('0') && digits[1] !== '0')
        return '91' + digits.slice(1);
    if (digits.length === 12 && digits.startsWith('91'))
        return digits;
    if (digits.length === 13 && digits.startsWith('091'))
        return digits.slice(1);
    if (digits.length >= 11 && digits.length <= 15 && !digits.startsWith('0'))
        return '+' + digits;
    throw new ValidationError(`Phone number "${raw}" is not a valid mobile number`);
}

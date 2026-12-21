// Vendored from the SpringEdge WhatsApp library 0.1.0 (whatsapp/ts). Do not edit here: run scripts/vendor-whatsapp.mjs.
import { ValidationError } from './errors.js';
import { hmacSha256, toHex } from './sha256.js';
import { fromUtf8, isPlainObject, toInt, utf8 } from './util.js';
const MEDIA_TYPES = ['image', 'video', 'audio', 'document', 'sticker'];
function s(v) {
    return typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : null;
}
function num(v) {
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
}
function obj(v) {
    return isPlainObject(v) ? v : {};
}
function timingSafeEqual(a, b) {
    if (a.length !== b.length)
        return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++)
        diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
}
/** Checks the X-Hub-Signature-256 header against the raw request body (exactly as received, before parsing). */
export function verifySignature(rawBody, signatureHeader, secret) {
    if (typeof secret !== 'string' || secret === '')
        return false;
    if (typeof signatureHeader !== 'string')
        return false;
    const header = signatureHeader.trim();
    if (header.slice(0, 7).toLowerCase() !== 'sha256=')
        return false;
    const given = header.slice(7).toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(given))
        return false;
    const body = typeof rawBody === 'string' ? utf8(rawBody) : rawBody;
    const expected = toHex(hmacSha256(utf8(secret), body));
    return timingSafeEqual(expected, given);
}
export function normalizeErrors(v) {
    if (!Array.isArray(v))
        return [];
    return v.filter(isPlainObject).map((e) => ({
        code: toInt(e.code),
        title: s(e.title),
        message: s(e.message),
        details: s(obj(e.error_data).details),
    }));
}
/** Turns a webhook body into a flat list of status and message events. */
export function parseWebhook(raw) {
    let payload = raw;
    if (typeof raw === 'string' || raw instanceof Uint8Array) {
        try {
            payload = JSON.parse(typeof raw === 'string' ? raw : fromUtf8(raw));
        }
        catch {
            throw new ValidationError('Webhook body is not valid JSON');
        }
    }
    if (!isPlainObject(payload))
        throw new ValidationError('Webhook body is not a JSON object');
    const events = [];
    if (payload.object !== 'whatsapp_business_account' || !Array.isArray(payload.entry))
        return events;
    for (const entry of payload.entry) {
        if (!isPlainObject(entry) || !Array.isArray(entry.changes))
            continue;
        const wabaId = s(entry.id);
        for (const change of entry.changes) {
            if (!isPlainObject(change) || change.field !== 'messages' || !isPlainObject(change.value))
                continue;
            const value = change.value;
            const meta = obj(value.metadata);
            const base = { phoneNumberId: s(meta.phone_number_id), wabaId, displayPhoneNumber: s(meta.display_phone_number) };
            for (const st of Array.isArray(value.statuses) ? value.statuses : []) {
                if (!isPlainObject(st))
                    continue;
                const pricing = obj(st.pricing);
                events.push({
                    kind: 'status',
                    messageId: s(st.id),
                    status: s(st.status),
                    timestamp: toInt(st.timestamp),
                    recipient: s(st.recipient_id),
                    reference: s(st.biz_opaque_callback_data),
                    category: s(pricing.category),
                    billable: typeof pricing.billable === 'boolean' ? pricing.billable : null,
                    errors: normalizeErrors(st.errors),
                    ...base,
                    raw: st,
                });
            }
            const contacts = Array.isArray(value.contacts) ? value.contacts.filter(isPlainObject) : [];
            for (const m of Array.isArray(value.messages) ? value.messages : []) {
                if (!isPlainObject(m))
                    continue;
                const type = s(m.type);
                const from = s(m.from);
                const contact = contacts.find((c) => s(c.wa_id) === from);
                const ev = {
                    kind: 'message',
                    messageId: s(m.id),
                    from,
                    name: contact ? s(obj(contact.profile).name) : null,
                    timestamp: toInt(m.timestamp),
                    type,
                    text: null,
                    button: null,
                    media: null,
                    location: null,
                    reaction: null,
                    contextMessageId: s(obj(m.context).id),
                    ...base,
                    raw: m,
                };
                if (type === 'text')
                    ev.text = s(obj(m.text).body);
                else if (type !== null && MEDIA_TYPES.includes(type)) {
                    const md = obj(m[type]);
                    ev.media = { id: s(md.id), mimeType: s(md.mime_type), sha256: s(md.sha256), caption: s(md.caption), filename: s(md.filename) };
                }
                else if (type === 'button') {
                    const b = obj(m.button);
                    ev.button = { id: s(b.payload) ?? s(b.text), title: s(b.text) ?? s(b.payload) };
                }
                else if (type === 'interactive') {
                    const it = obj(m.interactive);
                    const reply = isPlainObject(it.button_reply) ? it.button_reply : isPlainObject(it.list_reply) ? it.list_reply : null;
                    if (reply)
                        ev.button = { id: s(reply.id), title: s(reply.title) };
                }
                else if (type === 'location') {
                    const l = obj(m.location);
                    ev.location = { latitude: num(l.latitude), longitude: num(l.longitude), name: s(l.name), address: s(l.address) };
                }
                else if (type === 'reaction') {
                    const r = obj(m.reaction);
                    ev.reaction = { messageId: s(r.message_id), emoji: s(r.emoji) };
                }
                events.push(ev);
            }
        }
    }
    return events;
}
/** Verifies the signature, then parses. Throws ValidationError when the signature is wrong. */
export function handleWebhook(rawBody, signatureHeader, secret) {
    if (!verifySignature(rawBody, signatureHeader, secret))
        throw new ValidationError('Webhook signature does not match');
    return parseWebhook(rawBody);
}
const RANK = new Map([['accepted', 0], ['sent', 1], ['delivered', 2], ['read', 3], ['failed', 4]]);
/** Status updates can arrive twice or out of order: apply one only if it moves the message forward. */
export function shouldApplyStatus(current, incoming) {
    const inc = typeof incoming === 'string' ? RANK.get(incoming.toLowerCase()) : undefined;
    if (inc === undefined)
        return false;
    const cur = typeof current === 'string' ? RANK.get(current.toLowerCase()) ?? 0 : 0;
    return inc > cur;
}
/** A key to spot repeated events: "<message id>:<status>" for statuses, the message id for messages. */
export function eventKey(event) {
    return event.kind === 'status' ? `${event.messageId}:${event.status}` : String(event.messageId);
}

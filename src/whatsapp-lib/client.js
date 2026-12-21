// Vendored from the SpringEdge WhatsApp library 0.1.0 (whatsapp/ts). Do not edit here: run scripts/vendor-whatsapp.mjs.
import { SpringEdgeWhatsAppError, ValidationError } from './errors.js';
import { normalizePhone } from './phone.js';
import { buildTemplateComponents } from './templates.js';
import { normalizeErrors } from './webhook.js';
import { charLength, concatBytes, fromUtf8, isPlainObject, requireText, str, toInt, utf8 } from './util.js';
export const VERSION = '0.1.0';
export const DEFAULT_BASE_URL = 'https://web.springedge.com/api/whatsapp/v1';
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const MEDIA_TYPES = ['image', 'document', 'video', 'audio', 'sticker'];
export const UPLOAD_MIME_TYPES = [
    'image/jpeg', 'image/png', 'application/pdf', 'text/plain',
    'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'video/mp4', 'video/3gpp', 'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/amr', 'audio/ogg',
];
const TEMPLATE_STATUSES = ['APPROVED', 'PENDING', 'REJECTED', 'PAUSED'];
export const fetchTransport = async (req) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), req.timeoutMs);
    try {
        // Typed loosely so the library also builds where no DOM types are loaded (e.g. n8n nodes).
        const f = globalThis.fetch;
        const res = await f(req.url, { method: req.method, headers: req.headers, body: req.body, signal: ctrl.signal, redirect: 'error' });
        const headers = {};
        res.headers.forEach((v, k) => (headers[k.toLowerCase()] = v));
        return { status: res.status, headers, body: new Uint8Array(await res.arrayBuffer()) };
    }
    finally {
        clearTimeout(timer);
    }
};
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Same escaping as PHP rawurlencode and Python quote(safe=''): only A-Z a-z 0-9 - _ . ~ stay as they are. */
function enc(segment) {
    return encodeURIComponent(segment).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}
function parseJson(body) {
    try {
        return JSON.parse(fromUtf8(body));
    }
    catch {
        return undefined;
    }
}
function retryAfterSeconds(headers) {
    const v = headers['retry-after'];
    if (typeof v === 'string' && /^\d+$/.test(v.trim()))
        return parseInt(v.trim(), 10);
    return null;
}
function errorFromResponse(status, headers, body) {
    const json = parseJson(body);
    let code = null;
    let details = null;
    let message = `HTTP ${status}`;
    if (isPlainObject(json) && isPlainObject(json.error)) {
        const e = json.error;
        code = toInt(e.code);
        message = str(e.message) ?? message;
        const ed = isPlainObject(e.error_data) ? e.error_data : {};
        details = str(ed.details) ?? str(e.message);
    }
    else {
        const text = fromUtf8(body).trim();
        details = text === '' ? null : text.slice(0, 500);
    }
    let kind;
    if (status === 429)
        kind = 'retry';
    else if (status === 409 || status >= 500 || code === 131000)
        kind = 'unknown';
    else if (status >= 400)
        kind = 'refused';
    else
        kind = 'unknown';
    return new SpringEdgeWhatsAppError(details ?? message, kind, { code, httpStatus: status, details, retryAfter: retryAfterSeconds(headers) });
}
function optionalText(v, field, max) {
    if (v === undefined || v === null)
        return undefined;
    return requireText(v, field, max);
}
export class WhatsAppClient {
    constructor(config) {
        if (!isPlainObject(config) || typeof config.apiKey !== 'string' || config.apiKey.trim() === '') {
            throw new ValidationError('API key is missing');
        }
        this.apiKey = config.apiKey.trim();
        this.phoneNumberId = config.phoneNumberId ? String(config.phoneNumberId).trim() || null : null;
        this.wabaId = config.wabaId ? String(config.wabaId).trim() || null : null;
        this.baseUrl = (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
        if (!/^https?:\/\/\S+$/.test(this.baseUrl))
            throw new ValidationError('Base URL must start with https://');
        this.timeoutMs = config.timeoutMs ?? 30000;
        this.maxRetries = Math.max(0, Math.floor(config.maxRetries ?? 2));
        this.transport = config.transport ?? fetchTransport;
        this.sleep = config.sleep ?? defaultSleep;
        this.userAgent = config.userAgent ?? null;
    }
    // ------------------------------------------------------------------ sending
    /** Sends any message payload in Meta's format. messaging_product is added and "to" is cleaned. */
    async send(payload, options = {}) {
        const pnid = this.needPhoneNumberId();
        if (!isPlainObject(payload))
            throw new ValidationError('Message must be an object');
        const body = { ...payload, messaging_product: 'whatsapp', to: normalizePhone(payload.to) };
        const idem = this.applyOptions(body, options);
        const res = await this.request('POST', `/${enc(pnid)}/messages`, { json: body, idempotencyKey: idem });
        const json = parseJson(res.body);
        const msg = isPlainObject(json) && Array.isArray(json.messages) && isPlainObject(json.messages[0]) ? json.messages[0] : null;
        const id = msg ? str(msg.id) : null;
        if (!msg || !id) {
            throw new SpringEdgeWhatsAppError('The reply had no message ID: the message may or may not have been sent', 'unknown', { httpStatus: res.status });
        }
        const contact = isPlainObject(json) && Array.isArray(json.contacts) && isPlainObject(json.contacts[0]) ? json.contacts[0] : {};
        return { messageId: id, waId: str(contact.wa_id), input: str(contact.input), messageStatus: str(msg.message_status) };
    }
    async sendTemplate(to, name, language, components = [], options = {}) {
        requireText(name, 'Template name', 512);
        requireText(language, 'Template language', 20);
        if (!Array.isArray(components))
            throw new ValidationError('Template components must be a list');
        const template = { name: name.trim(), language: { code: language.trim() } };
        if (components.length > 0)
            template.components = components;
        return this.send({ to, type: 'template', template }, options);
    }
    /** Builds the components from plain values (see buildTemplateComponents) and sends. */
    async sendTemplateWithValues(to, template, values, options = {}) {
        if (isPlainObject(template) && template.status !== undefined && template.status !== null && String(template.status).toUpperCase() !== 'APPROVED') {
            throw new ValidationError(`Template "${String(template.name)}" is ${String(template.status)}, not APPROVED`);
        }
        normalizePhone(to);
        const components = buildTemplateComponents(template, values);
        return this.sendTemplate(to, String(template.name), String(template.language ?? ''), components, options);
    }
    /** Free text. Only within 24 hours of the customer's last message. */
    async sendText(to, body, options = {}) {
        requireText(body, 'Text', 4096);
        const text = { body };
        if (options.previewUrl !== undefined)
            text.preview_url = Boolean(options.previewUrl);
        return this.send({ to, type: 'text', text }, options);
    }
    /** Photo, document, video, audio or sticker by public https link or uploaded id. Only within the 24-hour window. */
    async sendMedia(to, type, media, options = {}) {
        if (!MEDIA_TYPES.includes(type))
            throw new ValidationError(`Media type must be one of ${MEDIA_TYPES.join(', ')}`);
        if (!isPlainObject(media))
            throw new ValidationError('Media must be an object');
        const hasLink = media.link !== undefined && media.link !== null;
        const hasId = media.id !== undefined && media.id !== null;
        if (hasLink === hasId)
            throw new ValidationError('Give exactly one of link or id');
        const out = {};
        if (hasLink) {
            if (typeof media.link !== 'string' || !/^https:\/\/\S+$/i.test(media.link))
                throw new ValidationError('Media link must be a public https:// address');
            out.link = media.link;
        }
        else {
            if (type === 'sticker')
                throw new ValidationError('Send stickers by link');
            const id = str(media.id);
            if (id === null || id.trim() === '')
                throw new ValidationError('Media id is empty');
            out.id = id;
        }
        if (media.filename !== undefined && media.filename !== null) {
            if (type !== 'document')
                throw new ValidationError('filename is only for documents');
            out.filename = requireText(media.filename, 'filename', 240);
        }
        if (media.caption !== undefined && media.caption !== null) {
            if (type === 'audio' || type === 'sticker')
                throw new ValidationError(`A caption can't be sent with ${type}`);
            out.caption = requireText(media.caption, 'Caption', 1024);
        }
        return this.send({ to, type, [type]: out }, options);
    }
    /** Up to 3 reply buttons (titles up to 20 characters). Only within the 24-hour window. */
    async sendButtons(to, body, buttons, options = {}) {
        requireText(body, 'Text', 1024);
        if (!Array.isArray(buttons) || buttons.length < 1 || buttons.length > 3)
            throw new ValidationError('Give 1 to 3 buttons');
        const ids = new Set();
        const titles = new Set();
        const list = buttons.map((b, i) => {
            if (!isPlainObject(b))
                throw new ValidationError(`Button ${i + 1} must be {id, title}`);
            const id = requireText(b.id, `Button ${i + 1} id`, 256);
            const title = requireText(b.title, `Button ${i + 1} title`, 20);
            if (ids.has(id))
                throw new ValidationError(`Button id "${id}" is used twice`);
            if (titles.has(title))
                throw new ValidationError(`Button title "${title}" is used twice`);
            ids.add(id);
            titles.add(title);
            return { type: 'reply', reply: { id, title } };
        });
        const interactive = { type: 'button', body: { text: body }, action: { buttons: list } };
        this.headerFooter(interactive, options);
        return this.send({ to, type: 'interactive', interactive }, options);
    }
    /** A list menu: up to 10 rows in all (titles up to 24 characters). Only within the 24-hour window. */
    async sendList(to, body, buttonLabel, sections, options = {}) {
        requireText(body, 'Text', 4096);
        requireText(buttonLabel, 'List button label', 20);
        if (!Array.isArray(sections) || sections.length < 1 || sections.length > 10)
            throw new ValidationError('Give 1 to 10 sections');
        const ids = new Set();
        let total = 0;
        const out = sections.map((sec, si) => {
            if (!isPlainObject(sec) || !Array.isArray(sec.rows) || sec.rows.length === 0)
                throw new ValidationError(`Section ${si + 1} needs rows`);
            const section = {};
            const title = optionalText(sec.title, `Section ${si + 1} title`, 24);
            if (title !== undefined)
                section.title = title;
            else if (sections.length > 1)
                throw new ValidationError('Every section needs a title when there is more than one');
            section.rows = sec.rows.map((r, ri) => {
                total++;
                if (!isPlainObject(r))
                    throw new ValidationError(`Row ${ri + 1} must be {id, title}`);
                const id = requireText(r.id, `Row ${ri + 1} id`, 200);
                if (ids.has(id))
                    throw new ValidationError(`Row id "${id}" is used twice`);
                ids.add(id);
                const row = { id, title: requireText(r.title, `Row ${ri + 1} title`, 24) };
                const d = optionalText(r.description, `Row ${ri + 1} description`, 72);
                if (d !== undefined)
                    row.description = d;
                return row;
            });
            return section;
        });
        if (total > 10)
            throw new ValidationError('A list can have at most 10 rows in all');
        const interactive = { type: 'list', body: { text: body }, action: { button: buttonLabel, sections: out } };
        this.headerFooter(interactive, options);
        return this.send({ to, type: 'interactive', interactive }, options);
    }
    /** A message with one link button. Only within the 24-hour window. */
    async sendLinkButton(to, body, displayText, url, options = {}) {
        requireText(body, 'Text', 1024);
        requireText(displayText, 'Button text', 20);
        if (typeof url !== 'string' || !/^https?:\/\/\S+$/i.test(url))
            throw new ValidationError('Button link must start with https://');
        const interactive = {
            type: 'cta_url', body: { text: body }, action: { name: 'cta_url', parameters: { display_text: displayText, url } },
        };
        this.headerFooter(interactive, options);
        return this.send({ to, type: 'interactive', interactive }, options);
    }
    async sendLocation(to, location, options = {}) {
        if (!isPlainObject(location))
            throw new ValidationError('Location must be an object');
        const { latitude, longitude } = location;
        if (typeof latitude !== 'number' || !Number.isFinite(latitude) || latitude < -90 || latitude > 90)
            throw new ValidationError('Latitude must be between -90 and 90');
        if (typeof longitude !== 'number' || !Number.isFinite(longitude) || longitude < -180 || longitude > 180)
            throw new ValidationError('Longitude must be between -180 and 180');
        const loc = { latitude, longitude };
        const name = optionalText(location.name, 'Location name', 1000);
        const address = optionalText(location.address, 'Location address', 1000);
        if (name !== undefined)
            loc.name = name;
        if (address !== undefined)
            loc.address = address;
        return this.send({ to, type: 'location', location: loc }, options);
    }
    async sendContacts(to, contacts, options = {}) {
        if (!Array.isArray(contacts) || contacts.length === 0)
            throw new ValidationError('Give at least one contact');
        contacts.forEach((c, i) => {
            if (!isPlainObject(c) || !isPlainObject(c.name) || typeof c.name.formatted_name !== 'string' || c.name.formatted_name.trim() === '') {
                throw new ValidationError(`Contact ${i + 1} needs name.formatted_name`);
            }
        });
        return this.send({ to, type: 'contacts', contacts }, options);
    }
    /** React to a customer's message; an empty emoji removes the reaction. */
    async sendReaction(to, messageId, emoji, options = {}) {
        requireText(messageId, 'Message id', 512);
        requireText(emoji, 'Emoji', 10, true);
        return this.send({ to, type: 'reaction', reaction: { message_id: messageId, emoji } }, options);
    }
    /** Blue ticks on a customer's message (and those before it). */
    async markRead(messageId) {
        const pnid = this.needPhoneNumberId();
        requireText(messageId, 'Message id', 512);
        const res = await this.request('POST', `/${enc(pnid)}/messages`, { json: { messaging_product: 'whatsapp', status: 'read', message_id: messageId } });
        const json = parseJson(res.body);
        return isPlainObject(json) && json.success === true;
    }
    // ------------------------------------------------------------------ files
    /** Upload a file (up to 10 MB) and get an id to use in messages for 30 days. */
    async uploadMedia(data, filename, mimeType) {
        const pnid = this.needPhoneNumberId();
        const bytes = data instanceof Uint8Array ? data : data instanceof ArrayBuffer ? new Uint8Array(data) : null;
        if (!bytes || bytes.length === 0)
            throw new ValidationError('The file is empty');
        if (bytes.length > MAX_UPLOAD_BYTES)
            throw new ValidationError('Files can be up to 10 MB');
        requireText(filename, 'File name', 240);
        if (/["\r\n\\]/.test(filename))
            throw new ValidationError('File name has a character that is not allowed (" \\ or a line break)');
        const mime = typeof mimeType === 'string' ? mimeType.split(';')[0].trim().toLowerCase() : '';
        if (!UPLOAD_MIME_TYPES.includes(mime))
            throw new ValidationError(`File type "${String(mimeType)}" can't be uploaded (stickers go by link)`);
        const boundary = '----SpringEdgeWhatsApp' + randomHex(16);
        const part = (headers) => utf8(`--${boundary}\r\n${headers}\r\n\r\n`);
        const body = concatBytes([
            part('Content-Disposition: form-data; name="messaging_product"'), utf8('whatsapp\r\n'),
            part('Content-Disposition: form-data; name="type"'), utf8(`${mime}\r\n`),
            part(`Content-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}`), bytes, utf8('\r\n'),
            utf8(`--${boundary}--\r\n`),
        ]);
        const res = await this.request('POST', `/${enc(pnid)}/media`, { body, contentType: `multipart/form-data; boundary=${boundary}` });
        const json = parseJson(res.body);
        const id = isPlainObject(json) ? str(json.id) : null;
        if (!id)
            throw new SpringEdgeWhatsAppError('The upload reply had no file id', 'unknown', { httpStatus: res.status });
        return id;
    }
    async getMedia(mediaId) {
        requireText(mediaId, 'Media id', 256);
        const res = await this.request('GET', `/${enc(mediaId)}`);
        const j = parseJson(res.body);
        const o = isPlainObject(j) ? j : {};
        return { id: str(o.id) ?? mediaId, url: str(o.url), mimeType: str(o.mime_type), sha256: str(o.sha256), fileSize: toInt(o.file_size) };
    }
    /** Download a file a customer sent (kept 90 days). */
    async downloadMedia(mediaId) {
        requireText(mediaId, 'Media id', 256);
        const res = await this.request('GET', `/media/${enc(mediaId)}`, { accept: '*/*' });
        return res.body;
    }
    // ------------------------------------------------------------------ lookups
    async getStatus(messageId) {
        requireText(messageId, 'Message id', 512);
        const res = await this.request('GET', `/messages/${enc(messageId)}`);
        const j = parseJson(res.body);
        const o = isPlainObject(j) ? j : {};
        const pricing = isPlainObject(o.pricing) ? o.pricing : {};
        return {
            messageId: str(o.id) ?? messageId,
            status: str(o.status),
            timestamp: toInt(o.timestamp),
            recipient: str(o.recipient_id),
            reference: str(o.biz_opaque_callback_data),
            category: str(pricing.category),
            errors: normalizeErrors(o.errors),
        };
    }
    async listTemplates(filters = {}) {
        const waba = this.needWabaId();
        const q = [];
        if (filters.name !== undefined && filters.name !== null)
            q.push('name=' + enc(requireText(filters.name, 'Template name', 512)));
        if (filters.status !== undefined && filters.status !== null) {
            const st = String(filters.status).toUpperCase();
            if (!TEMPLATE_STATUSES.includes(st))
                throw new ValidationError(`Template status must be one of ${TEMPLATE_STATUSES.join(', ')}`);
            q.push('status=' + st);
        }
        const res = await this.request('GET', `/${enc(waba)}/message_templates${q.length ? '?' + q.join('&') : ''}`);
        return this.dataList(res);
    }
    async listNumbers() {
        const waba = this.needWabaId();
        return this.dataList(await this.request('GET', `/${enc(waba)}/phone_numbers`));
    }
    /** Checks the key and IDs without sending anything. */
    async testConnection() {
        const numbers = await this.listNumbers();
        const match = this.phoneNumberId ? numbers.find((n) => str(n.id) === this.phoneNumberId) : undefined;
        return {
            ok: this.phoneNumberId ? match !== undefined : numbers.length > 0,
            phoneNumberFound: match !== undefined,
            displayPhoneNumber: match ? str(match.display_phone_number) : null,
            verifiedName: match ? str(match.verified_name) : null,
            qualityRating: match ? str(match.quality_rating) : null,
            numbers: numbers.length,
        };
    }
    // ------------------------------------------------------------------ internals
    dataList(res) {
        const j = parseJson(res.body);
        if (!isPlainObject(j) || !Array.isArray(j.data)) {
            throw new SpringEdgeWhatsAppError('Unexpected reply: no data list', 'unknown', { httpStatus: res.status });
        }
        return j.data.filter(isPlainObject);
    }
    needPhoneNumberId() {
        if (!this.phoneNumberId)
            throw new ValidationError('Phone number ID is not set');
        return this.phoneNumberId;
    }
    needWabaId() {
        if (!this.wabaId)
            throw new ValidationError('WhatsApp Business Account ID (WABA ID) is not set');
        return this.wabaId;
    }
    headerFooter(interactive, options) {
        const header = optionalText(options.header, 'Header', 60);
        const footer = optionalText(options.footer, 'Footer', 60);
        if (header !== undefined)
            interactive.header = { type: 'text', text: header };
        if (footer !== undefined)
            interactive.footer = { text: footer };
    }
    applyOptions(body, options) {
        const o = isPlainObject(options) ? options : {};
        if (o.reference !== undefined && o.reference !== null) {
            if (typeof o.reference !== 'string' || o.reference === '' || charLength(o.reference) > 512) {
                throw new ValidationError('Reference must be 1 to 512 characters');
            }
            body.biz_opaque_callback_data = o.reference;
        }
        if (o.replyTo !== undefined && o.replyTo !== null) {
            body.context = { message_id: requireText(o.replyTo, 'replyTo', 512) };
        }
        if (o.idempotencyKey !== undefined && o.idempotencyKey !== null) {
            if (typeof o.idempotencyKey !== 'string' || !/^[\x21-\x7E]{1,100}$/.test(o.idempotencyKey)) {
                throw new ValidationError('Idempotency key must be 1 to 100 printable characters without spaces');
            }
            return o.idempotencyKey;
        }
        return undefined;
    }
    async request(method, path, opts = {}) {
        const headers = { apikey: this.apiKey, accept: opts.accept ?? 'application/json' };
        let body;
        if (opts.json !== undefined) {
            body = utf8(JSON.stringify(opts.json));
            headers['content-type'] = 'application/json';
        }
        else if (opts.body !== undefined) {
            body = opts.body;
            headers['content-type'] = opts.contentType ?? 'application/octet-stream';
        }
        if (opts.idempotencyKey)
            headers['idempotency-key'] = opts.idempotencyKey;
        if (this.userAgent)
            headers['user-agent'] = this.userAgent;
        const url = this.baseUrl + path;
        for (let attempt = 0;; attempt++) {
            let res;
            try {
                res = await this.transport({ method, url, headers: { ...headers }, body, timeoutMs: this.timeoutMs });
            }
            catch (e) {
                const msg = e instanceof Error ? e.message : String(e);
                throw new SpringEdgeWhatsAppError(`No answer from SpringEdge (${msg}): the message may or may not have been sent`, 'unknown', { details: msg });
            }
            if (res.status === 429 && attempt < this.maxRetries) {
                const wait = Math.min(60, Math.max(1, retryAfterSeconds(res.headers) ?? 1));
                await this.sleep(wait * 1000);
                continue;
            }
            if (res.status >= 200 && res.status < 300)
                return res;
            throw errorFromResponse(res.status, res.headers, res.body);
        }
    }
}
function randomHex(bytes) {
    const b = new Uint8Array(bytes);
    const c = globalThis.crypto;
    if (c && typeof c.getRandomValues === 'function')
        c.getRandomValues(b);
    else
        for (let i = 0; i < bytes; i++)
            b[i] = Math.floor(Math.random() * 256);
    let s = '';
    for (const x of b)
        s += x.toString(16).padStart(2, '0');
    return s;
}

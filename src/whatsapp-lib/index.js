// Vendored from the SpringEdge WhatsApp library 0.1.0 (whatsapp/ts). Do not edit here: run scripts/vendor-whatsapp.mjs.
export { SpringEdgeWhatsAppError, ValidationError } from './errors.js';
export { normalizePhone } from './phone.js';
export { idempotencyKey } from './idempotency.js';
export { templateRequirements, buildTemplateComponents } from './templates.js';
export { verifySignature, parseWebhook, handleWebhook, shouldApplyStatus, eventKey } from './webhook.js';
export { WhatsAppClient, fetchTransport, VERSION, DEFAULT_BASE_URL, MAX_UPLOAD_BYTES, MEDIA_TYPES, UPLOAD_MIME_TYPES, } from './client.js';

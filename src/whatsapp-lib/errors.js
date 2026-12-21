// Vendored from the SpringEdge WhatsApp library 0.1.0 (whatsapp/ts). Do not edit here: run scripts/vendor-whatsapp.mjs.
export class SpringEdgeWhatsAppError extends Error {
    constructor(message, kind, opts = {}) {
        super(message);
        this.name = 'SpringEdgeWhatsAppError';
        this.kind = kind;
        this.code = opts.code ?? null;
        this.httpStatus = opts.httpStatus ?? null;
        this.details = opts.details ?? null;
        this.retryAfter = opts.retryAfter ?? null;
    }
    /** True when the message was certainly not sent, so sending an SMS instead cannot double up. */
    get canFallBackToSms() {
        return this.kind !== 'unknown';
    }
}
export class ValidationError extends SpringEdgeWhatsAppError {
    constructor(message) {
        super(message, 'invalid', { details: message });
        this.name = 'ValidationError';
    }
}

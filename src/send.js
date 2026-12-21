// Spring Edge API client.
//   Base URL https://web.springedge.com/api/  (cfg.serviceUrl is an optional override, e.g. for tests)
//   Every call is a POST, form-encoded, with apikey and format=json.
//   web/send, status/credit, status/message, status/group, web/get_headers, web/get_templates
// Errors normally arrive as HTTP 200 with an error field ({"error":...}) or a plain string, so the body is always checked.
// Parameter and endpoint names are constants here and nowhere else.

import { normalisePhone } from "./phone.js";

export const DEFAULT_BASE_URL = "https://web.springedge.com/api/";
export const EP = {
  send: "web/send", credit: "status/credit", message: "status/message", group: "status/group",
  headers: "web/get_headers", templates: "web/get_templates",
};
export const PARAM = {
  apikey: "apikey", sender: "sender", to: "to", message: "message", format: "format",
  unicode: "unicode", callbackurl: "callbackurl", label: "label", messageid: "messageid", messagegid: "messagegid",
};
/** Send limit is 300/min per key; stay under it (250 ms apart = 240/min). */
export const MIN_SEND_GAP_MS = 250;
export const DEFAULT_RETRY_AFTER_S = 60;

// GSM 03.38 basic set plus extension table; anything else (Hindi, Rs symbol, curly quotes) needs unicode=1.
const GSM = new Set("@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà^{}\\[~]|€".split(""));

/** True when the text cannot be sent as plain GSM-7 text. */
export function needsUnicode(text) {
  for (const ch of String(text)) if (!GSM.has(ch)) return true;
  return false;
}

/** API base with a trailing slash. A bare host override ("https://x.example") gets "/api/" added. */
export function apiBase(cfg) {
  const u = String(cfg.serviceUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
  return /\/api$/.test(u) ? `${u}/` : /^https?:\/\/[^/]+$/.test(u) ? `${u}/api/` : `${u}/`;
}

/** The form fields for one send, in order. Pure; used by send() and by the tests. */
export function buildSendParams({ apiKey, sender, to, message, callbackUrl, label }) {
  const p = new URLSearchParams();
  p.set(PARAM.apikey, apiKey);
  p.set(PARAM.sender, sender);
  p.set(PARAM.to, to);
  p.set(PARAM.message, message);
  p.set(PARAM.format, "json");
  if (needsUnicode(message)) p.set(PARAM.unicode, "1");
  if (callbackUrl) p.set(PARAM.callbackurl, callbackUrl);
  if (label) p.set(PARAM.label, label);
  return p;
}

// Error strings from the docs (matched case-insensitively, trailing dots ignored). "Insufficent" is Spring Edge's spelling.
// ACCOUNT: nothing can be sent until the account/config is fixed, so the run stops and records nothing for unsent items.
const ACCOUNT_ERRORS = ["invalid api key", "invalid credentials or inactive account", "insufficent funds", "insufficient funds", "insufficient credits", "invalid sender id"];
// WINDOW: promotional messages only go 9 AM to 9 PM; the run stops and the same items are tried on the next pass.
const WINDOW_ERRORS = ["promo time exceeded"];
// MESSAGE: this one SMS is bad; recorded as rejected, the run goes on.
const MESSAGE_ERRORS = ["invalid input data", "invalid template match", "invalid mobile numbers", "invalid label", "invalid callback url"];
const norm = (s) => String(s).replace(/\s+/g, " ").trim().replace(/\.+$/, "").toLowerCase();
const isKnown = (low, list) => list.some((e) => low === e || low.startsWith(`${e} `) || low.startsWith(`${e}:`));

/** Classify an error text: "account" | "window" | "message". Unknown errors are "message" (fail that row only). */
export function classifyError(text) {
  const low = norm(text);
  if (isKnown(low, ACCOUNT_ERRORS)) return "account";
  if (isKnown(low, WINDOW_ERRORS)) return "window";
  return "message";
}

/** The error text of a parsed reply, or null. Handles {"error":...}, {"errors":...} and a bare JSON/plain string. */
export function errorOf(json, text) {
  if (json && typeof json === "object" && !Array.isArray(json)) {
    const e = json.error ?? json.errors;
    if (e == null || e === false || e === "") return null;
    return typeof e === "string" ? e : JSON.stringify(e);
  }
  if (typeof json === "string") return json;
  const t = String(text).trim();
  return t && json === undefined ? t : null;
}

const parse = (text) => { try { return JSON.parse(text); } catch { return undefined; } };
const clip = (s) => String(s).replace(/\s+/g, " ").trim().slice(0, 200);

/** Retry-After header (seconds, or an HTTP date) to seconds. */
export function retryAfterSeconds(value, now = Date.now()) {
  if (value == null || value === "") return DEFAULT_RETRY_AFTER_S;
  const n = Number(value);
  if (Number.isFinite(n) && n >= 0) return Math.ceil(n);
  const t = Date.parse(value);
  return Number.isFinite(t) ? Math.max(0, Math.ceil((t - now) / 1000)) : DEFAULT_RETRY_AFTER_S;
}

/**
 * Judge a reply to web/send. Success is JSON {"groupID":61,"MessageIDs":"61-1","status":"AWAITED-DLR"}.
 * Returns { ok, retryable, rateLimited, retryAfter, ambiguous, fatal, kind, detail, groupId, messageIds }.
 *  - rateLimited (429): the request was refused before processing; wait retryAfter seconds, then it is safe to resend.
 *  - ambiguous (5xx): the server may have accepted the message; it must NOT be resent.
 *  - fatal: account-level error or promo window; stop the run.
 */
export function interpretReply(status, text, headers = {}) {
  const detail = clip(text);
  const base = { ok: false, retryable: false, rateLimited: false, ambiguous: false, fatal: false, kind: null, detail, groupId: null, messageIds: [] };
  if (status === 429) return { ...base, rateLimited: true, retryable: true, retryAfter: retryAfterSeconds(headers["retry-after"]), detail: `HTTP 429 ${detail}` };
  if (status >= 500) return { ...base, ambiguous: true, detail: `HTTP ${status} ${detail}` };
  const json = parse(text);
  const err = errorOf(json, text);
  if (status < 200 || status >= 300) {
    const kind = err ? classifyError(err) : "message";
    return { ...base, kind, fatal: kind !== "message", detail: `HTTP ${status} ${detail}` };
  }
  if (err != null) {
    const kind = classifyError(err);
    return { ...base, kind, fatal: kind !== "message", detail: clip(err) };
  }
  if (json && typeof json === "object" && (json.MessageIDs != null || json.groupID != null)) {
    const ids = json.MessageIDs;
    const messageIds = Array.isArray(ids) ? ids.map(String) : ids == null ? [] : String(ids).split(",").map((s) => s.trim()).filter(Boolean);
    return { ...base, ok: true, detail, groupId: json.groupID != null ? String(json.groupID) : null, messageIds };
  }
  return { ...base, kind: "message", detail: `unexpected reply: ${detail}` };
}

async function post(cfg, endpoint, fields, { fetchImpl = fetch, timeoutMs = 30_000 } = {}) {
  const body = new URLSearchParams({ [PARAM.apikey]: cfg.apiKey, ...fields, [PARAM.format]: "json" });
  try {
    const res = await fetchImpl(apiBase(cfg) + endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
      body: body.toString(),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { status: res.status, text: await res.text(), headers: { "retry-after": res.headers?.get?.("retry-after") ?? undefined } };
  } catch (e) {
    return { networkError: e.message };
  }
}

/**
 * Send one SMS. `to` may be any phone text; it is normalised to 91XXXXXXXXXX (invalid gives ok:false, not a throw).
 * A network error or timeout never throws: it returns { ok:false, ambiguous:true } because the message may have been accepted.
 */
export async function sendSms(cfg, { to, message, callbackUrl, label }, opts = {}) {
  const number = normalisePhone(to);
  if (!number) return { ok: false, retryable: false, rateLimited: false, ambiguous: false, fatal: false, kind: "message", detail: "invalid mobile number", messageIds: [], groupId: null };
  const f = Object.fromEntries(buildSendParams({ apiKey: cfg.apiKey, sender: cfg.sender, to: number, message, callbackUrl, label }));
  delete f.apikey; delete f.format;
  const r = await post(cfg, EP.send, f, opts);
  if (r.networkError) return { to: number, ok: false, retryable: false, rateLimited: false, ambiguous: true, fatal: false, kind: null, detail: `network error: ${r.networkError}`, messageIds: [], groupId: null };
  return { to: number, ...interpretReply(r.status, r.text, r.headers) };
}

/**
 * Read-only call (credit, status, headers, templates). Safe to repeat, so a 429 waits Retry-After seconds and tries again.
 * Returns the parsed JSON; throws Error with the API's message on any error answer.
 */
export async function apiRead(cfg, endpoint, fields = {}, { fetchImpl = fetch, timeoutMs = 30_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), retries = 2 } = {}) {
  for (let i = 0; ; i++) {
    const r = await post(cfg, endpoint, fields, { fetchImpl, timeoutMs });
    if (r.networkError) throw new Error(`${endpoint}: network error: ${r.networkError}`);
    if (r.status === 429 && i < retries) { await sleep(retryAfterSeconds(r.headers["retry-after"]) * 1000); continue; }
    if (r.status === 429) throw new Error(`${endpoint}: rate limited (HTTP 429); wait ${retryAfterSeconds(r.headers["retry-after"])} s and try again`);
    const json = parse(r.text);
    const err = errorOf(json, r.text);
    if (err != null) throw new Error(`${endpoint}: ${clip(err)}`);
    if (r.status < 200 || r.status >= 300) throw new Error(`${endpoint}: HTTP ${r.status} ${clip(r.text)}`);
    return json;
  }
}

/** Credit balance: { credits: N }. Zero balance comes back as "Invalid Credentials or Inactive Account" (thrown). */
export const getBalance = (cfg, opts) => apiRead(cfg, EP.credit, {}, opts);

/** Approved sender headers: [{ header_name, type, templates }]. */
export async function getHeaders(cfg, opts) {
  const j = await apiRead(cfg, EP.headers, {}, opts);
  return Array.isArray(j) ? j : j.headers ?? [];
}

/** Approved templates of one header: { header_name, templates: [{ template_text }] }. */
export async function getTemplates(cfg, sender = cfg.sender, opts) {
  const j = await apiRead(cfg, EP.templates, { [PARAM.sender]: sender }, opts);
  return { header_name: j.header_name ?? sender, templates: Array.isArray(j.templates) ? j.templates : [] };
}

/** Delivery status of one message id (e.g. "61-1") or of a whole group id (e.g. "61"). Always returns an array of rows. */
export async function getStatus(cfg, id, opts) {
  const s = String(id).trim();
  const isMessage = /-/.test(s);
  const j = await apiRead(cfg, isMessage ? EP.message : EP.group, { [isMessage ? PARAM.messageid : PARAM.messagegid]: s }, opts);
  const rows = Array.isArray(j) ? j : Array.isArray(j.messages) ? j.messages : Array.isArray(j.data) ? j.data : [j];
  return { kind: isMessage ? "message" : "group", rows };
}

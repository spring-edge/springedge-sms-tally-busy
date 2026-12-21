// WhatsApp for the connector, on top of the shared SpringEdge WhatsApp library (src/whatsapp-lib, vendored).
// Off by default: an event goes on WhatsApp only when its template says "channel": "whatsapp", "whatsapp-then-sms" or "both".
// Same API key as SMS; the account also needs WhatsApp enabled (a key without it gets error 190).

import { SpringEdgeWhatsAppError, WhatsAppClient, buildTemplateComponents, idempotencyKey, templateRequirements } from "./whatsapp-lib/index.js";
import { render, unknownPlaceholders, valuesFor } from "./template.js";

export const CHANNELS = ["sms", "whatsapp", "whatsapp-then-sms", "both"];
export const usesWhatsApp = (channel) => channel !== "sms";
export const usesSms = (channel) => channel !== "whatsapp";
export const channelOf = (tpl) => tpl?.channel ?? "sms";

/** "invoice_ready|en" or { template: "invoice_ready", language: "en" } -> { name, language }. */
export function templateRef(wa) {
  const [n, l] = String(wa?.template ?? "").split("|");
  return { name: (n ?? "").trim(), language: String(wa?.language ?? l ?? "").trim() };
}

/** Problems with one event's WhatsApp mapping (config check, no network). */
export function mappingProblems(key, wa) {
  const p = [];
  const at = `"templates.${key}.whatsapp`;
  if (!wa || typeof wa !== "object") return [`${at}" is required for channel WhatsApp (template, language, body)`];
  const { name, language } = templateRef(wa);
  if (!name) p.push(`${at}.template" is required (the approved WhatsApp template name, e.g. "invoice_ready" or "invoice_ready|en")`);
  if (!language) p.push(`${at}.language" is required (e.g. "en"), or give the template as "name|language"`);
  if (wa.body != null && !Array.isArray(wa.body) && typeof wa.body !== "object") p.push(`${at}.body" must be a list (for {{1}}, {{2}}...) or an object (for named variables)`);
  if (wa.buttons != null && !Array.isArray(wa.buttons)) p.push(`${at}.buttons" must be a list, one value per button that takes one`);
  const texts = [...Object.values(wa.body ?? {}), wa.header ?? "", ...(wa.buttons ?? [])];
  for (const t of texts) {
    if (typeof t !== "string") { p.push(`${at}" values must be text, e.g. "{party}"`); break; }
    const bad = unknownPlaceholders(t);
    if (bad.length) p.push(`${at}" uses unknown placeholder(s): ${bad.map((b) => `{${b}}`).join(" ")}`);
  }
  return p;
}

/** The shared client. `transport`/`sleep` are for tests. */
export function makeClient(cfg, { transport, sleep } = {}) {
  return new WhatsAppClient({
    apiKey: cfg.apiKey,
    phoneNumberId: cfg.whatsapp.phoneNumberId,
    wabaId: cfg.whatsapp.wabaId,
    ...(cfg.whatsapp.baseUrl ? { baseUrl: cfg.whatsapp.baseUrl } : {}),
    ...(transport ? { transport } : {}),
    ...(sleep ? { sleep } : {}),
  });
}

/** Plain values for the library from an event and its mapping (placeholders filled). */
export function valuesForEvent(wa, ev, company) {
  const v = valuesFor(ev, company);
  const fill = (t) => render(t, v);
  const out = {};
  if (Array.isArray(wa.body)) out.body = wa.body.map(fill);
  else if (wa.body && typeof wa.body === "object") out.body = Object.fromEntries(Object.entries(wa.body).map(([k, t]) => [k, fill(t)]));
  const header = wa.header ? fill(wa.header).trim() : "";
  if (header) out.header = /^https:\/\//i.test(header) ? { link: header, ...(wa.headerFilename ? { filename: fill(wa.headerFilename) } : {}) } : { text: header };
  const buttons = (wa.buttons ?? []).map(fill);
  if (buttons.some((b) => b !== "")) out.buttons = Object.fromEntries(buttons.map((b, i) => [i, b]).filter(([, b]) => b !== ""));
  return out;
}

/**
 * Button values in the config are listed in order of the buttons that take a value; the library wants them by the button's
 * place in the template. Maps one to the other and drops values for authentication templates (they fill their own button).
 */
export function placeButtons(template, values) {
  const req = templateRequirements(template);
  if (!values.buttons) return values;
  if (req.category === "AUTHENTICATION") { const { buttons, ...rest } = values; return rest; }
  const slots = req.buttons.filter((b) => b.needsValue);
  const given = Object.entries(values.buttons);
  if (given.some(([i]) => Number(i) >= slots.length)) {
    const msg = `Template "${req.name}" has ${slots.length} button(s) that take a value, but ${Math.max(...given.map(([i]) => Number(i))) + 1} button values are set`;
    throw new SpringEdgeWhatsAppError(msg, "invalid", { details: msg });
  }
  return { ...values, buttons: Object.fromEntries(given.map(([i, b]) => [slots[Number(i)].index, b])) };
}

const errText = (e) => `${e.details ?? e.message}${e.code != null ? ` (code ${e.code})` : ""}`;

/**
 * Fetches every WhatsApp template the config uses and checks each mapping with sample values, so a wrong mapping is
 * found before anything is sent. Returns { templates: Map key -> template, problems: Map key -> text }.
 * A definite problem (template missing, not approved, mapping wrong, key or IDs refused) goes into `problems`.
 * No clear answer (network, 5xx) or HTTP 429 throws: the run stops and tries again next pass.
 */
export async function loadTemplates(cfg, client) {
  const templates = new Map(), problems = new Map();
  const cache = new Map();
  for (const [key, tpl] of Object.entries(cfg.templates)) {
    if (!usesWhatsApp(channelOf(tpl))) continue;
    const { name, language } = templateRef(tpl.whatsapp);
    let list;
    try {
      list = cache.get(name) ?? (await client.listTemplates({ name }));
      cache.set(name, list);
    } catch (e) {
      if (!(e instanceof SpringEdgeWhatsAppError) || e.kind === "unknown" || e.kind === "retry") throw new Error(`could not read the WhatsApp templates (${errText(e)})`);
      problems.set(key, errText(e));
      continue;
    }
    const found = list.find((t) => String(t.language) === language);
    if (!found) { problems.set(key, `no WhatsApp template "${name}" in language "${language}"`); continue; }
    if (String(found.status ?? "").toUpperCase() !== "APPROVED") { problems.set(key, `WhatsApp template "${name}" is ${String(found.status).toLowerCase()}, not approved yet`); continue; }
    const sample = { party: "Asha", vchNo: "INV-1", billNo: "INV-1", amount: 1, dueAmount: 1, date: "2026-01-01", dueDate: "2026-01-01", daysOverdue: 1 };
    try { buildTemplateComponents(found, placeButtons(found, valuesForEvent(tpl.whatsapp, sample, cfg.company || "Company"))); } catch (e) { problems.set(key, errText(e)); continue; }
    templates.set(key, found);
  }
  return { templates, problems };
}

/** Idempotency-Key for one event, the same on every pass, so a retry is never sent or charged twice. */
export const keyFor = (cfg, id) => idempotencyKey("se-tally", cfg.source, id);

/**
 * Send one event's WhatsApp template. Returns { ok, messageId } or { ok:false, kind, code, detail, canFallBack }.
 * kind: invalid | refused | retry (HTTP 429 still after the library's own waits) | unknown (may have been sent).
 */
export async function sendWhatsApp(cfg, client, template, key, ev, to, id) {
  try {
    const values = placeButtons(template, valuesForEvent(cfg.templates[key].whatsapp, ev, cfg.company));
    const r = await client.sendTemplateWithValues(to, template, values, { idempotencyKey: keyFor(cfg, id), reference: String(id).slice(0, 512) });
    return { ok: true, messageId: r.messageId };
  } catch (e) {
    if (!(e instanceof SpringEdgeWhatsAppError)) return { ok: false, kind: "unknown", code: null, detail: e.message, canFallBack: false };
    const detail = [e.details ?? e.message, e.code != null ? `(code ${e.code})` : ""].filter(Boolean).join(" ");
    return { ok: false, kind: e.kind, code: e.code, detail, canFallBack: e.canFallBackToSms && e.kind !== "retry" };
  }
}

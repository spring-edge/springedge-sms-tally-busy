import { readFileSync } from "node:fs";
import path from "node:path";
import { DEFAULT_VOUCHER_TYPES } from "./sources.js";
import { unknownPlaceholders } from "./template.js";
import { CHANNELS, channelOf, mappingProblems, usesSms, usesWhatsApp } from "./whatsapp.js";

const BUSY_VOUCHER_COLS = ["vchNo", "date", "party", "amount"];
const BUSY_BILL_COLS = ["billNo", "party", "balance"];

/**
 * Reads and checks config.json. Relative paths resolve against the config file. SPRINGEDGE_API_KEY overrides "apiKey".
 * `serviceUrl` is an optional override of the fixed API address. `sendOnly` (used by the test, balance, headers, templates, check and status commands) skips the source and template checks.
 */
export function loadConfig(file, env = process.env, { sendOnly = false } = {}) {
  const cfg = JSON.parse(readFileSync(file, "utf8"));
  const dir = path.dirname(path.resolve(file));
  const abs = (p) => (p ? path.resolve(dir, p) : p);
  const p = [];
  const apiKey = env.SPRINGEDGE_API_KEY || cfg.apiKey;
  if (cfg.serviceUrl != null && cfg.serviceUrl !== "" && !/^https?:\/\//.test(cfg.serviceUrl)) p.push('"serviceUrl" is optional (default https://web.springedge.com/api/) but must start with http:// or https:// when set');
  if (!apiKey || /^PASTE/i.test(apiKey)) p.push('"apiKey" (or SPRINGEDGE_API_KEY) is required');
  const templates = cfg.templates ?? {};
  const tplList = Object.values(templates);
  const whatsappOnly = tplList.length > 0 && tplList.every((t) => channelOf(t) === "whatsapp");
  if (!cfg.sender && !whatsappOnly) p.push('"sender" is required');
  const wantsWhatsApp = tplList.some((t) => usesWhatsApp(channelOf(t)));
  const wa = cfg.whatsapp;
  if (wa != null && (typeof wa !== "object" || Array.isArray(wa))) p.push('"whatsapp" must be an object with phoneNumberId and wabaId');
  else if (wantsWhatsApp || (wa && (wa.phoneNumberId || wa.wabaId))) {
    if (!wa?.phoneNumberId) p.push('"whatsapp.phoneNumberId" is required for WhatsApp (Spring Edge panel: WhatsApp > Connections)');
    if (!wa?.wabaId) p.push('"whatsapp.wabaId" is required for WhatsApp (Spring Edge panel: WhatsApp > Connections)');
    if (wa?.baseUrl && !/^https?:\/\//.test(wa.baseUrl)) p.push('"whatsapp.baseUrl" is optional but must start with http:// or https:// when set');
    if (wa?.fallbackCheckHours != null && !(Number.isFinite(wa.fallbackCheckHours) && wa.fallbackCheckHours >= 0)) p.push('"whatsapp.fallbackCheckHours" must be a number >= 0');
  }

  const reminders = { enabled: false, daysBeforeDue: [], daysAfterDue: [1, 7, 15], maxOverdueDays: 90, ...cfg.reminders };
  const source = cfg.source;
  if (!sendOnly) {
    if (!["tally", "busy"].includes(source)) p.push('"source" must be "tally" or "busy"');
    const kinds = Object.keys(templates);
    if (!kinds.length) p.push('"templates" needs at least one event (invoice, receipt, reminder)');
    for (const [k, t] of Object.entries(templates)) {
      const ch = channelOf(t);
      if (!CHANNELS.includes(ch)) { p.push(`"templates.${k}.channel" must be one of ${CHANNELS.map((c) => `"${c}"`).join(", ")}`); continue; }
      if (usesWhatsApp(ch)) p.push(...mappingProblems(k, t.whatsapp));
      if (!usesSms(ch)) continue;
      if (!t?.text) { p.push(`"templates.${k}.text" is required${ch === "sms" ? "" : ` (the SMS for channel "${ch}")`}`); continue; }
      const bad = unknownPlaceholders(t.text);
      if (bad.length) p.push(`"templates.${k}.text" uses unknown placeholder(s): ${bad.map((b) => `{${b}}`).join(" ")}`);
    }
    for (const k of ["daysBeforeDue", "daysAfterDue"]) if (!Array.isArray(reminders[k]) || reminders[k].some((n) => !Number.isInteger(n) || n < 0)) p.push(`"reminders.${k}" must be a list of whole numbers >= 0`);
    if (reminders.enabled && !templates.reminder) p.push('reminders are enabled but "templates.reminder" is missing');
    if (source === "busy") {
      const b = cfg.busy;
      if (!b) p.push('"busy" section is required for source "busy"');
      else {
        if (!b.vouchers && !(reminders.enabled && b.bills)) p.push('"busy.vouchers" is required (and "busy.bills" for reminders)');
        if (b.lookbackDays !== undefined && (!Number.isInteger(b.lookbackDays) || b.lookbackDays < 1 || b.lookbackDays > 90)) p.push('"busy.lookbackDays" must be a whole number from 1 to 90');
        // "busy.vouchers" is one export or a list of them (e.g. Sales Register + Receipt Register).
        const voucherList = Array.isArray(b.vouchers) ? b.vouchers : b.vouchers ? [b.vouchers] : [];
        if (Array.isArray(b.vouchers) && !b.vouchers.length) p.push('"busy.vouchers" is an empty list');
        const sections = [
          ...voucherList.map((s, i) => [Array.isArray(b.vouchers) ? `vouchers[${i}]` : "vouchers", BUSY_VOUCHER_COLS, s]),
          ["bills", BUSY_BILL_COLS, b.bills],
        ];
        for (const [name, cols, s] of sections) {
          if (!s) continue;
          if (typeof s !== "object" || Array.isArray(s)) { p.push(`"busy.${name}" must be an object`); continue; }
          if (!s.exportFile) p.push(`"busy.${name}.exportFile" is required`);
          if (s.format && !["csv", "xml", "xlsx"].includes(s.format)) p.push(`"busy.${name}.format" must be "csv", "xml" or "xlsx"`);
          if (s.format === "xml" && !s.xmlRowTag) p.push(`"busy.${name}.xmlRowTag" is required for xml`);
          for (const c of cols) if (!s.columns?.[c]) p.push(`"busy.${name}.columns.${c}" is required`);
          if (!s.columns?.mobile && !b.partyFile) p.push(`"busy.${name}.columns.mobile" is required unless "busy.partyFile" is set`);
          if (name.startsWith("vouchers") && !s.columns?.voucherType && !s.voucherType) p.push(`"busy.${name}.columns.voucherType" (or a fixed "busy.${name}.voucherType" such as "sale" or "receipt") is required`);
          if (name === "bills" && !s.columns?.dueDate && !s.columns?.billDate) p.push('"busy.bills.columns.dueDate" (or "busy.bills.columns.billDate", then due = bill date + "busy.defaultCreditDays") is required');
        }
      }
    }
  }
  if (p.length) throw new Error(`config.json: ${p.filter(Boolean).join("; ")}`);

  const tally = { url: "http://localhost:9000", mobileFields: ["LEDGERMOBILE", "LEDGERPHONE"], dateOrder: "dmy", defaultCreditDays: 30, lookbackDays: 7, amountField: "AMOUNT", voucherTypes: DEFAULT_VOUCHER_TYPES, ...cfg.tally };
  const busyDefaults = { delimiter: ",", voucherTypes: DEFAULT_VOUCHER_TYPES };
  const b = cfg.busy;
  return {
    intervalMinutes: 15, retries: 3, checkTemplates: true, maxSendsPerRun: 50, sendExistingOnFirstRun: false, dryRun: false, company: "",
    ...cfg, apiKey, templates, reminders, tally,
    whatsapp: wa && typeof wa === "object" ? { fallbackCheckHours: 24, ...wa } : null,
    busy: b && {
      dateOrder: "dmy", defaultCreditDays: 30, lookbackDays: 7, partyColumns: { party: "Party Name", mobile: "Mobile" }, delimiter: ",", ...b,
      partyFile: abs(b.partyFile),
      // Always a list after loading: one entry per export file.
      vouchers: b.vouchers && (Array.isArray(b.vouchers) ? b.vouchers : [b.vouchers]).map((v) => ({ ...busyDefaults, ...v, exportFile: abs(v.exportFile) })),
      bills: b.bills && { ...busyDefaults, ...b.bills, exportFile: abs(b.bills.exportFile) },
    },
    ledgerFile: abs(cfg.ledgerFile ?? "sent-ledger.json"),
    logFile: abs(cfg.logFile ?? "connector.log"),
  };
}

// Talks to TallyPrime's local XML-over-HTTP server (default http://localhost:9000): builds the request
// envelopes and reads the answers. Tag and field names follow Tally's public developer docs and are
// UNVERIFIED until a Tally trial (see README "To verify"); the parsers are tolerant of case and extra tags.

import { parseAmount, parseDate } from "./normalize.js";
import { xmlToObjects } from "./xml.js";

const esc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]);
const unescapeXml = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const ymd = (d) => d.toISOString().slice(0, 10).replace(/-/g, "");

function statics(company, extra = "") {
  return `<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>${company ? `<SVCURRENTCOMPANY>${esc(company)}</SVCURRENTCOMPANY>` : ""}${extra}`;
}

/** Bills Receivable report as of `asOf` (a Date). Answer: BILLFIXED / BILLCL / BILLDUE groups. */
export function billsRequest({ company, asOf = new Date() }) {
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Data</TYPE><ID>Bills Receivable</ID></HEADER>` +
    `<BODY><DESC><STATICVARIABLES>${statics(company, `<SVTODATE>${ymd(asOf)}</SVTODATE>`)}</STATICVARIABLES></DESC></BODY></ENVELOPE>`;
}

/** Vouchers dated `from`..`to` (Dates) as a Collection. Filtering by type is done on our side. */
export function vouchersRequest({ company, from, to }) {
  const fetch = ["Date", "VoucherTypeName", "VoucherNumber", "PartyLedgerName", "Amount", "GUID", "MasterID", "AlterID", "IsCancelled", "IsOptional"];
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>SpringEdgeVouchers</ID></HEADER>` +
    `<BODY><DESC><STATICVARIABLES>${statics(company, `<SVFROMDATE>${ymd(from)}</SVFROMDATE><SVTODATE>${ymd(to)}</SVTODATE>`)}</STATICVARIABLES>` +
    `<TDL><TDLMESSAGE><COLLECTION NAME="SpringEdgeVouchers" ISMODIFY="No"><TYPE>Voucher</TYPE>` +
    `<NATIVEMETHOD>${fetch.join("</NATIVEMETHOD><NATIVEMETHOD>")}</NATIVEMETHOD></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
}

/** Ledger masters with their phone fields (e.g. LEDGERMOBILE, LEDGERPHONE). */
export function ledgersRequest({ company, mobileFields }) {
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>SpringEdgeLedgers</ID></HEADER>` +
    `<BODY><DESC><STATICVARIABLES>${statics(company)}</STATICVARIABLES>` +
    `<TDL><TDLMESSAGE><COLLECTION NAME="SpringEdgeLedgers" ISMODIFY="No"><TYPE>Ledger</TYPE>` +
    `<NATIVEMETHOD>Name</NATIVEMETHOD>${mobileFields.map((f) => `<NATIVEMETHOD>${esc(f)}</NATIVEMETHOD>`).join("")}</COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
}

/** Tally may answer in UTF-16LE (BOM FF FE) or UTF-8; control characters like &#4; are stripped. */
export function decodeBody(buf) {
  const b = Buffer.from(buf);
  const text = b[0] === 0xff && b[1] === 0xfe ? b.subarray(2).toString("utf16le") : b.toString("utf8").replace(/^﻿/, "");
  return text.replace(/&#(?:[0-8]|1[1-2]|1[4-9]|2\d|3[01]);/g, "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
}

/** Tally reports problems inside a normal HTTP 200 (LINEERROR, "Unknown Request"); turn them into an Error. */
export function checkReply(text) {
  const err = text.match(/<LINEERROR>([\s\S]*?)<\/LINEERROR>/i)?.[1] ?? text.match(/<RESPONSE>\s*(Unknown Request[^<]*)/i)?.[1];
  if (err) throw new Error(`Tally refused the request: ${err.trim().slice(0, 200)}`);
  return text;
}

/** One POST to Tally. Throws a plain-English Error when Tally is not reachable or answers with an error. */
export async function postTally({ url, xml, fetchImpl = fetch, timeoutMs = 60_000 }) {
  let res;
  try {
    res = await fetchImpl(url, { method: "POST", headers: { "content-type": "text/xml; charset=utf-8" }, body: xml, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new Error(`cannot reach Tally at ${url} (${e.message}); is TallyPrime open with its HTTP server enabled?`);
  }
  if (!res.ok) throw new Error(`Tally answered HTTP ${res.status}`);
  return checkReply(decodeBody(await res.arrayBuffer()));
}

/** Tally dates: 20261120, or the display form 20-Nov-26 / 20-11-2026 (read with dateOrder). Null if unreadable. */
export function tallyDate(raw, order = "dmy") {
  const s = String(raw ?? "").trim();
  const m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  return m ? parseDate(`${m[1]}-${m[2]}-${m[3]}`) : parseDate(s, order);
}

const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/**
 * Bills from a Bills Receivable answer. Each bill is a BILLFIXED (date, ref, party) followed by its BILLCL
 * (pending amount) and BILLDUE (due date, or a credit period such as "30 Days"). Without a usable due date,
 * bill date + defaultCreditDays is used. Receivables may be signed either way, so the amount is taken as positive.
 * Rows with an unreadable date or amount are counted in `skipped`. Same party+ref is merged.
 */
export function parseBills(xml, { dateOrder = "dmy", defaultCreditDays = 30, mobiles = new Map() } = {}) {
  const bills = new Map();
  let skipped = 0, cur = null;
  const flush = () => {
    if (!cur) return;
    const { ref, party, date, closing, due } = cur;
    cur = null;
    if (!ref || !party) return;
    const balance = parseAmount(closing);
    const billDate = tallyDate(date, dateOrder);
    const days = String(due ?? "").match(/^(\d+)\s*days?$/i);
    const dueDate = tallyDate(due, dateOrder) ?? (billDate && addDays(billDate, days ? Number(days[1]) : defaultCreditDays));
    if (balance === null || !dueDate) { skipped++; return; }
    const amt = Math.abs(balance);
    const id = `${party.toLowerCase()}|${ref}`;
    const have = bills.get(id);
    if (have) { have.amount += amt; have.balance += amt; }
    else bills.set(id, { billNo: ref, party, mobile: mobiles.get(party.toLowerCase()) ?? "", amount: amt, dueDate, balance: amt });
  };
  const tag = (inner, name) => unescapeXml(inner.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "i"))?.[1].trim() ?? "");
  for (const m of xml.matchAll(/<(BILLFIXED|BILLCL|BILLDUE)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi)) {
    const kind = m[1].toUpperCase(), inner = m[2];
    if (kind === "BILLFIXED") { flush(); cur = { date: tag(inner, "BILLDATE"), ref: tag(inner, "BILLREF"), party: tag(inner, "BILLPARTY") }; }
    else if (cur) cur[kind === "BILLCL" ? "closing" : "due"] = inner.trim();
  }
  flush();
  return { bills: [...bills.values()], skipped };
}

/** Ledger name to phone number(s) from a Ledger collection; the first non-empty field in `fields` wins. */
export function parseMobiles(xml, fields = ["LEDGERMOBILE", "LEDGERPHONE"]) {
  const out = new Map();
  for (const r of xmlToObjects(xml, "LEDGER")) {
    const name = r.name;
    const mobile = fields.map((f) => r[f.toLowerCase()]).find(Boolean);
    if (name && mobile) out.set(name.toLowerCase(), mobile);
  }
  return out;
}

/**
 * Raw vouchers from a Voucher collection: { guid, alterId, masterId, type, vchNo, party, amount, date }.
 * Cancelled and optional vouchers are dropped (`dropped`); rows without GUID, number or party are blanks;
 * rows with an unreadable date or amount are counted in `skipped`.
 */
export function parseVouchers(xml, { dateOrder = "dmy", amountField = "AMOUNT" } = {}) {
  const out = [];
  let skipped = 0, dropped = 0;
  for (const r of xmlToObjects(xml, "VOUCHER")) {
    const type = r.vouchertypename || r.vchtype || "";
    const vchNo = r.vouchernumber ?? "", party = r.partyledgername ?? "", guid = r.guid || r.remoteid || "";
    if (!type || !vchNo || !party || !guid) continue;
    if (/^yes$/i.test(r.iscancelled ?? "") || /^yes$/i.test(r.isoptional ?? "")) { dropped++; continue; }
    const amount = parseAmount(r[amountField.toLowerCase()]);
    const date = tallyDate(r.date, dateOrder);
    if (amount === null || !date) { skipped++; continue; }
    out.push({ guid, alterId: r.alterid ?? "0", masterId: r.masterid ?? "", type, vchNo, party, amount: Math.abs(amount), date });
  }
  return { vouchers: out, skipped, dropped };
}

// Reads vouchers (events to SMS) and open bills (for reminders) from the configured source.
// Both return { vouchers: [{kind, id, vchNo, party, amount, date, mobile}], bills: [{billNo, party, mobile, balance, dueDate}], notes }.

import { readFileSync } from "node:fs";
import { csvToObjects, rowsToObjects } from "./csv.js";
import { parseAmount, parseDate, rowsToBills } from "./normalize.js";
import { parseBills, parseMobiles, parseVouchers, postTally, billsRequest, ledgersRequest, vouchersRequest } from "./tally.js";
import { xlsxRows } from "./xlsx.js";
import { xmlToObjects } from "./xml.js";

export const DEFAULT_VOUCHER_TYPES = { sales: "invoice", sale: "invoice", receipt: "receipt" };
const typeMap = (t) => new Map(Object.entries(t).map(([k, v]) => [k.trim().toLowerCase(), v]));

/** TallyPrime over its XML port. Read-only: exports only. */
export async function readTally(cfg, { fetchImpl = fetch, now = new Date(), wantBills = false } = {}) {
  const t = cfg.tally, notes = [];
  const mobiles = parseMobiles(await postTally({ url: t.url, xml: ledgersRequest({ company: t.company, mobileFields: t.mobileFields }), fetchImpl }), t.mobileFields);
  const from = new Date(now.getTime() - t.lookbackDays * 864e5);
  const xml = await postTally({ url: t.url, xml: vouchersRequest({ company: t.company, from, to: now }), fetchImpl });
  const parsed = parseVouchers(xml, { dateOrder: t.dateOrder, amountField: t.amountField });
  const types = typeMap(t.voucherTypes);
  const vouchers = [], seen = new Set();
  let ignored = 0;
  for (const v of parsed.vouchers) {
    const kind = types.get(v.type.toLowerCase());
    if (!kind) { ignored++; continue; }
    const id = `tally|${v.guid}`;
    if (seen.has(id)) continue;
    seen.add(id);
    vouchers.push({ kind, id, vchNo: v.vchNo, party: v.party, amount: v.amount, date: v.date, mobile: mobiles.get(v.party.toLowerCase()) ?? "" });
  }
  if (parsed.skipped) notes.push(`${parsed.skipped} voucher(s) skipped (unreadable date or amount)`);
  let bills = [];
  if (wantBills) {
    const b = parseBills(await postTally({ url: t.url, xml: billsRequest({ company: t.company, asOf: now }), fetchImpl }), { dateOrder: t.dateOrder, defaultCreditDays: t.defaultCreditDays, mobiles });
    bills = b.bills;
    if (b.skipped) notes.push(`${b.skipped} bill(s) skipped (unreadable date or amount)`);
  }
  return { vouchers, bills, notes };
}

/** Rows of a BUSY export (csv, flat xml or .xlsx: BUSY Magic exports Excel only). Format from config, else from the file name. */
function readTable(file, { format, delimiter, xmlRowTag, required }) {
  const kind = format ?? (/\.xlsx$/i.test(file) ? "xlsx" : "csv");
  if (kind === "xlsx") return rowsToObjects(xlsxRows(readFileSync(file)), required);
  const text = readFileSync(file, "utf8");
  return kind === "xml" ? xmlToObjects(text, xmlRowTag) : csvToObjects(text, required, delimiter);
}

function partyMobiles(b) {
  if (!b.partyFile) return new Map();
  const { party, mobile } = b.partyColumns;
  const rows = readTable(b.partyFile, { delimiter: b.delimiter, required: [party, mobile] });
  return new Map(rows.filter((r) => r[party.toLowerCase()]).map((r) => [r[party.toLowerCase()].toLowerCase(), r[mobile.toLowerCase()]]));
}

function readRows(sec, requiredCols) {
  return readTable(sec.exportFile, { format: sec.format, delimiter: sec.delimiter, xmlRowTag: sec.xmlRowTag, required: requiredCols.map((c) => sec.columns[c]) });
}

/** BUSY export folder (csv, flat xml or .xlsx), re-exported over a fixed file name. */
export function readBusy(cfg, { wantBills = false, now = new Date() } = {}) {
  const b = cfg.busy, notes = [], mobiles = partyMobiles(b);
  // Like Tally: only vouchers of the last lookbackDays are read, so a long export (a whole year) never brings back
  // vouchers the sent-ledger has already forgotten (it keeps 120 days).
  const from = new Date(now.getTime() - b.lookbackDays * 864e5).toISOString().slice(0, 10);
  const vouchers = [], seen = new Set();
  let skipped = 0;
  // One section per export (e.g. Sales Register and Receipt Register); ids are shared so a row in two exports is sent once.
  for (const v of b.vouchers ?? []) {
    const col = Object.fromEntries(Object.entries(v.columns).map(([k, x]) => [k, String(x).trim().toLowerCase()]));
    const types = typeMap(v.voucherTypes);
    // BUSY Magic's Sales Register has no voucher-type column ("Type" is the sale type): then every row is "voucherType".
    for (const r of readRows(v, [col.voucherType ? "voucherType" : "vchNo", "vchNo"])) {
      const type = (col.voucherType ? r[col.voucherType] ?? "" : v.voucherType ?? "").toLowerCase(), vchNo = r[col.vchNo] ?? "", party = r[col.party] ?? "";
      const kind = types.get(type);
      if (!type || !vchNo || !party || !kind) continue;
      const amount = parseAmount(r[col.amount]), date = parseDate(r[col.date], b.dateOrder);
      if (amount === null || !date) { skipped++; continue; }
      if (date < from) continue;
      const id = `busy|${type}|${vchNo}|${date}`;
      if (seen.has(id)) continue;
      seen.add(id);
      vouchers.push({ kind, id, vchNo, party, amount: Math.abs(amount), date, mobile: (col.mobile ? r[col.mobile] : "") || mobiles.get(party.toLowerCase()) || "" });
    }
  }
  if (skipped) notes.push(`${skipped} voucher row(s) skipped (unreadable date or amount); check "columns" and "dateOrder"`);
  let bills = [];
  if (wantBills) {
    if (!b.bills) throw new Error('reminders need "busy.bills" (outstanding export) in config');
    const s = b.bills;
    const r = rowsToBills(readRows(s, ["billNo", "party"]), s.columns, { dateOrder: b.dateOrder, creditDays: b.defaultCreditDays, mobiles });
    bills = r.bills;
    if (r.skipped) notes.push(`${r.skipped} bill row(s) skipped (unreadable date or amount)`);
    if (!bills.length) throw new Error("outstanding export has no usable bills; check \"busy.bills.columns\"");
  }
  return { vouchers, bills, notes };
}

export async function readSource(cfg, opts = {}) {
  return cfg.source === "tally" ? readTally(cfg, opts) : readBusy(cfg, opts);
}

// BUSY Magic exports reports to Excel only. These fixtures copy the layout of its real exports (3 Dec 2026):
// OpenXML SDK `x:` prefixes, title lines, no due-date column, and a "Type" column that is the sale type.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { buildZip } from "../scripts/pack.mjs";
import { parseDate } from "../src/normalize.js";
import { readBusy } from "../src/sources.js";
import { xlsxRows } from "../src/xlsx.js";
import { NOW, workspace } from "./helpers.js";

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");

function anXlsx(rows, { prefix = "x:" } = {}) {
  const x = (xml) => xml.replace(/<(\/?)(\w)/g, `<$1${prefix}$2`);
  const strings = [];
  const body = rows.map((row, r) => `<row r="${r + 1}">${row.map((v, c) => {
    if (v === "") return "";
    const ref = `${String.fromCharCode(65 + c)}${r + 1}`;
    if (typeof v === "number") return `<c r="${ref}"><v>${v}</v></c>`;
    strings.push(v);
    return `<c r="${ref}" t="s"><v>${strings.length - 1}</v></c>`;
  }).join("")}</row>`).join("");
  return buildZip([
    { name: "xl/sharedStrings.xml", data: Buffer.from(x(`<sst>${strings.map((s) => `<si><t>${esc(s)}</t></si>`).join("")}</sst>`)) },
    { name: "xl/worksheets/sheet1.xml", data: Buffer.from(x(`<worksheet><sheetData>${body}</sheetData></worksheet>`)) },
  ]);
}

const BILLS = [["Acme Test"], ["Bills Receivable (FIFO)"], ["Account", "Date", "Type", "Bill No.", "Bill Amt.", "Pending Amt.", "Days"],
  ["Acme Tester", "20-11-2026", "Sale", "   1/2026-27", 100, 100, ""], ["", "", "", "Total", 100, 100], ["Total", 100, 100]];
const SALES = [["Acme Test"], ["Sales Register"], ["Date", "Vch/Bill No", "Account", "Type", "Total Amount"],
  ["20-11-2026", "1/2026-27", "Acme Tester", "Central-Exempt", 100], ["Total", "", "", "", 100]];

function givenBusyMagic(over = {}) {
  const busy = {
    partyFile: "busy-parties.csv", partyColumns: { party: "Party Name", mobile: "Mobile" }, defaultCreditDays: 15,
    vouchers: { exportFile: "sales.xlsx", voucherType: "sale", columns: { vchNo: "Vch/Bill No", date: "Date", party: "Account", amount: "Total Amount" } },
    bills: { exportFile: "outstanding.xlsx", columns: { billNo: "Bill No.", party: "Account", billDate: "Date", amount: "Bill Amt.", balance: "Pending Amt." } },
    ...over,
  };
  const ws = workspace({ source: "busy", busy, reminders: { enabled: true } });
  writeFileSync(path.join(ws.dir, "sales.xlsx"), anXlsx(SALES));
  writeFileSync(path.join(ws.dir, "outstanding.xlsx"), anXlsx(BILLS));
  writeFileSync(path.join(ws.dir, "busy-parties.csv"), "Party Name,Mobile\nAcme Tester,9876543210\n");
  return ws;
}

test("xlsx: places cells by column letter and reads files with or without element prefixes", () => {
  // Arrange
  const prefixed = anXlsx([["a", "", "c"]]), plain = anXlsx([["a", "", "c"]], { prefix: "" });
  // Act
  const rows = [xlsxRows(prefixed), xlsxRows(plain)];
  // Assert
  assert.deepEqual(rows, [[["a", "", "c"]], [["a", "", "c"]]]);
});

test("busy source: BUSY Magic Sales Register with a fixed voucher type", () => {
  // Arrange
  const { cfg } = givenBusyMagic();
  // Act
  const { vouchers } = readBusy(cfg, { now: NOW });
  // Assert
  assert.deepEqual(vouchers.map((v) => [v.kind, v.vchNo, v.amount, v.date, v.mobile]), [["invoice", "1/2026-27", 100, "2026-11-20", "9876543210"]]);
});

test("busy source: BUSY Magic Bills Receivable has no due date, so due = bill date + defaultCreditDays", () => {
  // Arrange
  const { cfg } = givenBusyMagic();
  // Act
  const { bills } = readBusy(cfg, { wantBills: true, now: NOW });
  // Assert
  assert.deepEqual(bills.map((b) => [b.billNo, b.party, b.balance, b.dueDate]), [["1/2026-27", "Acme Tester", 100, "2026-12-05"]]);
});

test("config: asks for a voucher-type column or a fixed voucher type", () => {
  // Arrange
  const vouchers = { exportFile: "sales.xlsx", columns: { vchNo: "Vch/Bill No", date: "Date", party: "Account", amount: "Total Amount" } };
  // Act / Assert (the workspace helper loads config.json)
  assert.throws(() => givenBusyMagic({ vouchers }), /"busy.vouchers.voucherType"/);
});

test("parseDate reads an Excel date serial", () => {
  // Arrange / Act / Assert
  assert.equal(parseDate("46346"), "2026-11-20");
});

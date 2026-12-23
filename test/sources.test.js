import assert from "node:assert/strict";
import test from "node:test";
import { dueReminder, stages } from "../src/reminders.js";
import { readBusy, readTally } from "../src/sources.js";
import { aTally, busyCfg, NOW, workspace } from "./helpers.js";

test("tally source: invoices and receipts from sample XML, mobiles from ledgers, cancelled/other types dropped", async () => {
  const t = await aTally();
  try {
    const { cfg } = workspace({ tally: { url: t.url, company: "Demo Co" } });
    const { vouchers, bills } = await readTally(cfg, { now: NOW, wantBills: true });
    assert.deepEqual(vouchers.map((v) => [v.kind, v.vchNo, v.party, v.amount, v.date, v.mobile]), [
      ["invoice", "INV-120", "Sharma & Sons", 14500, "2026-11-25", "+91 98765 43210"],
      ["receipt", "RCT-31", "Verma Traders", 2000, "2026-11-26", "9811122233"],
    ]);
    assert.equal(bills.length, 3);
    assert.deepEqual(bills.find((b) => b.billNo === "INV-101"), { billNo: "INV-101", party: "Sharma & Sons", mobile: "+91 98765 43210", amount: 14500, dueDate: "2026-11-19", balance: 14500 });
    assert.equal(bills.find((b) => b.billNo === "INV-109").dueDate, "2026-12-05"); // 5-Nov + 30 days
    assert.match(t.requests[1], /<SVCURRENTCOMPANY>Demo Co<\/SVCURRENTCOMPANY>/);
  } finally { await t.close(); }
});

test("tally source: unreachable Tally gives a plain-English error", async () => {
  const { cfg } = workspace({ tally: { url: "http://127.0.0.1:1" } });
  await assert.rejects(readTally(cfg, { now: NOW }), /cannot reach Tally/);
});

test("busy source: vouchers csv with mobile column and party fallback; bills csv", () => {
  const { cfg } = workspace(busyCfg);
  const { vouchers, bills, notes } = readBusy(cfg, { wantBills: true, now: NOW });
  assert.deepEqual(vouchers.map((v) => [v.kind, v.vchNo, v.amount, v.date]), [["invoice", "INV-201", 14500, "2026-11-16"], ["receipt", "RCT-31", 8200, "2026-11-16"], ["invoice", "INV-202", 1000, "2026-11-17"]]);
  assert.equal(vouchers[2].mobile, ""); // no mobile in row, party not in party file
  assert.match(notes.join(), /1 voucher row\(s\) skipped/);
  assert.equal(bills.length, 6); // includes the zero-balance bill; the bad-date row is skipped
  assert.equal(bills.find((b) => b.billNo === "INV-107").balance, 15500.5);
  assert.equal(bills.find((b) => b.billNo === "INV-101").mobile, "98765 43210");
});

test("busy source: xml export", () => {
  const { cfg } = workspace({ source: "busy", busy: { vouchers: { exportFile: "busy-vouchers.csv", columns: { voucherType: "Vch Type", vchNo: "Vch No", date: "Date", party: "Party Name", amount: "Amount", mobile: "Mobile" } },
    bills: { exportFile: "busy-outstanding.xml", format: "xml", xmlRowTag: "Bill", columns: { billNo: "RefNo", party: "PartyName", dueDate: "DueDate", amount: "BillAmount", balance: "Pending", mobile: "Mobile" } } } });
  const { bills } = readBusy(cfg, { wantBills: true, now: NOW });
  assert.deepEqual(bills.map((b) => [b.billNo, b.party, b.balance]), [["INV-101", "Sharma & Sons", 125000], ["INV-102", "Verma Traders", 8200]]);
});

test("reminder stages: latest reached stage only, once per stage", () => {
  const sch = { daysBeforeDue: [3], daysAfterDue: [1, 7, 15], maxOverdueDays: 90 };
  assert.deepEqual(stages(sch), [-3, 1, 7, 15]);
  const bill = (dueDate, balance = 100) => ({ party: "P", billNo: "B1", dueDate, balance });
  assert.equal(dueReminder(bill("2026-12-05"), sch, NOW), null);               // 8 days before: nothing yet
  assert.equal(dueReminder(bill("2026-11-30"), sch, NOW).stage, -3);           // 3 days before
  assert.equal(dueReminder(bill("2026-11-27"), sch, NOW).stage, -3);           // due today: still stage -3 (day 1 not reached)
  assert.equal(dueReminder(bill("2026-11-19"), sch, NOW).stage, 7);            // 8 days overdue
  assert.equal(dueReminder(bill("2026-11-19"), sch, NOW).daysOverdue, 8);
  assert.equal(dueReminder(bill("2026-10-01"), sch, NOW).stage, 15);
  assert.equal(dueReminder(bill("2026-05-01"), sch, NOW), null);               // older than maxOverdueDays
  assert.equal(dueReminder(bill("2026-11-19", 0), sch, NOW), null);            // paid
  assert.notEqual(dueReminder(bill("2026-11-19"), sch, NOW).id, dueReminder(bill("2026-10-01"), sch, NOW).id);
});

// BUSY receipts (Sales Register + Receipt Register as two exports), the BUSY lookback window,
// and per-kind baselines (an event switched on later never messages old vouchers).
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { runOnce } from "../src/run.js";
import { readBusy } from "../src/sources.js";
import { aSpringEdge, noSleep, NOW, workspace } from "./helpers.js";

// NOW is 27 Nov 2026. Sales Register (fixed type "sale") and Receipt Register (fixed type "receipt"), BUSY Magic style.
const SALES = "Acme Traders\nSales Register\nDate,Vch/Bill No,Account,Type,Total Amount\n" +
  "25-11-2026,S-1,Sharma & Sons,Central-Exempt,1500\n" +
  "10-11-2026,S-OLD,Sharma & Sons,Central-Exempt,900\n";
const RECEIPTS = "Acme Traders\nReceipt Register\nDate,Vch/Bill No,Account,Amount\n" +
  "26-11-2026,R-1,\"Verma Traders, Pune\",2000\n" +
  "01-10-2026,R-OLD,\"Verma Traders, Pune\",50\n";

const twoExports = (extra = {}) => ({
  source: "busy",
  busy: {
    partyFile: "busy-parties.csv",
    vouchers: [
      { exportFile: "sales.csv", voucherType: "sale", voucherTypes: { sale: "invoice" }, columns: { vchNo: "Vch/Bill No", date: "Date", party: "Account", amount: "Total Amount" } },
      { exportFile: "receipts.csv", voucherType: "receipt", columns: { vchNo: "Vch/Bill No", date: "Date", party: "Account", amount: "Amount" } },
    ],
  },
  ...extra,
});

function givenTwoExports(extra, sales = SALES, receipts = RECEIPTS) {
  const ws = workspace(twoExports(extra));
  writeFileSync(path.join(ws.dir, "sales.csv"), sales);
  writeFileSync(path.join(ws.dir, "receipts.csv"), receipts);
  return ws;
}

const opts = (extra = {}) => ({ now: NOW, sleep: noSleep, ...extra });

test("busy: Sales Register + Receipt Register give invoices and receipts; older than lookbackDays are not read", () => {
  const { cfg } = givenTwoExports();
  const { vouchers } = readBusy(cfg, { now: NOW });
  assert.deepEqual(vouchers.map((v) => [v.kind, v.vchNo, v.amount, v.date, v.mobile]), [
    ["invoice", "S-1", 1500, "2026-11-25", "98765 43210"],
    ["receipt", "R-1", 2000, "2026-11-26", "+91-98111-22233 / 09822233344"],
  ]);
  // A longer window reads the older rows too.
  const { cfg: wide } = givenTwoExports();
  wide.busy.lookbackDays = 90;
  assert.deepEqual(readBusy(wide, { now: NOW }).vouchers.map((v) => v.vchNo), ["S-1", "S-OLD", "R-1", "R-OLD"]);
});

test("busy: one export object still works (older configs), and a list is checked entry by entry", () => {
  const ok = givenTwoExports();
  assert.ok(Array.isArray(ok.cfg.busy.vouchers));
  assert.throws(() => givenTwoExports({ busy: { partyFile: "busy-parties.csv", vouchers: [] } }), /"busy.vouchers" is an empty list/);
  assert.throws(() => givenTwoExports({ busy: { partyFile: "busy-parties.csv", vouchers: [
    { exportFile: "sales.csv", voucherType: "sale", columns: { vchNo: "Vch/Bill No", date: "Date", party: "Account", amount: "Total Amount" } },
    { exportFile: "receipts.csv", columns: { vchNo: "Vch/Bill No", date: "Date", party: "Account" } },
  ] } }), (e) => /busy\.vouchers\[1\]\.columns\.amount/.test(e.message) && /busy\.vouchers\[1\]\.columns\.voucherType/.test(e.message));
  assert.throws(() => givenTwoExports({ busy: { partyFile: "busy-parties.csv", lookbackDays: 0, vouchers: twoExports().busy.vouchers } }), /lookbackDays/);
});

test("busy: first pass is a baseline; then a new receipt is sent", async () => {
  const se = await aSpringEdge();
  try {
    const ws = givenTwoExports({ serviceUrl: se.url });
    let s = await runOnce(ws.cfg, opts());
    assert.equal(s.baseline, 2);
    assert.equal(s.sent, 0);
    writeFileSync(path.join(ws.dir, "receipts.csv"), RECEIPTS + "27-11-2026,R-2,\"Verma Traders, Pune\",700\n");
    s = await runOnce(ws.cfg, opts());
    assert.equal(s.sent, 1);
    assert.match(se.sends()[0].form.message, /received Rs 700/);
    assert.deepEqual(Object.keys(ws.ledger().kinds).sort(), ["invoice", "receipt"]);
  } finally { await se.close(); }
});

test("receipts switched on later: old receipts are recorded, not sent; new invoices still go out", async () => {
  const se = await aSpringEdge();
  try {
    // Running with invoices only (no receipt template).
    const ws = givenTwoExports({ serviceUrl: se.url, templates: { invoice: { text: "Dear {party}, invoice {voucher_no} for Rs {amount}. - {company}" } } });
    let s = await runOnce(ws.cfg, opts());
    assert.equal(s.baseline, 1);
    assert.deepEqual(Object.keys(ws.ledger().kinds), ["invoice"]);
    // The receipt template is added, and a new invoice arrives at the same time.
    const c = JSON.parse(readFileSync(ws.file, "utf8"));
    c.templates.receipt = { text: "Dear {party}, received Rs {amount} on {date} ({voucher_no}). - {company}" };
    writeFileSync(ws.file, JSON.stringify(c));
    writeFileSync(path.join(ws.dir, "sales.csv"), SALES + "27-11-2026,S-2,Sharma & Sons,Central-Exempt,400\n");
    const { cfg } = await import("../src/config.js").then((m) => ({ cfg: m.loadConfig(ws.file, {}, {}) }));
    const logs = [];
    s = await runOnce(cfg, opts({ log: (l) => logs.push(l) }));
    assert.equal(s.sent, 1, "the new invoice");
    assert.equal(s.baseline, 1, "R-1 recorded, not sent");
    assert.match(se.sends()[0].form.message, /invoice S-2/);
    assert.ok(logs.some((l) => /"receipt" is new in config.json/.test(l)));
    // From now on receipts are sent.
    writeFileSync(path.join(ws.dir, "receipts.csv"), RECEIPTS + "27-11-2026,R-2,\"Verma Traders, Pune\",700\n");
    s = await runOnce(cfg, opts());
    assert.equal(s.sent, 1);
    assert.match(se.sends()[1].form.message, /received Rs 700/);
  } finally { await se.close(); }
});

test("upgrade: a ledger from an older version (no kinds) does not hold back new vouchers", async () => {
  const se = await aSpringEdge();
  try {
    const ws = givenTwoExports({ serviceUrl: se.url });
    // Ledger written by 0.2.0: entries only. S-1 was sent then; R-1 is new since.
    writeFileSync(path.join(ws.dir, "sent-ledger.json"), JSON.stringify({ version: 1, entries: { "busy|sale|S-1|2026-11-25": { status: "sent", at: "2026-11-25T10:00:00.000Z" } } }));
    const s = await runOnce(ws.cfg, opts());
    assert.equal(s.baseline, 0);
    assert.equal(s.sent, 1);
    assert.match(se.sends()[0].form.message, /R-1/);
    assert.deepEqual(Object.keys(ws.ledger().kinds).sort(), ["invoice", "receipt"]);
  } finally { await se.close(); }
});

test("dry run marks nothing: the real first pass is still a baseline", async () => {
  const se = await aSpringEdge();
  try {
    const ws = givenTwoExports({ serviceUrl: se.url, dryRun: true });
    await runOnce(ws.cfg, opts());
    const real = { ...ws.cfg, dryRun: false };
    const s = await runOnce(real, opts());
    assert.equal(s.baseline, 2);
    assert.equal(s.sent, 0);
  } finally { await se.close(); }
});

test("receipts switched on, and the pass stops half-way: the old receipts are still baselined and later receipts are sent", async () => {
  // The first send (the new invoice S-2) is refused with an account error, which stops the pass.
  const se = await aSpringEdge([[200, JSON.stringify({ error: "Insufficent Funds" })]]);
  try {
    const ws = givenTwoExports({ serviceUrl: se.url, templates: { invoice: { text: "Dear {party}, invoice {voucher_no} for Rs {amount}. - {company}" } } });
    await runOnce(ws.cfg, opts());
    const c = JSON.parse(readFileSync(ws.file, "utf8"));
    c.templates.receipt = { text: "Dear {party}, received Rs {amount} on {date} ({voucher_no}). - {company}" };
    writeFileSync(ws.file, JSON.stringify(c));
    writeFileSync(path.join(ws.dir, "sales.csv"), SALES + "27-11-2026,S-2,Sharma & Sons,Central-Exempt,400\n");
    const { loadConfig } = await import("../src/config.js");
    const cfg = loadConfig(ws.file, {}, {});
    await assert.rejects(runOnce(cfg, opts()), /Insufficent Funds/);
    assert.equal(ws.ledger().entries["busy|receipt|R-1|2026-11-26"].status, "baseline");
    assert.ok("receipt" in ws.ledger().kinds);
    // Next pass: the invoice is retried and a receipt that arrived meanwhile is sent, not taken for an old one.
    writeFileSync(path.join(ws.dir, "receipts.csv"), RECEIPTS + "27-11-2026,R-2,\"Verma Traders, Pune\",700\n");
    const s = await runOnce(cfg, opts());
    assert.equal(s.baseline, 0);
    assert.equal(s.sent, 2);
    assert.deepEqual(se.sends().slice(1).map((r) => /S-2|R-2/.exec(r.form.message)?.[0]).sort(), ["R-2", "S-2"]);
  } finally { await se.close(); }
});

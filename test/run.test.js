import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.js";
import { main } from "../src/cli.js";
import { runOnce } from "../src/run.js";
import { aSpringEdge, aTally, busyCfg, noSleep, NOW, workspace } from "./helpers.js";

const opts = (se, extra = {}) => ({ now: NOW, sleep: noSleep, ...extra });

async function tallyWs(se, t, extra = {}) {
  return workspace({ serviceUrl: se.url, tally: { url: t.url }, ...extra });
}

test("first run is a baseline: nothing sent, everything recorded; next run sends only new vouchers", async () => {
  const se = await aSpringEdge(), t = await aTally();
  try {
    const { cfg, ledger } = await tallyWs(se, t);
    const s1 = await runOnce(cfg, opts());
    assert.equal(s1.sent, 0);
    assert.equal(s1.baseline, 2);
    assert.equal(se.sends().length, 0);
    assert.equal(Object.keys(ledger().entries).length, 2);
    const s2 = await runOnce(cfg, opts());
    assert.equal(s2.sent, 0);
    assert.equal(se.sends().length, 0);
  } finally { await se.close(); await t.close(); }
});

test("sendExistingOnFirstRun sends invoice + receipt once, never twice", async () => {
  const se = await aSpringEdge(), t = await aTally();
  try {
    const { cfg, ledger } = await tallyWs(se, t, { sendExistingOnFirstRun: true });
    const s1 = await runOnce(cfg, opts());
    assert.equal(s1.sent, 2);
    const [inv, rec] = se.sends().map((r) => r.form);
    assert.equal(inv.to, "919876543210");
    assert.equal(inv.message, "Dear Sharma & Sons, invoice INV-120 dated 25-11-2026 for Rs 14,500.00. - Acme");
    assert.deepEqual(Object.keys(inv).sort(), ["apikey", "format", "message", "sender", "to"]); // no DLT parameters
    assert.equal(rec.to, "919811122233");
    assert.equal(rec.message, "Dear Verma Traders, received Rs 2,000.00 on 26-11-2026 (RCT-31). - Acme");
    assert.equal(Object.values(ledger().entries).every((e) => e.status === "sent"), true);
    const s2 = await runOnce(cfg, opts());
    assert.equal(s2.sent, 0);
    assert.equal(se.sends().length, 2); // same voucher never SMSed twice
  } finally { await se.close(); await t.close(); }
});

test("fatal account errors stop the run; per-message errors do not; sends are throttled", async () => {
  const t = await aTally();
  try {
    for (const body of ["Insufficent Funds", "Invalid Credentials or Inactive Account", "Invalid API Key", JSON.stringify({ error: "Invalid Sender ID" }), "Promo Time Exceeded."]) {
      const se = await aSpringEdge([[200, body]]);
      try {
        const { cfg, ledger } = await tallyWs(se, t, { sendExistingOnFirstRun: true });
        await assert.rejects(runOnce(cfg, opts()), /refused the account/);
        assert.equal(se.sends().length, 1);
        assert.deepEqual(ledger().entries, {});
      } finally { await se.close(); }
    }
    const se = await aSpringEdge([[200, "Invalid Template Match"]]);
    try {
      const { cfg, ledger } = await tallyWs(se, t, { sendExistingOnFirstRun: true });
      const slept = [];
      const s = await runOnce(cfg, { now: NOW, sleep: async (ms) => { slept.push(ms); } });
      assert.equal(s.rejected, 1);
      assert.equal(s.sent, 1);
      assert.equal(Object.values(ledger().entries).filter((e) => e.status === "rejected").length, 1);
      assert.ok(slept.some((ms) => ms > 0 && ms <= 250)); // gap between two sends keeps under 300 sends/min
    } finally { await se.close(); }
  } finally { await t.close(); }
});

test("dry-run prints messages, sends nothing, writes no ledger", async () => {
  const se = await aSpringEdge(), t = await aTally();
  try {
    const { cfg, dir } = await tallyWs(se, t, { sendExistingOnFirstRun: true, dryRun: true });
    const printed = [];
    const s = await runOnce(cfg, { ...opts(), print: (l) => printed.push(l) });
    assert.equal(s.dryRun, 2);
    assert.equal(se.sends().length, 0);
    assert.equal(printed.length, 2);
    assert.match(printed[0], /^\[dry-run\] to 919876543210: Dear Sharma/);
    assert.equal(existsSync(`${dir}/sent-ledger.json`), false);
  } finally { await se.close(); await t.close(); }
});

test("reminders from Tally bills: one per bill per stage, not repeated", async () => {
  const se = await aSpringEdge(), t = await aTally();
  try {
    const { cfg } = await tallyWs(se, t, { reminders: { enabled: true, daysBeforeDue: [3], daysAfterDue: [1, 7, 15] } });
    const s1 = await runOnce(cfg, opts());   // first run: vouchers baselined, reminders still go
    assert.equal(s1.baseline, 2);
    assert.equal(s1.sent, 1);
    assert.equal(se.sends()[0].form.message, "Dear Sharma & Sons, Rs 14,500.00 bill INV-101 due 19-11-2026, 8 days overdue. - Acme");
    await runOnce(cfg, opts());
    assert.equal(se.sends().length, 1);
    // 8 days later: INV-101 reaches stage 15, and Verma's INV-109 (due 5-Dec) reaches its 3-days-before stage -> two more
    const later = new Date(NOW.getTime() + 8 * 864e5);
    await runOnce(cfg, { ...opts(), now: later });
    assert.equal(se.sends().length, 3);
    assert.match(se.sends()[1].form.message, /INV-101 due 19-11-2026, 16 days overdue/);
    assert.match(se.sends()[2].form.message, /INV-109 due 05-12-2026/);
    await runOnce(cfg, { ...opts(), now: later });
    assert.equal(se.sends().length, 3);
  } finally { await se.close(); await t.close(); }
});

test("5xx / dropped connection: never resent, marked unconfirmed; 4xx rejection is recorded and not retried", async () => {
  const t = await aTally();
  const down = await aSpringEdge([[503, "x"]]);
  try {
    const { cfg, ledger } = await tallyWs(down, t, { sendExistingOnFirstRun: true });
    await assert.rejects(runOnce(cfg, opts()), /not reachable or failing.*unconfirmed/);
    assert.equal(down.sends().length, 1); // no blind retry: the message may have been accepted
    assert.deepEqual(Object.values(ledger().entries).map((e) => e.status), ["unconfirmed"]);
    const s = await runOnce(cfg, opts()); // next pass sends only the other voucher, never the unconfirmed one again
    assert.equal(s.sent, 1);
    assert.equal(down.sends().length, 2);
  } finally { await down.close(); }
  const drop = await aSpringEdge([[0, ""]]);
  try {
    const { cfg, ledger } = await tallyWs(drop, t, { sendExistingOnFirstRun: true });
    await assert.rejects(runOnce(cfg, opts()), /not reachable or failing/);
    assert.equal(drop.sends().length, 1);
    assert.equal(Object.values(ledger().entries)[0].status, "unconfirmed");
  } finally { await drop.close(); }
  const se = await aSpringEdge([[400, '{"status":"error","message":"template mismatch"}']]);
  try {
    const { cfg, ledger } = await tallyWs(se, t, { sendExistingOnFirstRun: true });
    const s = await runOnce(cfg, opts());
    assert.equal(s.rejected, 1);
    assert.equal(s.sent, 1);
    assert.deepEqual(Object.values(ledger().entries).map((e) => e.status).sort(), ["rejected", "sent"]);
    await runOnce(cfg, opts());
    assert.equal(se.sends().length, 2);
  } finally { await se.close(); await t.close(); }
});

test("HTTP 429: waits Retry-After then continues; the refused message is sent once it is accepted", async () => {
  const t = await aTally();
  const se = await aSpringEdge([[429, "slow down", { "retry-after": "7" }]]);
  try {
    const { cfg, ledger } = await tallyWs(se, t, { sendExistingOnFirstRun: true });
    const slept = [];
    const s = await runOnce(cfg, { now: NOW, sleep: async (ms) => { slept.push(ms); } });
    assert.ok(slept.includes(7000));
    assert.equal(s.sent, 2);
    assert.equal(se.sends().length, 3); // 429, then the same message again, then the second voucher
    assert.equal(se.sends()[0].form.message, se.sends()[1].form.message);
    assert.deepEqual(Object.values(ledger().entries).map((e) => e.status), ["sent", "sent"]);
  } finally { await se.close(); }
  const stuck = await aSpringEdge([[429, "x", { "retry-after": "1" }], [429, "x", { "retry-after": "1" }]]);
  try {
    const { cfg, ledger } = await tallyWs(stuck, t, { sendExistingOnFirstRun: true, retries: 1 });
    await assert.rejects(runOnce(cfg, opts()), /rate limiting/);
    assert.deepEqual(ledger().entries, {}); // refused, so nothing recorded and the next run sends it
  } finally { await stuck.close(); await t.close(); }
});

test("send log records groupID and MessageIDs per sent SMS", async () => {
  const se = await aSpringEdge(), t = await aTally();
  try {
    const { cfg, ledger } = await tallyWs(se, t, { sendExistingOnFirstRun: true });
    const lines = [];
    await runOnce(cfg, { ...opts(), log: (l) => lines.push(l) });
    const sent = Object.values(ledger().entries);
    assert.deepEqual(sent.map((e) => [e.groupId, e.messageIds]), [["61", ["61-1"]], ["61", ["61-2"]]]);
    assert.ok(lines.includes("sent: group 61, message ids 61-1"));
  } finally { await se.close(); await t.close(); }
});

test("run warns (does not stop) when a configured template matches no approved template", async () => {
  const t = await aTally();
  const se = await aSpringEdge();
  try {
    const { cfg } = await tallyWs(se, t, { sendExistingOnFirstRun: true });
    const lines = [];
    const s = await runOnce(cfg, { ...opts(), log: (l) => lines.push(l) });
    assert.equal(s.templateWarnings, 1); // the reminder template is not among the demo approved ones
    assert.ok(lines.some((l) => /template "reminder" matches none/.test(l)));
    assert.equal(s.sent, 2);
    assert.equal(se.calls("web/get_templates")[0].form.sender, "SEDEMO");
  } finally { await se.close(); }
  const bad = await aSpringEdge([], { templates: {} });
  try {
    const { cfg } = await tallyWs(bad, t, { sendExistingOnFirstRun: true });
    const lines = [];
    const s = await runOnce(cfg, { ...opts(), log: (l) => lines.push(l) });
    assert.equal(s.sent, 2);
    assert.ok(lines.some((l) => /could not check templates \(.*Invalid Sender ID/.test(l)));
  } finally { await bad.close(); await t.close(); }
});

test("maxSendsPerRun defers the rest; vouchers without a mobile are skipped, not recorded", async () => {
  const se = await aSpringEdge(), t = await aTally();
  try {
    const { cfg } = await tallyWs(se, t, { sendExistingOnFirstRun: true, maxSendsPerRun: 1 });
    const s = await runOnce(cfg, opts());
    assert.equal(s.sent, 1);
    assert.equal(s.deferred, 1);
    assert.equal((await runOnce(cfg, opts())).sent, 1);
  } finally { await se.close(); await t.close(); }
  const se2 = await aSpringEdge();
  try {
    const { cfg, ledger } = workspace({ ...busyCfg, serviceUrl: se2.url, sendExistingOnFirstRun: true });
    const s = await runOnce(cfg, opts());
    assert.equal(s.noMobile, 1); // INV-202 No Mobile Co
    assert.equal(s.sent, 2);
    assert.equal(Object.keys(ledger().entries).length, 2);
    assert.deepEqual(se2.sends().map((r) => r.form.to), ["919876543210", "919811122233"]);
  } finally { await se2.close(); }
});

test("busy source end to end with reminders", async () => {
  const se = await aSpringEdge();
  try {
    const { cfg } = workspace({ ...busyCfg, serviceUrl: se.url, reminders: { enabled: true, daysBeforeDue: [], daysAfterDue: [1, 7] } });
    const s = await runOnce(cfg, opts());
    assert.equal(s.baseline, 3);
    // bills as on 2026-11-27: INV-101 (12d), INV-107 (8d), INV-102 (17d) overdue -> stage 7; Gupta INV-110 due 25-Nov (2d) -> stage 1; No Mobile skipped; Paid Up zero; Bad Date skipped
    assert.equal(s.sent, 4);
    assert.equal(s.noMobile, 1);
    assert.equal(se.sends().filter((r) => /INV-107/.test(r.form.message)).length, 1);
    assert.match(se.sends().find((r) => /INV-110/.test(r.form.message)).form.message, /2 days overdue/);
  } finally { await se.close(); }
});

test("damaged ledger stops the run instead of resending everything", async () => {
  const se = await aSpringEdge(), t = await aTally();
  try {
    const { cfg, dir } = await tallyWs(se, t, { sendExistingOnFirstRun: true });
    writeFileSync(`${dir}/sent-ledger.json`, "{ not json");
    await assert.rejects(runOnce(cfg, opts()), /damaged/);
    assert.equal(se.sends().length, 0);
  } finally { await se.close(); await t.close(); }
});

test("cli: test, balance, run, dry-run and config errors", async () => {
  const se = await aSpringEdge(), t = await aTally();
  try {
    const { file, dir } = await tallyWs(se, t, { sendExistingOnFirstRun: true, logFile: "c.log" });
    const lines = [];
    const out = (l) => lines.push(l);
    assert.equal(await main(["test", "--config", file, "--to", "9876543210", "--message", "Ping"], { out }), 0);
    assert.equal(se.sends()[0].form.message, "Ping");
    assert.equal(lines.at(-1), "sent to 919876543210: group 61, message ids 61-1");
    assert.equal(await main(["balance", "--config", file], { out }), 0);
    assert.equal(lines.at(-1), '{"credits":101}');
    assert.equal(await main(["test", "--config", file], { out }), 2);
    assert.equal(await main(["run", "--config", file, "--dry-run"], { out, now: NOW, log: () => {} }), 0);
    assert.equal(se.sends().length, 1);
    assert.equal(await main(["run", "--config", file], { out, now: NOW, log: () => {} }), 0);
    assert.equal(se.sends().length, 3);
    assert.equal(await main(["bogus"], { out }), 2);
    writeFileSync(`${dir}/bad.json`, JSON.stringify({ serviceUrl: "x", source: "foo", templates: { invoice: { text: "{nope}" } } }));
    assert.equal(await main(["run", "--config", `${dir}/bad.json`], { out }), 1);
    assert.match(lines.at(-1), /serviceUrl.*apiKey.*sender.*source.*unknown placeholder/);
  } finally { await se.close(); await t.close(); }
});

test("cli: headers, templates, check, status", async () => {
  const se = await aSpringEdge(), t = await aTally();
  try {
    const { file } = await tallyWs(se, t, {
      templates: { invoice: { text: "Dear {party}, invoice {voucher_no} dated {date} for Rs {amount}. - {company}" }, otp: { text: "Mobile Number verification code is {voucher_no} Do not share it" } },
    });
    const lines = [];
    const run = async (args) => { lines.length = 0; const code = await main([...args, "--config", file], { out: (l) => lines.push(l), sleep: noSleep }); return [code, [...lines]]; };

    assert.deepEqual(await run(["headers"]), [0, ["SEDEMO\tTransactional\t3 template(s)", "624262\tPromotional\t1 template(s)"]]);
    const [c1, l1] = await run(["templates", "SEDEMO"]);
    assert.equal(c1, 0);
    assert.equal(l1[0], "SEDEMO: 3 approved template(s) ({#var#} = the part that may change)");
    assert.equal(l1[3], "3. Mobile Number verification code is {#var#} Do not share it");
    assert.equal(se.calls("web/get_templates")[0].form.sender, "SEDEMO");
    assert.equal((await run(["templates", "NOPE"]))[0], 1);
    assert.match(lines[0], /Invalid Sender ID/);

    const [c2, l2] = await run(["check"]);
    assert.equal(c2, 0);
    assert.deepEqual(l2, ["OK        invoice matches approved template 1", "OK        otp matches approved template 3"]);

    const [c3, l3] = await run(["status", "61-1"]);
    assert.equal(c3, 0);
    assert.deepEqual(l3, ["message 61-1: 1 row(s)", "61-1\t919876543210\tDELIVRD\t2026-11-30 10:00:00"]);
    assert.equal(se.calls("status/message")[0].form.messageid, "61-1");
    const [c4, l4] = await run(["status", "61"]);
    assert.equal(c4, 0);
    assert.equal(l4[0], "group 61: 2 row(s)");
    assert.match(l4[2], /AWAITED-DLR/);
    assert.equal(se.calls("status/group")[0].form.messagegid, "61");
    assert.equal((await run(["status"]))[0], 2);
    for (const r of se.requests) { assert.equal(r.method, "POST"); assert.match(r.type, /^application\/x-www-form-urlencoded/); assert.equal(r.form.apikey, "KEY123"); assert.equal(r.form.format, "json"); }
  } finally { await se.close(); await t.close(); }
});

test("cli: check fails with exit 1 on a template that matches no approved one", async () => {
  const se = await aSpringEdge(), t = await aTally();
  try {
    const { file } = await tallyWs(se, t, { templates: { invoice: { text: "Dear {party}, pay Rs {amount} now" } } });
    const lines = [];
    assert.equal(await main(["check", "--config", file], { out: (l) => lines.push(l) }), 1);
    assert.equal(lines[0], "MISMATCH  invoice matches none of the 3 approved template(s) of SEDEMO");
  } finally { await se.close(); await t.close(); }
});

test("serviceUrl is optional (default web.springedge.com) and an override is validated", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "se-cfg-"));
  const f = `${dir}/c.json`;
  writeFileSync(f, JSON.stringify({ apiKey: "K", sender: "S" }));
  assert.equal(loadConfig(f, {}, { sendOnly: true }).serviceUrl, undefined);
  writeFileSync(f, JSON.stringify({ apiKey: "K", sender: "S", serviceUrl: "ftp://x" }));
  assert.throws(() => loadConfig(f, {}, { sendOnly: true }), /serviceUrl/);
});

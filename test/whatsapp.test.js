// WhatsApp channel: run against a stand-in for the SpringEdge API (mock/server.mjs) plus the SMS and Tally mocks.
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import test, { after, before } from "node:test";
import { main } from "../src/cli.js";
import { loadConfig } from "../src/config.js";
import { runOnce } from "../src/run.js";
import { aSpringEdge, aTally, noSleep, NOW, workspace } from "./helpers.js";

let waServer, waBase;
before(async () => {
  const { createServer } = await import("../mock/server.mjs");
  waServer = createServer();
  await new Promise((r) => waServer.listen(0, "127.0.0.1", r));
  waBase = `http://127.0.0.1:${waServer.address().port}/v1`;
});
after(() => new Promise((r) => { waServer.close(r); waServer.closeAllConnections?.(); }));
const ctl = (p, b) => fetch(waBase + p, b ? { method: "POST", body: JSON.stringify(b) } : {}).then((r) => r.json());
const reset = () => ctl("/__mock/reset", {});
const stats = () => ctl("/__mock/stats");
const waSends = async () => (await stats()).sends;

const WA = () => ({ phoneNumberId: "PNID-MOCK", wabaId: "WABA-MOCK", baseUrl: waBase });
const INVOICE_SMS = "Dear {party}, invoice {voucher_no} dated {date} for Rs {amount}. - {company}";
const ORDER_UPDATE = { template: "order_update|en", body: ["{party}", "{voucher_no}"] };
const opts = (extra = {}) => ({ now: NOW, sleep: noSleep, ...extra });

async function setup(invoice, extra = {}) {
  const se = await aSpringEdge(), t = await aTally();
  const ws = workspace({
    serviceUrl: se.url, apiKey: "test-key", tally: { url: t.url }, sendExistingOnFirstRun: true, whatsapp: WA(),
    templates: {
      invoice,
      receipt: { text: "Dear {party}, received Rs {amount} on {date} ({voucher_no}). - {company}" },
    },
    ...extra,
  });
  return { se, t, ...ws, close: async () => { await se.close(); await t.close(); } };
}

/** A WhatsApp transport that answers `hook(req)` when it returns a reply, else passes the request to the mock. */
const via = (hook) => async (req) => {
  const fake = hook(req);
  if (fake) return { status: fake.status, headers: fake.headers ?? {}, body: new TextEncoder().encode(JSON.stringify(fake.body ?? {})) };
  const r = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body });
  const headers = {}; r.headers.forEach((v, k) => (headers[k] = v));
  return { status: r.status, headers, body: new Uint8Array(await r.arrayBuffer()) };
};

/** Reader that returns one invoice voucher to the given number (for numbers the Tally samples do not have). */
const oneVoucher = (mobile, id = "guid-x") => async () => ({ vouchers: [{ id, kind: "invoice", party: "Asha", vchNo: "INV-9", amount: 100, date: "2026-11-26", mobile }], bills: [], notes: [] });

test("config: channel and WhatsApp mapping are checked; SMS-only configs are unchanged", () => {
  const base = { templates: { invoice: { text: INVOICE_SMS } } };
  assert.equal(workspace(base).cfg.whatsapp, null);
  assert.throws(() => workspace({ templates: { invoice: { text: INVOICE_SMS, channel: "telegram" } } }), /channel" must be one of/);
  assert.throws(() => workspace({ templates: { invoice: { channel: "whatsapp", whatsapp: ORDER_UPDATE } } }), /whatsapp.phoneNumberId" is required/);
  assert.throws(() => workspace({ whatsapp: WA(), templates: { invoice: { channel: "whatsapp" } } }), /whatsapp" is required for channel WhatsApp/);
  assert.throws(() => workspace({ whatsapp: WA(), templates: { invoice: { channel: "whatsapp", whatsapp: { template: "order_update" } } } }), /language" is required/);
  assert.throws(() => workspace({ whatsapp: WA(), templates: { invoice: { channel: "whatsapp", whatsapp: { template: "x|en", body: ["{name}"] } } } }), /unknown placeholder\(s\): \{name\}/);
  assert.throws(() => workspace({ whatsapp: WA(), templates: { invoice: { channel: "whatsapp-then-sms", whatsapp: ORDER_UPDATE } } }), /templates.invoice.text" is required \(the SMS for channel "whatsapp-then-sms"\)/);
  // WhatsApp only: no SMS text and no sender needed
  const { cfg } = workspace({ sender: "", whatsapp: WA(), templates: { invoice: { channel: "whatsapp", whatsapp: ORDER_UPDATE } } });
  assert.equal(cfg.whatsapp.fallbackCheckHours, 24);
});

test("channel whatsapp: template filled from the voucher, idempotency key, ledger; never sent twice; other events stay on SMS", async () => {
  await reset();
  const s = await setup({ channel: "whatsapp", whatsapp: ORDER_UPDATE });
  try {
    const sum = await runOnce(s.cfg, opts());
    assert.equal(sum.whatsapp, 1);
    assert.equal(sum.sent, 1, "the receipt went by SMS");
    const last = (await stats()).last;
    assert.equal(last.to, "919876543210");
    assert.equal(last.template.name, "order_update");
    assert.deepEqual(last.template.components[0].parameters.map((p) => p.text), ["Sharma & Sons", "INV-120"]);
    assert.ok(last.biz_opaque_callback_data);
    assert.equal(s.se.sends().length, 1);
    assert.equal(s.se.sends()[0].form.to, "919811122233");
    const entries = Object.values(s.ledger().entries);
    const waEntry = entries.find((e) => e.channel === "whatsapp");
    assert.equal(waEntry.status, "sent");
    assert.match(waEntry.wa.messageId, /^wamid\./);
    assert.equal(waEntry.watch, undefined, "only whatsapp-then-sms is watched");
    await runOnce(s.cfg, opts());
    assert.equal(await waSends(), 1);
    assert.equal(s.se.sends().length, 1);
    // Ledger lost: the same Idempotency-Key means SpringEdge does not send (or charge) it again.
    rmSync(s.cfg.ledgerFile);
    await runOnce(s.cfg, opts());
    assert.equal(await waSends(), 1);
    const keys = (await stats()).requests;
    assert.ok(keys > 0);
  } finally { await s.close(); }
});

test("whatsapp-then-sms: not on WhatsApp -> SMS at once, recorded as a fallback, once", async () => {
  await reset();
  const s = await setup({ channel: "whatsapp-then-sms", text: INVOICE_SMS, whatsapp: ORDER_UPDATE });
  try {
    const sum = await runOnce(s.cfg, opts({ readImpl: oneVoucher("9999999999") }));
    assert.equal(sum.fallback, 1);
    assert.equal(sum.sent, 1);
    assert.equal(await waSends(), 0);
    assert.equal(s.se.sends()[0].form.message, "Dear Asha, invoice INV-9 dated 26-11-2026 for Rs 100.00. - Acme");
    const e = s.ledger().entries["guid-x"];
    assert.equal(e.status, "sent");
    assert.equal(e.fallback, true);
    assert.match(e.wa.detail, /131026/);
    await runOnce(s.cfg, opts({ readImpl: oneVoucher("9999999999") }));
    assert.equal(s.se.sends().length, 1);
  } finally { await s.close(); }
});

test("whatsapp-then-sms: WhatsApp later reports failed -> one SMS; delivered -> watching stops", async () => {
  await reset();
  const s = await setup({ channel: "whatsapp-then-sms", text: INVOICE_SMS, whatsapp: ORDER_UPDATE });
  try {
    const read = oneVoucher("9876543210");
    await runOnce(s.cfg, opts({ readImpl: read }));
    const e1 = s.ledger().entries["guid-x"];
    assert.equal(e1.watch, true);
    assert.equal(s.se.sends().length, 0);
    const failed = via((req) => (req.method === "GET" && req.url.includes("/messages/") ? { status: 200, body: { id: e1.wa.messageId, status: "failed", errors: [{ code: 131049, title: "Not delivered to keep the ecosystem healthy" }] } } : null));
    const sum = await runOnce(s.cfg, opts({ readImpl: read, now: new Date(NOW.getTime() + 36e5), waTransport: failed }));
    assert.equal(sum.fallback, 1);
    assert.equal(s.se.sends().length, 1);
    const e2 = s.ledger().entries["guid-x"];
    assert.equal(e2.fallback, true);
    assert.equal(e2.watch, undefined);
    assert.match(e2.wa.detail, /131049/);
    await runOnce(s.cfg, opts({ readImpl: read, now: new Date(NOW.getTime() + 72e5), waTransport: failed }));
    assert.equal(s.se.sends().length, 1, "never a second SMS");
    // delivered: watch removed, nothing sent
    const read2 = oneVoucher("9876543210", "guid-y");
    await runOnce(s.cfg, opts({ readImpl: read2 }));
    await runOnce(s.cfg, opts({ readImpl: read2, now: new Date(NOW.getTime() + 36e5) }));
    const e3 = s.ledger().entries["guid-y"];
    assert.equal(e3.watch, undefined);
    assert.equal(e3.wa.status, "delivered");
    assert.equal(s.se.sends().length, 1);
  } finally { await s.close(); }
});

test("both: WhatsApp and SMS; if the SMS step stops the run, the next pass sends only the SMS", async () => {
  await reset();
  const se = await aSpringEdge([[200, "Insufficent Funds"]]), t = await aTally();
  try {
    const { cfg, ledger } = workspace({ serviceUrl: se.url, apiKey: "test-key", tally: { url: t.url }, sendExistingOnFirstRun: true, whatsapp: WA(),
      templates: { invoice: { channel: "both", text: INVOICE_SMS, whatsapp: ORDER_UPDATE } } });
    const read = oneVoucher("9876543210");
    await assert.rejects(runOnce(cfg, opts({ readImpl: read })), /refused the account/);
    assert.equal(ledger().entries["guid-x"].status, "partial");
    assert.equal(await waSends(), 1);
    const sum = await runOnce(cfg, opts({ readImpl: read }));
    assert.equal(sum.sent, 1);
    assert.equal(await waSends(), 1, "WhatsApp not sent again");
    assert.equal(se.sends().length, 2);
    const e = ledger().entries["guid-x"];
    assert.equal(e.status, "sent");
    assert.match(e.wa.messageId, /^wamid\./);
    assert.ok(e.messageIds.length);
  } finally { await se.close(); await t.close(); }
});

test("no clear WhatsApp answer: unconfirmed, run stops, no SMS fallback, never resent", async () => {
  await reset();
  const s = await setup({ channel: "whatsapp-then-sms", text: INVOICE_SMS, whatsapp: ORDER_UPDATE });
  try {
    const read = oneVoucher("9876543210");
    const cfg = s.cfg;
    const down = via((req) => (req.method === "POST" ? { status: 503, body: {} } : null));
    await assert.rejects(runOnce(cfg, opts({ readImpl: read, waTransport: down })), /no clear answer/);
    assert.equal(s.ledger().entries["guid-x"].status, "unconfirmed");
    assert.equal(s.se.sends().length, 0);
    await runOnce(cfg, opts({ readImpl: read }));
    assert.equal(await waSends(), 0);
    assert.equal(s.se.sends().length, 0);
  } finally { await s.close(); }
});

test("wrong mapping or unapproved template stops the run before anything is sent", async () => {
  await reset();
  for (const [wa, re] of [
    [{ template: "order_update|en", body: ["{party}"] }, /invoice: .*2/],
    [{ template: "draft_offer|en" }, /draft_offer" is pending, not approved/],
    [{ template: "nope|en" }, /no WhatsApp template "nope"/],
    [{ template: "festive_offer|en", body: ["{party}"], header: "https://x.example/o.jpg", buttons: ["offers", "SAVE20", "extra"] }, /2 button\(s\) that take a value, but 3/],
  ]) {
    const s = await setup({ channel: "whatsapp", whatsapp: wa });
    try {
      await assert.rejects(runOnce(s.cfg, opts()), (e) => { assert.match(e.message, re); assert.match(e.message, /nothing sent/); return true; });
      assert.equal(await waSends(), 0);
      assert.equal(s.se.sends().length, 0);
    } finally { await s.close(); }
  }
});

test("header link and two button values land on the right buttons", async () => {
  await reset();
  const s = await setup({ channel: "whatsapp", whatsapp: { template: "festive_offer|en", body: ["{party}"], header: "https://x.example/o.jpg", buttons: ["offers/{voucher_no}", "SAVE20"] } });
  try {
    await runOnce(s.cfg, opts({ readImpl: oneVoucher("9876543210") }));
    const comps = (await stats()).last.template.components;
    assert.equal(comps.find((c) => c.type === "header").parameters[0].image.link, "https://x.example/o.jpg");
    const btns = comps.filter((c) => c.type === "button");
    assert.equal(btns.find((b) => b.sub_type === "url").parameters[0].text, "offers/INV-9");
    assert.equal(btns.find((b) => b.sub_type === "copy_code").parameters[0].coupon_code, "SAVE20");
  } finally { await s.close(); }
});

test("key without WhatsApp (190): WhatsApp-only run stops and records nothing; with fallback the SMS goes", async () => {
  await reset();
  const s = await setup({ channel: "whatsapp", whatsapp: ORDER_UPDATE }, { apiKey: "sms-only-key" });
  try {
    await assert.rejects(runOnce(s.cfg, opts()), /invoice: .*\(code 190\); stopped, nothing sent/);
    assert.equal(s.se.sends().length, 0);
    assert.equal(existsSync(s.cfg.ledgerFile), false, "stopped before the ledger was even started");
  } finally { await s.close(); }
  const f = await setup({ channel: "whatsapp-then-sms", text: INVOICE_SMS, whatsapp: ORDER_UPDATE }, { apiKey: "sms-only-key" });
  try {
    const logs = [];
    const sum = await runOnce(f.cfg, opts({ log: (l) => logs.push(l) }));
    assert.ok(logs.some((l) => /WhatsApp cannot be used for "invoice" .*190.*by SMS/.test(l)));
    assert.equal(sum.sent, 2);
    assert.equal(sum.fallback, 1);
    const inv = Object.values(f.ledger().entries).find((e) => e.channel);
    assert.equal(inv.fallback, true);
    assert.match(inv.wa.detail, /code 190/);
    await runOnce(f.cfg, opts());
    assert.equal(f.se.sends().length, 2, "not sent again");
    assert.equal(await waSends(), 0);
  } finally { await f.close(); }
});

test("WhatsApp unreachable while reading templates: run stops, nothing sent, not even the SMS fallback", async () => {
  await reset();
  const s = await setup({ channel: "whatsapp-then-sms", text: INVOICE_SMS, whatsapp: ORDER_UPDATE });
  try {
    const down = via(() => ({ status: 502, body: {} }));
    await assert.rejects(runOnce(s.cfg, opts({ waTransport: down })), /could not read the WhatsApp templates.*next run/);
    assert.equal(s.se.sends().length, 0);
  } finally { await s.close(); }
});

test("WhatsApp 429 after the library's own waits: run stops, nothing recorded, next pass sends once", async () => {
  await reset();
  const s = await setup({ channel: "whatsapp", whatsapp: ORDER_UPDATE });
  try {
    const read = oneVoucher("9876543210");
    const busy = via((req) => (req.method === "POST" ? { status: 429, headers: { "retry-after": "1" }, body: { error: { code: 130429, message: "Rate limit hit" } } } : null));
    await assert.rejects(runOnce(s.cfg, opts({ readImpl: read, waTransport: busy })), /WhatsApp is rate limiting/);
    assert.equal(s.ledger().entries["guid-x"], undefined);
    await reset();
    await runOnce(s.cfg, opts({ readImpl: read }));
    assert.equal(await waSends(), 1);
    assert.equal(s.ledger().entries["guid-x"].status, "sent");
  } finally { await s.close(); }
});

test("dry-run shows the WhatsApp template and the fallback SMS, sends nothing", async () => {
  await reset();
  const s = await setup({ channel: "whatsapp-then-sms", text: INVOICE_SMS, whatsapp: ORDER_UPDATE }, { dryRun: true });
  try {
    const lines = [];
    await runOnce(s.cfg, opts({ print: (l) => lines.push(l) }));
    assert.ok(lines.some((l) => l.startsWith("[dry-run] WhatsApp to 919876543210: template order_update (en)") && l.includes("Sharma & Sons")));
    assert.ok(lines.some((l) => l.includes("SMS instead if WhatsApp refuses or fails: Dear Sharma & Sons, invoice INV-120")));
    assert.equal(await waSends(), 0);
    assert.equal(s.se.sends().length, 0);
  } finally { await s.close(); }
});

test("CLI: whatsapp check, WhatsApp status and a one-message WhatsApp test", async () => {
  await reset();
  const s = await setup({ channel: "whatsapp", whatsapp: ORDER_UPDATE });
  try {
    const out = [];
    const deps = { out: (l) => out.push(l), env: {}, log: () => {}, sleep: noSleep };
    assert.equal(await main(["whatsapp", "--config", s.file], deps), 0);
    assert.ok(out.some((l) => l.includes("+91 98000 00000") && l.includes("GREEN")));
    assert.ok(out.some((l) => l.includes("order_update|en") && l.includes("{{1}} {{2}}")));
    assert.ok(out.some((l) => l.startsWith("OK        invoice -> order_update|en")));
    assert.ok(!out.some((l) => l.includes("draft_offer")), "only approved templates are listed");
    out.length = 0;
    assert.equal(await main(["test", "--config", s.file, "--to", "9876543210", "--whatsapp", "order_update|en", "--values", "Asha|#1"], deps), 0);
    const id = out[0].match(/(wamid\.\S+)/)[1];
    assert.equal(await waSends(), 1);
    out.length = 0;
    assert.equal(await main(["status", id, "--config", s.file], deps), 0);
    assert.match(out[0], /delivered to 919876543210/);
    out.length = 0;
    assert.equal(await main(["test", "--config", s.file, "--to", "9876543210", "--whatsapp", "appointment_reminder|en", "--values", "first_name=Asha|date=1 Jan"], deps), 0);
    assert.equal((await stats()).last.template.components[0].parameters[0].parameter_name, "first_name");
    out.length = 0;
    assert.equal(await main(["test", "--config", s.file, "--to", "9876543210", "--whatsapp", "order_update|en", "--values", "Asha"], deps), 1);
    assert.match(out[0], /FAILED: .*2/);
    // not set up
    const plain = workspace({ templates: { invoice: { text: INVOICE_SMS } } });
    out.length = 0;
    assert.equal(await main(["whatsapp", "--config", plain.file], deps), 1);
    assert.match(out[0], /WhatsApp is not set up/);
    // wrong phone number id
    const cfgJson = JSON.parse(readFileSync(s.file, "utf8"));
    cfgJson.whatsapp.phoneNumberId = "OTHER";
    writeFileSync(path.join(s.dir, "other.json"), JSON.stringify(cfgJson));
    out.length = 0;
    assert.equal(await main(["whatsapp", "--config", path.join(s.dir, "other.json")], deps), 1);
    assert.match(out[0], /not one of the 1 number/);
    assert.ok(loadConfig(s.file, {}));
  } finally { await s.close(); }
});

test("button values skip buttons that take none (e.g. a quick reply before the link)", async () => {
  const { placeButtons } = await import("../src/whatsapp.js");
  const tpl = { name: "t", language: "en", category: "UTILITY", components: [{ type: "BODY", text: "Hi" },
    { type: "BUTTONS", buttons: [{ type: "QUICK_REPLY", text: "Stop" }, { type: "URL", text: "Pay", url: "https://p.example/{{1}}" }, { type: "PHONE_NUMBER", text: "Call", phone_number: "+911" }, { type: "COPY_CODE", text: "Code" }] }] };
  assert.deepEqual(placeButtons(tpl, { buttons: { 0: "INV-1", 1: "SAVE" } }).buttons, { 1: "INV-1", 3: "SAVE" });
  assert.deepEqual(placeButtons(tpl, { buttons: { 1: "SAVE" } }).buttons, { 3: "SAVE" });
  assert.deepEqual(placeButtons({ ...tpl, category: "AUTHENTICATION" }, { body: ["1"], buttons: { 0: "x" } }), { body: ["1"] });
  assert.throws(() => placeButtons(tpl, { buttons: { 2: "x" } }), /2 button\(s\) that take a value, but 3/);
});

test("WhatsApp refuses the account at send time (WhatsApp only): run stops, nothing recorded for it", async () => {
  await reset();
  const s = await setup({ channel: "whatsapp", whatsapp: ORDER_UPDATE });
  try {
    const locked = via((req) => (req.method === "POST" ? { status: 400, body: { error: { code: 131031, message: "Account locked", error_data: { details: "Business account is locked" } } } } : null));
    await assert.rejects(runOnce(s.cfg, opts({ readImpl: oneVoucher("9876543210"), waTransport: locked })), /WhatsApp refused the account .*131031/);
    assert.equal(s.ledger().entries["guid-x"], undefined);
    // a refusal about this one message only (template paused) is recorded and the run goes on
    const paused = via((req) => (req.method === "POST" ? { status: 400, body: { error: { code: 132015, message: "Template paused", error_data: { details: "Template is paused" } } } } : null));
    const sum = await runOnce(s.cfg, opts({ readImpl: oneVoucher("9876543210"), waTransport: paused }));
    assert.equal(sum.rejected, 1);
    assert.equal(s.ledger().entries["guid-x"].status, "rejected");
  } finally { await s.close(); }
});

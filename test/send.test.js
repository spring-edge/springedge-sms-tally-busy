import assert from "node:assert/strict";
import test from "node:test";
import { normalisePhone, normalisePhones } from "../src/phone.js";
import { matchesApproved } from "../src/check.js";
import { apiBase, buildSendParams, classifyError, DEFAULT_BASE_URL, EP, getBalance, getHeaders, getStatus, getTemplates, interpretReply, needsUnicode, PARAM, retryAfterSeconds, sendSms } from "../src/send.js";
import { render, unknownPlaceholders, formatMoney } from "../src/template.js";
import { aSpringEdge } from "./helpers.js";

test("phone normalisation to 91XXXXXXXXXX", () => {
  for (const [raw, want] of [["9876543210", "919876543210"], ["+91 98765 43210", "919876543210"], ["09876543210", "919876543210"], ["91-98765-43210", "919876543210"], ["0091 9876543210", "919876543210"], ["(+91)9876543210", "919876543210"]])
    assert.equal(normalisePhone(raw), want, raw);
  for (const bad of ["", null, "12345", "5876543210", "022-2345678", "98765432101234"]) assert.equal(normalisePhone(bad), null, String(bad));
  assert.deepEqual(normalisePhones("+91-98111-22233 / 09822233344, 98111 22233"), ["919811122233", "919822233344"]);
});

test("unicode is detected automatically", () => {
  assert.equal(needsUnicode("Dear Sharma, invoice INV-1 for Rs 1,000.00 dated 20-11-2026. {ok} [x] ~ @ €"), false);
  assert.equal(needsUnicode("Amount ₹500"), true);
  assert.equal(needsUnicode("नमस्ते"), true);
  assert.equal(needsUnicode("smart ’quote"), true);
});

test("params: no DLT parameters, unicode only when needed, names are the constants", () => {
  const base = { apiKey: "K", sender: "S", to: "919876543210", message: "hi" };
  const p = buildSendParams(base);
  assert.deepEqual([...p.keys()], ["apikey", "sender", "to", "message", "format"]);
  assert.equal(p.get(PARAM.format), "json");
  const full = buildSendParams({ ...base, message: "₹5", label: "x", callbackUrl: "http://cb" });
  assert.equal(full.get("unicode"), "1");
  assert.equal(full.get("label"), "x");
  assert.equal(full.get("callbackurl"), "http://cb");
  assert.equal(p.has("unicode"), false);
  for (const k of ["entityid", "templateid"]) assert.equal(full.has(k), false);
});

test("reply interpretation: success, error field on HTTP 200, plain strings, 429, 5xx", () => {
  const ok = interpretReply(200, '{"groupID":61,"MessageIDs":"61-1,61-2","status":"AWAITED-DLR"}');
  assert.deepEqual([ok.ok, ok.groupId, ok.messageIds], [true, "61", ["61-1", "61-2"]]);
  assert.deepEqual(interpretReply(200, '{"groupID":7,"MessageIDs":["7-1"]}').messageIds, ["7-1"]);
  const table = [
    ["Invalid Input Data", "message"], ["Invalid Template Match", "message"], ["Invalid Mobile Numbers", "message"], ["Invalid Label", "message"], ["Invalid callback URL", "message"],
    ["Invalid API Key", "account"], ["Insufficent Funds", "account"], ["Insufficient Funds", "account"], ["Invalid Credentials or Inactive Account", "account"], ["Invalid Sender ID", "account"],
    ["Promo Time Exceeded.", "window"],
  ];
  for (const [text, kind] of table) for (const body of [text, JSON.stringify({ error: text }), JSON.stringify(text)]) {
    const r = interpretReply(200, body);
    assert.deepEqual([r.ok, r.kind, r.fatal, r.ambiguous, r.rateLimited], [false, kind, kind !== "message", false, false], body);
  }
  assert.equal(interpretReply(403, "Promo Time Exceeded.").fatal, true);
  assert.equal(interpretReply(400, "weird").fatal, false);
  assert.equal(interpretReply(200, "something unexpected").ok, false); // success needs MessageIDs/groupID
  const rl = interpretReply(429, "slow", { "retry-after": "12" });
  assert.deepEqual([rl.ok, rl.rateLimited, rl.retryAfter, rl.ambiguous], [false, true, 12, false]);
  assert.equal(interpretReply(429, "slow", {}).retryAfter, 60);
  assert.deepEqual([interpretReply(503, "down").ambiguous, interpretReply(503, "down").ok], [true, false]);
  assert.equal(classifyError("something new"), "message");
  assert.equal(retryAfterSeconds("5"), 5);
  assert.equal(retryAfterSeconds(new Date(Date.now() + 30_000).toUTCString()) <= 30, true);
});

test("apiBase: fixed default, optional override", () => {
  assert.equal(apiBase({}), DEFAULT_BASE_URL);
  assert.equal(DEFAULT_BASE_URL, "https://web.springedge.com/api/");
  assert.equal(apiBase({ serviceUrl: "http://h:1" }), "http://h:1/api/");
  assert.equal(apiBase({ serviceUrl: "http://h:1/api/" }), "http://h:1/api/");
  assert.equal(apiBase({ serviceUrl: "http://h:1/custom/" }), "http://h:1/custom/");
});

test("sendSms posts form-encoded to web/send on a mock Spring Edge", async () => {
  const se = await aSpringEdge();
  try {
    const cfg = { serviceUrl: `${se.url}/`, apiKey: "KEY", sender: "SEDEMO" };
    const r = await sendSms(cfg, { to: "+91 98765 43210", message: "Hello Rs 5" });
    assert.equal(r.ok, true);
    assert.equal(r.to, "919876543210");
    assert.deepEqual([r.groupId, r.messageIds], ["61", ["61-1"]]);
    const [req] = se.sends();
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/api/" + EP.send);
    assert.match(req.type, /^application\/x-www-form-urlencoded/);
    assert.deepEqual(req.form, { apikey: "KEY", sender: "SEDEMO", to: "919876543210", message: "Hello Rs 5", format: "json" });
    await sendSms(cfg, { to: "9876543210", message: "₹ unicode" });
    assert.deepEqual(se.sends()[1].form, { apikey: "KEY", sender: "SEDEMO", to: "919876543210", message: "₹ unicode", format: "json", unicode: "1" });
    const bad = await sendSms(cfg, { to: "123", message: "x" }); // invalid number never hits the network
    assert.equal(bad.ok, false);
    assert.equal(se.sends().length, 2);
  } finally { await se.close(); }
});

test("sendSms: 5xx and dropped connection are ambiguous (never retried), 429 is rate limited, errors on 200 are failures", async () => {
  const se = await aSpringEdge([[503, "busy"], [400, '{"status":"error"}'], [0, ""], [429, "x", { "retry-after": "3" }], [200, "Invalid Template Match"]]);
  try {
    const cfg = { serviceUrl: se.url, apiKey: "K", sender: "S" };
    const go = async () => sendSms(cfg, { to: "9876543210", message: "a" });
    assert.deepEqual(pick(await go()), [false, true, false]);
    assert.deepEqual(pick(await go()), [false, false, false]);
    assert.deepEqual(pick(await go()), [false, true, false]);
    const r = await go();
    assert.deepEqual([r.ok, r.rateLimited, r.retryAfter], [false, true, 3]);
    assert.equal((await go()).detail, "Invalid Template Match");
  } finally { await se.close(); }
});
const pick = (r) => [r.ok, !!r.ambiguous, !!r.rateLimited];

test("getBalance POSTs status/credit and reads the lowercase credits key; zero balance error throws", async () => {
  const se = await aSpringEdge();
  try {
    const b = await getBalance({ serviceUrl: se.url, apiKey: "KEY" });
    assert.equal(b.credits, 101);
    const req = se.requests[0];
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/api/status/credit");
    assert.deepEqual(req.form, { apikey: "KEY", format: "json" });
  } finally { await se.close(); }
  const zero = await aSpringEdge([], { readReply: () => [200, "Invalid Credentials or Inactive Account"] });
  try { await assert.rejects(getBalance({ serviceUrl: zero.url, apiKey: "K" }), /Invalid Credentials or Inactive Account/); } finally { await zero.close(); }
});

test("read calls wait Retry-After on 429 and try again", async () => {
  let n = 0;
  const se = await aSpringEdge([], { readReply: () => (n++ === 0 ? [429, "slow", { "retry-after": "4" }] : null) });
  try {
    const slept = [];
    const b = await getBalance({ serviceUrl: se.url, apiKey: "K" }, { sleep: async (ms) => { slept.push(ms); } });
    assert.equal(b.credits, 101);
    assert.deepEqual(slept, [4000]);
    assert.equal(se.calls("status/credit").length, 2);
  } finally { await se.close(); }
});

test("getHeaders, getTemplates, getStatus", async () => {
  const se = await aSpringEdge();
  try {
    const cfg = { serviceUrl: se.url, apiKey: "K", sender: "SEDEMO" };
    assert.deepEqual((await getHeaders(cfg)).map((h) => [h.header_name, h.type, h.templates]), [["SEDEMO", "Transactional", 3], ["624262", "Promotional", 1]]);
    const t = await getTemplates(cfg);
    assert.equal(t.templates.length, 3);
    assert.equal(se.calls("web/get_templates")[0].form.sender, "SEDEMO");
    assert.equal((await getStatus(cfg, "61-1")).kind, "message");
    assert.equal((await getStatus(cfg, "61")).rows.length, 2);
    assert.equal(se.calls("status/message").length, 1);
  } finally { await se.close(); }
});

test("template check: {#var#} is a wildcard, our {placeholders} count as values", () => {
  const ap = "Hello {#var#}, This is a {#var#} message from spring edge.";
  assert.equal(matchesApproved("Hello {party}, This is a {company} message from spring edge.", ap), true);
  assert.equal(matchesApproved("Hello Ravi, This is a test message from spring edge.", ap), true);
  assert.equal(matchesApproved("Hello {party}, This is a {company} message from spring edge", ap), false);
  assert.equal(matchesApproved("Hi {party}, This is a {company} message from spring edge.", ap), false);
  assert.equal(matchesApproved("Hello  {party},\nThis is a {company} message from spring edge.", ap), true); // whitespace is not significant
  assert.equal(matchesApproved("Rs 5 (a+b)", "Rs {#var#} (a+b)"), true); // regex characters are literal
  assert.equal(matchesApproved("Fixed", "Fixed text"), false);
});

test("templates", () => {
  assert.equal(render("Hi {party}, {amount}", { party: "A & B", amount: "1.00" }), "Hi A & B, 1.00");
  assert.equal(render("x {nope} {due_amount}", {}), "x {nope} ");
  assert.deepEqual(unknownPlaceholders("{party} {foo} {bar}"), ["foo", "bar"]);
  assert.equal(formatMoney(125000), "1,25,000.00");
});

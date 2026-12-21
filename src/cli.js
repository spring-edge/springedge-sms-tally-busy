#!/usr/bin/env node
// Spring Edge SMS connector for Tally and BUSY.
//   node src/cli.js test --to 9876543210 [--message "..."]   send one SMS
//   node src/cli.js balance                                  show SMS credit
//   node src/cli.js headers                                  list approved sender headers (name, type, template count)
//   node src/cli.js templates <header>                       list approved template texts of a header ({#var#} = variable part)
//   node src/cli.js check                                    verify each configured template matches an approved one of "sender"
//   node src/cli.js status <messageid|groupid|wamid>         delivery status ("61-1" is a message id, "61" a group id, "wamid...." WhatsApp)
//   node src/cli.js whatsapp                                 check WhatsApp setup: number, approved templates, each event's mapping (sends nothing)
//   node src/cli.js test --to N --whatsapp name|lang [--values "a|b"]   send one WhatsApp template
//   node src/cli.js run                                      one pass (what a scheduled task runs); exit 1 on failure
//   node src/cli.js watch                                    run, wait intervalMinutes, repeat
// Options: --config config.json  --dry-run (print messages, send nothing, write no ledger)

import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadConfig } from "./config.js";
import { makeLogger } from "./log.js";
import { runOnce } from "./run.js";
import { checkTemplates } from "./check.js";
import { getBalance, getHeaders, getStatus, getTemplates, sendSms } from "./send.js";
import { channelOf, loadTemplates, makeClient, templateRef, usesWhatsApp } from "./whatsapp.js";
import { SpringEdgeWhatsAppError, idempotencyKey, templateRequirements } from "./whatsapp-lib/index.js";

const USAGE = "usage: node src/cli.js <test|balance|headers|templates|check|status|whatsapp|run|watch> [--config config.json] [--dry-run] [--to NUMBER] [--message TEXT]\n  templates <header>   status <messageid|groupid|wamid>   test --to NUMBER --whatsapp name|lang [--values \"a|b\"]";
const waText = (e) => (e instanceof SpringEdgeWhatsAppError ? `${e.details ?? e.message}${e.code != null ? ` (code ${e.code})` : ""}` : e.message);

/** Runs a command; returns the process exit code. `deps` lets tests inject fetch, now and the output function. */
export async function main(argv, deps = {}) {
  const out = deps.out ?? console.log;
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: { config: { type: "string", default: "config.json" }, "dry-run": { type: "boolean", default: false }, to: { type: "string" }, message: { type: "string" }, whatsapp: { type: "string" }, values: { type: "string" } } });
  } catch (e) { out(`${e.message}\n${USAGE}`); return 2; }
  const [cmd] = parsed.positionals, v = parsed.values;
  if (!["test", "balance", "headers", "templates", "check", "status", "whatsapp", "run", "watch"].includes(cmd)) { out(USAGE); return 2; }

  let cfg;
  try { cfg = loadConfig(v.config, deps.env ?? process.env, { sendOnly: !["run", "watch"].includes(cmd) }); } catch (e) { out(e.message); return 1; }
  if (v["dry-run"]) cfg.dryRun = true;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const log = deps.log ?? makeLogger(cfg.logFile);

  const sleep = deps.sleep;
  const api = { fetchImpl, ...(sleep ? { sleep } : {}) };
  const fail = (e) => { out(e.message); return 1; };
  const needWa = () => {
    if (cfg.whatsapp?.phoneNumberId && cfg.whatsapp?.wabaId) return null;
    return 'WhatsApp is not set up: add "whatsapp": { "phoneNumberId": "...", "wabaId": "..." } to config.json (Spring Edge panel: WhatsApp > Connections)';
  };
  const waClient = () => makeClient(cfg, { transport: deps.waTransport, sleep });

  if (cmd === "whatsapp") {
    const missing = needWa();
    if (missing) { out(missing); return 1; }
    const client = waClient();
    try {
      const c = await client.testConnection();
      if (!c.phoneNumberFound) { out(`WhatsApp: the key works, but phone number ID ${cfg.whatsapp.phoneNumberId} is not one of the ${c.numbers} number(s) of WABA ${cfg.whatsapp.wabaId}`); return 1; }
      out(`WhatsApp number ${c.displayPhoneNumber} (${c.verifiedName ?? "no name"}), quality ${c.qualityRating ?? "unknown"}`);
      const list = await client.listTemplates({ status: "APPROVED" });
      out(`${list.length} approved WhatsApp template(s):`);
      for (const t of list) {
        const r = templateRequirements(t);
        const parts = [`body ${r.body.variables.length ? r.body.variables.map((v) => `{{${v}}}`).join(" ") : "no values"}`];
        if (r.header) parts.push(`header ${r.header.format.toLowerCase()}${r.header.format === "TEXT" ? (r.header.variables.length ? " with a value" : " fixed") : ""}`);
        const b = r.buttons.filter((x) => x.needsValue).length;
        if (b && r.category !== "AUTHENTICATION") parts.push(`${b} button value(s)`);
        out(`  ${t.name}|${t.language}  ${String(t.category ?? "").toLowerCase()}  ${parts.join(", ")}`);
      }
      const used = Object.entries(cfg.templates ?? {}).filter(([, t]) => usesWhatsApp(channelOf(t)));
      if (!used.length) { out('No event uses WhatsApp yet: set "channel" (whatsapp, whatsapp-then-sms or both) and "whatsapp" on a template in config.json'); return 0; }
      const { problems } = await loadTemplates(cfg, client);
      for (const [k, t] of used) {
        const { name, language } = templateRef(t.whatsapp);
        out(problems.has(k) ? `PROBLEM   ${k} -> ${name}|${language}: ${problems.get(k)}` : `OK        ${k} -> ${name}|${language} (${channelOf(t)})`);
      }
      return problems.size ? 1 : 0;
    } catch (e) { out(waText(e)); return 1; }
  }

  if (cmd === "balance") {
    try { out(JSON.stringify(await getBalance(cfg, api))); return 0; } catch (e) { return fail(e); }
  }
  if (cmd === "headers") {
    try {
      const hs = await getHeaders(cfg, api);
      if (!hs.length) { out("no approved headers on this account"); return 0; }
      for (const h of hs) out(`${h.header_name}\t${h.type}\t${h.templates} template(s)`);
      return 0;
    } catch (e) { return fail(e); }
  }
  if (cmd === "templates") {
    const header = parsed.positionals[1] ?? cfg.sender;
    try {
      const t = await getTemplates(cfg, header, api);
      out(`${t.header_name}: ${t.templates.length} approved template(s) ({#var#} = the part that may change)`);
      t.templates.forEach((x, i) => out(`${i + 1}. ${x.template_text}`));
      return 0;
    } catch (e) { return fail(e); }
  }
  if (cmd === "check") {
    try {
      const c = await checkTemplates(cfg, api);
      if (!c.results.length) { out('no templates in config.json to check'); return 1; }
      for (const r of c.results) out(r.ok ? `OK        ${r.key} matches approved template ${r.matched + 1}` : `MISMATCH  ${r.key} matches none of the ${c.approvedCount} approved template(s) of ${c.sender}`);
      return c.results.every((r) => r.ok) ? 0 : 1;
    } catch (e) { return fail(e); }
  }
  if (cmd === "status") {
    const id = parsed.positionals[1];
    if (!id) { out("status needs a message id (e.g. 61-1), a group id (e.g. 61) or a WhatsApp id (wamid....)"); return 2; }
    if (/^wamid\./.test(id)) {
      const missing = needWa();
      if (missing) { out(missing); return 1; }
      try {
        const st = await waClient().getStatus(id);
        out(`whatsapp ${id}: ${st.status ?? "unknown"}${st.recipient ? ` to ${st.recipient}` : ""}${st.errors.length ? ` (${st.errors.map((x) => `${x.title ?? x.message ?? ""}${x.code != null ? ` code ${x.code}` : ""}`).join("; ")})` : ""}`);
        return 0;
      } catch (e) { out(waText(e)); return 1; }
    }
    try {
      const { kind, rows } = await getStatus(cfg, id, api);
      out(`${kind} ${id}: ${rows.length} row(s)`);
      for (const r of rows) out([r.id ?? r.messageid ?? r.MessageID ?? "", r.Recipient ?? r.recipient ?? "", r.status ?? "", r.UpdatedTime ?? r.updated ?? ""].join("\t"));
      return 0;
    } catch (e) { return fail(e); }
  }
  if (cmd === "test") {
    if (!v.to) { out('test needs --to <mobile number>'); return 2; }
    if (v.whatsapp) {
      const missing = needWa();
      if (missing) { out(missing); return 1; }
      const [name, language] = v.whatsapp.split("|");
      if (!name || !language) { out('--whatsapp needs "name|language", e.g. invoice_ready|en'); return 2; }
      const parts = v.values != null && v.values !== "" ? v.values.split("|") : [];
      // "Asha|INV-1" fills {{1}} {{2}}; "first_name=Asha|date=1 Jan" fills named variables.
      const values = parts.length && parts.every((x) => /^[A-Za-z0-9_]+=/.test(x)) ? Object.fromEntries(parts.map((x) => [x.slice(0, x.indexOf("=")), x.slice(x.indexOf("=") + 1)])) : parts;
      if (cfg.dryRun) { out(`[dry-run] WhatsApp to ${v.to}: template ${name} (${language}) ${JSON.stringify(values)}`); return 0; }
      const client = waClient();
      try {
        const tpl = (await client.listTemplates({ name })).find((t) => String(t.language) === language);
        if (!tpl) { out(`no WhatsApp template "${name}" in language "${language}"`); return 1; }
        const r = await client.sendTemplateWithValues(v.to, tpl, { body: values }, { idempotencyKey: idempotencyKey("se-tally-test", Date.now()) });
        out(`sent on WhatsApp to ${v.to}: ${r.messageId} (check it with: status ${r.messageId})`);
        return 0;
      } catch (e) { out(`FAILED: ${waText(e)}`); return 1; }
    }
    const message = v.message ?? cfg.templates?.test?.text ?? "Test message from the Spring Edge SMS connector.";
    if (cfg.dryRun) { out(`[dry-run] to ${v.to}: ${message}`); return 0; }
    const r = await sendSms(cfg, { to: v.to, message }, { fetchImpl });
    out(r.ok ? `sent to ${r.to}: group ${r.groupId ?? "?"}, message ids ${r.messageIds.join(",") || "?"}` : `FAILED: ${r.detail}`);
    return r.ok ? 0 : 1;
  }

  const pass = async () => {
    try { await runOnce(cfg, { log, print: out, fetchImpl, now: deps.now ?? new Date(), sleep }); return true; } catch (e) { log(`run failed: ${e.message}`); return false; }
  };
  if (cmd === "run") return (await pass()) ? 0 : 1;
  log(`watching; one pass every ${cfg.intervalMinutes} minute(s)${cfg.dryRun ? " (dry-run)" : ""}`);
  for (;;) {
    await pass();
    await new Promise((r) => setTimeout(r, cfg.intervalMinutes * 60_000));
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) process.exit(await main(process.argv.slice(2)));

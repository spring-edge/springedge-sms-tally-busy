// One pass: read the source, SMS new vouchers once, send due reminders once. Everything sent is remembered in the ledger.

import { Ledger } from "./ledger.js";
import { normalisePhones } from "./phone.js";
import { dueReminder } from "./reminders.js";
import { checkTemplates } from "./check.js";
import { MIN_SEND_GAP_MS, sendSms } from "./send.js";
import { readSource } from "./sources.js";
import { render, valuesFor } from "./template.js";
import { channelOf, loadTemplates, makeClient, sendWhatsApp, templateRef, usesSms, usesWhatsApp, valuesForEvent } from "./whatsapp.js";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX_WAIT_S = 600;
// WhatsApp refusals that mean the account/number/key is not set up for WhatsApp: no event can go, so a WhatsApp-only
// run stops (with fallback, the SMS goes instead). 190 key not allowed for WhatsApp, 10 permission, 131031 account locked,
// 131042 payment problem, 133010 number not registered, 368 temporarily blocked.
const WA_ACCOUNT_CODES = new Set([190, 10, 131031, 131042, 133010, 368]);

let lastSendAt = 0;

/**
 * Send one SMS, politely. Spaced MIN_SEND_GAP_MS apart (under the 300/min limit). On HTTP 429 wait Retry-After seconds and resend
 * (a 429 is refused before processing, so the message was not accepted). A network error or 5xx is NOT retried: the message may
 * have been accepted, and Spring Edge does not filter duplicates. Returns the final result.
 */
async function sendOnce(cfg, msg, { fetchImpl, sleep, retries, log }) {
  let r;
  for (let i = 0; ; i++) {
    const gap = lastSendAt + MIN_SEND_GAP_MS - Date.now();
    if (gap > 0) await sleep(gap);
    lastSendAt = Date.now();
    r = await sendSms(cfg, msg, { fetchImpl });
    if (!r.rateLimited || i >= retries) return r;
    const secs = Math.min(r.retryAfter ?? 60, MAX_WAIT_S);
    log(`rate limited by Spring Edge; waiting ${secs} s`);
    await sleep(secs * 1000);
  }
}

/**
 * Returns a summary { sent, rejected, baseline, noMobile, noTemplate, deferred, dryRun, notes }.
 * Throws when the source cannot be read, the account is refused, or Spring Edge is rate limiting/down (nothing is recorded for unsent items;
 * a send with no clear answer is recorded "unconfirmed" and never resent).
 * A refusal for one SMS (bad number, API says error) is recorded as "rejected" so it is not retried every pass.
 */
export async function runOnce(cfg, { log = () => {}, print = console.log, fetchImpl = fetch, sleep = wait, now = new Date(), readImpl = readSource, waTransport } = {}) {
  const sum = { sent: 0, rejected: 0, baseline: 0, noMobile: 0, noTemplate: 0, deferred: 0, dryRun: 0, unconfirmed: 0, templateWarnings: 0, whatsapp: 0, fallback: 0, notes: [] };
  const rem = cfg.reminders;
  const { vouchers, bills, notes } = await readImpl(cfg, { fetchImpl, now, wantBills: rem.enabled });
  sum.notes = notes;
  for (const n of notes) log(`warning: ${n}`);

  const anySms = Object.values(cfg.templates).some((t) => usesSms(channelOf(t)) && t?.text);
  if (cfg.checkTemplates && cfg.apiKey && cfg.sender && anySms) {
    try {
      const chk = await checkTemplates(cfg, { fetchImpl, sleep });
      for (const r of chk.results.filter((x) => !x.ok)) { sum.templateWarnings++; log(`warning: template "${r.key}" matches none of the ${chk.approvedCount} approved template(s) of sender ${chk.sender}; Spring Edge will answer Invalid Template Match`); }
    } catch (e) { log(`warning: could not check templates (${e.message})`); }
  }

  // WhatsApp: fetch the templates once and check every mapping before anything is sent (a wrong mapping stops the run).
  // Events with an SMS fallback whose WhatsApp template cannot be used go by SMS (warning logged); WhatsApp-only ones stop the run.
  let wa = null, waTemplates = new Map(), waProblems = new Map();
  if (Object.values(cfg.templates).some((t) => usesWhatsApp(channelOf(t)))) {
    wa = makeClient(cfg, { transport: waTransport, sleep });
    try { ({ templates: waTemplates, problems: waProblems } = await loadTemplates(cfg, wa)); } catch (e) { throw new Error(`WhatsApp: ${e.message}; stopped, nothing sent, will try again on the next run`); }
    const blocking = [...waProblems].filter(([k]) => channelOf(cfg.templates[k]) === "whatsapp");
    if (blocking.length) throw new Error(`WhatsApp template setup: ${blocking.map(([k, p]) => `${k}: ${p}`).join("; ")}; stopped, nothing sent (fix config.json or the template in the Spring Edge panel)`);
    for (const [k, p] of waProblems) log(`warning: WhatsApp cannot be used for "${k}" (${p}); sending it by SMS until this is fixed`);
  }

  const ledger = new Ledger(cfg.ledgerFile);
  const baseline = ledger.fresh && !cfg.sendExistingOnFirstRun;
  // Voucher events with a template this run. A ledger written before per-kind baselines counts them as done already
  // (they were running), so upgrading never holds back a real new voucher.
  const voucherKinds = ["invoice", "receipt"].filter((k) => cfg.templates[k]);
  if (ledger.kinds === null) ledger.kinds = Object.fromEntries(voucherKinds.map((k) => [k, now.toISOString()]));
  const newKind = (k) => !baseline && !cfg.sendExistingOnFirstRun && !(k in ledger.kinds);
  for (const k of voucherKinds.filter(newKind)) log(`"${k}" is new in config.json: its vouchers already in the source are recorded, not sent; new ones are sent from the next pass`);
  if (ledger.fresh && !cfg.dryRun) ledger.save();
  ledger.prune(now);

  let budget = cfg.maxSendsPerRun;
  const items = [];
  const watchMs = (cfg.whatsapp?.fallbackCheckHours ?? 24) * 36e5;
  const consider = (id, ev, key, isBaseline) => {
    const tpl = cfg.templates[key];
    const e = ledger.get(id);
    if (!e) return items.push({ id, ev, key, tpl, baseline: isBaseline });
    if (e.status === "partial") return items.push({ id, ev, key, tpl, baseline: false, smsOnly: true });
    if (e.watch && e.wa?.messageId && now - Date.parse(e.at) <= watchMs) items.push({ id, ev, key, tpl, baseline: false, watch: e });
  };
  for (const v of vouchers) consider(v.id, v, v.kind, baseline || newKind(v.kind));
  if (rem.enabled && cfg.templates.reminder) {
    for (const b of bills) {
      const d = dueReminder(b, rem, now);
      if (d) consider(d.id, { ...b, vchNo: b.billNo, amount: b.amount, date: "", dueAmount: b.balance, daysOverdue: d.daysOverdue }, "reminder", false);
    }
  } else if (rem.enabled) log('warning: reminders enabled but there is no "reminder" template');

  const smsText = (it) => render(it.tpl.text, valuesFor(it.ev, cfg.company));

  /** Sends the SMS of an item; records it (merged with `extra`) and counts it. Throws on account/rate/unclear answers like before. */
  const doSms = async (it, mobile, extra = {}) => {
    const r = await sendOnce(cfg, { to: mobile, message: smsText(it) }, { fetchImpl, sleep, retries: cfg.retries, log });
    if (!r.ok && r.fatal) throw new Error(`Spring Edge refused the account (${r.detail}); stopped, fix this and run again`);
    if (!r.ok && r.rateLimited) throw new Error(`Spring Edge is rate limiting (${r.detail}); stopped, will continue on the next run`);
    if (!r.ok && r.ambiguous) {
      // The SMS may have been accepted. Record it so it is never sent twice, then stop; check delivery in the Spring Edge panel.
      ledger.record(it.id, "unconfirmed", now, { ...extra, detail: r.detail });
      sum.unconfirmed++;
      throw new Error(`SMS service not reachable or failing (${r.detail}); stopped. The last SMS may or may not have gone out: it is marked "unconfirmed" and will not be resent`);
    }
    if (r.ok) {
      ledger.record(it.id, "sent", now, { ...extra, groupId: r.groupId, messageIds: r.messageIds });
      log(`sent: group ${r.groupId ?? "?"}, message ids ${r.messageIds.join(",") || "?"}`);
      sum.sent++;
    } else {
      ledger.record(it.id, "rejected", now, { ...extra, detail: r.detail });
      sum.rejected++; log(`rejected one SMS: ${r.detail}`);
    }
    return r;
  };

  // Baselines first, before anything is sent: then every configured event counts as started, so a pass that stops
  // half-way (rate limit, network) cannot leave a later, genuinely new voucher to be taken for an old one.
  for (const it of items) {
    if (!it.baseline || !it.tpl) continue;
    if (!cfg.dryRun) ledger.record(it.id, "baseline", now);
    sum.baseline++;
  }
  if (!cfg.dryRun) {
    for (const k of voucherKinds) if (!(k in ledger.kinds)) ledger.kinds[k] = now.toISOString();
    ledger.save();
  }

  for (const it of items) {
    if (!it.tpl) { sum.noTemplate++; continue; }
    const channel = channelOf(it.tpl);
    if (it.baseline) continue;
    const mobile = normalisePhones(it.ev.mobile)[0]; // first valid number only: one message per voucher
    if (it.watch) {
      // WhatsApp went out on an earlier pass with "whatsapp-then-sms": if WhatsApp now reports it failed, send the SMS once.
      // Skipped when the event no longer has an SMS text or WhatsApp is no longer used (config changed since).
      if (cfg.dryRun || !mobile || budget <= 0 || !wa || !it.tpl.text) continue;
      let st;
      try { st = await wa.getStatus(it.watch.wa.messageId); } catch (e) { log(`warning: could not check a WhatsApp status (${e.details ?? e.message})`); continue; }
      const { watch, ...prev } = it.watch;
      if (st.status === "failed") {
        const why = st.errors?.[0] ? `${st.errors[0].title ?? st.errors[0].message ?? "failed"}${st.errors[0].code != null ? ` (code ${st.errors[0].code})` : ""}` : "failed";
        log(`WhatsApp failed (${why}); sending the SMS instead`);
        budget--; sum.fallback++;
        await doSms(it, mobile, { channel, wa: { ...prev.wa, status: "failed", detail: why }, fallback: true });
      } else if (st.status === "delivered" || st.status === "read") {
        ledger.record(it.id, prev.status, new Date(prev.at), { ...prev, wa: { ...prev.wa, status: st.status } });
      }
      continue;
    }

    if (!mobile) { sum.noMobile++; continue; }
    if (budget <= 0) { sum.deferred++; continue; }

    if (it.smsOnly) {
      // channel "both": WhatsApp went out on an earlier pass, the SMS did not yet.
      const prev = ledger.get(it.id);
      if (!it.tpl.text) { log('warning: an event waits for its SMS but its template has no "text" now; skipped'); continue; }
      if (cfg.dryRun) { print(`[dry-run] SMS to ${mobile}: ${smsText(it)}`); sum.dryRun++; budget--; continue; }
      budget--;
      await doSms(it, mobile, { channel, wa: prev.wa });
      continue;
    }

    if (!usesWhatsApp(channel)) {
      // SMS only: exactly as before WhatsApp existed.
      const message = smsText(it);
      if (cfg.dryRun) {
        print(`[dry-run] to ${mobile}: ${message}`);
        sum.dryRun++; budget--;
        continue;
      }
      budget--;
      await doSms(it, mobile);
      continue;
    }

    if (waProblems.has(it.key)) {
      // WhatsApp template unusable (see warning above): SMS only, recorded so it is not sent again once WhatsApp works.
      const detail = waProblems.get(it.key);
      if (cfg.dryRun) { print(`[dry-run] SMS to ${mobile} (WhatsApp not usable: ${detail}): ${smsText(it)}`); sum.dryRun++; budget--; continue; }
      budget--;
      if (channel === "whatsapp-then-sms") sum.fallback++;
      await doSms(it, mobile, { channel, wa: { detail }, ...(channel === "whatsapp-then-sms" ? { fallback: true } : {}) });
      continue;
    }
    const template = waTemplates.get(it.key);
    if (cfg.dryRun) {
      const v = valuesForEvent(it.tpl.whatsapp, it.ev, cfg.company);
      const { name, language } = templateRef(it.tpl.whatsapp);
      print(`[dry-run] WhatsApp to ${mobile}: template ${name} (${language}) ${JSON.stringify(v)}`);
      if (channel === "whatsapp-then-sms") print(`[dry-run]   SMS instead if WhatsApp refuses or fails: ${smsText(it)}`);
      if (channel === "both") print(`[dry-run] SMS to ${mobile}: ${smsText(it)}`);
      sum.dryRun++; budget--;
      continue;
    }
    budget--;
    const gap = lastSendAt + MIN_SEND_GAP_MS - Date.now();
    if (gap > 0) await sleep(gap);
    lastSendAt = Date.now();
    const w = await sendWhatsApp(cfg, wa, template, it.key, it.ev, mobile, it.id);
    if (w.ok) {
      sum.whatsapp++;
      log(`sent on WhatsApp: ${w.messageId}`);
      if (channel === "both") {
        ledger.record(it.id, "partial", now, { channel, wa: { messageId: w.messageId } });
        await doSms(it, mobile, { channel, wa: { messageId: w.messageId } });
      } else {
        ledger.record(it.id, "sent", now, { channel, wa: { messageId: w.messageId }, ...(channel === "whatsapp-then-sms" && watchMs > 0 ? { watch: true } : {}) });
      }
      continue;
    }
    if (w.kind === "unknown") {
      // May have been sent: never resend, never fall back.
      ledger.record(it.id, "unconfirmed", now, { channel, wa: { detail: w.detail } });
      sum.unconfirmed++;
      throw new Error(`WhatsApp gave no clear answer (${w.detail}); stopped. The message may or may not have gone out: it is marked "unconfirmed" and will not be resent`);
    }
    if (w.kind === "retry") throw new Error(`WhatsApp is rate limiting (${w.detail}); stopped, will continue on the next run`);
    log(`WhatsApp refused one message: ${w.detail}`);
    if (channel === "whatsapp-then-sms" || channel === "both") {
      if (channel === "whatsapp-then-sms") sum.fallback++;
      await doSms(it, mobile, { channel, wa: { detail: w.detail }, ...(channel === "whatsapp-then-sms" ? { fallback: true } : {}) });
      continue;
    }
    if (WA_ACCOUNT_CODES.has(w.code)) throw new Error(`WhatsApp refused the account (${w.detail}); stopped, fix this and run again`);
    ledger.record(it.id, "rejected", now, { channel, wa: { detail: w.detail } });
    sum.rejected++;
  }
  log(`run: sent ${sum.sent}, whatsapp ${sum.whatsapp}, sms fallback ${sum.fallback}, rejected ${sum.rejected}, baseline ${sum.baseline}, no mobile ${sum.noMobile}, no template ${sum.noTemplate}, deferred ${sum.deferred}${cfg.dryRun ? `, dry-run ${sum.dryRun}` : ""}`);
  return sum;
}

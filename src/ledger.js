// Sent-ledger: a JSON file remembering what was already SMSed, so the same voucher is never sent twice.
// Written through a temp file after every SMS. A damaged file stops the run; it never turns into "everything is new".

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

const FORGET_AFTER_DAYS = 120;

export class Ledger {
  constructor(file) {
    this.file = file;
    this.entries = {};
    // Event kinds (invoice, receipt) whose existing vouchers were baselined: a kind switched on later starts with a
    // baseline of its own, so adding a receipt template never messages old receipts. null = older ledger without it.
    this.kinds = {};
    this.fresh = !existsSync(file);
    if (!this.fresh) {
      let j;
      try { j = JSON.parse(readFileSync(file, "utf8")); } catch (e) { throw new Error(`sent-ledger ${file} is damaged (${e.message}); fix or delete it (deleting makes the next run a new baseline)`); }
      if (!j || typeof j.entries !== "object") throw new Error(`sent-ledger ${file} is damaged (no "entries"); fix or delete it`);
      this.entries = j.entries;
      this.kinds = j.kinds && typeof j.kinds === "object" ? j.kinds : null;
    }
  }
  has(id) { return id in this.entries; }
  get(id) { return this.entries[id]; }
  /** status: sent | rejected | baseline | unconfirmed (sent request got no clear answer; never resent automatically)
   *  | partial (channel "both": WhatsApp done, the SMS still to send; the next pass sends only the SMS).
   *  `extra` is stored as is: { groupId, messageIds } for a sent SMS, { detail } for a rejected or unconfirmed one,
   *  { channel, wa: { messageId | detail }, sms: {...}, fallback, watch } for an event on WhatsApp. */
  record(id, status, at = new Date(), extra = {}) {
    this.entries[id] = { status, at: at.toISOString(), ...extra };
    this.save();
  }
  save() {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, kinds: this.kinds ?? {}, entries: this.entries }, null, 1));
    renameSync(tmp, this.file);
  }
  /** Drop entries older than 120 days (their vouchers have left every export window). */
  prune(now = new Date()) {
    const cut = now.getTime() - FORGET_AFTER_DAYS * 864e5;
    for (const [k, v] of Object.entries(this.entries)) if (Date.parse(v.at) < cut) delete this.entries[k];
  }
}

# Changelog

## 0.2.1 (2026-12-23)

- **BUSY receipts:** `busy.vouchers` takes a list of exports, so the Receipt Register (Display > Account Books > Account Registers > Receipt Register)
  is read next to the Sales Register; `config.sample.json` has both. An old config with one export works as before.
- **BUSY lookback:** only vouchers dated in the last `busy.lookbackDays` (default 7) are read, like Tally. Before, a long export (a whole year) could
  bring back vouchers the sent-ledger had already forgotten (it keeps 120 days) and message them again.
- **Per-event baseline:** an event switched on later (e.g. a `receipt` template added to a running connector) records the vouchers already there and
  sends only new ones. A ledger from 0.2.0 counts its configured events as already done, so upgrading holds nothing back.
  Upgrade first and run one pass, then add a new event: added in the same step, it counts as already running (only the last `lookbackDays` are read).

## 0.2.0 (2026-12-20)

- **WhatsApp (optional, off by default):** per event `channel` = `sms` (default; an old config.json sends exactly the same SMS), `whatsapp`, `whatsapp-then-sms` or `both`.
- Approved WhatsApp templates with body values, header (text or an `https://` image/video/PDF link) and button values, using the same placeholders as SMS.
- Templates and mappings are checked before a run: a WhatsApp-only problem stops the run (nothing sent); an event with an SMS fallback goes by SMS with a warning.
- Idempotency key per voucher, so a lost ledger or a re-run never sends or charges a WhatsApp message twice.
- SMS fallback when WhatsApp refuses, or when it reports `failed` on a later pass (`whatsapp.fallbackCheckHours`, default 24). No fallback after an unclear answer.
- New commands: `whatsapp` (number, templates and each event's mapping; sends nothing), `status wamid...`, `test --whatsapp name|lang --values`.
- Bundles the SpringEdge WhatsApp JavaScript library (`src/whatsapp-lib`).

## 0.1.0 (2026-12-03)

First release.

- SMS for new sales invoices and receipts, and payment reminders for outstanding bills, from TallyPrime (XML port) or BUSY (Excel, CSV or XML exports).
- Sent-ledger with a first-run baseline: a voucher is never messaged twice and old vouchers are never blasted.
- `check` compares message texts with the approved DLT templates of the sender; `headers`, `templates`, `balance`, `status` and `test` commands.
- Automatic Unicode, phone normalisation to `91XXXXXXXXXX`, throttling under the API limit, wait-and-resend on HTTP 429; an unclear answer is never resent.
- `--dry-run` and a `watch` mode; log with counts and errors only, never names or numbers.

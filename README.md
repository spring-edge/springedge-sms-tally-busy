# SpringEdge Messaging for Tally and BUSY

[![Tests](https://github.com/spring-edge/springedge-tally-busy/actions/workflows/ci.yml/badge.svg)](https://github.com/spring-edge/springedge-tally-busy/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/spring-edge/springedge-tally-busy)](https://github.com/spring-edge/springedge-tally-busy/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**SMS and WhatsApp messaging for TallyPrime and BUSY**, through your [SpringEdge](https://www.springedge.com) account.

A small Node.js program for the Windows PC that runs **TallyPrime** or **BUSY**. It sends SMS (and, if you turn it on, WhatsApp) for new sales invoices and receipts, and payment reminders for outstanding bills, and remembers what it sent so a voucher is never messaged twice.

- No dependencies: Node 18 or newer, built-in `fetch`. No bridge server: it talks to the SpringEdge API directly.
- Read-only on Tally and BUSY.
- Prefer no install at all? BUSY can send from its own SMS button, see [BUSY-DIRECT.md](BUSY-DIRECT.md).
- Short install steps for the PC: [INSTALL.txt](INSTALL.txt).

**Tested:** TallyPrime 7.0 (read path: bills, sales vouchers and ledger mobiles) and BUSY Magic 1.7 Excel exports; real SMS sent from Tally vouchers through the live SpringEdge API and delivered. WhatsApp tested against a stand-in for the SpringEdge API.

## What it sends
| Event | Source | Template key |
|---|---|---|
| New sales invoice | Tally Sales voucher / BUSY Sales row | `invoice` |
| New receipt | Tally Receipt voucher / BUSY Receipt Register (second export, see BUSY setup) | `receipt` |
| Outstanding reminder | Tally Bills Receivable / BUSY outstanding export | `reminder` |

Template text uses placeholders: `{party}` `{voucher_no}` `{amount}` `{date}` `{due_amount}` `{due_date}` `{bill_no}` `{days_overdue}` `{company}`.
Amounts print as `1,25,000.00`, dates as `25-11-2026`. A misspelt placeholder is refused at start-up.
**Text must match your DLT-approved template exactly; only the variable parts may change.** There are no DLT fields in the send call: you give Spring Edge your
entity ID, headers and template IDs once and they link them to your account. `check` (below) compares your templates with the approved ones, and every `run` warns first.

## Commands
```
node src/cli.js test    --config config.json --to 9876543210 [--message "Hi"]   send one SMS
node src/cli.js balance --config config.json                                                       show SMS credit
node src/cli.js headers --config config.json                                                       approved headers: name, type, template count
node src/cli.js templates <header> --config config.json                                            approved template texts of a header ({#var#} = variable part)
node src/cli.js check   --config config.json                                                       each configured template vs the approved ones of "sender" (exit 1 on a mismatch)
node src/cli.js status <messageid|groupid|wamid> --config config.json                              delivery status ("61-1" = message id, "61" = group id, "wamid...." = WhatsApp)
node src/cli.js whatsapp --config config.json                                                      WhatsApp number, approved templates, and each event's mapping (sends nothing)
node src/cli.js test    --config config.json --to 9876543210 --whatsapp name|lang [--values "a|b"] send one WhatsApp template
node src/cli.js run     --config config.json [--dry-run]                                            one pass (exit code 1 on failure)
node src/cli.js watch   --config config.json [--dry-run]                                            a pass every intervalMinutes, forever
```
`--dry-run` (or `"dryRun": true`) prints each SMS it would send, sends nothing and writes no ledger. `SPRINGEDGE_API_KEY` overrides `apiKey`.

`check` treats `{#var#}` in an approved template as a wildcard and your `{placeholders}` as values, so `Hello {party}, This is a {company} message from spring edge.` matches the
approved `Hello {#var#}, This is a {#var#} message from spring edge.`. Whitespace differences are ignored; everything else must match exactly. Before each `run` the same check is done
and a mismatch is logged as a warning (`checkTemplates: false` turns it off); it never stops the run, Spring Edge itself answers `Invalid Template Match` for a bad one.

## Install on Windows
1. Install Node.js LTS from https://nodejs.org.
2. Download `springedge-sms-connector-<version>.zip` from the [latest release](https://github.com/spring-edge/springedge-tally-busy/releases/latest) and unzip it to `C:\SpringEdgeSMS` (so `C:\SpringEdgeSMS\src\cli.js` exists).
3. Copy `config.sample.json` to `config.json` and edit it (below). Use `\\` in paths.
4. `node C:\SpringEdgeSMS\src\cli.js test --config C:\SpringEdgeSMS\config.json --to <your mobile>` (with `"dryRun": false`), then `run --dry-run`.
5. Schedule it (admin Command Prompt):
```
schtasks /Create /TN "SpringEdge SMS Connector" /SC MINUTE /MO 15 /RU SYSTEM /RL HIGHEST ^
  /TR "\"C:\Program Files\nodejs\node.exe\" C:\SpringEdgeSMS\src\cli.js run --config C:\SpringEdgeSMS\config.json"
```
Remove with `schtasks /Delete /TN "SpringEdge SMS Connector" /F`.  Or run `watch` in a window.
Tally must be open on that PC when a pass runs; if it is closed the pass logs `cannot reach Tally` and tries again next time.

## config.json (see `config.sample.json`)
| Field | Meaning |
|---|---|
| `serviceUrl` | Optional. The API address is fixed: `https://web.springedge.com/api/`. Set this only to override it (a bare host gets `/api/` added). |
| `apiKey`, `sender` | Your API key and approved sender ID. Required. |
| `company` | Your business name, for `{company}`. |
| `source` | `tally` or `busy`. |
| `dryRun` | `true` prints instead of sending. Default `false`. |
| `templates` | `{ "invoice": { "text": "..." }, "receipt": {...}, "reminder": {...} }`. An event with no template is not sent. Text must match your DLT-approved template exactly; only the variable parts may change. |
| `reminders` | `enabled` (default false), `daysBeforeDue` (e.g. `[3]`), `daysAfterDue` (default `[1,7,15]`), `maxOverdueDays` (default 90). |
| `sendExistingOnFirstRun` | Default `false`. The first run only records what exists (baseline) so history is never blasted. The same happens for an event added later: when you add a `receipt` template to a running connector, the receipts already in Tally or BUSY are recorded and only new ones are sent. |
| `maxSendsPerRun` | Default 50; the rest wait for the next pass. |
| `intervalMinutes`, `retries` | `watch` period (15) and how many times one SMS is resent after HTTP 429 (3). Network errors and 5xx are never resent. |
| `checkTemplates` | Default `true`: compare templates with the approved ones before each run and log a warning on a mismatch. |
| `ledgerFile`, `logFile` | Default `sent-ledger.json` and `connector.log` next to config.json. The log holds counts and errors only, never names or numbers. |
| `tally`, `busy` | Source settings, below. |

### Sent-ledger, baseline and reminders
- A voucher is written to the ledger **after** Spring Edge answered (through a temp file, after every SMS), with the `groupID` and `MessageIDs` of a sent SMS
  (use them with `status`; the log line `sent: group 61, message ids 61-1` has them too). An error answer for one SMS is recorded `rejected` and not retried.
  A network error, timeout or 5xx means the SMS may have been accepted: it is recorded `unconfirmed`, the pass stops, and it is **never resent** (check the Spring Edge
  panel; delete its ledger entry to send it again). Vouchers not yet attempted are sent on the next pass.
  A damaged ledger stops the run; deleting it makes the next run a new baseline.
- The ledger also remembers which events (`invoice`, `receipt`) have had their baseline. An event switched on later gets its own baseline on its first pass
  (the log says `"receipt" is new in config.json`), so old vouchers of that kind are never messaged. A ledger from 0.2.0 counts its configured events as already done, so when upgrading from 0.2.0, run one pass
  on 0.2.1 before adding a new event.
- A voucher with no valid mobile is skipped but not recorded, so adding a number in Tally or BUSY lets it go on a later pass. The first valid number of a
  field such as `98765 43210 / 98111 22233` is used (one SMS per voucher).
- **Reminders** go one per bill per stage. Offsets are relative to the due date. Only the latest stage already reached is sent, once, so a connector that was off for a
  week sends one reminder, not a burst. Bills older than `maxOverdueDays` and bills with a zero balance are skipped. Reminders are not baselined: test with `--dry-run` first.
- Phone numbers are normalised to `91XXXXXXXXXX` (strips spaces, `+`, `0`, `00`, `-`). Messages with characters outside the plain GSM set (Hindi, the rupee sign)
  automatically get `unicode=1`. Sends are throttled to 4 per second, under the 300 per minute limit per key. Spring Edge only drops a repeat of the same number and text inside one request, so the ledger is the only guard.
  On HTTP 429 the connector waits the `Retry-After` seconds and then resends that SMS (a 429 means it was refused, not accepted); if it is still refused after `retries` waits, the pass stops and records nothing.
- Errors come back as HTTP 200 with an `error` field (JSON) or a plain string, so every reply body is checked. `Invalid Input Data`, `Invalid Template Match`, `Invalid Mobile Numbers`,
  `Invalid Label` and `Invalid callback URL` reject that one SMS (recorded, run continues). `Invalid API Key`, `Invalid Credentials or Inactive Account` (also what a zero balance returns),
  `Insufficent Funds` (Spring Edge's spelling), `Invalid Sender ID` and `Promo Time Exceeded.` (promotional sender outside 9 AM to 9 PM) stop the run and record nothing for unsent items.
  A reply that is neither JSON with `MessageIDs`/`groupID` nor a known error counts as a failure for that SMS.

## WhatsApp (optional, off by default)
Same Spring Edge account and API key; the account needs WhatsApp turned on (a key without it gets error 190). Nothing changes until you set a `channel`
on a template: an old config.json sends exactly the same SMS as before.

1. Add your WhatsApp IDs from the Spring Edge panel (WhatsApp > Connections):
   `"whatsapp": { "phoneNumberId": "1234567890", "wabaId": "9876543210" }`
2. On each event, choose the channel and map the approved WhatsApp template's variables to placeholders:
```json
"invoice": {
  "channel": "whatsapp-then-sms",
  "text": "Dear {party}, invoice {voucher_no} dated {date} for Rs {amount} has been raised. - {company}",
  "whatsapp": { "template": "invoice_update|en", "body": ["{party}", "{voucher_no}", "{amount}"] }
}
```
| `channel` | What happens |
|---|---|
| `sms` (default) | SMS only, as before. |
| `whatsapp` | WhatsApp only (no SMS text or sender needed). |
| `whatsapp-then-sms` | WhatsApp first; the SMS goes instead when WhatsApp refuses it (e.g. the number is not on WhatsApp, 131026) or when WhatsApp reports it **failed** on a later pass (checked for `whatsapp.fallbackCheckHours`, default 24, 0 = off). Never both. |
| `both` | WhatsApp and SMS. |

`whatsapp` fields: `template` (`"name|language"`, or `template` + `language`), `body` (a list for `{{1}}`, `{{2}}`... in order, or an object such as
`{ "first_name": "{party}" }` for named variables), `header` (text, or an `https://` link for an image/video/PDF header, plus `headerFilename`), `buttons` (one value
per button that takes one, in the order the buttons appear: a link button ending in a variable, a copy-code button). Authentication templates fill their own button.
Same placeholders as SMS. Run `node src/cli.js whatsapp` to see your templates (with what each needs) and check every mapping.

Safety, in short:
- Before a run sends anything it reads the templates and checks every mapping. A WhatsApp-only event with a missing, unapproved or wrongly mapped template stops
  the run (nothing sent). An event with an SMS fallback goes by SMS instead, with a warning in the log, until it is fixed. If WhatsApp cannot be reached at all, the run stops and tries again next time.
- Every WhatsApp send carries an Idempotency-Key made from the voucher (`se-tally-tally-<id>`), so even a lost ledger or a re-run never sends or charges it twice.
- No clear answer from WhatsApp (timeout, 5xx): recorded `unconfirmed`, never resent and never replaced by an SMS (it may have gone out); the run stops.
- HTTP 429: the library waits `Retry-After` (twice); still refused, the run stops and the event goes next pass. An account-level refusal (190, 10, 131031, 131042, 133010, 368)
  on a WhatsApp-only event stops the run; any other refusal is recorded `rejected` for that event.
- `both`: after the WhatsApp is sent the ledger says `partial`; if the run stops before the SMS, the next pass sends only the SMS.
- `--dry-run` prints the WhatsApp template and values (and the fallback SMS). The ledger keeps `channel`, the WhatsApp message id or refusal, and `fallback: true` when the SMS went instead.
- Tally and BUSY have no PDF of the invoice to send, so templates use text values (a document header needs a public `https://` link).

## Tally setup
1. TallyPrime: **F1 (Help), Settings, Advanced Configuration**, enable the HTTP / ODBC server and set the port to 9000 (older versions: F12 Configuration,
   Advanced, "Enable ODBC / Port 9000"). Keep Tally open with the company loaded. Opening `http://localhost:9000` in a browser should answer with a short text.
2. Put each party's mobile number on the ledger (Mobile or Phone field). `tally.mobileFields` (default `["LEDGERMOBILE","LEDGERPHONE"]`) are tried in order.
3. In config.json set `"source": "tally"` and:

| `tally` field | Meaning |
|---|---|
| `url` | Default `http://localhost:9000`. Do not expose the port to the network. |
| `company` | Company name exactly as in Tally. Leave out for the one that is open. |
| `voucherTypes` | Tally type (any case) to event: default `{ "sales": "invoice", "receipt": "receipt" }`. Setting it replaces the default. |
| `lookbackDays` | Each pass reads vouchers of the last N days (default 7). Older ones are never seen. |
| `dateOrder`, `defaultCreditDays` | `dmy` or `mdy` for `20-11-2026`; due date for a bill with no due date or credit period (default 30). |
| `amountField` | Voucher field read as the amount (default `AMOUNT`). |

Cancelled and optional vouchers are ignored. A voucher is identified by its Tally `GUID`, so editing it does not resend it.

## BUSY setup
Verified on BUSY Magic 1.7 (3 Dec 2026). BUSY Magic exports reports to **Excel only**; the connector reads `.xlsx` directly (no Excel
needed on the PC). CSV and flat XML exports (classic BUSY 21) still work; set `format` or use a `.csv` / `.xml` file name.
1. In BUSY Magic use **Export to Excel** on these reports and save over the same file each time:
   | Report | Save as | Header row | For |
   |---|---|---|---|
   | Reports > Outstanding > Bills Receivable | `C:\BusyExports\outstanding.xlsx` | `Account, Date, Type, Bill No., Bill Amt., Pending Amt., Days` | reminders |
   | Reports > Account Books > Sales Register | `C:\BusyExports\vouchers.xlsx` | `Date, Vch/Bill No, Account, Type, Total Amount, ...` | invoices |
   | Display > Account Books > Account Registers > Receipt Register | `C:\BusyExports\receipts.xlsx` | check the header cells of your export (see below) | receipts |
2. None of these reports has the mobile number: list each party's name and mobile in `C:\BusyExports\parties.csv` (`busy.partyFile`).
3. In config.json set `"source": "busy"` and the `busy` section as in `config.sample.json`:
   - Bills Receivable has no due date, so `columns.billDate` + `busy.defaultCreditDays` (default 30) give it.
   - `busy.vouchers` is one export or a **list** of exports: the sample has the Sales Register (fixed `voucherType` `"sale"`, because its `Type` column is
     the sale type, e.g. Central-Exempt) and the Receipt Register (fixed `voucherType` `"receipt"`). Leave the receipt entry out if you do not message receipts.
   - The Receipt Register's header cells were not seen on a real BUSY yet: open your export and put its column names for voucher number, date, account
     and amount into that entry's `columns` (the sample uses `Vch/Bill No`, `Date`, `Account`, `Amount`). A wrong name stops the run with the missing column named.
   - A Day Book export (all vouchers, with a voucher type column) also works as one entry: set `columns.voucherType` to its type column.
   - `busy.lookbackDays` (default 7): only vouchers dated in the last N days are read, so an export covering the whole year is fine.
   - Other layouts: `columns` names your header cells (case ignored; title lines above the header are skipped), `dueDate` or `billDate`,
     and either `columns.voucherType` or a fixed `voucherType`.
4. A BUSY voucher is identified by type + number + date.

## Known limitations

- Indian mobile numbers only; one SMS per voucher (the first valid number of the field).
- **Tally:** tested on TallyPrime 7.0 with one company loaded. Large companies, several loaded companies and UTF-16 replies are not tested.
- **BUSY:** BUSY Magic 1.7 Sales Register and Bills Receivable exports are tested; the Receipt Register export's column names are not seen yet; classic BUSY 21 CSV/XML exports follow public documentation and are not tested on a real install. Export on a timer from BUSY is not tested: refresh the export files before each pass.
- **Windows scheduling:** the `schtasks` commands above are standard but have not been run on a customer PC.
- **WhatsApp:** Tally and BUSY have no invoice PDF to send, so templates use text values (a document header needs a public `https://` link).

## Development

```
src/               the connector (src/cli.js is the entry point)
src/whatsapp-lib/  the SpringEdge WhatsApp JavaScript library, bundled (plain ES modules, no dependencies)
test/              node:test suites: SpringEdge, Tally XML port and BUSY exports are all stand-ins, nothing is sent
mock/server.mjs    stand-in for the SpringEdge SMS and WhatsApp API used by the WhatsApp tests
samples/           recorded sample Tally XML and BUSY CSV/XML files
scripts/pack.mjs   builds the release zip
```

```sh
npm test                                              # Node 22 or newer (all suites)
node --test test/run.test.js test/send.test.js test/sources.test.js test/whatsapp.test.js   # Node 18 and 20
npm run pack                                          # dist/springedge-sms-connector.zip (Node 22+)
```

The zip is an allow-list (`src/` with the WhatsApp library, `README.md`, `BUSY-DIRECT.md`, `INSTALL.txt`, `config.sample.json`, `package.json`), never `config.json`, ledgers, logs or tests. The same input always gives the same bytes. CI runs the tests on Node 18, 20, 22 and 24.

## Support

- Email: [contact@springedge.com](mailto:contact@springedge.com)
- Bugs and feature requests: [GitHub issues](https://github.com/spring-edge/springedge-tally-busy/issues)
- Security issues: see [SECURITY.md](SECURITY.md)

## License

[MIT](LICENSE) © Spring Edge

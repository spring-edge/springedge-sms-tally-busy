# BUSY direct mode: Spring Edge SMS with zero install

BUSY can call a web address of your choice every time you press **SMS** on an invoice, receipt or report. Spring Edge's send API
is a plain web address (GET works as well as POST on the send path: checked on the real API on 30 Nov 2026), so you can paste a Spring Edge send URL into BUSY and send SMS **without installing the connector**.

Use direct mode when you only want to send by hand from BUSY ("save, print, SMS"). Use the connector (`README.md`) when you want
automatic SMS for every new voucher, payment reminders on a schedule, or a sent-ledger that stops duplicates.

> **Status: verified on BUSY Magic 1.7 on 3 Dec 2026.** A real SMS was sent from an invoice's **SMS** button through this URL with the
> tokens `PHONE_NO` and `MSG_TEXT` and arrived on the phone (sender SEDEMO, text matching an approved template). Classic BUSY 21 is
> still **[UNTESTED]**. Items below marked **[UNTESTED]** were not part of that test.

## What you need
- A Spring Edge account: API key and an approved sender ID, with your DLT entity ID, headers and templates already linked by Spring Edge. Sign up at https://www.springedge.com/signup.
- Nothing else: the API address is the same for everyone, `https://web.springedge.com/api/`.
- Mobile numbers stored on the party in BUSY (Masters, Account, Mobile / WhatsApp field).

## The URL to paste
Build it in a text editor first, then paste it into BUSY.

```
https://web.springedge.com/api/web/send?apikey={API_KEY}&sender={SENDER}&to=PHONE_NO&message=MSG_TEXT&format=json
```

Example (made-up values):

```
https://web.springedge.com/api/web/send?apikey=abc123&sender=SEDEMO&to=PHONE_NO&message=MSG_TEXT&format=json
```

- `PHONE_NO` and `MSG_TEXT` are **tokens** that BUSY replaces with the party's mobile number and the message text.
  They are deliberately different from the parameter names `to` and `message`, because BUSY Magic replaces the token words
  *inside the URL text* (it does not use `<<mobile>>`) and would otherwise also change `message=`. **[verified in research]** that
  Magic substitutes the names you set in the MOBILE and MESSAGE fields; **[UNTESTED]** that you may pick any token word (the
  research used `phoneNo` and `message` with a bridge whose parameter was named `msg`).
- There are no DLT parameters. **Text must match your DLT-approved template exactly; only the variable parts may change.** Spring Edge links your entity ID, headers and
  template IDs to your account once.

## BUSY Magic (the current 15-day trial and later) **[verified in research, except as marked]**
1. Press **Ctrl+F** (Settings) and open **WA / SMS CONFIGURATION**. Pick the format "WhatsApp API" or choose **Add New Format**.
2. In the **WHATSAPP/SMS/API** box paste the Spring Edge URL from above.
3. Set the field **MOBILE** to `PHONE_NO` and the field **MESSAGE** to `MSG_TEXT` **[verified 3 Dec 2026]**. Save with **F2**.
4. Put the mobile number on each party (Create Customer / Modify, MOBILE field).
5. Create the message text: BUSY takes the SMS body from a sales-invoice format named **`BusySMS`**. Without it the body is empty.
   Write the line to match your approved DLT template exactly, using BUSY's voucher variables, for example
   `Dear <<Party Name>>, invoice <<Vch No>> dated <<Vch Date>> for Rs <<Vch Amount>> has been raised.`
   **[UNTESTED]** the exact variable names.
6. Turn **off** "Send PDF link for invoice" in this format. If it is on, BUSY adds a link to the text and it no longer matches your DLT template.
7. Send: save the invoice, answer **Print? Yes**, choose **SMS**, **Send**. The first send asks for a Company Short Name (max 10 characters).

## Classic BUSY 21 **[UNTESTED, menu names from public FAQs]**
1. Administration, Configuration, **WhatsApp/SMS API Configuration**, add a new format (channel SMS API / "SMS Gateway").
2. URL: the Spring Edge URL, using BUSY's placeholders `<<mobile>>` and `<<msg>>` instead of `PHONE_NO` and `MSG_TEXT`:
   `https://web.springedge.com/api/web/send?apikey={API_KEY}&sender={SENDER}&to=<<mobile>>&message=<<msg>>&format=json`
   (SMS gateway guides for BUSY show a GET URL with exactly these two placeholders.)
3. Message templates live under Configuration, Document printing options, Advanced (nature of format "BUSY BNS"); put the approved
   wording there, built from the voucher variables.

## What BUSY placeholders exist
Only these are known, and only as **[UNTESTED]** names:

| Purpose | Magic | Classic | Source |
|---|---|---|---|
| Mobile number of the party | the MOBILE field token | `<<mobile>>` | BUSY FAQ, SMS gateway setup guide |
| Message text | the MESSAGE field token | `<<msg>>` | same |
| Voucher fields inside the message body | | `<<Party Name>>`, `<<Vch No>>`, `<<Vch Amount>>`, `<<Vch Date>>`, `<<Balance>>`, `<<Date>>` | BUSY message-line variables (to verify) |

Anything else (invoice PDF attach, event notification) is a BUSY feature whose behaviour with a plain SMS URL is unknown.
SMS carries text only, so a PDF is not part of this.

## Limits of direct mode
- **No duplicate guard.** Pressing Send twice sends two SMS (Spring Edge does not filter duplicates). The connector's ledger is what prevents that.
- **Unicode:** Spring Edge detects Hindi and other non-English text by itself. Add `&unicode=1` only if a message arrives garbled.
- **Rate limit:** 300 send requests a minute per API key; above that Spring Edge answers HTTP 429. BUSY does not retry, so do not send a long batch at once.
- **Your API key is inside the BUSY setting**, visible to anyone who can open BUSY's configuration. Create a separate key for BUSY on the API Keys page, limit it to your office IP
  address if you can, and rotate it if a staff member leaves.
- **BUSY says "Message sent successfully!" whatever the service answers** **[verified in research, for a different service]**. Check
  delivery in the Spring Edge dashboard, or confirm the first send reached a phone.
- Special characters in the message must be web-encoded. **[UNTESTED]** whether BUSY encodes spaces and `&` in the text; if the
  SMS arrives cut at the first `&`, remove `&` from the wording or use the connector.
- No scheduled reminders, no outstanding reminders. Those need the connector (reads BUSY exports).

## Confirmed with the Spring Edge API docs
GET and POST both work on `/api/web/send` (checked on the real API, 30 Nov 2026). Errors come back as `{"error":"..."}` with HTTP 200 ("Invalid Mobile Numbers", "Invalid Sender ID", "Invalid Template Match", "Insufficent Funds", ...), but BUSY will still say it sent; check the dashboard or run `node src/cli.js status <message id>` with the connector.
To see your approved headers and template wording before writing the BusySMS format, run `node src/cli.js headers` and `node src/cli.js templates <header>` with the connector, or open Templates in the Spring Edge panel.

## First test checklist
1. Open the finished URL in a browser with a real phone number and text instead of the two tokens. If the SMS arrives, the service side is right.
2. Add the URL to BUSY, send one invoice to your own number.
3. Compare the SMS with the approved template. If it was blocked, the wording differs from the DLT template.

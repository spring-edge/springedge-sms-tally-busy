import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.js";

export const sample = (name) => readFileSync(new URL(`../samples/${name}`, import.meta.url));
export const NOW = new Date("2026-11-27T12:00:00Z");
export const noSleep = async () => {};

async function listen(handler) {
  const server = createServer(handler);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => { server.close(r); server.closeAllConnections?.(); }) };
}

export const DEMO_HEADERS = [{ header_name: "SEDEMO", type: "Transactional", templates: 3 }, { header_name: "624262", type: "Promotional", templates: 1 }];
export const DEMO_TEMPLATES = {
  SEDEMO: [
    "Dear {#var#}, invoice {#var#} dated {#var#} for Rs {#var#}. - {#var#}",
    "Dear {#var#}, received Rs {#var#} on {#var#} ({#var#}). - {#var#}",
    "Mobile Number verification code is {#var#} Do not share it",
  ],
  "624262": ["Fixed promo text"],
};

/**
 * Mock Spring Edge (API v2). Every endpoint is POST under /api/. `replies` is a queue of [status, body, headers?] used by web/send
 * before the default 200 JSON ok; the read endpoints answer from `opts` (credits, headers, templates, status) and are never queued.
 * Records every request.
 */
export async function aSpringEdge(replies = [], opts = {}) {
  const requests = [];
  const queue = [...replies];
  const headers = opts.headers ?? DEMO_HEADERS;
  const templates = opts.templates ?? DEMO_TEMPLATES;
  let n = 0;
  const reply = (res, status, body, hdr = {}) => { res.writeHead(status, { "content-type": "application/json", ...hdr }); res.end(typeof body === "string" ? body : JSON.stringify(body)); };
  const s = await listen((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const form = req.method === "POST" ? Object.fromEntries(new URLSearchParams(raw)) : null;
      requests.push({ method: req.method, url: req.url, type: req.headers["content-type"], form, raw });
      const ep = req.url.replace(/^\/api\//, "").replace(/\/$/, "");
      if (opts.readReply && ep !== "web/send") { const r = opts.readReply(ep, form); if (r) return reply(res, ...r); }
      if (ep === "status/credit") return reply(res, 200, { credits: opts.credits ?? 101 });
      if (ep === "web/get_headers") return reply(res, 200, { headers });
      if (ep === "web/get_templates") {
        const list = templates[form.sender];
        return list ? reply(res, 200, { header_name: form.sender, templates: list.map((template_text) => ({ template_text })) }) : reply(res, 200, { error: "Invalid Sender ID" });
      }
      if (ep === "status/message") return reply(res, 200, { id: form.messageid, Recipient: "919876543210", status: "DELIVRD", UpdatedTime: "2026-11-30 10:00:00" });
      if (ep === "status/group") return reply(res, 200, [1, 2].map((i) => ({ id: `${form.messagegid}-${i}`, Recipient: `91987654321${i}`, status: i === 1 ? "DELIVRD" : "AWAITED-DLR", UpdatedTime: "2026-11-30 10:00:00" })));
      const [status, body, hdr] = queue.shift() ?? [200, JSON.stringify({ groupID: 61, MessageIDs: `61-${++n}`, status: "AWAITED-DLR" })];
      if (status === 0) return req.socket.destroy();
      reply(res, status, body, hdr);
    });
  });
  return { ...s, requests, sends: () => requests.filter((r) => r.url.startsWith("/api/web/send")), calls: (ep) => requests.filter((r) => r.url.replace(/\/$/, "") === `/api/${ep}`) };
}

/** Mock TallyPrime XML port answering from the sample files by request ID. */
export async function aTally(replies = {}) {
  const requests = [];
  const s = await listen((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      requests.push(body);
      const id = body.match(/<ID>([^<]+)<\/ID>/)?.[1];
      const file = { "Bills Receivable": "bills-receivable.xml", SpringEdgeVouchers: "vouchers.xml", SpringEdgeLedgers: "ledgers.xml" }[id];
      res.writeHead(200, { "content-type": "text/xml" });
      res.end(replies[id] ?? (file ? sample(file) : "<RESPONSE>Unknown Request, cannot be processed</RESPONSE>"));
    });
  });
  return { ...s, requests };
}

/** A work folder with a written config.json (merged over a base for the given source) and its loaded form. */
export function workspace(over = {}, { sendOnly = false } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "se-sms-"));
  for (const f of ["busy-vouchers.csv", "busy-outstanding.csv", "busy-outstanding.xml", "busy-parties.csv"]) writeFileSync(path.join(dir, f), sample(f));
  const base = {
    serviceUrl: "http://127.0.0.1:1", apiKey: "KEY123", sender: "SEDEMO", company: "Acme", source: "tally", retries: 1,
    templates: {
      invoice: { text: "Dear {party}, invoice {voucher_no} dated {date} for Rs {amount}. - {company}" },
      receipt: { text: "Dear {party}, received Rs {amount} on {date} ({voucher_no}). - {company}" },
      reminder: { text: "Dear {party}, Rs {due_amount} bill {bill_no} due {due_date}, {days_overdue} days overdue. - {company}" },
    },
    ...over,
  };
  writeFileSync(path.join(dir, "config.json"), JSON.stringify(base));
  const file = path.join(dir, "config.json");
  return { dir, file, cfg: loadConfig(file, {}, { sendOnly }), ledger: () => JSON.parse(readFileSync(path.join(dir, "sent-ledger.json"), "utf8")) };
}

export const busyCfg = {
  source: "busy",
  busy: {
    lookbackDays: 30, // the sample vouchers are 10-11 days before NOW
    partyFile: "busy-parties.csv",
    vouchers: { exportFile: "busy-vouchers.csv", columns: { voucherType: "Vch Type", vchNo: "Vch No", date: "Date", party: "Party Name", amount: "Amount", mobile: "Mobile" } },
    bills: { exportFile: "busy-outstanding.csv", columns: { billNo: "Ref No", party: "Party Name", dueDate: "Due Date", amount: "Bill Amount", balance: "Pending Amount" } },
  },
};

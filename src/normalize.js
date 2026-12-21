// Turns export rows (objects keyed by lower-cased column name) into the bridge's bill shape:
// { billNo, party, mobile, amount, dueDate: YYYY-MM-DD, balance }.

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const iso = (y, m, d) => {
  const s = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const t = new Date(`${s}T00:00:00Z`).getTime();
  return Number.isNaN(t) ? null : new Date(t).toISOString().startsWith(s) ? s : null;
};

/** "20-11-2026", "20/11/26", "20-Nov-2026", "2026-11-20" to YYYY-MM-DD; null if not a real date. `order` is "dmy" (BUSY default) or "mdy". */
export function parseDate(raw, order = "dmy") {
  const s = String(raw ?? "").trim();
  if (/^\d{5}(\.\d+)?$/.test(s)) return new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(s)) * 86_400_000).toISOString().slice(0, 10); // Excel serial
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) return iso(m[1], m[2], m[3]);
  m = s.match(/^(\d{1,2})[-/. ]([A-Za-z]{3})[A-Za-z]*[-/. ,]+(\d{2,4})$/);
  if (m) { const mon = MONTHS.indexOf(m[2].toLowerCase()); return mon < 0 ? null : iso(year(m[3]), mon + 1, m[1]); }
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (!m) return null;
  return order === "mdy" ? iso(year(m[3]), m[1], m[2]) : iso(year(m[3]), m[2], m[1]);
}
const addDays = (d, n) => (d ? new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10) : null);
const year = (y) => (y.length === 2 ? 2000 + Number(y) : Number(y));

/** "1,23,456.50", "1,200.00 Dr", "500 Cr" (negative), "(75)" (negative) to a number; null if not numeric. */
export function parseAmount(raw) {
  const s = String(raw ?? "").trim();
  const m = s.match(/^(\(?)\s*(-?)\s*([\d,]*\.?\d+)\s*(\)?)\s*(dr|cr)?\.?$/i);
  if (!m) return null;
  const n = Number(m[3].replace(/,/g, ""));
  return m[1] || m[2] || m[5]?.toLowerCase() === "cr" ? -n : n;
}

/**
 * Bills from rows. Rows without a bill number are totals or blanks and are skipped quietly; rows with
 * an unreadable date or amount are skipped and counted in `skipped`. A bill listed twice (same party and
 * number, e.g. part-payments on separate lines) is merged by adding its amounts.
 * `mobiles` maps lower-cased party name to number(s), for exports without a mobile column.
 */
// Without a due-date column (BUSY Magic's Bills Receivable has none) the due date is the bill date plus `creditDays`.
export function rowsToBills(rows, columns, { dateOrder = "dmy", creditDays = 30, mobiles = new Map() } = {}) {
  const col = Object.fromEntries(Object.entries(columns).map(([k, v]) => [k, String(v).trim().toLowerCase()]));
  const bills = new Map();
  let skipped = 0;
  for (const r of rows) {
    const billNo = r[col.billNo] ?? "", party = r[col.party] ?? "";
    if (!billNo || !party) continue;
    const balance = parseAmount(r[col.balance]);
    const amount = col.amount ? parseAmount(r[col.amount]) : balance;
    const dueDate = col.dueDate ? parseDate(r[col.dueDate], dateOrder) : addDays(parseDate(r[col.billDate], dateOrder), creditDays);
    if (balance === null || amount === null || !dueDate) { skipped++; continue; }
    const mobile = (col.mobile ? r[col.mobile] : "") || mobiles.get(party.toLowerCase()) || "";
    const id = `${party.toLowerCase()}|${billNo}`;
    const have = bills.get(id);
    if (have) { have.amount += amount; have.balance += balance; }
    else bills.set(id, { billNo, party, mobile, amount, dueDate, balance });
  }
  return { bills: [...bills.values()], skipped };
}

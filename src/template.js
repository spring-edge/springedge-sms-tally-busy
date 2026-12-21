// Message templates: text with {placeholders}.

export const PLACEHOLDERS = ["party", "voucher_no", "amount", "date", "due_amount", "due_date", "bill_no", "days_overdue", "company"];

/** Indian digit grouping with two decimals: 125000 -> "1,25,000.00". */
export function formatMoney(n) {
  return Number(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** YYYY-MM-DD to DD-MM-YYYY. */
export const formatDate = (iso) => (iso ? String(iso).split("-").reverse().join("-") : "");

/** Names of {placeholders} used in a template text that are not known. */
export function unknownPlaceholders(text) {
  return [...String(text).matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]).filter((n) => !PLACEHOLDERS.includes(n));
}

/** Fill a template. A value that is missing becomes an empty string. */
export function render(text, values) {
  return String(text).replace(/\{([a-z_]+)\}/g, (m, n) => (PLACEHOLDERS.includes(n) ? String(values[n] ?? "") : m));
}

/** Placeholder values for an event (see events in sources). */
export function valuesFor(ev, company) {
  return {
    party: ev.party, voucher_no: ev.vchNo ?? "", amount: ev.amount != null ? formatMoney(ev.amount) : "",
    date: formatDate(ev.date), due_amount: ev.dueAmount != null ? formatMoney(ev.dueAmount) : "",
    due_date: formatDate(ev.dueDate), bill_no: ev.billNo ?? ev.vchNo ?? "", days_overdue: ev.daysOverdue != null ? String(Math.max(0, ev.daysOverdue)) : "", company,
  };
}

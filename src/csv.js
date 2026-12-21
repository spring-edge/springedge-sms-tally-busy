// Minimal RFC 4180 CSV reader: quoted fields, doubled quotes, CRLF, BOM. Returns rows of strings.

export function parseCsv(text, delimiter = ",") {
  const rows = [];
  let row = [], field = "", quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === delimiter) { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field); field = "";
      rows.push(row); row = [];
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((f) => f.trim() !== ""));
}

/**
 * Rows as objects keyed by lower-cased header. BUSY reports start with title lines, so the header
 * is the first row that contains every name in `required` (case-insensitive).
 */
export function csvToObjects(text, required, delimiter = ",") {
  return rowsToObjects(parseCsv(text, delimiter), required);
}

/** Same as csvToObjects for rows that are already split (an .xlsx sheet). */
export function rowsToObjects(rows, required) {
  const want = required.map((n) => n.trim().toLowerCase());
  const at = rows.findIndex((r) => want.every((w) => r.some((f) => f.trim().toLowerCase() === w)));
  if (at < 0) throw new Error(`header row with columns [${required.join(", ")}] not found; check "columns" in config.json`);
  const head = rows[at].map((f) => f.trim().toLowerCase());
  return rows.slice(at + 1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? "").trim()])));
}

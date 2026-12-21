// Phone normalisation to India format 91XXXXXXXXXX (12 digits, no plus).

/** One number to 91XXXXXXXXXX, or null if it is not a valid Indian mobile. */
export function normalisePhone(raw) {
  let d = String(raw ?? "").replace(/\D+/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  if (d.length === 10) d = `91${d}`;
  return /^91[6-9]\d{9}$/.test(d) ? d : null;
}

/** Every valid number in a field such as "98765 43210 / +91-98111-22233" (split on / , ; | and newlines), unique. */
export function normalisePhones(raw) {
  const out = [];
  for (const part of String(raw ?? "").split(/[\/,;|\n]+/)) {
    const n = normalisePhone(part);
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}

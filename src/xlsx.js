// Minimal .xlsx reader for BUSY Magic's report exports (it offers Excel, not CSV): the first worksheet as
// rows of strings. No dependency: the zip's central directory is read and entries inflated with zlib.
// Excel leaves empty cells out, so each cell is placed by its column letters ("C7" is the third column).

import { inflateRawSync } from "node:zlib";

/** Name -> bytes for every entry of a zip (stored or deflated). */
function unzip(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error("not an .xlsx file (no zip directory found)");
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const out = new Map();
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + size);
    out.set(name, method === 8 ? inflateRawSync(raw) : raw);
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return out;
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const text = (s) =>
  s.replace(/<[^>]+>/g, "").replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) =>
    e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENTITIES[e.toLowerCase()] ?? m);

/** BUSY writes with the OpenXML SDK, which prefixes every element (`<x:row>`); drop element prefixes so one pattern fits both. */
const unprefix = (xml) => xml.replace(/<(\/?)[A-Za-z_][\w.-]*:/g, "<$1");

/** "A" -> 0, "Z" -> 25, "AA" -> 26. */
const colIndex = (letters) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

/** The first worksheet of an .xlsx as rows of trimmed strings; fully blank rows are dropped. */
export function xlsxRows(buf) {
  const files = unzip(buf);
  const shared = [...unprefix(files.get("xl/sharedStrings.xml")?.toString("utf8") ?? "").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
    [...m[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((t) => text(t[1])).join(""));
  const sheetName = [...files.keys()].filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort()[0];
  if (!sheetName) throw new Error("the .xlsx file has no worksheet");
  const sheet = unprefix(files.get(sheetName).toString("utf8"));
  const rows = [];
  for (const r of sheet.matchAll(/<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g)) {
    const row = [];
    for (const c of r[1].matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = c[1].match(/\br="([A-Z]+)\d+"/)?.[1];
      const type = c[1].match(/\bt="(\w+)"/)?.[1];
      const body = c[2] ?? "";
      const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      const value = type === "s" ? shared[Number(v)] ?? "" : type === "inlineStr" ? text(body.match(/<is>([\s\S]*?)<\/is>/)?.[1] ?? "") : text(v ?? "");
      row[ref ? colIndex(ref) : row.length] = value.trim();
    }
    const filled = Array.from(row, (x) => x ?? "");
    if (filled.some((f) => f !== "")) rows.push(filled);
  }
  return rows;
}

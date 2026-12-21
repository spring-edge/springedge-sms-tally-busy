// Builds springedge-sms-connector.zip. Pure Node (zlib): no zip binary needed; fixed timestamps and sorted names so the bytes are reproducible.
// Allow-list: src/ (with src/whatsapp-lib/), README.md, BUSY-DIRECT.md, INSTALL.txt, config.sample.json, package.json. Never tests, config.json, ledgers or logs.
// Usage: node scripts/pack.mjs <output.zip>

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const FOLDER = "springedge-sms-connector";
const TOP_FILES = ["BUSY-DIRECT.md", "INSTALL.txt", "README.md", "config.sample.json", "package.json"];

/** Files in the zip, relative to the project folder, "/" separators, sorted. */
export function packFileList(root = ROOT) {
  const js = (dir) => readdirSync(path.join(root, dir), { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith(".js")).map((e) => `${dir}/${e.name}`);
  return [...TOP_FILES, ...js("src"), ...js("src/whatsapp-lib")].sort();
}

/** Zip bytes for [{ name, data }]. Deflate, 1980-01-01 timestamps, UTF-8 names. */
export function buildZip(entries) {
  const parts = [], central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const packed = deflateRawSync(data, { level: 9 });
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x0021, 12);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    parts.push(local, nameBuf, packed);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(20, 6);
    local.copy(head, 8, 6, 30);
    head.writeUInt32LE(offset, 42);
    central.push(head, nameBuf);
    offset += local.length + nameBuf.length + packed.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, centralBuf, end]);
}

/** Packs the project into outFile; returns the names in the zip. */
export function pack(outFile, root = ROOT) {
  const entries = packFileList(root).map((n) => ({ name: `${FOLDER}/${n}`, data: readFileSync(path.join(root, n)) }));
  mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
  writeFileSync(outFile, buildZip(entries));
  return entries.map((e) => e.name);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = process.argv[2];
  if (!out) { console.error("usage: node scripts/pack.mjs <output.zip>"); process.exit(2); }
  console.log(`Packed ${pack(out).length} files into ${out}`);
}

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { inflateRawSync } from "node:zlib";
import { pack, packFileList } from "../scripts/pack.mjs";

test("pack: allow-listed files only, reproducible, valid zip", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "se-pack-"));
  const names = pack(path.join(dir, "a.zip"));
  pack(path.join(dir, "b.zip"));
  assert.deepEqual(readFileSync(path.join(dir, "a.zip")), readFileSync(path.join(dir, "b.zip")));
  assert.ok(names.includes("springedge-sms-connector/src/cli.js"));
  assert.ok(names.includes("springedge-sms-connector/config.sample.json"));
  assert.equal(names.some((n) => /\/(test|samples|dist)\/|\/config\.json$|sent-ledger|\.log$/.test(n)), false);
  assert.deepEqual(packFileList().length, names.length);
  // read the first entry back by hand (local header at offset 0)
  const z = readFileSync(path.join(dir, "a.zip"));
  const nameLen = z.readUInt16LE(26), size = z.readUInt32LE(18);
  const data = inflateRawSync(z.subarray(30 + nameLen, 30 + nameLen + size));
  assert.equal(data.toString(), readFileSync(new URL("../BUSY-DIRECT.md", import.meta.url), "utf8"));
  try { execFileSync("unzip", ["-tq", path.join(dir, "a.zip")], { stdio: "pipe" }); } catch (e) { if (e.code !== "ENOENT") throw e; }
});

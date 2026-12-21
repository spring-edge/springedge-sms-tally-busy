import { appendFileSync, renameSync, statSync } from "node:fs";

const MAX_BYTES = 1_000_000;

/** Logger that prints and appends to a file, keeping one rotated copy (<file>.1). Never logs bill contents. */
export function makeLogger(file) {
  return (msg) => {
    const line = `${new Date().toISOString()} ${msg}`;
    console.log(line);
    if (!file) return;
    try {
      if (statSync(file, { throwIfNoEntry: false })?.size > MAX_BYTES) renameSync(file, `${file}.1`);
      appendFileSync(file, `${line}\n`);
    } catch (e) {
      console.error(`cannot write log file: ${e.message}`);
    }
  };
}

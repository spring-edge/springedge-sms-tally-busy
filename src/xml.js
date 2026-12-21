// Best-effort reader for a flat XML export: <Root><Bill><Party>..</Party><Amount>..</Amount></Bill>...</Root>.
// No XML library: it finds each <rowTag> element and reads its direct child tags (and attributes) as
// text. Nested structures are not supported; use CSV if BUSY's XML is deeper than this.

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (s) =>
  s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => {
    if (e[0] === "#") return String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENTITIES[e.toLowerCase()] ?? m;
  });

/** Rows as objects keyed by lower-cased tag/attribute name. */
export function xmlToObjects(text, rowTag) {
  const row = new RegExp(`<${rowTag}(\\s[^>]*)?>([\\s\\S]*?)</${rowTag}>`, "gi");
  const out = [];
  for (const m of text.matchAll(row)) {
    const obj = {};
    for (const a of (m[1] ?? "").matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) obj[a[1].toLowerCase()] = decode(a[2]).trim();
    for (const c of m[2].matchAll(/<([\w:.-]+)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/g)) obj[c[1].toLowerCase()] = decode(c[2]).trim();
    out.push(obj);
  }
  return out;
}

// Template check: every configured message template must match one approved template of the configured sender.
// {#var#} in an approved template is a wildcard; {placeholders} in our template are filled with a sample word first.

import { PLACEHOLDERS } from "./template.js";
import { getTemplates } from "./send.js";

const squash = (s) => String(s).replace(/\s+/g, " ").trim();
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Regex for an approved template text: literal text, with each {#var#} matching one or more characters. */
export function approvedPattern(text) {
  const parts = squash(text).split("{#var#}").map(escapeRe);
  return new RegExp(`^${parts.join(".+?")}$`, "s");
}

/** Our template with every {placeholder} replaced by a sample value. */
export function sampleOf(text) {
  return squash(String(text).replace(/\{([a-z_]+)\}/g, (m, n) => (PLACEHOLDERS.includes(n) ? "X" : m)));
}

/** True when `ours` (our template text) matches the approved template text. */
export const matchesApproved = (ours, approved) => approvedPattern(approved).test(sampleOf(ours));

/**
 * Fetch the approved templates of cfg.sender and test each configured template.
 * Returns { sender, approvedCount, results: [{ key, ok, matched }] } (matched = index of the approved template, or -1).
 * Throws when the API cannot be asked (bad key, unknown sender, network).
 */
export async function checkTemplates(cfg, opts = {}) {
  const { templates } = await getTemplates(cfg, cfg.sender, opts);
  const approved = templates.map((t) => t.template_text ?? t.text ?? "");
  const results = Object.entries(cfg.templates ?? {}).filter(([, t]) => t?.text).map(([key, t]) => {
    const matched = approved.findIndex((a) => matchesApproved(t.text, a));
    return { key, ok: matched >= 0, matched };
  });
  return { sender: cfg.sender, approvedCount: approved.length, results };
}

/**
 * #131 — `[ref:<id>]` citation markers are fact check input, never user text.
 *
 * The agent runtime's model attributes knowledge-graph-grounded statements with
 * them, the fact check checks them, and every channel must remove them
 * before a person reads the answer. Real ids carry `:` and `.`
 * (`turn:<scope>:<ISO time>`, `odoo:res.partner:42`), so a marker's id is
 * anything up to the closing bracket that is not whitespace — the same shape
 * the fact check's detector accepts (`harness-fact-check/src/citationMarkers.ts`,
 * which strips them the same way before extraction — kept in step by
 * `test/factCheckCitationMarkerStrip.test.ts`).
 *
 * Pure and idempotent.
 */
const CITATION_MARKER_REGEX = /[ \t]?\[ref:[^\]\s]+\]/gi;

export function stripCitationMarkers(text: string): string {
  return text.replace(CITATION_MARKER_REGEX, '');
}

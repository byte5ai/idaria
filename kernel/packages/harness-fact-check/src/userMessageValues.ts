import type { Claim } from './claimTypes.js';

/**
 * Whether a claim only repeats a value the user wrote in the message the
 * answer replies to.
 *
 * The trace cross-check fails an Odoo claim as `tool_not_called` when the
 * turn made no Odoo call: the model stated live data it never fetched. A
 * value the user typed needs no fetching — "Ich habe die Rechnung
 * RG-2026-0815 über 1.234,56 € bekommen …" answered by a summary of exactly
 * those values recalls nothing. The pipeline still re-reads such a claim
 * against its record; where the record cannot settle it, the message is the
 * claim's evidence, with `user_message` as its source.
 *
 * A claim counts as given when
 *  - its text appears in the user message as a whole token sequence (case
 *    and whitespace runs set aside), not cut out of a longer reference,
 *    number or date, or
 *  - its parsed value does: an id as a token, an amount as a
 *    number the message writes (German or English separators), a date as a
 *    `yyyy-mm-dd` or `dd.mm.yyyy` date in the message.
 * An aggregate (a sum, count or average over a set) is never taken as given:
 * the set is what the turn would have had to read.
 * Nothing here leaves the process; it reads the real user message only.
 *
 * Linear in the message length: no backtracking patterns.
 */
export function userMessageStates(claim: Claim, userMessage: string): boolean {
  if (claim.type === 'aggregate' || userMessage.trim().length === 0) return false;
  const message = fold(userMessage);
  if (containsToken(message, fold(claim.text))) return true;

  const { value } = claim;
  if (value === undefined) return false;
  switch (claim.type) {
    case 'id':
      return containsToken(message, fold(String(value)));
    case 'amount': {
      const n = typeof value === 'number' ? value : numberCandidates(value)[0];
      return n !== undefined && messageNumbers(userMessage).some((m) => Math.abs(m - n) < 0.005);
    }
    case 'date': {
      const iso = typeof value === 'string' ? /^\d{4}-\d{2}-\d{2}/.exec(value.trim())?.[0] : undefined;
      return iso !== undefined && messageDates(userMessage).has(iso);
    }
    default:
      return false;
  }
}

/** Lower case, each whitespace run as one space, trimmed. */
function fold(value: string): string {
  return value.toLowerCase().replace(/\s+/g, ' ').trim();
}

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[\p{L}\p{N}]/u.test(ch);
}

function isDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= '0' && ch <= '9';
}

/**
 * Whether two neighbouring characters belong to one written token: both a
 * letter or digit, or a digit joined to a reference or number separator
 * (`-`, `/`, or `.`/`,` with a digit on its far side), so "2026" is not cut
 * out of "RG-2026-0815" nor "56" out of "1.234,56". `far` is the character
 * beyond `outer`, away from the needle.
 */
function joins(inner: string, outer: string | undefined, far: string | undefined): boolean {
  if (outer === undefined) return false;
  if (isWordChar(inner) && isWordChar(outer)) return true;
  if (isDigit(inner) && (outer === '-' || outer === '/')) return true;
  if (isDigit(inner) && (outer === '.' || outer === ',') && isDigit(far)) return true;
  return /[-/.,]/.test(inner) && isDigit(outer);
}

/**
 * `needle` occurs in `hay` as a token of its own: "15" is not found inside
 * "2015", "RG-1" not inside "RG-12", "0815" not inside "RG-2026-0815".
 */
function containsToken(hay: string, needle: string): boolean {
  if (needle.length === 0) return false;
  let from = 0;
  for (;;) {
    const at = hay.indexOf(needle, from);
    if (at < 0) return false;
    const end = at + needle.length;
    const glued =
      joins(needle.charAt(0), at > 0 ? hay.charAt(at - 1) : undefined, at > 1 ? hay.charAt(at - 2) : undefined) ||
      joins(needle.charAt(needle.length - 1), hay.charAt(end) || undefined, hay.charAt(end + 1) || undefined);
    if (!glued) return true;
    from = at + 1;
  }
}

/**
 * Every number the message writes as a number of its own: not part of a
 * reference ("RG-2026-0815", "INV/2026/42") or a word. A token whose
 * separators are ambiguous ("1.234") yields every reading.
 */
function messageNumbers(message: string): number[] {
  const out: number[] = [];
  for (const m of message.matchAll(/\d[\d.,']*/g)) {
    const at = m.index;
    const before = at > 0 ? message.charAt(at - 1) : '';
    const token = m[0].replace(/[.,']+$/, '');
    const after = message.charAt(at + token.length);
    if (/[\p{L}\-/]/u.test(before) || /[\p{L}\-/]/u.test(after)) continue;
    out.push(...numberCandidates(token));
  }
  return out;
}

/** The readings of one written number, German and English separators. */
function numberCandidates(raw: string): number[] {
  const token = raw.trim().replace(/'/g, '');
  if (!/^\d[\d.,]*$/.test(token)) return [];
  const lastDot = token.lastIndexOf('.');
  const lastComma = token.lastIndexOf(',');
  if (lastDot < 0 && lastComma < 0) return [Number(token)];
  if (lastDot >= 0 && lastComma >= 0) {
    const decimal = lastDot > lastComma ? '.' : ',';
    const thousands = decimal === '.' ? ',' : '.';
    return finite([Number(token.split(thousands).join('').replace(decimal, '.'))]);
  }
  const sep = lastDot >= 0 ? '.' : ',';
  const parts = token.split(sep);
  const grouped = parts.slice(1).every((p) => p.length === 3);
  const asThousands = Number(parts.join(''));
  if (parts.length > 2) return grouped ? finite([asThousands]) : [];
  const asDecimal = Number(`${parts[0] ?? ''}.${parts[1] ?? ''}`);
  return finite(grouped ? [asThousands, asDecimal] : [asDecimal]);
}

function finite(values: number[]): number[] {
  return values.filter((v) => Number.isFinite(v));
}

/** The calendar dates the message writes, as `yyyy-mm-dd`. */
function messageDates(message: string): Set<string> {
  const out = new Set<string>();
  for (const m of message.matchAll(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g)) {
    out.add(`${m[1] ?? ''}-${m[2] ?? ''}-${m[3] ?? ''}`);
  }
  for (const m of message.matchAll(/(?<![\d.])(\d{1,2})\.(\d{1,2})\.(\d{4})(?!\d)/g)) {
    out.add(`${m[3] ?? ''}-${(m[2] ?? '').padStart(2, '0')}-${(m[1] ?? '').padStart(2, '0')}`);
  }
  return out;
}

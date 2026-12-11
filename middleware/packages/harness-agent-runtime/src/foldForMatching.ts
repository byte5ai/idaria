/**
 * #2459 N7 — a copy of somebody else's text in which spellings of a line
 * only the kernel writes can be found in their variants: compatibility forms
 * folded (NFKC: full-width letters and brackets), invisible characters
 * dropped (format characters such as zero-width space and joiners,
 * combining marks such as variation selectors, Hangul fillers), and every
 * dash folded to `-`.
 *
 * For MATCHING only. Callers neutralise the original text and fall back to
 * the folded copy only when a variant is found there, so ordinary text
 * (`10 m²`, emoji sequences, right-to-left marks) reaches its reader as written.
 * Look-alike letters of other scripts are not folded; ADR-0387 accepts that rest.
 */
export function foldForMatching(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\p{Cf}\p{Mn}\u115F\u1160\u3164\uFFA0]/gu, '')
    .replace(/\p{Pd}/gu, '-');
}

/** Word separators a variant may use instead of a space. */
export const VARIANT_SEPARATOR = String.raw`[\s_.\-]+`;

/**
 * Neutralise `pattern` in `text`: in the original first; when the folded
 * copy of that result still matches, in the folded copy (which is returned).
 * `pattern` must be global.
 */
export function neutraliseVariants(
  text: string,
  pattern: RegExp,
  replace: (match: string) => string,
): string {
  const plain = text.replace(pattern, replace);
  const folded = foldForMatching(plain);
  pattern.lastIndex = 0;
  const stillThere = pattern.test(folded);
  pattern.lastIndex = 0;
  return stillThere ? folded.replace(pattern, replace) : plain;
}

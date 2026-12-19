/**
 * Number formatting for Vega-Lite charts. Vega formats every number with the
 * en-US rules ("182,000") unless the spec carries `config.locale.number`, so a
 * chart in a German answer needs that block to read "182.000".
 */

/** The d3-format locale fields this module sets. */
export interface VegaNumberLocale {
  decimal: string;
  thousands: string;
  grouping: number[];
  currency: [string, string];
}

type JsonObject = Record<string, unknown>;

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The separators of a BCP 47 language tag (`de`, `en-GB`, `de-CH`), read from
 * the runtime's locale data. Undefined for a tag the runtime rejects.
 *
 * Digits stay Latin, as d3 writes them. A space-like group separator becomes
 * a no-break space, which every chart font has. The currency stays d3's
 * default: the tag names a language, not the currency of the data.
 */
export function vegaNumberLocale(languageTag: string): VegaNumberLocale | undefined {
  let parts: Intl.NumberFormatPart[];
  try {
    parts = new Intl.NumberFormat(languageTag, {
      numberingSystem: 'latn',
      useGrouping: true,
      minimumFractionDigits: 1,
    }).formatToParts(1234567.8);
  } catch {
    return undefined;
  }
  const decimal = parts.find((part) => part.type === 'decimal')?.value;
  const group = parts.find((part) => part.type === 'group')?.value;
  if (!decimal || !group) return undefined;
  return {
    decimal,
    thousands: /^\s+$/u.test(group) ? '\u00a0' : group,
    grouping: [3],
    currency: ['$', ''],
  };
}

/**
 * Returns `source` with `config.locale.number` set for `languageTag`.
 *
 * The source comes back unchanged when it is no JSON object (the renderer
 * reports that), when the tag is unknown, or when the spec already sets
 * `config.locale.number`: what the author wrote wins.
 */
export function withVegaNumberLocale(source: string, languageTag: string): string {
  const number = vegaNumberLocale(languageTag);
  if (!number) return source;
  let spec: unknown;
  try {
    spec = JSON.parse(source);
  } catch {
    return source;
  }
  if (!isJsonObject(spec)) return source;
  const config = spec.config ?? {};
  if (!isJsonObject(config)) return source;
  const locale = config.locale ?? {};
  if (!isJsonObject(locale) || locale.number !== undefined) return source;
  return JSON.stringify({ ...spec, config: { ...config, locale: { ...locale, number } } });
}

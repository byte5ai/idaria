/**
 * Synthetic-Input-Generator (B.9-2) — produces a minimal value that
 * passes a tool's `input` JSON-schema, used by RuntimeSmoke to invoke
 * each tool with something validation-shaped instead of `{}`. Walks
 * the schema and picks deterministic defaults:
 *
 *   string  → enum_values[0], else the first of these that meets `pattern`,
 *             `minLength` and `maxLength`: a declared example, the default,
 *             a sample of the declared `format`, "test", any other sample
 *   number  → schema.minimum ?? 1
 *   integer → schema.minimum ?? 1
 *   boolean → true
 *   null    → null
 *   array   → [] (or [generateForItem] if minItems > 0)
 *   object  → walk required[] + .properties
 *
 * Anything unrecognised → null + warning via the optional `onUnknown`
 * callback. The generator is deterministic — same schema in, same
 * value out — so smoke-test results stay reproducible.
 *
 * A pattern none of them meets keeps "test": there is no generation from a
 * regular expression, so an unusual pattern needs an example in the schema.
 *
 * NOT a general-purpose faker. Output values are picked to satisfy
 * required-field semantics ONLY; they don't try to represent realistic
 * domain data. Behaviour-quality testing is B.10's job.
 */

/** Valid values per JSON Schema `format`, most common notation first. */
const FORMAT_SAMPLES: ReadonlyMap<string, readonly string[]> = new Map([
  ['date', ['2000-01-01']],
  ['date-time', ['2000-01-01T00:00:00Z', '2000-01-01T00:00:00']],
  ['time', ['00:00:00Z', '00:00:00', '00:00']],
  ['duration', ['P1D']],
  ['email', ['test@example.com']],
  ['hostname', ['example.com']],
  ['uri', ['https://example.com']],
  ['uuid', ['00000000-0000-4000-8000-000000000000']],
  ['ipv4', ['192.0.2.1']],
  ['ipv6', ['2001:db8::1']],
]);

/** Tried when only a `pattern` says what the string looks like. */
const PATTERN_SAMPLES: readonly string[] = [
  ...[...FORMAT_SAMPLES.values()].flat(),
  '01.01.2000',
  '2000-01',
  '2000',
  '12345',
  '1',
  'TEST',
  'EUR',
  'DE',
];

export interface GenerateOptions {
  /** Cap recursion depth for nested objects/arrays. Default 6. */
  maxDepth?: number;
  /** Called once per unrecognised schema fragment. Useful for tests + telemetry. */
  onUnknown?: (path: string, schema: unknown) => void;
}

export function generateInputForSchema(
  schema: unknown,
  opts: GenerateOptions = {},
): unknown {
  const maxDepth = opts.maxDepth ?? 6;
  return walk(schema, '', 0, maxDepth, opts.onUnknown);
}

function walk(
  schema: unknown,
  path: string,
  depth: number,
  maxDepth: number,
  onUnknown?: (path: string, schema: unknown) => void,
): unknown {
  if (depth > maxDepth) return null;
  if (!schema || typeof schema !== 'object') {
    onUnknown?.(path, schema);
    return null;
  }

  const s = schema as Record<string, unknown>;

  // Enum wins regardless of `type` — pick first enum value.
  if (Array.isArray(s['enum']) && s['enum'].length > 0) {
    return s['enum'][0];
  }

  // anyOf / oneOf — pick first branch that resolves to something.
  for (const key of ['anyOf', 'oneOf'] as const) {
    const branches = s[key];
    if (Array.isArray(branches) && branches.length > 0) {
      return walk(branches[0], `${path}.${key}[0]`, depth + 1, maxDepth, onUnknown);
    }
  }

  // Before allOf: Zod writes the second pattern of a string there.
  if (s['type'] === 'string') return generateString(s, path, onUnknown);

  // allOf — fold all branches; later overrides earlier.
  if (Array.isArray(s['allOf'])) {
    let merged: Record<string, unknown> = {};
    for (let i = 0; i < s['allOf'].length; i += 1) {
      const branch = walk(
        s['allOf'][i],
        `${path}.allOf[${String(i)}]`,
        depth + 1,
        maxDepth,
        onUnknown,
      );
      if (branch && typeof branch === 'object' && !Array.isArray(branch)) {
        merged = { ...merged, ...(branch as Record<string, unknown>) };
      }
    }
    return merged;
  }

  const type = s['type'];
  if (typeof type === 'string') {
    return generateByType(type, s, path, depth, maxDepth, onUnknown);
  }

  // No `type` — try to infer from `properties` (object shorthand).
  if (typeof s['properties'] === 'object') {
    return generateByType('object', s, path, depth, maxDepth, onUnknown);
  }
  if (Array.isArray(s['items'])) {
    return generateByType('array', s, path, depth, maxDepth, onUnknown);
  }

  onUnknown?.(path, schema);
  return null;
}

function generateByType(
  type: string,
  schema: Record<string, unknown>,
  path: string,
  depth: number,
  maxDepth: number,
  onUnknown?: (path: string, schema: unknown) => void,
): unknown {
  switch (type) {
    case 'number':
    case 'integer': {
      const min = typeof schema['minimum'] === 'number' ? schema['minimum'] : null;
      if (min !== null && min > 1) return min;
      return 1;
    }
    case 'boolean':
      return true;
    case 'null':
      return null;
    case 'array': {
      const minItems = typeof schema['minItems'] === 'number' ? schema['minItems'] : 0;
      if (minItems === 0) return [];
      const items = schema['items'];
      const sample = walk(items, `${path}[]`, depth + 1, maxDepth, onUnknown);
      return Array.from({ length: minItems }, () => sample);
    }
    case 'object': {
      const props = schema['properties'];
      const required = Array.isArray(schema['required']) ? schema['required'] : [];
      const out: Record<string, unknown> = {};
      if (props && typeof props === 'object') {
        for (const reqKey of required) {
          if (typeof reqKey !== 'string') continue;
          const subSchema = (props as Record<string, unknown>)[reqKey];
          out[reqKey] = walk(
            subSchema,
            `${path}.${reqKey}`,
            depth + 1,
            maxDepth,
            onUnknown,
          );
        }
      }
      return out;
    }
    default:
      onUnknown?.(path, schema);
      return null;
  }
}

function generateString(
  schema: Record<string, unknown>,
  path: string,
  onUnknown?: (path: string, schema: unknown) => void,
): string {
  const min = typeof schema['minLength'] === 'number' ? schema['minLength'] : 0;
  const max = typeof schema['maxLength'] === 'number' ? schema['maxLength'] : Infinity;
  const allOf = Array.isArray(schema['allOf']) ? schema['allOf'] : [];
  const patterns = [schema, ...allOf].flatMap((part) => compilePattern(part));
  const plain = 'test'.padEnd(min, 'x').slice(0, max);

  const examples = Array.isArray(schema['examples']) ? schema['examples'] : [];
  const format = typeof schema['format'] === 'string' ? schema['format'] : '';
  const candidates: readonly unknown[] = [
    ...examples,
    schema['default'],
    ...(FORMAT_SAMPLES.get(format) ?? []),
    plain,
    ...PATTERN_SAMPLES,
  ];
  const match = candidates.find(
    (value): value is string =>
      typeof value === 'string' &&
      value.length > 0 &&
      value.length >= min &&
      value.length <= max &&
      patterns.every((pattern) => pattern.test(value)),
  );
  if (match === undefined) onUnknown?.(path, schema);
  return match ?? plain;
}

/** Empty without a pattern, or with one JavaScript cannot read. */
function compilePattern(schema: unknown): RegExp[] {
  const source = (schema as { pattern?: unknown } | null)?.pattern;
  if (typeof source !== 'string') return [];
  // JSON Schema patterns are Unicode; the plain mode reads the older ones
  // that escape more than `u` allows.
  for (const flags of ['u', '']) {
    try {
      return [new RegExp(source, flags)];
    } catch {
      // Try the next mode.
    }
  }
  return [];
}

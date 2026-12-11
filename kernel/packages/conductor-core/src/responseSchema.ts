// #2639 — a human step's `responseSchema` is checked against every response
// before the await records it. One compiled validator per schema object; a
// schema that does not compile is refused at publish (`validate`) and, should
// one reach a run anyway, refuses every response (fail closed).

import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';

import type { JsonObject, JsonValue } from './types.js';

/** Most problems a refusal names; the rest are counted. */
const MAX_REPORTED_PROBLEMS = 5;

export type HumanResponseCheck = { readonly ok: true } | { readonly ok: false; readonly problems: readonly string[] };

const ajv = new Ajv2020({ allErrors: true, strict: false });
const compiled = new WeakMap<JsonObject, ValidateFunction | Error>();

function validatorFor(schema: JsonObject): ValidateFunction | Error {
  let entry = compiled.get(schema);
  if (entry === undefined) {
    try {
      entry = ajv.compile(schema);
    } catch (err) {
      entry = err instanceof Error ? err : new Error(String(err));
    }
    compiled.set(schema, entry);
  }
  return entry;
}

/** Why `schema` is not a usable JSON Schema, or undefined when it is. */
export function responseSchemaProblem(schema: JsonObject): string | undefined {
  const entry = validatorFor(schema);
  return entry instanceof Error ? entry.message : undefined;
}

/**
 * Check `response` against a human step's `responseSchema`. The problems name
 * where and what (JSON pointer + rule), never the submitted values.
 */
export function checkHumanResponse(schema: JsonObject, response: JsonValue): HumanResponseCheck {
  const entry = validatorFor(schema);
  if (entry instanceof Error) return { ok: false, problems: ['the step\'s responseSchema is not a valid JSON Schema'] };
  if (entry(response)) return { ok: true };
  const errors = entry.errors ?? [];
  const problems = errors
    .slice(0, MAX_REPORTED_PROBLEMS)
    .map((e) => `${e.instancePath === '' ? '(response)' : e.instancePath} ${e.message ?? 'is invalid'}`);
  if (errors.length > MAX_REPORTED_PROBLEMS) problems.push(`… ${errors.length - MAX_REPORTED_PROBLEMS} more`);
  return { ok: false, problems: problems.length > 0 ? problems : ['(response) does not match the responseSchema'] };
}

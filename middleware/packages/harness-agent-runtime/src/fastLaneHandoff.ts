import type { ChatTriageOutcome } from '@idaria/fast-path';
import type { ChatTurnInput } from '@idaria/channel-sdk';

/**
 * #2300 / ADR-0265 (supersedes ADR-0221) — what the agent gets from a call
 * the fast lane already ran before its miss.
 *
 * The call travels as `ChatTurnInput.fastLaneCall`. The agent runtime replays
 * it as the turn's first tool round — the call as a `tool_use`, its output as
 * the `tool_result` — through the ordinary dispatch path
 * (`AgentRuntime.dispatchTool` with the output preset): the Privacy Shield
 * interns it like any result of that tool, the replay ledger records it, and
 * the run trace lists it, so the answer verifier counts it as evidence. Raw
 * tool output never enters a system block.
 *
 * The note below is kernel-authored and data-free (tool name and miss reason
 * only): it follows the tool result in the user role so the agent knows the
 * call is not to be repeated.
 */

type ExecutedCall = NonNullable<Extract<ChatTriageOutcome, { kind: 'agent' }>['executed']>;
export type FastLaneCall = NonNullable<ChatTurnInput['fastLaneCall']>;

/** Output beyond this is shortened; the agent can still call the tool for more. */
export const FAST_LANE_HANDOFF_MAX_OUTPUT_CHARS = 12_000;

/**
 * #2704 — what replaces an over-long output that cannot be shortened by whole
 * records. Kernel-authored and data-free; it does not start with `Error:`
 * (that would mark the replayed round as a failed call).
 */
export const FAST_LANE_HANDOFF_OMITTED_OUTPUT =
  '[Kernel-Hinweis] Das Ergebnis war zu groß für die Übergabe und ließ sich nicht ganzen Datensätzen nach kürzen; es wurde ausgelassen.';

/**
 * #2704 — the same for an over-long error output (`Error: …`): the prefix
 * stays, so the replayed round is still flagged as a failed call.
 */
export const FAST_LANE_HANDOFF_OMITTED_ERROR =
  'Error: [Kernel-Hinweis] Die Fehlermeldung war zu lang für die Übergabe und wurde ausgelassen.';

interface Shortened {
  readonly output: string;
  /** Records were dropped or the output was omitted. */
  readonly truncated: boolean;
}

/**
 * #2704 — an over-long output, shortened so the Privacy Shield still sees the
 * tool's shape. A character cut left invalid JSON that the shield interned as
 * one free-text scalar, so the tool's declared `piiFields` matched nothing.
 *
 *  - JSON that fits once written compactly passes whole, compacted.
 *  - A JSON array of records (plain objects) keeps its leading records whole.
 *  - A JSON envelope — an object with exactly one array of records, beside it
 *    only what the shield's envelope also accepts (scalars, Odoo
 *    `[id, "label"]` pairs, empty arrays or objects) — keeps everything beside
 *    the records, keeps the leading records whole, sets `truncated: true` and,
 *    when it states a numeric `count`, the number kept. Both are keys the
 *    shield reads as envelope metadata, never as a column. `total` stays as
 *    the tool stated it.
 *  - Anything else — text that is not JSON, JSON of another shape (an array
 *    that is not all records would change shape when shortened), a head or a
 *    first record that alone exceeds the limit — is omitted (fail closed): the
 *    output is replaced by a data-free note, so no declared field can reach
 *    the model unmasked through a cut. The agent calls the tool itself, with
 *    narrower input, if it needs the data.
 */
function shortenedOutput(output: string, maxChars: number): Shortened {
  const omitted: Shortened = {
    output: output.startsWith('Error:') ? FAST_LANE_HANDOFF_OMITTED_ERROR : FAST_LANE_HANDOFF_OMITTED_OUTPUT,
    truncated: true,
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return omitted;
  }
  const compact = JSON.stringify(parsed);
  if (compact.length <= maxChars) return { output: compact, truncated: false };
  if (isRecordArray(parsed)) {
    const json = leadingRecordsJson((kept) => kept, parsed, maxChars);
    return json === undefined ? omitted : { output: json, truncated: true };
  }
  const envelope = envelopeOf(parsed);
  if (envelope === undefined) return omitted;
  const { head, itemsKey, items } = envelope;
  const hasCount = typeof head['count'] === 'number';
  const wrap = (kept: readonly unknown[]): Record<string, unknown> => ({
    ...head,
    ...(hasCount ? { count: kept.length } : {}),
    truncated: true,
    [itemsKey]: kept,
  });
  const json = leadingRecordsJson(wrap, items, maxChars);
  return json === undefined ? omitted : { output: json, truncated: true };
}

interface Envelope {
  readonly head: Readonly<Record<string, unknown>>;
  readonly itemsKey: string;
  readonly items: readonly unknown[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** A non-empty array of plain objects — what the shield takes as records. */
function isRecordArray(value: unknown): value is readonly Record<string, unknown>[] {
  return Array.isArray(value) && value.length > 0 && value.every(isPlainObject);
}

/** What the shield's envelope accepts beside the records (`isEnvelopeScalar`,
 *  `isEmptyContainer` in the privacy guard's `v4/datasetStore.ts`). */
function isHeadValue(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return true;
  if (Array.isArray(value)) {
    return value.length === 0 || (value.length === 2 && typeof value[0] === 'number' && typeof value[1] === 'string');
  }
  return Object.keys(value).length === 0;
}

/** An object with exactly one array of records and only head values beside it. */
function envelopeOf(value: unknown): Envelope | undefined {
  if (!isPlainObject(value)) return undefined;
  const entries = Object.entries(value);
  const recordKeys = entries.filter(([, v]) => isRecordArray(v));
  if (recordKeys.length !== 1) return undefined;
  const [itemsKey, items] = recordKeys[0] as [string, Record<string, unknown>[]];
  const headEntries = entries.filter(([k]) => k !== itemsKey);
  if (!headEntries.every(([, v]) => isHeadValue(v))) return undefined;
  return { head: Object.fromEntries(headEntries), itemsKey, items };
}

/**
 * The longest leading run of `items`, wrapped by `wrap`, as JSON of at most
 * `maxChars`; `undefined` when not even one record fits. The budget reserves
 * the digits of the largest possible `count` (an envelope's), so the final
 * count never pushes the answer past the limit.
 */
function leadingRecordsJson(
  wrap: (kept: readonly unknown[]) => unknown,
  items: readonly unknown[],
  maxChars: number,
): string | undefined {
  const countDigits = String(items.length).length - 1;
  let size = JSON.stringify(wrap([])).length + countDigits;
  let keep = 0;
  for (const item of items) {
    const itemSize = JSON.stringify(item).length + (keep > 0 ? 1 : 0);
    if (size + itemSize > maxChars) break;
    size += itemSize;
    keep += 1;
  }
  if (keep === 0) return undefined;
  const json = JSON.stringify(wrap(items.slice(0, keep)));
  return json.length <= maxChars ? json : undefined;
}

/** Was the hand-off output omitted (over-long and not shortenable)? */
export function isFastLaneOutputOmitted(call: FastLaneCall): boolean {
  return call.output === FAST_LANE_HANDOFF_OMITTED_OUTPUT || call.output === FAST_LANE_HANDOFF_OMITTED_ERROR;
}

/** The carrier for the agent turn, from the fast lane's executed call. */
export function fastLaneCallOf(executed: ExecutedCall & { rows?: number }, reason: string): FastLaneCall {
  const shortened =
    executed.output.length > FAST_LANE_HANDOFF_MAX_OUTPUT_CHARS
      ? shortenedOutput(executed.output, FAST_LANE_HANDOFF_MAX_OUTPUT_CHARS)
      : { output: executed.output, truncated: false };
  return {
    tool: executed.tool,
    input: executed.input,
    output: shortened.output,
    reason,
    ...(executed.rows !== undefined ? { rows: executed.rows } : {}),
    ...(shortened.truncated ? { truncated: true } : {}),
  };
}

/** The data-free note that follows the replayed tool result. */
export function fastLaneToolResultNote(call: FastLaneCall): string {
  const head = `[Kernel-Hinweis] Das Werkzeug-Ergebnis oben stammt aus der Schnellspur: \`${call.tool}\` lief vor diesem Turn bereits (Grund, warum daraus keine fertige Antwort wurde: ${call.reason}).`;
  if (call.rows === 0) {
    return `${head} Es lieferte keine Datensätze. Rufe es nicht mit derselben Eingabe erneut auf; sag das dem Nutzer oder frage mit anderer Eingabe nach.`;
  }
  if (call.reason === 'tool-error') {
    return `${head} Das Werkzeug meldete einen Fehler. Ein erneuter Aufruf mit angepasster Eingabe ist erlaubt, wenn der Fehler das nahelegt.`;
  }
  if (isFastLaneOutputOmitted(call)) {
    return `${head} Sein Ergebnis war zu groß und liegt dir nicht vor. Brauchst du die Daten, rufe das Werkzeug mit eingeschränkter Eingabe auf (weniger Datensätze oder Felder); dieselbe Eingabe liefert wieder zu viel.`;
  }
  return (
    `${head} Rufe dasselbe Werkzeug nicht mit derselben Eingabe erneut auf; arbeite mit diesem Ergebnis` +
    (call.truncated === true ? ' (gekürzt — für den Rest rufe das Werkzeug mit eingeschränkter Eingabe auf)' : '') +
    '.'
  );
}

/**
 * For an agent that cannot take a replayed tool round (the subscription CLI
 * path): a data-free hint. The output stays out of the system text; the agent
 * calls the tool itself if it needs the data.
 */
export function fastLaneCliHint(call: FastLaneCall): string {
  if (call.rows === 0) {
    return `Vor diesem Turn lief \`${call.tool}\` bereits (Schnellspur) und lieferte keine Datensätze. Rufe es nicht mit derselben Eingabe erneut auf.`;
  }
  return `Vor diesem Turn lief \`${call.tool}\` bereits (Schnellspur, Grund: ${call.reason}); das Ergebnis liegt dir hier nicht vor. Brauchst du die Daten, rufe das Werkzeug selbst auf.`;
}

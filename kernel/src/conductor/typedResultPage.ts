// ADR 0417 — paging of `GET /conductors/:slug/runs/:runId/items`.
//
// A run can hold several typed results (one per action execution, `seq` order),
// each with up to 2000 positions and 2000 messages. A page walks one stable
// sequence: steps by `seq`, within a step its positions first, then its messages.
// `limit` counts positions and messages together; a step without entries still
// takes one slot, so a page never needs more than `limit + 1` result rows. The
// cursor names where the next page starts (`seq` + index into that step's
// positions-then-messages) and the filters it was made for; it is opaque to
// clients, and a cursor used with other filters is refused.

import type { WorkflowActionResult } from '@idaria/plugin-api';

import type { RunStepTypedResult } from './runStore.js';

export const DEFAULT_ITEMS_PAGE = 200;
export const MAX_ITEMS_PAGE = 500;
/** A cursor's `seq` and index never exceed these (a run has at most 1000 steps,
 *  a step at most 2000 positions and 2000 messages); a larger value is forged. */
const MAX_CURSOR_SEQ = 100_000;
const MAX_CURSOR_INDEX = 4_000;

export interface ItemsPage {
  seq: number;
  index: number;
  limit: number;
  /** `filterKey` of the request, written into the next cursor. */
  filter: string;
}

/** The filters a page was asked with; a cursor is only valid for the same ones. */
export interface ItemsFilter {
  stepId?: string;
  status?: string;
}

interface CursorBody {
  s: number;
  i: number;
  /** `stepId` and `status` the cursor was made for. */
  f: string;
}

function filterKey(filter: ItemsFilter): string {
  return JSON.stringify([filter.stepId ?? null, filter.status ?? null]);
}

function encodeCursor(body: CursorBody): string {
  return Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): CursorBody | null {
  try {
    const body = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Partial<CursorBody>;
    const inRange = (n: unknown, max: number): boolean => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= max;
    return inRange(body.s, MAX_CURSOR_SEQ) && inRange(body.i, MAX_CURSOR_INDEX) && typeof body.f === 'string'
      ? { s: body.s!, i: body.i!, f: body.f }
      : null;
  } catch {
    return null;
  }
}

/** The requested page, or `null` for a malformed limit or a cursor that is
 *  malformed or was made for other filters. */
export function itemsPage(cursorRaw: unknown, limitRaw: unknown, filter: ItemsFilter = {}): ItemsPage | null {
  const limit = limitRaw === undefined ? DEFAULT_ITEMS_PAGE : Number(limitRaw);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ITEMS_PAGE) return null;
  const key = filterKey(filter);
  if (cursorRaw === undefined || cursorRaw === '') return { seq: 0, index: 0, limit, filter: key };
  if (typeof cursorRaw !== 'string') return null;
  const body = decodeCursor(cursorRaw);
  return body && body.f === key ? { seq: body.s, index: body.i, limit, filter: key } : null;
}

export interface TypedResultPageStep {
  stepId: string;
  seq: number;
  kind: string;
  mode?: WorkflowActionResult['mode'];
  summary: WorkflowActionResult['summary'];
  items: WorkflowActionResult['items'];
  /** Positions of the step after the `status` filter, across all pages. */
  itemTotal: number;
  messages: NonNullable<WorkflowActionResult['messages']>;
  messageTotal: number;
  personalDataUntil: Date | null;
  personalDataRemovedAt: Date | null;
}

export interface TypedResultPage {
  limit: number;
  steps: TypedResultPageStep[];
  /** Pass as `cursor` for the next page; `null` when this page is the last. */
  nextCursor: string | null;
}

/** One page over `results` (already in `seq` order); `statuses` filters positions
 *  (any of them), messages are never filtered. */
export function pageTypedResults(
  results: readonly RunStepTypedResult[],
  page: ItemsPage,
  statuses?: readonly string[],
): TypedResultPage {
  const steps: TypedResultPageStep[] = [];
  let budget = page.limit;
  for (const r of results) {
    if (r.seq < page.seq) continue;
    const items = statuses ? r.data.items.filter((item) => statuses.includes(item.status)) : r.data.items;
    const messages = r.data.messages ?? [];
    const total = items.length + messages.length;
    const start = r.seq === page.seq ? page.index : 0;
    // The page is full and another step follows (even one without entries: its
    // summary still belongs on a page): it starts the next page.
    if (budget === 0) return { limit: page.limit, steps, nextCursor: encodeCursor({ s: r.seq, i: start, f: page.filter }) };
    const end = Math.min(total, start + budget);
    steps.push({
      stepId: r.stepId,
      seq: r.seq,
      kind: r.kind,
      ...(r.data.mode ? { mode: r.data.mode } : {}),
      summary: r.data.summary,
      items: items.slice(Math.min(start, items.length), Math.min(end, items.length)),
      itemTotal: items.length,
      messages: messages.slice(Math.max(0, start - items.length), Math.max(0, end - items.length)),
      messageTotal: messages.length,
      personalDataUntil: r.personalDataUntil,
      personalDataRemovedAt: r.personalDataRemovedAt,
    });
    // A step without entries left still takes a slot (its summary is shown).
    budget -= Math.max(1, end - start);
    if (end < total) return { limit: page.limit, steps, nextCursor: encodeCursor({ s: r.seq, i: end, f: page.filter }) };
  }
  return { limit: page.limit, steps, nextCursor: null };
}

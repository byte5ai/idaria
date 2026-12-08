// ADR 0186 / ADR 0417 — a user purge reaches the entries of typed workflow action
// results. A position belongs to a person through `person.email`, a message through
// `to` or the positions it covers. The purge strips their person fields at once, the
// same way the retention does for everyone, and leaves every other entry alone.
//
// The write is conditional (`storePersonRemoved`): a row the retention sweep or
// another purge changed since it was read is read again, so a purge never writes an
// older copy back over a row that was stripped meanwhile.

import type { ConductorRunStore } from './runStore.js';
import { removePersonFromResult, WORKFLOW_ACTION_RESULT_KIND } from './typedActionResult.js';

export type TypedResultPurgeStore = Pick<
  ConductorRunStore,
  'countPersonEntries' | 'resultsWithPerson' | 'storePersonRemoved'
>;

/** Entries of one person in typed workflow results. */
export interface WorkflowResultCounts {
  positions: number;
  messages: number;
  /** Purge only: rows that still changed under every pass and were not
   *  written. Their entries stay until the next purge or the retention. */
  skippedRows?: number;
}

/** The purge surface the memory-purge route uses. */
export interface WorkflowResultPurge {
  /** What a purge of these addresses would strip (messages by `to`). */
  count(emails: readonly string[]): Promise<WorkflowResultCounts>;
  /** Strip them; returns what changed. */
  purge(emails: readonly string[]): Promise<WorkflowResultCounts>;
}

/** Passes over the rows; a pass repeats only for rows that changed under it. */
const MAX_PASSES = 3;

function normalized(emails: readonly string[]): string[] {
  return [...new Set(emails.map((e) => e.trim().toLowerCase()).filter((e) => e.includes('@')))];
}

export function createWorkflowResultPurge(store: TypedResultPurgeStore): WorkflowResultPurge {
  return {
    count: (emails) => store.countPersonEntries(normalized(emails)),
    async purge(emails) {
      const addresses = normalized(emails);
      const set = new Set(addresses);
      const removed: WorkflowResultCounts = { positions: 0, messages: 0 };
      let lost = 0;
      for (let pass = 0; pass < MAX_PASSES; pass += 1) {
        lost = 0;
        for (const row of await store.resultsWithPerson(addresses)) {
          if (row.result.kind !== WORKFLOW_ACTION_RESULT_KIND) continue;
          const next = removePersonFromResult(row.result.data, set);
          if (next.positions === 0 && next.messages === 0) continue;
          if (await store.storePersonRemoved(row.id, row.result, { kind: row.result.kind, data: next.data })) {
            removed.positions += next.positions;
            removed.messages += next.messages;
          } else {
            lost += 1;
          }
        }
        if (lost === 0) break;
      }
      return lost > 0 ? { ...removed, skippedRows: lost } : removed;
    },
  };
}

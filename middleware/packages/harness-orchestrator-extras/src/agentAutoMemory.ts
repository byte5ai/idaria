/**
 * #2610 / ADR-0428 — the per-agent automatic memory switch, read by the
 * extras' own background writers (the scratch promotion reaper).
 *
 * The kernel's reader is `ConfigStore.readAutoMemory` in
 * `@idaria/orchestrator`; this package does not depend on it, so it reads the
 * same column of the same live agent row (a tombstone has `deleted_at` set,
 * see `liveAgentRow` in `registry/tombstones.ts`). Read live before every
 * write, no cache. Fail closed: only an explicit `true` allows the write; no
 * live row, a non-boolean value and a failing query all count as off.
 */

import type { Pool } from 'pg';

/** Whether one agent's automatic memory may write now. Never rejects. */
export type AgentMemoryAllowed = (agentSlug: string) => Promise<boolean>;

/** The gate over `agents.auto_memory` on `pool`. */
export function agentAutoMemoryGate(
  pool: Pick<Pool, 'query'>,
  log: (msg: string) => void = (msg) => {
    console.warn(msg);
  },
): AgentMemoryAllowed {
  return async (agentSlug) => {
    if (agentSlug.length === 0) return false;
    try {
      const { rows } = await pool.query<{ auto_memory: unknown }>(
        `SELECT a.auto_memory FROM agents a
          WHERE (to_jsonb(a) ->> 'deleted_at') IS NULL AND a.slug = $1`,
        [agentSlug],
      );
      const value = rows[0]?.auto_memory;
      if (value === true) return true;
      if (typeof value !== 'boolean') {
        log(`[auto-memory] switch of agent ${agentSlug} not readable: automatic memory skipped (fail closed)`);
      }
      return false;
    } catch (err) {
      log(
        `[auto-memory] reading the switch of agent ${agentSlug} failed: automatic memory skipped (fail closed): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return false;
    }
  };
}

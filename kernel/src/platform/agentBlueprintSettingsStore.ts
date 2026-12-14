// #2066 — per-agent settings of the agent's blueprint (migration 0106,
// spec 2043 §7). The values are validated against the blueprint's declared
// fields BEFORE they reach this store (`validateBlueprintAgentSettings`); the
// store only reads and merges the JSON object on the agent row.

import type { Pool } from 'pg';

import { liveAgentRow, type BlueprintAgentSettingValue } from '@idaria/orchestrator';

import type { Transaction } from './transaction.js';

export interface AgentBlueprintSettingsStore {
  /** The stored object; `{}` when nothing is set or the agent is unknown. */
  get(agentId: string, tx?: Transaction): Promise<Readonly<Record<string, unknown>>>;
  /**
   * Merge `changes` into the stored object: a value sets the key, `null`
   * removes it. Returns the stored object afterwards; `undefined` when the
   * agent does not exist. `tx` = the step it belongs to (ADR 0481).
   */
  merge(
    agentId: string,
    changes: Readonly<Record<string, BlueprintAgentSettingValue | null>>,
    tx?: Transaction,
  ): Promise<Readonly<Record<string, unknown>> | undefined>;
}

const asObject = (raw: unknown): Readonly<Record<string, unknown>> =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};

export function createAgentBlueprintSettingsStore(pool: Pick<Pool, 'query'>): AgentBlueprintSettingsStore {
  return {
    async get(agentId, tx) {
      const { rows } = await (tx?.db ?? pool).query<{ blueprint_settings: unknown }>(
        // A deleted agent (tombstone) has no settings any more.
        `SELECT blueprint_settings FROM agents a WHERE a.id = $1 AND ${liveAgentRow('a')}`,
        [agentId],
      );
      return asObject(rows[0]?.blueprint_settings);
    },
    async merge(agentId, changes, tx) {
      const set = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== null));
      const removed = Object.entries(changes)
        .filter(([, v]) => v === null)
        .map(([k]) => k);
      // One statement: merge the new values, then drop the cleared keys.
      const { rows } = await (tx?.db ?? pool).query<{ blueprint_settings: unknown }>(
        `UPDATE agents a
            SET blueprint_settings = (a.blueprint_settings || $2::jsonb) - $3::text[]
          WHERE a.id = $1 AND ${liveAgentRow('a')}
        RETURNING a.blueprint_settings`,
        [agentId, JSON.stringify(set), removed],
      );
      return rows[0] ? asObject(rows[0].blueprint_settings) : undefined;
    },
  };
}

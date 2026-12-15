/**
 * Spec 2042 §5.11 / ADR-0019 (#2079) — the kernel's discretion stores
 * (migration 0098): integration declarations, persisted label sets and the
 * flow audit. Implements the agent runtime's `DiscretionPort`.
 *
 * Declarations are read on every tool call, so they are served from a
 * snapshot refreshed every few seconds and after every administrator write. A
 * failing periodic refresh keeps the last snapshot; a failing refresh after a
 * write makes the written integration count as not loaded (fail closed) until
 * a read succeeds. A read that began before a committed change never publishes
 * over it. The audit is fire-and-forget and never receives content: label ids
 * and violation codes only.
 */

import type { Pool } from 'pg';

import type { Transaction } from '../platform/transaction.js';

import {
  EVERYONE,
  MAX_PERSISTED_LABELS,
  parseLabelSet,
  readersOf,
  serializeLabelSet,
  unionLabels,
  UNKNOWN_READERS,
  type DiscretionAuditEntry,
  type DiscretionPort,
  type IntegrationDeclaration,
  type LabelSet,
  type LabelSubjectKind,
  type Readers,
} from '@idaria/orchestrator';

import type { ToolSideEffect } from '../api/admin-v1.js';
import { declaredToolEffect, type DeclaredToolEffect } from '../plugins/toolSideEffects.js';

const SNAPSHOT_TTL_MS = 10_000;
const MAX_IDS_PER_LOOKUP = 500;
/** Reads a post-commit refresh makes while later changes keep overtaking it. */
const MAX_REFRESH_READS = 3;

/** `superseded`: the read succeeded, but a change committed after it began. */
type RefreshOutcome = 'published' | 'failed' | 'superseded';

/**
 * What every integration counts as while the declarations were never read
 * (no database yet, or the first read failed): restricted, readable by
 * nobody known and accepting nothing. Fails closed: an administrator's
 * `restricted` must not read as `internal` in a boot window.
 */
const NOT_LOADED: IntegrationDeclaration = {
  sensitivity: 'restricted',
  readership: { readers: UNKNOWN_READERS, acceptsSystems: [], acceptsClassifications: [] },
};

interface ReadershipDbRow {
  integration: string;
  sensitivity: string;
  readers: unknown;
  accepts_systems: string[];
  accepts_classifications: string[];
  updated_by: string;
  updated_at: Date;
}

export interface IntegrationReadershipRow {
  readonly integration: string;
  readonly declaration: IntegrationDeclaration;
  readonly updatedBy: string;
  readonly updatedAt: Date;
}

export interface IntegrationReadershipInput {
  readonly sensitivity: 'internal' | 'restricted';
  readonly readers: Readers;
  readonly acceptsSystems: readonly string[];
  readonly acceptsClassifications: readonly string[];
}

/** `everyone` or a set; anything else (also `unknown`) reads as nobody. */
export function parseReadershipReaders(value: unknown): Readers {
  if (value && typeof value === 'object') {
    const v = value as { kind?: unknown; ids?: unknown };
    if (v.kind === 'everyone') return EVERYONE;
    if (v.kind === 'set' && Array.isArray(v.ids) && v.ids.every((id) => typeof id === 'string')) {
      return readersOf(v.ids as string[]);
    }
  }
  return readersOf([]);
}

function mapReadership(row: ReadershipDbRow): IntegrationReadershipRow {
  return {
    integration: row.integration,
    declaration: {
      sensitivity: row.sensitivity === 'restricted' ? 'restricted' : 'internal',
      readership: {
        readers: parseReadershipReaders(row.readers),
        acceptsSystems: row.accepts_systems,
        acceptsClassifications: row.accepts_classifications,
      },
    },
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  };
}

export class DiscretionStore implements DiscretionPort {
  private snapshot = new Map<string, IntegrationDeclaration>();
  private snapshotAt = 0;
  private loaded = false;
  private refreshing: Promise<unknown> | undefined;
  /** Counts the committed changes that began their post-commit refresh. */
  private changeGeneration = 0;
  /** The change generation the published snapshot's read began at. */
  private publishedGeneration = 0;

  constructor(
    private readonly poolRef: Pool | (() => Pool | undefined),
    private readonly log: (message: string) => void = () => undefined,
    /** What a plugin's tools declared in its manifest (`Plugin.tool_side_effects`). */
    private readonly declaredEffects?: (system: string) => Readonly<Record<string, ToolSideEffect>> | undefined,
  ) {}

  toolEffectOf(system: string, toolName: string): DeclaredToolEffect {
    return declaredToolEffect({ tool_side_effects: this.declaredEffects?.(system) }, toolName);
  }

  pluginEffectOf(system: string): 'write' | 'unknown' {
    const declared = this.declaredEffects?.(system);
    return declared && Object.values(declared).includes('write') ? 'write' : 'unknown';
  }

  /**
   * ADR-0431 — does this plugin's manifest declare a tool with
   * `side_effects: write`? Per plugin, from the manifest only. A plugin that
   * declares nothing, or is not in the catalog, does not count: the member
   * keeps every label its lead carried (the stricter rule).
   */
  pluginMayWrite(system: string): boolean {
    const declared = this.declaredEffects?.(system);
    return declared !== undefined && Object.values(declared).includes('write');
  }

  private get pool(): Pool | undefined {
    return typeof this.poolRef === 'function' ? this.poolRef() : this.poolRef;
  }

  /**
   * Reads the table and publishes it as the snapshot, unless a committed
   * change began its refresh while the read was pending: such a read may
   * predate the change, so publishing it would put back the declaration the
   * change replaced, or lift the not-loaded marker of a change that could not
   * be re-read.
   */
  private async refresh(): Promise<RefreshOutcome> {
    const pool = this.pool;
    if (!pool) return 'failed';
    const generation = this.changeGeneration;
    try {
      const rows = await this.listReaderships();
      if (generation !== this.changeGeneration) return 'superseded';
      this.snapshot = new Map(rows.map((r) => [r.integration, r.declaration]));
      this.snapshotAt = Date.now();
      this.loaded = true;
      this.publishedGeneration = generation;
      return 'published';
    } catch (err) {
      this.log(`[discretion] declaration refresh failed, keeping the last snapshot: ${String(err)}`);
      return 'failed';
    }
  }

  async declarationOf(integration: string): Promise<IntegrationDeclaration | undefined> {
    if (Date.now() - this.snapshotAt > SNAPSHOT_TTL_MS) {
      this.refreshing ??= this.refresh().finally(() => {
        this.refreshing = undefined;
      });
      // The first read waits; later ones answer from the snapshot meanwhile.
      if (this.snapshotAt === 0) await this.refreshing;
    }
    if (!this.loaded) return NOT_LOADED;
    return this.snapshot.get(integration);
  }

  async labelsOf(kind: LabelSubjectKind, ids: readonly string[]): Promise<ReadonlyMap<string, LabelSet>> {
    const pool = this.pool;
    const out = new Map<string, LabelSet>();
    if (!pool || ids.length === 0) return out;
    // In chunks: every id is looked up, none is silently dropped.
    for (let start = 0; start < ids.length; start += MAX_IDS_PER_LOOKUP) {
      const { rows } = await pool.query<{ subject_id: string; labels: unknown }>(
        'SELECT subject_id, labels FROM discretion_labels WHERE subject_kind = $1 AND subject_id = ANY($2::text[])',
        [kind, ids.slice(start, start + MAX_IDS_PER_LOOKUP)],
      );
      for (const row of rows) out.set(row.subject_id, parseLabelSet(row.labels));
    }
    return out;
  }

  async persistLabels(kind: LabelSubjectKind, id: string, agentSlug: string, labels: LabelSet): Promise<void> {
    const pool = this.pool;
    if (!pool) return;
    await pool.query(
      `INSERT INTO discretion_labels (subject_kind, subject_id, agent_slug, labels)
       VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (subject_kind, subject_id) DO UPDATE
         SET labels = EXCLUDED.labels, agent_slug = EXCLUDED.agent_slug, updated_at = now()`,
      [kind, id, agentSlug, JSON.stringify(serializeLabelSet(labels))],
    );
  }

  /**
   * #2198 — the union of what the subject keeps and `labels`, in one
   * transaction holding the row lock: a concurrent writer waits and then adds
   * to the set this one stored. Transaction-scoped only (Neon's pooler).
   */
  async mergeLabels(kind: LabelSubjectKind, id: string, agentSlug: string, labels: LabelSet): Promise<void> {
    const pool = this.pool;
    if (!pool) return;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // The row exists before it is locked, so two first writers serialise too.
      await client.query(
        `INSERT INTO discretion_labels (subject_kind, subject_id, agent_slug, labels)
         VALUES ($1, $2, $3, '[]'::jsonb)
         ON CONFLICT (subject_kind, subject_id) DO NOTHING`,
        [kind, id, agentSlug],
      );
      const { rows } = await client.query<{ labels: unknown }>(
        'SELECT labels FROM discretion_labels WHERE subject_kind = $1 AND subject_id = $2 FOR UPDATE',
        [kind, id],
      );
      const merged = unionLabels(parseLabelSet(rows[0]?.labels ?? []), labels);
      if (merged.labels.length > MAX_PERSISTED_LABELS) {
        // Reads back as unreadable from now on: fail closed, but say so.
        this.log(
          `[discretion] ${kind} ${id} keeps ${String(merged.labels.length)} labels (> ${String(MAX_PERSISTED_LABELS)}): readable by nobody from now on`,
        );
      }
      await client.query(
        `UPDATE discretion_labels SET labels = $3::jsonb, agent_slug = $4, updated_at = now()
          WHERE subject_kind = $1 AND subject_id = $2`,
        [kind, id, JSON.stringify(serializeLabelSet(merged)), agentSlug],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async dropLabels(kind: LabelSubjectKind, id: string): Promise<void> {
    const pool = this.pool;
    if (!pool) return;
    await pool.query('DELETE FROM discretion_labels WHERE subject_kind = $1 AND subject_id = $2', [kind, id]);
  }

  audit(entry: DiscretionAuditEntry): void {
    const pool = this.pool;
    if (!pool) return;
    pool
      .query(
        // ADR 0438 — a run's decision names the run and the step (conductor migration 0021).
        entry.runId !== undefined
          ? `INSERT INTO discretion_flow_audit (turn_id, agent_slug, egress, target, allowed, labels, violations, run_id, step_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`
          : `INSERT INTO discretion_flow_audit (turn_id, agent_slug, egress, target, allowed, labels, violations)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          entry.turnId ?? null,
          entry.agentSlug ?? null,
          entry.egress,
          entry.target ?? null,
          entry.allowed,
          entry.labels,
          entry.violations,
          ...(entry.runId !== undefined ? [entry.runId, entry.stepId ?? null] : []),
        ],
      )
      .catch((err: unknown) => this.log(`[discretion] audit insert failed: ${String(err)}`));
  }

  // ── administrator API ──────────────────────────────────────────────────────

  /**
   * The integration's row, for the `before` of a change. Inside a step the
   * integration's key is locked first, until the step ends: a concurrent
   * change of the same integration waits here and then reads what this step
   * committed. A lock on the key rather than the row, because a first
   * declaration has no row yet; transaction-scoped (safe behind a
   * transaction pooler).
   */
  async readershipForChange(integration: string, tx?: Transaction): Promise<IntegrationReadershipRow | undefined> {
    const pool = this.pool;
    if (!pool) return undefined;
    if (tx) {
      await tx.db.query("SELECT pg_advisory_xact_lock(hashtextextended('integration-readership:' || $1, 0))", [
        integration,
      ]);
    }
    const { rows } = await (tx?.db ?? pool).query<ReadershipDbRow>(
      'SELECT * FROM integration_readerships WHERE integration = $1',
      [integration],
    );
    return rows[0] ? mapReadership(rows[0]) : undefined;
  }

  async listReaderships(tx?: Transaction): Promise<IntegrationReadershipRow[]> {
    const pool = this.pool;
    if (!pool) return [];
    const { rows } = await (tx?.db ?? pool).query<ReadershipDbRow>(
      'SELECT * FROM integration_readerships ORDER BY integration',
    );
    return rows.map(mapReadership);
  }

  async upsertReadership(
    integration: string,
    input: IntegrationReadershipInput,
    actor: string,
    tx?: Transaction,
  ): Promise<IntegrationReadershipRow> {
    const pool = this.pool;
    if (!pool) throw new Error('discretion store: no database');
    const { rows } = await (tx?.db ?? pool).query<ReadershipDbRow>(
      `INSERT INTO integration_readerships
         (integration, sensitivity, readers, accepts_systems, accepts_classifications, updated_by)
       VALUES ($1, $2, $3::jsonb, $4, $5, $6)
       ON CONFLICT (integration) DO UPDATE SET
         sensitivity = EXCLUDED.sensitivity,
         readers = EXCLUDED.readers,
         accepts_systems = EXCLUDED.accepts_systems,
         accepts_classifications = EXCLUDED.accepts_classifications,
         updated_by = EXCLUDED.updated_by,
         updated_at = now()
       RETURNING *`,
      [
        integration,
        input.sensitivity,
        JSON.stringify(input.readers),
        input.acceptsSystems,
        input.acceptsClassifications,
        actor,
      ],
    );
    if (!tx) await this.refreshReaderships(integration);
    return mapReadership(rows[0] as ReadershipDbRow);
  }

  async deleteReadership(integration: string, tx?: Transaction): Promise<boolean> {
    const pool = this.pool;
    if (!pool) return false;
    const { rowCount } = await (tx?.db ?? pool).query('DELETE FROM integration_readerships WHERE integration = $1', [
      integration,
    ]);
    if (!tx) await this.refreshReaderships(integration);
    return (rowCount ?? 0) > 0;
  }

  /**
   * ADR 0482 — the snapshot reads the table, so a readership written inside
   * a step (`tx` handed to upsert/delete) is not refreshed there: the caller
   * awaits this once the step has committed, before it answers, so no turn
   * after the answer reads the old readership. Without `tx` the write
   * refreshes itself.
   *
   * Returns whether the snapshot holds the committed change. When no read
   * that began after the change succeeded, the change of `integration` is
   * not in the snapshot: that integration then counts as not loaded
   * (restricted, readable by nobody, accepting nothing) instead of by its
   * old declaration, and the next `declarationOf` waits for a fresh read.
   *
   * The call starts a new change generation, which keeps every read still
   * pending from publishing. A later change does the same to this call's
   * read, so it reads again, a bounded number of times.
   */
  async refreshReaderships(integration?: string): Promise<boolean> {
    const change = ++this.changeGeneration;
    for (let read = 0; read < MAX_REFRESH_READS; read += 1) {
      const outcome = await this.refresh();
      if (outcome === 'published') return true;
      if (outcome === 'failed') break;
    }
    // A later change's read began after this change committed, so its
    // snapshot holds this change as well.
    if (this.publishedGeneration >= change) return true;
    if (integration !== undefined) {
      this.snapshot.set(integration, NOT_LOADED);
      this.snapshotAt = 0;
      this.log(`[discretion] ${integration} counts as not loaded until its declaration can be read again`);
    }
    return false;
  }
}

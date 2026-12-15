/**
 * #2320 — admin view of the per-scope agent sandboxes (#576, ADR-0055) and
 * manual control of the idle reaper. Mounted at `/api/v1/admin/sandboxes`
 * behind `requireAuth`.
 *
 *   GET  /            → registered sandboxes (`sandbox_registry`, migration 0044)
 *   POST /reap        → `{ idleMinutes, dryRun? }`: list or tear down every
 *                       non-persistent sandbox idle longer than that
 *                       (`reapOrphanedSandboxes`); persistent ones are never reaped
 *   POST /teardown    → `{ scopeKey }`: tear down one sandbox, persistent or not
 *
 * The agent runtime plugin records its Docker containers in the registry only
 * when the graph pool exists; without it this router answers 503
 * `sandbox_admin.unavailable`. No reaper runs on a schedule — the sweep is
 * an administrator action, written to the admin audit trail (`sandbox.reap`,
 * `sandbox.teardown`, ADR-0100) with scope keys only, never file content.
 *
 * Teardown is `docker rm -f <sandboxRef>` through the same spawn primitive
 * the backend uses (`removeSandboxContainer`, shared with the clean-up of a
 * plugin's own sandbox, #2522). A ref that is not a Docker container name is refused
 * before it reaches the CLI. A container Docker no longer knows counts as
 * removed; any other failure keeps the registry row so the next sweep
 * retries it (the reaper's own rule). A single teardown takes its row out
 * with the audit row first and puts it back when the removal fails.
 */

import { Router, type Request, type Response } from 'express';

import {
  execDockerViaSpawn,
  reapOrphanedSandboxes,
  removeSandboxContainer,
  type DockerExec,
  type SandboxRegistry,
  type SandboxRegistryEntry,
} from '@idaria/sandbox';

import {
  recordAdminAudit,
  recordAdminAuditInStep,
  type AdminAuditLog,
  type AuditEntryInput,
} from '../auth/adminAuditLog.js';
import { CommitOutcomeUnknownError, type RunInTransaction, type Transaction } from '../platform/transaction.js';
import { runStep } from '../platform/optionalTransaction.js';

export interface AdminSandboxesRouteDeps {
  /** Absent without a graph pool — every route then answers 503. */
  readonly registry?: SandboxRegistry;
  readonly execDocker?: DockerExec;
  readonly adminAudit?: Pick<AdminAuditLog, 'record'>;
  /** ADR 0482 — a teardown's registry delete and its audit row commit
   *  together, before the container is removed. Absent: written one after
   *  the other, the audit row best effort. */
  readonly transaction?: RunInTransaction;
  readonly now?: () => Date;
}

const MINUTE_MS = 60_000;
const MIN_IDLE_MINUTES = 5;
const MAX_IDLE_MINUTES = 30 * 24 * 60;
/** Suggested in the UI; the administrator chooses per sweep. */
export const DEFAULT_IDLE_MINUTES = 24 * 60;

export interface SandboxDto {
  readonly scope_key: string;
  readonly backend: string;
  readonly sandbox_ref: string;
  readonly persistent: boolean;
  readonly egress: boolean;
  readonly created_at: string;
  readonly last_used_at: string;
}

function toDto(entry: SandboxRegistryEntry): SandboxDto {
  return {
    scope_key: entry.scopeKey,
    backend: entry.backend,
    sandbox_ref: entry.sandboxRef,
    persistent: entry.profile.persistent === true,
    egress: entry.profile.egress === true,
    created_at: entry.createdAt.toISOString(),
    last_used_at: entry.lastUsedAt.toISOString(),
  };
}

/** The reaper's own selection rule, for the dry run. */
export function idleSandboxes(
  entries: readonly SandboxRegistryEntry[],
  now: Date,
  idleThresholdMs: number,
): SandboxRegistryEntry[] {
  const cutoff = now.getTime() - idleThresholdMs;
  return entries.filter((e) => !e.profile.persistent && e.lastUsedAt.getTime() < cutoff);
}

function parseIdleMinutes(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value)) return undefined;
  if (value < MIN_IDLE_MINUTES || value > MAX_IDLE_MINUTES) return undefined;
  return value;
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

export function createAdminSandboxesRouter(deps: AdminSandboxesRouteDeps): Router {
  const router = Router();
  const now = deps.now ?? (() => new Date());
  const execDocker = deps.execDocker ?? execDockerViaSpawn;

  const teardown = (sandboxRef: string): Promise<void> => removeSandboxContainer(sandboxRef, execDocker);

  /**
   * The container outlived its teardown: put its row back, with a row saying
   * so, so the admin view and the next sweep still find it. When that step
   * fails the row alone is written; a container without a row is registered
   * again by the scope's next provision, which finds it by its name.
   */
  async function reRegister(
    registry: SandboxRegistry,
    entry: SandboxRegistryEntry,
    recordFailure: (tx: Transaction | undefined) => Promise<void>,
  ): Promise<void> {
    const row = {
      scopeKey: entry.scopeKey,
      backend: entry.backend,
      sandboxRef: entry.sandboxRef,
      profile: entry.profile,
      ...(entry.roLayerHash !== undefined ? { roLayerHash: entry.roLayerHash } : {}),
      now: entry.lastUsedAt,
      createdAt: entry.createdAt,
    };
    try {
      await runStep(deps.transaction, async (tx) => {
        await registry.upsert(row, tx);
        await recordFailure(tx);
      });
    } catch (err) {
      console.error('[admin-sandboxes] could not record the failed teardown:', err);
      await registry.upsert(row).catch((upsertErr: unknown) => {
        console.error(`[admin-sandboxes] sandbox ${entry.sandboxRef} is running without a registry row:`, upsertErr);
      });
    }
  }

  function requireRegistry(res: Response): SandboxRegistry | null {
    if (deps.registry) return deps.registry;
    res.status(503).json({
      code: 'sandbox_admin.unavailable',
      message: 'the sandbox registry needs the Postgres database',
    });
    return null;
  }

  router.get('/', async (_req: Request, res: Response): Promise<void> => {
    const registry = requireRegistry(res);
    if (!registry) return;
    try {
      const entries = await registry.listAll();
      const sorted = [...entries].sort((a, b) => b.lastUsedAt.getTime() - a.lastUsedAt.getTime());
      res.json({
        sandboxes: sorted.map(toDto),
        reaper: {
          default_idle_minutes: DEFAULT_IDLE_MINUTES,
          min_idle_minutes: MIN_IDLE_MINUTES,
          max_idle_minutes: MAX_IDLE_MINUTES,
        },
      });
    } catch (err) {
      console.error('[admin-sandboxes] list failed:', err);
      res.status(500).json({ code: 'sandbox_admin.list_failed', message: 'could not list sandboxes' });
    }
  });

  router.post('/reap', async (req: Request, res: Response): Promise<void> => {
    const registry = requireRegistry(res);
    if (!registry) return;
    const body = asObject(req.body);
    const idleMinutes = parseIdleMinutes(body.idleMinutes);
    if (idleMinutes === undefined) {
      res.status(400).json({
        code: 'sandbox_admin.invalid_idle',
        message: `idleMinutes must be an integer from ${String(MIN_IDLE_MINUTES)} to ${String(MAX_IDLE_MINUTES)}`,
      });
      return;
    }
    const idleThresholdMs = idleMinutes * MINUTE_MS;
    const at = now();
    try {
      if (body.dryRun === true) {
        const candidates = idleSandboxes(await registry.listAll(), at, idleThresholdMs);
        res.json({ dry_run: true, candidates: candidates.map((e) => e.scopeKey) });
        return;
      }
      const result = await reapOrphanedSandboxes({ registry, teardown, now: at, idleThresholdMs });
      await recordAdminAudit(deps.adminAudit, req, {
        action: 'sandbox.reap',
        target: 'sandbox-registry',
        after: { idleMinutes, reaped: result.reapedScopeKeys, failed: result.failedScopeKeys },
      });
      res.json({ dry_run: false, reaped: result.reapedScopeKeys, failed: result.failedScopeKeys });
    } catch (err) {
      console.error('[admin-sandboxes] reap failed:', err);
      res.status(500).json({ code: 'sandbox_admin.reap_failed', message: 'the sweep failed' });
    }
  });

  router.post('/teardown', async (req: Request, res: Response): Promise<void> => {
    const registry = requireRegistry(res);
    if (!registry) return;
    const scopeKey = asObject(req.body).scopeKey;
    if (typeof scopeKey !== 'string' || scopeKey.length === 0) {
      res.status(400).json({ code: 'sandbox_admin.invalid_scope', message: 'scopeKey is required' });
      return;
    }
    try {
      const entry = await registry.get(scopeKey);
      if (!entry) {
        res.status(404).json({ code: 'sandbox_admin.not_found', message: 'no sandbox for that scope' });
        return;
      }
      // ADR 0482 — the registry row and its audit row commit together, before
      // the container goes: a step that fails has removed nothing, so no row
      // is ever left pointing at a container this request removed, and a
      // repeated teardown can only meet the sandbox it was asked about.
      const target = `sandbox:${scopeKey}`;
      const record = (audit: Omit<AuditEntryInput, 'actor'>, tx: Transaction | undefined): Promise<void> =>
        tx ? recordAdminAuditInStep(deps.adminAudit, req, audit, tx) : recordAdminAudit(deps.adminAudit, req, audit);
      try {
        await runStep(deps.transaction, async (tx) => {
          await registry.delete(scopeKey, tx);
          await record(
            {
              action: 'sandbox.teardown',
              target,
              before: { backend: entry.backend, persistent: entry.profile.persistent === true },
            },
            tx,
          );
        });
      } catch (err) {
        // Only a row that is gone proves the step committed; a row still
        // there, or one that cannot be read, leaves the container alone.
        if (!(err instanceof CommitOutcomeUnknownError) || (await registry.get(scopeKey))) throw err;
      }
      try {
        await teardown(entry.sandboxRef);
      } catch (err) {
        console.error('[admin-sandboxes] teardown failed:', err);
        await reRegister(registry, entry, (tx) =>
          record({ action: 'sandbox.teardown', target, after: { removed: false } }, tx),
        );
        res.status(502).json({
          code: 'sandbox_admin.teardown_failed',
          message: 'the container could not be removed; the sandbox stays registered',
        });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      console.error('[admin-sandboxes] teardown failed:', err);
      res.status(500).json({ code: 'sandbox_admin.teardown_failed', message: 'the teardown failed' });
    }
  });

  return router;
}

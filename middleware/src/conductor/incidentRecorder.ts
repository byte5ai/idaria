import type { ConductorIncidentStore } from './incidentStore.js';
import { startFailedError, type ConductorRunError } from './runError.js';
import type { ConductorRun, RunTriggerKind } from './runStore.js';
import type { ConductorSchedule } from './scheduleStore.js';
import type { ConductorWorkflowStore } from './workflowStore.js';

interface StepFailureLike {
  stepId: string | null;
  actionId: string | null;
  error: ConductorRunError;
}

/**
 * ADR 0419 — turns run outcomes into workflow incidents.
 *
 * Which runs count:
 *   - only REAL runs of LIBRARY workflows: a dry run rehearses, and an
 *     agent-generated (ephemeral) workflow belongs to the conversation that
 *     started it, which sees its end;
 *   - a FAILURE opens or updates the incident only when nobody started the run
 *     by hand (`triggerKind !== 'manual'`): the administrator who pressed "run" is
 *     looking at the result already;
 *   - a run that COMPLETED after a failed action took its fallback counts as a
 *     failure too: the process went on, but the service still needs the
 *     administrator (an expired sign-in stays expired);
 *   - any clean completion — manual included, it is how an administrator checks a
 *     fix — closes the incident, if the run started after the last failure;
 *   - a cancel neither opens nor closes.
 *
 * Best-effort like the outbound webhook hook beside it: called fire-and-forget
 * after the run's terminal row is committed. A crash in that window loses one
 * report; the run's own row still carries the cause, and the next failure
 * opens the incident (accepted residual, ADR 0419).
 */
export class ConductorIncidentRecorder {
  constructor(
    private readonly deps: {
      incidentStore: ConductorIncidentStore;
      workflowStore: Pick<ConductorWorkflowStore, 'getVersion' | 'getById'>;
      log?: (msg: string) => void;
    },
  ) {}

  async onRunEnded(run: ConductorRun): Promise<void> {
    if (run.status !== 'failed' && run.status !== 'completed') return;
    const workflow = await this.libraryWorkflowOf(run);
    if (!workflow) return;
    const unattended = run.triggerKind !== 'manual';

    if (run.status === 'failed') {
      if (!unattended) return;
      const failure = await this.deps.incidentStore.latestStepFailure(run.id, { recoveredOnly: false });
      await this.open(workflow, run, {
        stepId: failure?.stepId ?? null,
        actionId: failure?.actionId ?? null,
        // The run row's copy is authoritative for a failed run. A code this
        // build cannot read (a newer build wrote it) still opens the incident;
        // the stored message carries what is known.
        error: { code: run.errorCode ?? failure?.error.code ?? 'effect_threw', message: run.errorMessage ?? failure?.error.message ?? null },
      });
      return;
    }

    const recovered = await this.deps.incidentStore.latestStepFailure(run.id, { recoveredOnly: true });
    if (recovered) {
      if (unattended) await this.open(workflow, run, recovered);
      return;
    }
    const closed = await this.deps.incidentStore.resolve(workflow.id, run.id, run.startedAt);
    if (closed) this.deps.log?.(`[conductor] incident of workflow '${workflow.slug}' resolved by run ${run.id}`);
  }

  /** A scheduled start failed before any run row existed (`startRun` threw). */
  async onScheduledStartFailed(schedule: ConductorSchedule, err: unknown): Promise<void> {
    const error = startFailedError(err, { scheduleId: schedule.id, slotAt: schedule.pollMinute.toISOString() });
    await this.onStartWithoutRun({ id: schedule.workflowId, slug: schedule.workflowSlug }, 'cron', error);
  }

  /**
   * An unattended start that ended before any run row existed: a failed scheduled start
   * (ADR 0419), or a follow-up a `workflow` trigger's bound held back (ADR 0435 —
   * `trigger_cycle`, `trigger_chain_too_deep`, `trigger_rate_limited`). The incident
   * sits on the workflow that did not start.
   */
  async onStartWithoutRun(
    workflow: { id: string; slug: string },
    triggerKind: RunTriggerKind,
    error: ConductorRunError,
  ): Promise<void> {
    await this.deps.incidentStore.recordFailure({ workflowId: workflow.id, runId: null, triggerKind, error });
    this.deps.log?.(`[conductor] incident on workflow '${workflow.slug}': ${error.code}`);
  }

  private async libraryWorkflowOf(run: ConductorRun): Promise<{ id: string; slug: string } | null> {
    const version = await this.deps.workflowStore.getVersion(run.workflowVersionId);
    if (!version) return null;
    const workflow = await this.deps.workflowStore.getById(version.workflowId);
    if (!workflow || workflow.origin !== 'manual' || workflow.reapedAt) return null;
    return { id: workflow.id, slug: workflow.slug };
  }

  private async open(
    workflow: { id: string; slug: string },
    run: ConductorRun,
    failure: StepFailureLike,
  ): Promise<void> {
    const { error } = failure;
    await this.deps.incidentStore.recordFailure({
      workflowId: workflow.id,
      runId: run.id,
      triggerKind: run.triggerKind,
      stepId: failure.stepId,
      actionId: failure.actionId,
      error,
      failedAt: run.endedAt ?? new Date(),
    });
    this.deps.log?.(`[conductor] incident on workflow '${workflow.slug}': run ${run.id} (${run.triggerKind}) ${error.code}`);
  }
}

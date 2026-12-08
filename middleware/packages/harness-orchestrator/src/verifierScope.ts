/**
 * ADR 0424 — the verifier reads scoped data only for the readers of the turn
 * it checks, through the same check as the turn's own tool call.
 *
 * The verifier runs after the agent turn ended (`VerifierService`), so the
 * kernel keeps, per pass, whom the turn's tool calls were for and its label
 * state ({@link VerificationContext}, `Orchestrator.verificationContextFor`).
 * {@link runInVerificationContext} states that audience again around the
 * verification and puts the pass's label state back in scope: a scoped tool
 * reached there is checked against the same readers (or the originator of
 * an unattended run) and its result labels the pass.
 *
 * HR records are read through the HR plugin's scoped tool
 * ({@link HR_RECORDS_TOOL}) as the registry hands it out, i.e. behind its
 * check point (`scopedToolHandler`). There is no second path: without the
 * tool, without the scope, or outside a known turn, HR claims stay
 * unverified.
 */

import type { CallAudience } from './callAudience.js';
import type { DiscretionTurnState } from './discretion/turnLabels.js';
import type { NativeToolRegistry } from './nativeToolRegistry.js';
import { ACCESS_SCOPE_TOOL_REFUSAL, runWithCallAudience } from './toolAccessScope.js';
import { turnContext } from './turnContext.js';
import { EMPTY_LABEL_SET, type LabelSet } from './discretion/labels.js';

/** What one pass leaves for its verification. Kernel only. */
export interface VerificationContext {
  readonly audience: CallAudience;
  readonly discretion: DiscretionTurnState | undefined;
}

/** The HR plugin's tool for HR records, registered with `accessScope:
 *  'hr.records'` (idaria-agent-odoo-hr ≥ 0.6.0). */
export const HR_RECORDS_TOOL = 'odoo_hr_execute';

/** The shape the verifier's Odoo reader takes (`@idaria/verifier` `OdooReader`). */
export interface ScopedOdooReader {
  execute(req: {
    model: string;
    method: string;
    positionalArgs: unknown[];
    kwargs: Record<string, unknown>;
  }): Promise<unknown>;
}

/** An HR read the kernel refused or could not run; the claim stays unverified. */
export class ScopedReadUnavailableError extends Error {
  constructor(readonly reason: 'no_tool' | 'refused' | 'unreadable') {
    super(`scoped read unavailable: ${reason}`);
    this.name = 'ScopedReadUnavailableError';
  }
}

/**
 * Runs `fn` for the audience of the verified pass, with the pass's label
 * state in scope. The turn scope carries the label state only; the ids are
 * placeholders (no tool here audits under them).
 */
export function runInVerificationContext<T>(context: VerificationContext, fn: () => Promise<T>): Promise<T> {
  return runWithCallAudience(context.audience, () =>
    turnContext.run(
      {
        turnId: '',
        turnIdIsPlaceholder: true,
        turnDate: new Date().toISOString().slice(0, 10),
        ...(context.discretion ? { discretion: context.discretion } : {}),
      },
      fn,
    ),
  );
}

/** The label state's labels now (empty without one). */
export function labelsOf(context: VerificationContext | undefined): LabelSet {
  return context?.discretion?.labels ?? EMPTY_LABEL_SET;
}

/** Only the access-scope labels of `labels`. */
export function accessScopeLabels(labels: LabelSet): LabelSet {
  return { labels: labels.labels.filter((label) => label.kind === 'access_scope') };
}

/**
 * HR records through the HR plugin's scoped tool, for the verifier. Each call
 * goes through the handler the registry hands out (the access-scope check of
 * ADR 0424 §8, then the plugin's whitelist and red lines). Call it inside
 * {@link runInVerificationContext}. Throws {@link ScopedReadUnavailableError}
 * for anything but a result.
 */
export function scopedHrReader(registry: NativeToolRegistry): ScopedOdooReader {
  return {
    async execute(req) {
      const handler = registry.get(HR_RECORDS_TOOL)?.handler;
      if (!handler) throw new ScopedReadUnavailableError('no_tool');
      const raw = await handler({
        model: req.model,
        method: req.method,
        positional_args: req.positionalArgs,
        kwargs: req.kwargs,
      });
      const out = typeof raw === 'string' ? raw : raw.output;
      if (out === ACCESS_SCOPE_TOOL_REFUSAL) throw new ScopedReadUnavailableError('refused');
      // The tool reports a refusal or an Odoo failure as `Error: …` text.
      if (out.startsWith('Error:')) throw new ScopedReadUnavailableError('unreadable');
      let parsed: unknown;
      try {
        parsed = JSON.parse(out);
      } catch {
        throw new ScopedReadUnavailableError('unreadable');
      }
      // A shortened array ends with a `{ _truncated: true, … }` marker: a
      // partial result is no evidence, so it is not one.
      if (Array.isArray(parsed) && parsed.some((row) => typeof row === 'object' && row !== null && '_truncated' in row)) {
        throw new ScopedReadUnavailableError('unreadable');
      }
      return parsed;
    },
  };
}

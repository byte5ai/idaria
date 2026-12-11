/**
 * ADR 0424 — the fact check reads scoped data only for the readers of the turn
 * it checks, through the same check as the turn's own tool call.
 *
 * The fact check runs after the agent turn ended (`FactCheckService`), so the
 * kernel keeps, per pass, whom the turn's tool calls were for and its label
 * state ({@link VerificationContext}, `Orchestrator.takeVerificationContext`).
 * {@link runInVerificationContext} states that audience again around the HR
 * read only (not the whole verification) and puts the pass's label state back
 * in scope: the scoped tool is checked against the same readers (or the
 * originator of an unattended run) and its result labels the pass.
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
import { ACCESS_SCOPE_TOOL_REFUSAL, type CallAudienceRunner } from './toolAccessScope.js';
import { turnContext, type TurnContextValue } from './turnContext.js';
import { EMPTY_LABEL_SET, type LabelSet } from './discretion/labels.js';

/** What one pass leaves for its verification. Kernel only. */
export interface VerificationContext {
  readonly audience: CallAudience;
  readonly discretion: DiscretionTurnState | undefined;
  /** The pass's own turn fields: its id, agent and clock (ADR 0424 §12,
   *  ADR-0350), so what a scoped tool does in the verification is the pass's. */
  readonly turn: Pick<TurnContextValue, 'turnId' | 'agentSlug' | 'turnDate' | 'turnStartedAt' | 'turnTimeZone'>;
}

/** The HR plugin's tool for HR records, registered with `accessScope:
 *  'hr.records'` (idaria-agent-odoo-hr ≥ 0.6.0). */
export const HR_RECORDS_TOOL = 'odoo_hr_execute';

/** The plugin that registers {@link HR_RECORDS_TOOL}, and its scope. The
 *  fact check names one plugin on purpose: it checks Odoo HR figures, and these
 *  come from that plugin's tool alone (ADR 0424, coupling noted in the PR). */
export const HR_RECORDS_PLUGIN = '@idaria/agent-odoo-hr';
export const HR_RECORDS_SCOPE = 'hr.records';

/** The shape the fact check's Odoo reader takes (`@idaria/fact-check` `OdooReader`). */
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
 * state, turn id, agent and clock in scope. #2716 — `runAudience` is the
 * caller's handle of the audience opener (ADR 0442); this module holds none.
 */
export function runInVerificationContext<T>(
  runAudience: CallAudienceRunner,
  context: VerificationContext,
  fn: () => Promise<T>,
): Promise<T> {
  return runAudience(context.audience, () =>
    turnContext.run(
      {
        ...context.turn,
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
 * HR records through the HR plugin's scoped tool, for the fact check. Each call
 * goes through the handler the registry hands out (the access-scope check of
 * ADR 0424 §8, then the plugin's whitelist and red lines). Call it inside
 * {@link runInVerificationContext}. Throws {@link ScopedReadUnavailableError}
 * for anything but a result.
 */
export function scopedHrReader(registry: NativeToolRegistry): ScopedOdooReader {
  return {
    async execute(req) {
      // Only the HR plugin's tool, and only as it registered with its scope:
      // the scope check is what makes this read the readers' own. Anything
      // else under the name is no source here.
      const entry = registry.get(HR_RECORDS_TOOL);
      const handler = entry?.handler;
      if (!handler || entry.agentId !== HR_RECORDS_PLUGIN || entry.accessScope !== HR_RECORDS_SCOPE) {
        throw new ScopedReadUnavailableError('no_tool');
      }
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

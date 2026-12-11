import type { PrivacyShieldService, PrivacyStoredTextPriority } from '@idaria/plugin-api';

/**
 * #1540 — Privacy Shield for fast-model calls that run BEFORE a turn has a
 * privacy handle: the canvas skeleton composer, the in-place planner and the
 * chat-channel fast-lane triage.
 *
 * Each of them sends the user's text to a fast model BEFORE the base turn
 * starts, so the turn's privacy handle does not exist yet. With a privacy
 * shield running, the text goes through the shield's stored-text scope instead
 * (`openStoredTextScope`, always on): the identity shapes of the C0 baseline,
 * the administrator deny-list and C1 through the call's own surrogate map, which
 * also restores the model's skeleton so its labels show the real values.
 *
 * Failure-closed: a shield without `openStoredTextScope`, a scope that cannot
 * be opened, or any mask result but `masked` skips the model call, and the
 * turn gets the static fallback skeleton. The base turn still runs with its
 * own shield. No shield ⇒ no privacy run (the text goes out as before).
 */

/** What the call may send: the masked text, or why the call is skipped. */
export type StoredTextMaskOutcome =
  | { readonly send: true; readonly text: string }
  | { readonly send: false; readonly reason: string };

/** One model call: mask the request, restore the model's output. */
export interface StoredTextPrivacyRun {
  mask(text: string): Promise<StoredTextMaskOutcome>;
  restore(text: string): string;
}

/** PII-free job names the shield logs with every mask call. */
export const SKELETON_PRIVACY_JOB = 'canvas-skeleton';
export const TRIAGE_PRIVACY_JOB = 'fast-lane-triage';

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function refused(reason: string): StoredTextPrivacyRun {
  return {
    mask: async () => ({ send: false, reason }),
    restore: (text) => text,
  };
}

/** Opens the privacy run for one fast-model call through `shield`.
 *  `priority`: the sidecar lane — `interactive` when a turn waits on the
 *  call (triage, skeleton, in-place planner); the shield defaults to
 *  `background`. */
export function openStoredTextPrivacy(
  shield: PrivacyShieldService,
  job: string,
  priority?: PrivacyStoredTextPriority,
): StoredTextPrivacyRun {
  if (shield.openStoredTextScope === undefined) {
    return refused('the installed privacy shield cannot mask stored text');
  }
  let scope: ReturnType<NonNullable<PrivacyShieldService['openStoredTextScope']>>;
  try {
    scope = shield.openStoredTextScope({ job, ...(priority !== undefined ? { priority } : {}) });
  } catch (err) {
    return refused(`opening the stored-text scope failed: ${messageOf(err)}`);
  }
  return {
    async mask(text) {
      try {
        const result = await scope.maskStoredText(text);
        if (result.outcome === 'masked') return { send: true, text: result.maskedText };
        if (result.outcome === 'blocked') return { send: false, reason: `blocked: ${result.reason}` };
        return { send: false, reason: 'the privacy shield reported masking disabled' };
      } catch (err) {
        return { send: false, reason: `masking failed: ${messageOf(err)}` };
      }
    },
    restore: (text) => scope.restoreStoredText(text),
  };
}

/** The privacy run for one canvas skeleton composition or in-place plan —
 *  both gate the turn's first answer, so they mask on the interactive lane. */
export function openSkeletonPrivacy(shield: PrivacyShieldService): StoredTextPrivacyRun {
  return openStoredTextPrivacy(shield, SKELETON_PRIVACY_JOB, 'interactive');
}

/**
 * ADR 0447 rules 1–4 — the kernel's mark on the holders it built.
 *
 * A holder is an object of an exported class or factory that writes kernel
 * turn state (an agent runtime, a CLI runtime, a dispatch service, a channel
 * dispatcher, …). Its writer is a slot of a boot handle (ADR 0442 rule 14),
 * so every instance of the class reaches it, whoever constructed it. The
 * kernel therefore records the instances it built in a module-private set, and
 * a writer acts only for a recorded holder.
 *
 * The set never leaves this module: the reader ({@link isKernelBuilt}) is
 * exported, the marker is a one-time boot handle ({@link installKernelBuiltMark})
 * that the kernel takes when `src/index.ts` loads, before any plugin is
 * loaded, and passes only through its own wiring. Not in the package index.
 *
 * The set is kept and read with functions taken at load (`fixedBuiltins.ts`, #2745).
 */

import { fixedWeakSet } from './fixedBuiltins.js';

/**
 * ADR 0447 rule 2 — the kernel service that hands the marker to the bundled
 * agent runtime. It has no plugin contract, so it is bundled-only (ADR 0444).
 */
export const KERNEL_BUILT_MARK_SERVICE = 'kernelBuiltMark';

/** Adds a holder to the kernel's set and returns it. */
export type KernelBuiltMarker = <T extends object>(holder: T) => T;

const built = fixedWeakSet<object>();

/**
 * Whether the kernel built `holder` (ADR 0447 rule 1). A holder may be a
 * function object too (the chat routes are an express `Router`).
 */
export function isKernelBuilt(holder: unknown): boolean {
  return ((typeof holder === 'object' && holder !== null) || typeof holder === 'function') && built.has(holder);
}

const markKernelBuilt: KernelBuiltMarker = (holder) => {
  built.add(holder);
  return holder;
};

let markerTaken = false;

/**
 * ADR 0447 rule 1 — the marker, once; a second take throws. (The one-time
 * pattern of `bootHandles.ts`, inlined: that module reads this one.)
 */
export function installKernelBuiltMark(): KernelBuiltMarker {
  if (markerTaken) throw new Error('the kernel-built mark handle is already taken');
  markerTaken = true;
  return markKernelBuilt;
}

/** The error code of {@link NotKernelBuiltError}. */
export const NOT_KERNEL_BUILT = 'holder_not_kernel_built';

/**
 * ADR 0447 rule 4 — a holder the kernel did not build asked a writer of kernel
 * turn state to write. Nothing was written.
 */
export class NotKernelBuiltError extends Error {
  readonly code = NOT_KERNEL_BUILT;

  constructor(readonly holderKind: string) {
    super(
      `${NOT_KERNEL_BUILT}: this ${holderKind} was not built by the kernel and writes no kernel turn state; ` +
        'build it through the kernel, or reach the agent runtime through its contract facade',
    );
    this.name = 'NotKernelBuiltError';
  }
}

/** Refusals of one holder kind are logged once per window, with a count. */
export const NOT_KERNEL_BUILT_LOG_FOLD_MS = 60 * 60_000;

interface Folded {
  at: number;
  count: number;
}

const folded = new Map<string, Folded>();

function logRefusal(holderKind: string, now: number): void {
  const seen = folded.get(holderKind);
  if (seen !== undefined && now - seen.at < NOT_KERNEL_BUILT_LOG_FOLD_MS) {
    seen.count++;
    return;
  }
  const more =
    seen !== undefined && seen.count > 0
      ? ` (+${String(seen.count)} since ${new Date(seen.at).toISOString()})`
      : '';
  folded.set(holderKind, { at: now, count: 0 });
  console.error(
    `[security-audit] kernel-built: a ${holderKind} the kernel did not build tried to write kernel turn state; refused${more}`,
  );
}

/**
 * ADR 0447 rules 3–4 — throws {@link NotKernelBuiltError} and writes a
 * `[security-audit]` line unless the kernel built `holder`.
 */
export function assertKernelBuilt(holder: unknown, holderKind: string): void {
  if (isKernelBuilt(holder)) return;
  logRefusal(holderKind, Date.now());
  throw new NotKernelBuiltError(holderKind);
}

/** Diagnostics only: forget folded log lines (decides nothing, ADR 0447 rule 7). */
export function resetNotKernelBuiltLogFold(): void {
  folded.clear();
}

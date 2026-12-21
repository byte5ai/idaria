// ADR 0448 — one activation of a plugin is a revocable lease.
//
// The context (`ctx`) and, for a channel, the `coreApi` a runtime hands to a
// plugin's `activate()` belong to that one activation. When the activation is
// rolled back, times out or is deactivated, the lease is revoked: from then on
// every registering call through that context throws `ActivationRevokedError`,
// so a call that settles late cannot leave a route, service, tool, job, status
// entry, notification handler or channel-type claim behind, and cannot take a
// name away from a retry that already runs.
//
// A lease carries a generation, so the runtime can tell the late result of an
// old activation from the current one.

/** A registering call through the context of an ended activation. */
export class ActivationRevokedError extends Error {
  /** Stable code for a caller that matches on it (the name may be bundled twice). */
  readonly code = 'activation_revoked';

  constructor(
    readonly pluginId: string,
    readonly generation: number,
    what: string,
    reason: string,
  ) {
    super(
      `${what}: the activation of plugin '${pluginId}' this context belongs to has ended (${reason}); nothing was registered`,
    );
    this.name = 'ActivationRevokedError';
  }
}

/**
 * An `activate()` the host no longer allows: the plugin is being uninstalled
 * or is not installed any more. A restart (deactivate, then activate) that an
 * uninstall overtook ends here instead of bringing the plugin back.
 */
export class ActivationNotAllowedError extends Error {
  readonly code = 'activation_not_allowed';

  constructor(readonly pluginId: string) {
    super(`plugin '${pluginId}' is not activated: it is being uninstalled or is not installed`);
    this.name = 'ActivationNotAllowedError';
  }
}

/** What a context checks before it registers anything. */
export interface ActivationLease {
  readonly pluginId: string;
  /** Increases with every activation the runtime starts, across all plugins. */
  readonly generation: number;
  readonly isLive: boolean;
  /** Throws {@link ActivationRevokedError} once the lease is revoked. */
  assertLive(what: string): void;
}

class Lease implements ActivationLease {
  private revokedFor: string | undefined;

  constructor(
    readonly pluginId: string,
    readonly generation: number,
  ) {}

  get isLive(): boolean {
    return this.revokedFor === undefined;
  }

  assertLive(what: string): void {
    if (this.revokedFor !== undefined) {
      throw new ActivationRevokedError(this.pluginId, this.generation, what, this.revokedFor);
    }
  }

  revoke(reason: string): void {
    this.revokedFor ??= reason;
  }
}

/** The leases of one runtime: at most one current lease per plugin. */
export class ActivationLeases {
  private readonly current = new Map<string, Lease>();
  private lastGeneration = 0;

  /** A new lease for an activation that starts now. A lease still current
   *  for the plugin is revoked first: there is only one activation per id. */
  begin(pluginId: string): ActivationLease {
    this.revokeCurrent(pluginId, 'superseded');
    this.lastGeneration += 1;
    const lease = new Lease(pluginId, this.lastGeneration);
    this.current.set(pluginId, lease);
    return lease;
  }

  /** Revoke `lease`; it stops being current for its plugin. */
  revoke(lease: ActivationLease, reason: string): void {
    if (!(lease instanceof Lease)) return;
    lease.revoke(reason);
    if (this.current.get(lease.pluginId) === lease) this.current.delete(lease.pluginId);
  }

  /** Revoke whatever lease is current for the plugin (deactivate). */
  revokeCurrent(pluginId: string, reason: string): void {
    const lease = this.current.get(pluginId);
    if (lease) this.revoke(lease, reason);
  }

  /** The lease of the activation that runs or is active for the plugin. */
  currentOf(pluginId: string): ActivationLease | undefined {
    return this.current.get(pluginId);
  }

  /** Whether the plugin holds a live lease: an activation runs or is active. */
  isLive(pluginId: string): boolean {
    return this.current.get(pluginId)?.isLive === true;
  }
}

/** One release step: its own name, its own error handling. */
export type ReleaseStep = readonly [name: string, run: () => unknown];

/**
 * Run every release step, each in its own `try`, so one failing step does not
 * skip the ones after it. Failures are logged with the step name and returned.
 * Steps are synchronous registry calls; a returned promise is not awaited.
 */
export function runReleaseSteps(
  pluginId: string,
  steps: readonly ReleaseStep[],
  log: (message: string) => void,
  tag: string,
): string[] {
  const failed: string[] = [];
  for (const [name, run] of steps) {
    try {
      run();
    } catch (err) {
      failed.push(name);
      log(`[${tag}] releasing ${name} of ${pluginId} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return failed;
}

/** The time a runtime gives a plugin's `close()`, on a deactivation and for a late handle. */
export const CLOSE_TIMEOUT_MS = 5_000;

export interface SettleActivationOptions<H extends { close(): unknown }> {
  pluginId: string;
  lease: ActivationLease;
  leases: ActivationLeases;
  /** Calls the plugin's `activate()`. */
  start: () => Promise<H> | H;
  timeoutMs: number;
  /**
   * Whether a newer activation of the plugin runs or is active. A handle the
   * timed-out activation returns late is closed only when this is `false`:
   * a channel's `close()` can act on external state its successor shares.
   */
  newerActivationHolds: () => boolean;
  log: (message: string) => void;
  tag: string;
}

/**
 * Run a plugin's `activate()` under `timeoutMs`. A throw or a timeout revokes
 * the lease before it propagates, so nothing the activation does later takes
 * effect. A handle that arrives after the timeout is closed (unless a newer
 * activation holds the plugin), and a late failure is logged.
 */
export async function settleActivation<H extends { close(): unknown }>(
  opts: SettleActivationOptions<H>,
): Promise<H> {
  const { pluginId, lease, leases } = opts;
  const pending = Promise.resolve().then(opts.start);
  let timer: NodeJS.Timeout | undefined;
  let timedOut = false;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      const error = new Error(`activate(${pluginId}) timed out after ${String(opts.timeoutMs / 1000)}s`);
      error.name = 'ActivationTimeoutError';
      reject(error);
    }, opts.timeoutMs);
  });
  try {
    return await Promise.race([pending, timeout]);
  } catch (err) {
    leases.revoke(lease, timedOut ? 'timed out' : 'failed');
    if (timedOut) void settleLate(pending, opts);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** The late result of a timed-out activation: close its handle or log its failure. */
async function settleLate<H extends { close(): unknown }>(late: Promise<H>, o: SettleActivationOptions<H>): Promise<void> {
  const { pluginId, log, tag } = o;
  let handle: H;
  try {
    handle = await late;
  } catch (err) {
    log(`[${tag}] the timed-out activation of ${pluginId} failed later: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  if (o.newerActivationHolds()) {
    log(
      `[${tag}] the timed-out activation of ${pluginId} returned a handle late; left open because a newer activation holds the plugin`,
    );
    return;
  }
  try {
    await closeWithin(handle, CLOSE_TIMEOUT_MS, `close(${pluginId}) of the late handle`);
    log(`[${tag}] closed the late handle of the timed-out activation of ${pluginId}`);
  } catch (err) {
    log(`[${tag}] closing the late handle of ${pluginId} failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** `handle.close()` with a bound; a synchronous throw is a rejection. */
export async function closeWithin(handle: { close(): unknown }, ms: number, label: string): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${String(ms / 1000)}s`)), ms);
  });
  try {
    await Promise.race([Promise.resolve().then(() => handle.close()), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * ADR-0404 for the subscription-CLI runtime (`CliChatAgent`): which bridge
 * tools of a CLI turn committed, so a turn that fails afterwards ends
 * DEGRADED (as in-process) instead of reporting a failure for work that ran.
 *
 * The commit point is the loopback dispatch, not the CLI's echo on stdout: a
 * child that dies right after a tool returned never prints the `tool_result`
 * line, but the tool ran. "Committed" means what it means in-process (#506):
 * the call returned without an error result. A read-only call counts too
 * (ADR-0404, accepted).
 */
import type { LoopbackDispatch } from './cliMemoryTool.js';

/** Distinct tool ids of a CLI turn that committed, in first-commit order. */
export class CommittedToolLog {
  private readonly names: string[] = [];
  /** Calls dispatched and not yet returned, by call. */
  private readonly inFlight = new Map<object, { readonly name: string; readonly done: Promise<unknown> }>();

  public record(name: string): void {
    if (!this.names.includes(name)) this.names.push(name);
  }

  /** A copy: a consumer cannot change the turn's own list. */
  public list(): readonly string[] {
    return [...this.names];
  }

  /** Tracks a dispatched call until it returns (see {@link settle}). */
  public track(name: string, done: Promise<unknown>): void {
    const key = {};
    this.inFlight.set(key, { name, done });
    void done.then(
      () => this.inFlight.delete(key),
      () => this.inFlight.delete(key),
    );
  }

  /**
   * The committed tools once the calls still running have returned, waiting
   * at most `timeoutMs`. A failed turn does not cancel a loopback call, so a
   * write can commit after the child is gone. A call still running after the
   * wait counts as committed: its outcome is unknown (ADR-0078), and the
   * person must not be told that nothing ran.
   */
  public async settle(timeoutMs: number): Promise<readonly string[]> {
    if (this.inFlight.size > 0) {
      let timer: NodeJS.Timeout | undefined;
      // Not unref'd: the wait is bounded, and the turn's caller is waiting.
      const waited = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      });
      await Promise.race([
        Promise.allSettled([...this.inFlight.values()].map((call) => call.done)),
        waited,
      ]);
      if (timer !== undefined) clearTimeout(timer);
    }
    for (const call of this.inFlight.values()) this.record(call.name);
    return this.list();
  }
}

/** `base`, recording every call that returned without an error in `log`. */
export function committingDispatch(base: LoopbackDispatch, log: CommittedToolLog): LoopbackDispatch {
  return {
    dispatch: (name, input, options) => {
      const call = base.dispatch(name, input, options).then((result) => {
        if (result.isError !== true && !result.content.startsWith('Error:')) log.record(name);
        return result;
      });
      log.track(name, call);
      return call;
    },
  };
}

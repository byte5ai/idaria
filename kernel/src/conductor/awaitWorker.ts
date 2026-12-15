import { SYSTEM_SPEAKER, type ApprovalReminder, type Speaker } from '@idaria/plugin-api';

import { resolveAwaitHolders } from './awaitStore.js';
import type { ConductorAwait, ConductorAwaitStore } from './awaitStore.js';
import type { ConductorRunExecutor } from './runExecutor.js';
import type { ConductorChannelBindingStore } from './channelBindingStore.js';

// Re-export the shared approval contract so callers that build the worker can
// import it alongside ProactiveSenderLike (the type is owned by plugin-api).
export type { ApprovalReminder } from '@idaria/plugin-api';

/**
 * #2569 (ADR 0422) — how long an open notice stays owed while its channel has no proactive sender.
 * Right after boot the channel plugins may not have registered their sender yet; claiming then
 * would spend the notice on nothing. After this window a missing sender is a configuration fault,
 * not a boot race: the notice is spent and the await flagged `unreachable`, so a channel that is
 * never installed cannot keep rows in the listing forever.
 */
export const OPEN_NOTICE_SENDER_GRACE_MS = 15 * 60_000;

interface ReminderDeps {
  bindingStore: ConductorChannelBindingStore;
  resolveGroupMembers: (groupKey: string) => Promise<string[]>;
  getProactiveSender: (channel: string) => ProactiveSenderLike | undefined;
}

/** Minimal proactive-sender shape (structural) — keeps the worker decoupled from the channel SDK's
 *  SemanticAnswer type. `{ text }` is a valid SemanticAnswer: `text` is its ONLY required field
 *  (see `@idaria/channel-sdk` SemanticAnswer in harness-channel-sdk/src/outgoing.ts). If the SDK ever
 *  adds a second required field this structural call breaks — re-check there before relying on it. */
export interface ProactiveSenderLike {
  send(opts: { chatRef: unknown; message: { text: string; speaker?: Speaker }; approval?: ApprovalReminder }): Promise<void>;
}

/**
 * Polls `conductor_awaits` on a minute tick and expires any waiting await whose deadline has
 * passed — firing the human step's in-graph fallback transition (FR-017). When the channel deps
 * are wired it also delivers to the holders on their bound channel: the open notice of a newly
 * opened human step (#2569, ADR 0422) and the reminders of steps whose interval elapsed (US5).
 * graphPool-gated by the caller (only started when Postgres is available).
 */
export class ConductorAwaitWorker {
  private timer: ReturnType<typeof setInterval> | undefined;
  private ticking = false;

  constructor(
    private readonly deps: {
      awaitStore: ConductorAwaitStore;
      executor: ConductorRunExecutor;
      // US5 reminders (all optional — absent ⇒ the worker only does the deadline path):
      bindingStore?: ConductorChannelBindingStore;
      resolveGroupMembers?: (groupKey: string) => Promise<string[]>;
      getProactiveSender?: (channel: string) => ProactiveSenderLike | undefined;
      // Enriches a reminder with the structured approval payload (channels that render a rich
      // approve/reject card consume it). Absent ⇒ reminders stay text-only. Must never throw —
      // a reminder must still send its text fallback even when enrichment fails.
      describeApproval?: (aw: ConductorAwait) => Promise<ApprovalReminder | undefined>;
      intervalMs?: number;
      now?: () => Date;
      log?: (msg: string) => void;
    },
  ) {}

  start(): void {
    if (this.timer) return;
    const interval = this.deps.intervalMs ?? 60_000;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), interval);
    if (typeof this.timer.unref === 'function') this.timer.unref();
    this.deps.log?.('[conductor] await worker started (deadline poll)');
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  async tick(): Promise<void> {
    if (this.ticking) return; // never let two ticks overlap (consistent with the resume/schedule workers)
    this.ticking = true;
    try {
      const now = (this.deps.now ?? (() => new Date()))();
      let due;
      try {
        due = await this.deps.awaitStore.listDue(now);
      } catch (err) {
        this.deps.log?.(`[conductor] await worker list failed: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      for (const aw of due) {
        try {
          await this.deps.executor.expireAwait(aw.id);
        } catch (err) {
          this.deps.log?.(`[conductor] await worker expire ${aw.id} failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      // A cancel acknowledged while the driver was parking is completed here when
      // the driver's own finalizer did not commit; no deadline would ever do it.
      try {
        await this.deps.executor.recoverPendingCancels();
      } catch (err) {
        this.deps.log?.(`[conductor] await worker cancel recovery failed: ${err instanceof Error ? err.message : String(err)}`);
      }

      // Open notices (#2569) and reminders (US5) — only when the delivery substrate is wired
      // (binding store + holder resolver + proactive sender). Resolve the optional deps into a
      // non-null bundle once, here.
      const { bindingStore, resolveGroupMembers, getProactiveSender } = this.deps;
      if (bindingStore && resolveGroupMembers && getProactiveSender) {
        const deliveryDeps: ReminderDeps = { bindingStore, resolveGroupMembers, getProactiveSender };
        await this.sendOpenNotices(now, deliveryDeps);

        let reminders: ConductorAwait[];
        try {
          reminders = await this.deps.awaitStore.listRemindersDue(now);
        } catch (err) {
          this.deps.log?.(`[conductor] await worker reminder list failed: ${err instanceof Error ? err.message : String(err)}`);
          reminders = [];
        }
        for (const aw of reminders) {
          try {
            // Claim-then-send: atomically advance the reminder clock first; only the winner delivers,
            // so two replicas (or a failed send/record) can't re-nudge before the next interval.
            if (!(await this.deps.awaitStore.claimReminderDue(aw.id, now))) continue;
            await this.deliver(aw, deliveryDeps, 'reminder');
          } catch (err) {
            this.deps.log?.(`[conductor] await worker reminder ${aw.id} failed: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }
    } finally {
      this.ticking = false;
    }
  }

  /**
   * #2569 (ADR 0422) — tell the holders of each newly opened human step on their bound channel. Same
   * claim-then-send discipline as reminders: the claim sets `notified_at`, so a lost race, a failed
   * send or a crash never repeats the notice (at most once). The step's first reminder, if it has an
   * interval, follows one interval after the notice. While the channel has no proactive sender yet
   * (boot), the notice stays owed for {@link OPEN_NOTICE_SENDER_GRACE_MS}.
   */
  private async sendOpenNotices(now: Date, deps: ReminderDeps): Promise<void> {
    let opened: ConductorAwait[];
    try {
      opened = await this.deps.awaitStore.listOpenNoticesDue(now);
    } catch (err) {
      this.deps.log?.(`[conductor] await worker open-notice list failed: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    for (const aw of opened) {
      try {
        const withinGrace = now.getTime() - aw.createdAt.getTime() < OPEN_NOTICE_SENDER_GRACE_MS;
        if (!deps.getProactiveSender(aw.channelType) && withinGrace) continue; // stays owed
        if (!(await this.deps.awaitStore.claimOpenNotice(aw.id, now))) continue;
        await this.deliver(aw, deps, 'open');
      } catch (err) {
        this.deps.log?.(`[conductor] await worker open notice ${aw.id} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /**
   * Deliver a waiting await's message to its current holder(s) on their bound channel — the open
   * notice (`kind: 'open'`) or a nudge (`'reminder'`, prefixed "Reminder:") — called only after the
   * matching slot is claimed (`notified_at` set or the reminder clock advanced). Holders are resolved LIVE (FR-022) so a moved baton
   * re-targets, and de-duplicated. For quorum='all' the holders who already responded are dropped (the
   * await stays open for the others). Each send is isolated: one holder's stale/deleted ref
   * (ProactiveSender.send throws) must not block the others. `unreachable` is set iff at least one
   * holder still needs nudging but none could be reached (cleared on a successful delivery).
   */
  private async deliver(aw: ConductorAwait, deps: ReminderDeps, kind: 'open' | 'reminder'): Promise<void> {
    const label = kind === 'open' ? 'open notice' : 'reminder';
    let holders = [...new Set(await resolveAwaitHolders(aw, deps.resolveGroupMembers))];
    if (holders.length === 0 && kind === 'open') {
      // The notice is spent and nobody got it: make that visible instead of dropping it silently.
      await this.deps.awaitStore.setReminderUnreachable(aw.id, true);
      this.deps.log?.(`[conductor] await ${aw.id} ${label}: no current holder → unreachable`);
      return;
    }
    if (aw.quorum === 'all') {
      const responded = new Set((await this.deps.awaitStore.listResponses(aw.id)).map((r) => r.responderId));
      holders = holders.filter((h) => !responded.has(h));
    }
    // Nothing to nudge (all responded, or no current holder) — not an unreachable condition.
    if (holders.length === 0) return;

    const sender = deps.getProactiveSender(aw.channelType);
    let delivered = 0;
    if (sender) {
      const refs = await deps.bindingStore.getMany(holders, aw.channelType);
      const body = aw.message || 'a pending step awaits your response.';
      const text = kind === 'reminder' ? `Reminder: ${body}` : body;
      // Best-effort enrichment for channels that render a rich approve/reject card. describeApproval
      // already swallows its own errors (returns undefined), so text-only delivery is always available.
      const approval = this.deps.describeApproval ? await this.deps.describeApproval(aw) : undefined;
      for (const holder of holders) {
        const chatRef = refs.get(holder);
        if (!chatRef) continue;
        try {
          // A workflow notice or reminder is the harness's, not an agent's (INV-4).
          await sender.send({ chatRef, message: { text, speaker: SYSTEM_SPEAKER }, ...(approval ? { approval } : {}) });
          delivered += 1;
        } catch (err) {
          this.deps.log?.(`[conductor] await ${aw.id} ${label} to '${holder}' failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    await this.deps.awaitStore.setReminderUnreachable(aw.id, delivered === 0);
    this.deps.log?.(
      delivered > 0
        ? `[conductor] await ${aw.id} ${label} sent to ${delivered} holder(s)`
        : `[conductor] await ${aw.id} ${label}: no reachable holder on '${aw.channelType}' → unreachable`,
    );
  }
}

/**
 * ADR-0386 — who asked the kernel to install a lead's app.
 *
 * An operator who installs an agent into a team or chat through the operator
 * route is the person who invited it. The platform does not say so: the
 * `bot_added` it reports afterwards names the installing app, or nobody. The
 * route notes the operator here, and the co-invitation takes the note while
 * that install runs or is recorded, whatever person the channel names
 * (ADR-0389 item 2).
 *
 * In memory and short-lived on purpose: a note that is lost (restart) or too
 * old leaves the inviter unknown, and an unknown inviter only brings the team
 * of a lead that is available to everyone.
 */

/**
 * Provisioning a fresh identity can take minutes before the app arrives. Kept
 * short: the note stands for one install, and whoever takes it must also see
 * that install running or recorded (the bootstrap checks that).
 */
export const OPERATOR_INSTALL_INTENT_TTL_MS = 10 * 60_000;

interface Intent {
  /** #2516 — the install request the note belongs to (see {@link OperatorInstallIntents.note}). */
  readonly id: string;
  readonly principal: string;
  readonly notedAt: number;
}

export class OperatorInstallIntents {
  private readonly intents = new Map<string, Intent>();
  private issued = 0;

  constructor(
    private readonly now: () => number = Date.now,
    private readonly ttlMs: number = OPERATOR_INSTALL_INTENT_TTL_MS,
  ) {}

  private key(agentId: string, channelType: string, room: string): string {
    return `${channelType}\u0000${agentId}\u0000${room.toLowerCase()}`;
  }

  /**
   * The operator `principal` (`user:<e-mail>`) asked for `agentId` to be
   * installed into `room`. Returns the id of this note: the provisioning run
   * the request starts (or joins) voids the note by it when it ends without
   * installing (#2516), so a run that ends does not void the note of a later
   * request for the same room. A later note for the same room replaces this one.
   */
  note(agentId: string, channelType: string, room: string, principal: string): string {
    this.prune();
    this.issued += 1;
    const id = `install-intent-${String(this.issued)}`;
    this.intents.set(this.key(agentId, channelType, room), { id, principal, notedAt: this.now() });
    return id;
  }

  /**
   * The operator who asked for this agent in one of these rooms, once: the
   * note is used up, so a later arrival of the same bot is not theirs.
   */
  take(agentId: string, channelType: string, rooms: readonly string[]): string | undefined {
    this.prune();
    for (const room of rooms) {
      const key = this.key(agentId, channelType, room);
      const intent = this.intents.get(key);
      if (!intent) continue;
      this.intents.delete(key);
      return intent.principal;
    }
    return undefined;
  }

  /**
   * The install was refused, failed, installed nothing or was undone: nobody
   * invited through it. With `noteId` (#2516) only that note is void; a newer
   * note for the same room, from another request, stays. Without it (the app
   * was taken out of the room) any note for the room is void.
   */
  forget(agentId: string, channelType: string, room: string, noteId?: string): void {
    const key = this.key(agentId, channelType, room);
    if (noteId !== undefined && this.intents.get(key)?.id !== noteId) return;
    this.intents.delete(key);
  }

  private prune(): void {
    const oldest = this.now() - this.ttlMs;
    for (const [key, intent] of this.intents) {
      if (intent.notedAt < oldest) this.intents.delete(key);
    }
  }
}

/** Where the kernel's own installs of an agent stand, as far as the note needs it. */
export interface KernelInstallEvidence {
  /** The room of the provisioning run in flight for the agent, if any. */
  readonly runningRoom: (agentId: string) => string | null | undefined;
  /** The rooms the kernel has recorded the agent as installed into. */
  readonly recordedRooms: (agentId: string) => Promise<readonly string[] | undefined>;
}

/**
 * ADR-0386 / ADR-0389 item 2 — the operator who asked for this arrival of
 * the agent in one of `rooms`, or `undefined`. The note counts only while
 * the kernel's own install into that room is running or recorded. An install
 * that was refused, failed or ended without installing has voided its note
 * (`forget`, #2459 N4), so an older recorded install of the same room does
 * not lend the note to somebody who adds the agent afterwards.
 */
export async function operatorOfKernelInstall(
  intents: Pick<OperatorInstallIntents, 'take'>,
  evidence: KernelInstallEvidence,
  agentId: string,
  channelType: string,
  rooms: readonly string[],
): Promise<string | undefined> {
  const operator = intents.take(agentId, channelType, rooms);
  if (operator === undefined) return undefined;
  const wanted = new Set(rooms.map((room) => room.toLowerCase()));
  const running = evidence.runningRoom(agentId);
  if (running && wanted.has(running.toLowerCase())) return operator;
  const recorded = await evidence.recordedRooms(agentId);
  return recorded?.some((room) => wanted.has(room.toLowerCase())) ? operator : undefined;
}

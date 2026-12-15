/**
 * ADR-0389 — the record of room access (`chat_room_access`,
 * migration 0135): who may use an agent in a room it was invited into,
 * because a person who may use it gave it to them there.
 *
 * Read by the room access itself (grant, reconcile, end), by the in-memory
 * index routing asks (`roomAccessIndex.ts`) and by the administrator routes.
 * Nothing that decides about a turn reads the table directly.
 */

import type { Pool } from 'pg';

import { liveAgentRow } from '@idaria/orchestrator';
import type { Transaction } from '../platform/transaction.js';

import { StoreNotReadyError } from './storeNotReady.js';

/**
 * ADR-0389 item 9 — what the last invitation of an agent's own bot into a room
 * came to (migration 0135). Written on the presence row of the agent's bot; it
 * gives nobody anything, the administrator reads it.
 */
export const ROOM_ACCESS_OUTCOMES = [
  'granted',
  'inviter_unknown',
  'inviter_not_available',
  'roster_unavailable',
] as const;
export type RoomAccessOutcome = (typeof ROOM_ACCESS_OUTCOMES)[number];

/** A person on the roster the invitation did not cover, and why. */
export interface RoomAccessUncovered {
  /** `user:<e-mail>` when the roster named one; `null` = it did not. */
  readonly principal: string | null;
  /** The name the roster showed, for the administrator to recognise the person. */
  readonly name: string | null;
  readonly reason: 'no_email' | 'joined_later';
}

export interface RoomAccessResult {
  readonly outcome: RoomAccessOutcome;
  readonly detail: string | null;
  readonly covered: number;
  readonly notCovered: number;
  readonly uncovered: readonly RoomAccessUncovered[];
}

/** A room an agent's own bot is in, with what its last invitation came to (administrator list). */
export interface RoomAccessRoomView {
  readonly channelType: string;
  readonly chatId: string;
  readonly scopeId: string | null;
  /** The person who added the bot, as recorded. */
  readonly addedBy: string | null;
  readonly roomAccess: (RoomAccessResult & { readonly at: Date }) | null;
}

export const ROOM_ACCESS_HOW = ['invited', 'joined', 'admin', 'bound'] as const;
export type RoomAccessHow = (typeof ROOM_ACCESS_HOW)[number];

/**
 * The two ways a room gets an agent, kept apart (ADR-0389 item 12): the
 * invitation of its bot (`invited`, `joined`, `admin`) and a binding
 * (`bound`). The same person may hold both; each ends on its own.
 */
export type RoomAccessSource = 'invitation' | 'binding';

export function sourceOf(how: RoomAccessHow): RoomAccessSource {
  return how === 'bound' ? 'binding' : 'invitation';
}

export interface RoomAccessRow {
  readonly channelType: string;
  readonly chatId: string;
  /** The room when it is wider than the chat (Teams: the team). */
  readonly scopeId: string | null;
  readonly agentId: string;
  /** The person covered, `user:<e-mail>`. */
  readonly principal: string;
  /** Who gave it, a routing principal (the administrator for `admin`). */
  readonly givenBy: string;
  readonly how: RoomAccessHow;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly endedAt: Date | null;
  readonly endReason: string | null;
}

export type RoomAccessInput = Pick<
  RoomAccessRow,
  'channelType' | 'chatId' | 'scopeId' | 'agentId' | 'principal' | 'givenBy' | 'how'
>;

/** Where a room's rows are: the channel type and the ids an event or a turn named (scope, chat). */
export interface RoomAccessPlace {
  readonly channelType: string;
  readonly rooms: readonly string[];
}

interface RoomAccessDbRow {
  channel_type: string;
  chat_id: string;
  scope_id: string | null;
  agent_id: string;
  principal: string;
  given_by: string;
  how: string;
  source: string;
  created_at: Date;
  updated_at: Date;
  ended_at: Date | null;
  end_reason: string | null;
}

const COLUMNS =
  'channel_type, chat_id, scope_id, agent_id, principal, given_by, how, source, created_at, updated_at, ended_at, end_reason';
/** Bound of the administrator's list per agent. */
const MAX_LISTED = 2000;

function isHow(value: string): value is RoomAccessHow {
  return (ROOM_ACCESS_HOW as readonly string[]).includes(value);
}

function mapRow(row: RoomAccessDbRow): RoomAccessRow {
  return {
    channelType: row.channel_type,
    chatId: row.chat_id,
    scopeId: row.scope_id,
    agentId: row.agent_id,
    principal: row.principal,
    givenBy: row.given_by,
    // A value the CHECK does not allow cannot be read; an unknown one is the
    // narrowest, the person's own invitation.
    how: isHow(row.how) ? row.how : 'invited',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    endedAt: row.ended_at,
    endReason: row.end_reason,
  };
}

export class RoomAccessStore {
  /** `pool` may be late-bound, like the other kernel stores. */
  constructor(private readonly poolRef: Pool | (() => Pool | undefined)) {}

  private get pool(): Pool {
    const pool = typeof this.poolRef === 'function' ? this.poolRef() : this.poolRef;
    if (!pool) throw new StoreNotReadyError('room access store');
    return pool;
  }

  /**
   * Every open row of a live agent: what the index holds. A deleted agent's
   * rows are ended when it leaves service; this also hides any that are not.
   */
  async listOpen(): Promise<readonly RoomAccessRow[]> {
    const { rows } = await this.pool.query<RoomAccessDbRow>(
      `SELECT ${COLUMNS.split(', ').map((column) => `r.${column}`).join(', ')}
         FROM chat_room_access r
         JOIN agents a ON a.id = r.agent_id
        WHERE r.ended_at IS NULL AND ${liveAgentRow('a')}`,
    );
    return rows.map(mapRow);
  }

  /** The open rows of an agent in a room (`agentId` undefined: of every agent). */
  async openIn(place: RoomAccessPlace, agentId?: string, tx?: Transaction): Promise<readonly RoomAccessRow[]> {
    if (place.rooms.length === 0) return [];
    const { rows } = await (tx?.db ?? this.pool).query<RoomAccessDbRow>(
      `SELECT ${COLUMNS} FROM chat_room_access
        WHERE channel_type = $1 AND (scope_id = ANY($2::text[]) OR chat_id = ANY($2::text[]))
          AND ($3::uuid IS NULL OR agent_id = $3) AND ended_at IS NULL
        ORDER BY chat_id, principal`,
      [place.channelType, place.rooms, agentId ?? null],
    );
    return rows.map(mapRow);
  }

  /** The open rows of an agent, for the administrator (bounded). */
  async openOfAgent(agentId: string): Promise<readonly RoomAccessRow[]> {
    const { rows } = await this.pool.query<RoomAccessDbRow>(
      `SELECT ${COLUMNS} FROM chat_room_access
        WHERE agent_id = $1 AND ended_at IS NULL
        ORDER BY channel_type, chat_id, principal
        LIMIT ${MAX_LISTED}`,
      [agentId],
    );
    return rows.map(mapRow);
  }

  /**
   * Cover these people in one statement (a room may hold hundreds): a new
   * row, or a row that ended or was given by somebody else taken over by this
   * giver. Returns the rows as stored. `tx` = the step it belongs to (ADR 0482).
   */
  async cover(inputs: readonly RoomAccessInput[], tx?: Transaction): Promise<readonly RoomAccessRow[]> {
    if (inputs.length === 0) return [];
    const { rows } = await (tx?.db ?? this.pool).query<RoomAccessDbRow>(
      `INSERT INTO chat_room_access (channel_type, chat_id, scope_id, agent_id, principal, given_by, how, source)
       SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::uuid[], $5::text[], $6::text[], $7::text[], $8::text[])
       ON CONFLICT (channel_type, chat_id, agent_id, principal, source) DO UPDATE
         SET scope_id = EXCLUDED.scope_id, given_by = EXCLUDED.given_by, how = EXCLUDED.how,
             updated_at = now(), ended_at = NULL, end_reason = NULL
       RETURNING ${COLUMNS}`,
      [
        inputs.map((input) => input.channelType),
        inputs.map((input) => input.chatId),
        inputs.map((input) => input.scopeId),
        inputs.map((input) => input.agentId),
        inputs.map((input) => input.principal),
        inputs.map((input) => input.givenBy),
        inputs.map((input) => input.how),
        inputs.map((input) => sourceOf(input.how)),
      ],
    );
    return rows.map(mapRow);
  }

  /**
   * Hold the roster one source gave an agent in one chat until the step ends.
   * Replacing a roster is an upsert, a read of the open rows and an end of
   * the stale ones; a second replacement that ran beside it would not see the
   * first one's uncommitted rows and both rosters would stay open. With the
   * lock the second waits and reads what the first committed.
   */
  async lockRoster(
    place: { readonly channelType: string; readonly chatId: string },
    agentId: string,
    source: RoomAccessSource,
    tx: Transaction,
  ): Promise<void> {
    await tx.db.query(
      `SELECT pg_advisory_xact_lock(
         hashtextextended('room_access:' || $1::text || ':' || $2::text || ':' || $3::text || ':' || $4::text, 0))`,
      [place.channelType, place.chatId, agentId, source],
    );
  }

  /**
   * Does the binding of this chat name the agent? The binding's row is held
   * until the step ends (`FOR KEY SHARE`): a removal waits for the step and
   * then ends the rows it wrote, and a binding that is gone answers `false`,
   * so no row of a binding outlives it.
   */
  async bindingNames(channelType: string, channelKey: string, agentId: string, tx: Transaction): Promise<boolean> {
    const { rows } = await tx.db.query(
      `SELECT 1 FROM channel_bindings
        WHERE channel_type = $1 AND channel_key = $2 AND agent_id = $3::uuid
          FOR KEY SHARE`,
      [channelType, channelKey, agentId],
    );
    return rows.length > 0;
  }

  /**
   * End open rows in a room: of one agent (or every agent with `agentId`
   * undefined), of these people only when `principals` is given, of one
   * source only when `source` is given. Returns the rows that ended.
   */
  async endIn(
    place: RoomAccessPlace,
    agentId: string | undefined,
    reason: string,
    principals?: readonly string[],
    source?: RoomAccessSource,
    tx?: Transaction,
  ): Promise<readonly RoomAccessRow[]> {
    if (place.rooms.length === 0 || (principals !== undefined && principals.length === 0)) return [];
    const { rows } = await (tx?.db ?? this.pool).query<RoomAccessDbRow>(
      `UPDATE chat_room_access
          SET ended_at = now(), end_reason = $5, updated_at = now()
        WHERE channel_type = $1 AND (scope_id = ANY($2::text[]) OR chat_id = ANY($2::text[]))
          AND ($3::uuid IS NULL OR agent_id = $3)
          AND ($4::text[] IS NULL OR principal = ANY($4::text[]))
          AND ($6::text IS NULL OR source = $6)
          AND ended_at IS NULL
        RETURNING ${COLUMNS}`,
      [place.channelType, place.rooms, agentId ?? null, principals ?? null, reason, source ?? null],
    );
    return rows.map(mapRow);
  }

  /** The agent leaves service: every open row of it ends. */
  async endOfAgent(agentId: string, reason: string): Promise<readonly RoomAccessRow[]> {
    const { rows } = await this.pool.query<RoomAccessDbRow>(
      `UPDATE chat_room_access
          SET ended_at = now(), end_reason = $2, updated_at = now()
        WHERE agent_id = $1 AND ended_at IS NULL
        RETURNING ${COLUMNS}`,
      [agentId, reason],
    );
    return rows.map(mapRow);
  }
}

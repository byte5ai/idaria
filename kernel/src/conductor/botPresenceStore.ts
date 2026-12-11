// Which bots can be heard in a chat.
//
// WHY NOT THE ROSTER. The obvious source looks like the chat roster,
// and it is wrong: Teams' roster API (`TeamsInfo.getPagedMembers`) returns
// PEOPLE. Bots are not listed as members — the group-primitives adapter has to
// synthesise the single `self` entry from the cached reference precisely
// because the API never mentions it. Filtering that roster for bots therefore
// yields nothing, always. Observed live: a chat with four provisioned bots
// answered "partners here: none", and the agent concluded no partner existed.
//
// The real signal is `teams_chat_refs`: one row per (chat, bot),
// written when that bot sees an activity there — which includes being ADDED to
// the chat, since membership changes capture a reference too. A row means the
// bot has a handle to speak through; no row means anything it says would be
// generated and then dropped. That is exactly the question being asked.
//
// The table is kernel-owned (graph migration 0031), so reading it here is not a
// reach into plugin territory; the Teams plugin's own store documents the same
// ownership.

import type { Pool } from 'pg';

/** One chat a given bot holds a reference in — the reverse lookup. */
export interface BotPresenceChat {
  readonly chatId: string;
  /** The Bot Framework type of the chat as captured with the reference: `groupChat`,
   *  `channel`, `personal`, or null on legacy rows. */
  readonly teamsType: string | null;
  /** The chat's topic/name when the reference captured one. Group chats
   *  without a set topic carry none — the id is then the only handle. */
  readonly name: string | null;
  readonly updatedAt: Date;
  /** Lower-cased app ids of EVERY bot with a reference there (the asked-for
   *  bot included). What the administrator needs to see is who else is there. */
  readonly botAppIds: readonly string[];
}

/** Lower-cased Entra app ids of the bots with a reference in a chat. */
export interface BotPresenceStore {
  botAppIdsIn(chatId: string): Promise<readonly string[]>;
  /**
   * Which chats THIS bot can be heard in — the administrator-facing
   * reverse of {@link botAppIdsIn}. The peer-chat picker on the agent page is
   * built on it: the only chats worth offering for agent-to-agent talk are
   * the ones the agent's own bot actually holds a handle to; a typed-in id
   * for any other chat would be accepted and then never used.
   */
  chatsOf(botAppId: string): Promise<readonly BotPresenceChat[]>;
  /**
   * #2043 D8 — the chats ANY of the instance's bots holds a
   * reference in, most recently seen first. The default list of the Teams
   * target picker: what the instance already knows, without asking Graph.
   */
  recentChats(limit: number): Promise<readonly BotPresenceChat[]>;
}

export function createBotPresenceStore(pool: Pool, log?: (msg: string) => void): BotPresenceStore {
  return {
    async chatsOf(botAppId) {
      const wanted = botAppId.trim().toLowerCase();
      if (wanted.length === 0) return [];
      try {
        const { rows } = await pool.query<{
          chat_id: string;
          teams_type: string | null;
          name: string | null;
          updated_at: Date;
          bot_app_ids: string[] | null;
        }>(
          `SELECT r.chat_id,
                  r.teams_type,
                  r.ref #>> '{conversation,name}' AS name,
                  r.updated_at,
                  (SELECT array_agg(DISTINCT lower(o.bot_app_id))
                     FROM teams_chat_refs o
                    WHERE o.chat_id = r.chat_id AND o.bot_app_id <> '') AS bot_app_ids
             FROM teams_chat_refs r
            WHERE lower(r.bot_app_id) = $1
            ORDER BY r.updated_at DESC`,
          [wanted],
        );
        return rows.map((r) => ({
          chatId: r.chat_id,
          teamsType: r.teams_type,
          name: r.name && r.name.trim().length > 0 ? r.name : null,
          updatedAt: r.updated_at,
          botAppIds: (r.bot_app_ids ?? []).filter((id) => id.length > 0),
        }));
      } catch (err) {
        // Same degradation as below: no table / transient failure reads as
        // "no chat this bot is known to be in". The picker then shows the
        // empty hint instead of an error, and nothing gets enabled blindly.
        log?.(
          `[conductor] bot-chat lookup for '${wanted}' failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        return [];
      }
    },
    async recentChats(limit) {
      const bounded = Math.min(Math.max(1, Math.trunc(limit)), 1000);
      try {
        const { rows } = await pool.query<{
          chat_id: string;
          teams_type: string | null;
          name: string | null;
          updated_at: Date;
          bot_app_ids: string[] | null;
        }>(
          `SELECT chat_id,
                  (array_agg(teams_type ORDER BY updated_at DESC))[1] AS teams_type,
                  (array_agg(ref #>> '{conversation,name}' ORDER BY updated_at DESC)
                     FILTER (WHERE coalesce(ref #>> '{conversation,name}', '') <> ''))[1] AS name,
                  max(updated_at) AS updated_at,
                  array_agg(DISTINCT lower(bot_app_id)) FILTER (WHERE bot_app_id <> '') AS bot_app_ids
             FROM teams_chat_refs
            GROUP BY chat_id
            ORDER BY max(updated_at) DESC
            LIMIT $1`,
          [bounded],
        );
        return rows.map((r) => ({
          chatId: r.chat_id,
          teamsType: r.teams_type,
          name: r.name && r.name.trim().length > 0 ? r.name : null,
          updatedAt: r.updated_at,
          botAppIds: (r.bot_app_ids ?? []).filter((id) => id.length > 0),
        }));
      } catch (err) {
        log?.(
          `[conductor] recent chats lookup failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        throw err;
      }
    },
    async botAppIdsIn(chatId) {
      try {
        const { rows } = await pool.query<{ bot_app_id: string }>(
          `SELECT DISTINCT lower(bot_app_id) AS bot_app_id
             FROM teams_chat_refs
            WHERE chat_id = $1 AND bot_app_id <> ''`,
          [chatId],
        );
        return rows.map((r) => r.bot_app_id).filter((id) => id.length > 0);
      } catch (err) {
        // Missing table (a deployment that never ran 0031) or a transient
        // failure both mean "cannot prove presence". Returning empty is the
        // honest answer: it refuses a discussion rather than starting one whose
        // second voice may never arrive.
        log?.(
          `[conductor] bot-presence lookup for '${chatId}' failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        return [];
      }
    },
  };
}

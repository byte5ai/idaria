import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';

import {
  blueprintOf,
  assertBlueprintAllows,
  ConfigValidationError,
  type BotRow,
  type ConfigStore,
  type AgentRuntimeRegistry,
} from '@idaria/orchestrator';

import type { ChannelDirectoryRegistry } from '../channels/channelDirectoryRegistry.js';
import { auditActorFromRequest, type AdminAuditLog } from '../auth/adminAuditLog.js';
import type { RunInTransaction, Transaction } from '../platform/transaction.js';
import { respondModeratorRefusal } from '../platform/moderatorGuard.js';
import { endBoundRoom, giveBoundRoom, roomAccessView, type BindingRoomAccess } from './bindingRoomAccess.js';
import { answerInternalError, failedText } from './internalErrorAnswer.js';

/**
 * Administrator-facing channel dashboard (`/admin/channels`).
 *
 * Inverts the perspective of the per-Agent bindings editor: instead of
 * "this Agent attaches these bindings", show "this channel-key is handled
 * by which Agent". Administrators think in terms of "my Teams bot routes to
 * agent X", not "agent X has these cryptic keys attached"; this surface
 * matches that mental model.
 *
 *   GET    /api/v1/admin/channels             list known channels + current binding
 *   PUT    /api/v1/admin/channels/binding     set / replace a single binding
 *   DELETE /api/v1/admin/channels/binding     drop a single binding
 *
 * The directory side is read-only — it comes from each channel plugin's
 * `ChannelKeyDirectory.listKeys()` contribution. The binding side
 * mutates `channel_bindings` through the same `ConfigStore` that the
 * per-Agent editor uses, so the registry's hot-reload pipeline picks
 * the change up automatically (no separate reload trigger needed).
 *
 * ADR 0482 — a binding change is one step: the delete, the insert and the
 * `channel.binding_change` audit row commit together, so a failed insert
 * never leaves the channel unbound. The end of the room access a removed
 * binding gave is part of the step; the registry reload and the room access
 * a new binding gives run after the commit.
 */

/**
 * The provisioned-bot keys, or none.
 *
 * FEATURE-DETECTED rather than called outright. `listBots`
 * arrived with the per-bot routing fix and the store is injected here through
 * an interface every test builds its own double for; calling it blind would
 * turn "this double predates the method" into a 500 on a route that has
 * nothing to do with Teams. No method, and no rows, mean the same thing to
 * the guard below: there is no provisioned bot claiming this key.
 */
async function listBotsSafely(
  store: ConfigStore,
): Promise<readonly BotRow[]> {
  const list = (store as Partial<ConfigStore>).listBots;
  if (typeof list !== 'function') return [];
  return list.call(store);
}

const SetBindingSchema = z.object({
  channel_type: z.string().min(1).max(64),
  channel_key: z.string().min(1).max(500),
  /** null = clear the binding (route falls back to platform fallback). */
  agent_slug: z.string().min(1).max(64).nullable(),
});

const DeleteBindingSchema = z.object({
  channel_type: z.string().min(1).max(64),
  channel_key: z.string().min(1).max(500),
});

export interface AdminChannelsRouterOptions {
  readonly getConfigStore: () => ConfigStore | undefined;
  readonly getRegistry: () => AgentRuntimeRegistry | undefined;
  readonly getDirectoryRegistry: () => ChannelDirectoryRegistry | undefined;
  readonly getAudit?: () => Pick<AdminAuditLog, 'record'> | undefined;
  /** ADR-0389 item 12 — a binding gives the people of the chat the agent there. */
  readonly roomAccess?: () => BindingRoomAccess | undefined;
  /** ADR 0482 — one transaction per binding change. Absent (tests) ⇒ the
   *  step runs without one. */
  readonly transaction?: RunInTransaction;
}

interface AdminChannelDto {
  readonly channel_type: string;
  readonly channel_key: string;
  readonly label: string;
  readonly hint?: string;
  /** Member display names resolved by the channel plugin (capped there);
   *  `member_count` carries the uncapped total. Both optional. */
  readonly members?: readonly string[];
  readonly member_count?: number;
  readonly origin_plugin_id: string;
  readonly bound_agent_slug: string | null;
  /**
   * #1880 — the bound agent's state. A binding to a disabled or deleted agent
   * is still that agent's binding: the chat gets a `system` notice
   * naming it, never another agent's answer. `null` = not bound.
   */
  readonly bound_agent_status: 'enabled' | 'disabled' | 'deleted' | null;
  /** #1880 — the name the bound agent wears (a deleted one: the name it had). */
  readonly bound_agent_name: string | null;
  /** True when this row is only known from the binding table (the channel
   *  plugin no longer lists it, e.g. uninstalled / config changed). The
   *  dashboard surfaces these as "stale binding" so the administrator can
   *  decide whether to clear them. */
  readonly stale: boolean;
}

export function createAdminChannelsRouter(
  options: AdminChannelsRouterOptions,
): Router {
  const router = Router();
  const step = <T>(work: (tx: Transaction | undefined) => Promise<T>): Promise<T> =>
    options.transaction ? options.transaction(work) : work(undefined);
  /** The audit row, inside the step: a failed write rolls the binding change back. */
  const auditBinding = async (
    req: Request,
    channel: { channel_type: string; channel_key: string },
    before: string | null,
    after: string | null,
    tx: Transaction | undefined,
  ): Promise<void> => {
    const audit = options.getAudit?.();
    if (!audit) return;
    await audit.record({
      action: 'channel.binding_change',
      target: channel.channel_type + ':' + channel.channel_key,
      before: { agentId: before },
      after: { agentId: after },
      actor: auditActorFromRequest(req),
    }, tx);
  };
  /**
   * Remove the binding of a channel key as one step (ADR 0482): the delete,
   * its audit row and the end of the room access the binding gave (ADR-0389
   * item 12). Audit row and room access name the agent of the row the delete
   * removed, so a binding another request re-pointed in between is ended for
   * the agent it named last. The room-access index has reloaded when this
   * returns. Answers the removed row, `undefined` when the key had none.
   */
  const unbind = async (
    store: ConfigStore,
    req: Request,
    channel: { channel_type: string; channel_key: string },
  ): Promise<{ readonly agentId: string } | undefined> => {
    let roomReload: (() => Promise<void>) | undefined;
    const removed = await step(async (tx) => {
      roomReload = undefined;
      const row = await store.removeChannelBinding(channel.channel_type, channel.channel_key, tx);
      if (!row) return undefined;
      await auditBinding(req, channel, row.agentId, null, tx);
      roomReload = await endBoundRoom(options.roomAccess?.(), req, channel.channel_type, channel.channel_key, row.agentId, tx);
      return row;
    });
    await roomReload?.();
    return removed;
  };

  function svc(): {
    store: ConfigStore;
    registry: AgentRuntimeRegistry;
    directory: ChannelDirectoryRegistry;
  } | undefined {
    const store = options.getConfigStore();
    const registry = options.getRegistry();
    const directory = options.getDirectoryRegistry();
    if (!store || !registry || !directory) return undefined;
    return { store, registry, directory };
  }

  function unavailable(res: Response): void {
    res.status(503).json({
      error: 'management_layer_unavailable',
      message:
        'agentRuntimeRegistry / configStore / channelDirectoryRegistry not all available — DATABASE_URL must be set and the agent runtime plugin must be active.',
    });
  }

  function badRequest(res: Response, err: unknown): void {
    if (respondModeratorRefusal(res, err)) return;
    if (err instanceof ConfigValidationError) {
      res
        .status(409)
        .json({ error: 'config_validation', message: err.message });
      return;
    }
    if (err instanceof z.ZodError) {
      res.status(400).json({
        error: 'invalid_body',
        issues: err.issues.map((i) => ({
          path: i.path.join('.'),
          message: i.message,
        })),
      });
      return;
    }
    answerInternalError(res, { code: 'internal', text: failedText(res), extra: { error: 'internal' } }, err, 'admin-channels');
  }

  // ── list ────────────────────────────────────────────────────────────
  // Joins the channel-plugin directories with the current
  // `channel_bindings` table. Rows are sorted by channel_type then label.
  router.get('/', async (_req: Request, res: Response) => {
    const live = svc();
    if (!live) return unavailable(res);
    try {
      const [directoryEntries, agents, bindings, tombstones, defaultEntries] = await Promise.all([
        live.directory.listAll(),
        live.store.listAgents(),
        live.store.listChannelBindings(),
        live.store.listTombstones(),
        live.store.routing.listDefaultEntries(),
      ]);

      const agentById = new Map(agents.map((a) => [a.id, a]));
      const tombstoneById = new Map(tombstones.map((t) => [t.id, t]));
      const boundAgent = (
        agentId: string | undefined,
      ): Pick<AdminChannelDto, 'bound_agent_slug' | 'bound_agent_status' | 'bound_agent_name'> => {
        if (agentId === undefined) {
          return { bound_agent_slug: null, bound_agent_status: null, bound_agent_name: null };
        }
        const live = agentById.get(agentId);
        if (live) {
          return {
            bound_agent_slug: live.slug,
            bound_agent_status: live.status === 'enabled' ? 'enabled' : 'disabled',
            bound_agent_name: live.identityName?.trim() || live.name,
          };
        }
        const deleted = tombstoneById.get(agentId);
        return {
          bound_agent_slug: deleted?.slug ?? null,
          bound_agent_status: 'deleted',
          bound_agent_name: deleted?.name ?? null,
        };
      };
      const bindingByKey = new Map<string, { agentId: string }>();
      for (const b of bindings) {
        bindingByKey.set(`${b.channelType}:${b.channelKey}`, {
          agentId: b.agentId,
        });
      }

      const seen = new Set<string>();
      const channels: AdminChannelDto[] = directoryEntries.map((entry) => {
        const k = `${entry.channelType}:${entry.key}`;
        seen.add(k);
        const bound = bindingByKey.get(k);
        return {
          channel_type: entry.channelType,
          channel_key: entry.key,
          label: entry.label,
          ...(entry.hint !== undefined ? { hint: entry.hint } : {}),
          ...(entry.members !== undefined ? { members: entry.members } : {}),
          ...(entry.memberCount !== undefined
            ? { member_count: entry.memberCount }
            : {}),
          origin_plugin_id: entry.originPluginId,
          ...boundAgent(bound?.agentId),
          stale: false,
        };
      });

      // Surface bindings whose key is NOT in any directory — the channel
      // plugin no longer reports it (uninstalled / config drift). The
      // administrator should decide whether to clear them.
      for (const b of bindings) {
        const k = `${b.channelType}:${b.channelKey}`;
        if (seen.has(k)) continue;
        channels.push({
          channel_type: b.channelType,
          channel_key: b.channelKey,
          label: b.channelKey,
          origin_plugin_id: '',
          ...boundAgent(b.agentId),
          stale: true,
        });
      }

      // #2055 — what an unbound chat gets: the instance entry of the
      // default-agent table (`null` slug = `off`). Per-user and per-channel
      // entries are listed on the default-agents endpoint.
      const instanceEntry = defaultEntries.find(
        (e) => e.principal === null && e.channelType === null,
      );
      const instance_default_slug =
        instanceEntry?.agentId ? agentById.get(instanceEntry.agentId)?.slug ?? null : null;

      res.json({
        channels,
        agents: agents
          .filter((a) => a.status === 'enabled')
          // #2043 — `kind` rides along so the dashboard can leave
          // moderators out of the binding picker without a second request
          // (a binding to one is refused anyway).
          .map((a) => ({
            slug: a.slug,
            name: a.name,
            blueprint: blueprintOf(a),
          })),
        instance_default_slug,
        directory_types: live.directory.types(),
      });
    } catch (err) {
      badRequest(res, err);
    }
  });

  // ── set / replace one binding ───────────────────────────────────────
  router.put('/binding', async (req: Request, res: Response) => {
    const live = svc();
    if (!live) return unavailable(res);
    try {
      const body = SetBindingSchema.parse(req.body);

      if (body.agent_slug === null) {
        // The room's grants end in the step, before the reload: a reload that
        // fails must not leave them behind, since a retried clear finds no
        // binding to end them for.
        const removed = await unbind(live.store, req, body);
        await live.registry.reload();
        res.json({ ok: true, cleared: !!removed });
        return;
      }

      const target = await live.store.getAgentBySlug(body.agent_slug);
      if (!target) {
        res.status(404).json({ error: 'agent_not_found', slug: body.agent_slug });
        return;
      }
      // #2060 — never a binding to a moderator; it has its own bot or none.
      assertBlueprintAllows(target, 'channel_binding');
      // #2055 — a binding names only an agent that serves this channel
      // (availability, spec 2042 §5.3); otherwise every message there would
      // get "not available" while the screen shows the binding.
      if (target.availableChannels && !target.availableChannels.includes(body.channel_type)) {
        res.status(409).json({
          error: 'agent_not_available_in_channel',
          message: `agent '${target.slug}' is not available in channel type '${body.channel_type}'`,
          slug: target.slug,
          channel_type: body.channel_type,
        });
        return;
      }

      // A PROVISIONED BOT IS NOT A FREE CHANNEL KEY.
      //
      // Routing resolves `28:<appId>` from `agent_teams_identities` — the
      // agent the bot was provisioned FOR — and that wins over a binding.
      // So a binding pointing such a key at a different agent is a write the
      // administrator saw succeed and that changes nothing: the bot keeps
      // answering as its own agent, and the channels screen goes on showing
      // the agent they picked. Refused rather than accepted-and-ignored.
      //
      // Re-binding to the SAME agent is allowed and is a no-op by
      // construction — it agrees with the identity — so it is not worth an
      // error the administrator cannot act on.
      const identities = await listBotsSafely(live.store);
      const owner = identities.find(
        (row) =>
          row.channelType === body.channel_type &&
          row.channelKey === body.channel_key,
      );
      if (owner !== undefined && owner.agentId !== target.id) {
        const agents = await live.store.listAgents();
        const ownerSlug =
          agents.find((a) => a.id === owner.agentId)?.slug ?? null;
        res.status(409).json({
          error: 'channel_owned_by_provisioned_bot',
          message:
            `channel '${body.channel_key}' is the Teams bot provisioned for agent '${ownerSlug ?? owner.agentId}' — its identity decides the routing, so a binding to '${target.slug}' would be recorded and never take effect. Re-provision the bot for the other agent, or bind a channel that is not a provisioned bot.`,
          channel_type: body.channel_type,
          channel_key: body.channel_key,
          owned_by_agent_slug: ownerSlug,
        });
        return;
      }

      // Remove + add in one step (ADR 0482). We don't have a direct "move
      // binding" primitive in the ConfigStore; the trigger fires on each row
      // change anyway. A failed insert or audit write rolls the delete back,
      // so the channel keeps its old agent.
      //
      // The step holds the channel key, then reads the binding it replaces:
      // a concurrent change of the same key has committed by then or waits.
      // The audit row and the end of the room access name the agent of the
      // row the step removed (ADR-0389 item 12: the binding went to another
      // agent, its access there ends, with the binding change).
      let roomReload: (() => Promise<void>) | undefined;
      const changed = await step(async (tx) => {
        roomReload = undefined;
        if (tx) await live.store.lockChannelKey(body.channel_type, body.channel_key, tx);
        const current = await live.store.resolveBinding(body.channel_type, body.channel_key, tx);
        // Already this agent's: no write, no audit row.
        if (current?.agentId === target.id) return false;
        const removed = current
          ? await live.store.removeChannelBinding(body.channel_type, body.channel_key, tx)
          : undefined;
        await live.store.createChannelBinding(
          target.id,
          { channelType: body.channel_type, channelKey: body.channel_key },
          tx,
        );
        await auditBinding(req, body, removed?.agentId ?? null, target.id, tx);
        if (removed) {
          roomReload = await endBoundRoom(options.roomAccess?.(), req, body.channel_type, body.channel_key, removed.agentId, tx);
        }
        return true;
      });
      if (!changed) {
        // Idempotent re-binding to the same agent — no write, no reload.
        // ADR-0389 item 12: drawing the line again gives the roster of now.
        const roomAccess = await giveBoundRoom(options.roomAccess?.(), req, body.channel_type, body.channel_key, target);
        res.json({ ok: true, unchanged: true, ...roomAccessView(roomAccess) });
        return;
      }
      await roomReload?.();
      await live.registry.reload();
      const roomAccess = await giveBoundRoom(options.roomAccess?.(), req, body.channel_type, body.channel_key, target);
      res.json({ ok: true, bound_to: target.slug, ...roomAccessView(roomAccess) });
    } catch (err) {
      badRequest(res, err);
    }
  });

  // ── drop one binding ────────────────────────────────────────────────
  router.delete('/binding', async (req: Request, res: Response) => {
    const live = svc();
    if (!live) return unavailable(res);
    try {
      const body = DeleteBindingSchema.parse(req.body);
      await unbind(live.store, req, body);
      await live.registry.reload();
      res.json({ ok: true });
    } catch (err) {
      badRequest(res, err);
    }
  });

  return router;
}

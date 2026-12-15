// GET/PUT /api/v1/admin/agents/:slug/blueprint-settings (#2066, spec 2043
// §7) — the per-agent settings the agent's blueprint declares: for a
// moderator its default methods and reminder policy. The fields come from
// the blueprint descriptor (the blueprint plugin's manifest); the values are
// validated against them, stored on the agent row and handed to the plugin
// with the agent's profile. An unset field means the plugin's instance
// setting applies; the answer says which fields are set.

import { Router, type Request, type Response } from 'express';

import {
  blueprintOf,
  effectiveBlueprintAgentSettings,
  getBlueprint,
  validateBlueprintAgentSettings,
  type BlueprintAgentSetting,
  type BlueprintText,
} from '@idaria/orchestrator';

import { auditActorFromRequest, type AuditEntryInput } from '../auth/adminAuditLog.js';
import type { AgentBlueprintSettingsStore } from '../platform/agentBlueprintSettingsStore.js';
import type { RunInTransaction, Transaction } from '../platform/transaction.js';

export interface BlueprintSettingFieldDto {
  readonly key: string;
  readonly type: BlueprintAgentSetting['type'];
  readonly label: BlueprintText;
  readonly help: BlueprintText | null;
  readonly options: readonly { readonly value: string; readonly label: BlueprintText }[] | null;
  readonly max_items: number | null;
}

export interface BlueprintSettingsDto {
  readonly blueprint: string;
  readonly fields: readonly BlueprintSettingFieldDto[];
  /** Only the fields that are set; a missing key = the instance setting. */
  readonly values: Readonly<Record<string, unknown>>;
}

export interface AdminAgentBlueprintSettingsDeps {
  readonly getAgent: (slug: string) => Promise<{ readonly id: string; readonly blueprint?: string } | undefined>;
  readonly getStore: () => AgentBlueprintSettingsStore | undefined;
  /** `tx` = the step the audit row commits with (ADR 0482); a failure must throw. */
  readonly recordAudit?: (entry: AuditEntryInput, tx?: Transaction) => Promise<void>;
  /**
   * ADR 0482 (AUT-114) — the settings and their audit row commit together.
   * Absent (no database seam) = they are written one after the other.
   */
  readonly transaction?: RunInTransaction;
  readonly log?: (message: string) => void;
}

export function blueprintSettingFields(
  fields: readonly BlueprintAgentSetting[] | undefined,
): BlueprintSettingFieldDto[] {
  return (fields ?? []).map((f) => ({
    key: f.key,
    type: f.type,
    label: f.label,
    help: f.help ?? null,
    options: f.type === 'enum' ? f.options.map((o) => ({ value: o.value, label: o.label })) : null,
    max_items: f.type === 'number_list' ? f.maxItems : null,
  }));
}

const slugOf = (req: Request): string => {
  const raw = req.params['slug'];
  return typeof raw === 'string' ? raw : '';
};

export function createAdminAgentBlueprintSettingsRouter(deps: AdminAgentBlueprintSettingsDeps): Router {
  const router = Router();

  const load = async (
    req: Request,
    res: Response,
  ): Promise<{ agent: { id: string; blueprint?: string }; store: AgentBlueprintSettingsStore } | undefined> => {
    const store = deps.getStore();
    if (!store) {
      res.status(503).json({ error: 'blueprint_settings_unavailable', message: 'No database is configured.' });
      return undefined;
    }
    const agent = await deps.getAgent(slugOf(req));
    if (!agent) {
      res.status(404).json({ error: 'not_found' });
      return undefined;
    }
    return { agent, store };
  };

  const dto = (agent: { blueprint?: string }, stored: unknown): BlueprintSettingsDto => {
    const blueprint = blueprintOf(agent);
    const descriptor = getBlueprint(blueprint);
    return {
      blueprint,
      fields: blueprintSettingFields(descriptor?.agentSettings),
      values: effectiveBlueprintAgentSettings(descriptor, stored),
    };
  };

  router.get('/:slug/blueprint-settings', async (req: Request, res: Response) => {
    try {
      const loaded = await load(req, res);
      if (!loaded) return;
      res.json(dto(loaded.agent, await loaded.store.get(loaded.agent.id)));
    } catch (err) {
      deps.log?.(`[blueprint-settings] read failed: ${err instanceof Error ? err.message : String(err)}`);
      res.status(500).json({ error: 'internal', message: 'The settings could not be read.' });
    }
  });

  router.put('/:slug/blueprint-settings', async (req: Request, res: Response) => {
    try {
      const loaded = await load(req, res);
      if (!loaded) return;
      const { agent, store } = loaded;
      const descriptor = getBlueprint(blueprintOf(agent));
      const checked = validateBlueprintAgentSettings(descriptor, (req.body ?? {}).settings);
      if ('issues' in checked) {
        res.status(422).json({ error: 'invalid_blueprint_settings', issues: checked.issues });
        return;
      }
      // ADR 0482 — the read it diffs against, the merge and the audit row:
      // one step. An audit row that cannot be written leaves the settings
      // as they were.
      const work = async (tx: Transaction | undefined): Promise<BlueprintSettingsDto | undefined> => {
        const before = dto(agent, await store.get(agent.id, tx)).values;
        const stored = await store.merge(agent.id, checked.settings, tx);
        if (!stored) return undefined;
        const now = dto(agent, stored);
        await deps.recordAudit?.({
          actor: auditActorFromRequest(req),
          action: 'agent.blueprint_settings_change',
          target: `agent:${agent.id}`,
          before,
          after: now.values,
        }, tx);
        return now;
      };
      const after = deps.transaction ? await deps.transaction(work) : await work(undefined);
      if (!after) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      res.json(after);
    } catch (err) {
      deps.log?.(`[blueprint-settings] write failed: ${err instanceof Error ? err.message : String(err)}`);
      res.status(500).json({ error: 'internal', message: 'The settings could not be saved.' });
    }
  });

  return router;
}

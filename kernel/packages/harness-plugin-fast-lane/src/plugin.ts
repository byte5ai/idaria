import {
  DECISION_MODEL_SERVICE_NAME,
  PRIVACY_FORCE_SHIELDED_ENV_VAR,
  type DecisionModelService,
  PRIVACY_REDACT_SERVICE_NAME,
  type PluginContext,
  type PrivacyShieldService,
} from '@idaria/plugin-api';

import { assertNoRetiredConfigKey } from './retiredConfigKeys.js';
import { createFastLaneService, FAST_LANE_SERVICE } from './service.js';

/**
 * @idaria/fast-path — the deterministic fast lane, shared by every channel.
 *
 * Infrastructure of idaria itself (kind: see `manifest.yaml`). Publishes
 * `fastLane@1` (see service.ts). The chat-agent
 * wrapper of `@idaria/orchestrator` consults it for every non-canvas turn;
 * the canvas agent runtime uses its learned plan store and settings.
 */

/** Triage always runs on the cheapest tier of the active provider. */
const TRIAGE_MODEL = 'class:fast';

export interface FastLanePluginHandle {
  close(): Promise<void>;
}

export async function activate(ctx: PluginContext): Promise<FastLanePluginHandle> {
  // A retired setup key that is still stored refuses the start: read as
  // nothing, an emptied tool list would switch the fast lane back on.
  assertNoRetiredConfigKey((key) => ctx.config?.get<unknown>(key));
  ctx.log('activating fast-lane');
  const services = ctx.services as PluginContext['services'] | undefined;
  const privacyShield = (): PrivacyShieldService | undefined =>
    services?.get<PrivacyShieldService>(PRIVACY_REDACT_SERVICE_NAME);
  const toolsAccessor = ctx.tools as PluginContext['tools'] | undefined;
  const invoke = toolsAccessor?.invoke?.bind(toolsAccessor);
  const service = createFastLaneService({
    config: { get: <T>(key: string): T | undefined => ctx.config?.get<T>(key) },
    ...(ctx.llm ? { llm: ctx.llm } : {}),
    model: TRIAGE_MODEL,
    ...(invoke ? { invoke } : {}),
    // ONE tenant-wide plan file for every Agent: the plugin-wide tree, not
    // the per-Agent view (which resolves by the active turn's Agent)
    ...(ctx.memory ? { memory: ctx.memory.pluginWide ?? ctx.memory } : {}),
    privacyShield,
    privacyForced: () => process.env[PRIVACY_FORCE_SHIELDED_ENV_VAR] === 'true' && privacyShield() === undefined,
    // lazily per turn: a decision-model plugin may come up (or go) later
    decisionModel: () => services?.getOptional?.<DecisionModelService>(DECISION_MODEL_SERVICE_NAME),
    log: (m) => ctx.log(m),
  });
  ctx.log(
    `[fast-lane] ${service.enabled ? `tools: ${[...service.tools].join(',')}` : 'disabled (fast_lane_tools empty)'}; ` +
      `generic tools: ${service.genericToolsEnabled ? 'on' : 'off'}; decision model: ${service.decisionModel()?.provider ?? 'none'}; answer cache: ${service.answerCache ? 'on' : 'off'}; timezone: ${service.timeZone}; channels: ${ctx.config?.get<string>('fast_lane_channels')?.trim() || 'all'}`,
  );
  // #2637 — both files are shared by every room's turns, so they keep the
  // discretion labels of all of them. Read here, outside any turn, they
  // label no turn; read lazily by the first triage they would label that
  // turn with every room's labels. Neither load throws.
  await Promise.all([service.plans.load(), service.answerCache?.load()]);
  const dispose = ctx.services.provide(FAST_LANE_SERVICE, service);
  return {
    async close(): Promise<void> {
      ctx.log('deactivating fast-lane');
      dispose();
    },
  };
}

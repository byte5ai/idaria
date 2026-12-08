// ADR-0420 — publishes `operatorDirectSend@1` as a per-caller facade
// (ADR-0408) and keeps the send log within its 90 days.
//
// The kernel's own code gets nothing from it: a call attributed to the
// kernel has no grant, so it is `not_granted` like any plugin without one.

import {
  OPERATOR_DIRECT_SEND_SERVICE_NAME,
  perCallerService,
  type OperatorDirectSendService,
} from '@idaria/plugin-api';
import { currentAgentTurnKey, turnContext } from '@idaria/orchestrator';

import { KERNEL_SERVICE_CALLER, type ServiceRegistry } from '../../platform/serviceRegistry.js';
import { currentConductorAction } from '../../conductor/actionScope.js';
import { createOperatorDirectSendService, type OperatorDirectSendDeps } from './service.js';
import type { SendLogStore } from './sendLog.js';

/** How long a send stays in the log (ADR-0420). */
export const SEND_LOG_RETENTION_DAYS = 90;
const DAY_MS = 24 * 60 * 60_000;
/** How often the retention sweep runs. */
const RETENTION_SWEEP_INTERVAL_MS = 6 * 60 * 60_000;

/**
 * Whether the current call runs inside a model turn, by the kernel's own
 * records: an agent turn on the stack (open or ended: a timer a tool left
 * behind still belongs to its turn), or a turn scope with a turn id. A
 * Conductor action, a plugin job and a route run in neither.
 */
export function callRunsInModelTurn(): boolean {
  const agentTurn = currentAgentTurnKey();
  if (agentTurn !== undefined && agentTurn !== null) return true;
  const turnId = turnContext.current()?.turnId;
  return typeof turnId === 'string' && turnId.length > 0;
}

export type OperatorDirectSendWiringDeps = Omit<OperatorDirectSendDeps, 'inModelTurn' | 'conductorAction'>;

/**
 * Reserve the name for the kernel: no plugin may provide, wrap or replace
 * `operatorDirectSend@1` (a plugin that did would see every other plugin's
 * recipients and texts, and could send without a policy). Call before the
 * plugins are activated.
 */
export function reserveOperatorDirectSendName(serviceRegistry: ServiceRegistry): void {
  serviceRegistry.decorateOnProvide(OPERATOR_DIRECT_SEND_SERVICE_NAME, (impl) => impl, { providers: [] });
}

export function publishOperatorDirectSendService(input: {
  readonly serviceRegistry: ServiceRegistry;
  readonly deps: OperatorDirectSendWiringDeps;
}): void {
  const deps: OperatorDirectSendDeps = {
    ...input.deps,
    inModelTurn: callRunsInModelTurn,
    conductorAction: currentConductorAction,
  };
  input.serviceRegistry.provide(
    OPERATOR_DIRECT_SEND_SERVICE_NAME,
    perCallerService(
      (caller): OperatorDirectSendService =>
        // The kernel holds no grant; an empty id matches no row and no
        // declaration.
        createOperatorDirectSendService(deps, caller.pluginId === KERNEL_SERVICE_CALLER.pluginId ? '' : caller.pluginId),
    ),
  );
}

/** Delete log rows older than the retention. Never throws. */
export async function pruneSendLog(
  store: SendLogStore | undefined,
  log: (line: string) => void,
  now: Date = new Date(),
): Promise<number> {
  if (!store) return 0;
  try {
    const removed = await store.pruneDecidedBefore(new Date(now.getTime() - SEND_LOG_RETENTION_DAYS * DAY_MS));
    if (removed > 0) log(`[operator-direct-send] retention: removed ${String(removed)} send log row(s) older than ${String(SEND_LOG_RETENTION_DAYS)} days`);
    return removed;
  } catch (err) {
    log(`[operator-direct-send] retention sweep failed (retried later): ${err instanceof Error ? err.message : String(err)}`);
    return 0;
  }
}

/** Runs {@link pruneSendLog} now and every few hours; returns the stop. */
export function startSendLogRetention(store: () => SendLogStore | undefined, log: (line: string) => void): () => void {
  void pruneSendLog(store(), log);
  const timer = setInterval(() => void pruneSendLog(store(), log), RETENTION_SWEEP_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}

/**
 * ADR-0186 — the user purge of a person removes their rows of the send log.
 * The person is reached through the Teams identities of their cluster (the
 * directory anchors a person by the AAD object id, ADR-0300). Returns how
 * many rows went; throws when a read or the delete fails, so the purge
 * reports the layer as failed instead of claiming it.
 */
export interface DirectSendsOfUserInput {
  readonly idariaUserId: string;
  readonly listTeamsObjectIds: (idariaUserId: string) => Promise<readonly string[]>;
  readonly personIdsOfObjectIds: (objectIds: readonly string[]) => Promise<readonly string[]>;
  readonly sendLog: SendLogStore;
}

async function directoryPeopleOfUser(input: DirectSendsOfUserInput): Promise<readonly string[]> {
  const objectIds = await input.listTeamsObjectIds(input.idariaUserId);
  return objectIds.length === 0 ? [] : input.personIdsOfObjectIds(objectIds);
}

export async function purgeDirectSendsOfUser(input: DirectSendsOfUserInput): Promise<number> {
  const personIds = await directoryPeopleOfUser(input);
  return personIds.length === 0 ? 0 : input.sendLog.deleteForPeople(personIds);
}

/** The purge preview's count of the same rows. */
export async function countDirectSendsOfUser(input: DirectSendsOfUserInput): Promise<number> {
  const personIds = await directoryPeopleOfUser(input);
  return personIds.length === 0 ? 0 : input.sendLog.countForPeople(personIds);
}

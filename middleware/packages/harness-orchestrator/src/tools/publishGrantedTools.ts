import type { NativeTextToolHandler } from '@idaria/plugin-api';

import { checkPublishAccess, type PublishSharingDeps } from './publishAccess.js';
import { createPublishHandler, type CreatePublishHandlerOptions } from './publishTool.js';
import { createPublishRollbackHandler, type CreatePublishRollbackHandlerOptions } from './publishRollbackTool.js';
import { resolveSandboxScopeKey, sandboxScopeRefusalText } from './sandboxScopeKey.js';

/**
 * Issue #581 P3 — access-checked wrappers around P2's `createPublishHandler`/
 * `createPublishRollbackHandler`. `plugin.ts` registers THESE, always.
 *
 * The app's OWNER (the scope that published its version 1) always passes,
 * and the first publish of a fresh `appId` establishes ownership. Any other
 * scope needs a `publish:write:<appId>` grant. #2521: without a `GrantStore`
 * (`sharing` absent) the ownership rule still applies; there is just no share
 * to hold, so a non-owner is refused. Before, such a deployment registered the
 * raw handlers, and any scope could roll back or redeploy another scope's app.
 *
 * Both wrappers resolve `appId` from the raw tool input themselves — before
 * the inner handler's own zod validation runs — so a malformed call still
 * reaches the inner handler's clearer validation error rather than a
 * confusing "no appId" message from this layer. Only a call that DOES name
 * a real `appId` gets the access check; that is deliberate, not a bypass: a
 * caller who cannot even name a valid appId cannot publish/roll back
 * anything regardless of what this wrapper decides.
 */
export interface CreateGrantCheckedPublishHandlerOptions extends CreatePublishHandlerOptions {
  readonly sharing?: PublishSharingDeps;
}

export interface CreateGrantCheckedPublishRollbackHandlerOptions extends CreatePublishRollbackHandlerOptions {
  readonly sharing?: PublishSharingDeps;
}

function readAppId(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null) return undefined;
  const appId = (input as Record<string, unknown>)['appId'];
  return typeof appId === 'string' && appId.length > 0 ? appId : undefined;
}

type AccessOptions = Pick<CreateGrantCheckedPublishRollbackHandlerOptions, 'store' | 'sharing'>;

/** The refusal text, or `undefined` when the caller may write `appId`. */
async function refusalForWrite(
  toolName: 'publish' | 'publish_rollback',
  options: AccessOptions,
  appId: string,
): Promise<string | undefined> {
  const scope = resolveSandboxScopeKey();
  if (!scope.ok) return `Error: ${toolName} — refused: ${sandboxScopeRefusalText(scope.reason)}.`;
  const decision = await checkPublishAccess(
    { store: options.store, ...(options.sharing ?? {}) },
    { appId, callerScopeKey: scope.scopeKey, capability: 'write' },
  );
  if (decision.allowed) return undefined;
  const head = `Error: ${toolName} — refused: this scope does not own app '${appId}'`;
  if (options.sharing === undefined) {
    return `${head}, and this deployment has no sharing configured.`;
  }
  return `${head} and has no 'write' share grant for it (${decision.reason}).`;
}

export function createGrantCheckedPublishHandler(options: CreateGrantCheckedPublishHandlerOptions): NativeTextToolHandler {
  const inner = createPublishHandler(options);
  return async (input) => {
    const appId = readAppId(input);
    if (appId === undefined) return inner(input);
    const refusal = await refusalForWrite('publish', options, appId);
    if (refusal !== undefined) {
      return `${refusal} Ask the app's owner to share it with write access, or publish under a different appId.`;
    }
    return inner(input);
  };
}

export function createGrantCheckedPublishRollbackHandler(
  options: CreateGrantCheckedPublishRollbackHandlerOptions,
): NativeTextToolHandler {
  const inner = createPublishRollbackHandler(options);
  return async (input) => {
    const appId = readAppId(input);
    if (appId === undefined) return inner(input);
    const refusal = await refusalForWrite('publish_rollback', options, appId);
    return refusal ?? inner(input);
  };
}

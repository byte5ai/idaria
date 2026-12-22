/**
 * Plugin self-extension — the agent-in-loop auto-author tool (Theme A).
 *
 * A kernel native tool the agent MAY call when a tool result carried a
 * `[tool-limit:…]` note and it cannot finish the task because of that limit.
 * The agent supplies the plugin whose tool is limited + the extension template
 * to instantiate; the tool submits a proposal to the {@link AdminGate} as
 * `pending` — NEVER auto-approved. The escalation guard still auto-denies any
 * privilege widening, and a human administrator must approve before it takes effect.
 *
 * v1 covers the TEMPLATE path (standalone plugins exposing a `selfExtend`
 * contract — the Dynamics use case). Builder-spec plugins are extended through
 * the admin UI, which is owner-scoped (an agent turn has no administrator email).
 *
 * Registered as a kernel tool via `nativeToolRegistry.register(...)` so it is
 * offered in every agent's tool list; dispatch is the registry's generic path.
 *
 * The model must be able to tell a filed proposal from a refused one behind the
 * Privacy Shield. A filed proposal is a JSON receipt of kernel state (listed in
 * `INTERN_FIELD_EXEMPT_TOOLS`, so it must never carry the rationale or the
 * params); every refusal is an `Error:` text, which the shield redacts instead
 * of masking whole.
 */

import { TOOL_ERROR_PREFIX, type NativeToolSpec } from '@idaria/plugin-api';

import type { PluginCatalog } from '../manifestLoader.js';
import type { NotificationRouter } from '../../platform/notificationRouter.js';
import type { AdminGate } from './adminGate.js';
import type { SelfExtendRegistry } from './selfExtendRegistry.js';
import { parseTemplateProposal, type TemplateProposal } from './extensionProposal.js';

export const REQUEST_SELF_EXTENSION_TOOL = 'request_self_extension';

export interface RequestSelfExtensionToolDeps {
  gate: AdminGate;
  pluginCatalog: PluginCatalog;
  selfExtendRegistry: SelfExtendRegistry;
  notificationRouter?: NotificationRouter;
  /** Cap on concurrently-pending proposals per plugin (spam guard). Default 5. */
  maxPendingPerPlugin?: number;
  log?: (msg: string) => void;
}

/** The receipt's status: the only answer that means a proposal was filed. */
const SELF_EXTENSION_PENDING_STATUS = 'pending_approval';

/** Widenings a denial names; the audit trail keeps them all. The shield
 *  withholds a tool error that is too long to check. */
const MAX_NAMED_WIDENINGS = 10;

const refused = (reason: string): string => `${TOOL_ERROR_PREFIX} ${reason}`;

export interface KernelToolRegistration {
  name: string;
  spec: NativeToolSpec;
  promptDoc: string;
  handler: (input: unknown) => Promise<string>;
}

const PROMPT_DOC =
  `${REQUEST_SELF_EXTENSION_TOOL}: when a tool result contains a "[tool-limit:…]" ` +
  `note and you cannot complete the task because of that structural limit, you MAY ` +
  `propose an administrator-approved self-extension that lifts it. Supply targetPluginId ` +
  `(the plugin whose tool is limited), a one-line rationale, the templateId to ` +
  `instantiate (see the plugin's offered templates), and its params. The proposal ` +
  `is submitted for ADMINISTRATOR APPROVAL — it does NOT take effect immediately, and it ` +
  `is auto-denied if it would exceed the plugin's existing permissions. Do not call ` +
  `it speculatively; only when a concrete limit blocks the user's request.`;

interface ToolInput {
  targetPluginId?: unknown;
  rationale?: unknown;
  templateId?: unknown;
  params?: unknown;
}

export function createRequestSelfExtensionTool(
  deps: RequestSelfExtensionToolDeps,
): KernelToolRegistration {
  const maxPending = deps.maxPendingPerPlugin ?? 5;
  const log = deps.log ?? (() => {});

  const handler = async (raw: unknown): Promise<string> => {
    const input = (raw ?? {}) as ToolInput;
    const targetPluginId = typeof input.targetPluginId === 'string' ? input.targetPluginId : '';
    const rationale = typeof input.rationale === 'string' ? input.rationale : '';
    const templateId = typeof input.templateId === 'string' ? input.templateId : '';
    if (!targetPluginId || !rationale || !templateId) {
      return refused(`${REQUEST_SELF_EXTENSION_TOOL} needs targetPluginId, rationale and templateId.`);
    }

    const plugin = deps.pluginCatalog.get(targetPluginId)?.plugin;
    if (!plugin) {
      return refused(`No installed plugin '${targetPluginId}'.`);
    }
    if (!deps.selfExtendRegistry.has(targetPluginId)) {
      return refused(
        `Plugin '${targetPluginId}' does not support self-extension (it exposes no templates). It must be extended by an administrator instead.`,
      );
    }

    // Dedupe + rate-limit against open proposals.
    const pending = deps.gate.list({ pluginId: targetPluginId, status: 'pending' });
    const dup = pending.find(
      (r) => r.kind === 'template' && (r.proposal as TemplateProposal).templateId === templateId,
    );
    if (dup) {
      return refused(
        `A self-extension for template '${templateId}' on '${targetPluginId}' is already pending administrator review (${dup.id}). No additional proposal was created.`,
      );
    }
    if (pending.length >= maxPending) {
      return refused(
        `Too many pending self-extension proposals for '${targetPluginId}' (${pending.length}). No proposal was created; an administrator must review the existing ones first.`,
      );
    }

    let proposal: TemplateProposal;
    try {
      proposal = parseTemplateProposal({
        pluginId: targetPluginId,
        rationale,
        templateId,
        params: (input.params ?? {}) as Record<string, unknown>,
      });
    } catch {
      // The other fields were checked above; the parser's text is not for the model.
      return refused('Invalid self-extension request: params must be an object.');
    }

    const template = deps.selfExtendRegistry.getTemplate(targetPluginId, templateId);
    const record = deps.gate.submit({
      kind: 'template',
      pluginId: targetPluginId,
      plugin,
      template,
      proposal,
      submittedBy: 'agent:auto-author',
    });

    if (record.status === 'pending') {
      if (deps.notificationRouter) {
        try {
          await deps.notificationRouter.dispatch(targetPluginId, {
            title: 'Self-extension proposal pending',
            body: `An agent proposed extending ${targetPluginId} via template "${templateId}": ${rationale}`,
            deepLink: `/store/${encodeURIComponent(targetPluginId)}`,
          });
        } catch (err) {
          log(`[request_self_extension] notify failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      return JSON.stringify({
        status: SELF_EXTENSION_PENDING_STATUS,
        proposalId: record.id,
        targetPluginId,
        templateId,
        next: 'It takes effect only after an administrator approves it. Continue with what you can do now and tell the user the capability was requested.',
      });
    }

    if (record.evaluation.escalations.length === 0) {
      return refused(`Self-extension was auto-denied (${record.denialReason ?? 'invalid'}). No proposal is pending.`);
    }
    const widenings = record.evaluation.escalations.map((e) => `${e.dimension}:${e.item}`);
    const unnamed = widenings.length - MAX_NAMED_WIDENINGS;
    const named = widenings.slice(0, MAX_NAMED_WIDENINGS).join(', ') + (unnamed > 0 ? ` and ${unnamed} more` : '');
    return refused(
      `Self-extension was auto-denied (${named}). The requested capability would exceed the plugin's existing permissions, so it cannot be granted automatically; the user should raise it with an administrator.`,
    );
  };

  const spec: NativeToolSpec = {
    name: REQUEST_SELF_EXTENSION_TOOL,
    description:
      'Propose an administrator-approved self-extension for a plugin whose tool hit a ' +
      'structural limit (a "[tool-limit:…]" note).\n' +
      '\n' +
      'Call it only when such a note appeared AND that limit is what blocks the ' +
      "user's request. Not for a tool that merely returned nothing useful, not to " +
      'widen a limit you expect to hit later, and not speculatively.\n' +
      '\n' +
      'The proposal goes to a human administrator as `pending` and never takes effect ' +
      'on its own, so it does not unblock the current turn — say what is blocked ' +
      'instead of waiting. A proposal that would exceed the plugin\'s existing ' +
      'permissions is auto-denied. A plugin that offers no templates cannot be ' +
      'extended this way at all and must be extended by an administrator.\n' +
      '\n' +
      `Only a result with status \`${SELF_EXTENSION_PENDING_STATUS}\` means a proposal was filed. ` +
      'After any other result tell the user the reason, and do not say that a request was submitted.',
    input_schema: {
      type: 'object',
      properties: {
        targetPluginId: { type: 'string', description: 'Plugin whose tool is limited.' },
        rationale: { type: 'string', description: 'One line: which limit, why the extension is needed.' },
        templateId: { type: 'string', description: 'Extension template offered by the plugin.' },
        params: { type: 'object', description: 'Params for the template.' },
      },
      required: ['targetPluginId', 'rationale', 'templateId'],
    },
  };

  return { name: REQUEST_SELF_EXTENSION_TOOL, spec, promptDoc: PROMPT_DOC, handler };
}

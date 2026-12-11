import { isInstallableKind, type PluginKind } from '../api/admin-v1.js';
import { retiredKindUploadMessage, type RetiredKindManifest } from './retiredPluginKinds.js';

/**
 * Spec 2042 §5.10, ADR-0014 — the agent/plugin boundary, checked when a
 * package enters the instance (upload, Hub download, install).
 *
 * Only agents are actors. A plugin delivers capabilities, a channel, a model,
 * an archetype, a system function or agent templates; it never has an identity,
 * a speaker or a personality of its own. A manifest that declares one is
 * refused, and so is a package of the retired kind `agent` (criterion 15).
 *
 * Allowed on purpose:
 *   - an `agent_templates:` block (and kind `agent-template`): identity and
 *     personality there are inactive metadata the administrator turns into an
 *     agent;
 *   - a channel plugin transporting several agents' bots: the identities are
 *     the kernel's, the plugin only carries messages;
 *   - `playbook:` — when to use a capability, read by the calling agent.
 *
 * Checked at ingest only, never when the catalog loads at boot: a package
 * installed before the boundary existed keeps running until its migrated
 * version replaces it (expand step of the plugin release train).
 */

export type BoundaryViolationCode =
  | 'package.retired_kind'
  | 'package.identity_declared';

export interface BoundaryViolation {
  readonly code: BoundaryViolationCode;
  readonly message: string;
  /** Where in the manifest, e.g. `speaker`, `skills[0]`, `AGENT.md`. */
  readonly field: string;
  /** What the client needs to say it in the administrator's locale. */
  readonly params: Readonly<Record<string, string>>;
}

export interface BoundaryCheckInput {
  readonly pluginId: string;
  readonly kind: PluginKind;
  /** The parsed manifest document. */
  readonly manifest: unknown;
  /** Whether the package root holds an `AGENT.md` / `agent.md` (the identity
   *  file of the retired agent plugins). */
  readonly hasAgentMd: boolean;
}

/** Manifest keys that give a package an identity or a voice of its own.
 *  `persona` is the word plugins used before ADR 0461; it stays in the list
 *  so that an old manifest is still refused. `agent_templates[].personality`
 *  is another path and is allowed. */
const IDENTITY_KEYS = ['persona', 'speaker', 'personality', 'system_prompt'] as const;

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

/**
 * The first boundary violation of a package, or `undefined` when it may
 * enter. Pure, so every rule is asserted directly in tests.
 */
export function checkPluginBoundary(input: BoundaryCheckInput): BoundaryViolation | undefined {
  // The contract step (S3b): the retired kind `agent` never enters, not even
  // as an update of a package installed under it. Its successor is a
  // capability (`tool`/`integration`) plus an agent built in the Agent
  // Builder. A kind that is gone altogether never gets here: its manifest is
  // rejected by the loader and refused by `retiredKindViolation` below.
  if (!isInstallableKind(input.kind)) {
    return {
      code: 'package.retired_kind',
      field: 'identity.kind',
      params: { pluginId: input.pluginId, kind: input.kind },
      message:
        "kind 'agent' is retired: a plugin delivers capabilities and may ship agent templates, never an agent of its own (spec 2042 §5.10)",
    };
  }

  const doc = asRecord(input.manifest) ?? {};
  const identity = asRecord(doc['identity']) ?? {};
  for (const key of IDENTITY_KEYS) {
    if (doc[key] !== undefined && doc[key] !== null) return identityViolation(input.pluginId, key);
    if (identity[key] !== undefined && identity[key] !== null) return identityViolation(input.pluginId, `identity.${key}`);
  }
  // `prompt_partial` skills are the role-and-tone prompt of a model loop of
  // the plugin's own: the identity of the retired agent plugins.
  const skills = Array.isArray(doc['skills']) ? doc['skills'] : [];
  for (const [i, s] of skills.entries()) {
    if (asRecord(s)?.['kind'] === 'prompt_partial') return identityViolation(input.pluginId, `skills[${String(i)}]`);
  }
  if (input.hasAgentMd && input.kind !== 'agent-template') {
    return identityViolation(input.pluginId, 'AGENT.md');
  }
  return undefined;
}

/**
 * ADR 0458 — the refusal of a package whose manifest declares a kind that is
 * gone. Same code as the retired kind `agent`; the message names the kinds to
 * declare instead. Built from what the loader kept of the rejected manifest.
 */
export function retiredKindViolation(retired: RetiredKindManifest): BoundaryViolation {
  return {
    code: 'package.retired_kind',
    field: 'identity.kind',
    params: { pluginId: retired.pluginId, kind: retired.kind },
    message: retiredKindUploadMessage(retired),
  };
}

function identityViolation(id: string, where: string): BoundaryViolation {
  return {
    code: 'package.identity_declared',
    field: where,
    params: { pluginId: id, field: where },
    message: `a plugin has no identity, speaker or personality of its own ('${where}'); identity and personality belong to an agent, or to an agent template as inactive presets (spec 2042 §5.10)`,
  };
}

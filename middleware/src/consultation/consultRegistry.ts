/**
 * What the consultation broker reads of the agent registry (structural, for
 * tests), and the two small readings of an entry the broker and the team
 * rules (`teamConsultation.ts`) share.
 */

import type { AgentSpeaker } from '@idaria/plugin-api';
import type { ChatTurnInput, SemanticAnswer } from '@idaria/channel-sdk';
import { speakerFor } from '@idaria/orchestrator';

/** What the broker needs of a registry entry (structural, for tests). */
export interface ConsultRegistryEntry {
  readonly agent: {
    readonly id: string;
    readonly slug: string;
    readonly name: string;
    readonly status?: string;
    readonly archetype?: string;
    readonly identityName?: string | null;
    readonly identityShortDescription?: string | null;
    readonly identityLanguage?: string | null;
    readonly avatarEtag?: string | null;
  };
  readonly plugins: ReadonlyArray<{ readonly pluginId: string; readonly enabled: boolean }>;
  readonly built: {
    readonly bundle: { readonly agent: { chat(input: ChatTurnInput): Promise<SemanticAnswer> } };
  };
}

export interface ConsultRegistry {
  get(slug: string): ConsultRegistryEntry | undefined;
  /** ADR-0366 — the instance default agent, which holds only the base modules. */
  instanceDefaultSlug?(): string | undefined;
}

/** As routing stamps it, avatar included: the web chat shows B as its own identity. */
export function speakerOf({ agent }: ConsultRegistryEntry): AgentSpeaker {
  return speakerFor({ ...agent, identityName: agent.identityName ?? null, avatarEtag: agent.avatarEtag ?? null });
}

/** Plugin ids an agent holds an enabled grant for. */
export function grantedSystems(entry: ConsultRegistryEntry): Set<string> {
  return new Set(entry.plugins.filter((p) => p.enabled).map((p) => p.pluginId));
}

/** What an agent holds for the flow rule: its grants and the base modules. */
export function heldSystems(
  entry: ConsultRegistryEntry,
  baseModuleSystems: (() => ReadonlySet<string>) | undefined,
): Set<string> {
  return new Set([...grantedSystems(entry), ...(baseModuleSystems?.() ?? [])]);
}

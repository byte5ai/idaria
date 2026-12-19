/**
 * #2045 — the speaker of an agent, stamped from routing (spec 2042 INV-4):
 * its id, slug, the name it wears and, when it has one, its avatar.
 */

import type { AgentSpeaker } from '@idaria/plugin-api';

import type { AgentRow } from '../registry/configStore.js';

/** The same-origin path the administrator API serves an agent's avatar under. */
export function agentAvatarUrl(slug: string, etag: string): string {
  return `/api/v1/admin/agents/${encodeURIComponent(slug)}/identity/avatar?v=${encodeURIComponent(etag)}`;
}

/**
 * The one name an agent goes by: the display name of its identity profile,
 * else its registry name. The speaker stamp, the system prompt, the AI
 * disclosure and the colleague list all read it here, so an agent never
 * introduces itself under another name than the one shown above its answers.
 */
export function agentDisplayName(agent: Pick<AgentRow, 'name' | 'identityName'>): string {
  return agent.identityName?.trim() || agent.name.trim();
}

export function speakerFor(
  agent: Pick<AgentRow, 'id' | 'slug' | 'name' | 'identityName' | 'avatarEtag'>,
): AgentSpeaker {
  return {
    kind: 'agent',
    agentId: agent.id,
    slug: agent.slug,
    displayName: agentDisplayName(agent),
    ...(agent.avatarEtag ? { avatarUrl: agentAvatarUrl(agent.slug, agent.avatarEtag) } : {}),
  };
}

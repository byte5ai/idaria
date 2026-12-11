import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { BLUEPRINT_ADDITIONS, BLUEPRINT_REQUIREMENTS } from '@idaria/orchestrator';
import { PERSON_IDENTITY_FORMS } from '@idaria/plugin-api';

import { MIDDLEWARE, vocabularyGuardTests } from './_helpers/identifierVocabularyGuard.js';

// An agent's own account on a channel is its `bot` in code (glossary of
// 2026-12-08). Before, the code said "channel identity" and "own identity"
// for it: `agent_channel_identities`, `ChannelIdentityRow`,
// `listChannelIdentities`, `own_channel_identity`, `asOwnIdentity`,
// `/channel-identities`. The cut was hard, so this guard fails when one of
// those names comes back.
//
// "Channel identity" has a second meaning that stays: a PERSON's account on a
// channel (graph node type `ChannelIdentity`, `resolveOrCreateChannelIdentity`,
// `channelIdentityLinks`, the form `channel_identity` of a person's data). The
// rules below name only what the agent side ever had; the frozen names of the
// person side are pinned at the end of this file.
//
// Not renamed, and named in the upgrade notes as a later step: the channel
// SDK's provider contract (`AgentIdentityProvider`, `registerAgentIdentityProvider`),
// the Teams provisioning tables (`agent_teams_identities`) and the outcome
// code `no_identity`.

const RULES = [
  { name: 'bot table or store', pattern: /agent_channel_identit|[aA]gentChannelIdentit/ },
  { name: 'bot row or view type', pattern: /\bChannelIdentity(?:Row|View|Channel|Overview)\b/ },
  {
    name: 'bot list or lookup',
    pattern: /\b(?:list(?:Other)?ChannelIdentities(?:Safely)?|releaseChannelIdentities|ownChannelIdentities|channelIdentityFor|channelIdentities)\b/,
  },
  { name: 'registry method', pattern: /\b(?:identityForChannel|channelTypesWithIdentity|listTeamsIdentities)\b/ },
  { name: 'own identity', pattern: /own[-_]identity|[oO]wnIdentity|own[-_ ]channel[-_ ]identit/i },
  { name: 'bot route', pattern: /\/channel-identities/ },
  {
    name: 'error code',
    pattern: /channel_identity_release_failed|agent_identities_unavailable|agent_has_identity|(?<![A-Za-z_])identity_not_found/,
  },
  { name: 'audit action', pattern: /agent\.channel_identity\./ },
  { name: 'test file', pattern: /configStoreChannelIdentities|channelIdentityRouting/ },
];

describe('an agent\'s channel account is spelled bot', () => {
  vocabularyGuardTests({
    self: 'test/botVocabularyGuard.test.ts',
    rules: RULES,
    hint: 'say bot (agent_bots, BotRow, listBots, own_bot, asOwnBot), or add a false friend to the allow-list with its reason',
    allowed: {
      // History: applied migration files are never edited; 0105 created the
      // table and 0158 names the old objects to rename them.
      'migrations/0105_agent_channel_identities.sql': 'the applied file that created the table',
      'migrations/0158_bot_sign_in_mode_acknowledgement.sql': 'names the old objects to rename them',
      'migrations/0068_conversation_messages.sql': 'a comment of an applied file',
      'packages/plugin-api/CHANGELOG.md': 'published entries name the API as it was',
      // The cut itself: code and tests that name the retired spelling to refuse or migrate it.
      'src/platform/kernelSqlRelations.ts': 'the old relation name stays protected from plugin SQL',
      'test/retiredManifestNames.test.ts': 'feeds manifests with the retired words in to prove they are refused by name',
      'test/botSignInModeAcknowledgementMigration.pg.test.ts': 'seeds the old-shaped table for migration 0158',
      'test/agentBots.pg.test.ts': 'reads the applied file 0105 by its name',
      'test/rebrand/renamedTableLocations.test.ts': 'pins that the rebrand instance migration lists each renamed table under its old and its new name',
    },
    old: [
      'SELECT agent_id FROM agent_channel_identities WHERE channel_type = $1',
      "import { createAgentChannelIdentityStore } from './agentChannelIdentityStore.js';",
      'const rows: readonly ChannelIdentityRow[] = await store.listChannelIdentities();',
      'const own = registry.channelIdentityFor(slug, channelType);',
      'snapshot({ channelIdentities: PROVISIONED })',
      'const owner = registry.identityForChannel(channelType, channelKey);',
      "requires: ['own_channel_identity'],",
      "adds: ['own_identity_send'],",
      'own_identity_channels: [...types].sort(),',
      'ownIdentityChannelTypes: readonly string[];',
      'asOwnIdentity?: boolean;',
      "router.get('/:slug/channel-identities', handler);",
      "res.status(502).json({ error: 'channel_identity_release_failed' });",
      "return refusal(404, 'identity_not_found', 'none');",
      "action: 'agent.channel_identity.set',",
      '// an own-identity send resolves the bot',
    ],
    friends: [
      'const identity = await kg.resolveOrCreateChannelIdentity({ channelKind, channelUserId });',
      "type NodeType = 'User' | 'ChannelIdentity';",
      'const links = core.channelIdentityLinks;',
      "action: 'channel_identity.link',",
      "target: `channel_identity:${channelKind}:${channelUserId}`,",
      "export type UserSelectorVia = 'idaria_user_id' | 'account_id' | 'channel_identity' | 'unresolved';",
      'const identities = await kg.listUserChannelIdentities(cluster);',
      'actorChannelIdentityId: string | null;',
      "res.status(404).json({ error: 'teams_identity_not_found' });",
      "error: 'agent_identity_unavailable',",
      'SELECT * FROM agent_teams_identities WHERE agent_id = $1',
      'core.registerAgentIdentityProvider?.(provider);',
      "code: 'no_identity',",
      'const bot = registry.botFor(slug, channelType);',
      "requires: ['own_bot'],",
      '// The account keeps its own identity.',
    ],
  });

  it('frozen: the person side keeps the words channel identity', () => {
    // A person's account on a channel is not a bot. Its graph node type, its
    // resolver and its data form keep their names (stored node rows, external
    // ids and plugin declarations carry them).
    assert.ok((PERSON_IDENTITY_FORMS as readonly string[]).includes('channel_identity'));
    const graph = readFileSync(join(MIDDLEWARE, 'packages/plugin-api/src/knowledgeGraph.ts'), 'utf8');
    assert.match(graph, /\| 'ChannelIdentity'/);
    assert.match(graph, /resolveOrCreateChannelIdentity/);
    const sdk = readFileSync(join(MIDDLEWARE, 'packages/harness-channel-sdk/src/index.ts'), 'utf8');
    assert.match(sdk, /ChannelIdentityLinks/);
  });

  it('the manifest words are the bot words', () => {
    assert.deepEqual([...BLUEPRINT_REQUIREMENTS], ['own_bot']);
    assert.ok((BLUEPRINT_ADDITIONS as readonly string[]).includes('own_bot_send'));
  });
});

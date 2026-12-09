/**
 * ADR 0446 — one source for the Teams attachment prefix: the plugin's setup
 * field, else `TEAMS_ATTACHMENT_KEY_PREFIX`; read per call.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  currentKeyPrefix,
  TEAMS_CHANNEL_PLUGIN_ID,
  teamsAttachmentKeyPrefixReader,
} from '../src/platform/teamsAttachmentKeyPrefix.js';

describe('ADR 0446 · Teams attachment key prefix', () => {
  it('reads the setup field, else the environment, per call', () => {
    const config: Record<string, unknown> = {};
    const installed = { get: (id: string) => (id === TEAMS_CHANNEL_PLUGIN_ID ? { config } : undefined) };
    const read = teamsAttachmentKeyPrefixReader(installed, 'teams-attachments');
    assert.equal(read(), 'teams-attachments');
    config['teams_attachment_key_prefix'] = ' tenant-a/teams ';
    assert.equal(read(), 'tenant-a/teams');
    config['teams_attachment_key_prefix'] = '   ';
    assert.equal(read(), 'teams-attachments');
  });

  it('falls back to the environment when the plugin is not installed', () => {
    const read = teamsAttachmentKeyPrefixReader({ get: () => undefined }, 'from-env');
    assert.equal(read(), 'from-env');
  });

  it('a value or a reader is read now', () => {
    assert.equal(currentKeyPrefix('x'), 'x');
    assert.equal(currentKeyPrefix(() => 'y'), 'y');
  });
});

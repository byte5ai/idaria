/**
 * ADR-0406 — the kernel's bound on failure text a channel plugin hands it:
 * one line, 300 characters, withheld when exception-shaped, a throw never
 * quoted, and a withheld text logged without the text.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { ConversationRoster, ConversationRosterProvider, PeopleDirectoryProvider } from '@idaria/channel-sdk';

import {
  CHANNEL_ERROR_TEXT_MAX,
  boundChannelErrorCode,
  boundChannelErrorText,
  boundUnreachableOutcome,
  thrownChannelErrorText,
} from '../src/channels/channelErrorText.js';
import { PeopleDirectoryRegistry } from '../src/channels/peopleDirectoryRegistry.js';
import { ConversationRosterRegistry } from '../src/channels/rosterRegistry.js';

const SOURCE = { channelType: 'teams', operation: 'conversation send' };
const MARKER = 'sk-MARKER-4711';

describe('channel error text bound (ADR-0406)', () => {
  it('passes a short plugin sentence unchanged', () => {
    assert.equal(boundChannelErrorText('the bot is not in this chat (HTTP 403)', 'forbidden', SOURCE), 'the bot is not in this chat (HTTP 403)');
  });

  it('makes one line and cuts at the limit', () => {
    const out = boundChannelErrorText(`a\n  b\t${'c'.repeat(500)}`, 'x', SOURCE);
    assert.equal(out.length, CHANNEL_ERROR_TEXT_MAX);
    assert.ok(out.startsWith('a b c'));
    assert.ok(out.endsWith('…'));
  });

  it('withholds an exception-shaped text and logs without it', () => {
    const lines: string[] = [];
    const out = boundChannelErrorText(
      `{"error":{"message":"token ${MARKER}"}}`,
      'platform_error',
      SOURCE,
      (line) => lines.push(line),
    );
    assert.equal(out, 'the channel reported platform_error');
    assert.equal(lines.length, 1);
    assert.ok(!lines[0]!.includes(MARKER));
    assert.match(lines[0]!, /teams.*conversation send.*platform_error/);
    assert.equal(
      boundChannelErrorText(`Error: boom ${MARKER}\n    at send (/app/dist/send.js:10:5)`, 'x', SOURCE),
      'the channel reported x',
    );
  });

  it('answers a missing text with the code', () => {
    assert.equal(boundChannelErrorText(undefined, 'not_found', SOURCE), 'the channel reported not_found');
    assert.equal(boundChannelErrorText('   ', 'not_found', SOURCE), 'the channel reported not_found');
  });

  it('keeps identifier codes and replaces prose', () => {
    assert.equal(boundChannelErrorCode('rate_limited'), 'rate_limited');
    assert.equal(boundChannelErrorCode('graph.forbidden'), 'graph.forbidden');
    assert.equal(boundChannelErrorCode(`Bearer ${MARKER} rejected`), 'channel_error');
    assert.equal(boundChannelErrorCode(42), 'channel_error');
    assert.equal(boundChannelErrorCode('x'.repeat(80)), 'channel_error');
  });

  it('bounds only unreachable outcomes', () => {
    const delivered = { outcome: 'delivered', messageId: 'm1' } as const;
    assert.equal(boundUnreachableOutcome(delivered, SOURCE), delivered);
    assert.deepEqual(
      boundUnreachableOutcome({ outcome: 'unreachable', code: 'forbidden', message: `{"token":"${MARKER}"}` }, SOURCE),
      { outcome: 'unreachable', code: 'forbidden', message: 'the channel reported forbidden' },
    );
  });

  it('never quotes a throw, and logs it', () => {
    const lines: string[] = [];
    const out = thrownChannelErrorText(new Error(`ECONNRESET ${MARKER}`), SOURCE, (line) => lines.push(line));
    assert.ok(!out.includes(MARKER));
    assert.match(out, /the 'teams' channel plugin failed \(conversation send\)/);
    assert.ok(lines[0]!.includes(MARKER), 'the server log keeps the original');
  });

  it('the roster registry bounds statusDetail and statusCode for every reader', async () => {
    const registry = new ConversationRosterRegistry();
    let next: ConversationRoster = {
      participants: [],
      status: 'unknown',
      statusCode: 'forbidden',
      statusDetail: `{"error":"Authorization_RequestDenied","token":"${MARKER}"}`,
    } as ConversationRoster;
    const provider = { channelType: 'teams', getRoster: async () => next } as unknown as ConversationRosterProvider;
    registry.register('teams-plugin', provider);
    const roster = await registry.getRoster('teams', 'c1');
    assert.equal(roster?.statusDetail, 'the channel reported forbidden');
    assert.equal(roster?.statusCode, 'forbidden');
    next = { participants: [], status: 'partial', statusDetail: 'paged read stopped at 500 (HTTP 429)' } as ConversationRoster;
    assert.equal((await registry.getRoster('teams', 'c1'))?.statusDetail, 'paged read stopped at 500 (HTTP 429)');
  });

  it('the people directory never quotes a throwing or exception-shaped source', async () => {
    const registry = new PeopleDirectoryRegistry();
    registry.register('teams-plugin', {
      channelType: 'teams',
      search: async () => {
        throw new Error(`graph said ${MARKER}`);
      },
    } as unknown as PeopleDirectoryProvider);
    registry.register('slack-plugin', {
      channelType: 'slack',
      search: async () => ({ outcome: 'unavailable', code: 'source_error', message: `{"ok":false,"error":"${MARKER}"}` }),
    } as unknown as PeopleDirectoryProvider);
    const result = await registry.search('ann', { limit: 5 });
    const text = JSON.stringify(result);
    assert.ok(!text.includes(MARKER), text);
    assert.equal(result.partial, true);
  });
});

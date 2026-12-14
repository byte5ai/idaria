/**
 * #1753 (ADR-0323) — deleting a web chat or a routine removes its graph
 * history under every agent, after its transcripts; other chats and
 * shared nodes stay.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { InMemoryKnowledgeGraph } from '@idaria/knowledge-graph-inmemory';
import { InMemoryMemoryStore } from '@idaria/memory';
import { graphScopeFor, graphScopeKeysFor } from '@idaria/orchestrator';
import { matchesChatScope } from '@idaria/plugin-api';

import {
  purgeChatGraph,
  purgeChatRecords,
} from '../src/plugins/routines/sessionTranscripts.js';
import { seedChatHistoryTurn } from './_helpers/chatFixture.js';

const TENANT = 'default';

describe('#1753 — chat scope keys', () => {
  it('match a bare key and any agent’s qualified key, not a longer key', () => {
    assert.equal(matchesChatScope('chat-1', ['chat-1']), true);
    assert.equal(matchesChatScope('hr::chat-1', ['chat-1']), true);
    assert.equal(matchesChatScope('hr::xchat-1', ['chat-1']), false);
    assert.equal(matchesChatScope('chat-10', ['chat-1']), false);
  });

  it('cover the key graphScopeFor writes, for a web chat and a routine', () => {
    for (const raw of ['3f2a-Chat_ID', 'routine:7b0e']) {
      const keys = graphScopeKeysFor(raw);
      assert.ok(matchesChatScope(graphScopeFor('hr', raw), keys), raw);
      assert.ok(keys.every((k) => !k.includes(':')), 'keys never hold a colon');
    }
    assert.deepEqual(graphScopeKeysFor('  '), []);
  });
});

describe('#1753 — purge on delete', () => {
  async function seeded(): Promise<InMemoryKnowledgeGraph> {
    const kg = new InMemoryKnowledgeGraph();
    await seedChatHistoryTurn(kg, { scope: graphScopeFor('hr', 'routine:r1'), time: '2026-10-01T10:00:00Z', tag: 'r1' });
    await seedChatHistoryTurn(kg, { scope: graphScopeFor('default', 'routine:r1'), time: '2026-10-01T10:05:00Z', tag: 'r1b' });
    await seedChatHistoryTurn(kg, { scope: graphScopeFor('hr', 'routine:r2'), time: '2026-10-01T11:00:00Z', tag: 'r2' });
    return kg;
  }

  it('removes the routine’s turns under every agent, keeps the other routine', async () => {
    const kg = await seeded();
    const before = (await kg.countChatHistory({ tenantId: TENANT })).count;
    const deleted = await purgeChatGraph(kg, TENANT, 'routine:r1');
    assert.ok(deleted !== undefined && deleted > 0);
    const after = (await kg.countChatHistory({ tenantId: TENANT })).count;
    assert.equal(before - after, deleted);
    const left = await kg.countChatHistory({
      tenantId: TENANT,
      chatScopes: graphScopeKeysFor('routine:r2'),
    });
    assert.ok(left.count > 0, 'routine r2 keeps its history');
  });

  it('transcripts first, then the graph; a graph without purge is reported, not thrown', async () => {
    const inner = new InMemoryMemoryStore();
    await inner.writeFile('/memories/sessions/routine-r1/2026-10-01.md', '# t');
    const calls: string[] = [];
    const store = {
      directoryExists: (p: string) => inner.directoryExists(p),
      delete: async (p: string) => {
        calls.push(`delete ${p}`);
        await inner.delete(p);
      },
    };
    await purgeChatRecords(
      {
        store,
        graph: () => {
          calls.push('graph');
          return {};
        },
        tenantId: TENANT,
      },
      'routine:r1',
    );
    assert.deepEqual(calls, ['delete /memories/sessions/routine-r1', 'graph']);
    assert.equal(await purgeChatGraph({}, TENANT, 'routine:r1'), undefined);
  });

  it('an id with upper-case letters never reaches another chat’s folded key', async () => {
    const kg = new InMemoryKnowledgeGraph();
    const victim = '3f2a0000-0000-4000-8000-00000000abcd';
    await seedChatHistoryTurn(kg, { scope: graphScopeFor('hr', victim), time: '2026-10-01T10:00:00Z', tag: 'v' });
    const inner = new InMemoryMemoryStore();
    await inner.writeFile(`/memories/sessions/${victim}/2026-10-01.md`, '# t');
    const before = (await kg.countChatHistory({ tenantId: TENANT })).count;
    await purgeChatRecords(
      { store: inner, graph: () => kg, tenantId: TENANT },
      victim.toUpperCase(),
    );
    assert.equal((await kg.countChatHistory({ tenantId: TENANT })).count, before);
    assert.equal(await inner.directoryExists(`/memories/sessions/${victim}`), true);
  });

  it('a failing graph purge is logged, not thrown', async () => {
    await purgeChatRecords(
      {
        store: new InMemoryMemoryStore(),
        graph: () => ({
          purgeChatHistory: () => Promise.reject(new Error('db down')),
        }),
        tenantId: TENANT,
      },
      'routine:r9',
    );
  });

  it('a chat delete takes only the deleting person’s turns of that key (client-chosen id)', async () => {
    const kg = new InMemoryKnowledgeGraph();
    const chatId = '3f2a0000-0000-4000-8000-0000000000aa';
    const OWNER = '7f1b8a52-0000-4000-8000-0000000000a1';
    const OTHER = '7f1b8a52-0000-4000-8000-0000000000b2';
    await seedChatHistoryTurn(kg, { scope: graphScopeFor('hr', chatId), time: '2026-10-01T10:00:00Z', userId: OWNER, tag: 'mine' });
    // Another chat whose graph key collides with the chat id.
    await seedChatHistoryTurn(kg, { scope: graphScopeFor('hr', chatId), time: '2026-10-01T11:00:00Z', userId: OTHER, tag: 'theirs' });
    const deps = { store: new InMemoryMemoryStore(), graph: () => kg, tenantId: TENANT };
    await purgeChatRecords(deps, chatId, { userId: OWNER });
    const left = await kg.countChatHistory({ tenantId: TENANT, chatScopes: [chatId] });
    assert.ok(left.count > 0, 'the other person’s turns stay');
    assert.equal(
      (await kg.countChatHistory({ tenantId: TENANT, chatScopes: [chatId], userId: OWNER })).count,
      0,
      'the owner’s turns are gone',
    );
    const before = left.count;
    await purgeChatRecords(deps, chatId, { userId: undefined });
    assert.equal(
      (await kg.countChatHistory({ tenantId: TENANT, chatScopes: [chatId] })).count,
      before,
      'without an idaria user id nothing is purged from the graph',
    );
  });
});

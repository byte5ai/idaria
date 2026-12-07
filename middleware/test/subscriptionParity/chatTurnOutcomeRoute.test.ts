/**
 * OM-100b — what the chat routes record about the turn they just ran.
 *
 * The subtle half is the streaming route: neither runtime THROWS for a failed
 * turn. `CliChatAgent.chatStream` and `Orchestrator.chatStream` both report a
 * failure by yielding an `error` event and then completing normally, so a
 * handler that records success whenever the generator drains would have marked
 * every dead turn of the round-5 beta as a success — the exact false green
 * this signal exists to remove.
 */
import { strict as assert } from 'node:assert';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

import express from 'express';

import type {
  ChatAgent,
  ChatStreamEvent,
  ChatTurnInput,
  ChatTurnResult,
} from '@idaria/orchestrator';

import { ChatTurnError } from '@idaria/channel-sdk';

import { createChatRouter } from '../../src/routes/chat.js';
import { routeTurnFrom } from '../_helpers/webRouteTurn.js';
import {
  getLastTurnOutcome,
  resetLastTurnOutcome,
} from '../../src/platform/lastTurnOutcome.js';
import { listenLoopback } from '../_helpers/listenLoopback.js';

const SLUG = 'general';

/** What the fake agent should do on the next turn. */
let behaviour: 'ok' | 'stream_error' | 'degraded_done' | 'throw' | 'turn_error' = 'ok';

function scriptedChatAgent(): ChatAgent {
  return {
    chat: (_input: ChatTurnInput): Promise<ChatTurnResult> => {
      if (behaviour === 'throw') {
        return Promise.reject(new Error('CLI timed out after 600000ms without finishing'));
      }
      if (behaviour === 'turn_error') {
        return Promise.reject(
          new ChatTurnError({ correlationId: 'c-404', stage: 'model', cause: new Error('upstream 529 at https://x.internal') }),
        );
      }
      if (behaviour === 'degraded_done') {
        // ADR-0404 — the non-stream sibling of the degraded `done`.
        return Promise.resolve({
          text: 'Dieser Turn wurde nicht abgeschlossen.',
          degraded: true,
          committedTools: ['manage_widget'],
          correlationId: 'c-1094',
        } as unknown as ChatTurnResult);
      }
      return Promise.resolve({ kind: 'message', text: 'ok' } as unknown as ChatTurnResult);
    },
    chatStream: async function* (): AsyncGenerator<ChatStreamEvent> {
      if (behaviour === 'throw') {
        throw new Error('transport died');
      }
      if (behaviour === 'stream_error') {
        yield {
          type: 'error',
          message: 'CLI timed out after 600000ms without finishing',
        } as unknown as ChatStreamEvent;
        return;
      }
      if (behaviour === 'degraded_done') {
        // #1094 — a tool committed, then the turn threw. The terminal event is
        // `done` (#506), but it is marked degraded and carries the cause.
        yield {
          type: 'done',
          answer: 'Dieser Turn wurde nicht abgeschlossen.',
          toolCalls: 1,
          iterations: 2,
          degraded: true,
          committedTools: ['manage_widget'],
          correlationId: 'c-1094',
          runTrace: { status: 'error', error: 'boom: provider hard-failed' },
        } as unknown as ChatStreamEvent;
        return;
      }
      yield { type: 'text_delta', text: 'ok' } as unknown as ChatStreamEvent;
    },
  } as unknown as ChatAgent;
}

async function post(url: string): Promise<void> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'hallo' }),
  });
  await res.text();
}

describe('OM-100b — chat routes record the turn outcome', () => {
  let server: Server;
  let baseUrl: string;

  before(async () => {
    const app = express();
    app.use(express.json());
    app.use(
      '/api',
      createChatRouter({
        routeTurn: routeTurnFrom(
          (slug) => (slug === SLUG ? scriptedChatAgent() : undefined),
          () => SLUG,
        ),
      }),
    );
    server = await listenLoopback(app);
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${String(addr.port)}/api`;
  });

  after(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  beforeEach(() => {
    resetLastTurnOutcome();
    behaviour = 'ok';
  });

  it('records success for a completed turn on both routes', async () => {
    await post(`${baseUrl}/chat`);
    assert.equal(getLastTurnOutcome()?.status, 'ok');

    resetLastTurnOutcome();
    await post(`${baseUrl}/chat/stream`);
    assert.equal(getLastTurnOutcome()?.status, 'ok');
  });

  it('records a streamed error event as a failure, with its class', async () => {
    behaviour = 'stream_error';
    await post(`${baseUrl}/chat/stream`);

    const outcome = getLastTurnOutcome();
    assert.equal(outcome?.status, 'failed');
    assert.equal(outcome?.errorCode, 'cli_timeout');
  });

  it('records a degraded `done` as a failure, naming the tools, token and cause (#1094)', async () => {
    behaviour = 'degraded_done';
    await post(`${baseUrl}/chat/stream`);

    const outcome = getLastTurnOutcome();
    assert.equal(outcome?.status, 'failed', 'a degraded turn recorded as the last turn ok');
    assert.match(outcome?.errorMessage ?? '', /manage_widget/);
    assert.match(outcome?.errorMessage ?? '', /correlationId=c-1094/);
    assert.match(
      outcome?.errorMessage ?? '',
      /boom: provider hard-failed/,
      'the status card drops the cause the run trace carries',
    );
  });

  it('records a thrown turn as a failure on the non-streaming route', async () => {
    behaviour = 'throw';
    await post(`${baseUrl}/chat`);

    const outcome = getLastTurnOutcome();
    assert.equal(outcome?.status, 'failed');
    assert.equal(outcome?.errorCode, 'cli_timeout');
  });

  it('ADR-0404 — a degraded chat() answers 200 with the fields and records a failure', async () => {
    behaviour = 'degraded_done';
    const res = await fetch(`${baseUrl}/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'hallo' }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body['degraded'], true);
    assert.deepEqual(body['committedTools'], ['manage_widget']);
    assert.equal(body['correlationId'], 'c-1094');
    assert.doesNotMatch(JSON.stringify(body), /runTrace|boom|provider/, 'nothing of the failure in the body');
    const outcome = getLastTurnOutcome();
    assert.equal(outcome?.status, 'failed');
    assert.match(outcome?.errorMessage ?? '', /correlationId=c-1094/);
  });

  it('ADR-0404 — a failed chat() answers 500 with reference and stage, never the original text', async () => {
    behaviour = 'turn_error';
    const res = await fetch(`${baseUrl}/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'hallo' }),
    });
    assert.equal(res.status, 500);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body['correlationId'], 'c-404');
    assert.equal(body['stage'], 'model');
    assert.doesNotMatch(String(body['message']), /upstream|internal/);
    // The operator's status card keeps the detail.
    assert.match(getLastTurnOutcome()?.errorMessage ?? '', /upstream 529/);
  });
});

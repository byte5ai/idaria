/**
 * #2519 — Conductor webhooks follow a redirect hop by hop, and every hop passes
 * the same check as the first URL (`assertOutboundUrlAllowed`) before anything is
 * sent to it. The body and the signature header never reach a refused hop; an
 * endpoint that redirects from http to https keeps working.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  postWebhook,
  signWebhookBody,
  WebhookUrlNotAllowedError,
} from '../src/conductor/webhookOutbound.js';
import { MAX_REDIRECT_HOPS } from '../src/platform/httpRedirect.js';

interface SentRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: unknown;
  readonly redirect: unknown;
}

/**
 * A transport that answers from a script by URL and records every request. An
 * unscripted URL answers 200. No network: the guarded dispatcher is not what is
 * under test here, the hop check before it is.
 */
function scriptedFetch(script: Record<string, { status: number; location?: string }>) {
  const sent: SentRequest[] = [];
  const fetchImpl = (async (url: string, init: Record<string, unknown>) => {
    sent.push({
      url,
      method: String(init.method ?? 'GET'),
      headers: new Headers(init.headers as ConstructorParameters<typeof Headers>[0]),
      body: init.body,
      redirect: init.redirect,
    });
    const answer = script[url];
    if (!answer) return new Response('received', { status: 200 });
    return new Response(null, {
      status: answer.status,
      headers: answer.location ? { location: answer.location } : {},
    });
  }) as unknown as NonNullable<Parameters<typeof postWebhook>[1]>['fetchImpl'];
  return { fetchImpl, sent };
}

const BODY = JSON.stringify({ event: 'run.completed' });
const SIGNATURE = signWebhookBody('secret', BODY);
const request = (url: string) => ({
  url,
  headers: { 'content-type': 'application/json', 'x-idaria-signature': SIGNATURE },
  body: BODY,
});

describe('Conductor webhook redirects (#2519)', () => {
  it('follows http to https with body and signature, never letting the client follow', async () => {
    const { fetchImpl, sent } = scriptedFetch({
      'http://hooks.example.com/in': { status: 308, location: 'https://hooks.example.com/in' },
    });
    const result = await postWebhook(request('http://hooks.example.com/in'), { fetchImpl });
    assert.equal(result.ok, true);
    assert.equal(result.status, 200);
    assert.deepEqual(sent.map((r) => r.url), ['http://hooks.example.com/in', 'https://hooks.example.com/in']);
    for (const r of sent) assert.equal(r.redirect, 'manual');
    const hop = sent[1]!;
    assert.equal(hop.method, 'POST');
    assert.equal(hop.body, BODY);
    assert.equal(hop.headers.get('x-idaria-signature'), SIGNATURE);
  });

  it('turns the POST into a GET without body on 302, as the Fetch standard does', async () => {
    const { fetchImpl, sent } = scriptedFetch({
      'https://hooks.example.com/in': { status: 302, location: '/moved' },
    });
    await postWebhook(request('https://hooks.example.com/in'), { fetchImpl });
    const hop = sent[1]!;
    assert.equal(hop.url, 'https://hooks.example.com/moved');
    assert.equal(hop.method, 'GET');
    assert.equal(hop.body, undefined);
  });

  for (const target of [
    'http://127.0.0.1/hook',
    'http://[::1]/hook',
    'http://10.0.0.5/hook',
    'http://169.254.169.254/latest/meta-data/',
  ]) {
    it(`refuses a hop to ${target} before anything is sent to it`, async () => {
      const { fetchImpl, sent } = scriptedFetch({
        'https://hooks.example.com/in': { status: 307, location: target },
      });
      await assert.rejects(
        postWebhook(request('https://hooks.example.com/in'), { fetchImpl }),
        WebhookUrlNotAllowedError,
      );
      assert.deepEqual(sent.map((r) => r.url), ['https://hooks.example.com/in']);
    });
  }

  it('refuses a hop that leaves http and https', async () => {
    const { fetchImpl, sent } = scriptedFetch({
      'https://hooks.example.com/in': { status: 307, location: 'ftp://hooks.example.com/in' },
    });
    await assert.rejects(
      postWebhook(request('https://hooks.example.com/in'), { fetchImpl }),
      WebhookUrlNotAllowedError,
    );
    assert.equal(sent.length, 1);
  });

  it('stops after the hop limit', async () => {
    const { fetchImpl, sent } = scriptedFetch({
      'https://hooks.example.com/loop': { status: 307, location: 'https://hooks.example.com/loop' },
    });
    await assert.rejects(
      postWebhook(request('https://hooks.example.com/loop'), { fetchImpl }),
      /more than \d+ redirects/,
    );
    assert.equal(sent.length, MAX_REDIRECT_HOPS + 1);
  });

  it('still refuses a first URL that fails the check, without a request', async () => {
    const { fetchImpl, sent } = scriptedFetch({});
    await assert.rejects(postWebhook(request('http://127.0.0.1/hook'), { fetchImpl }), WebhookUrlNotAllowedError);
    assert.equal(sent.length, 0);
  });
});

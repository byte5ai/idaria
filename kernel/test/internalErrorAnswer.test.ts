import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';

import { hideKernelApp } from '../src/http/kernelAppStandIn.js';
import {
  answerInternalError,
  describeInternalError,
  READ_FAILED_TEXT,
  WRITE_FAILED_TEXT,
} from '../src/routes/internalErrorAnswer.js';

/** #2730 — the answer carries the code and the fixed text; the cause goes to the log. */
void describe('answerInternalError', () => {
  void it('answers code and fixed text, logs the cause, keeps extra fields', () => {
    let status = 0;
    let body: unknown;
    const res = {
      status(s: number) {
        status = s;
        return this;
      },
      json(b: unknown) {
        body = b;
        return this;
      },
    };
    const logged: unknown[][] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void logged.push(args);
    try {
      answerInternalError(
        res as never,
        // an extra field cannot overwrite code or message
        { code: 'settings.write_failed', text: WRITE_FAILED_TEXT, extra: { errors: [], code: 'x', message: 'y' } },
        new Error('internal-detail'),
        'admin-settings',
      );
    } finally {
      console.error = original;
    }
    assert.equal(status, 500);
    assert.deepEqual(body, { errors: [], code: 'settings.write_failed', message: WRITE_FAILED_TEXT });
    assert.equal(logged.length, 1);
    assert.match(String(logged[0]?.join(' ')), /\[admin-settings\] settings\.write_failed: Error: internal-detail/);
  });

  void it('logs the matched route of a request the kernel app serves', async () => {
    const app = express();
    hideKernelApp(app);
    const answer = { code: 'items.read_failed', text: READ_FAILED_TEXT };
    app.get('/items/:id', (_req, res) => {
      answerInternalError(res, answer, new Error('internal-detail'), 'items');
    });
    app.use((_req, res) => {
      answerInternalError(res, answer, new Error('internal-detail'), 'items');
    });
    const logged: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void logged.push(args.join(' '));
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
      for (const path of ['/items/7', '/other']) {
        const response = await fetch(`${base}${path}`);
        assert.equal(response.status, 500);
        assert.deepEqual(await response.json(), { code: 'items.read_failed', message: READ_FAILED_TEXT });
      }
    } finally {
      console.error = original;
      server.closeAllConnections();
      server.close();
    }
    assert.equal(logged.length, 2);
    assert.match(logged[0] ?? '', /\(GET \/items\/:id\n/);
    assert.match(logged[1] ?? '', /\(GET \(no route\)\n/);
  });

  void it('names the driver code, never the detail', () => {
    const pgError = Object.assign(new Error('deadlock detected'), {
      code: '40P01',
      detail: 'Process 1 waits for ShareLock on row (secret-value)',
    });
    const line = describeInternalError(pgError);
    assert.equal(line, 'Error(40P01): deadlock detected');
    assert.doesNotMatch(line, /secret-value/);
    assert.equal(describeInternalError('plain'), 'plain');
  });
});

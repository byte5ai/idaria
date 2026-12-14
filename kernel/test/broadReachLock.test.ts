/**
 * #2459 N6a — check and write of a broad-reach-gated request finish before
 * the next one's check starts.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

import express from 'express';

import { acquireBroadReachLock, withBroadReachLock } from '../src/agents/broadReachLock.js';
import { listenLoopback } from './_helpers/listenLoopback.js';

describe('#2459 N6a — broad-reach lock', () => {
  it('serialises holders in order', async () => {
    const order: string[] = [];
    const first = await acquireBroadReachLock();
    const second = acquireBroadReachLock().then((release) => {
      order.push('second');
      release();
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    order.push('first');
    first();
    await second;
    assert.deepEqual(order, ['first', 'second']);
  });

  it('a second request checks only after the first one wrote', async () => {
    // A stand-in for "add member" and "grant on member": each checks the
    // shared state, waits (the store round trips), then writes.
    let grants = 0;
    const seen: number[] = [];
    const app = express();
    app.post(
      '/write',
      withBroadReachLock(async (_req, res) => {
        seen.push(grants);
        await new Promise((resolve) => setTimeout(resolve, 20));
        grants += 1;
        res.json({ ok: true });
      }),
    );
    app.post(
      '/early',
      withBroadReachLock(async (_req, res) => {
        res.status(409).json({ refused: true });
      }),
    );
    const server: Server = await listenLoopback(app);
    const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    try {
      await Promise.all([
        fetch(`${base}/write`, { method: 'POST' }),
        fetch(`${base}/write`, { method: 'POST' }),
        fetch(`${base}/early`, { method: 'POST' }),
      ]);
      assert.deepEqual(seen.sort(), [0, 1], 'the second check saw the first write');
      // A refusal releases the lock too: the next request is not held.
      const after = await fetch(`${base}/write`, { method: 'POST' });
      assert.equal(after.status, 200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('a client that disconnects does not release the lock while its handler runs', async () => {
    const order: string[] = [];
    let finishFirst!: () => void;
    const first = withBroadReachLock(async () => {
      order.push('check A');
      await new Promise<void>((resolve) => {
        finishFirst = resolve;
      });
      order.push('write A');
    });
    const second = withBroadReachLock(async () => {
      order.push('check B');
    });
    const fakeRes = {} as never;
    const a = first({} as never, fakeRes);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const b = second({} as never, fakeRes);
    await new Promise((resolve) => setTimeout(resolve, 5));
    finishFirst();
    await Promise.all([a, b]);
    assert.deepEqual(order, ['check A', 'write A', 'check B']);
  });

  it('a handler that hangs releases the lock after the maximum hold time', async () => {
    // The lock's own timer is unref'd; keep the loop alive for the test.
    const keepAlive = setInterval(() => undefined, 5);
    try {
      const hung = await acquireBroadReachLock(20);
      void hung;
      const started = Date.now();
      const next = await acquireBroadReachLock();
      next();
      assert.ok(Date.now() - started >= 15);
    } finally {
      clearInterval(keepAlive);
    }
  });

  it('a handler that throws releases the lock', async () => {
    const failing = withBroadReachLock(async () => {
      throw new Error('boom');
    });
    await assert.rejects(failing({} as never, {} as never), /boom/);
    const next = await acquireBroadReachLock();
    next();
  });
});

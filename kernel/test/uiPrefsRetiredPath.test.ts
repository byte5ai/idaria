/**
 * The administrator is `admin` in code — UI preferences stored under the
 * former file name are moved once, before the first read or write, so nobody
 * loses a palette or an appearance choice to the rename.
 *
 * The old file name is spelled here only to store a file in the old place.
 */

import { strict as assert } from 'node:assert';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';

import express from 'express';

import { InMemoryMemoryStore } from '@idaria/memory';

import { createUiPrefsRouter } from '../src/routes/uiPrefs.js';
import { moveRetiredUiPrefs } from '../src/routes/uiPrefsRetiredPath.js';
import { listenLoopback } from './_helpers/listenLoopback.js';
import { signIn } from './_helpers/requestIdentity.js';

const ROOT = '/memories/ui-prefs/default';
const OLD = (user: string): string => `${ROOT}/${user}/operator.json`;
const NEW = (user: string): string => `${ROOT}/${user}/admin.json`;

async function withRouter(
  store: InMemoryMemoryStore,
  userId: string,
  run: (url: string) => Promise<void>,
): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    signIn(req, { sub: userId, email: `${userId}@example.com`, idaria_user_id: userId });
    next();
  });
  app.use('/api/v1/ui-prefs', createUiPrefsRouter({ store, log: () => {} }));
  const server: Server = await listenLoopback(app);
  try {
    await run(`http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api/v1/ui-prefs`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('ui-prefs — files stored under the former name are moved', () => {
  it('a GET after the update returns what the user had chosen before it', async () => {
    const store = new InMemoryMemoryStore();
    await store.writeFile(OLD('user-1'), JSON.stringify({ palette: 'petrol', appearance: 'dark' }));
    await store.writeFile(OLD('user-2'), JSON.stringify({ palette: 'atelier' }));

    await withRouter(store, 'user-1', async (url) => {
      const res = await fetch(url);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { palette: 'petrol', appearance: 'dark' });
    });

    // Every user's file moved with the first request, not only the caller's.
    for (const user of ['user-1', 'user-2']) {
      assert.equal(await store.fileExists(OLD(user)), false, `${user}: the old file is gone`);
      assert.equal(await store.fileExists(NEW(user)), true, `${user}: the new file exists`);
    }
    assert.deepEqual(JSON.parse(await store.readFile(NEW('user-2'))), { palette: 'atelier' });
  });

  it('a PUT merges into the moved value instead of starting from nothing', async () => {
    const store = new InMemoryMemoryStore();
    await store.writeFile(OLD('user-1'), JSON.stringify({ palette: 'petrol' }));
    await withRouter(store, 'user-1', async (url) => {
      const put = await fetch(url, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ appearance: 'light' }),
      });
      assert.equal(put.status, 204);
    });
    assert.deepEqual(JSON.parse(await store.readFile(NEW('user-1'))), { palette: 'petrol', appearance: 'light' });
  });

  it('a value already stored under the new name wins, and the old file is removed', async () => {
    const store = new InMemoryMemoryStore();
    await store.writeFile(OLD('user-1'), JSON.stringify({ palette: 'petrol' }));
    await store.writeFile(NEW('user-1'), JSON.stringify({ palette: 'lagoon' }));
    assert.equal(await moveRetiredUiPrefs(store), 1);
    assert.deepEqual(JSON.parse(await store.readFile(NEW('user-1'))), { palette: 'lagoon' });
    assert.equal(await store.fileExists(OLD('user-1')), false);
  });

  it('is idempotent, and does nothing on an instance without stored preferences', async () => {
    const empty = new InMemoryMemoryStore();
    assert.equal(await moveRetiredUiPrefs(empty), 0);

    const store = new InMemoryMemoryStore();
    await store.writeFile(OLD('user-1'), JSON.stringify({ palette: 'petrol' }));
    assert.equal(await moveRetiredUiPrefs(store), 1);
    assert.equal(await moveRetiredUiPrefs(store), 0);
    assert.deepEqual(JSON.parse(await store.readFile(NEW('user-1'))), { palette: 'petrol' });
  });
});
